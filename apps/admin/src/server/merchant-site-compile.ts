// C6-MERCHANT-PUBLISH-PG / LAUNCH-P0-PUBLISH-ATOMIC-EDGE / COMPILE-MERCHANT-FACTS-FULL-INPUT：
// 从 PostgreSQL 读取商户已保存草稿页、三级产品分类树（product_category）、已确认上架商品（ACTIVE + product_copy + product_variant）、
// 人类已确认且未到 UTC 到期日的事实与证书（CONFIRMED + confirmed_by + valid_until > UTC today + 高风险 PASSED 证据）、
// 经确认公开的技术下载附件（product_asset / PUBLIC CLEAN source_file）及已确认 FAQ，
// 组装完整的 SiteSpec 与 BuyerPagesCompileInput 供数据库受控发布质检（1012/1013 c6_member_publish_release）与静态站点编译器使用；
// 未确认（DRAFT / PENDING / REJECTED / SUPERSEDED）或已到期（valid_until <= UTC today）事实与证书严禁外发。

import { createHash } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { createAdapterSuite, type EdgeKvAdapter, type EdgeRoutePointer, type ObjectStorageAdapter, type StoredObjectMeta } from '@platform/adapters'
import {
  AppError,
  type FactRecord,
  formatFactValue,
  isAppError,
  isFactUsable,
  isSiteLocale,
  SITE_LOCALES,
  type SiteLocale,
  scanFactRefs,
  type TrustLevel,
} from '@platform/core'
import { parseIndustry } from '@platform/core/industries'
import type { Db, Queryable } from '@platform/db'
import type { PgDatabaseRepositories } from '@platform/db-repositories'
import type { BuyerPagesCompileInput, RenderAssetMeta, SiteSpec } from '@platform/renderer'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { compileStaticSiteRelease, publicSpecLabel, siteChrome } from '@platform/renderer/compiler'
import { starterCc0ById, starterCc0Label } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { StaticReleaseDiskManifest } from '@platform/renderer/release-writer'
import { shopListingOf } from '@platform/renderer/shop-content'
import {
  isValidRoute,
  type Link,
  normalizeStoredDocument,
  type PageData,
  type PageType,
  plainText,
  REQUIRED_PAGE_TYPES,
  SINGLETON_PAGE_TYPES,
  SITESPEC_SCHEMA_VERSION,
  type SiteMotion,
  type SitePageInput,
  type SiteSettings,
  siteMotionSchema,
  siteSettingsSchema,
  type Theme,
  type ThemeOverrides,
  themeOverridesSchema,
} from '@platform/sitespec'
import { CERTIFICATE_WORDS, certificateScopeLine, schemeTitle } from '@/lib/certificate-words'
import { certificateName } from '@/lib/fact-attributes'
import { classifyHighRiskCategory, isInternalFact } from '@/lib/fact-evidence-rule'
import { type OwnSpecNames, type PublishedArticle, withPublishedArticles } from '@/server/article-listing'
import { savedInquiryForm, withoutHiddenFields } from '@/server/inquiry-form-compile'
import { type CompanyNames, companyNames, outdatedNames, readCompanyNames, readSetupNames, storedAtSetup } from '@/server/published-company-names'
import type { AdminSession } from '@/server/session'
import { ownTextTranslation, withOwnNameTranslation } from '@/server/site-own-texts'
import { buyerSpecName, isStoredKeyLabel, knownSpecName, PACK_ENUM_LABELS } from '@/server/spec-names'
import { NUMERIC_FACT_KEYS } from '../app/content/brand/brand-visibility-model.ts'
import { shownNameSql } from './asset-name.ts'
import { NOT_REFUSED, readLogoImage } from './brand-store.ts'
import { type ArticleNeedingCertificate, articlesNeedingCertificate } from './certification-claims.ts'
import { withoutClaimCitations } from './claim-stripping.ts'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim.ts'
import { readStarterCc0Bytes } from './starter-cc0-disk.ts'
import { assertSafeDiskTarget, writeAtomicDiskFile, writeStorefrontObjectToDisk } from './storefront-object-disk.ts'

export { writeStorefrontObjectToDisk }

export interface StorefrontPublishTarget {
  readonly siteEngine: {
    validatePlatformSubdomain(label: string): { readonly allowed: boolean; readonly normalizedLabel: string; readonly reasonCode?: string }
    allocatePlatformSubdomain(tenantId: string, label: string): string
    publishStaticRelease(input: {
      tenantId: string
      releaseId: string
      trustLevel: TrustLevel
      servingState?: 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE'
      redirectMap?: Readonly<Record<string, string>>
      files: Readonly<Record<string, { readonly content: string | Uint8Array; readonly contentType: string }>>
    }): Promise<{ storagePrefix: string }>
    readObject?(input: { tenantId: string; path: string }): Promise<{ body: Uint8Array; meta: StoredObjectMeta } | null>
  }
  readonly storage?: Pick<ObjectStorageAdapter, 'getObject' | 'hasObject'>
  readonly edgeKv?: Pick<EdgeKvAdapter, 'putRoute'> & Partial<Pick<EdgeKvAdapter, 'resolveHost'>>
  readonly now?: () => Date
}

export interface DefaultStorefrontPublishBundle {
  readonly cacheKey: string
  readonly target: StorefrontPublishTarget
  readonly siteEngine: StorefrontPublishTarget['siteEngine']
  readonly storage: ObjectStorageAdapter
  readonly edgeKv: EdgeKvAdapter
  readonly staticRootDir: string | null
}

const globalForStorefront = globalThis as unknown as {
  __platformStorefrontTarget?: StorefrontPublishTarget | null
  __platformDefaultStorefrontBundle?: DefaultStorefrontPublishBundle | null
}

export function configureStorefrontPublishTarget(target: StorefrontPublishTarget | null): void {
  globalForStorefront.__platformStorefrontTarget = target
}

export function getConfiguredStorefrontPublishTarget(): StorefrontPublishTarget | null {
  return globalForStorefront.__platformStorefrontTarget ?? null
}

export function resetDefaultStorefrontPublishBundle(): void {
  globalForStorefront.__platformDefaultStorefrontBundle = null
}

function createDiskMirroredStorage(base: ObjectStorageAdapter, staticRootDir: string): ObjectStorageAdapter {
  const root = path.resolve(staticRootDir)
  const objectFileOf = (objectPath: string): string => path.resolve(root, 'objects', ...objectPath.replace(/^\/+/, '').split('/').filter(Boolean))
  const metaFileOf = (objectPath: string): string => `${objectFileOf(objectPath)}.__meta__.json`

  return {
    ...base,
    async putObject(input) {
      const meta = await base.putObject(input)
      const bytes = typeof input.body === 'string' ? Buffer.from(input.body, 'utf8') : Buffer.from(input.body)
      const objFile = objectFileOf(input.path)
      await writeAtomicDiskFile(root, objFile, bytes)
      await writeAtomicDiskFile(root, metaFileOf(input.path), JSON.stringify(meta))
      return meta
    },
    async hasObject(input) {
      const objFile = objectFileOf(input.path)
      await assertSafeDiskTarget(root, objFile)
      try {
        const [body, rawMeta] = await Promise.all([stat(objFile), readFile(metaFileOf(input.path), 'utf8')])
        return body.size > 0 && (JSON.parse(rawMeta) as StoredObjectMeta).tenantId === input.tenantId
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
        return ((await base.getObject(input))?.body.byteLength ?? 0) > 0
      }
    },
    async getObject(input) {
      const mem = await base.getObject(input)
      if (mem) return mem
      const objFile = objectFileOf(input.path)
      await assertSafeDiskTarget(root, objFile)
      try {
        const [rawBody, rawMeta] = await Promise.all([readFile(objFile), readFile(metaFileOf(input.path), 'utf8')])
        const parsedMeta = JSON.parse(rawMeta) as StoredObjectMeta
        if (parsedMeta.tenantId !== input.tenantId) return null
        return { meta: parsedMeta, body: new Uint8Array(rawBody) }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
  }
}

function createDiskMirroredEdgeKv(base: EdgeKvAdapter, staticRootDir: string): EdgeKvAdapter {
  const root = path.resolve(staticRootDir)
  const routeFileOf = (hostname: string): string => path.resolve(root, 'routes', `${encodeURIComponent(hostname.trim().toLowerCase())}.json`)

  return {
    ...base,
    async putRoute(pointer) {
      await base.putRoute(pointer)
      const routeFile = routeFileOf(pointer.hostname)
      await writeAtomicDiskFile(root, routeFile, JSON.stringify(pointer))
    },
    async resolveHost(hostname) {
      const normalized = hostname.trim().toLowerCase()
      if (!normalized) return null
      const routeFile = routeFileOf(normalized)
      await assertSafeDiskTarget(root, routeFile)
      try {
        const raw = await readFile(routeFile, 'utf8')
        return JSON.parse(raw) as EdgeRoutePointer
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      return base.resolveHost(normalized)
    },
    async deleteRoute(hostname, expectedTenantId) {
      await base.deleteRoute(hostname, expectedTenantId)
      const routeFile = routeFileOf(hostname)
      await assertSafeDiskTarget(root, routeFile)
      try {
        const raw = await readFile(routeFile, 'utf8')
        const existing = JSON.parse(raw) as EdgeRoutePointer
        if (existing.tenantId === expectedTenantId) {
          await rm(routeFile, { force: true })
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
    },
  }
}

const LOCAL_RESERVED_SUBDOMAINS = new Set([
  'admin',
  'api',
  'www',
  'ops',
  'mail',
  'billing',
  'support',
  'cdn',
  'static',
  'edge',
  'worker',
  'storefront',
  'sites',
])
const LOCAL_SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/

function createLocalPublishTargetSiteEngine(params: {
  readonly storage: ObjectStorageAdapter
  readonly edgeKv: EdgeKvAdapter
  readonly rootDomain: string
  readonly staticRootDir: string | null
}): StorefrontPublishTarget['siteEngine'] {
  const trimmedRoot = params.rootDomain.trim().toLowerCase()
  const normalizedRoot = trimmedRoot.replace(/^\.+|\.+$/g, '') || 'sites.neutral-host.test'
  const subdomainsByTenant = new Map<string, Set<string>>()
  const ownerByHostname = new Map<string, string>()

  const validatePlatformSubdomain: StorefrontPublishTarget['siteEngine']['validatePlatformSubdomain'] = (label) => {
    const normalizedLabel = label.trim().toLowerCase()
    if (normalizedLabel.length < 3 || normalizedLabel.length > 63) {
      return { allowed: false, normalizedLabel, reasonCode: 'invalid_length' }
    }
    if (LOCAL_RESERVED_SUBDOMAINS.has(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'reserved_word' }
    }
    if (!LOCAL_SUBDOMAIN_LABEL_RE.test(normalizedLabel)) {
      return { allowed: false, normalizedLabel, reasonCode: 'invalid_chars' }
    }
    return { allowed: true, normalizedLabel }
  }

  return {
    validatePlatformSubdomain,
    allocatePlatformSubdomain(tenantId, label) {
      const check = validatePlatformSubdomain(label)
      if (!check.allowed) {
        throw new AppError('validation_failed', `subdomain "${label}" rejected: ${check.reasonCode ?? 'invalid'}`)
      }
      const baseFqdn = `${check.normalizedLabel}.${normalizedRoot}`
      const existingOwner = ownerByHostname.get(baseFqdn)
      const fqdn =
        existingOwner && existingOwner !== tenantId
          ? `${check.normalizedLabel.slice(0, 54).replace(/-+$/g, '')}-${tenantId.slice(0, 8).toLowerCase()}.${normalizedRoot}`
          : baseFqdn
      ownerByHostname.set(fqdn, tenantId)
      let bucket = subdomainsByTenant.get(tenantId)
      if (!bucket) {
        bucket = new Set<string>()
        subdomainsByTenant.set(tenantId, bucket)
      }
      bucket.add(fqdn)
      return fqdn
    },
    async publishStaticRelease(input) {
      const storagePrefix = `releases/${input.tenantId}/${input.releaseId}`
      for (const [rawPath, file] of Object.entries(input.files)) {
        const cleanRelPath = rawPath.replace(/^\/+/, '')
        await params.storage.putObject({
          tenantId: input.tenantId,
          path: `${storagePrefix}/${cleanRelPath}`,
          body: file.content,
          contentType: file.contentType,
        })
      }
      // the storefront server takes redirects, trust level and serving state from this file, so it is there before the route switches
      if (params.staticRootDir) {
        const manifest: StaticReleaseDiskManifest = {
          schemaVersion: 1,
          tenantId: input.tenantId,
          releaseId: input.releaseId,
          hostname: [...(subdomainsByTenant.get(input.tenantId) ?? [])].at(-1) ?? `${input.tenantId.slice(0, 8)}.${normalizedRoot}`,
          storagePrefix,
          trustLevel: input.trustLevel,
          servingState: input.servingState ?? 'NORMAL',
          redirectMap: { ...input.redirectMap },
          filePaths: Object.keys(input.files)
            .map((f) => f.replace(/^\/+/, ''))
            .sort(),
          writtenAtIso: new Date().toISOString(),
        }
        await writeAtomicDiskFile(
          params.staticRootDir,
          path.resolve(params.staticRootDir, 'releases', input.tenantId, `${input.releaseId}.manifest.json`),
          JSON.stringify(manifest),
        )
      }
      for (const hostname of subdomainsByTenant.get(input.tenantId) ?? []) {
        await params.edgeKv.putRoute({
          hostname,
          tenantId: input.tenantId,
          releaseId: input.releaseId,
          storagePrefix,
        })
      }
      return { storagePrefix }
    },
    readObject(input) {
      return params.storage.getObject(input)
    },
  }
}

function isStorefrontPublishTargetDisabled(): boolean {
  const raw = (process.env.STOREFRONT_PUBLISH_TARGET_DISABLED ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

export function getDefaultStorefrontPublishBundle(): DefaultStorefrontPublishBundle | null {
  if (isStorefrontPublishTargetDisabled()) {
    return null
  }
  const rawProfile = (process.env.APP_PROFILE ?? 'local').trim().toLowerCase() || 'local'
  const staticRootRaw = (process.env.STOREFRONT_STATIC_ROOT ?? '').trim()
  const isLiveProfile = rawProfile === 'staging' || rawProfile === 'production' || rawProfile === 'prod'

  // staging / production 未显式注入真实 StorefrontPublishTarget 且未配置 STOREFRONT_STATIC_ROOT 时失败关闭，绝不静默落内存或谎报上线成功
  if (isLiveProfile && !staticRootRaw) {
    return null
  }

  const rootDomain = (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim() || 'sites.neutral-host.test'
  const adminDomain = (process.env.ADMIN_CONTROL_PLANE_DOMAIN ?? '').trim() || 'admin.neutral-host.test'
  const staticRootDir = staticRootRaw ? path.resolve(staticRootRaw) : null
  const cacheKey = `${rawProfile}::${staticRootDir ?? ''}::${rootDomain}::${adminDomain}`

  const existing = globalForStorefront.__platformDefaultStorefrontBundle
  if (existing && existing.cacheKey === cacheKey) {
    return existing
  }

  const suite = createAdapterSuite({ profile: 'local' })
  const storage = staticRootDir ? createDiskMirroredStorage(suite.storage, staticRootDir) : suite.storage
  const edgeKv = staticRootDir ? createDiskMirroredEdgeKv(suite.edgeKv, staticRootDir) : suite.edgeKv
  const siteEngine = createLocalPublishTargetSiteEngine({ storage, edgeKv, rootDomain, staticRootDir })

  const bundle: DefaultStorefrontPublishBundle = {
    cacheKey,
    target: {
      siteEngine,
      storage,
      edgeKv,
    },
    siteEngine,
    storage,
    edgeKv,
    staticRootDir,
  }
  globalForStorefront.__platformDefaultStorefrontBundle = bundle
  return bundle
}

export function resolveEffectiveStorefrontPublishTarget(explicitOption?: StorefrontPublishTarget | null): StorefrontPublishTarget | null {
  if (explicitOption !== undefined) {
    return explicitOption
  }
  const configured = getConfiguredStorefrontPublishTarget()
  if (configured) {
    return configured
  }
  return getDefaultStorefrontPublishBundle()?.target ?? null
}

export interface ResolvedMerchantBuyerQuoteLinks {
  readonly storefrontBaseUrl: string
  readonly buyerViewUrl: string
  readonly buyerCheckoutUrl: string
}

const VALID_ACTIVE_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/** 线上版本里真的有这个语种的报价页吗：按边缘路由指向的发布目录查文件。查不到一律算没有（不带前缀的链接总是可用） */
export async function hasPublishedQuoteLocale(params: {
  readonly tenantId: string
  readonly hostnames: readonly string[]
  readonly locale: string
  readonly target?: StorefrontPublishTarget | null
}): Promise<boolean> {
  const target = resolveEffectiveStorefrontPublishTarget(params.target)
  if (!target?.storage || !target.edgeKv?.resolveHost || !isSiteLocale(params.locale)) return false
  for (const hostname of params.hostnames) {
    const route = await target.edgeKv.resolveHost(hostname)
    if (route?.tenantId !== params.tenantId) continue
    const page = `${route.storagePrefix.replace(/\/+$/, '')}/${params.locale}/quote/index.html`
    return (await target.storage.getObject({ tenantId: params.tenantId, path: page })) !== null
  }
  return false
}

export function buildMerchantBuyerQuoteLinks(params: {
  readonly tenantId: string
  readonly tenantSlug: string
  readonly buyerToken: string
  readonly activePrimaryHostname?: string | null
  readonly locale?: string | null
  readonly defaultLocale?: string | null
  readonly target?: StorefrontPublishTarget | null
}): ResolvedMerchantBuyerQuoteLinks {
  const token = params.buyerToken.trim()
  if (token.length < 20 || token.length > 256 || /[\s\0]/.test(token)) {
    throw new AppError('invalid_input', 'Invalid buyer quote token')
  }

  let hostname = ''
  const customHost = (params.activePrimaryHostname ?? '').trim().toLowerCase().replace(/\.+$/, '')
  if (customHost && customHost.length <= 253 && VALID_ACTIVE_HOSTNAME_RE.test(customHost)) {
    hostname = customHost
  } else {
    const effectiveTarget = resolveEffectiveStorefrontPublishTarget(params.target)
    const fallbackLabel = `merchant-${
      params.tenantId
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 8)
        .toLowerCase() || 'site'
    }`
    if (effectiveTarget) {
      const check = effectiveTarget.siteEngine.validatePlatformSubdomain(params.tenantSlug)
      const subLabel = check.allowed ? check.normalizedLabel : fallbackLabel
      hostname = effectiveTarget.siteEngine.allocatePlatformSubdomain(params.tenantId, subLabel)
    } else {
      const rawSlug = params.tenantSlug.trim().toLowerCase()
      const validSlug =
        rawSlug.length >= 3 && rawSlug.length <= 63 && !LOCAL_RESERVED_SUBDOMAINS.has(rawSlug) && LOCAL_SUBDOMAIN_LABEL_RE.test(rawSlug)
          ? rawSlug
          : fallbackLabel
      const rootDomain =
        (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '')
          .trim()
          .toLowerCase()
          .replace(/^\.+|\.+$/g, '') || 'sites.neutral-host.test'
      hostname = `${validSlug}.${rootDomain}`
    }
  }

  const storefrontBaseUrl = `https://${hostname}`
  const defaultLoc: SiteLocale = params.defaultLocale && isSiteLocale(params.defaultLocale) ? params.defaultLocale : 'en'
  const quoteLoc: SiteLocale | null = params.locale && isSiteLocale(params.locale) ? params.locale : null
  const localePrefix = quoteLoc && quoteLoc !== defaultLoc ? `/${quoteLoc}` : ''
  const encodedToken = encodeURIComponent(token)

  return {
    storefrontBaseUrl,
    buyerViewUrl: `${storefrontBaseUrl}${localePrefix}/quote?token=${encodedToken}`,
    buyerCheckoutUrl: `${storefrontBaseUrl}${localePrefix}/quote/checkout?token=${encodedToken}`,
  }
}

type PersistedPageDoc = { schemaVersion?: number; locales?: Record<string, PageData> }

interface TenantRow {
  slug: string
  legal_name: string
  display_name_zh: string | null
  industry_pack: string
  trust_level: string | null
  site_status: string | null
}

interface CompanyProfileRow {
  readonly contacts: Partial<Record<'phone' | 'email' | 'address', { readonly value: string; readonly public: boolean }>> | null
  readonly fieldVisibility: Partial<Record<'companyName' | 'numericFacts' | 'brandIdentity', 'public' | 'private'>> | null
}

interface SiteRow {
  default_locale: string
  locales: string[]
  settings: Record<string, unknown> | null
}

interface PageRow {
  id: string
  route: string
  page_type: string
  draft_data: PersistedPageDoc | null
}

interface ProductRow {
  id: string
  category_id: string | null
  sku: string | null
  model_no: string | null
  name_zh: string
  slug: string
  price_display: string
}

interface ProductVariantRow {
  id: string
  product_id: string
  model_no: string
  sku: string | null
}

interface ProductSettingRow {
  price_display: string
  show_moq: boolean
}

interface ProductCategoryRow {
  id: string
  parent_id: string | null
  name_zh: string
  slug: string
  sort_order: number
  names: Record<string, string> | null
}

interface ProductCopyRow {
  product_id: string
  locale: string
  title: string
  description: string | null
  selling_points: string[] | null
  applications: string[] | null
}

interface ProductFactRow {
  id: string
  subject_id: string
  attribute_key: string
  custom_names: Record<string, string> | null
}

interface ConfirmedTenantFactRow {
  id: string
  subject_type: string
  subject_id: string | null
  attribute_key: string
  value: unknown
  status: string
  confirmed_by: string | null
  valid_until: string | null
  risk_level: string
  custom_names: Record<string, string> | null
  has_passed_evidence: boolean
  own_claim_shown: boolean
}

interface PassedFactEvidenceRow {
  fact_id: string
  kind: string
  certificate_id: string | null
  source_file_id: string | null
  check_status: string
}

interface ActiveCertificateRow {
  id: string
  scheme_code: string
  cert_number: string
  standard: string | null
  issuer: string | null
  applicable_models: string[] | null
  holder_name: string
  holder_is_self: boolean
  claim_scope: string
  valid_until: string | null
  display_asset_storage_key: string | null
  display_asset_id?: string | null
  display_asset_mime_type?: string | null
  display_asset_public?: boolean
}

interface ConfirmedProductAssetDownloadRow {
  product_id: string
  asset_id: string
  role: 'DATASHEET' | 'MANUAL' | 'PHOTOMETRIC'
  sort_order: number
  product_status: string
  storage_key: string
  mime_type: string
  size_bytes: string
  alt_text: Record<string, string> | null
  source_file_name: string | null
  source_scan_status: string | null
  public_approved?: boolean
}

interface PublicSourceFileDownloadRow {
  id: string
  kind: string
  file_name: string
  mime_type: string
  size_bytes: string
  storage_key: string
  category: string | null
}

interface PublicPhotoRow {
  asset_id: string
  asset_storage_key: string
  source_storage_key: string
  alt_text: Record<string, string> | null
  rendition_format: 'WEBP' | 'AVIF' | 'PNG' | 'JPEG'
  rendition_width: number | null
  rendition_height: number | null
  rendition_storage_key: string
  rendition_mime_type: string
}

interface QualifiedProductMainPhotoRow extends PublicPhotoRow {
  product_id: string
}

export interface AuthoredSpecPageEntry {
  readonly id: string | null
  readonly route: string
  readonly locale: SiteLocale
  readonly document: PageData
}

export interface ReleaseBrandSnapshot {
  readonly hadRow: boolean
  readonly logoAssetId: string | null
  readonly designTokens: Readonly<Record<string, unknown>>
  readonly tone: string | null
}

export interface ReleaseThemeSnapshot {
  readonly id: string
  readonly overrides?: ThemeOverrides
}

export interface ReleaseVisualSnapshot {
  readonly theme?: ReleaseThemeSnapshot | null
  readonly brand?: ReleaseBrandSnapshot | null
}

export interface AssembledMerchantSitePayload {
  readonly defaultLocale: SiteLocale
  readonly locales: readonly SiteLocale[]
  readonly tenantSlug: string
  readonly trustLevel: TrustLevel
  readonly servingState: 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE'
  readonly theme: Theme
  readonly visualSnapshot: {
    readonly theme: ReleaseThemeSnapshot
    readonly brand: ReleaseBrandSnapshot
  }
  readonly siteSpec: SiteSpec
  readonly authoredSpecPages: readonly AuthoredSpecPageEntry[]
  readonly generatedCatalogPages: readonly SitePageInput[]
  /** What the list at /products is filled with, in the active language; absent while nothing is on sale */
  readonly shopListing?: { readonly totalCount: number; readonly items: readonly Readonly<Record<string, unknown>>[] }
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
  readonly binaryFiles?: Readonly<Record<string, { readonly content: Uint8Array; readonly contentType: string }>>
  readonly filesOnRequest?: Readonly<Record<string, { readonly storageKey: string; readonly contentType: string }>>
  /** The photos and files whose bytes go into the release because the merchant made them public. */
  readonly approvedFiles?: ApprovedFiles
  readonly buyerPages: BuyerPagesCompileInput
  /** /seo/redirects rules, compiled into the release for the edge to answer with 301 */
  readonly redirectMap?: Readonly<Record<string, string>>
  /** Saved in the form designer; absent when the merchant never configured the form */
  readonly inquiryForm?: ReturnType<typeof savedInquiryForm>
  /** D5-01 the merchant turned website chat on (/live-chat) */
  readonly enableStorefrontChat?: boolean
  /** Stored with the release: with its page documents, all that is needed to publish the live site again without the drafts */
  readonly releaseSite?: ReleaseSiteRecord
  /** Usable certificate facts: an "all certificates" wall lists them without referencing any of them. */
  readonly certificateFacts?: ReadonlyMap<string, FactRecord>
  /** Facts for company figures the merchant set to "not on the website". */
  readonly hiddenFactIds?: ReadonlySet<string>
  /** cost, margin and supplier facts left out of this release, recorded with its specification */
  readonly internalFactIds?: ReadonlySet<string>
  /** certification facts that may not be said in the merchant's own name */
  readonly claimOnlyFactIds?: ReadonlySet<string>
  /** Content hub articles whose pages buyers may find from the site. */
  readonly articles?: readonly PublishedArticle[]
  /** Articles kept off this release because a certification they name has no checked certificate */
  readonly omittedArticles?: readonly ArticleNeedingCertificate[]
  /** pictures the pages place or active products show; `omittedPicturesOf` tells which of them visitors will not see */
  readonly pictureCandidates?: readonly PictureCandidate[]
  /** false when no stored file could be read at all: a picture left out then says nothing about its file */
  readonly picturesReadable?: boolean
  /** The merchant's own specification names, translated where they were translated. */
  readonly ownSpecNames?: OwnSpecNames
  /** Sign-up labels and names no longer in use: never a heading on the published site. */
  readonly replacedHeadings?: ReadonlySet<string>
}

export interface MerchantBuyerPagesCategorySource {
  readonly id: string
  readonly parentId?: string | null
  readonly nameZh: string
  readonly slug?: string
  readonly sortOrder?: number
  readonly names?: Readonly<Record<string, string>> | null
}

export interface MerchantBuyerPagesFactSource {
  readonly id: string
  readonly subjectType: string
  readonly subjectId: string | null
  readonly attributeKey: string
  readonly label?: string | null
  readonly value: unknown
  readonly status: string
  readonly confirmedBy?: string | null
  readonly validUntil?: string | null
  readonly riskLevel?: string | null
  readonly hasPassedEvidence?: boolean
}

export interface MerchantBuyerPagesFactEvidenceSource {
  readonly factId: string
  readonly kind: string
  readonly certificateId?: string | null
  readonly sourceFileId?: string | null
  readonly checkStatus: string
}

export interface MerchantBuyerPagesCertificateSource {
  readonly id: string
  readonly schemeCode: string
  readonly certNumber: string
  readonly standard?: string | null
  readonly issuer?: string | null
  readonly applicableModels?: readonly string[]
  readonly holderName: string
  readonly holderIsSelf?: boolean
  readonly claimScope?: string
  readonly validUntil?: string | null
  readonly downloadHref?: string | null
  readonly linkedProductIds?: readonly string[]
}

export interface MerchantBuyerPagesDownloadSource {
  readonly id: string
  readonly title: string
  readonly format: 'IES' | 'PDF' | 'CAD' | 'DOC'
  readonly sizeLabel: string
  readonly category: string
  readonly href: string
  readonly confirmed?: boolean
  readonly productStatus?: string | null
  readonly rightsClean?: boolean
  readonly validUntil?: string | null
}

export interface MerchantBuyerPagesFaqSource {
  readonly question: string
  readonly answer: string
  readonly referencedFactIds?: readonly string[]
  readonly confirmed?: boolean
  readonly validUntil?: string | null
}

export interface MerchantBuyerPagesSource {
  readonly brandName: string
  readonly legalEntityName: string
  readonly contactEmail: string
  readonly defaultLocale?: SiteLocale
  readonly utcToday?: string
  readonly industryPack?: string | null
  readonly showMoq?: boolean
  readonly products: readonly {
    readonly id: string
    /** the sku above is an id stand-in: the product has none of its own */
    readonly noBasket?: boolean
    readonly sku: string
    readonly modelNo?: string | null
    readonly variantModels?: readonly string[]
    readonly variantIds?: readonly string[]
    readonly name: string
    readonly categoryId?: string | null
    readonly status?: string | null
    readonly priceDisplay?: string | null
    readonly hasConfirmedPriceTier?: boolean
    readonly detailHref: string
  }[]
  readonly categories?: readonly MerchantBuyerPagesCategorySource[]
  readonly facts?: readonly MerchantBuyerPagesFactSource[]
  readonly factEvidences?: readonly MerchantBuyerPagesFactEvidenceSource[]
  readonly certificates?: readonly MerchantBuyerPagesCertificateSource[]
  /** certification facts that may only back the certificates page, never read as the merchant's own figure */
  readonly claimOnlyFactIds?: ReadonlySet<string>
  readonly downloads?: readonly MerchantBuyerPagesDownloadSource[]
  readonly faqs?: readonly MerchantBuyerPagesFaqSource[]
}

type CatalogCategoryNode = NonNullable<BuyerPagesCompileInput['catalog']>['categories'][number]
type DownloadFormat = MerchantBuyerPagesDownloadSource['format']

const FAQ_ATTRIBUTE_KEY_RE = /^(?:x_)?faq_/i
const PRIVATE_CONTACT_KEY_RE = /^(?:x_)?contact_(?:phone|email|whatsapp|wechat|address)$/i
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/
function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return /\s/.test(value)
}
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

function formatBuyerFactValue(value: unknown, locale: string): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value !== 'object' || Array.isArray(value)) return ''
  const v = value as Record<string, unknown>
  if (typeof v.text === 'string') return v.text.trim()
  if (typeof v.n === 'number') {
    const unit = typeof v.unit === 'string' && v.unit.trim().length > 0 ? ` ${v.unit.trim()}` : ''
    return `${v.n}${unit}`
  }
  if (typeof v.min === 'number' || typeof v.max === 'number') {
    const unit = typeof v.unit === 'string' && v.unit.trim().length > 0 ? ` ${v.unit.trim()}` : ''
    if (typeof v.min === 'number' && typeof v.max === 'number') return `${v.min}–${v.max}${unit}`
    if (typeof v.min === 'number') return `>= ${v.min}${unit}`
    return `<= ${v.max}${unit}`
  }
  if (typeof v.code === 'string') return v.code.trim()
  if (typeof v.date === 'string') return v.date.trim()
  if (typeof v.b === 'boolean') return formatFactValue({ t: 'boolean', b: v.b }, locale)
  if (Array.isArray(v.items)) {
    return v.items
      .map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item).trim() : ''))
      .filter(Boolean)
      .join(', ')
  }
  return ''
}

function resolveLocalizedName(names: Readonly<Record<string, string>> | null | undefined, locale: SiteLocale, fallback: string, maxLen = 80): string {
  const candidates = [names?.[locale], names?.en, names?.['zh-CN'], fallback]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return sanitizePlainText(c, maxLen)
    }
  }
  return sanitizePlainText(fallback, maxLen)
}

