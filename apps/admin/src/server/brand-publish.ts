// B3-09 品牌站：取主站当前线上版本的页面，换上子品牌的名称、标志、语气文案、主色与地址，重新编译到 <地址>.<站点根域名>。

import { createHash, randomUUID } from 'node:crypto'
import { isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { writeCompiledReleaseToStaticRoot } from '@platform/renderer/release-writer'
import type { PageData } from '@platform/sitespec'
import {
  asMember,
  assertMemberCan,
  BrandFailure,
  type BrandRecord,
  type BrandTone,
  brandSiteHost,
  loadBrand,
  readAssetImage,
  TONE_PRESETS,
} from '@/server/brand-store'
import { getDb } from '@/server/db'
import { checkPublishPermissionAndLegalGate } from '@/server/legal-resign-gate'
import {
  type AssembledMerchantSitePayload,
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  getDefaultStorefrontPublishBundle,
  isWithdrawnWhilePublishing,
  type LiveSiteContent,
  parseReleaseVisualSnapshot,
  type ReleaseSiteRecord,
  type StorefrontPublishTarget,
} from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'
import { releaseCertificationFindings } from './certification-claims'

function requireBundle() {
  const bundle = getDefaultStorefrontPublishBundle()
  if (!bundle?.staticRootDir) throw new BrandFailure('storage_unavailable')
  return { ...bundle, staticRootDir: bundle.staticRootDir }
}

type Lang = keyof (typeof TONE_PRESETS)[BrandTone]

/** The pages of the main site's live release: what visitors see now, never unpublished drafts. */
export async function loadLivePages(db: Db, session: AdminSession) {
  const row = await asMember(db, session, async (tx) => {
    const res = await tx.query<{
      site_id: string
      settings_snapshot: unknown
      home_id: string | null
      spec: { locale?: unknown; pages?: unknown; site?: { settings?: unknown } }
    }>(
      `SELECT s.id AS site_id,
              r.settings_snapshot,
              (SELECT p.id FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.page_type = 'HOME' ORDER BY p.created_at, p.id LIMIT 1) AS home_id,
              v.spec
         FROM site s
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE s.tenant_id = $1::uuid`,
      [session.tenantId],
    )
    return res.rows[0]
  })
  if (!row || !Array.isArray(row.spec.pages)) throw new BrandFailure('main_site_unpublished')
  return {
    siteId: row.site_id,
    settings: row.spec.site?.settings,
    ...pagesOfSpec(row.spec, row.home_id),
    visualSnapshot: parseReleaseVisualSnapshot(row.spec, row.settings_snapshot),
  }
}

/** The page documents a stored release specification was published with. */
export function pagesOfSpec(spec: { locale?: unknown; pages?: unknown }, homeId: string | null) {
  const docs = new Map<string, Partial<Record<SiteLocale, PageData>>>()
  for (const entry of (Array.isArray(spec.pages) ? spec.pages : []) as { id?: string | null; route?: string; locale?: unknown; document?: PageData }[]) {
    const pageId = entry.id ?? (entry.route === '/' ? homeId : null)
    if (!pageId || !isSiteLocale(entry.locale) || !entry.document) continue
    docs.set(pageId, { ...docs.get(pageId), [entry.locale]: entry.document })
  }
  return { locale: isSiteLocale(spec.locale) ? spec.locale : ('en' as const), docs }
}

/** The page documents and settings a stored release was published with; null for a release that did not record its settings. */
export function siteContentOfSpec(spec: { pages?: unknown; site?: unknown }, homeId: string | null): LiveSiteContent | null {
  const site = spec.site as Partial<ReleaseSiteRecord> | undefined
  if (!site || !Array.isArray(site.locales) || !site.pageTypes) return null
  return {
    settings: site.settings ?? null,
    locales: site.locales,
    pages: livePagesOf(spec, homeId, site.pageTypes),
    visualSnapshot: parseReleaseVisualSnapshot(spec, site.settings),
  }
}

function livePagesOf(spec: { pages?: unknown }, homeId: string | null, pageTypes: Readonly<Record<string, string>>): LiveSiteContent['pages'] {
  const routes = new Map(
    ((Array.isArray(spec.pages) ? spec.pages : []) as { id?: string | null; route?: string }[]).map((p) => [p.id ?? homeId, p.route ?? '/']),
  )
  return new Map(
    [...pagesOfSpec(spec, homeId).docs].map(([id, locales]) => {
      const route = routes.get(id) ?? '/'
      return [id, { route, pageType: pageTypes[id] ?? (route === '/' ? 'HOME' : 'CUSTOM'), locales }]
    }),
  )
}

/**
 * The site as visitors see it: what a publish of a single page keeps for everything else. Null when nothing is live, or when the
 * live release is from before releases recorded their settings and the settings have been changed since.
 */
export async function loadLiveSiteContent(db: Db, session: AdminSession, siteId: string): Promise<LiveSiteContent | null> {
  return asMember(db, session, async (tx) => {
    const res = await tx.query<{
      home_id: string | null
      spec: { pages?: unknown; site?: unknown }
      settings: Record<string, unknown> | null
      locales: string[]
      untouched: boolean
      page_types: Record<string, string> | null
    }>(
      `SELECT (SELECT p.id FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.page_type = 'HOME' ORDER BY p.created_at, p.id LIMIT 1) AS home_id,
              v.spec, s.settings, s.locales,
              -- publishing stamps the site and the release in one transaction; any later change of the site moves only its own stamp
              coalesce(s.updated_at = r.published_at, false) AS untouched,
              (SELECT jsonb_object_agg(p.id, p.page_type) FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id) AS page_types
         FROM site s
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE s.tenant_id = $1::uuid AND s.id = $2::uuid`,
      [session.tenantId, siteId],
    )
    const row = res.rows[0]
    if (!row || !Array.isArray(row.spec.pages) || row.spec.pages.length === 0) return null
    return (
      siteContentOfSpec(row.spec, row.home_id) ??
      (row.untouched ? { settings: row.settings, locales: row.locales, pages: livePagesOf(row.spec, row.home_id, row.page_types ?? {}) } : null)
    )
  })
}

const onColour = (hex: string): string => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
  return r * 299 + g * 587 + b * 114 > 150_000 ? '#000000' : '#ffffff'
}

