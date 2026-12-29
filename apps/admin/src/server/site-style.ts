// /site/theme: the site's own colours, fonts and logo. Colours and fonts are site.settings.theme.overrides and the logo is
// brand.logo_asset_id; publishing reads both, so the live site changes on the next publish.
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, contrastRatio, FONT_FAMILIES, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { z } from 'zod'
import { NOT_REFUSED, storeLogo } from './brand-store.ts'
import type { AdminSession } from './session.ts'
import { REVISION, storedTheme } from './site-template-switch.ts'

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const font = z.enum(FONT_FAMILIES)
export const siteStyleSchema = z.object({
  primary: hex,
  accent: hex,
  headingFont: font,
  bodyFont: font,
  baseUpdatedAt: z.string(),
})

const onColour = (colour: string) => (contrastRatio(colour, '#ffffff') >= contrastRatio(colour, '#000000') ? '#ffffff' : '#000000')

type SiteRow = { id: string; settings: unknown; revision: string; pack: string; logo: string | null; logo_refused: boolean; writable: boolean }

const SELECT_SITE = `SELECT s.id, s.settings, ${REVISION.replace('updated_at', 's.updated_at')} AS revision, t.industry_pack AS pack,
    b.logo_asset_id AS logo,
    EXISTS (SELECT 1 FROM asset WHERE asset.tenant_id = s.tenant_id AND asset.id = b.logo_asset_id AND NOT (${NOT_REFUSED})) AS logo_refused,
    app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
  FROM site s JOIN tenant t ON t.id = s.tenant_id LEFT JOIN brand b ON b.tenant_id = s.tenant_id
  WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`

/** The workspace's site style as the next publish will use it, or null before the site exists. */
export async function loadSiteStyle(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (await tx.query<SiteRow>(SELECT_SITE, [session.tenantId])).rows[0]
    if (!row) return null
    const { themeId, overrides } = storedTheme(row.settings, row.pack)
    const theme = getBuiltinThemeById(themeId)
    if (!theme) return null
    const tokens = applyOverrides(theme.tokens, overrides)
    return {
      themeName: theme.name,
      primary: tokens.color.primary,
      accent: tokens.color.accent,
      headingFont: tokens.font.heading,
      bodyFont: tokens.font.body,
      logoAssetId: row.logo,
      /** The virus scan refused the stored logo after it was saved: its picture is not served */
      logoRefused: row.logo_refused === true,
      updatedAt: row.revision,
      canEdit: row.writable === true,
    }
  })
}

export async function saveSiteStyle(
  db: Db,
  session: AdminSession,
  input: z.infer<typeof siteStyleSchema>,
  logo: { readonly file: Uint8Array | null; readonly name?: string; readonly remove: boolean },
) {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const row = (await tx.query<SiteRow>(`${SELECT_SITE} FOR UPDATE OF s`, [session.tenantId])).rows[0]
    if (!row) throw new AppError('not_found', 'no site yet')
    if (!row.writable) throw new AppError('forbidden', 'page edit access required')
    if (row.revision !== input.baseUpdatedAt) throw new AppError('conflict', 'site settings changed')
    const current = storedTheme(row.settings, row.pack)
    const theme = getBuiltinThemeById(current.themeId)
    if (!theme) throw new AppError('not_found', 'theme not found')

    // Only real differences from the base theme are stored, so an untouched value keeps following the theme.
    const color: NonNullable<ThemeOverrides['color']> = { ...current.overrides.color }
    for (const [key, onKey] of [
      ['primary', 'onPrimary'],
      ['accent', 'onAccent'],
    ] as const) {
      const value = input[key].toLowerCase()
      if (value === applyOverrides(theme.tokens, current.overrides).color[key].toLowerCase()) continue
      if (value === theme.tokens.color[key].toLowerCase()) {
        delete color[key]
        delete color[onKey]
      } else {
        color[key] = value
        color[onKey] = onColour(value)
      }
    }
    // a font the merchant picked stays picked, the theme's own included; one left as shown is not a choice
    const fonts: NonNullable<ThemeOverrides['font']> = { ...current.overrides.font }
    const shown = applyOverrides(theme.tokens, current.overrides).font
    if (input.headingFont !== shown.heading) fonts.heading = input.headingFont
    if (input.bodyFont !== shown.body) fonts.body = input.bodyFont
    const overrides: ThemeOverrides = { ...(Object.keys(color).length ? { color } : {}), ...(Object.keys(fonts).length ? { font: fonts } : {}) }
    if (checkContrast(applyOverrides(theme.tokens, overrides)).length) throw new AppError('validation_failed', 'contrast below 4.5:1')

    await tx.query(
      `UPDATE site SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales)))
         || jsonb_build_object('theme', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2`,
      [row.id, session.tenantId, JSON.stringify({ id: theme.id, ...(Object.keys(overrides).length ? { overrides } : {}) })],
    )
    if (logo.file || logo.remove) {
      let writeLogo: (() => Promise<unknown>) | undefined
      const assetId = logo.file
        ? await storeLogo(
            tx,
            session,
            logo.file,
            (write) => {
              writeLogo = write
            },
            logo.name,
          )
        : null
      await tx.query(
        `INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET logo_asset_id = EXCLUDED.logo_asset_id, updated_at = now()`,
        [session.tenantId, assetId],
      )
      await writeLogo?.()
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.style_updated', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
  })
}