function normalizePublicHref(rawHref: string): string {
  const trimmed = rawHref.trim()
  if (!trimmed || hasControlOrWhitespace(trimmed)) return ''
  // 拦截协议相对地址（//evil.example 或 /\evil.example）与路径穿越段（..）
  if (/^\/[/\\]/.test(trimmed) || /(?:^|\/)\.\.(?:\/|$)/.test(trimmed)) return ''
  if (URI_SCHEME_RE.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return ''
    try {
      const parsed = new URL(trimmed)
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname || parsed.username || parsed.password) {
        return ''
      }
      return trimmed
    } catch {
      return ''
    }
  }
  if (trimmed.startsWith('/')) return trimmed
  return `/${trimmed}`
}

function formatByteSizeLabel(rawBytes: string | number): string {
  const parsed = typeof rawBytes === 'number' ? rawBytes : Number.parseInt(rawBytes, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return 'Document'
  if (parsed < 1024) return `${parsed} B`
  if (parsed < 1024 * 1024) return `${Math.max(1, Math.round(parsed / 1024))} KB`
  return `${(parsed / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

function inferDownloadFormat(params: { role?: string | null; mimeType?: string | null; fileNameOrKey?: string | null }): DownloadFormat {
  const key = (params.fileNameOrKey ?? '').trim().toLowerCase()
  const mime = (params.mimeType ?? '').trim().toLowerCase()
  if (params.role === 'PHOTOMETRIC' || key.endsWith('.ies') || key.endsWith('.ldt') || mime.includes('ies')) {
    return 'IES'
  }
  if (key.endsWith('.dwg') || key.endsWith('.dxf') || key.endsWith('.step') || key.endsWith('.stp') || key.endsWith('.cad')) {
    return 'CAD'
  }
  if (mime === 'application/pdf' || key.endsWith('.pdf') || params.role === 'DATASHEET' || params.role === 'MANUAL') {
    return 'PDF'
  }
  return 'DOC'
}

function isDateUnexpiredUtc(validUntil: string | null | undefined, utcToday: string): boolean {
  if (validUntil === null || validUntil === undefined || validUntil === '') return true
  return isFactUsable({ status: 'CONFIRMED', valid_until: validUntil }, utcToday)
}

/** 将商户真实租户信息、三级分类树、人类已确认未过期的证书与事实、下载附件与 FAQ 组装为 @platform/renderer 的 BuyerPagesCompileInput */
export function buildMerchantBuyerPagesInput(source: MerchantBuyerPagesSource): BuyerPagesCompileInput {
  const industry = parseIndustry(source.industryPack) ?? 'lighting'
  const locale: SiteLocale = source.defaultLocale && isSiteLocale(source.defaultLocale) ? source.defaultLocale : 'en'
  const utcToday = source.utcToday && ISO_DAY_RE.test(source.utcToday) ? source.utcToday : new Date().toISOString().slice(0, 10)
  const showMoq = source.showMoq !== false

  const activeProducts = source.products.filter((p) => p.status === undefined || p.status === null || p.status === 'ACTIVE')
  const activeProductIds = new Set(activeProducts.map((p) => p.id))
  const productIdByVariantId = new Map<string, string>()
  for (const prod of activeProducts) {
    for (const vid of prod.variantIds ?? []) {
      productIdByVariantId.set(vid, prod.id)
    }
  }

  const expiredCertIds = new Set<string>()
  for (const cert of source.certificates ?? []) {
    if (!isDateUnexpiredUtc(cert.validUntil, utcToday)) {
      expiredCertIds.add(cert.id)
    }
  }

  const passedEvidences = (source.factEvidences ?? []).filter((e) => {
    if (e.checkStatus !== 'PASSED') return false
    const hasValidCert = Boolean(e.certificateId && !expiredCertIds.has(e.certificateId))
    const hasSourceFile = Boolean(e.sourceFileId)
    return hasValidCert || hasSourceFile
  })
  const passedEvidenceFactIds = new Set(passedEvidences.map((e) => e.factId.toLowerCase()))

  // 1. 严格筛选人类已确认（CONFIRMED）且未到期（valid_until IS NULL OR valid_until > utcToday）的有效事实
  const usableFacts: MerchantBuyerPagesFactSource[] = []
  const usableFactsById = new Map<string, MerchantBuyerPagesFactSource>()
  for (const fact of source.facts ?? []) {
    if (typeof fact.status !== 'string' || fact.status.toUpperCase() !== 'CONFIRMED') continue
    if (fact.confirmedBy !== undefined && (fact.confirmedBy === null || fact.confirmedBy.trim().length === 0)) continue
    if (!isDateUnexpiredUtc(fact.validUntil, utcToday)) continue
    const requiresHighEvidence = fact.riskLevel === 'HIGH' || fact.subjectType === 'CERTIFICATE'
    if (
      requiresHighEvidence &&
      (fact.hasPassedEvidence === false ||
        (fact.hasPassedEvidence !== true && source.factEvidences !== undefined && !passedEvidenceFactIds.has(fact.id.toLowerCase())))
    ) {
      continue
    }
    usableFacts.push(fact)
    usableFactsById.set(fact.id.toLowerCase(), fact)
  }

  // 2. 构建真库最多三级产品分类树（含排序、多语名称与子树上架商品计数）及每个分类的祖先路径
  const rawCategories = [...(source.categories ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))
  const categoryById = new Map<string, MerchantBuyerPagesCategorySource>()
  const categoryNameById = new Map<string, string>()
  const childrenByParent = new Map<string | null, MerchantBuyerPagesCategorySource[]>()
  for (const cat of rawCategories) {
    categoryById.set(cat.id, cat)
    categoryNameById.set(cat.id, resolveLocalizedName(cat.names, locale, cat.nameZh, 80))
  }
  for (const cat of rawCategories) {
    const parentKey = cat.parentId && categoryById.has(cat.parentId) && cat.parentId !== cat.id ? cat.parentId : null
    const bucket = childrenByParent.get(parentKey) ?? []
    bucket.push(cat)
    childrenByParent.set(parentKey, bucket)
  }

  const directProductCountByCat = new Map<string, number>()
  for (const prod of activeProducts) {
    if (prod.categoryId && categoryById.has(prod.categoryId)) {
      directProductCountByCat.set(prod.categoryId, (directProductCountByCat.get(prod.categoryId) ?? 0) + 1)
    }
  }

  const buildCategoryNodes = (parentId: string | null, depth: number, ancestry: ReadonlySet<string>): CatalogCategoryNode[] => {
    if (depth > 3) return []
    const siblings = childrenByParent.get(parentId) ?? []
    const nodes: CatalogCategoryNode[] = []
    for (const cat of siblings) {
      if (ancestry.has(cat.id)) continue
      const nextAncestry = new Set(ancestry)
      nextAncestry.add(cat.id)
      const childNodes = buildCategoryNodes(cat.id, depth + 1, nextAncestry)
      const childSum = childNodes.reduce((acc, child) => acc + child.count, 0)
      const count = (directProductCountByCat.get(cat.id) ?? 0) + childSum
      nodes.push({
        id: cat.id,
        name: categoryNameById.get(cat.id) ?? sanitizePlainText(cat.nameZh, 80),
        count,
        ...(childNodes.length > 0 ? { children: childNodes } : {}),
      })
    }
    return nodes
  }
  const categoryTree = buildCategoryNodes(null, 1, new Set())

  const resolveCategoryPath = (categoryId: string | null | undefined): readonly string[] => {
    if (!categoryId || !categoryById.has(categoryId)) return []
    const chain: string[] = []
    const seen = new Set<string>()
    let curId: string | null | undefined = categoryId
    while (curId && categoryById.has(curId) && !seen.has(curId) && chain.length < 3) {
      seen.add(curId)
      const cat = categoryById.get(curId)
      if (!cat) break
      chain.unshift(categoryNameById.get(curId) ?? sanitizePlainText(cat.nameZh, 80))
      curId = cat.parentId
    }
    return chain
  }

  // 3. 核验已确认且未到期的证书（certificate 本身不对外，必须有已确认且未过期的事实支撑，且证书与事实均未到 UTC 到期日）
  interface VerifiedCertificateEntry {
    readonly cert: MerchantBuyerPagesCertificateSource
    readonly schemeLabel: string
    readonly effectiveValidUntil: string
    readonly linkedProducts: ReadonlySet<string>
  }

  const verifiedCerts: VerifiedCertificateEntry[] = []
  for (const cert of source.certificates ?? []) {
    if (!isDateUnexpiredUtc(cert.validUntil, utcToday)) continue

    const directCertFacts = usableFacts.filter((f) => f.subjectType === 'CERTIFICATE' && f.subjectId === cert.id)
    const evidenceLinkedFacts = passedEvidences
      .filter((e) => e.certificateId === cert.id)
      .map((e) => usableFactsById.get(e.factId.toLowerCase()))
      .filter((f): f is MerchantBuyerPagesFactSource => {
        if (!f) return false
        if (f.subjectType === 'PRODUCT') return Boolean(f.subjectId && activeProductIds.has(f.subjectId))
        if (f.subjectType === 'VARIANT') return Boolean(f.subjectId && productIdByVariantId.has(f.subjectId))
        return f.subjectType === 'COMPANY' || f.subjectType === 'FACTORY' || f.subjectType === 'CERTIFICATE'
      })

    const backingFacts = [...directCertFacts, ...evidenceLinkedFacts]
    if (backingFacts.length === 0) continue

    const expiryCandidates = [cert.validUntil, ...backingFacts.map((f) => f.validUntil)].filter((d): d is string => typeof d === 'string' && ISO_DAY_RE.test(d))
    expiryCandidates.sort()
    const effectiveValidUntil = expiryCandidates[0] ?? '—'
    if (effectiveValidUntil !== '—' && !isDateUnexpiredUtc(effectiveValidUntil, utcToday)) continue

    const linkedProducts = new Set<string>((cert.linkedProductIds ?? []).filter((pid) => activeProductIds.has(pid)))
    for (const f of evidenceLinkedFacts) {
      if (f.subjectType === 'PRODUCT' && f.subjectId && activeProductIds.has(f.subjectId)) {
        linkedProducts.add(f.subjectId)
      } else if (f.subjectType === 'VARIANT' && f.subjectId) {
        const parentPid = productIdByVariantId.get(f.subjectId)
        if (parentPid) linkedProducts.add(parentPid)
      }
    }
    const modelTokens = new Set((cert.applicableModels ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean))
    if (modelTokens.size > 0 && (directCertFacts.length > 0 || evidenceLinkedFacts.some((f) => f.subjectType !== 'PRODUCT' && f.subjectType !== 'VARIANT'))) {
      for (const prod of activeProducts) {
        const candidateTokens = [prod.sku, prod.modelNo ?? '', ...(prod.variantModels ?? [])].map((t) => t.trim().toLowerCase()).filter(Boolean)
        if (candidateTokens.some((tok) => modelTokens.has(tok))) {
          linkedProducts.add(prod.id)
        }
      }
    }

    verifiedCerts.push({
      cert,
      schemeLabel: sanitizePlainText(
        certificateName(`cert_${cert.schemeCode.toLowerCase()}`) ??
          // a certification of the merchant's own naming is called what the merchant calls it
          (cert.schemeCode === 'CERT' || cert.schemeCode.startsWith('OWN_') ? backingFacts.find((f) => f.label)?.label : undefined) ??
          schemeTitle(cert.schemeCode),
        40,
      ),
      effectiveValidUntil,
      linkedProducts,
    })
  }

  // product badges and the filter print the bare name: a certificate someone else holds says so beside it (B2-09)
  const heldByPartner = ({ cert }: VerifiedCertificateEntry) =>
    cert.claimScope === 'MADE_BY_HOLDER' || (cert.holderIsSelf === false && cert.claimScope !== 'AS_HOLDER')
  // what each element naming a certificate carries, so the storefront drops it when the certificate ends
  const markOf = (entry: VerifiedCertificateEntry) =>
    `${entry.cert.id}:${ISO_DAY_RE.test(entry.effectiveValidUntil) ? entry.effectiveValidUntil : ''}:${heldByPartner(entry) ? 'p' : 'o'}`
  const marksByName = (entries: readonly VerifiedCertificateEntry[]) =>
    Object.fromEntries(
      entries.map((e) => [
        e.schemeLabel,
        entries
          .filter((o) => o.schemeLabel === e.schemeLabel)
          .map(markOf)
          .join(' '),
      ]),
    )
  const certificationsIn = (language: SiteLocale): NonNullable<BuyerPagesCompileInput['factory']>['certifications'] =>
    verifiedCerts.map((entry) => {
      const words = CERTIFICATE_WORDS[language]
      const { cert, schemeLabel, effectiveValidUntil } = entry
      const dlHref = cert.downloadHref ? normalizePublicHref(cert.downloadHref) : ''
      return {
        name: schemeLabel,
        certificateNo: sanitizePlainText(cert.certNumber, 80),
        issuer: sanitizePlainText(cert.issuer?.trim() ?? '', 80),
        validUntil: effectiveValidUntil,
        mark: markOf(entry),
        scopeNote: sanitizePlainText(certificateScopeLine(words, cert) || schemeLabel, 220),
        ...(dlHref ? { downloadHref: dlHref } : {}),
      }
    })
  const factoryCertifications = certificationsIn(locale)
  const ownLabels = new Set(verifiedCerts.filter((entry) => !heldByPartner(entry)).map((entry) => entry.schemeLabel))
  const partnerCerts = verifiedCerts.filter((entry) => heldByPartner(entry) && !ownLabels.has(entry.schemeLabel))
  const holdersIn = (language: SiteLocale) =>
    Object.fromEntries(
      partnerCerts.map((entry) => [entry.schemeLabel, `${CERTIFICATE_WORDS[language].madeBy} (${sanitizePlainText(entry.cert.holderName, 120)})`]),
    )

  // 4. 组装上架商品（categoryPath / 已确认认证徽章 / MOQ / 功率 / 已确认公开阶梯价标识）
  const productFactsByProduct = new Map<string, MerchantBuyerPagesFactSource[]>()
  const figureFacts = usableFacts.filter((f) => !source.claimOnlyFactIds?.has(f.id))
  for (const f of figureFacts) {
    if (f.subjectType === 'PRODUCT' && f.subjectId) {
      const bucket = productFactsByProduct.get(f.subjectId) ?? []
      bucket.push(f)
      productFactsByProduct.set(f.subjectId, bucket)
    }
  }

  const allProductCertFilterSet = new Set<string>()
  const resolveCategoryIds = (categoryId: string | null | undefined): readonly string[] => {
    const ids: string[] = []
    let curId = categoryId
    while (curId && categoryById.has(curId) && !ids.includes(curId)) {
      ids.push(curId)
      curId = categoryById.get(curId)?.parentId
    }
    return ids
  }

  const catalogProducts = activeProducts.map((p) => {
    const pFacts = productFactsByProduct.get(p.id) ?? []
    const moqFact = showMoq ? pFacts.find((f) => f.attributeKey === 'moq' || f.attributeKey === 'min_order_qty') : undefined
    const moqDisplay = moqFact ? formatBuyerFactValue(moqFact.value, locale) : ''
    const moqLabel = moqDisplay ? sanitizePlainText(moqDisplay.toUpperCase().startsWith('MOQ') ? moqDisplay : `MOQ ${moqDisplay}`, 60) : ''

    const powerFact = pFacts.find((f) => f.attributeKey === 'wattage' || f.attributeKey === 'rated_power' || f.attributeKey === 'power')
    const powerDisplay = powerFact ? formatBuyerFactValue(powerFact.value, locale) : ''
    const powerLabel = powerDisplay ? sanitizePlainText(powerDisplay, 40) : undefined

    const prodCertSet = new Set<string>()
    for (const vc of verifiedCerts) {
      if (vc.linkedProducts.has(p.id)) {
        prodCertSet.add(vc.schemeLabel)
        allProductCertFilterSet.add(vc.schemeLabel)
      }
    }
    const tieredPricingConfirmed = p.priceDisplay !== 'INQUIRY' && p.hasConfirmedPriceTier === true

    return {
      id: p.id,
      sku: p.sku,
      ...(p.noBasket ? { noBasket: true } : {}),
      name: p.name,
      categoryPath: resolveCategoryPath(p.categoryId),
      categoryIds: resolveCategoryIds(p.categoryId),
      ...(powerLabel ? { powerLabel } : {}),
      certifications: [...prodCertSet],
      ...(prodCertSet.size ? { certificationMarks: marksByName(verifiedCerts.filter((vc) => vc.linkedProducts.has(p.id))) } : {}),
      moqLabel,
      ...(tieredPricingConfirmed ? { tieredPricingConfirmed: true } : {}),
      detailHref: p.detailHref,
    }
  })

  for (const vc of verifiedCerts) {
    allProductCertFilterSet.add(vc.schemeLabel)
  }
  const certificationFilters = [...allProductCertFilterSet]

  // 5. 组装工厂/企业级已确认未过期核心指标（排除自定义 FAQ 问答事实与非公开联系方式键）
  const marksOfFact = (factId: string) =>
    verifiedCerts
      .filter((entry) => passedEvidences.some((e) => e.certificateId === entry.cert.id && e.factId.toLowerCase() === factId.toLowerCase()))
      .map(markOf)
      .join(' ')
  const confirmedMetrics: NonNullable<BuyerPagesCompileInput['factory']>['confirmedMetrics'][number][] = []
  for (const f of figureFacts) {
    if (f.subjectType !== 'COMPANY' && f.subjectType !== 'FACTORY') continue
    if (FAQ_ATTRIBUTE_KEY_RE.test(f.attributeKey) || PRIVATE_CONTACT_KEY_RE.test(f.attributeKey)) continue
    const formattedValue = formatBuyerFactValue(f.value, locale)
    if (!formattedValue) continue
    confirmedMetrics.push({
      label: f.label && f.label.trim().length > 0 ? sanitizePlainText(f.label, 80) : humanizeAttributeKey(f.attributeKey),
      value: sanitizePlainText(formattedValue, 120),
      detail: f.validUntil ? `Valid until ${f.validUntil}` : '',
      factRefId: f.id,
      ...(marksOfFact(f.id) ? { mark: marksOfFact(f.id) } : {}),
    })
  }

  // 6. 组装技术下载附件（仅已确认、权利清晰、未过期、安全链接且关联上架商品或公开清洁文档）
  const seenDownloadHrefs = new Set<string>()
  const downloads: NonNullable<BuyerPagesCompileInput['downloadsFaq']>['downloads'][number][] = []
  for (const dl of source.downloads ?? []) {
    if (dl.confirmed === false || dl.rightsClean === false) continue
    if (dl.productStatus !== undefined && dl.productStatus !== null && dl.productStatus !== 'ACTIVE') continue
    if (!isDateUnexpiredUtc(dl.validUntil, utcToday)) continue
    const href = normalizePublicHref(dl.href)
    const title = dl.title.trim()
    if (!href || !title || seenDownloadHrefs.has(href)) continue
    seenDownloadHrefs.add(href)
    downloads.push({
      id: sanitizePlainText(dl.id, 80),
      title: sanitizePlainText(title, 120),
      format: dl.format,
      sizeLabel: sanitizePlainText(dl.sizeLabel || 'Document', 40),
      category: sanitizePlainText(dl.category || 'Technical', 60),
      href,
    })
  }

  // 7. 组装已确认 FAQ（任一引用的事实未确认、不存在或已过期时整条剔除，严禁外发）
  const seenQuestions = new Set<string>()
  const faqs: NonNullable<BuyerPagesCompileInput['downloadsFaq']>['faqs'][number][] = []
  for (const item of source.faqs ?? []) {
    if (item.confirmed === false) continue
    if (!isDateUnexpiredUtc(item.validUntil, utcToday)) continue
    if (item.referencedFactIds && item.referencedFactIds.length > 0) {
      const allRefsUsable = item.referencedFactIds.every((refId) => usableFactsById.has(refId.toLowerCase()))
      if (!allRefsUsable) continue
    }
    const q = item.question
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const a = item.answer
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!q || !a || q.includes('$fact') || a.includes('$fact')) continue
    const dedupeKey = q.toLowerCase()
    if (seenQuestions.has(dedupeKey)) continue
    seenQuestions.add(dedupeKey)
    faqs.push({
      question: sanitizePlainText(q, 240),
      answer: sanitizePlainText(a, 1200),
    })
  }

  // the editor's certificate block lists the same checked records
  const certificateWall = verifiedCerts.flatMap((entry) => {
    const factIds = passedEvidences.filter((e) => e.certificateId === entry.cert.id).map((e) => e.factId.toLowerCase())
    if (factIds.length === 0) return []
    const number = sanitizePlainText(entry.cert.certNumber, 80)
    const names = Object.fromEntries(
      SITE_LOCALES.map((l) => {
        const holder = sanitizePlainText(entry.cert.holderName, 120)
        const note = entry.cert.claimScope === 'MADE_BY_HOLDER' ? `${CERTIFICATE_WORDS[l].madeBy} (${holder})` : ''
        return [l, { name: entry.schemeLabel, number, note }]
      }),
    )
    return [{ factIds, mark: markOf(entry), names }]
  })

  return {
    ...(certificateWall.length > 0 ? { certificateWall } : {}),
    // the certificate wording follows the page's language
    ...(factoryCertifications.length > 0
      ? { localized: Object.fromEntries(SITE_LOCALES.map((l) => [l, { certifications: certificationsIn(l), certificationHolders: holdersIn(l) }])) }
      : {}),
    brandName: source.brandName,
    legalEntityName: source.legalEntityName,
    contactEmail: source.contactEmail,
    catalog: {
      categories: categoryTree,
      products: catalogProducts,
      ...(certificationFilters.length > 0 ? { certificationFilters, certificationMarks: marksByName(verifiedCerts) } : {}),
      ...(partnerCerts.length > 0 ? { certificationHolders: holdersIn(locale) } : {}),
    },
    factory: {
      confirmedMetrics,
      // 质检环节与打样流程要商户自己写；平台没有这份内容就不代写
      qcStages: [],
      certifications: factoryCertifications,
    },
    oemOdm: {
      industry,
      processSteps: [],
      formAction: '/_api/inquiry',
    },
    downloadsFaq: {
      downloads,
      faqs,
    },
    privacyCenter: {
      controllerName: source.legalEntityName,
      processorName: 'Trade Platform Storefront Hosting',
      subProcessors: [],
      dsarFormAction: '/_api/dsar',
      cookieConsentDefault: 'essential_only',
    },
    quoteCheckoutEntry: {
      enabled: true,
      apiQuoteBasePath: '/_api/quote',
      wireSlipUploadAction: '/_api/payments/wire-slip',
    },
  }
}

const USABLE_FACT_EVIDENCE_SQL = `EXISTS (
  SELECT 1 FROM fact_evidence e
  LEFT JOIN certificate ec ON ec.tenant_id = e.tenant_id AND ec.id = e.certificate_id
  WHERE e.tenant_id = f.tenant_id
    AND e.fact_id = f.id
    AND e.check_status = 'PASSED'
    AND (
      e.source_file_id IS NOT NULL
      OR (ec.id IS NOT NULL AND (ec.valid_until IS NULL OR ec.valid_until > (now() AT TIME ZONE 'UTC')::date))
    )
)`

// 价格事实（attribute_key = public_price）在产品或整个工作区设为“询价”时不得进入任何公开内容
const PRICE_FACT_SHOWN_SQL = `NOT (f.attribute_key = 'public_price' AND (
  EXISTS (SELECT 1 FROM product_setting ps WHERE ps.tenant_id = f.tenant_id AND ps.price_display = 'INQUIRY')
  OR EXISTS (SELECT 1 FROM product pp WHERE pp.tenant_id = f.tenant_id AND pp.id = f.subject_id AND pp.price_display = 'INQUIRY')
))`

const ASSET_ID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export interface PictureCandidate {
  readonly id: string
  readonly name: string
  readonly ofProduct: boolean
  /** approved for the website and cleared by the scan */
  readonly publicReady: boolean
  readonly origin: string
  /** false: no approval can make it public (a logo, a picture with no original, a watermarked one) */
  readonly approvable: boolean
}

export interface OmittedPhoto {
  readonly id: string
  readonly name: string
  readonly why: 'approve' | 'ai' | 'unusable' | 'file_missing'
}

/**
 * The pictures visitors will not see, read from what the compile really puts out: the pages as they are after any live
 * page was put back in place of a draft, and the files that went into the release. `route`: only that page is new, the
 * rest of the live site stays as it is.
 */
export function omittedPicturesOf(assembled: AssembledMerchantSitePayload, only?: { readonly route: string }): OmittedPhoto[] {
  const published = new Set<string>(assembled.locales)
  const pages = withoutHiddenFields(
    assembled.siteSpec.pages.filter((page) => !only || page.route === only.route),
    assembled.releaseSite?.settings,
  )
  const placed = new Set(
    imageAssetIds(
      pages.map((page) =>
        Object.entries((page.document as { locales?: Record<string, unknown> }).locales ?? {}).flatMap(([locale, doc]) => (published.has(locale) ? [doc] : [])),
      ),
    ),
  )
  return (assembled.pictureCandidates ?? []).flatMap((photo): OmittedPhoto[] => {
    if (!placed.has(photo.id) && !(photo.ofProduct && !only)) return []
    if (assembled.assets.has(photo.id)) return []
    const why = photo.publicReady
      ? 'file_missing'
      : photo.origin.startsWith('AI_')
        ? 'ai'
        : photo.origin !== 'UPLOADED' || !photo.approvable
          ? 'unusable'
          : 'approve'
    return why === 'file_missing' && !assembled.picturesReadable ? [] : [{ id: photo.id, name: photo.name, why }]
  })
}

/** The library photos a page document places: every `assetId` in it. */
function imageAssetIds(docs: readonly unknown[]): string[] {
  const found = new Set<string>()
  const queue: unknown[] = [...docs]
  for (let node = queue.pop(); node !== undefined || queue.length > 0; node = queue.pop()) {
    if (!node || typeof node !== 'object') continue
    for (const [key, value] of Object.entries(node)) {
      if (key === 'assetId' && typeof value === 'string' && ASSET_ID_RE.test(value)) found.add(value.toLowerCase())
      else if (value && typeof value === 'object') queue.push(value)
    }
  }
  return [...found]
}

/**
 * B5-07: a photo buyers may see (`a` asset, `sf` its source file, `r` one website size): uploaded by the merchant, confirmed
 * public, passed the virus scan, no open rights issue. Product photos and photos placed on a page follow the same rule.
 */
export const PUBLIC_PHOTO_SQL = `a.kind = 'IMAGE'
  AND a.origin = 'UPLOADED'
  AND sf.data_level = 'PUBLIC'
  AND sf.data_level_confirmed_by IS NOT NULL
  AND sf.data_level_confirmed_at IS NOT NULL
  AND sf.scan_status = 'CLEAN'
  AND (sf.category IS NULL OR sf.category NOT IN ('PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT'))
  AND NOT ('THIRD_PARTY_WATERMARK' = ANY(a.rights_issues))
  AND (
    cardinality(a.rights_issues) = 0
    OR (
      a.rights_confirmed_by IS NOT NULL
      AND a.rights_confirmed_at IS NOT NULL
      AND (
        NOT ('THIRD_PARTY_LOGO' = ANY(a.rights_issues))
        OR EXISTS (
          SELECT 1 FROM asset_rights ar
           WHERE ar.tenant_id = a.tenant_id
             AND ar.asset_id = a.id
             AND ar.kind = 'LOGO_PERMISSION'
             AND (ar.valid_until IS NULL OR ar.valid_until > (now() AT TIME ZONE 'UTC')::date)
        )
      )
      AND (
        NOT ('FACE' = ANY(a.rights_issues))
        OR EXISTS (
          SELECT 1 FROM asset_rights ar
           WHERE ar.tenant_id = a.tenant_id
             AND ar.asset_id = a.id
             AND ar.kind = 'PORTRAIT_CONSENT'
             AND (ar.valid_until IS NULL OR ar.valid_until > (now() AT TIME ZONE 'UTC')::date)
        )
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM asset_rights ar
     WHERE ar.tenant_id = a.tenant_id
       AND ar.asset_id = a.id
       AND ar.valid_until IS NOT NULL
       AND ar.valid_until <= (now() AT TIME ZONE 'UTC')::date
  )
  AND r.purpose = 'RESPONSIVE'
  AND r.format IN ('WEBP', 'AVIF', 'PNG', 'JPEG')
  AND r.size_bytes > 0
  AND r.storage_key <> a.storage_key
  AND r.storage_key <> sf.storage_key`

/** The smallest format first, then the widest size */
const RENDITION_ORDER_SQL = `CASE r.format WHEN 'WEBP' THEN 1 WHEN 'AVIF' THEN 2 WHEN 'PNG' THEN 3 WHEN 'JPEG' THEN 4 ELSE 9 END ASC,
       COALESCE(r.width, 0) DESC, r.id ASC`

const USABLE_PRODUCT_FACT_SQL = `f.status = 'CONFIRMED'
  AND ${PRICE_FACT_SHOWN_SQL}
  AND f.confirmed_by IS NOT NULL
  AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
  AND (f.risk_level <> 'HIGH' OR ${USABLE_FACT_EVIDENCE_SQL})`

const FALLBACK_ROUTE_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  HOME: ['/'],
  CONTACT: ['/contact', '/contact-us', '/get-in-touch'],
  PRIVACY: ['/privacy', '/privacy-policy', '/data-privacy'],
  TERMS: ['/terms', '/terms-of-service', '/commercial-terms'],
  NOT_FOUND: ['/not-found', '/page-not-found', '/missing-page'],
}

function deterministicUuid(namespace: string, key: string): string {
  const hex = createHash('sha256').update(`${namespace}:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function sanitizePlainText(raw: string, maxLen: number): string {
  const collapsed = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return 'Item'
  return collapsed.length > maxLen
    ? // 不留半个字符（孤立代理项写不进 jsonb，会让整次发布失败）
      collapsed
        .slice(0, maxLen)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trim()
    : collapsed
}

// The published site refuses markup, so tags typed into the /seo fields are dropped here instead of failing every publish
function stripTags(raw: string): string {
  let text = raw
  for (let previous = ''; previous !== text; ) {
    previous = text
    text = text.replace(/<\/?[a-z!][^>]*>/gi, '')
  }
  return text.trim()
}

function sanitizeSlugSegment(rawSlug: string, fallbackId: string): string {
  const cleaned = rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (cleaned && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleaned)) {
    return cleaned.slice(0, 64).replace(/-+$/g, '') || `item-${fallbackId.slice(0, 8)}`
  }
  return `item-${fallbackId.slice(0, 8)}`
}

function withSpecNames(
  doc: PageData,
  locale: SiteLocale,
  facts: ReadonlyMap<string, { readonly attribute_key: string; readonly custom_names: Readonly<Record<string, string>> | null }>,
  settings: unknown,
): PageData {
  const content = doc.content.map((block) => {
    const source = (block.props as { source?: { kind?: string; rows?: { label: string; value?: { $fact?: string } }[] } }).source
    if (block.type !== 'SpecTable' || source?.kind !== 'rows' || !source.rows) return block
    const rows = source.rows.map((row) => {
      const fact = facts.get(row.value?.$fact ?? '')
      if (!fact || !isStoredKeyLabel(row.label, fact.attribute_key)) return row
      const names = withOwnNameTranslation(fact.custom_names, locale, settings)
      return { ...row, label: sanitizePlainText(buyerSpecName(fact.attribute_key, names, locale), 60) }
    })
    return { ...block, props: { ...block.props, source: { ...source, rows } } }
  })
  return { ...doc, content } as PageData
}

function humanizeAttributeKey(key: string): string {
  const text = key
    .replace(/^x_/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
  return sanitizePlainText(text || 'Specification', 80)
}

function buildLocalizedMap(locales: readonly SiteLocale[], text: (locale: SiteLocale) => string): Partial<Record<SiteLocale, string>> {
  const out: Partial<Record<SiteLocale, string>> = {}
  for (const loc of locales) {
    out[loc] = text(loc)
  }
  return out
}

/** Who the default legal pages speak for. Drafts are stored without it: name and e-mail may change or be hidden later. */
export type LegalIdentity = { readonly name?: string | undefined; readonly email?: string | undefined }

export const legalIdentity = (names: CompanyNames, locale: SiteLocale): LegalIdentity => ({ name: companyNames(names, locale).legal })

const textIn = (locale: SiteLocale, en: string, cn: string, tw: string): string => (locale === 'zh-CN' ? cn : locale === 'zh-TW' ? tw : en)
const operatorName = (locale: SiteLocale) => textIn(locale, 'the company that operates this website', '运营本网站的公司', '營運本網站的公司')
// Template wording for the default privacy policy and terms. It describes only what the sites really do.
function legalBlocks(pageType: 'PRIVACY' | 'TERMS', locale: SiteLocale, { name, email }: LegalIdentity) {
  const t = (en: string, cn: string, tw: string): string => textIn(locale, en, cn, tw)
  const who = name || operatorName(locale)
  // A name that ends in a full stop ("Co., Ltd.") closes its own sentence
  const tidy = (text: string) => (/[.。]$/.test(who) ? text.replaceAll(`${who}.`, who).replaceAll(`${who}。`, who) : text)
  const p = (text: string) => ({ type: 'p' as const, children: [{ text: tidy(text) }] })
  const h = (en: string, cn: string, tw: string) => ({ type: 'h' as const, level: 2 as const, children: [{ text: t(en, cn, tw) }] })
  const contact = email
    ? t(`You can reach ${who} at ${email}.`, `您可以通过 ${email} 联系${who}。`, `您可以透過 ${email} 聯絡${who}。`)
    : t(
        `You can reach ${who} through the inquiry form on the contact page of this website.`,
        `您可以通过本网站联系页面的询盘表单联系${who}。`,
        `您可以透過本網站聯絡頁面的詢盤表單聯絡${who}。`,
      )
  // With no name to show, "operated by <neutral words>" would only repeat itself
  const operatedBy = name
    ? t(`This website is operated by ${name}.`, `本网站由${name}运营。`, `本網站由${name}營運。`)
    : t('You are dealing with the company that operates this website.', '与您往来的是运营本网站的公司。', '與您往來的是營運本網站的公司。')
  const notice = p(
    t(
      `This page is a standard template. It does not constitute legal advice. ${name || 'The company that operates this website'} is responsible for reviewing it and adapting it to its business.`,
      `本页面为通用模板，不构成法律意见。${who}应自行核对，并按实际业务修改。`,
      `本頁面為通用範本，不構成法律意見。${who}應自行核對，並依實際業務修改。`,
    ),
  )
  if (pageType === 'TERMS') {
    return [
      notice,
      h('About these terms', '适用范围', '適用範圍'),
      p(
        t(
          `${operatedBy} This website presents company and product information to business buyers.`,
          `${operatedBy}本网站向企业买家介绍公司与产品信息。`,
          `${operatedBy}本網站向企業買家介紹公司與產品資訊。`,
        ),
      ),
      h('Quotations and orders', '报价与订单', '報價與訂單'),
      p(
        t(
          'All specifications, lead times, and commercial quotations are subject to formal written confirmation.',
          '所有产品参数、交期及商业报价均以正式书面确认为准。',
          '所有產品參數、交期及商業報價均以正式書面確認為準。',
        ),
      ),
      p(t('Sending an inquiry or a form does not by itself create a contract.', '提交询盘或表单本身不构成合同。', '提交詢盤或表單本身不構成合約。')),
      h('Using this website', '网站使用', '網站使用'),
      p(
        t(
          'Do not use this website unlawfully, send false information or harmful files, or interfere with how it works.',
          '请勿利用本网站从事违法活动、提交虚假信息或有害文件，或干扰网站运行。',
          '請勿利用本網站從事違法活動、提交虛假資訊或有害檔案，或干擾網站運作。',
        ),
      ),
      p(
        t(
          'Content on this website may change. Please confirm important details with us before relying on them.',
          '网站内容可能变更。重要事项请在采用前与我们确认。',
          '網站內容可能變更。重要事項請在採用前與我們確認。',
        ),
      ),
      h('Contact', '联系方式', '聯絡方式'),
      p(contact),
    ]
  }
  return [
    notice,
    h('Who we are', '我们是谁', '我們是誰'),
    p(operatedBy),
    h('Information you send us', '您提交的信息', '您提交的資料'),
    p(
      t(
        'We use the contact details in your inquiry solely to answer it and to fulfill trade quotations.',
        '我们仅在回复商务询盘与履行贸易报价所必需的范围内处理您的企业联系信息。',
        '我們僅在回覆商務詢盤與履行貿易報價所必需的範圍內處理您的企業聯絡資料。',
      ),
    ),
    p(
      t(
        'When you send a form, we receive what you type, such as your name, email address, company, country and message.',
        '您提交表单时，我们会收到您填写的内容，例如姓名、邮箱、公司、国家和留言。',
        '您提交表單時，我們會收到您填寫的內容，例如姓名、電子郵件、公司、國家和留言。',
      ),
    ),
    p(
      t(
        'With an inquiry we may also keep the page you sent it from, the products you viewed, campaign tags in the link and a country code, and we check technical details of the submission to block spam.',
        '随询盘一并记录的还可能有您提交时所在的页面、您浏览过的产品、链接中的推广参数和国家代码；我们还会检查提交时的技术信息以拦截垃圾信息。',
        '隨詢盤一併記錄的還可能有您提交時所在的頁面、您瀏覽過的產品、連結中的推廣參數和國家代碼；我們還會檢查提交時的技術資訊以攔截垃圾訊息。',
      ),
    ),
    p(
      t(
        'If you subscribe to updates, we use your email address to send them, and you can ask us to stop at any time.',
        '如果您订阅资讯，我们会用您的邮箱发送内容，您可以随时要求停止。',
        '如果您訂閱資訊，我們會用您的電子郵件寄送內容，您可以隨時要求停止。',
      ),
    ),
    h('Cookie notice and browser storage', 'Cookie 说明与浏览器存储', 'Cookie 說明與瀏覽器儲存'),
    p(t('This website does not use cookies for advertising or analytics.', '本网站不使用广告或统计分析类 Cookie。', '本網站不使用廣告或統計分析類 Cookie。')),
    p(
      t(
        'If you make a cookie choice in the privacy center, the cookie sp_buyer_consent keeps that choice for 180 days.',
        '如果您在隐私中心选择 Cookie 设置，名为 sp_buyer_consent 的 Cookie 会将您的选择保存 180 天。',
        '如果您在隱私中心選擇 Cookie 設定，名為 sp_buyer_consent 的 Cookie 會將您的選擇保存 180 天。',
      ),
    ),
    p(
      t(
        'If you use an inquiry list, the products you picked are saved in your own browser so they are still there when you return. Clearing your browser data removes the list.',
        '如果您使用询盘清单，所选产品会保存在您自己的浏览器中，方便下次继续；清除浏览器数据即可删除该清单。',
        '如果您使用詢盤清單，所選產品會儲存在您自己的瀏覽器中，方便下次繼續；清除瀏覽器資料即可刪除該清單。',
      ),
    ),
    p(
      t(
        'If this website offers online chat, your browser saves a random conversation number (buyer-chat-key) after you send a message, so the conversation is still there when you return. It stays until you clear your browser data.',
        '如果本网站提供在线咨询，您发送消息后，浏览器会保存一个随机的会话编号（buyer-chat-key），方便您下次继续对话；该编号会一直保留，直到您清除浏览器数据。',
        '如果本網站提供線上諮詢，您傳送訊息後，瀏覽器會儲存一個隨機的對話編號（buyer-chat-key），方便您下次繼續對話；該編號會一直保留，直到您清除瀏覽器資料。',
      ),
    ),
    p(
      t(
        'Embedded videos load from YouTube or Vimeo only when you play them; these services may set their own cookies.',
        '嵌入视频在您点击播放后才从 YouTube 或 Vimeo 加载，这些服务可能设置自己的 Cookie。',
        '嵌入影片在您點擊播放後才從 YouTube 或 Vimeo 載入，這些服務可能設定自己的 Cookie。',
      ),
    ),
    p(
      t(
        'If the check is switched on, forms use a Cloudflare bot check to block automated submissions.',
        '如果启用了验证，表单会使用 Cloudflare 的机器人检测来拦截自动提交。',
        '如果啟用了驗證，表單會使用 Cloudflare 的機器人檢測來攔截自動提交。',
      ),
    ),
    h('Visit statistics', '访问统计', '造訪統計'),
    p(
      t(
        'We count page views without cookies: the page viewed, where you came from, campaign tags, possibly your country, and a one-way code that changes every day. Clicks on a messaging app link are counted the same way. These statistics do not keep your IP address or browser details.',
        '我们不借助 Cookie 统计访问量：浏览的页面、来源、推广参数、可能包括国家，以及每天更换的单向识别码。点击即时通讯链接也按同样方式统计。统计数据不保存您的 IP 地址和浏览器信息。',
        '我們不使用 Cookie 統計造訪量：瀏覽的頁面、來源、推廣參數、可能包括國家，以及每天更換的單向識別碼。點擊即時通訊連結也依同樣方式統計。統計資料不儲存您的網路位址和瀏覽器資訊。',
      ),
    ),
    p(
      t(
        'Only if you allow statistics in the privacy center, we also count when you start or send an inquiry form, click an email address or phone number, download a file or switch the language.',
        '仅当您在隐私中心允许统计时，我们还会统计您开始填写或提交询盘表单、点击邮箱或电话、下载文件和切换语言的操作。',
        '僅當您在隱私中心允許統計時，我們還會統計您開始填寫或提交詢盤表單、點擊電子郵件或電話、下載檔案和切換語言的操作。',
      ),
    ),
    h('Online chat and service providers', '在线咨询与服务提供方', '線上諮詢與服務供應商'),
    p(
      t(
        'If this website offers online chat, what you type there is processed to reply to you and may be answered automatically.',
        '如果本网站提供在线咨询，您输入的内容将用于回复您，且可能由系统自动回答。',
        '如果本網站提供線上諮詢，您輸入的內容將用於回覆您，且可能由系統自動回答。',
      ),
    ),
    p(
      t(
        'Companies that provide website hosting and related technical services process this information on our behalf.',
        '提供网站托管及相关技术服务的公司会代表我们处理上述信息。',
        '提供網站代管及相關技術服務的公司會代表我們處理上述資料。',
      ),
    ),
    h('Your choices', '您的权利', '您的權利'),
    p(
      t(
        'You can ask to see, correct or delete your information through the data request link at the foot of this website, where shown, or by contacting us.',
        '您可以要求查阅、更正或删除您的信息：使用页面底部的个人数据请求链接（如有），或直接联系我们。',
        '您可以要求查閱、更正或刪除您的資料：使用頁面底部的個人資料請求連結（如有），或直接聯絡我們。',
      ),
    ),
    p(contact),
  ]
}

/**
 * At publish time only: untouched template paragraphs, stored without a name, get the name and e-mail public now. A sentence with
 * any name in it is the merchant's own text and stays, except one with the label made at sign-up.
 */
function withCurrentLegalText(page: PageData, type: 'PRIVACY' | 'TERMS', locale: SiteLocale, signUpLabels: ReadonlySet<string>, now: LegalIdentity): PageData {
  const texts = (identity: LegalIdentity) => legalBlocks(type, locale, identity).map((block) => block.children[0]?.text ?? '')
  const current = texts(now)
  const swap = new Map([undefined, ...signUpLabels].flatMap((name) => texts({ name }).map((text, i) => [text, current[i]] as const)))
  const out = structuredClone(page)
  for (const block of out.content) {
    if (block.type !== 'RichText') continue
    const { blocks } = (block.props as unknown as { content: { blocks: { type: string; children?: { text?: string }[] }[] } }).content
    for (const child of blocks.flatMap((b) => (b.type === 'p' && b.children?.length === 1 ? b.children : []))) {
      child.text = swap.get(child.text ?? '') ?? child.text
    }
  }
  return out
}

export function buildDefaultCompliancePage(pageType: PageType, locale: SiteLocale, identity: LegalIdentity = {}): PageData {
  const zh = locale === 'zh-CN'
  const tw = locale === 'zh-TW'
  switch (pageType) {
    case 'CONTACT':
      return {
        root: {
          props: {
            title: tw ? '聯絡我們' : zh ? '联系我们' : 'Contact Us',
            description: tw ? '聯絡外貿銷售與工程團隊獲取報價。' : zh ? '联系外贸销售与工程团队获取报价。' : 'Contact our export sales and engineering team.',
          },
        },
        content: [
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-contact-inquiry',
              _v: 1,
              title: tw ? '發送商務詢盤' : zh ? '发送商务询盘' : 'Send Us an Inquiry',
              extraFields: ['company', 'country'],
              submitLabel: tw ? '提交詢盤' : zh ? '提交询盘' : 'Submit Inquiry',
              successMessage: tw ? '感謝聯絡，我們將盡快回覆。' : zh ? '感谢联系，我们将尽快回复。' : 'Thank you. Our team will respond shortly.',
              consentText: tw
                ? '提交即同意我們為回覆本次詢盤處理您的聯絡方式。'
                : zh
                  ? '提交即同意我们为回复本次询盘处理您的联系方式。'
                  : 'By submitting you agree that we process your contact details to reply.',
            },
          },
        ],
      }
    case 'PRIVACY':
      return {
        root: {
          props: {
            title: tw ? '隱私權政策' : zh ? '隐私政策' : 'Privacy Policy',
            description: tw ? '商務詢盤與聯絡方式處理說明。' : zh ? '商务询盘与联系方式处理说明。' : 'How business inquiry contact details are processed.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-privacy-body',
              _v: 1,
              width: 'normal',
              content: { blocks: legalBlocks('PRIVACY', locale, identity) },
            },
          },
        ],
      }
    case 'TERMS':
      return {
        root: {
          props: {
            title: tw ? '服務條款' : zh ? '服务条款' : 'Terms of Service',
            description: tw ? '外貿詢盤與商業報價通用條款。' : zh ? '外贸询盘与商业报价通用条款。' : 'General B2B commercial inquiry and quotation terms.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-terms-body',
              _v: 1,
              width: 'normal',
              content: { blocks: legalBlocks('TERMS', locale, identity) },
            },
          },
        ],
      }
    case 'HOME':
      return {
        root: { props: { title: tw ? '首頁' : zh ? '首页' : 'Home' } },
        content: [
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-home-inquiry',
              _v: 1,
              title: tw ? '獲取報價' : zh ? '获取报价' : 'Request a Quote',
              extraFields: ['company', 'country'],
              submitLabel: tw ? '發送詢盤' : zh ? '发送询盘' : 'Send Inquiry',
              successMessage: tw ? '詢盤已提交。' : zh ? '询盘已提交。' : 'Inquiry submitted.',
              consentText: tw ? '僅用於回覆您的詢盤。' : zh ? '仅用于回复您的询盘。' : 'Used solely to reply to your inquiry.',
            },
          },
        ],
      }
    default:
      return {
        root: {
          props: {
            title: tw ? '頁面不存在' : zh ? '页面不存在' : 'Page Not Found',
            description: tw ? '找不到所請求的頁面。' : zh ? '找不到所请求的页面。' : 'The requested page could not be found.',
            noindex: true,
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-404-body',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  { type: 'p', children: [{ text: tw ? '找不到您造訪的頁面。' : zh ? '找不到您访问的页面。' : 'The page you requested could not be found.' }] },
                ],
              },
            },
          },
        ],
      }
  }
}