function applyBrand(
  assembled: AssembledMerchantSitePayload,
  brand: BrandRecord & { siteSlug: string },
  logo: NonNullable<Awaited<ReturnType<typeof readAssetImage>>> & { assetId: string },
  sha256: string,
): AssembledMerchantSitePayload {
  const { settings } = assembled.siteSpec
  const perLocale = (pick: (lang: Lang) => string) =>
    Object.fromEntries(
      assembled.locales.map((loc) => [loc, pick(({ 'zh-CN': 'zh', 'zh-TW': 'zhTw', ar: 'ar' } as Partial<Record<SiteLocale, Lang>>)[loc] ?? 'en')]),
    ) as Partial<Record<SiteLocale, string>>
  const words = (lang: Lang) => TONE_PRESETS[brand.tone][lang]
  const tagline = (lang: Lang) => brand.tagline || words(lang).tagline

  const logoPath = `assets/brand/logo.${sha256}.${logo.ext}`
  const height = Math.min(48, logo.height)
  const assets = new Map(assembled.assets)
  assets.set(logo.assetId, {
    id: logo.assetId,
    publicPath: `/${logoPath}`,
    width: Math.round((logo.width * height) / logo.height),
    height,
    altText: brand.brandName,
    contentSha256: sha256,
  })

  return {
    ...assembled,
    tenantSlug: brand.siteSlug,
    assets,
    binaryFiles: { ...assembled.binaryFiles, [logoPath]: { content: logo.bytes, contentType: logo.mime } },
    siteSpec: {
      ...assembled.siteSpec,
      settings: {
        ...settings,
        ...(brand.accentColor
          ? {
              theme: {
                ...settings.theme,
                overrides: {
                  ...settings.theme.overrides,
                  color: {
                    ...settings.theme.overrides?.color,
                    primary: brand.accentColor,
                    onPrimary: onColour(brand.accentColor),
                    accent: brand.accentColor,
                    onAccent: onColour(brand.accentColor),
                  },
                },
              },
            }
          : {}),
        header: {
          ...settings.header,
          logo: { assetId: logo.assetId, alt: brand.brandName },
          inquiryButton: { ...settings.header.inquiryButton, label: perLocale((l) => words(l).button) },
        },
        footer: { ...settings.footer, copyright: perLocale((l) => `${brand.brandName} · ${tagline(l)}`) },
        seo: {
          ...settings.seo,
          titleTemplate: perLocale(() => `%s · ${brand.brandName}`),
          defaultDescription: perLocale((l) => `${brand.brandName}: ${tagline(l)}`),
        },
      },
    },
    ...(assembled.buyerPages ? { buyerPages: { ...assembled.buyerPages, brandName: brand.brandName } } : {}),
  }
}

