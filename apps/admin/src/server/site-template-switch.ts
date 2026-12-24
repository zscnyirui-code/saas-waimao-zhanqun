// /site/templates: switch the site's base theme or its inquiry accent. Writes site.settings only, which is the draft;
// the live site keeps site_release.settings_snapshot until the next publish.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { z } from 'zod'
import type { AdminSession } from './session.ts'

// Each pair meets 4.5:1.
const ACCENTS = {
  indigo: '#3730a3',
  ocean: '#075985',
  emerald: '#065f46',
  amber: '#92400e',
} as const
const ON_ACCENT = '#ffffff'

export const templateSwitchSchema = z.strictObject({
  themeId: z.string(),
  templateSlug: z.string().optional(),
  mode: z.enum(['switch_template', 'accent_only']),
  inquiryAccentPreset: z.enum(['indigo', 'ocean', 'emerald', 'amber']),
  applyScope: z.literal('draft_only'),
  rearrangeBlocks: z.boolean(),
  publish: z.literal(false),
  baseUpdatedAt: z.string(),
})

const accentPreset = (overrides: ThemeOverrides) => Object.entries(ACCENTS).find(([, hex]) => hex === overrides.color?.accent)?.[0]
export const REVISION = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

// Publishing reads only settings.theme and falls back to the industry's first theme, so a site that has never saved
// settings is switchable too.
export function storedTheme(settings: unknown, industryPack: string) {
  const theme = (settings as { theme?: { id?: unknown; overrides?: unknown } } | null)?.theme
  const industry = industryPack === 'small_appliance' ? 'small-appliance' : 'lighting'
  const base = getBuiltinThemeById(String(theme?.id)) ?? ALL_BUILTIN_THEMES.find((t) => t.industry === industry) ?? ALL_BUILTIN_THEMES[0]
  return { themeId: base?.id ?? '', overrides: themeOverridesSchema.safeParse(theme?.overrides ?? {}).data ?? {} }
}

export async function loadTemplateSnapshot(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (
      await tx.query<{ id: string; settings: unknown; revision: string; pack: string; writable: boolean }>(
        `SELECT s.id, s.settings, ${REVISION.replace('updated_at', 's.updated_at')} AS revision, t.industry_pack AS pack,
           app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
         FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`,
        [session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'no site yet')
    const theme = storedTheme(row.settings, row.pack)
    return { siteId: row.id, ...theme, updatedAt: row.revision, canEdit: row.writable === true, inquiryAccentPreset: accentPreset(theme.overrides) }
  })
}

export async function saveSiteTemplate(db: Db, session: AdminSession, siteId: string, input: z.infer<typeof templateSwitchSchema>) {
  const theme = getBuiltinThemeById(input.themeId)
  if (!theme) throw new AppError('invalid_input', 'unknown theme')
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'page.edit', 'write')", [session.tenantId])
    if (!allowed.rows.length) throw new AppError('forbidden', 'page edit access required')
    const row = (
      await tx.query<{ settings: unknown; revision: string }>(
        `SELECT settings, ${REVISION} AS revision FROM site WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [siteId, session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    if (row.revision !== input.baseUpdatedAt) throw new AppError('conflict', 'site settings changed')
    const overrides = storedTheme(row.settings, '').overrides
    const next =
      input.mode === 'accent_only'
        ? { ...overrides, color: { ...overrides.color, accent: ACCENTS[input.inquiryAccentPreset], onAccent: ON_ACCENT } }
        : overrides
    if (checkContrast(applyOverrides(theme.tokens, next)).length) throw new AppError('validation_failed', 'contrast below 4.5:1')
    const updated = await tx.query<{ revision: string }>(
      `UPDATE site SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales)))
         || jsonb_build_object('theme', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2 RETURNING ${REVISION} AS revision`,
      [siteId, session.tenantId, JSON.stringify({ id: theme.id, ...(Object.keys(next).length ? { overrides: next } : {}) })],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.template_switched', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, themeId: theme.id, updatedAt: updated.rows[0]?.revision }
  })
}
