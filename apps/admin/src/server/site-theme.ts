// Site theme persistence stays inside the session tenant's transaction. No client-selected tenant.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { MESSAGES, type EnabledAdminLocale } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, siteSettingsSchema, themeOverridesSchema, type ThemeOverrides } from '@platform/sitespec'
import type { PageSession } from './pages.ts'

type SiteRow = { id: string; settings: unknown; revision: string; writable: boolean }
export type ThemeSnapshot = { ok: true; siteId: string; themeId: string; overrides: ThemeOverrides; updatedAt: string; canEdit?: boolean }
export type ThemeLoadResult = ThemeSnapshot | { ok: false; issues: string[] }
export type SaveThemeResult = { ok: true; updatedAt: string } | { ok: false; conflict: true; currentUpdatedAt: string } | { ok: false; issues: string[] }
const rev = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const context = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })
const siteIdValid = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s)

export async function loadSiteTheme(db: Db, session: PageSession, siteId: unknown, locale: EnabledAdminLocale = 'zh-CN'): Promise<ThemeLoadResult> {
  const m = MESSAGES[locale].editor
  if (!siteIdValid(siteId)) return { ok: false, issues: [m.themeUnavailable] }
  return db.asTenant(context(session), async (tx) => {
    const result = await tx.query<SiteRow>(`SELECT id, settings, ${rev} AS revision, app_member_can(tenant_id, 'page.edit', 'write') AS writable
      FROM site WHERE id = $1 AND tenant_id = $2`, [siteId, session.tenantId])
    const row = result.rows[0]
    const parsed = siteSettingsSchema.safeParse(row?.settings)
    if (!row || !parsed.success || !BUILTIN_THEMES.some(t => t.id === parsed.data.theme.id)) return { ok: false, issues: [m.themeUnavailable] }
    return { ok: true, siteId: row.id, themeId: parsed.data.theme.id, overrides: parsed.data.theme.overrides ?? {}, updatedAt: row.revision, canEdit: row.writable }
  })
}

export async function saveThemeOverrides(db: Db, session: PageSession, input: { siteId: unknown; overrides: unknown; baseUpdatedAt: unknown; uiLocale?: EnabledAdminLocale }): Promise<SaveThemeResult> {
  const m = MESSAGES[input.uiLocale ?? 'zh-CN'].editor
  const value = themeOverridesSchema.safeParse(input.overrides)
  if (!siteIdValid(input.siteId) || typeof input.baseUpdatedAt !== 'string' || !value.success) return { ok: false, issues: [m.themeInvalidDraft] }
  return db.asTenant(context(session), async (tx): Promise<SaveThemeResult> => {
    const allowed = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid,'page.edit','write') AS allowed", [session.tenantId])
    if (allowed.rows[0]?.allowed !== true) return { ok: false, issues: [m.themeReadOnly] }
    const result = await tx.query<SiteRow>(`SELECT id, settings, ${rev} AS revision FROM site WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [input.siteId, session.tenantId])
    const row = result.rows[0]
    if (!row) return { ok: false, issues: [m.themeUnavailable] }
    if (row.revision !== input.baseUpdatedAt) return { ok: false, conflict: true, currentUpdatedAt: row.revision }
    const current = siteSettingsSchema.safeParse(row.settings)
    if (!current.success) return { ok: false, issues: [m.themeUnavailable] }
    const theme = BUILTIN_THEMES.find(t => t.id === current.data.theme.id)
    if (!theme) return { ok: false, issues: [m.themeUnavailable] }
    if (checkContrast(applyOverrides(theme.tokens, value.data)).length) return { ok: false, issues: [m.themeContrastWarn] }
    // Preserve every sibling field; {} clears just the overrides key.
    const path = '{theme,overrides}'
    const clear = !Object.keys(value.data.color ?? {}).length && !Object.keys(value.data.font ?? {}).length
    const updated = await tx.query<{ revision: string }>(`UPDATE site SET settings = CASE WHEN $3::boolean
      THEN settings #- $4::text[] ELSE jsonb_set(settings,$4::text[],$5::jsonb) END WHERE id=$1 AND tenant_id=$2 RETURNING ${rev} AS revision`,
      [input.siteId, session.tenantId, clear, path, JSON.stringify(value.data)])
    const revision = updated.rows[0]?.revision
    if (!revision) throw new AppError('not_found', m.themeUnavailable)
    return { ok: true, updatedAt: revision }
  })
}
