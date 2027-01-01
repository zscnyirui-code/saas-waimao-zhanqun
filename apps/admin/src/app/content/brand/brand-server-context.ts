import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '@platform/db'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { FONT_FAMILIES } from '@platform/sitespec'
import { isValidUuid } from '@/server/api-http'
import { loadCompanyProfileForms } from '@/server/company-profile-settings'
import type { AdminSession } from '@/server/session'
import { loadSiteStyle } from '@/server/site-style'
import type { BrandFontFamily, BrandProfileDraft, BrandVisibilityMap, PublishedBrandSnapshot } from './brand-visibility-model'

interface TenantBrandRow {
  readonly legal_name: string | null
  readonly display_name_zh: string | null
}

interface SiteBrandRow {
  readonly id: string
  readonly default_locale: string
  readonly status: string
  readonly current_release_id: string | null
  readonly settings: unknown
}

interface ReleaseSnapshotRow {
  readonly id: string
  readonly status: string
  readonly settings_snapshot: unknown
}

export interface LoadedBrandPageContext {
  readonly initialDraft?: Partial<BrandProfileDraft>
  readonly initialVisibility?: Partial<BrandVisibilityMap>
  readonly publishedSnapshot?: PublishedBrandSnapshot | null
  readonly hasStoredBrand?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isBrandFontFamily(value: unknown): value is BrandFontFamily {
  return typeof value === 'string' && (FONT_FAMILIES as readonly string[]).includes(value)
}

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

function pickLocalizedRecordString(source: unknown, preferredLocales: readonly string[]): string | null {
  if (typeof source === 'string' && source.trim().length > 0) {
    return source.trim()
  }
  if (!isRecord(source)) return null
  for (const loc of preferredLocales) {
    const val = source[loc]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  for (const val of Object.values(source)) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return null
}

function resolveThemePalette(settings: unknown): {
  readonly primary: string
  readonly onPrimary: string
  readonly headingFont: BrandFontFamily
  readonly bodyFont: BrandFontFamily
} {
  const settingsObj = isRecord(settings) ? settings : null
  const themeObj = settingsObj && isRecord(settingsObj.theme) ? settingsObj.theme : null
  const themeId = typeof themeObj?.id === 'string' ? themeObj.id : undefined
  const baseTheme = getBuiltinThemeById(themeId ?? '') ?? ALL_BUILTIN_THEMES[0]
  const basePalette = baseTheme?.tokens

  const overridesObj = themeObj && isRecord(themeObj.overrides) ? themeObj.overrides : null
  const colorObj = overridesObj && isRecord(overridesObj.color) ? overridesObj.color : null
  const fontObj = overridesObj && isRecord(overridesObj.font) ? overridesObj.font : null

  const primary = (
    typeof colorObj?.primary === 'string' && colorObj.primary.trim() ? colorObj.primary.trim() : (basePalette?.color.primary ?? '#0b4f8a')
  ).toLowerCase()
  const onPrimary = (
    typeof colorObj?.onPrimary === 'string' && colorObj.onPrimary.trim() ? colorObj.onPrimary.trim() : (basePalette?.color.onPrimary ?? '#ffffff')
  ).toLowerCase()
  const headingFont: BrandFontFamily = isBrandFontFamily(fontObj?.heading) ? fontObj.heading : (basePalette?.font.heading ?? 'inter')
  const bodyFont: BrandFontFamily = isBrandFontFamily(fontObj?.body) ? fontObj.body : (basePalette?.font.body ?? 'system')

  return { primary, onPrimary, headingFont, bodyFont }
}

async function readPublishedReleaseHeaderBrand(tenantId: string, releaseId: string): Promise<{ brandName: string | null; hasLogo: boolean } | null> {
  const staticRoot = (process.env.STOREFRONT_STATIC_ROOT ?? '').trim()
  if (!staticRoot || !isValidUuid(tenantId) || !isValidUuid(releaseId)) return null
  const rootDir = path.resolve(staticRoot)
  const indexFile = path.resolve(rootDir, 'objects', 'releases', tenantId, releaseId, 'index.html')
  if (!indexFile.startsWith(`${rootDir}${path.sep}`)) return null

  try {
    const html = await readFile(indexFile, 'utf8')
    const header = /<header\b[\s\S]*?<\/header>/.exec(html)?.[0]
    if (!header) return null
    const hasLogo = header.includes('data-brand-logo="true"')
    const brandLink = /<a\b[^>]*class="[^"]*\bbrand-link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(header)?.[1] ?? ''
    const logoAlt = /<img\b[^>]*\balt="([^"]*)"/.exec(brandLink)?.[1]
    if (typeof logoAlt === 'string' && logoAlt.trim().length > 0) {
      return { brandName: decodeBasicHtmlEntities(logoAlt), hasLogo }
    }
    const spanText = /<span\b[^>]*>([\s\S]*?)<\/span>/.exec(brandLink)?.[1]
    if (typeof spanText === 'string' && spanText.trim().length > 0) {
      return { brandName: decodeBasicHtmlEntities(spanText.replace(/<[^>]*>/g, '')), hasLogo }
    }
    return { brandName: null, hasLogo }
  } catch {
    return null
  }
}