/** Compile and write one brand site. Callers have already checked that the member may publish. */
async function compileBrandSite(db: Db, session: AdminSession, brandId: string, uiLocale: 'en' | 'zh-CN' = 'en'): Promise<string> {
  const bundle = requireBundle()
  const brand = await asMember(db, session, (tx) => loadBrand(tx, session, brandId))
  const { siteSlug } = brand
  if (!siteSlug) throw new BrandFailure('address_required')
  const logo = brand.logoAssetId ? await readAssetImage(db, session, brand.logoAssetId) : null
  if (!brand.logoAssetId || !logo) throw new BrandFailure('logo_required')
  const host = brandSiteHost(siteSlug)

  const target: StorefrontPublishTarget = {
    storage: bundle.storage,
    siteEngine: {
      validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: () => host,
      async publishStaticRelease(input) {
        const written = await writeCompiledReleaseToStaticRoot({
          staticRootDir: bundle.staticRootDir,
          tenantId: input.tenantId,
          releaseId: input.releaseId,
          hostname: host,
          artifact: { files: input.files } as never,
          trustLevel: input.trustLevel,
          servingState: input.servingState,
        })
        return { storagePrefix: written.storagePrefix }
      },
    },
  }

  const live = await loadLivePages(db, session)
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session,
    siteId: live.siteId,
    activeLocale: live.locale,
    storefrontTarget: target,
    publishedDocs: live.docs,
    publishedSettings: live.settings,
    visualSnapshot: live.visualSnapshot,
  })
  const sha256 = createHash('sha256').update(logo.bytes).digest('hex')
  const branded = applyBrand(assembled, { ...brand, siteSlug }, { ...logo, assetId: brand.logoAssetId }, sha256)
  // B2-09: the brand's name and tagline are merchant text like the rest of the site
  const claims = await releaseCertificationFindings(db, session, branded, uiLocale)
  const blocker = claims.find((claim) => claim.severity === 'BLOCKER')
  if (blocker) throw new BrandFailure('unchecked_claim', blocker.message)
  await compileAndCutoverStorefrontRelease({
    // no publish transaction here: the last check of what is approved reads for itself
    approvalTx: { query: (sql, values) => db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => tx.query(sql, values)) },
    target,
    repos: createPgDatabaseRepositories(db),
    session,
    releaseId: randomUUID(),
    assembled: branded,
  }).catch((error: unknown) => {
    throw isWithdrawnWhilePublishing(error) ? new BrandFailure('withdrawn') : error
  })
  return host
}

/** I3-01: written in the same transaction as the change of published_at. */
const recordBrandSiteAudit = (
  tx: Parameters<Parameters<typeof asMember>[2]>[0],
  session: AdminSession,
  action: 'site.brand_published' | 'site.brand_unpublished',
  brandId: string,
) =>
  tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'brand', $4::uuid)`,
    [session.tenantId, session.userId, action, brandId],
  )

export async function publishBrandSite(db: Db, session: AdminSession, brandId: string, uiLocale: 'en' | 'zh-CN'): Promise<string> {
  const gate = await checkPublishPermissionAndLegalGate(db, session, { uiLocale, returnPath: '/brands' })
  if (gate.kind === 'forbidden') throw new BrandFailure('forbidden')
  if (gate.kind === 'legal_blocked') throw new BrandFailure('legal_required')
  const host = await compileBrandSite(db, session, brandId, uiLocale)
  await asMember(db, session, async (tx) => {
    const res = await tx.query(
      `UPDATE tenant_brand_profile SET published_at = now(), updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id`,
      [session.tenantId, brandId],
    )
    if (res.rows.length > 0) await recordBrandSiteAudit(tx, session, 'site.brand_published', brandId)
  })
  fireAndForgetTenantWebhookEvent({ db, session, eventType: 'site.published', payload: { brandId, hostname: host } })
  return host
}

export async function unpublishBrandSite(db: Db, session: AdminSession, brandId: string): Promise<void> {
  const brand = await asMember(db, session, async (tx) => {
    await assertMemberCan(tx, session, 'site.publish')
    return loadBrand(tx, session, brandId)
  })
  // deleteRoute only removes a pointer that belongs to this tenant
  if (brand.siteSlug && brand.publishedAt) await requireBundle().edgeKv.deleteRoute(brandSiteHost(brand.siteSlug), session.tenantId)
  await asMember(db, session, async (tx) => {
    // Only a site that is online is taken offline, so a repeated click records nothing
    const res = await tx.query(
      `UPDATE tenant_brand_profile SET published_at = NULL, updated_at = now()
        WHERE tenant_id = $1::uuid AND id = $2::uuid AND published_at IS NOT NULL RETURNING id`,
      [session.tenantId, brandId],
    )
    if (res.rows.length > 0) await recordBrandSiteAudit(tx, session, 'site.brand_unpublished', brandId)
  })
}

/**
 * After the main site goes live, rebuild the brand sites that are online, for the session the release was checked with.
 * One failing brand does not stop the others; the names of the ones that could not be updated are returned.
 */
export async function refreshPublishedBrandSites(session: AdminSession): Promise<string[]> {
  const db = await getDb()
  const published = await asMember(db, session, async (tx) => {
    const res = await tx.query<{ id: string; brand_name: string }>(
      `SELECT id, brand_name FROM tenant_brand_profile WHERE tenant_id = $1::uuid AND published_at IS NOT NULL`,
      [session.tenantId],
    )
    return res.rows
  })
  const failed: string[] = []
  for (const { id, brand_name } of published) {
    await compileBrandSite(db, session, id).catch((err: unknown) => {
      console.error('[brand-sites] refresh failed:', err instanceof Error ? err.message : err)
      failed.push(brand_name)
    })
  }
  return failed
}
