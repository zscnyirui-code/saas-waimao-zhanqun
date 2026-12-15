// C6-MERCHANT-PUBLISH-PG / LAUNCH-P0-PUBLISH-ATOMIC-EDGE：从 PostgreSQL 读取商户已保存草稿页与已确认上架商品（ACTIVE + product_copy + 已确认事实），
// 组装完整的 SiteSpec 供数据库受控发布质检（1012/1013 c6_member_publish_release），并在通过后于同一数据库事务内以预分配的同一 releaseId
// 编译静态产物、写入存储并切换边缘路由；提供冷启动默认发布目标（local/preview 内置运行时或 STOREFRONT_STATIC_ROOT 静态目录镜像，staging/production 未配真目标时失败关闭）。
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createAdapterSuite, type EdgeKvAdapter, type EdgeRoutePointer, type ObjectStorageAdapter, type StoredObjectMeta } from '@platform/adapters'
import { AppError, type FactRecord, isSiteLocale, type SiteLocale, scanFactRefs, type TrustLevel } from '@platform/core'
import type { Db } from '@platform/db'
import type { PgDatabaseRepositories } from '@platform/db-repositories'
import type { BuyerPagesCompileInput, RenderAssetMeta, SiteSpec } from '@platform/renderer'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import {
  isValidRoute,
  type Link,
  type PageData,
  type PageType,
  REQUIRED_PAGE_TYPES,
  SINGLETON_PAGE_TYPES,
  SITESPEC_SCHEMA_VERSION,
  type SitePageInput,
  type SiteSettings,
  type Theme,
  type ThemeOverrides,
  themeOverridesSchema,
} from '@platform/sitespec'
import type { EditorLocale } from '@/app/editor/demo-page'
import type { AdminSession } from '@/server/session'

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
      files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
    }): Promise<{ storagePrefix: string }>
  }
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