export async function loadBrandPageContext(db: Db, session: AdminSession, uiLocale: 'en' | 'zh-CN'): Promise<LoadedBrandPageContext> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return {}
  }

  const [stored, siteStyle, dbInfo] = await Promise.all([
    loadCompanyProfileForms(db, session),
    loadSiteStyle(db, session).catch(() => null),
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows: tenantRows } = await tx.query<TenantBrandRow>('SELECT legal_name, display_name_zh FROM tenant WHERE id = $1::uuid LIMIT 1', [
        session.tenantId,
      ])
      const { rows: siteRows } = await tx.query<SiteBrandRow>(
        `SELECT id::text AS id, default_locale, status, current_release_id::text AS current_release_id, settings
         FROM site
         WHERE tenant_id = $1::uuid
         ORDER BY created_at ASC
         LIMIT 1`,
        [session.tenantId],
      )
      const site = siteRows[0] ?? null
      let liveRelease: ReleaseSnapshotRow | null = null
      if (site?.current_release_id) {
        const { rows: releaseRows } = await tx.query<ReleaseSnapshotRow>(
          `SELECT id::text AS id, status, settings_snapshot
           FROM site_release
           WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND id = $3::uuid AND status = 'LIVE'
           LIMIT 1`,
          [session.tenantId, site.id, site.current_release_id],
        )
        liveRelease = releaseRows[0] ?? null
      }
      const brand = await tx.query('SELECT 1 FROM brand WHERE tenant_id = $1::uuid', [session.tenantId])
      return {
        hasStoredBrand: brand.rows.length > 0,
        tenant: tenantRows[0] ?? null,
        site,
        liveRelease,
      }
    }),
  ])

  const preferredLocales = [uiLocale, dbInfo.site?.default_locale || 'en', 'en', 'zh-CN']
  const tenantLegalName =
    uiLocale === 'zh-CN'
      ? dbInfo.tenant?.display_name_zh?.trim() || dbInfo.tenant?.legal_name?.trim() || ''
      : dbInfo.tenant?.legal_name?.trim() || dbInfo.tenant?.display_name_zh?.trim() || ''

  const siteSettingsObj = isRecord(dbInfo.site?.settings) ? dbInfo.site.settings : null
  const siteHeaderObj = siteSettingsObj && isRecord(siteSettingsObj.header) ? siteSettingsObj.header : null
  const siteHeaderName = pickLocalizedRecordString(siteHeaderObj?.name, preferredLocales) ?? ''
  const sitePalette = resolveThemePalette(dbInfo.site?.settings)

  const initialDraft: Partial<BrandProfileDraft> = {
    legalName: stored?.brand.legalName?.trim() || tenantLegalName,
    displayName: stored?.brand.displayName?.trim() || siteHeaderName,
    contactPhone: stored?.brand.contactPhone ?? '',
    contactEmail: stored?.brand.contactEmail ?? '',
    factoryAddress: stored?.brand.factoryAddress ?? '',
    primaryColor: (stored?.brand.primaryColor ?? siteStyle?.primary ?? sitePalette.primary).toLowerCase(),
    onPrimaryColor: (stored?.brand.onPrimaryColor ?? sitePalette.onPrimary).toLowerCase(),
    headingFont: stored?.brand.headingFont ?? siteStyle?.headingFont ?? sitePalette.headingFont,
    bodyFont: stored?.brand.bodyFont ?? siteStyle?.bodyFont ?? sitePalette.bodyFont,
  }

  let publishedSnapshot: PublishedBrandSnapshot | null = null
  if (dbInfo.liveRelease) {
    const snap = dbInfo.liveRelease.settings_snapshot
    const snapObj = isRecord(snap) ? snap : null
    const snapHeaderObj = snapObj && isRecord(snapObj.header) ? snapObj.header : null
    const snapPalette = resolveThemePalette(snap ?? dbInfo.site?.settings)
    const releaseArtifactBrand = await readPublishedReleaseHeaderBrand(session.tenantId, dbInfo.liveRelease.id)

    const snapBrandName =
      pickLocalizedRecordString(snapHeaderObj?.name, preferredLocales) ??
      pickLocalizedRecordString(snapObj?.siteName, preferredLocales) ??
      releaseArtifactBrand?.brandName ??
      (tenantLegalName || null)

    publishedSnapshot = {
      brandName: snapBrandName,
      primaryColor: snapPalette.primary,
      onPrimaryColor: snapPalette.onPrimary,
      headingFont: snapPalette.headingFont,
      bodyFont: snapPalette.bodyFont,
      hasLogo: Boolean(snapHeaderObj?.logo || releaseArtifactBrand?.hasLogo),
    }
  }

  return {
    hasStoredBrand: dbInfo.hasStoredBrand,
    initialDraft,
    initialVisibility: stored?.visibility,
    publishedSnapshot,
  }
}