/** 正式发布只出有内容的功能页，没有确认事实或商户内容的页面既不生成也不链接 */
function publishableBuyerPages(input: BuyerPagesCompileInput): BuyerPagesCompileInput {
  const { factory, oemOdm, downloadsFaq, ...rest } = input
  return {
    ...rest,
    siteNavigation: true,
    ...(factory && (factory.confirmedMetrics.length > 0 || factory.certifications.length > 0) ? { factory } : {}),
    ...(oemOdm && oemOdm.processSteps.length > 0 ? { oemOdm } : {}),
    ...(downloadsFaq && (downloadsFaq.downloads.length > 0 || downloadsFaq.faqs.length > 0) ? { downloadsFaq } : {}),
  }
}

function asTrustLevel(raw: string | null | undefined): TrustLevel {
  if (raw === 'T1' || raw === 'T2') return raw
  return 'T0'
}

function asServingState(rawSiteStatus: string | null | undefined): 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE' {
  if (rawSiteStatus === 'FROZEN') return 'FROZEN_ABUSE'
  if (rawSiteStatus === 'OFFLINE') return 'OFFLINE'
  return 'NORMAL'
}

const SNAPSHOT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_BRAND_TONES = new Set(['INDUSTRIAL', 'PREMIUM', 'FRIENDLY', 'TECHNICAL'])