/** The colours and fonts the brand page shows and changes: the same values /site/theme works on. */
export interface SiteLook {
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly backgroundColor: string
  readonly textColor: string
  readonly headingFont: z.infer<typeof font>
  readonly bodyFont: z.infer<typeof font>
}

function lookOf(tokens: ReturnType<typeof applyOverrides>): SiteLook {
  return {
    primaryColor: tokens.color.primary,
    onPrimaryColor: tokens.color.onPrimary,
    backgroundColor: tokens.color.background,
    textColor: tokens.color.text,
    headingFont: tokens.font.heading,
    bodyFont: tokens.font.body,
  }
}

async function siteTheme(tx: Queryable, tenantId: string, lock = false) {
  const row = (await tx.query<SiteRow>(`${SELECT_SITE}${lock ? ' FOR UPDATE OF s' : ''}`, [tenantId])).rows[0]
  if (!row) return null
  const current = storedTheme(row.settings, row.pack)
  const theme = getBuiltinThemeById(current.themeId)
  return theme ? { row, theme, overrides: current.overrides } : null
}

/** Null before the site exists. */
export async function siteLook(tx: Queryable, tenantId: string): Promise<SiteLook | null> {
  const site = await siteTheme(tx, tenantId)
  return site ? lookOf(applyOverrides(site.theme.tokens, site.overrides)) : null
}

/** `from` moved `share` of the way towards `to`. */
function mix(from: string, to: string, share: number): string {
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16)
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * share)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

/**
 * The colours that follow from the background and the text, which no page asks for: a surface and a quieter text as far
 * from those two as stays readable, and a border. Readable text on its background always yields a readable set.
 */
function derivedColours(background: string, text: string) {
  const readable = (fg: string, bg: string) => contrastRatio(fg, bg) >= 4.5
  const steps = (from: number) => Array.from({ length: from + 1 }, (_, i) => (from - i) / 100)
  const surface = mix(background, text, steps(6).find((share) => readable(text, mix(background, text, share))) ?? 0)
  const textMuted = mix(
    text,
    background,
    steps(35).find((share) => readable(mix(text, background, share), background) && readable(mix(text, background, share), surface)) ?? 0,
  )
  return { surface, textMuted, border: mix(background, text, 0.16) }
}

/**
 * Makes what the merchant changed on the brand page the site's own choice. `was` is what the page showed: a value left
 * as shown, a theme default included, is not a choice and writes nothing. Returns the colour pairs that would be hard to
 * read: with any of them the colours are left as they were and only the rest is written.
 */
export async function chooseSiteLook(tx: Queryable, tenantId: string, was: SiteLook, next: SiteLook): Promise<string[]> {
  const changed = (key: keyof SiteLook) => was[key].toLowerCase() !== next[key].toLowerCase()
  // a colour is chosen together with the one it is read against
  const primary = changed('primaryColor') || changed('onPrimaryColor')
  const paper = changed('textColor') || changed('backgroundColor')
  const families = (['headingFont', 'bodyFont'] as const).filter(changed)
  if (!primary && !paper && families.length === 0) return []
  const site = await siteTheme(tx, tenantId, true)
  if (!site) return []
  if (!site.row.writable) throw new AppError('forbidden', 'page edit access required')

  const base = lookOf(site.theme.tokens)
  const color: Record<string, string> = { ...site.overrides.color }
  const choose = (name: string, key: keyof SiteLook) => {
    if (next[key].toLowerCase() === base[key].toLowerCase()) delete color[name]
    else color[name] = next[key].toLowerCase()
  }
  if (primary) {
    choose('primary', 'primaryColor')
    choose('onPrimary', 'onPrimaryColor')
  }
  if (paper) {
    choose('background', 'backgroundColor')
    choose('text', 'textColor')
    // the theme's own background and text bring its own surface, quiet text and border back
    delete color.surface
    delete color.textMuted
    delete color.border
    if (color.background || color.text) Object.assign(color, derivedColours(next.backgroundColor, next.textColor))
  }
  const fonts: Record<string, string> = { ...site.overrides.font }
  for (const key of families) fonts[key.slice(0, -'Font'.length)] = next[key]

  const overridesWith = (colors: object) =>
    themeOverridesSchema.parse({ ...(Object.keys(colors).length ? { color: colors } : {}), ...(Object.keys(fonts).length ? { font: fonts } : {}) })
  const unreadable = primary || paper ? checkContrast(applyOverrides(site.theme.tokens, overridesWith(color))).map((p) => p.pair) : []
  if (unreadable.length && families.length === 0) return unreadable
  const overrides = overridesWith(unreadable.length ? { ...site.overrides.color } : color)
  await tx.query(
    `UPDATE site SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales)))
       || jsonb_build_object('theme', $3::jsonb)
     WHERE id = $1 AND tenant_id = $2`,
    [site.row.id, tenantId, JSON.stringify({ id: site.theme.id, ...(Object.keys(overrides).length ? { overrides } : {}) })],
  )
  return unreadable
}