async function assertSafeDiskTarget(rootDir: string, candidatePath: string): Promise<void> {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedCandidate = path.resolve(candidatePath)
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new AppError('invalid_input', 'refusing to access storefront artifact outside STOREFRONT_STATIC_ROOT')
  }
  try {
    const st = await lstat(resolvedRoot)
    if (st.isSymbolicLink()) {
      throw new AppError('invalid_input', 'STOREFRONT_STATIC_ROOT must not be a symlink')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const relParts = path.relative(resolvedRoot, resolvedCandidate).split(path.sep).filter(Boolean)
  let current = resolvedRoot
  for (const part of relParts) {
    current = path.join(current, part)
    try {
      const st = await lstat(current)
      if (st.isSymbolicLink()) {
        throw new AppError('invalid_input', 'refusing to traverse symlink inside STOREFRONT_STATIC_ROOT')
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
}

async function writeAtomicDiskFile(rootDir: string, targetFile: string, body: Uint8Array | string): Promise<void> {
  await assertSafeDiskTarget(rootDir, targetFile)
  await mkdir(path.dirname(targetFile), { recursive: true })
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`
  await writeFile(tmpFile, body)
  await rename(tmpFile, targetFile)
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

const LOCAL_RESERVED_SUBDOMAINS = new Set(['admin', 'api', 'www', 'ops', 'mail', 'billing', 'support', 'cdn', 'static', 'edge', 'worker'])
const LOCAL_SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/

function createLocalPublishTargetSiteEngine(params: {
  readonly storage: ObjectStorageAdapter
  readonly edgeKv: EdgeKvAdapter
  readonly rootDomain: string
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
  const siteEngine = createLocalPublishTargetSiteEngine({ storage, edgeKv, rootDomain })

  const bundle: DefaultStorefrontPublishBundle = {
    cacheKey,
    target: {
      siteEngine,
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

type PersistedPageDoc = { schemaVersion?: number; locales?: Record<string, PageData> }

interface TenantRow {
  slug: string
  legal_name: string
  display_name_zh: string | null
  industry_pack: string
  trust_level: string | null
  site_status: string | null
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
  sku: string | null
  model_no: string | null
  name_zh: string
  slug: string
}

interface ProductCopyRow {
  product_id: string
  locale: string
  title: string
  description: string | null
}

interface ProductFactRow {
  id: string
  subject_id: string
  attribute_key: string
}

export interface AuthoredSpecPageEntry {
  readonly id: string | null
  readonly route: string
  readonly locale: SiteLocale
  readonly document: PageData
}

export interface AssembledMerchantSitePayload {
  readonly defaultLocale: SiteLocale
  readonly locales: readonly SiteLocale[]
  readonly tenantSlug: string
  readonly trustLevel: TrustLevel
  readonly servingState: 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE'
  readonly theme: Theme
  readonly siteSpec: SiteSpec
  readonly authoredSpecPages: readonly AuthoredSpecPageEntry[]
  readonly generatedCatalogPages: readonly SitePageInput[]
  readonly assets: ReadonlyMap<string, RenderAssetMeta>
  readonly buyerPages: BuyerPagesCompileInput
}

export interface MerchantBuyerPagesSource {
  readonly brandName: string
  readonly legalEntityName: string
  readonly contactEmail: string
  readonly industryPack?: string | null
  readonly products: readonly {
    readonly id: string
    readonly sku: string
    readonly name: string
    readonly detailHref: string
  }[]
}

/** 将商户真实租户信息与上架商品组装为 @platform/renderer 的 BuyerPagesCompileInput（零虚假证书、零编造事实） */
export function buildMerchantBuyerPagesInput(source: MerchantBuyerPagesSource): BuyerPagesCompileInput {
  const industry = source.industryPack === 'small_appliance' ? 'small_appliance' : 'lighting'
  const catalogProducts = source.products.map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    categoryPath: [] as readonly string[],
    certifications: [] as readonly string[],
    moqLabel: '',
    detailHref: p.detailHref,
  }))

  return {
    brandName: source.brandName,
    legalEntityName: source.legalEntityName,
    contactEmail: source.contactEmail,
    catalog: {
      categories: [],
      products: catalogProducts,
    },
    factory: {
      confirmedMetrics: [],
      qcStages: [
        { title: 'IQC · Incoming Inspection', description: 'Raw material and component verification before production.' },
        { title: 'IPQC · In-Process Control', description: 'Line inspection during assembly and functional checkpoints.' },
        { title: 'OQC · Pre-Shipment Audit', description: 'Final functional, packaging, and shipping mark inspection before dispatch.' },
      ],
      certifications: [],
    },
    oemOdm: {
      industry,
      processSteps: [
        { stepNumber: 1, title: 'Specification Review', details: 'Align target market requirements, electrical/mechanical drawings, and compliance scope.' },
        { stepNumber: 2, title: 'Engineering & Sampling', details: 'Prepare prototype samples and test reports for buyer sign-off.' },
        { stepNumber: 3, title: 'Pilot Run & QC Sign-off', details: 'Validate tooling, packaging artwork, and pre-production inspection criteria.' },
        { stepNumber: 4, title: 'Mass Production & Export', details: 'Scheduled manufacturing, final inspection, and export documentation handoff.' },
      ],
      formAction: '/_api/inquiry',
    },
    downloadsFaq: {
      downloads: [],
      faqs: [],
    },
    privacyCenter: {
      controllerName: source.legalEntityName,
      processorName: 'Trade Platform Storefront Hosting',
      subProcessors: [],
      dsarFormAction: '/_api/dsar',
      cookieConsentDefault: 'essential_only',
    },
  }
}

const USABLE_PRODUCT_FACT_SQL = "status = 'CONFIRMED' AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)"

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
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen).trim() : collapsed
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

function humanizeAttributeKey(key: string): string {
  const text = key
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
  return sanitizePlainText(text || 'Specification', 80)
}

function buildLocalizedMap(locales: readonly SiteLocale[], enText: string, zhText: string): Partial<Record<SiteLocale, string>> {
  const out: Partial<Record<SiteLocale, string>> = {}
  for (const loc of locales) {
    out[loc] = loc === 'zh-CN' ? zhText : enText
  }
  return out
}

function buildDefaultCompliancePage(pageType: PageType, locale: SiteLocale): PageData {
  const zh = locale === 'zh-CN'
  switch (pageType) {
    case 'CONTACT':
      return {
        root: {
          props: {
            title: zh ? '联系我们' : 'Contact Us',
            description: zh ? '联系外贸销售与工程团队获取报价。' : 'Contact our export sales and engineering team.',
          },
        },
        content: [
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-contact-inquiry',
              _v: 1,
              title: zh ? '发送商务询盘' : 'Send Us an Inquiry',
              extraFields: ['company', 'country'],
              submitLabel: zh ? '提交询盘' : 'Submit Inquiry',
              successMessage: zh ? '感谢联系，我们将尽快回复。' : 'Thank you. Our team will respond shortly.',
              consentText: zh ? '提交即同意我们为回复本次询盘处理您的联系方式。' : 'By submitting you agree that we process your contact details to reply.',
            },
          },
        ],
      }
    case 'PRIVACY':
      return {
        root: {
          props: {
            title: zh ? '隐私政策' : 'Privacy Policy',
            description: zh ? '商务询盘与联系方式处理说明。' : 'How business inquiry contact details are processed.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-privacy-body',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  {
                    type: 'p',
                    children: [
                      {
                        text: zh
                          ? '我们仅在回复商务询盘与履行贸易报价所必需的范围内处理您的企业联系信息。'
                          : 'We process business contact details solely to answer inquiries and fulfill trade quotations.',
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      }
    case 'TERMS':
      return {
        root: {
          props: {
            title: zh ? '服务条款' : 'Terms of Service',
            description: zh ? '外贸询盘与商业报价通用条款。' : 'General B2B commercial inquiry and quotation terms.',
          },
        },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'auto-terms-body',
              _v: 1,
              width: 'normal',
              content: {
                blocks: [
                  {
                    type: 'p',
                    children: [
                      {
                        text: zh
                          ? '所有产品参数、交期及商业报价均以正式书面确认为准。'
                          : 'All specifications, lead times, and commercial quotations are subject to formal written confirmation.',
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      }
    case 'HOME':
      return {
        root: { props: { title: zh ? '首页' : 'Home' } },
        content: [
          {
            type: 'InquiryForm',
            props: {
              id: 'auto-home-inquiry',
              _v: 1,
              title: zh ? '获取报价' : 'Request a Quote',
              extraFields: ['company', 'country'],
              submitLabel: zh ? '发送询盘' : 'Send Inquiry',
              successMessage: zh ? '询盘已提交。' : 'Inquiry submitted.',
              consentText: zh ? '仅用于回复您的询盘。' : 'Used solely to reply to your inquiry.',
            },
          },
        ],
      }
    default:
      return {
        root: {
          props: {
            title: zh ? '页面不存在' : 'Page Not Found',
            description: zh ? '找不到所请求的页面。' : 'The requested page could not be found.',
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
                blocks: [{ type: 'p', children: [{ text: zh ? '找不到您访问的页面。' : 'The page you requested could not be found.' }] }],
              },
            },
          },
        ],
      }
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

function normalizeBlockItemForCompile(item: PageData['content'][number]): PageData['content'][number] {
  if (!item || typeof item !== 'object' || typeof item.type !== 'string') return item
  const def = FULL_BLOCK_REGISTRY.get(item.type)
  const rawProps = item.props && typeof item.props === 'object' ? (item.props as Record<string, unknown>) : {}
  const { id, _v, _variant, ...rest } = rawProps
  const version = typeof _v === 'number' ? _v : (def?.version ?? 1)
  const parsed = def ? def.props.safeParse(rest) : null
  const normalizedRest: Record<string, unknown> = parsed?.success ? { ...(parsed.data as Record<string, unknown>) } : { ...rest }
  for (const slot of def?.slots ?? []) {
    const children = normalizedRest[slot]
    if (Array.isArray(children)) {
      normalizedRest[slot] = children.map((child) => normalizeBlockItemForCompile(child as PageData['content'][number]))
    }
  }
  return {
    ...item,
    props: {
      ...normalizedRest,
      ...(id !== undefined ? { id } : {}),
      _v: version,
      ...(_variant !== undefined ? { _variant } : {}),
    } as PageData['content'][number]['props'],
  }
}

/** 仅对传入静态编译器的 SiteSpec 页面补齐缺省 _v 与区块默认属性，保持落库 authoredSpecPages 原始快照不变 */
function normalizePageDataForCompile(doc: PageData): PageData {
  const rawZones = (doc as { zones?: Record<string, PageData['content']> }).zones
  const normalizedZones =
    rawZones && typeof rawZones === 'object'
      ? Object.fromEntries(
          Object.entries(rawZones).map(([zoneKey, items]) => [zoneKey, Array.isArray(items) ? items.map(normalizeBlockItemForCompile) : items]),
        )
      : undefined
  return {
    ...doc,
    content: Array.isArray(doc.content) ? doc.content.map(normalizeBlockItemForCompile) : [],
    ...(normalizedZones ? { zones: normalizedZones } : {}),
  }
}

function isLinkValid(link: Link | undefined, validPageIds: ReadonlySet<string>): boolean {
  if (!link) return true
  return link.kind === 'page' ? validPageIds.has(link.pageId) : true
}

export async function assembleMerchantSiteSpecFromDb(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly activeLocale: EditorLocale
  readonly activeHomePage?: PageData
  readonly activeHomePageId?: string
  readonly activeHomeRoute?: string
  readonly activePage?: {
    readonly pageId: string
    readonly pageType: PageType
    readonly route: string
    readonly document: PageData
  }
}): Promise<AssembledMerchantSitePayload> {
  const { db, session, siteId, activeLocale } = params

  const snapshot = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const tenantRes = await tx.query<TenantRow>(
      `SELECT slug, legal_name, display_name_zh, industry_pack, trust_level, site_status
       FROM tenant WHERE id = $1::uuid`,
      [session.tenantId],
    )
    const siteRes = await tx.query<SiteRow>(`SELECT default_locale, locales, settings FROM site WHERE id = $1::uuid AND tenant_id = $2::uuid`, [
      siteId,
      session.tenantId,
    ])
    const pageRes = await tx.query<PageRow>(
      `SELECT id, route, page_type, draft_data
       FROM page
       WHERE tenant_id = $1::uuid AND site_id = $2::uuid
       ORDER BY created_at ASC, id ASC`,
      [session.tenantId, siteId],
    )
    const productRes = await tx.query<ProductRow>(
      `SELECT id, sku, model_no, name_zh, slug
       FROM product
       WHERE tenant_id = $1::uuid AND status = 'ACTIVE'
       ORDER BY created_at ASC, id ASC`,
      [session.tenantId],
    )
    const productIds = productRes.rows.map((p) => p.id)

    let copyRows: ProductCopyRow[] = []
    let productFactRows: ProductFactRow[] = []
    let assetRows: { id: string; storage_key: string; sha256: string }[] = []

    if (productIds.length > 0) {
      copyRows = (
        await tx.query<ProductCopyRow>(
          `SELECT product_id, locale, title, description
           FROM product_copy
           WHERE tenant_id = $1::uuid AND product_id = ANY($2::uuid[])`,
          [session.tenantId, productIds],
        )
      ).rows
      productFactRows = (
        await tx.query<ProductFactRow>(
          `SELECT id, subject_id, attribute_key
           FROM fact
           WHERE tenant_id = $1::uuid
             AND subject_type = 'PRODUCT'
             AND subject_id = ANY($2::uuid[])
             AND ${USABLE_PRODUCT_FACT_SQL}
           ORDER BY attribute_key ASC, id ASC`,
          [session.tenantId, productIds],
        )
      ).rows
    }

    assetRows = (
      await tx.query<{ id: string; storage_key: string; sha256: string }>(
        `SELECT id, storage_key, sha256
         FROM asset
         WHERE tenant_id = $1::uuid`,
        [session.tenantId],
      )
    ).rows

    return {
      tenant: tenantRes.rows[0] ?? null,
      site: siteRes.rows[0] ?? null,
      pages: pageRes.rows,
      products: productRes.rows,
      copies: copyRows,
      productFacts: productFactRows,
      assets: assetRows,
    }
  })

  const rawDefault = snapshot.site?.default_locale
  const defaultLocale: SiteLocale = rawDefault && isSiteLocale(rawDefault) ? rawDefault : activeLocale
  const localeSet = new Set<SiteLocale>([defaultLocale, activeLocale])
  for (const rawLoc of snapshot.site?.locales ?? []) {
    if (isSiteLocale(rawLoc)) localeSet.add(rawLoc)
  }
  const locales = [...localeSet]

  const industry = snapshot.tenant?.industry_pack === 'small_appliance' ? 'small-appliance' : 'lighting'
  const rawThemeObj =
    snapshot.site?.settings && typeof snapshot.site.settings.theme === 'object' && snapshot.site.settings.theme !== null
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
  const persistedHome = snapshot.pages.find((p) => p.page_type === 'HOME')
  const isPublishingNonHomePage = params.activePage !== undefined && params.activePage.pageType !== 'HOME'
  const effectiveActiveHomeDoc = !isPublishingNonHomePage ? (params.activePage?.document ?? params.activeHomePage) : undefined

  if (effectiveActiveHomeDoc) {
    const authoredHomeId = params.activePage?.pageId ?? params.activeHomePageId ?? persistedHome?.id ?? null
    const homeId = authoredHomeId ?? deterministicUuid(siteId, 'compliance:HOME')
    const rawHomeRoute = params.activePage?.route ?? params.activeHomeRoute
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

    const isTargetRow = isPublishingNonHomePage && params.activePage?.pageId === row.id
    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    if (isTargetRow && params.activePage) {
      docLocales[activeLocale] = normalizePageDataForCompile(params.activePage.document)
      authoredSpecPages.push({
        id: row.id,
        route: row.route,
        locale: activeLocale,
        document: params.activePage.document,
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
      docLocales[defaultLocale] = firstDoc ?? buildDefaultCompliancePage(pageType, defaultLocale)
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
    const candidateId = deterministicUuid(siteId, `compliance:${reqType}`)
    const pageId = usedIds.has(candidateId) ? deterministicUuid(siteId, `compliance-alt:${reqType}:${usedIds.size}`) : candidateId
    const candidates = FALLBACK_ROUTE_CANDIDATES[reqType] ?? [`/${reqType.toLowerCase().replace(/_/g, '-')}`]
    const route = candidates.find((r) => !usedRoutes.has(r)) ?? `/${reqType.toLowerCase().replace(/_/g, '-')}-${pageId.slice(0, 6)}`

    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const loc of locales) {
      docLocales[loc] = buildDefaultCompliancePage(reqType, loc)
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

  // 3. 将本租户已确认上架商品（status = 'ACTIVE'）生成买家商品详情页与商品目录页，统一引用已确认事实
  const copyByKey = new Map<string, ProductCopyRow>()
  for (const c of snapshot.copies) {
    copyByKey.set(`${c.product_id}:${c.locale}`, c)
  }
  const factsByProduct = new Map<string, ProductFactRow[]>()
  for (const f of snapshot.productFacts) {
    const bucket = factsByProduct.get(f.subject_id) ?? []
    bucket.push(f)
    factsByProduct.set(f.subject_id, bucket)
  }

  const productTitleFor = (product: ProductRow, locale: SiteLocale): string => {
    const direct = copyByKey.get(`${product.id}:${locale}`) ?? copyByKey.get(`${product.id}:${defaultLocale}`)
    if (direct?.title) return sanitizePlainText(direct.title, 90)
    const combined = [product.model_no, product.name_zh].filter(Boolean).join(' ')
    return sanitizePlainText(combined || product.sku || product.slug, 90)
  }

  const productDescFor = (product: ProductRow, locale: SiteLocale): string | undefined => {
    const direct = copyByKey.get(`${product.id}:${locale}`) ?? copyByKey.get(`${product.id}:${defaultLocale}`)
    if (direct?.description && direct.description.trim().length > 0) {
      return sanitizePlainText(direct.description, 240)
    }
    return undefined
  }

  let catalogPageId: string | null = null
  const generatedCatalogPages: SitePageInput[] = []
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

      const productFacts = (factsByProduct.get(product.id) ?? []).slice(0, 60)
      const detailLocales: Partial<Record<SiteLocale, PageData>> = {}

      for (const loc of locales) {
        const title = productTitleFor(product, loc)
        const desc = productDescFor(product, loc)
        const zh = loc === 'zh-CN'
        const content: PageData['content'] = [
          {
            type: 'Hero',
            props: {
              id: 'product-hero',
              _v: 1,
              headline: title,
              ...(desc ? { subheadline: desc } : {}),
              media: { kind: 'none' },
              align: 'start',
            },
          },
        ]
        if (productFacts.length > 0) {
          content.push({
            type: 'SpecTable',
            props: {
              id: 'product-specs',
              _v: 1,
              title: zh ? '技术参数' : 'Specifications',
              striped: true,
              source: {
                kind: 'rows',
                rows: productFacts.map((f) => ({
                  label: humanizeAttributeKey(f.attribute_key),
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
            title: zh ? '获取产品报价' : 'Request Product Quotation',
            extraFields: ['company', 'country'],
            submitLabel: zh ? '发送询盘' : 'Send Inquiry',
            consentText: zh ? '仅用于回复本次产品询盘。' : 'Used solely to reply to this product inquiry.',
            successMessage: zh ? '感谢询盘，我们将尽快联系您。' : 'Thank you. Our sales engineer will contact you shortly.',
          },
        })

        detailLocales[loc] = {
          root: {
            props: {
              title,
              ...(desc ? { description: desc } : {}),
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

    if (!usedRoutes.has('/products')) {
      const candidateCatalogId = deterministicUuid(siteId, 'catalog:/products')
      catalogPageId = usedIds.has(candidateCatalogId) ? deterministicUuid(siteId, `catalog-alt:${usedIds.size}`) : candidateCatalogId
      usedIds.add(catalogPageId)
      usedRoutes.add('/products')

      const catalogLocales: Partial<Record<SiteLocale, PageData>> = {}
      for (const loc of locales) {
        const zh = loc === 'zh-CN'
        const items = snapshot.products.slice(0, 48).map((product) => {
          const productFacts = factsByProduct.get(product.id) ?? []
          const primaryFact = productFacts[0]
          const desc = productDescFor(product, loc)
          const targetPageId = detailPageIdByProduct.get(product.id) ?? product.id
          return {
            id: product.id,
            name: productTitleFor(product, loc),
            ...(primaryFact ? { specSummary: { $fact: primaryFact.id } } : desc ? { specSummary: sanitizePlainText(desc, 140) } : {}),
            link: { kind: 'page' as const, pageId: targetPageId },
          }
        })

        catalogLocales[loc] = {
          root: {
            props: {
              title: zh ? '产品目录' : 'Product Catalog',
              description: zh ? '浏览已确认上架产品与规格参数。' : 'Browse confirmed export products and verified specifications.',
            },
          },
          content: [
            {
              type: 'Catalog',
              props: {
                id: 'merchant-catalog',
                _v: 1,
                _variant: 'list-view',
                title: zh ? '产品目录' : 'Product Catalog',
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
    }
  }

  const validPageIds = new Set(pages.map((p) => p.id))
  const homePage = pages.find((p) => p.type === 'HOME')
  const contactPage = pages.find((p) => p.type === 'CONTACT')
  const privacyPage = pages.find((p) => p.type === 'PRIVACY')
  const termsPage = pages.find((p) => p.type === 'TERMS')
  if (!homePage || !contactPage || !privacyPage || !termsPage) {
    throw new Error('failed to assemble required compliance pages')
  }

  const defaultNav: SiteSettings['header']['nav'] = [
    { label: buildLocalizedMap(locales, 'Home', '首页'), link: { kind: 'page', pageId: homePage.id } },
    ...(catalogPageId && isLinkValid({ kind: 'page', pageId: catalogPageId }, validPageIds)
      ? [{ label: buildLocalizedMap(locales, 'Products', '产品目录'), link: { kind: 'page' as const, pageId: catalogPageId } }]
      : []),
    { label: buildLocalizedMap(locales, 'Contact', '联系我们'), link: { kind: 'page', pageId: contactPage.id } },
  ]

  const brandEn = sanitizePlainText(snapshot.tenant?.legal_name || 'Official Storefront', 60)
  const brandZh = sanitizePlainText(snapshot.tenant?.display_name_zh || snapshot.tenant?.legal_name || '官方站点', 60)

  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: {
      id: selectedTheme.id,
      ...(themeOverrides ? { overrides: themeOverrides } : {}),
    },
    defaultLocale,
    locales,
    header: {
      logo: null,
      nav: defaultNav,
      languageSwitcher: locales.length > 1,
      inquiryButton: {
        enabled: true,
        label: buildLocalizedMap(locales, 'Inquire Now', '立即询盘'),
      },
    },
    footer: {
      columns: [],
      legal: {
        privacyPageId: privacyPage.id,
        termsPageId: termsPage.id,
      },
      copyright: buildLocalizedMap(locales, `${brandEn}. All rights reserved.`, `${brandZh}。保留所有权利。`),
      social: [],
      aiNotice: false,
    },
    contact: {
      email: `export@${(snapshot.tenant?.slug || 'merchant').replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'merchant'}.example`,
    },
    seo: {
      titleTemplate: buildLocalizedMap(locales, `%s · ${brandEn}`, `%s · ${brandZh}`),
      defaultDescription: buildLocalizedMap(locales, `${brandEn} official B2B export manufacturing storefront.`, `${brandZh}外贸制造官方站点。`),
    },
    analytics: {},
  }

  const assets = new Map<string, RenderAssetMeta>()
  for (const a of snapshot.assets) {
    assets.set(a.id, {
      id: a.id,
      publicPath: a.storage_key.startsWith('/') ? a.storage_key : `/${a.storage_key}`,
      width: 1200,
      height: 900,
      altText: brandEn,
      contentSha256: a.sha256,
    })
  }

  const buyerPages = buildMerchantBuyerPagesInput({
    brandName: brandEn,
    legalEntityName: brandEn,
    contactEmail: typeof settings.contact.email === 'string' ? settings.contact.email : '',
    industryPack: snapshot.tenant?.industry_pack,
    products: snapshot.products.slice(0, 48).map((product) => ({
      id: product.id,
      sku: sanitizePlainText(product.sku || product.model_no || product.id.slice(0, 8), 40),
      name: productTitleFor(product, defaultLocale),
      detailHref: `/products/${encodeURIComponent(product.slug)}`,
    })),
  })

  return {
    defaultLocale,
    locales,
    tenantSlug: snapshot.tenant?.slug || `tenant-${session.tenantId.slice(0, 8)}`,
    trustLevel: asTrustLevel(snapshot.tenant?.trust_level),
    servingState: asServingState(snapshot.tenant?.site_status),
    theme: selectedTheme,
    siteSpec: { settings, pages },
    authoredSpecPages,
    generatedCatalogPages,
    assets,
    buyerPages,
  }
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

export async function compileAndCutoverStorefrontRelease(params: {
  readonly target: StorefrontPublishTarget
  readonly repos: PgDatabaseRepositories
  readonly session: AdminSession
  readonly releaseId: string
  readonly assembled: AssembledMerchantSitePayload
  readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
}): Promise<{ readonly hostname: string; readonly storagePrefix: string; readonly filePaths: readonly string[] }> {
  const { target, repos, session, releaseId, assembled } = params
  const nowFn = target.now ?? (() => new Date())
  const today = nowFn().toISOString().slice(0, 10)

  const check = target.siteEngine.validatePlatformSubdomain(assembled.tenantSlug)
  const subLabel = check.allowed ? assembled.tenantSlug : `merchant-${session.tenantId.slice(0, 8)}`
  const hostname = target.siteEngine.allocatePlatformSubdomain(session.tenantId, subLabel)

  const confirmedFacts =
    params.confirmedFacts ??
    (await loadConfirmedFactsForSiteSpec({
      repos,
      session,
      siteSpec: assembled.siteSpec,
    }))

  const artifact = compileStaticSiteRelease(
    {
      tenantId: session.tenantId,
      releaseId,
      baseUrl: `https://${hostname}`,
      trustLevel: assembled.trustLevel,
      servingState: assembled.servingState,
      today,
      site: assembled.siteSpec,
      theme: assembled.theme,
      confirmedFacts,
      assets: assembled.assets,
      buyerPages: assembled.buyerPages,
      turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || process.env.TURNSTILE_SITE_KEY?.trim() || undefined,
    },
    FULL_BLOCK_REGISTRY,
  )

  const previousRoute = target.edgeKv?.resolveHost ? await target.edgeKv.resolveHost(hostname).catch(() => null) : null

  const published = await target.siteEngine.publishStaticRelease({
    tenantId: session.tenantId,
    releaseId,
    trustLevel: assembled.trustLevel,
    servingState: assembled.servingState,
    redirectMap: {},
    files: artifact.files,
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
    filePaths: Object.keys(artifact.files).sort(),
  }
}