function cleanFactKeys(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '$fact' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = cleanFactKeys(v)
    } else {
      out[k] = v
    }
  }
  return out
}

export function parseReleaseVisualSnapshot(specJson: unknown, settingsSnapshot?: unknown): ReleaseVisualSnapshot {
  const specObj = specJson && typeof specJson === 'object' && !Array.isArray(specJson) ? (specJson as Record<string, unknown>) : null
  const settingsObj =
    settingsSnapshot && typeof settingsSnapshot === 'object' && !Array.isArray(settingsSnapshot) ? (settingsSnapshot as Record<string, unknown>) : null

  const candidateTheme =
    (specObj?.theme && typeof specObj.theme === 'object' && !Array.isArray(specObj.theme) ? (specObj.theme as Record<string, unknown>) : null) ??
    (settingsObj?.theme && typeof settingsObj.theme === 'object' && !Array.isArray(settingsObj.theme) ? (settingsObj.theme as Record<string, unknown>) : null)

  let theme: ReleaseThemeSnapshot | null = null
  if (candidateTheme && typeof candidateTheme.id === 'string') {
    const matched = getBuiltinThemeById(candidateTheme.id)
    if (matched) {
      const parsedOverrides = candidateTheme.overrides !== undefined ? themeOverridesSchema.safeParse(candidateTheme.overrides) : null
      const overrides = parsedOverrides?.success && Object.keys(parsedOverrides.data).length > 0 ? parsedOverrides.data : undefined
      theme = {
        id: matched.id,
        ...(overrides ? { overrides } : {}),
      }
    }
  }

  let brand: ReleaseBrandSnapshot | null = null
  if (specObj?.brand && typeof specObj.brand === 'object' && !Array.isArray(specObj.brand)) {
    const rawBrand = specObj.brand as Record<string, unknown>
    const logoAssetId = typeof rawBrand.logoAssetId === 'string' && SNAPSHOT_UUID_RE.test(rawBrand.logoAssetId) ? rawBrand.logoAssetId : null
    const tone = typeof rawBrand.tone === 'string' && VALID_BRAND_TONES.has(rawBrand.tone) ? rawBrand.tone : null
    const hadRow = typeof rawBrand.hadRow === 'boolean' ? rawBrand.hadRow : true
    const cleanedStyleMap = cleanFactKeys(rawBrand.designTokens)
    brand = {
      hadRow,
      logoAssetId,
      designTokens: cleanedStyleMap,
      tone,
    }
  }

  return { theme, brand }
}

function normalizeBlockItemForCompile(item: PageData['content'][number]): PageData['content'][number] | null {
  if (!item || typeof item !== 'object' || typeof item.type !== 'string') return item
  const def = FULL_BLOCK_REGISTRY.get(item.type)
  const rawProps = item.props && typeof item.props === 'object' ? (item.props as Record<string, unknown>) : {}
  if (rawProps.hidden === true) return null
  const { id, _v, _variant, _style, _devices, _place, _motion, hidden: _hidden, ...rest } = rawProps
  const version = typeof _v === 'number' ? _v : (def?.version ?? 1)
  const parsed = def ? def.props.safeParse(rest) : null
  const normalizedRest: Record<string, unknown> = parsed?.success ? { ...(parsed.data as Record<string, unknown>) } : { ...rest }
  for (const slot of def?.slots ?? []) {
    const children = normalizedRest[slot]
    if (Array.isArray(children)) {
      normalizedRest[slot] = children
        .map((child) => normalizeBlockItemForCompile(child as PageData['content'][number]))
        .filter((child): child is PageData['content'][number] => child !== null)
    }
  }
  return {
    ...item,
    props: {
      ...normalizedRest,
      ...(id !== undefined ? { id } : {}),
      _v: version,
      ...(_variant !== undefined ? { _variant } : {}),
      ...(_style !== undefined ? { _style } : {}),
      ...(_devices !== undefined ? { _devices } : {}),
      ...(_place !== undefined ? { _place } : {}),
      ...(_motion !== undefined ? { _motion } : {}),
    } as PageData['content'][number]['props'],
  }
}

/** 仅对传入静态编译器的 SiteSpec 页面剔除隐藏区块（props.hidden === true）、清理残余 hidden 属性并补齐缺省 _v，保持落库草稿不变 */
export function normalizePageDataForCompile(doc: PageData): PageData {
  const rawZones = (doc as { zones?: Record<string, PageData['content']> }).zones
  const normalizedZones =
    rawZones && typeof rawZones === 'object'
      ? Object.fromEntries(
          Object.entries(rawZones).map(([zoneKey, items]) => [
            zoneKey,
            Array.isArray(items) ? items.map(normalizeBlockItemForCompile).filter((item): item is PageData['content'][number] => item !== null) : items,
          ]),
        )
      : undefined
  return {
    ...doc,
    content: Array.isArray(doc.content)
      ? doc.content.map(normalizeBlockItemForCompile).filter((item): item is PageData['content'][number] => item !== null)
      : [],
    ...(normalizedZones ? { zones: normalizedZones } : {}),
  }
}

function isLinkValid(link: Link | undefined, validPageIds: ReadonlySet<string>): boolean {
  if (!link) return true
  return link.kind === 'page' ? validPageIds.has(link.pageId) : true
}

/** The product list and the required pages made when the site is built, for a site without pages of its own for them. */
export const generatedCatalogPageId = (siteId: string): string => deterministicUuid(siteId, 'catalog:/products')
export const generatedRequiredPageId = (siteId: string, type: PageType): string => deterministicUuid(siteId, `compliance:${type}`)

/** A menu can name a page made for the build. Once the site has its own page in that place, the link goes there. */
export function menuLinkOf(siteId: string, pages: readonly SitePageInput[]): (link: Link) => Link {
  const inPlace = new Map<string, string | undefined>([
    [generatedCatalogPageId(siteId), pages.find((p) => p.route === '/products')?.id],
    ...REQUIRED_PAGE_TYPES.map((type) => [generatedRequiredPageId(siteId, type), pages.find((p) => p.type === type)?.id] as const),
  ])
  return (link) => (link.kind === 'page' ? { ...link, pageId: inPlace.get(link.pageId) ?? link.pageId } : link)
}

type StoredMenus = { menusSaved?: unknown; header?: { nav?: unknown } | null; footer?: { columns?: unknown } | null } | null | undefined

/** `menusSaved` marks menus the merchant saved in the editor: publishing no longer adds the product list to them. */
export const hasSavedMenus = (settings: unknown): boolean => (settings as StoredMenus)?.menusSaved === true

export function storedHeaderMenu(settings: unknown): SiteSettings['header']['nav'] {
  const parsed = siteSettingsSchema.shape.header.shape.nav.safeParse((settings as StoredMenus)?.header?.nav)
  return parsed.success ? parsed.data : []
}

export function storedFooterColumns(settings: unknown): SiteSettings['footer']['columns'] {
  const parsed = siteSettingsSchema.shape.footer.shape.columns.safeParse((settings as StoredMenus)?.footer?.columns)
  return parsed.success ? parsed.data : []
}

/** The animation the merchant chose for the whole site; undefined for a site that never chose. */
export function storedMotion(settings: unknown): SiteMotion | undefined {
  return siteMotionSchema.safeParse((settings as { motion?: unknown } | null | undefined)?.motion).data
}

/** The merchant's translation of a menu text, as long as a menu text may be; one that is no plain text is not used. */
function menuTextTranslation(settings: unknown, locale: SiteLocale, source: string | undefined): string | undefined {
  const text = ownTextTranslation(settings, locale, source)?.slice(0, 40).trim()
  return text && plainText(40, 1).safeParse(text).success ? text : undefined
}

/**
 * Today's settings with the menus and the animation of the release that is built again (a brand's site, a rollback):
 * `released` is what it recorded. When it recorded none, what was saved since then is not shown, because no site has been
 * published with it.
 */
function withReleasedChoices(settings: SiteRow['settings'], released: unknown): SiteRow['settings'] {
  if (!settings) return settings
  const { motion: _motion, ...unmoved } = settings as Record<string, unknown> & StoredMenus
  const motion = storedMotion(released)
  const kept = { ...unmoved, ...(motion ? { motion } : {}) }
  if (!released && !hasSavedMenus(settings)) return kept
  const { menusSaved: _saved, ...rest } = kept as typeof kept & StoredMenus
  const from = released as StoredMenus
  return {
    ...rest,
    ...(hasSavedMenus(released) ? { menusSaved: true } : {}),
    header: { ...rest.header, nav: from?.header?.nav ?? [] },
    footer: { ...rest.footer, columns: from?.footer?.columns ?? [] },
  }
}

export interface ReleaseSiteRecord {
  readonly settings: Record<string, unknown> | null
  readonly locales: readonly SiteLocale[]
  readonly pageTypes: Readonly<Record<string, string>>
}

/** What a release was published with, besides the catalog: its page documents and the site-wide settings (theme, menu, form, SEO). */
export interface LiveSiteContent {
  readonly pages: ReadonlyMap<string, { readonly route: string; readonly pageType: string; readonly locales: Partial<Record<SiteLocale, PageData>> }>
  readonly settings: Record<string, unknown> | null
  readonly locales: readonly string[]
  readonly visualSnapshot?: ReleaseVisualSnapshot
}

function livePageRows(
  live: LiveSiteContent,
  active: { readonly pageId: string; readonly pageType: PageType; readonly route: string; readonly document: PageData } | undefined,
  activeLocale: SiteLocale,
): PageRow[] {
  const rows = new Map<string, PageRow>()
  for (const [id, page] of live.pages) {
    rows.set(id, { id, route: page.route, page_type: page.pageType, draft_data: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: page.locales } })
  }
  if (active) {
    const locales = { ...live.pages.get(active.pageId)?.locales, [activeLocale]: active.document }
    rows.set(active.pageId, {
      id: active.pageId,
      route: active.route,
      page_type: active.pageType,
      draft_data: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales },
    })
  }
  return [...rows.values()]
}

const NOT_ON_CARDS: ReadonlySet<string> = new Set([
  ...['carton_dimensions_mm', 'gross_weight_kg', 'units_per_carton', 'country_of_origin', 'origin_country'],
  ...['packaging_spec', 'dimensions', 'weight', 'model_number'],
])

/**
 * SQL for a content hub article whose page only the hub's own publish may put live: not published, and not an article
 * that was published before and whose page is on the live site (reviewed again since).
 */
export const heldArticle = (a: string) => `(${a}.status <> 'PUBLISHED' AND NOT (${a}.published_release_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM site s
    JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
    JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
   CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS e(entry)
   WHERE s.tenant_id = ${a}.tenant_id AND e.entry ->> 'id' = ${a}.site_page_id::text)))`

export async function assembleMerchantSiteSpecFromDb(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly activeLocale: SiteLocale
  /** 这次发布要生成的语言；缺省是站点启用的全部语言。还没发布过译文的第二语言由发布流程剔除（C5-07） */
  readonly publishLocales?: readonly SiteLocale[]
  readonly activeHomePage?: PageData
  readonly activeHomePageId?: string
  readonly activeHomeRoute?: string
  readonly activePage?: {
    readonly pageId: string
    readonly pageType: PageType
    readonly route: string
    readonly document: PageData
  }
  /** A check that builds no release: photo files are only looked for, downloads are not read. */
  readonly filesUnread?: boolean
  /**
   * For a preview: photos and downloads are only looked for and listed in `filesOnRequest`, so the caller reads each
   * one when it is asked for. A photo's address is then made from its storage key, not from its bytes.
   */
  readonly filesOnRequest?: boolean
  /** For the editor canvas, which only reads the records: a starter photo file that cannot be read is logged, not fatal */
  readonly starterFilesOptional?: boolean
  readonly storefrontTarget?: StorefrontPublishTarget | null
  /** Pages the caller puts back into the assembled site afterwards (the live home page): their photos are published too */
  readonly carriedDocs?: readonly unknown[]
  /** B3-09 brand editions / D-22 rollback: compile only these pages (page id → locale documents) instead of the current drafts */
  readonly publishedDocs?: ReadonlyMap<string, Partial<Record<SiteLocale, PageData>>>
  /** With `publishedDocs`: the site settings that release recorded, for its menus; saved menus wait for a publish of the site */
  readonly publishedSettings?: unknown
  /** D-86: the site as it is live now. Only `activePage` is taken from the drafts; every other page and the site settings stay */
  readonly live?: LiveSiteContent
  /** D-22 rollback / live release snapshot: override live theme (id + overrides) and brand logo snapshot */
  readonly visualSnapshot?: ReleaseVisualSnapshot
  /** Content Hub article page explicitly approved for this publish transaction (verified facts + under monthly cap) */
  readonly publishingArticlePageId?: string
}): Promise<AssembledMerchantSitePayload> {
  const { db, session, siteId, activeLocale } = params
  const effectiveVisualSnapshot = params.visualSnapshot ?? params.live?.visualSnapshot
  const publishingArticlePageId =
    typeof params.publishingArticlePageId === 'string' && SNAPSHOT_UUID_RE.test(params.publishingArticlePageId.trim())
      ? params.publishingArticlePageId.trim()
      : null

  const snapshot = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const names = await readCompanyNames(tx, session.tenantId)
    const setupNames = await readSetupNames(tx, session.tenantId, siteId)
    const tenantRes = await tx.query<TenantRow>(
      `SELECT slug, legal_name, display_name_zh, industry_pack, trust_level, site_status
       FROM tenant WHERE id = $1::uuid`,
      [session.tenantId],
    )
    const profileRes = await tx.query<CompanyProfileRow>(
      `SELECT contacts, field_visibility AS "fieldVisibility" FROM company_profile WHERE tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const siteRes = await tx.query<SiteRow>(`SELECT default_locale, locales, settings FROM site WHERE id = $1::uuid AND tenant_id = $2::uuid`, [
      siteId,
      session.tenantId,
    ])
    const pageRes = await tx.query<PageRow>(
      `SELECT id, route, page_type, draft_data
       FROM page
       WHERE tenant_id = $1::uuid
         AND site_id = $2::uuid
         AND NOT EXISTS (
           SELECT 1
             FROM content_hub_article cha
            WHERE cha.tenant_id = page.tenant_id
              AND cha.site_page_id = page.id
              AND ${heldArticle('cha')}
              AND ($3::uuid IS NULL OR page.id <> $3::uuid)
         )
       ORDER BY created_at ASC, id ASC`,
      [session.tenantId, siteId, publishingArticlePageId],
    )
    const blockedArticlePagesRes = await tx.query<{ page_id: string | null; blocked_route: string | null }>(
      `SELECT cha.site_page_id::text AS page_id,
              CASE
                WHEN NOT EXISTS (
                  SELECT 1
                    FROM content_hub_article pub
                   WHERE pub.tenant_id = cha.tenant_id
                     AND pub.slug = cha.slug
                     AND pub.status = 'PUBLISHED'
                )
                AND ($2::uuid IS NULL OR NOT EXISTS (
                  SELECT 1
                    FROM page p
                   WHERE p.tenant_id = cha.tenant_id
                     AND p.id = $2::uuid
                     AND p.route = '/resources/' || cha.slug
                ))
                THEN '/resources/' || cha.slug
                ELSE NULL
              END AS blocked_route
         FROM content_hub_article cha
        WHERE cha.tenant_id = $1::uuid
          AND ${heldArticle('cha')}
          AND ($2::uuid IS NULL OR cha.site_page_id IS DISTINCT FROM $2::uuid)`,
      [session.tenantId, publishingArticlePageId],
    )
    const blockedArticlePageIds = new Set(blockedArticlePagesRes.rows.flatMap((r) => (r.page_id ? [r.page_id] : [])))
    const blockedArticleRoutes = new Set(blockedArticlePagesRes.rows.flatMap((r) => (r.blocked_route ? [r.blocked_route] : [])))
    // a connected inbox stays ACTIVE while the merchant has the chat switched off
    const chatRes = await tx.query(
      `SELECT 1 FROM channel_account WHERE tenant_id = $1::uuid AND channel = 'WEB_CHAT' AND status = 'ACTIVE' AND web_chat_enabled`,
      [session.tenantId],
    )
    const brandRowRes = await tx.query<{
      logo_asset_id: string | null
      design_tokens: Record<string, unknown> | null
      tone: string | null
    }>(`SELECT logo_asset_id, design_tokens, tone FROM brand WHERE tenant_id = $1::uuid`, [session.tenantId])
    const brandLogoRes = effectiveVisualSnapshot?.brand
      ? effectiveVisualSnapshot.brand.logoAssetId
        ? await tx.query<{ id: string; storage_key: string }>(
            `SELECT id, storage_key FROM asset WHERE tenant_id = $1::uuid AND id = $2::uuid AND kind = 'IMAGE' AND ${NOT_REFUSED}`,
            [session.tenantId, effectiveVisualSnapshot.brand.logoAssetId],
          )
        : { rows: [] as { id: string; storage_key: string }[] }
      : await tx.query<{ id: string; storage_key: string }>(
          `SELECT asset.id, asset.storage_key FROM brand b JOIN asset ON asset.tenant_id = b.tenant_id AND asset.id = b.logo_asset_id
           WHERE b.tenant_id = $1::uuid AND asset.kind = 'IMAGE' AND ${NOT_REFUSED}`,
          [session.tenantId],
        )
    const utcTodayRes = await tx.query<{ utc_today: string }>(`SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS utc_today`)
    const utcToday = utcTodayRes.rows[0]?.utc_today ?? new Date().toISOString().slice(0, 10)

    const productSettingRes = await tx.query<ProductSettingRow>(`SELECT price_display, show_moq FROM product_setting WHERE tenant_id = $1::uuid`, [
      session.tenantId,
    ])
    const categoryRes = await tx.query<ProductCategoryRow>(
      `SELECT id, parent_id, name_zh, slug, sort_order, names
       FROM product_category
       WHERE tenant_id = $1::uuid
       ORDER BY sort_order ASC, id ASC`,
      [session.tenantId],
    )
    const productRes = await tx.query<ProductRow>(
      `SELECT id, category_id, sku, model_no, name_zh, slug, price_display
       FROM product
       WHERE tenant_id = $1::uuid AND status = 'ACTIVE'
       ORDER BY created_at ASC, id ASC`,
      [session.tenantId],
    )
    const productIds = productRes.rows.map((p) => p.id)

    let variantRows: ProductVariantRow[] = []
    let copyRows: ProductCopyRow[] = []
    let productFactRows: ProductFactRow[] = []
    let confirmedTierProductIds: string[] = []
    let productAssetDownloadRows: ConfirmedProductAssetDownloadRow[] = []
    let productMainPhotoRows: QualifiedProductMainPhotoRow[] = []

    if (productIds.length > 0) {
      variantRows = (
        await tx.query<ProductVariantRow>(
          `SELECT id, product_id, model_no, sku
           FROM product_variant
           WHERE tenant_id = $1::uuid AND product_id = ANY($2::uuid[])
           ORDER BY sort_order ASC, id ASC`,
          [session.tenantId, productIds],
        )
      ).rows
      copyRows = (
        await tx.query<ProductCopyRow>(
          `SELECT product_id, locale, title, description, selling_points, applications
           FROM product_copy
           WHERE tenant_id = $1::uuid AND product_id = ANY($2::uuid[])`,
          [session.tenantId, productIds],
        )
      ).rows
      productFactRows = (
        await tx.query<ProductFactRow>(
          `SELECT f.id, f.subject_id, f.attribute_key, cad.names AS custom_names
           FROM fact f
           LEFT JOIN custom_attribute_def cad
             ON cad.tenant_id = f.tenant_id AND cad.key = f.attribute_key
           WHERE f.tenant_id = $1::uuid
             AND f.subject_type = 'PRODUCT'
             AND f.subject_id = ANY($2::uuid[])
             AND ${USABLE_PRODUCT_FACT_SQL}
           ORDER BY f.attribute_key ASC, f.id ASC`,
          [session.tenantId, productIds],
        )
      ).rows
      confirmedTierProductIds = (
        await tx.query<{ product_id: string }>(
          `SELECT DISTINCT pt.product_id
           FROM price_tier pt
           JOIN fact f ON f.tenant_id = pt.tenant_id AND f.id = pt.fact_id
           WHERE pt.tenant_id = $1::uuid
             AND pt.product_id = ANY($2::uuid[])
             AND pt.kind = 'TIER'
             AND ${USABLE_PRODUCT_FACT_SQL}`,
          [session.tenantId, productIds],
        )
      ).rows.map((r) => r.product_id)
      productAssetDownloadRows = (
        await tx.query<ConfirmedProductAssetDownloadRow>(
          `SELECT pa.product_id,
                  pa.asset_id,
                  pa.role,
                  pa.sort_order,
                  p.status AS product_status,
                  a.storage_key,
                  a.mime_type,
                  a.size_bytes::text AS size_bytes,
                  a.alt_text,
                  sf.file_name AS source_file_name,
                  sf.scan_status AS source_scan_status,
                  COALESCE(sf.data_level = 'PUBLIC' AND sf.data_level_confirmed_by IS NOT NULL AND sf.data_level_confirmed_at IS NOT NULL AND sf.scan_status = 'CLEAN', false) AS public_approved
           FROM product_asset pa
           JOIN product p ON p.tenant_id = pa.tenant_id AND p.id = pa.product_id
           JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
           LEFT JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
           WHERE pa.tenant_id = $1::uuid
             AND pa.product_id = ANY($2::uuid[])
             AND p.status = 'ACTIVE'
             AND pa.role IN ('DATASHEET', 'MANUAL', 'PHOTOMETRIC')
             AND pa.confirmed_by IS NOT NULL
             AND pa.confirmed_at IS NOT NULL
             AND a.origin = 'UPLOADED'
             AND (
               cardinality(a.rights_issues) = 0
               OR (
                 a.rights_confirmed_at IS NOT NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM asset_rights ar
                   WHERE ar.tenant_id = a.tenant_id
                     AND ar.asset_id = a.id
                     AND ar.valid_until IS NOT NULL
                     AND ar.valid_until <= (now() AT TIME ZONE 'UTC')::date
                 )
               )
             )
             AND (
               sf.id IS NULL
               OR (
                 -- 来源文件没有被商户确认为公开的，连文件名也不列出
                 sf.data_level = 'PUBLIC'
                 AND sf.data_level_confirmed_by IS NOT NULL
                 AND sf.data_level_confirmed_at IS NOT NULL
                 AND sf.scan_status = 'CLEAN'
                 AND (sf.category IS NULL OR sf.category NOT IN ('PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT'))
               )
             )
           ORDER BY pa.sort_order ASC, pa.product_id ASC, pa.asset_id ASC`,
          [session.tenantId, productIds],
        )
      ).rows
      productMainPhotoRows = (
        await tx.query<QualifiedProductMainPhotoRow>(
          `SELECT DISTINCT ON (pa.product_id, pa.role <> 'MAIN', pa.sort_order, pa.asset_id)
                  pa.product_id,
                  pa.asset_id,
                  a.storage_key AS asset_storage_key,
                  sf.storage_key AS source_storage_key,
                  a.alt_text,
                  r.format AS rendition_format,
                  r.width AS rendition_width,
                  r.height AS rendition_height,
                  r.storage_key AS rendition_storage_key,
                  r.mime_type AS rendition_mime_type
             FROM product_asset pa
             JOIN product p ON p.tenant_id = pa.tenant_id AND p.id = pa.product_id
             JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
             JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
             JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
            WHERE pa.tenant_id = $1::uuid
              AND pa.product_id = ANY($2::uuid[])
              AND p.status = 'ACTIVE'
              AND pa.variant_id IS NULL
              AND pa.role IN ('MAIN', 'GALLERY')
              AND pa.confirmed_by IS NOT NULL
              AND pa.confirmed_at IS NOT NULL
              AND ${PUBLIC_PHOTO_SQL}
            ORDER BY pa.product_id ASC,
                     pa.role <> 'MAIN',
                     pa.sort_order ASC,
                     pa.asset_id ASC,
                     ${RENDITION_ORDER_SQL}`,
          [session.tenantId, productIds],
        )
      ).rows
    }

    const confirmedFacts = (
      await tx.query<ConfirmedTenantFactRow>(
        `SELECT f.id,
                f.subject_type,
                f.subject_id,
                f.attribute_key,
                f.value,
                f.status,
                f.confirmed_by,
                to_char(f.valid_until, 'YYYY-MM-DD') AS valid_until,
                f.risk_level,
                cad.names AS custom_names,
                (${USABLE_FACT_EVIDENCE_SQL}) AS has_passed_evidence,
                (${OWN_CLAIM_SHOWN_SQL}) AS own_claim_shown
         FROM fact f
         LEFT JOIN custom_attribute_def cad
           ON cad.tenant_id = f.tenant_id AND cad.key = f.attribute_key
         WHERE f.tenant_id = $1::uuid
           AND f.status = 'CONFIRMED'
           AND ${PRICE_FACT_SHOWN_SQL}
           AND f.confirmed_by IS NOT NULL
           AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
           AND (
             f.risk_level <> 'HIGH'
             OR ${USABLE_FACT_EVIDENCE_SQL}
           )
         ORDER BY f.attribute_key ASC, f.created_at ASC, f.id ASC`,
        [session.tenantId],
      )
    ).rows

    // every fact of this kind, whatever its state: a page block may still point at one
    const internalFactIds = new Set(
      (
        await tx.query<{ id: string; attribute_key: string; names: Record<string, string> | null; buyer_visible: boolean | null }>(
          `SELECT f.id, f.attribute_key, cad.names, cad.buyer_visible FROM fact f
             LEFT JOIN custom_attribute_def cad ON cad.tenant_id = f.tenant_id AND cad.key = f.attribute_key
            WHERE f.tenant_id = $1::uuid`,
          [session.tenantId],
        )
      ).rows
        .filter((f) => isInternalFact(f.attribute_key, f.names, f.buyer_visible))
        .map((f) => f.id),
    )

    const passedFactEvidences = (
      await tx.query<PassedFactEvidenceRow>(
        `SELECT e.fact_id, e.kind, e.certificate_id, e.source_file_id, e.check_status
         FROM fact_evidence e
         LEFT JOIN certificate ec ON ec.tenant_id = e.tenant_id AND ec.id = e.certificate_id
         WHERE e.tenant_id = $1::uuid
           AND e.check_status = 'PASSED'
           AND (
             e.source_file_id IS NOT NULL
             OR (ec.id IS NOT NULL AND (ec.valid_until IS NULL OR ec.valid_until > (now() AT TIME ZONE 'UTC')::date))
           )`,
        [session.tenantId],
      )
    ).rows

    const activeCertificates = (
      await tx.query<ActiveCertificateRow>(
        `SELECT c.id,
                c.scheme_code,
                c.cert_number,
                c.standard,
                c.issuer,
                c.applicable_models,
                c.holder_name,
                c.holder_is_self,
                c.claim_scope,
                to_char(c.valid_until, 'YYYY-MM-DD') AS valid_until,
                da.storage_key AS display_asset_storage_key,
                da.id AS display_asset_id,
                da.mime_type AS display_asset_mime_type,
                COALESCE(dsf.data_level = 'PUBLIC' AND dsf.data_level_confirmed_by IS NOT NULL AND dsf.data_level_confirmed_at IS NOT NULL AND dsf.scan_status = 'CLEAN', false) AS display_asset_public
         FROM certificate c
         LEFT JOIN asset da
           ON da.tenant_id = c.tenant_id
          AND da.id = c.display_asset_id
          AND da.origin = 'UPLOADED'
          AND (
            cardinality(da.rights_issues) = 0
            OR (
              da.rights_confirmed_at IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM asset_rights ar
                WHERE ar.tenant_id = da.tenant_id
                  AND ar.asset_id = da.id
                  AND ar.valid_until IS NOT NULL
                  AND ar.valid_until <= (now() AT TIME ZONE 'UTC')::date
              )
            )
          )
         LEFT JOIN source_file dsf ON dsf.tenant_id = da.tenant_id AND dsf.id = da.source_file_id
         WHERE c.tenant_id = $1::uuid
           AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)
         ORDER BY c.scheme_code ASC, c.cert_number ASC, c.id ASC`,
        [session.tenantId],
      )
    ).rows

    const publicSourceFiles = (
      await tx.query<PublicSourceFileDownloadRow>(
        `SELECT sf.id,
                sf.kind,
                sf.file_name,
                sf.mime_type,
                sf.size_bytes::text AS size_bytes,
                sf.storage_key,
                sf.category
         FROM source_file sf
         WHERE sf.tenant_id = $1::uuid
           AND sf.data_level = 'PUBLIC'
           AND sf.data_level_confirmed_by IS NOT NULL
           AND sf.data_level_confirmed_at IS NOT NULL
           AND sf.scan_status = 'CLEAN'
           AND sf.kind IN ('PDF', 'DOCUMENT', 'OTHER')
           AND (sf.category IS NULL OR sf.category IN ('CATALOG', 'SPEC_SHEET', 'COMPANY_INTRO', 'TEST_REPORT', 'OTHER'))
         ORDER BY sf.created_at ASC, sf.id ASC`,
        [session.tenantId],
      )
    ).rows

    const effectiveActivePage =
      params.activePage && !blockedArticlePageIds.has(params.activePage.pageId) && !blockedArticleRoutes.has(params.activePage.route)
        ? params.activePage
        : undefined
    const effectiveLive: LiveSiteContent | undefined = params.live
      ? {
          ...params.live,
          pages: new Map([...params.live.pages.entries()].filter(([id, page]) => !blockedArticlePageIds.has(id) && !blockedArticleRoutes.has(page.route))),
        }
      : undefined

    // Photos placed on a page (hero, image, gallery…), whether or not a product uses them too
    const pagePhotoIds = imageAssetIds([
      ...(params.publishedDocs
        ? pageRes.rows.map((row) => params.publishedDocs?.get(row.id))
        : effectiveLive
          ? [...effectiveLive.pages.values()].map((page) => page.locales)
          : pageRes.rows.map((row) => row.draft_data)),
      effectiveActivePage?.document,
      params.activeHomePage,
      ...(params.carriedDocs ?? []),
    ])
    const pagePhotoRows =
      pagePhotoIds.length > 0
        ? (
            await tx.query<PublicPhotoRow>(
              `SELECT DISTINCT ON (a.id)
                      a.id AS asset_id,
                      a.storage_key AS asset_storage_key,
                      sf.storage_key AS source_storage_key,
                      a.alt_text,
                      r.format AS rendition_format,
                      r.width AS rendition_width,
                      r.height AS rendition_height,
                      r.storage_key AS rendition_storage_key,
                      r.mime_type AS rendition_mime_type
                 FROM asset a
                 JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
                 JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
                WHERE a.tenant_id = $1::uuid
                  AND a.id = ANY($2::uuid[])
                  AND ${PUBLIC_PHOTO_SQL}
                ORDER BY a.id, ${RENDITION_ORDER_SQL}`,
              [session.tenantId, pagePhotoIds],
            )
          ).rows
        : []

    // published ones (also while reviewed again after publishing) and the one this publish is putting live
    const articleRows = await tx.query<{ pageId: string; summary: string }>(
      `SELECT site_page_id::text AS "pageId", summary FROM content_hub_article
        WHERE tenant_id = $1::uuid AND site_page_id IS NOT NULL
          AND (status = 'PUBLISHED' OR published_release_id IS NOT NULL OR site_page_id = $2::uuid)
        ORDER BY published_at DESC NULLS FIRST, id`,
      [session.tenantId, params.activePage?.pageId ?? null],
    )

    // an article that names a certification nobody has checked is not shown; it returns once the check stands (B2-09)
    const omittedArticles = await articlesNeedingCertificate(tx, session.tenantId)
    const omittedPages = new Set(omittedArticles.flatMap((article) => article.pageId ?? []))
    const shownArticles = articleRows.rows.filter((row) => !omittedPages.has(row.pageId))
    // a publish that keeps the live pages brings back a published article that was left out before
    const returning = effectiveLive
      ? (
          await tx.query<PageRow>(
            `SELECT p.id, p.route, p.page_type, p.draft_data FROM content_hub_article a
               JOIN page p ON p.tenant_id = a.tenant_id AND p.id = a.site_page_id
              WHERE a.tenant_id = $1::uuid AND p.site_id = $2::uuid AND a.status = 'PUBLISHED' AND a.published_release_id IS NOT NULL`,
            [session.tenantId, siteId],
          )
        ).rows.filter((row) => !effectiveLive.pages.has(row.id) && row.id !== effectiveActivePage?.pageId)
      : []

    const ownNameRows = await tx.query<{ key: string; names: Record<string, string> }>(
      'SELECT key, names FROM custom_attribute_def WHERE tenant_id = $1::uuid',
      [session.tenantId],
    )

    // names of the pictures that pages place or active products show, to tell the publisher which of them stay behind
    const wantedPhotos = await tx.query<{ id: string; name: string; of_product: boolean; public_ready: boolean; origin: string; approvable: boolean }>(
      `SELECT * FROM (
         SELECT a.id::text AS id, ${shownNameSql('a')} AS name, a.created_at, a.id = ANY($3::uuid[]) AS on_pages, a.origin,
                a.source_file_id IS NOT NULL AND NOT ('THIRD_PARTY_WATERMARK' = ANY(a.rights_issues)) AS approvable,
                EXISTS (SELECT 1 FROM product_asset pa
                        WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id AND pa.product_id = ANY($2::uuid[])
                          AND pa.variant_id IS NULL AND pa.role IN ('MAIN', 'GALLERY') AND pa.confirmed_by IS NOT NULL) AS of_product,
                EXISTS (SELECT 1 FROM asset_rendition r, source_file sf
                         WHERE sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id AND r.tenant_id = a.tenant_id AND r.asset_id = a.id
                           AND ${PUBLIC_PHOTO_SQL}) AS public_ready
           FROM asset a LEFT JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id
          WHERE a.tenant_id = $1::uuid AND a.kind = 'IMAGE') wanted
        WHERE on_pages OR of_product
        ORDER BY created_at, id`,
      [session.tenantId, productIds, pagePhotoIds],
    )

    const siteRow = siteRes.rows[0] ?? null
    return {
      wantedPhotos: wantedPhotos.rows,
      articles: shownArticles,
      omittedArticles: omittedArticles.filter((article) => articleRows.rows.some((row) => row.pageId === article.pageId)),
      ownSpecNames: ownNameRows.rows,
      names,
      setupNames,
      utcToday,
      effectiveActivePage,
      tenant: tenantRes.rows[0] ?? null,
      site:
        siteRow && effectiveLive
          ? { ...siteRow, settings: effectiveLive.settings, locales: [...effectiveLive.locales] }
          : siteRow && params.publishedDocs
            ? { ...siteRow, settings: withReleasedChoices(siteRow.settings, params.publishedSettings) }
            : siteRow,
      profile: profileRes.rows[0] ?? null,
      productSetting: productSettingRes.rows[0] ?? null,
      pages: (params.publishedDocs
        ? pageRes.rows.flatMap((row) => {
            const docs = params.publishedDocs?.get(row.id)
            return docs ? [{ ...row, draft_data: { ...row.draft_data, locales: docs } }] : []
          })
        : effectiveLive
          ? [...livePageRows(effectiveLive, effectiveActivePage, activeLocale), ...returning]
          : pageRes.rows
      )
        .filter((row) => !omittedPages.has(row.id))
        .map((row) => ({ ...row, draft_data: normalizeStoredDocument(row.draft_data) })),
      redirects: (
        await tx.query<{ from_path: string; to_path: string }>(`SELECT from_path, to_path FROM redirect WHERE tenant_id = $1::uuid AND site_id = $2::uuid`, [
          session.tenantId,
          siteId,
        ])
      ).rows
        // a page renamed in the drafts keeps its live address, so its new redirect waits with it
        .filter((row) => ![...(effectiveLive?.pages.values() ?? [])].some((page) => page.route === row.from_path)),
      categories: categoryRes.rows,
      products: productRes.rows,
      variants: variantRows,
      copies: copyRows,
      productFacts: productFactRows.filter((f) => !internalFactIds.has(f.id)),
      confirmedTierProductIds,
      productAssetDownloads: productAssetDownloadRows,
      productMainPhotos: productMainPhotoRows,
      confirmedFacts: confirmedFacts.filter((f) => !internalFactIds.has(f.id)),
      internalFactIds,
      passedFactEvidences,
      activeCertificates,
      publicSourceFiles,
      pagePhotos: pagePhotoRows,
      brandRow: brandRowRes.rows[0] ?? null,
      brandLogo: brandLogoRes.rows[0],
      webChatEnabled: chatRes.rows.length > 0,
    }
  })

  const rawDefault = snapshot.site?.default_locale
  const defaultLocale: SiteLocale = rawDefault && isSiteLocale(rawDefault) ? rawDefault : activeLocale
  const localeSet = new Set<SiteLocale>([defaultLocale, activeLocale])
  for (const rawLoc of params.publishLocales ?? snapshot.site?.locales ?? []) {
    if (isSiteLocale(rawLoc)) localeSet.add(rawLoc)
  }
  const locales = [...localeSet]

  const industry = parseIndustry(snapshot.tenant?.industry_pack) ?? 'lighting'
  const rawThemeObj = effectiveVisualSnapshot?.theme
    ? { id: effectiveVisualSnapshot.theme.id, overrides: effectiveVisualSnapshot.theme.overrides }
    : snapshot.site?.settings && typeof snapshot.site.settings.theme === 'object' && snapshot.site.settings.theme !== null
      ? (snapshot.site.settings.theme as { id?: unknown; overrides?: unknown })
      : null
  const savedTheme = typeof rawThemeObj?.id === 'string' ? getBuiltinThemeById(rawThemeObj.id) : undefined
  const selectedTheme = savedTheme ?? ALL_BUILTIN_THEMES.find((t) => t.industry === industry) ?? ALL_BUILTIN_THEMES[0]
  if (!selectedTheme) {
    throw new Error('no builtin theme registered in @platform/renderer')
  }
  const parsedOverrides = rawThemeObj?.overrides ? themeOverridesSchema.safeParse(rawThemeObj.overrides) : null
  const themeOverrides: ThemeOverrides | undefined = parsedOverrides?.success && Object.keys(parsedOverrides.data).length > 0 ? parsedOverrides.data : undefined

  const usedIds = new Set<string>()
  const usedRoutes = new Set<string>()
  const presentTypes = new Set<PageType>()
  const pages: SitePageInput[] = []
  const authoredSpecPages: AuthoredSpecPageEntry[] = []

  // 1. 组装商户已入库草稿页（当前目标页若为首页则合并首页当前语种；若为非首页则保持已入库首页原样并仅更新目标页当前语种）
  const activePageForCompile = snapshot.effectiveActivePage
  const persistedHome = snapshot.pages.find((p) => p.page_type === 'HOME')
  const isPublishingNonHomePage = params.activePage !== undefined && params.activePage.pageType !== 'HOME'
  const effectiveActiveHomeDoc = !isPublishingNonHomePage ? (activePageForCompile?.document ?? params.activeHomePage) : undefined

  if (effectiveActiveHomeDoc) {
    const authoredHomeId = activePageForCompile?.pageId ?? params.activeHomePageId ?? persistedHome?.id ?? null
    const homeId = authoredHomeId ?? generatedRequiredPageId(siteId, 'HOME')
    const rawHomeRoute = activePageForCompile?.route ?? params.activeHomeRoute
    const homeRoute = rawHomeRoute && isValidRoute(rawHomeRoute, 'HOME') ? rawHomeRoute : '/'
    authoredSpecPages.push({
      id: authoredHomeId,
      route: homeRoute,
      locale: activeLocale,
      document: effectiveActiveHomeDoc,
    })
    const homeLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const [loc, doc] of Object.entries(persistedHome?.draft_data?.locales ?? {})) {
      if (isSiteLocale(loc) && doc) {
        homeLocales[loc] = normalizePageDataForCompile(doc)
        if (loc !== activeLocale) {
          authoredSpecPages.push({
            id: authoredHomeId,
            route: homeRoute,
            locale: loc,
            document: doc,
          })
        }
      }
    }
    const normalizedActiveHome = normalizePageDataForCompile(effectiveActiveHomeDoc)
    homeLocales[activeLocale] = normalizedActiveHome
    if (!homeLocales[defaultLocale]) {
      homeLocales[defaultLocale] = normalizedActiveHome
    }
    usedIds.add(homeId)
    usedRoutes.add(homeRoute)
    presentTypes.add('HOME')
    pages.push({
      id: homeId,
      type: 'HOME',
      route: homeRoute,
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: homeLocales },
    })
  } else if (persistedHome) {
    const homeRoute = isValidRoute(persistedHome.route, 'HOME') ? persistedHome.route : '/'
    const homeLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const [loc, doc] of Object.entries(persistedHome.draft_data?.locales ?? {})) {
      if (isSiteLocale(loc) && doc) {
        homeLocales[loc] = normalizePageDataForCompile(doc)
        authoredSpecPages.push({
          id: persistedHome.id,
          route: homeRoute,
          locale: loc,
          document: doc,
        })
      }
    }
    if (!homeLocales[defaultLocale]) {
      const firstDoc = Object.values(homeLocales).find((d): d is PageData => d !== undefined)
      homeLocales[defaultLocale] = firstDoc ?? buildDefaultCompliancePage('HOME', defaultLocale)
    }
    usedIds.add(persistedHome.id)
    usedRoutes.add(homeRoute)
    presentTypes.add('HOME')
    pages.push({
      id: persistedHome.id,
      type: 'HOME',
      route: homeRoute,
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: homeLocales },
    })
  }

  for (const row of snapshot.pages) {
    if (row.page_type === 'HOME' || usedIds.has(row.id)) continue
    const pageType = row.page_type as PageType
    if ((SINGLETON_PAGE_TYPES as readonly string[]).includes(pageType) && presentTypes.has(pageType)) continue
    if (!isValidRoute(row.route, pageType) || usedRoutes.has(row.route)) continue

    const isTargetRow = isPublishingNonHomePage && activePageForCompile?.pageId === row.id
    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    if (isTargetRow && activePageForCompile) {
      docLocales[activeLocale] = normalizePageDataForCompile(activePageForCompile.document)
      authoredSpecPages.push({
        id: row.id,
        route: row.route,
        locale: activeLocale,
        document: activePageForCompile.document,
      })
    }
    for (const [loc, doc] of Object.entries(row.draft_data?.locales ?? {})) {
      if (isSiteLocale(loc) && doc) {
        if (isTargetRow && loc === activeLocale) continue
        docLocales[loc] = normalizePageDataForCompile(doc)
        authoredSpecPages.push({
          id: row.id,
          route: row.route,
          locale: loc,
          document: doc,
        })
      }
    }
    if (!docLocales[defaultLocale]) {
      const firstDoc = Object.values(docLocales).find((d): d is PageData => d !== undefined)
      docLocales[defaultLocale] = firstDoc ?? buildDefaultCompliancePage(pageType, defaultLocale, legalIdentity(snapshot.names, defaultLocale))
    }
    usedIds.add(row.id)
    usedRoutes.add(row.route)
    presentTypes.add(pageType)
    pages.push({
      id: row.id,
      type: pageType,
      route: row.route,
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: docLocales },
    })
  }

  // 2. 自动补齐合规必需页（CONTACT / PRIVACY / TERMS / NOT_FOUND）
  for (const reqType of REQUIRED_PAGE_TYPES) {
    if (presentTypes.has(reqType)) continue
    const candidateId = generatedRequiredPageId(siteId, reqType)
    const pageId = usedIds.has(candidateId) ? deterministicUuid(siteId, `compliance-alt:${reqType}:${usedIds.size}`) : candidateId
    const candidates = FALLBACK_ROUTE_CANDIDATES[reqType] ?? [`/${reqType.toLowerCase().replace(/_/g, '-')}`]
    const route = candidates.find((r) => !usedRoutes.has(r)) ?? `/${reqType.toLowerCase().replace(/_/g, '-')}-${pageId.slice(0, 6)}`

    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const loc of locales) {
      docLocales[loc] = buildDefaultCompliancePage(reqType, loc, legalIdentity(snapshot.names, loc))
    }
    usedIds.add(pageId)
    usedRoutes.add(route)
    presentTypes.add(reqType)
    pages.push({
      id: pageId,
      type: reqType,
      route,
      document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: docLocales },
    })
  }

  // The legal pages state the company name and public e-mail of this publish
  const legalContact = snapshot.profile?.contacts?.email
  for (const [i, page] of pages.entries()) {
    const { type } = page
    if (type !== 'PRIVACY' && type !== 'TERMS') continue
    const { locales: docs } = page.document as { locales: Partial<Record<SiteLocale, PageData>> }
    const current = Object.entries(docs).flatMap(([loc, doc]) => {
      if (!isSiteLocale(loc) || !doc) return []
      const identity = { ...legalIdentity(snapshot.names, loc), email: legalContact?.public ? legalContact.value : undefined }
      return [[loc, withCurrentLegalText(doc, type, loc, snapshot.names.signUpLabels, identity)] as const]
    })
    pages[i] = { ...page, document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: Object.fromEntries(current) } }
  }

  // A table setup or the article writer filled with stored keys reads with the names; wording the merchant typed stays
  const specFacts = new Map([...snapshot.confirmedFacts, ...snapshot.productFacts].map((f) => [f.id, f]))
  for (const [i, page] of pages.entries()) {
    const { locales: docs } = page.document as { locales: Partial<Record<SiteLocale, PageData>> }
    const named = Object.entries(docs).flatMap(([loc, doc]) =>
      isSiteLocale(loc) && doc ? [[loc, withSpecNames(doc, loc, specFacts, snapshot.site?.settings)]] : [],
    )
    pages[i] = { ...page, document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: Object.fromEntries(named) } }
  }

  // what no page may cite: certifications not to be said in the merchant's name, and what stays with the merchant
  const claimOnlyFactIds = new Set([
    ...snapshot.internalFactIds,
    ...snapshot.confirmedFacts
      .filter((f) => !f.own_claim_shown && classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) === 'certification')
      .map((f) => f.id),
  ])

  // 3. 将本租户已确认上架商品（status = 'ACTIVE'）生成买家商品详情页与商品目录页，统一引用已确认事实
  const copyByKey = new Map<string, ProductCopyRow>()
  for (const c of snapshot.copies) {
    copyByKey.set(`${c.product_id}:${c.locale}`, c)
  }
  const factsByProduct = new Map<string, ProductFactRow[]>()
  // an unchecked certification claim is not a spec row (B2-09)
  for (const f of snapshot.productFacts.filter((row) => !claimOnlyFactIds.has(row.id))) {
    const bucket = factsByProduct.get(f.subject_id) ?? []
    bucket.push(f)
    factsByProduct.set(f.subject_id, bucket)
  }

  const productTitleFor = (product: ProductRow, locale: SiteLocale): string => {
    const direct = copyByKey.get(`${product.id}:${locale}`) ?? copyByKey.get(`${product.id}:${defaultLocale}`)
    if (direct?.title) return sanitizePlainText(direct.title, 90)
    // A merchant who types the model number as the name gets it once, not twice.
    const combined = [...new Set([product.model_no, product.name_zh].filter(Boolean))].join(' ')
    return sanitizePlainText(combined || product.sku || product.slug, 90)
  }

  const productDescFor = (product: ProductRow, locale: SiteLocale): string | undefined => {
    const direct = copyByKey.get(`${product.id}:${locale}`) ?? copyByKey.get(`${product.id}:${defaultLocale}`)
    if (direct?.description && direct.description.trim().length > 0) {
      return sanitizePlainText(direct.description, 240)
    }
    return undefined
  }

  // selling points and applications, as the page's own text: the publish checks read it like the description
  const productPointsFor = (product: ProductRow, locale: SiteLocale) => {
    const copy = copyByKey.get(`${product.id}:${locale}`) ?? copyByKey.get(`${product.id}:${defaultLocale}`)
    const chrome = siteChrome(locale)
    return (
      [
        [chrome.sellingPoints, copy?.selling_points],
        [chrome.applications, copy?.applications],
      ] as const
    ).flatMap(([heading, list]) => {
      const items = (list ?? []).filter((item) => item.trim().length > 0).slice(0, 20)
      if (items.length === 0) return []
      return [
        { type: 'h' as const, level: 2 as const, children: [{ text: heading }] },
        { type: 'ul' as const, items: items.map((item) => [{ text: sanitizePlainText(item, 200) }]) },
      ]
    })
  }

  const effectiveStorageTarget = params.storefrontTarget !== undefined ? params.storefrontTarget : resolveEffectiveStorefrontPublishTarget()
  const readRenditionObject = async (storageKey: string): Promise<{ body: Uint8Array; meta: StoredObjectMeta } | null> => {
    if (effectiveStorageTarget?.storage?.getObject) {
      return effectiveStorageTarget.storage.getObject({ tenantId: session.tenantId, path: storageKey })
    }
    if (effectiveStorageTarget?.siteEngine.readObject) {
      return effectiveStorageTarget.siteEngine.readObject({ tenantId: session.tenantId, path: storageKey })
    }
    return null
  }

  /** For a check that writes no release: a file that is there stands in with no content. */
  const lookOnly = async (storageKey: string): Promise<{ body: Uint8Array } | null> => {
    const has = effectiveStorageTarget?.storage?.hasObject
    if (!has) return readRenditionObject(storageKey)
    return (await has.call(effectiveStorageTarget.storage, { tenantId: session.tenantId, path: storageKey })) ? { body: new Uint8Array(1) } : null
  }

  interface StagedQualifiedMainPhoto {
    readonly assetId: string
    readonly releaseRelPath: string
    readonly publicPath: string
    readonly contentType: string
    readonly bytes: Uint8Array
    readonly actualSha256: string
    readonly width: number
    readonly height: number
    readonly altTextMap: Record<string, string> | null
  }

  const FORMAT_EXT_AND_MIME: Readonly<Record<QualifiedProductMainPhotoRow['rendition_format'], { readonly ext: string; readonly mime: string }>> = {
    WEBP: { ext: 'webp', mime: 'image/webp' },
    AVIF: { ext: 'avif', mime: 'image/avif' },
    PNG: { ext: 'png', mime: 'image/png' },
    JPEG: { ext: 'jpg', mime: 'image/jpeg' },
  }

  /** 每个产品可公开的照片，按商户顺序；第一张用于目录卡片与分享图 */
  const qualifiedPhotosByProduct = new Map<string, StagedQualifiedMainPhoto[]>()
  const stagedPhotoByAssetId = new Map<string, StagedQualifiedMainPhoto>()
  const binaryFiles: Record<string, { readonly content: Uint8Array; readonly contentType: string }> = {}

  const filesOnRequest: Record<string, { readonly storageKey: string; readonly contentType: string }> = {}

  /** The photo's website file as it is now: a photo approved again while this publish runs has another one. */
  const currentRendition = (assetId: string) =>
    params.db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<PublicPhotoRow>(
        `SELECT a.id AS asset_id, a.storage_key AS asset_storage_key, sf.storage_key AS source_storage_key, a.alt_text,
                r.format AS rendition_format, r.width AS rendition_width, r.height AS rendition_height,
                r.storage_key AS rendition_storage_key, r.mime_type AS rendition_mime_type
           FROM asset a
           JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
           JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
          WHERE a.tenant_id = $1::uuid AND a.id = $2::uuid AND ${PUBLIC_PHOTO_SQL}
          ORDER BY ${RENDITION_ORDER_SQL}
          LIMIT 1`,
        [session.tenantId, assetId],
      )
      return res.rows[0]
    })
  /** Null when the file is not there, and for a row that names an original: an original is never read for a page. */
  const readPhoto = async (row: PublicPhotoRow) => {
    const key = row.rendition_storage_key
    if (!key || key === row.asset_storage_key || key === row.source_storage_key) return null
    return (params.filesUnread || params.filesOnRequest ? lookOnly : readRenditionObject)(key).catch(() => null)
  }

  const stagePhoto = async (wanted: PublicPhotoRow): Promise<StagedQualifiedMainPhoto | null> => {
    const known = stagedPhotoByAssetId.get(wanted.asset_id)
    if (known) return known
    let row = wanted
    let storedObj = await readPhoto(row)
    if (!storedObj) {
      const now = await currentRendition(row.asset_id)
      if (now && now.rendition_storage_key !== row.rendition_storage_key) {
        row = now
        storedObj = await readPhoto(row)
      }
    }
    const fmt = FORMAT_EXT_AND_MIME[row.rendition_format]
    if (!fmt) return null
    if (!storedObj || !(storedObj.body instanceof Uint8Array) || storedObj.body.byteLength === 0) return null
    const bytes = new Uint8Array(storedObj.body)
    const actualSha256 = createHash('sha256')
      .update(params.filesOnRequest ? row.rendition_storage_key : bytes)
      .digest('hex')
    const releaseRelPath = `assets/products/photo.${actualSha256}.${fmt.ext}`
    const contentType = fmt.mime
    const width = typeof row.rendition_width === 'number' && row.rendition_width > 0 ? Math.trunc(row.rendition_width) : 1200
    const height = typeof row.rendition_height === 'number' && row.rendition_height > 0 ? Math.trunc(row.rendition_height) : 900

    if (params.filesOnRequest) filesOnRequest[releaseRelPath] = { storageKey: row.rendition_storage_key, contentType }
    else binaryFiles[releaseRelPath] = { content: bytes, contentType }
    const staged: StagedQualifiedMainPhoto = {
      assetId: row.asset_id,
      releaseRelPath,
      publicPath: `/${releaseRelPath}`,
      contentType,
      bytes,
      actualSha256,
      width,
      height,
      altTextMap: row.alt_text,
    }
    stagedPhotoByAssetId.set(row.asset_id, staged)
    return staged
  }

  for (const row of snapshot.productMainPhotos) {
    const staged = await stagePhoto(row)
    if (!staged) continue
    const ofProduct = qualifiedPhotosByProduct.get(row.product_id) ?? []
    if (ofProduct.length < 6) qualifiedPhotosByProduct.set(row.product_id, [...ofProduct, staged])
  }
  for (const row of snapshot.pagePhotos) await stagePhoto(row)

  const productPhotoAltFor = (photo: StagedQualifiedMainPhoto, product: ProductRow, locale: SiteLocale): string => {
    const rawDirect = photo.altTextMap?.[locale]
    if (typeof rawDirect === 'string' && rawDirect.trim().length > 0) {
      return sanitizePlainText(rawDirect, 200)
    }
    const rawFallback = photo.altTextMap?.[defaultLocale]
    if (typeof rawFallback === 'string' && rawFallback.trim().length > 0) {
      return sanitizePlainText(rawFallback, 200)
    }
    return sanitizePlainText(productTitleFor(product, locale), 200)
  }

  let catalogPageId: string | null = null
  const generatedCatalogPages: SitePageInput[] = []
  const detailRouteByProduct = new Map<string, string>()

  let shopListing: AssembledMerchantSitePayload['shopListing']
  if (snapshot.products.length > 0) {
    const detailPageIdByProduct = new Map<string, string>()

    for (const product of snapshot.products) {
      const baseSeg = sanitizeSlugSegment(product.slug, product.id)
      let detailRoute = `/products/${baseSeg}`
      if (usedRoutes.has(detailRoute)) {
        detailRoute = `/products/${baseSeg}-${product.id.slice(0, 6).toLowerCase()}`
      }
      const detailPageId = usedIds.has(product.id) ? deterministicUuid(siteId, `product-detail:${product.id}`) : product.id
      usedIds.add(detailPageId)
      usedRoutes.add(detailRoute)
      detailPageIdByProduct.set(product.id, detailPageId)
      detailRouteByProduct.set(product.id, detailRoute)

      const productFacts = (factsByProduct.get(product.id) ?? []).slice(0, 60)
      const photos = qualifiedPhotosByProduct.get(product.id) ?? []
      const mainPhoto = photos[0]
      const detailLocales: Partial<Record<SiteLocale, PageData>> = {}

      for (const loc of locales) {
        const title = productTitleFor(product, loc)
        const desc = productDescFor(product, loc)
        const chrome = siteChrome(loc)
        const mainPhotoAlt = mainPhoto ? productPhotoAltFor(mainPhoto, product, loc) : ''
        const content: PageData['content'] = [
          {
            type: 'Hero',
            props: {
              id: 'product-hero',
              _v: 1,
              headline: title,
              ...(desc ? { subheadline: desc } : {}),
              media:
                photos.length > 1
                  ? { kind: 'carousel', images: photos.map((p) => ({ assetId: p.assetId, alt: productPhotoAltFor(p, product, loc) })) }
                  : mainPhoto
                    ? { kind: 'image', image: { assetId: mainPhoto.assetId, alt: mainPhotoAlt } }
                    : { kind: 'none' },
              align: 'start',
            },
          },
        ]
        const points = productPointsFor(product, loc)
        if (points.length > 0) {
          content.push({ type: 'RichText', props: { id: 'product-points', _v: 1, content: { blocks: points }, width: 'normal' } })
        }
        if (productFacts.length > 0) {
          content.push({
            type: 'SpecTable',
            props: {
              id: 'product-specs',
              _v: 1,
              title: chrome.specifications,
              striped: true,
              source: {
                kind: 'rows',
                rows: productFacts.map((f) => ({
                  label: resolveLocalizedName(
                    withOwnNameTranslation(f.custom_names, loc, snapshot.site?.settings),
                    loc,
                    knownSpecName(f.attribute_key, loc) ?? humanizeAttributeKey(f.attribute_key),
                    80,
                  ),
                  value: { $fact: f.id },
                })),
              },
            },
          })
        }
        content.push({
          type: 'InquiryForm',
          props: {
            id: 'product-inquiry',
            _v: 1,
            title: chrome.productQuoteTitle,
            // a product question often comes with a drawing
            extraFields: ['company', 'country', 'attachment'],
            submitLabel: chrome.sendInquiry,
            consentText: chrome.productConsent,
            successMessage: chrome.productSuccess,
          },
        })

        detailLocales[loc] = {
          root: {
            props: {
              title,
              ...(desc ? { description: desc } : {}),
              ...(mainPhoto ? { ogImage: { assetId: mainPhoto.assetId, alt: mainPhotoAlt } } : {}),
            },
          },
          content,
        }
      }

      const detailPage: SitePageInput = {
        id: detailPageId,
        type: 'CUSTOM',
        route: detailRoute,
        document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: detailLocales },
      }
      pages.push(detailPage)
      generatedCatalogPages.push(detailPage)
    }

    // "Certified" alone says nothing on a card: a certificate whose value does not name it is written with its name
    const cardSummary = (fact: ProductFactRow, locale: SiteLocale) => {
      // a minimum order is a number that needs its name: the one the product page's table gives it
      const label = fact.attribute_key === 'moq' ? publicSpecLabel('moq', locale) : undefined
      if (label) {
        const value = formatBuyerFactValue(snapshot.confirmedFacts.find((f) => f.id === fact.id)?.value, locale)
        if (value !== '') return sanitizePlainText(`${label}${locale.startsWith('zh') ? '：' : ': '}${value}`, 140)
      }
      const name = certificateName(fact.attribute_key)
      const value = name ? formatBuyerFactValue(snapshot.confirmedFacts.find((f) => f.id === fact.id)?.value, locale) : ''
      if (!name || value === '' || value.includes(name)) return { $fact: fact.id }
      return sanitizePlainText(`${name}${locale.startsWith('zh') ? '：' : ': '}${value}`, 140)
    }

    // What rests on a certificate record ends with it. Card text is copied to other places without a mark, so no card
    // says such a fact: the badges and the specification table do.
    const restsOnCertificate = new Set(snapshot.passedFactEvidences.filter((e) => e.certificate_id).map((e) => e.fact_id))

    const buildCatalogItemsForLocale = (loc: SiteLocale) =>
      snapshot.products.slice(0, 48).map((product) => {
        const productFacts = factsByProduct.get(product.id) ?? []
        // A card shows a bare value, so not one that says nothing without its name (carton size, a count, an own key).
        const primaryFact = productFacts.find((f) => !f.attribute_key.startsWith('x_') && !NOT_ON_CARDS.has(f.attribute_key) && !restsOnCertificate.has(f.id))
        const desc = productDescFor(product, loc)
        const targetPageId = detailPageIdByProduct.get(product.id) ?? product.id
        const mainPhoto = qualifiedPhotosByProduct.get(product.id)?.[0]
        return {
          id: product.id,
          name: productTitleFor(product, loc),
          ...(primaryFact ? { specSummary: cardSummary(primaryFact, loc) } : desc ? { specSummary: sanitizePlainText(desc, 140) } : {}),
          ...(mainPhoto
            ? {
                image: {
                  assetId: mainPhoto.assetId,
                  alt: productPhotoAltFor(mainPhoto, product, loc),
                },
              }
            : {}),
          link: { kind: 'page' as const, pageId: targetPageId },
        }
      })

    shopListing = { totalCount: snapshot.products.length, items: buildCatalogItemsForLocale(activeLocale) }

    if (!usedRoutes.has('/products')) {
      const candidateCatalogId = generatedCatalogPageId(siteId)
      catalogPageId = usedIds.has(candidateCatalogId) ? deterministicUuid(siteId, `catalog-alt:${usedIds.size}`) : candidateCatalogId
      usedIds.add(catalogPageId)
      usedRoutes.add('/products')

      const catalogLocales: Partial<Record<SiteLocale, PageData>> = {}
      for (const loc of locales) {
        const chrome = siteChrome(loc)
        const items = buildCatalogItemsForLocale(loc)

        catalogLocales[loc] = {
          root: {
            props: {
              title: chrome.catalogTitle,
              description: chrome.catalogDescription,
            },
          },
          content: [
            {
              type: 'Catalog',
              props: {
                id: 'merchant-catalog',
                _v: 1,
                _variant: 'list-view',
                title: chrome.catalogTitle,
                totalCount: snapshot.products.length,
                items,
                filterGroups: [],
                reviews: [],
                suggestions: [],
              },
            },
          ],
        }
      }

      const catalogPage: SitePageInput = {
        id: catalogPageId,
        type: 'CUSTOM',
        route: '/products',
        document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: catalogLocales },
      }
      pages.push(catalogPage)
      generatedCatalogPages.push(catalogPage)
    } else {
      const existingProductsIdx = pages.findIndex((p) => p.route === '/products')
      const existingProductsPage = existingProductsIdx >= 0 ? pages[existingProductsIdx] : undefined
      if (existingProductsPage) {
        catalogPageId = existingProductsPage.id
        const rawLocales = (existingProductsPage.document as { locales?: Partial<Record<SiteLocale, PageData>> }).locales ?? {}
        const hydratedLocales: Partial<Record<SiteLocale, PageData>> = {}
        for (const [locKey, pageDoc] of Object.entries(rawLocales)) {
          if (!isSiteLocale(locKey) || !pageDoc) continue
          const items = buildCatalogItemsForLocale(locKey)
          const listing = shopListingOf(pageDoc.content)
          const nextContent = pageDoc.content.map((blk) =>
            blk === listing ? ({ ...blk, props: { ...blk.props, totalCount: snapshot.products.length, items } } as PageData['content'][number]) : blk,
          )
          hydratedLocales[locKey] = { ...pageDoc, content: nextContent }
        }
        pages[existingProductsIdx] = {
          ...existingProductsPage,
          document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: hydratedLocales },
        }
      }
    }
  } else if (usedRoutes.has('/products')) {
    catalogPageId = pages.find((p) => p.route === '/products')?.id ?? null
  }

  const validPageIds = new Set(pages.map((p) => p.id))
  const homePage = pages.find((p) => p.type === 'HOME')
  const contactPage = pages.find((p) => p.type === 'CONTACT')
  const privacyPage = pages.find((p) => p.type === 'PRIVACY')
  const termsPage = pages.find((p) => p.type === 'TERMS')
  if (!homePage || !contactPage || !privacyPage || !termsPage) {
    throw new Error('failed to assemble required compliance pages')
  }

  const aboutPage = pages.find((p) => p.type === 'ABOUT')
  const pageLink = (pageId: string) => ({ kind: 'page' as const, pageId })
  const defaultNav: SiteSettings['header']['nav'] = [
    { label: buildLocalizedMap(locales, (l) => siteChrome(l).home), link: { kind: 'page', pageId: homePage.id } },
    ...(catalogPageId && isLinkValid({ kind: 'page', pageId: catalogPageId }, validPageIds)
      ? [{ label: buildLocalizedMap(locales, (l) => siteChrome(l).products), link: { kind: 'page' as const, pageId: catalogPageId } }]
      : []),
    ...(aboutPage
      ? [
          {
            label: buildLocalizedMap(locales, (l) => (l === 'zh-TW' ? '公司介紹' : l.startsWith('zh') ? '公司介绍' : l === 'ar' ? 'الشركة' : 'Company')),
            link: pageLink(aboutPage.id),
          },
        ]
      : []),
    { label: buildLocalizedMap(locales, (l) => siteChrome(l).contact), link: { kind: 'page', pageId: contactPage.id } },
  ]
  // Sites generated before zh-TW had its own wording saved the Simplified built-in menu in the zh-TW slot.
  const oldZhTw: Record<string, string> = { 首页: '首頁', 产品: '產品', 公司介绍: '公司介紹', 联系我们: '聯絡我們' }
  // The saved navigation wins, minus links to pages that are gone; the product list built at publish time is added to it,
  // unless the merchant saved the menu themselves
  const menuLink = menuLinkOf(siteId, pages)
  const nav = storedHeaderMenu(snapshot.site?.settings)
    .map((item) => (item.link ? { ...item, link: menuLink(item.link) } : item))
    .filter((item) => !item.link || isLinkValid(item.link, validPageIds))
    .map((item) => {
      // A language added after the menu was saved has no label yet. A built-in label the merchant kept is translated with it.
      const builtin = defaultNav.find((d) => d.link?.kind === 'page' && item.link?.kind === 'page' && d.link.pageId === item.link.pageId)
      const kept = builtin && item.label.en?.toLowerCase() === builtin.label.en?.toLowerCase()
      const label = kept ? { ...builtin.label, ...item.label } : item.label
      const traditional = oldZhTw[label['zh-TW'] ?? '']
      const next = traditional ? { ...label, 'zh-TW': traditional } : { ...label }
      // Menu labels the merchant wrote are translated in the languages page; built-in ones keep the built-in wording.
      for (const l of locales) {
        const own = menuTextTranslation(snapshot.site?.settings, l, item.label.en ?? item.label['zh-CN'])
        if (own && !item.label[l]) next[l] = own
        else if (kept && l === 'ar' && next.ar === next.en) next.ar = builtin.label.ar ?? next.ar
      }
      return { ...item, label: next }
    })
  const linksTo = (pageId: string) => nav.some((item) => item.link?.kind === 'page' && item.link.pageId === pageId)
  if (
    !hasSavedMenus(snapshot.site?.settings) &&
    catalogPageId &&
    validPageIds.has(catalogPageId) &&
    nav.length > 0 &&
    nav.length < 8 &&
    !linksTo(catalogPageId)
  ) {
    nav.splice(1, 0, { label: buildLocalizedMap(locales, (l) => siteChrome(l).products), link: pageLink(catalogPageId) })
  }

  // The footer columns, read like the header menu; a column with no link left is not shown
  const footerText = (text: SiteSettings['footer']['columns'][number]['title']) => {
    const next = { ...text }
    for (const l of locales) {
      const own = menuTextTranslation(snapshot.site?.settings, l, text.en ?? text['zh-CN'])
      if (own && !next[l]) next[l] = own
    }
    return next
  }
  const footerColumns = storedFooterColumns(snapshot.site?.settings).flatMap((column) => {
    const links = column.links
      .map((item) => ({ label: footerText(item.label), link: menuLink(item.link) }))
      .filter((item) => isLinkValid(item.link, validPageIds))
    return links.length > 0 ? [{ title: footerText(column.title), links }] : []
  })

  // /content/brand 的「是否在网站展示」：未公开的字段不进买家站
  const hidden = snapshot.profile?.fieldVisibility ?? {}
  const contacts = snapshot.profile?.contacts ?? {}
  const brandFor = (l: SiteLocale): string => sanitizePlainText(companyNames(snapshot.names, l).brand, 60)
  const footerNameFor = (l: SiteLocale): string => sanitizePlainText(companyNames(snapshot.names, l).footer, 120)
  const brandEn = brandFor('en')
  // 只放商户确认公开的邮箱；没有就不放，绝不编一个地址
  const contactEmail = contacts.email?.public ? contacts.email.value : undefined

  // /seo title template and fallback description, per language; empty ones keep the built-in wording
  const savedSeo = snapshot.site?.settings?.seo as { titleTemplate?: Record<string, string>; defaultDescription?: Record<string, string> } | undefined
  // Setup stored the name of that day in the SEO fields; a merchant's own wording is never just that name
  const outdated = outdatedNames(snapshot.names, snapshot.setupNames)
  const generated = [...snapshot.setupNames, ...outdated]
  const titleTemplateFor = (l: SiteLocale): string => {
    const raw = savedSeo?.titleTemplate?.[l] ?? ''
    const saved = generated.includes(raw.replace(/^%s · /, '').trim()) ? '' : raw
    const template = stripTags(saved.replaceAll('{{siteName}}', brandFor(l)).replaceAll('{{pageTitle}}', '%s'))
    return template.includes('%s') ? sanitizePlainText(template, 80) : `%s · ${brandFor(l)}`
  }
  // The logo saved on /site/theme (brand.logo_asset_id); without a readable file the header keeps the text link.
  const logoObject =
    snapshot.brandLogo && hidden.brandIdentity !== 'private' ? await readRenditionObject(snapshot.brandLogo.storage_key).catch(() => null) : null
  const logoImage = logoObject ? readLogoImage(logoObject.body) : null

  const motion = storedMotion(snapshot.site?.settings)
  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: {
      id: selectedTheme.id,
      ...(themeOverrides ? { overrides: themeOverrides } : {}),
    },
    defaultLocale,
    locales,
    header: {
      name: buildLocalizedMap(locales, brandFor),
      logo: snapshot.brandLogo && logoImage ? { assetId: snapshot.brandLogo.id, alt: brandEn } : null,
      nav: nav.length > 0 ? nav : defaultNav,
      languageSwitcher: locales.length > 1,
      inquiryButton: {
        enabled: true,
        label: buildLocalizedMap(locales, (l) => siteChrome(l).inquireNow),
      },
    },
    footer: {
      columns: footerColumns,
      legal: {
        privacyPageId: privacyPage.id,
        termsPageId: termsPage.id,
      },
      copyright: buildLocalizedMap(locales, (l) =>
        l.startsWith('zh') ? `${footerNameFor(l)}。${siteChrome(l).rights}` : `${footerNameFor(l).replace(/\.$/, '')}. ${siteChrome(l).rights}`,
      ),
      social: [],
      aiNotice: false,
    },
    contact: {
      ...(contactEmail ? { email: contactEmail } : {}),
      ...(contacts.phone?.public ? { phone: contacts.phone.value } : {}),
      ...(contacts.address?.public ? { address: contacts.address.value } : {}),
    },
    seo: {
      titleTemplate: buildLocalizedMap(locales, titleTemplateFor),
      defaultDescription: buildLocalizedMap(locales, (l) => {
        const saved = savedSeo?.defaultDescription?.[l] ?? ''
        return (!generated.includes(saved.trim()) && stripTags(saved)) || `${brandFor(l)}${l.startsWith('zh') ? '' : ' '}${siteChrome(l).storefront}`
      }),
    },
    analytics: {},
    ...(motion ? { motion } : {}),
  }

  const assets = new Map<string, RenderAssetMeta>()
  // Only photos whose file goes into this release: an uploaded photo that is not cleared for buyers has no public address
  for (const photo of stagedPhotoByAssetId.values()) {
    const fallbackAlt = (typeof photo.altTextMap?.[defaultLocale] === 'string' && photo.altTextMap[defaultLocale].trim()) || brandEn
    assets.set(photo.assetId, {
      id: photo.assetId,
      publicPath: photo.publicPath,
      width: photo.width,
      height: photo.height,
      altText: sanitizePlainText(fallbackAlt, 200),
      contentSha256: photo.actualSha256,
    })
  }

  for (const placedId of imageAssetIds([...pages.map((p) => p.document), ...(params.carriedDocs ?? [])])) {
    if (assets.has(placedId)) continue
    const item = starterCc0ById(placedId)
    if (!item) continue
    // a check that builds no release needs no bytes, so a missing file is left for the publish and the preview to report
    let bytes: Uint8Array | undefined
    if (!params.filesUnread) {
      try {
        bytes = (await readStarterCc0Bytes(placedId))?.bytes
      } catch (error) {
        if (!params.starterFilesOptional) throw error
        console.error('[canvas] starter photo left out:', error instanceof Error ? error.message : error)
      }
    }
    // without bytes the address is made from the file name, as a preview's photos are from their storage keys
    const contentSha256 = createHash('sha256')
      .update(bytes ?? item.file)
      .digest('hex')
    const relPath = `assets/starter/${item.slug}.${contentSha256.slice(0, 16)}.webp`
    if (bytes) binaryFiles[relPath] = { content: bytes, contentType: 'image/webp' }
    assets.set(item.assetId, {
      id: item.assetId,
      publicPath: `/${relPath}`,
      width: item.width,
      height: item.height,
      altText: sanitizePlainText(starterCc0Label(item, defaultLocale), 200),
      contentSha256,
    })
  }

  if (snapshot.brandLogo && logoImage) {
    const contentSha256 = createHash('sha256').update(logoImage.bytes).digest('hex')
    const logoPath = `assets/brand/logo.${contentSha256}.${logoImage.ext}`
    const height = Math.min(48, logoImage.height)
    binaryFiles[logoPath] = { content: logoImage.bytes, contentType: logoImage.mime }
    assets.set(snapshot.brandLogo.id, {
      id: snapshot.brandLogo.id,
      publicPath: `/${logoPath}`,
      width: Math.round((logoImage.width * height) / logoImage.height),
      height,
      altText: brandEn,
      contentSha256,
    })
  }

  // 4. 从已入库站点页面与已确认事实组装 BuyerPagesCompileInput（零未确认事实、零过期证书、零越权附件）
  const confirmedFactMap = new Map<string, ConfirmedTenantFactRow>()
  for (const cf of snapshot.confirmedFacts) {
    // an FAQ answer citing a claim that may not be said is left out like any other unusable fact
    if (!claimOnlyFactIds.has(cf.id)) confirmedFactMap.set(cf.id.toLowerCase(), cf)
  }

  const resolveGuardedRichText = (rawDoc: unknown): { readonly text: string; readonly referencedFactIds: readonly string[] } | null => {
    if (!rawDoc || typeof rawDoc !== 'object') return null
    const scanned = scanFactRefs(rawDoc)
    if (scanned.malformed.length > 0) return null
    const referencedFactIds = [...new Set(scanned.refs.map((r) => r.factId.toLowerCase()))]
    for (const refId of referencedFactIds) {
      if (!confirmedFactMap.has(refId)) return null
    }
    const blocks = (rawDoc as { blocks?: unknown }).blocks
    if (!Array.isArray(blocks)) return null

    const renderInlines = (nodes: unknown): string | null => {
      if (!Array.isArray(nodes)) return ''
      let acc = ''
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue
        const rec = node as Record<string, unknown>
        if (typeof rec.text === 'string') {
          acc += rec.text
        } else if (typeof rec.$fact === 'string') {
          const matched = confirmedFactMap.get(rec.$fact.toLowerCase())
          if (!matched) return null
          acc += formatBuyerFactValue(matched.value, defaultLocale)
        }
      }
      return acc
    }

    const lines: string[] = []
    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue
      const bRec = blk as Record<string, unknown>
      if (Array.isArray(bRec.items)) {
        for (const itemNodes of bRec.items) {
          const rendered = renderInlines(itemNodes)
          if (rendered === null) return null
          if (rendered.trim()) lines.push(rendered.trim())
        }
      } else {
        const rendered = renderInlines(bRec.children)
        if (rendered === null) return null
        if (rendered.trim()) lines.push(rendered.trim())
      }
    }

    const combined = lines
      .join(' ')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!combined || combined.includes('$fact')) return null
    return { text: combined, referencedFactIds }
  }

  const pageRouteById = new Map<string, string>()
  for (const p of pages) {
    pageRouteById.set(p.id, p.route)
  }

  const authoredIds = new Set(authoredSpecPages.map((entry) => entry.id).filter((id): id is string => typeof id === 'string'))
  const authoredSitePages = pages
    .filter((p) => authoredIds.has(p.id) || (p.type === 'HOME' && authoredSpecPages.some((a) => a.route === p.route)))
    .sort((a, b) => {
      const rank = (t: PageType): number => (t === 'FAQ' ? 0 : t === 'DOWNLOADS' ? 1 : 2)
      return rank(a.type) - rank(b.type)
    })

  const extractedFaqs: MerchantBuyerPagesFaqSource[] = []
  const extractedPageDownloads: MerchantBuyerPagesDownloadSource[] = []

  const walkBlocksForBuyerContent = (items: unknown, pageType: PageType): void => {
    if (!Array.isArray(items)) return
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue
      const block = raw as { type?: unknown; props?: Record<string, unknown> }
      const props = block.props && typeof block.props === 'object' ? block.props : {}
      if (props.hidden === true) continue

      if (block.type === 'Faq' && Array.isArray(props.items)) {
        for (const rawFaq of props.items) {
          if (!rawFaq || typeof rawFaq !== 'object') continue
          const faqRec = rawFaq as { question?: unknown; answer?: unknown }
          if (typeof faqRec.question !== 'string' || !faqRec.question.trim()) continue
          const resolvedAnswer = resolveGuardedRichText(faqRec.answer)
          if (!resolvedAnswer) continue
          extractedFaqs.push({
            question: faqRec.question.trim(),
            answer: resolvedAnswer.text,
            referencedFactIds: resolvedAnswer.referencedFactIds,
            confirmed: true,
          })
        }
      } else if (block.type === 'Accordion' && pageType === 'FAQ' && Array.isArray(props.items)) {
        for (const rawAcc of props.items) {
          if (!rawAcc || typeof rawAcc !== 'object') continue
          const accRec = rawAcc as { heading?: unknown; body?: unknown }
          if (typeof accRec.heading !== 'string' || !accRec.heading.trim()) continue
          const resolvedBody = resolveGuardedRichText(accRec.body)
          if (!resolvedBody) continue
          extractedFaqs.push({
            question: accRec.heading.trim(),
            answer: resolvedBody.text,
            referencedFactIds: resolvedBody.referencedFactIds,
            confirmed: true,
          })
        }
      } else if (block.type === 'DownloadList' && Array.isArray(props.items)) {
        const sectionTitle = typeof props.title === 'string' && props.title.trim() ? props.title.trim() : 'Technical'
        for (const [idx, rawDl] of props.items.entries()) {
          if (!rawDl || typeof rawDl !== 'object') continue
          const dlRec = rawDl as { title?: unknown; fileType?: unknown; fileSizeLabel?: unknown; link?: Link }
          if (typeof dlRec.title !== 'string' || !dlRec.title.trim() || !dlRec.link) continue
          const rawHref =
            dlRec.link.kind === 'url'
              ? dlRec.link.href
              : dlRec.link.kind === 'page'
                ? (pageRouteById.get(dlRec.link.pageId) ?? '')
                : dlRec.link.kind === 'product'
                  ? (detailRouteByProduct.get(dlRec.link.productId) ?? '')
                  : ''
          const safeHref = normalizePublicHref(rawHref)
          if (!safeHref) continue
          const rawFt = typeof dlRec.fileType === 'string' ? dlRec.fileType.toUpperCase() : ''
          const format: DownloadFormat = rawFt === 'IES' ? 'IES' : rawFt === 'CAD' || rawFt === 'STEP' ? 'CAD' : rawFt === 'PDF' ? 'PDF' : 'DOC'
          extractedPageDownloads.push({
            id: `page-dl-${idx}-${sanitizeSlugSegment(dlRec.title, String(idx))}`,
            title: dlRec.title.trim(),
            format,
            sizeLabel: typeof dlRec.fileSizeLabel === 'string' && dlRec.fileSizeLabel.trim() ? dlRec.fileSizeLabel.trim() : format,
            category: sectionTitle,
            href: safeHref,
            confirmed: true,
          })
        }
      }

      for (const slotKey of ['children', 'first', 'second', 'third', 'columns']) {
        if (Array.isArray(props[slotKey])) {
          walkBlocksForBuyerContent(props[slotKey], pageType)
        }
      }
    }
  }

  for (const sitePage of authoredSitePages) {
    // 若正在通过编辑器显式发布首页（effectiveActiveHomeDoc），仅从当前批准发布的首页文档提取，绝不误读其它语种未批准草稿
    if (sitePage.type === 'HOME' && effectiveActiveHomeDoc) {
      const normalizedHome = normalizePageDataForCompile(effectiveActiveHomeDoc)
      walkBlocksForBuyerContent(normalizedHome.content, sitePage.type)
      const zones = (normalizedHome as { zones?: Record<string, unknown> }).zones
      if (zones && typeof zones === 'object') {
        for (const zoneItems of Object.values(zones)) {
          walkBlocksForBuyerContent(zoneItems, sitePage.type)
        }
      }
      continue
    }

    const pageDoc =
      sitePage.document && typeof sitePage.document === 'object'
        ? (sitePage.document as { locales?: Partial<Record<SiteLocale, PageData>> }).locales
        : undefined
    const isTargetPage = isPublishingNonHomePage && activePageForCompile?.pageId === sitePage.id
    const docForLocale = isTargetPage
      ? pageDoc?.[activeLocale]
      : (pageDoc?.[defaultLocale] ?? pageDoc?.[activeLocale] ?? locales.map((loc) => pageDoc?.[loc]).find((d): d is PageData => d !== undefined))
    if (!docForLocale) continue
    walkBlocksForBuyerContent(docForLocale.content, sitePage.type)
    const zones = (docForLocale as { zones?: Record<string, unknown> }).zones
    if (zones && typeof zones === 'object') {
      for (const zoneItems of Object.values(zones)) {
        walkBlocksForBuyerContent(zoneItems, sitePage.type)
      }
    }
  }

  for (const cf of snapshot.confirmedFacts) {
    if (!FAQ_ATTRIBUTE_KEY_RE.test(cf.attribute_key)) continue
    const answer = formatBuyerFactValue(cf.value, defaultLocale)
    if (!answer) continue
    const fallbackQuestion = `${humanizeAttributeKey(cf.attribute_key.replace(FAQ_ATTRIBUTE_KEY_RE, ''))}?`
    const question = resolveLocalizedName(cf.custom_names, defaultLocale, fallbackQuestion, 240)
    extractedFaqs.push({
      question,
      answer,
      referencedFactIds: [cf.id],
      confirmed: true,
      validUntil: cf.valid_until,
    })
  }

  const productById = new Map(snapshot.products.map((p) => [p.id, p]))
  const variantsByProductId = new Map<string, ProductVariantRow[]>()
  for (const v of snapshot.variants) {
    const bucket = variantsByProductId.get(v.product_id) ?? []
    bucket.push(v)
    variantsByProductId.set(v.product_id, bucket)
  }

  const roleCategoryLabel: Readonly<Record<ConfirmedProductAssetDownloadRow['role'], string>> = {
    DATASHEET: 'Datasheet',
    MANUAL: 'Manual',
    PHOTOMETRIC: 'Photometric',
  }
  const sourceFileCategoryLabel: Readonly<Record<string, string>> = {
    CATALOG: 'Catalog',
    SPEC_SHEET: 'Datasheet',
    COMPANY_INTRO: 'Brochure',
    TEST_REPORT: 'Test Report',
    OTHER: 'Technical',
  }

  // G1-01: 下载文件随版本发布在 /assets/downloads/<文件编号>/ 下；边缘只能送出版本内的文件，记下载时靠这个编号。
  // 只复制来源文件数据级别为公开（商户本人确认过）且扫描通过的文件；其余、以及读不到内容时保持原链接。
  const releaseFileHref = new Map<string, string>()
  const stageDownload = async (id: string, storageKey: string, fileName: string, mimeType: string): Promise<void> => {
    if (releaseFileHref.has(storageKey)) return
    const stored = await (params.filesOnRequest ? lookOnly : readRenditionObject)(storageKey).catch(() => null)
    if (!stored?.body?.byteLength) return
    const ext = /\.[a-z0-9]{1,8}$/i.exec(fileName)?.[0].toLowerCase() ?? ''
    const stem = fileName
      .slice(0, fileName.length - ext.length)
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
    const relPath = `assets/downloads/${id}/${stem || 'file'}${ext}`
    const contentType = mimeType || 'application/octet-stream'
    if (params.filesOnRequest) filesOnRequest[relPath] = { storageKey, contentType }
    else binaryFiles[relPath] = { content: new Uint8Array(stored.body), contentType }
    releaseFileHref.set(storageKey, `/${relPath}`)
  }
  for (const row of params.filesUnread ? [] : snapshot.productAssetDownloads) {
    if (!row.public_approved) continue
    await stageDownload(row.asset_id, row.storage_key, row.source_file_name ?? path.posix.basename(row.storage_key), row.mime_type)
  }
  for (const sf of params.filesUnread ? [] : snapshot.publicSourceFiles) await stageDownload(sf.id, sf.storage_key, sf.file_name, sf.mime_type)
  for (const c of snapshot.activeCertificates) {
    if (!params.filesUnread && c.display_asset_id && c.display_asset_storage_key && c.display_asset_public) {
      const key = c.display_asset_storage_key
      await stageDownload(c.display_asset_id, key, path.posix.basename(key), c.display_asset_mime_type ?? '')
    }
  }
  const downloadHrefFor = (storageKey: string): string => releaseFileHref.get(storageKey) ?? normalizePublicHref(storageKey)

  const dbDownloads: MerchantBuyerPagesDownloadSource[] = [
    ...snapshot.productAssetDownloads.map((row) => {
      const prod = productById.get(row.product_id)
      const fallbackTitle = prod
        ? `${productTitleFor(prod, defaultLocale)} · ${roleCategoryLabel[row.role]}`
        : (row.source_file_name ?? path.posix.basename(row.storage_key))
      return {
        id: row.asset_id,
        title: resolveLocalizedName(row.alt_text, defaultLocale, row.source_file_name || fallbackTitle, 120),
        format: inferDownloadFormat({
          role: row.role,
          mimeType: row.mime_type,
          fileNameOrKey: row.source_file_name ?? row.storage_key,
        }),
        sizeLabel: formatByteSizeLabel(row.size_bytes),
        category: roleCategoryLabel[row.role],
        href: downloadHrefFor(row.storage_key),
        confirmed: true,
        productStatus: row.product_status,
        rightsClean: true,
      }
    }),
    ...snapshot.publicSourceFiles.map((sf) => ({
      id: sf.id,
      title: sanitizePlainText(sf.file_name.replace(/\.[a-z0-9]{1,8}$/i, '') || sf.file_name, 120),
      format: inferDownloadFormat({ mimeType: sf.mime_type, fileNameOrKey: sf.file_name || sf.storage_key }),
      sizeLabel: formatByteSizeLabel(sf.size_bytes),
      category: sourceFileCategoryLabel[sf.category ?? 'OTHER'] ?? 'Technical',
      href: downloadHrefFor(sf.storage_key),
      confirmed: true,
      rightsClean: true,
    })),
    ...extractedPageDownloads,
  ]

  const confirmedTierSet = new Set(snapshot.confirmedTierProductIds)
  const tenantPriceDisplay = snapshot.productSetting?.price_display
  const showMoq = snapshot.productSetting?.show_moq !== false

  const hiddenFacts =
    hidden.numericFacts === 'private' ? snapshot.confirmedFacts.filter((f) => (NUMERIC_FACT_KEYS as readonly string[]).includes(f.attribute_key)) : []
  const numericHidden = new Set(hiddenFacts.map((f) => f.id))
  const certificateFacts = new Map(
    snapshot.confirmedFacts
      .filter((f) => f.subject_type === 'CERTIFICATE' && f.has_passed_evidence)
      .map((f): [string, FactRecord] => [
        f.id,
        {
          id: f.id,
          subjectType: 'CERTIFICATE',
          subjectId: f.subject_id,
          attributeKey: f.attribute_key,
          value: f.value as FactRecord['value'],
          status: f.status as FactRecord['status'],
          riskLevel: f.risk_level as FactRecord['riskLevel'],
          validUntil: f.valid_until,
        },
      ]),
  )

  const builtBuyerPages = buildMerchantBuyerPagesInput({
    brandName: brandEn,
    // 主体名称设为不展示时，隐私中心的数据控制方用中性站点名
    legalEntityName: sanitizePlainText(legalIdentity(snapshot.names, 'en').name ?? brandEn, 200),
    contactEmail: typeof settings.contact.email === 'string' ? settings.contact.email : '',
    defaultLocale,
    utcToday: snapshot.utcToday,
    industryPack: snapshot.tenant?.industry_pack,
    showMoq,
    categories: snapshot.categories.map((cat) => ({
      id: cat.id,
      parentId: cat.parent_id,
      nameZh: cat.name_zh,
      slug: cat.slug,
      sortOrder: cat.sort_order,
      names: cat.names,
    })),
    products: snapshot.products.slice(0, 500).map((product) => {
      const pVariants = variantsByProductId.get(product.id) ?? []
      return {
        id: product.id,
        sku: sanitizePlainText(product.sku || product.model_no || product.id.slice(0, 8), 40),
        ...(product.sku || product.model_no ? {} : { noBasket: true }),
        modelNo: product.model_no,
        variantModels: pVariants.flatMap((v) => [v.model_no, ...(v.sku ? [v.sku] : [])]),
        variantIds: pVariants.map((v) => v.id),
        name: productTitleFor(product, defaultLocale),
        categoryId: product.category_id,
        status: 'ACTIVE',
        priceDisplay: tenantPriceDisplay === 'INQUIRY' ? 'INQUIRY' : product.price_display,
        hasConfirmedPriceTier: confirmedTierSet.has(product.id),
        detailHref: detailRouteByProduct.get(product.id) ?? `/products/${sanitizeSlugSegment(product.slug, product.id)}`,
      }
    }),
    facts: snapshot.confirmedFacts
      .filter((f) => !numericHidden.has(f.id))
      .map((f) => ({
        id: f.id,
        subjectType: f.subject_type,
        subjectId: f.subject_id,
        attributeKey: f.attribute_key,
        label: f.custom_names
          ? resolveLocalizedName(f.custom_names, defaultLocale, humanizeAttributeKey(f.attribute_key), 80)
          : (knownSpecName(f.attribute_key, defaultLocale) ?? null),
        value: f.value,
        status: f.status,
        confirmedBy: f.confirmed_by,
        validUntil: f.valid_until,
        riskLevel: f.risk_level,
        hasPassedEvidence: f.has_passed_evidence,
      })),
    claimOnlyFactIds,
    factEvidences: snapshot.passedFactEvidences.map((e) => ({
      factId: e.fact_id,
      kind: e.kind,
      certificateId: e.certificate_id,
      sourceFileId: e.source_file_id,
      checkStatus: e.check_status,
    })),
    certificates: snapshot.activeCertificates.map((c) => ({
      id: c.id,
      schemeCode: c.scheme_code,
      certNumber: c.cert_number,
      standard: c.standard,
      issuer: c.issuer,
      applicableModels: c.applicable_models ?? [],
      holderName: c.holder_name,
      holderIsSelf: c.holder_is_self,
      claimScope: c.claim_scope,
      validUntil: c.valid_until,
      downloadHref: c.display_asset_storage_key ? downloadHrefFor(c.display_asset_storage_key) : null,
    })),
    downloads: dbDownloads,
    faqs: extractedFaqs,
  })
  const buyerPages = publishableBuyerPages(builtBuyerPages)

  const currentBrandSnapshot: ReleaseBrandSnapshot = snapshot.brandRow
    ? {
        hadRow: true,
        logoAssetId: snapshot.brandRow.logo_asset_id ?? null,
        designTokens: cleanFactKeys(snapshot.brandRow.design_tokens),
        tone: typeof snapshot.brandRow.tone === 'string' && VALID_BRAND_TONES.has(snapshot.brandRow.tone) ? snapshot.brandRow.tone : null,
      }
    : {
        hadRow: false,
        logoAssetId: null,
        designTokens: {},
        tone: null,
      }

  const publishedPages = withoutHiddenFields(pages, snapshot.site?.settings)
  return {
    defaultLocale,
    locales,
    tenantSlug: snapshot.tenant?.slug || `tenant-${session.tenantId.slice(0, 8)}`,
    trustLevel: asTrustLevel(snapshot.tenant?.trust_level),
    servingState: asServingState(snapshot.tenant?.site_status),
    theme: selectedTheme,
    visualSnapshot: {
      theme: {
        id: selectedTheme.id,
        ...(themeOverrides ? { overrides: themeOverrides } : {}),
      },
      brand: effectiveVisualSnapshot?.brand ?? currentBrandSnapshot,
    },
    siteSpec: { settings, pages: publishedPages },
    authoredSpecPages,
    generatedCatalogPages,
    ...(shopListing ? { shopListing } : {}),
    assets,
    binaryFiles,
    filesOnRequest,
    approvedFiles: { photoAssetIds: [...stagedPhotoByAssetId.keys()], fileKeys: [...releaseFileHref.keys()] },
    buyerPages,
    redirectMap: Object.fromEntries(snapshot.redirects.map((r) => [r.from_path, r.to_path])),
    enableStorefrontChat: snapshot.webChatEnabled,
    inquiryForm: savedInquiryForm(snapshot.site?.settings),
    releaseSite: {
      settings: snapshot.site?.settings ?? null,
      locales,
      pageTypes: Object.fromEntries(snapshot.pages.map((page) => [page.id, page.page_type])),
    },
    certificateFacts,
    hiddenFactIds: numericHidden,
    claimOnlyFactIds,
    internalFactIds: snapshot.internalFactIds,
    articles: snapshot.articles,
    omittedArticles: snapshot.omittedArticles,
    pictureCandidates: snapshot.wantedPhotos.map((photo) => ({
      id: photo.id,
      name: photo.name ?? '',
      ofProduct: photo.of_product,
      publicReady: photo.public_ready,
      origin: photo.origin,
      approvable: photo.approvable,
    })),
    picturesReadable: Boolean(effectiveStorageTarget?.storage?.getObject ?? effectiveStorageTarget?.siteEngine.readObject),
    ownSpecNames: new Map(
      snapshot.ownSpecNames.map((row) => [
        row.key,
        locales.reduce<Record<string, string>>((names, l) => withOwnNameTranslation(names, l, snapshot.site?.settings) ?? names, row.names),
      ]),
    ),
    // headings stored at setup: never the sign-up label or a name that is no longer in use, and no name at all while names are not shown
    replacedHeadings: new Set([...snapshot.names.signUpLabels, ...outdated]),
  }
}

/** Drops table rows and stat cards bound to a hidden figure, and the block itself when nothing is left. */
export function withoutHiddenFigures<T>(node: T, hiddenFactIds: ReadonlySet<string>): T {
  const shown = (entry: unknown) => !scanFactRefs(entry).refs.some((ref) => hiddenFactIds.has(ref.factId))
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit).filter((v) => v !== undefined)
    if (!value || typeof value !== 'object') return value
    const next = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v)]))
    const props = next.props as { items?: unknown; source?: { rows?: unknown } } | undefined
    if (next.type === 'SpecTable' && Array.isArray(props?.source?.rows)) {
      const rows = props.source.rows.filter(shown)
      if (rows.length < props.source.rows.length) return rows.length ? { ...next, props: { ...props, source: { ...props.source, rows } } } : undefined
    }
    if (next.type === 'FactoryStats' && Array.isArray(props?.items)) {
      const items = props.items.filter(shown)
      if (items.length < props.items.length) return items.length ? { ...next, props: { ...props, items } } : undefined
    }
    return next
  }
  return visit(node) as T
}

export async function loadConfirmedFactsForSiteSpec(params: {
  readonly repos: PgDatabaseRepositories
  readonly session: AdminSession
  readonly siteSpec: SiteSpec
}): Promise<ReadonlyMap<string, FactRecord>> {
  const { repos, session, siteSpec } = params
  const scanned = scanFactRefs(siteSpec)
  const uniqueFactIds = [...new Set(scanned.refs.map((r) => r.factId))]
  if (uniqueFactIds.length === 0) {
    return new Map<string, FactRecord>()
  }
  return repos.factReaderForTenant(session.tenantId, session.userId).getMany(uniqueFactIds)
}

/** A page stored with one of these names as its heading shows the site's name instead. */
function withReplacedHeadings(siteSpec: AssembledMerchantSitePayload['siteSpec'], names: ReadonlySet<string> = new Set()) {
  const stored = new Set([...names].map(storedAtSetup))
  const site = structuredClone(siteSpec)
  for (const page of site.pages) {
    for (const [loc, doc] of Object.entries((page.document as { locales: Partial<Record<SiteLocale, PageData>> }).locales)) {
      for (const block of doc?.content ?? []) {
        const props = block.props as { id?: string; headline?: string }
        if (props.id === 'company-hero' && stored.has(props.headline?.trim() ?? '')) props.headline = site.settings.header.name?.[loc as SiteLocale] ?? ''
      }
    }
  }
  return site
}

// G1-01: 发布时给每个页面带上点击事件脚本（买家站服务在 /_api/events.js 提供）；出站时不改页面。
function withSiteEventsScript<F extends { readonly content: string | Uint8Array; readonly contentType: string }>(
  files: Readonly<Record<string, F>>,
): Record<string, F> {
  return Object.fromEntries(
    Object.entries(files).map(([filePath, file]) => [
      filePath,
      filePath.endsWith('.html') && typeof file.content === 'string'
        ? { ...file, content: file.content.replace('</body>', '<script src="/_api/events.js" defer></script>\n</body>') }
        : file,
    ]),
  )
}

function withoutAllProductGrids(site: AssembledMerchantSitePayload['siteSpec']): AssembledMerchantSitePayload['siteSpec'] {
  const isAllGrid = (block: { type: string; props: unknown }) => {
    const { source, examples } = block.props as { source?: { kind?: unknown }; examples?: unknown }
    return block.type === 'ProductGrid' && source?.kind === 'all' && examples !== true
  }
  return {
    ...site,
    pages: site.pages.map((page) => {
      const document = page.document as { locales?: Record<string, PageData> }
      if (!document.locales) return page
      const locales = Object.entries(document.locales).map(([loc, data]) => [loc, { ...data, content: data.content.filter((b) => !isAllGrid(b)) }])
      return { ...page, document: { ...document, locales: Object.fromEntries(locales) } }
    }),
  }
}

// The merchant excludes a page on its default-language version: every other language of that page follows.
function excludedInEveryLanguage(site: AssembledMerchantSitePayload['siteSpec']): AssembledMerchantSitePayload['siteSpec'] {
  return {
    ...site,
    pages: site.pages.map((page) => {
      const document = page.document as { locales?: Record<string, PageData> }
      if (document.locales?.[site.settings.defaultLocale]?.root.props.noindex !== true) return page
      const locales = Object.entries(document.locales).map(([loc, data]) => [loc, { ...data, root: { props: { ...data.root.props, noindex: true } } }])
      return { ...page, document: { ...document, locales: Object.fromEntries(locales) } }
    }),
  }
}

export interface ApprovedFiles {
  readonly photoAssetIds: readonly string[]
  readonly fileKeys: readonly string[]
}

const WITHDRAWN = 'withdrawn_while_publishing'

export const withdrawnText = (locale: string): string =>
  locale === 'en'
    ? 'A picture or file was withdrawn while publishing, so nothing was published. Publish again.'
    : '发布过程中有图片或文件被撤回，本次未发布。请重新发布。'

export const isWithdrawnWhilePublishing = (error: unknown): boolean =>
  isAppError(error) && (error.details as { reason?: unknown } | undefined)?.reason === WITHDRAWN

/** Stops the publish when something read for it is no longer public: a release goes out whole or not at all. */
async function assertStillApproved(tx: Queryable, approved: ApprovedFiles): Promise<void> {
  if (approved.photoAssetIds.length === 0 && approved.fileKeys.length === 0) return
  const { rows } = await tx.query<{ gone: boolean }>(
    `SELECT EXISTS (
              SELECT 1 FROM unnest($1::uuid[]) AS w(id)
               WHERE NOT EXISTS (
                 SELECT 1 FROM asset a
                   JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
                   JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
                  WHERE a.tenant_id = app_tenant_id() AND a.id = w.id AND ${PUBLIC_PHOTO_SQL}))
         OR EXISTS (
              SELECT 1 FROM unnest($2::text[]) AS k(key)
               WHERE NOT EXISTS (
                 SELECT 1 FROM source_file sf
                  WHERE sf.tenant_id = app_tenant_id()
                    AND (sf.storage_key = k.key
                         OR sf.id IN (SELECT source_file_id FROM asset WHERE tenant_id = app_tenant_id() AND storage_key = k.key))
                    AND sf.data_level = 'PUBLIC' AND sf.data_level_confirmed_by IS NOT NULL
                    AND sf.data_level_confirmed_at IS NOT NULL AND sf.scan_status = 'CLEAN')) AS gone`,
    [[...approved.photoAssetIds], [...approved.fileKeys]],
  )
  if (rows[0]?.gone) throw new AppError('conflict', withdrawnText('en'), { reason: WITHDRAWN })
}

export async function compileAndCutoverStorefrontRelease(params: {
  readonly target: StorefrontPublishTarget
  readonly repos: PgDatabaseRepositories
  readonly session: AdminSession
  readonly releaseId: string
  readonly assembled: AssembledMerchantSitePayload
  readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
  /** Given when the release goes online: what was approved is checked once more on it, just before the files are written. */
  readonly approvalTx?: Queryable
}): Promise<{ readonly hostname: string; readonly storagePrefix: string; readonly filePaths: readonly string[] }> {
  const { target, repos, session, releaseId, assembled } = params
  const nowFn = target.now ?? (() => new Date())
  const today = nowFn().toISOString().slice(0, 10)

  const check = target.siteEngine.validatePlatformSubdomain(assembled.tenantSlug)
  const subLabel = check.allowed ? assembled.tenantSlug : `merchant-${session.tenantId.slice(0, 8)}`
  const hostname = target.siteEngine.allocatePlatformSubdomain(session.tenantId, subLabel)

  // Applied here, not at assembly: publishing puts the saved home page back into the assembled spec afterwards.
  const figured = assembled.hiddenFactIds?.size ? withoutHiddenFigures(assembled.siteSpec, assembled.hiddenFactIds) : assembled.siteSpec
  const onWall = new Set((assembled.buyerPages?.certificateWall ?? []).flatMap((record) => record.factIds))
  const shown = withoutClaimCitations(figured, assembled.claimOnlyFactIds ?? new Set(), onWall)
  const named = withReplacedHeadings(shown, assembled.replacedHeadings)
  // With nothing on sale an "all products" grid would be a heading over an empty space, unless its examples stand in
  const site = excludedInEveryLanguage(assembled.buyerPages?.catalog?.products.length ? named : withoutAllProductGrids(named))
  const referencedFacts = params.confirmedFacts ?? (await loadConfirmedFactsForSiteSpec({ repos, session, siteSpec: site }))
  const confirmedFacts = new Map([...(assembled.certificateFacts ?? []), ...referencedFacts])

  const artifact = compileStaticSiteRelease(
    {
      tenantId: session.tenantId,
      releaseId,
      baseUrl: `https://${hostname}`,
      trustLevel: assembled.trustLevel,
      servingState: assembled.servingState,
      today,
      site: withPublishedArticles(site, assembled.articles ?? [], confirmedFacts, assembled.ownSpecNames),
      theme: assembled.theme,
      confirmedFacts,
      assets: assembled.assets,
      omitMissingImages: true,
      factEnumLabels: PACK_ENUM_LABELS,
      buyerPages: assembled.buyerPages,
      inquiryForm: assembled.inquiryForm,
      enableStorefrontChat: assembled.enableStorefrontChat,
      turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || process.env.TURNSTILE_SITE_KEY?.trim() || undefined,
    },
    FULL_BLOCK_REGISTRY,
  )

  const previousRoute = target.edgeKv?.resolveHost ? await target.edgeKv.resolveHost(hostname).catch(() => null) : null

  const releaseFiles: Record<string, { readonly content: string | Uint8Array; readonly contentType: string }> = {
    ...withSiteEventsScript(artifact.files),
    ...artifact.binaryFiles,
    ...(assembled.binaryFiles ?? {}),
  }

  if (params.approvalTx && assembled.approvedFiles) await assertStillApproved(params.approvalTx, assembled.approvedFiles)

  const published = await target.siteEngine.publishStaticRelease({
    tenantId: session.tenantId,
    releaseId,
    trustLevel: assembled.trustLevel,
    servingState: assembled.servingState,
    redirectMap: assembled.redirectMap ?? {},
    files: releaseFiles,
  })

  if (target.edgeKv) {
    try {
      await target.edgeKv.putRoute({
        hostname,
        tenantId: session.tenantId,
        releaseId,
        storagePrefix: published.storagePrefix,
      })
    } catch (err) {
      if (previousRoute && previousRoute.tenantId === session.tenantId) {
        await target.edgeKv.putRoute(previousRoute).catch(() => {})
      }
      throw err
    }
  }

  return {
    hostname,
    storagePrefix: `${published.storagePrefix.replace(/\/+$/, '')}/`,
    filePaths: Object.keys(releaseFiles).sort(),
  }
}
