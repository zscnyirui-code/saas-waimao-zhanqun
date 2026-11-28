// C1 完整 40+ 区块目录与行业主题 + C7 服务端确定性静态编译、站内搜索索引、性能预算审计与边缘发布闭环验收测试（J2-03）。

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { AppError, type FactRecord, factRef, type TrustLevel } from '@platform/core'
import { createSiteEngine, type SiteEngineDeps } from '@platform/site-engine'
import {
  BLOCK_GROUPS,
  type BlockDefinition,
  type BlockGroup,
  CORE_BLOCKS,
  checkContrast,
  instantiateBlock,
  layoutDistance,
  migratePageData,
  type PageData,
  type PageDocument,
  type PageType,
  type SitePageInput,
  type SiteSettings,
  type Theme,
  themeSchema,
  validatePageData,
  validateSite,
} from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type CompiledReleaseArtifact, createStaticSiteRenderer, type RenderAssetMeta, type SearchIndexDocument } from '../src/index.ts'

const TODAY = '2026-11-28'
const BASE_URL = 'https://lumina-render.sites.neutral-host.test'
const TEST_SIGNING_SECRET = 'test-renderer-signing-secret'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const sha256Hex = (input: Uint8Array | string): string => createHash('sha256').update(input).digest('hex')

const PAGE_IDS = {
  home: uuid(0x101),
  contact: uuid(0x102),
  privacy: uuid(0x103),
  terms: uuid(0x104),
  notFound: uuid(0x105),
  about: uuid(0x106),
  hidden: uuid(0x107),
} as const

const FACT_IDS = {
  lumen: uuid(0x201),
  ipRating: uuid(0x202),
  isoCert: uuid(0x203),
  oemSupported: uuid(0x204),
  draftSecret: uuid(0x205),
  expiringToday: uuid(0x206),
  expiredStatus: uuid(0x207),
  xssText: uuid(0x208),
  missing: uuid(0x299),
} as const

const ASSET_IDS = {
  hero: uuid(0x301),
  workshop: uuid(0x302),
  carouselTwo: uuid(0x303),
  xssImg: uuid(0x304),
} as const

const PRODUCT_IDS = {
  highBay: uuid(0x401),
} as const

interface TestSitePage extends SitePageInput {
  document: PageDocument
}

interface TestSiteSpec {
  settings: SiteSettings
  pages: TestSitePage[]
}

function requireItem<T>(items: readonly T[], index: number, label: string): T {
  const value = items[index]
  if (value === undefined) {
    throw new Error(`Expected ${label} at index ${index} to exist`)
  }
  return value
}

function makeAssets(): Map<string, RenderAssetMeta> {
  return new Map<string, RenderAssetMeta>([
    [
      ASSET_IDS.hero,
      {
        id: ASSET_IDS.hero,
        publicPath: '/media/hero-highbay.webp',
        width: 1600,
        height: 900,
        altText: 'Industrial LED high bay lighting factory',
        contentSha256: sha256Hex('test-hero-highbay'),
      },
    ],
    [
      ASSET_IDS.workshop,
      {
        id: ASSET_IDS.workshop,
        publicPath: '/media/workshop-line.webp',
        width: 800,
        height: 600,
        altText: 'Automated SMT luminaire assembly line',
        contentSha256: sha256Hex('test-workshop-line'),
      },
    ],
    [
      ASSET_IDS.carouselTwo,
      {
        id: ASSET_IDS.carouselTwo,
        publicPath: '/media/warehouse-bay.webp',
        width: 1600,
        height: 900,
        altText: 'Logistics warehouse lighting installation',
        contentSha256: sha256Hex('test-warehouse-bay'),
      },
    ],
    [
      ASSET_IDS.xssImg,
      {
        id: ASSET_IDS.xssImg,
        publicPath: '/media/fixture-closeup.webp',
        width: 640,
        height: 480,
        altText: 'Fixture <script>alert(1)</script> " onerror="alert(2)',
        contentSha256: sha256Hex('test-fixture-closeup'),
      },
    ],
  ])
}

function makeFacts(): Map<string, FactRecord> {
  return new Map<string, FactRecord>([
    [
      FACT_IDS.lumen,
      {
        id: FACT_IDS.lumen,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'luminous_flux',
        value: { t: 'number', n: 1500.5, unit: 'lm' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: '2027-12-31',
      },
    ],
    [
      FACT_IDS.ipRating,
      {
        id: FACT_IDS.ipRating,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'ip_rating',
        value: { t: 'text', text: 'IP66' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.isoCert,
      {
        id: FACT_IDS.isoCert,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'iso_9001',
        value: { t: 'text', text: 'ISO 9001:2015' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2028-06-30',
      },
    ],
    [
      FACT_IDS.oemSupported,
      {
        id: FACT_IDS.oemSupported,
        subjectType: 'FACTORY',
        subjectId: null,
        attributeKey: 'oem_service',
        value: { t: 'boolean', b: true },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.draftSecret,
      {
        id: FACT_IDS.draftSecret,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'internal_draft_note',
        value: { t: 'text', text: 'CONFIDENTIAL-DRAFT-999' },
        status: 'DRAFT',
        riskLevel: 'MEDIUM',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.expiringToday,
      {
        id: FACT_IDS.expiringToday,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'ce_certificate',
        value: { t: 'text', text: 'CE-2026-EXPIRING' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: TODAY,
      },
    ],
    [
      FACT_IDS.expiredStatus,
      {
        id: FACT_IDS.expiredStatus,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'rohs_certificate',
        value: { t: 'text', text: 'ROHS-EXPIRED' },
        status: 'EXPIRED',
        riskLevel: 'HIGH',
        validUntil: '2025-01-01',
      },
    ],
    [
      FACT_IDS.xssText,
      {
        id: FACT_IDS.xssText,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'series_label',
        value: { t: 'text', text: 'OEM <script>alert(1)</script> Series' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
  ])
}

function makeSettings(themeId: string, opts?: { bilingual?: boolean; languageSwitcher?: boolean }): SiteSettings {
  const bilingual = opts?.bilingual ?? true
  const locales: SiteSettings['locales'] = bilingual ? ['en', 'de'] : ['en']
  return {
    schemaVersion: 1,
    theme: { id: themeId },
    defaultLocale: 'en',
    locales,
    header: {
      logo: null,
      nav: [
        {
          label: bilingual ? { en: 'Home', de: 'Startseite' } : { en: 'Home' },
          link: { kind: 'page', pageId: PAGE_IDS.home },
        },
        {
          label: bilingual ? { en: 'About', de: 'Ueber uns' } : { en: 'About' },
          link: { kind: 'page', pageId: PAGE_IDS.about },
        },
        {
          label: bilingual ? { en: 'Contact', de: 'Kontakt' } : { en: 'Contact' },
          link: { kind: 'page', pageId: PAGE_IDS.contact },
        },
      ],
      languageSwitcher: opts?.languageSwitcher ?? bilingual,
      inquiryButton: {
        enabled: true,
        label: bilingual ? { en: 'Get a Quote', de: 'Angebot anfordern' } : { en: 'Get a Quote' },
      },
    },
    footer: {
      columns: [
        {
          title: bilingual ? { en: 'Company', de: 'Unternehmen' } : { en: 'Company' },
          links: [
            {
              label: bilingual ? { en: 'Contact', de: 'Kontakt' } : { en: 'Contact' },
              link: { kind: 'page', pageId: PAGE_IDS.contact },
            },
          ],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: bilingual ? { en: 'Lumina Industrial Co., Ltd.', de: 'Lumina Industrial GmbH' } : { en: 'Lumina Industrial Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@lumina-industrial.example',
    },
    seo: {
      titleTemplate: bilingual ? { en: '%s | Lumina Lighting', de: '%s | Lumina Beleuchtung' } : { en: '%s | Lumina Lighting' },
      defaultDescription: bilingual
        ? {
            en: 'Commercial and industrial LED luminaire manufacturer.',
            de: 'Hersteller von gewerblichen und industriellen LED-Leuchten.',
          }
        : {
            en: 'Commercial and industrial LED luminaire manufacturer.',
          },
    },
    analytics: {},
  }
}

function makeRichTextBlock(id: string, children: Record<string, unknown>[]): PageData['content'][number] {
  return {
    type: 'RichText',
    props: {
      id,
      _v: 1,
      content: {
        blocks: [{ type: 'p', children }],
      },
      width: 'normal',
    },
  }
}

function makePage(id: string, type: PageType, route: string, locales: Record<string, PageData>): TestSitePage {
  return {
    id,
    type,
    route,
    document: {
      schemaVersion: 1,
      locales,
    },
  }
}

function buildStandardSite(
  themeId: string,
  opts?: {
    bilingual?: boolean
    languageSwitcher?: boolean
    interactiveBlocks?: boolean
    heroCarousel?: boolean
    includeHiddenNoindexPage?: boolean
    extraFactRefOnHome?: string
    xssContentOnHome?: boolean
  },
): TestSiteSpec {
  const bilingual = opts?.bilingual ?? true
  const interactive = opts?.interactiveBlocks ?? true
  const heroMedia = opts?.heroCarousel
    ? {
        kind: 'carousel',
        images: [
          { assetId: ASSET_IDS.hero, alt: 'High bay LED lighting' },
          { assetId: ASSET_IDS.carouselTwo, alt: 'Warehouse installation' },
        ],
      }
    : {
        kind: 'image',
        image: { assetId: ASSET_IDS.hero, alt: 'Industrial LED high bay lighting' },
      }

  const homeBlocksEn: PageData['content'] = [
    {
      type: 'Hero',
      props: {
        id: 'hero-home-en',
        _v: 1,
        headline: 'Commercial LED High Bay Manufacturer',
        subheadline: opts?.xssContentOnHome ? 'Spec " onerror="alert(1) verified' : 'Engineered luminaires for industrial warehouses and factories.',
        media: heroMedia,
        align: 'start',
      },
    },
    {
      type: 'FactoryStats',
      props: {
        id: 'stats-home-en',
        _v: 1,
        title: 'Verified Performance',
        items: [
          { label: 'Luminous Flux', value: factRef(FACT_IDS.lumen), icon: 'lightbulb' },
          { label: 'OEM Support', value: factRef(FACT_IDS.oemSupported), icon: 'factory' },
        ],
      },
    },
    {
      type: 'SpecTable',
      props: {
        id: 'specs-home-en',
        _v: 1,
        title: 'Technical Specifications',
        source: {
          kind: 'rows',
          rows: [
            { label: 'Ingress Protection', value: factRef(FACT_IDS.ipRating) },
            ...(opts?.extraFactRefOnHome ? [{ label: 'Checked Claim', value: factRef(opts.extraFactRefOnHome) }] : []),
          ],
        },
        striped: true,
      },
    },
    makeRichTextBlock(
      'rt-home-en',
      opts?.xssContentOnHome
        ? [{ text: 'Quality " onerror="alert(1) check: ' }, factRef(FACT_IDS.xssText)]
        : [{ text: 'Direct factory supply with verified optical photometry.' }],
    ),
    {
      type: 'Image',
      props: {
        id: 'img-workshop-en',
        _v: 1,
        image: opts?.xssContentOnHome ? { assetId: ASSET_IDS.xssImg, alt: '' } : { assetId: ASSET_IDS.workshop, alt: 'SMT luminaire assembly line' },
        aspect: '16:9',
      },
    },
    ...(interactive
      ? [
          {
            type: 'InquiryForm',
            props: {
              id: 'inq-home-en',
              _v: 1,
              title: 'Request Factory Quotation',
              extraFields: ['company', 'country'],
              submitLabel: 'Send Inquiry',
              successMessage: 'Thank you. We will reply within one business day.',
              consentText: 'By submitting this form you agree to inquiry processing.',
            },
          },
        ]
      : []),
  ]

  const homeBlocksDe: PageData['content'] = [
    {
      type: 'Hero',
      props: {
        id: 'hero-home-de',
        _v: 1,
        headline: 'Hersteller von LED-Hallenstrahlern',
        subheadline: 'Entwickelt fuer Lagerhallen und Industriewerke.',
        media: heroMedia,
        align: 'start',
      },
    },
    {
      type: 'FactoryStats',
      props: {
        id: 'stats-home-de',
        _v: 1,
        title: 'Gepruefte Leistung',
        items: [
          { label: 'Lichtstrom', value: factRef(FACT_IDS.lumen), icon: 'lightbulb' },
          { label: 'OEM-Fertigung', value: factRef(FACT_IDS.oemSupported), icon: 'factory' },
        ],
      },
    },
    {
      type: 'SpecTable',
      props: {
        id: 'specs-home-de',
        _v: 1,
        title: 'Technische Daten',
        source: {
          kind: 'rows',
          rows: [{ label: 'Schutzart', value: factRef(FACT_IDS.ipRating) }],
        },
        striped: true,
      },
    },
    makeRichTextBlock('rt-home-de', [{ text: 'Direktlieferung ab Werk mit gepruefter Photometrie.' }]),
    {
      type: 'Image',
      props: {
        id: 'img-workshop-de',
        _v: 1,
        image: { assetId: ASSET_IDS.workshop, alt: 'SMT Fertigungslinie' },
        aspect: '16:9',
      },
    },
    ...(interactive
      ? [
          {
            type: 'InquiryForm',
            props: {
              id: 'inq-home-de',
              _v: 1,
              title: 'Angebot anfordern',
              extraFields: ['company', 'country'],
              submitLabel: 'Anfrage senden',
              successMessage: 'Vielen Dank. Wir antworten innerhalb eines Werktags.',
              consentText: 'Mit dem Absenden stimmen Sie der Verarbeitung Ihrer Anfrage zu.',
            },
          },
        ]
      : []),
  ]

  const contactEn: PageData = {
    root: { props: { title: 'Contact Us', description: 'Contact Lumina factory sales team.' } },
    content: [
      interactive
        ? {
            type: 'InquiryForm',
            props: {
              id: 'inq-contact-en',
              _v: 1,
              title: 'Contact Sales Team',
              extraFields: ['company', 'country'],
              submitLabel: 'Submit',
              successMessage: 'Inquiry received.',
              consentText: 'We use your contact details only to reply.',
            },
          }
        : makeRichTextBlock('rt-contact-en', [{ text: 'Email sales at lumina-industrial.example for quotes.' }]),
    ],
  }

  const contactDe: PageData = {
    root: { props: { title: 'Kontakt', description: 'Kontaktieren Sie unser Vertriebsteam.' } },
    content: [
      interactive
        ? {
            type: 'InquiryForm',
            props: {
              id: 'inq-contact-de',
              _v: 1,
              title: 'Vertrieb kontaktieren',
              extraFields: ['company', 'country'],
              submitLabel: 'Senden',
              successMessage: 'Anfrage erhalten.',
              consentText: 'Wir verwenden Ihre Daten nur zur Antwort.',
            },
          }
        : makeRichTextBlock('rt-contact-de', [{ text: 'Senden Sie Ihre Anfrage per E-Mail.' }]),
    ],
  }

  const aboutEn: PageData = {
    root: { props: { title: 'About Factory', description: 'ISO certified lighting production base.' } },
    content: [makeRichTextBlock('rt-about-en', [{ text: 'Certified quality system: ' }, factRef(FACT_IDS.isoCert)])],
  }

  const aboutDe: PageData = {
    root: { props: { title: 'Ueber unser Werk', description: 'Zertifizierte Leuchtenproduktion.' } },
    content: [makeRichTextBlock('rt-about-de', [{ text: 'Zertifiziertes Werk: ' }, factRef(FACT_IDS.isoCert)])],
  }

  const pages: TestSitePage[] = [
    makePage(
      PAGE_IDS.home,
      'HOME',
      '/',
      bilingual
        ? {
            en: { root: { props: { title: 'Industrial LED Lighting', description: 'OEM LED high bay manufacturer.' } }, content: homeBlocksEn },
            de: { root: { props: { title: 'Industrielle LED-Beleuchtung', description: 'OEM LED Hallenstrahler.' } }, content: homeBlocksDe },
          }
        : {
            en: { root: { props: { title: 'Industrial LED Lighting', description: 'OEM LED high bay manufacturer.' } }, content: homeBlocksEn },
          },
    ),
    makePage(PAGE_IDS.about, 'ABOUT', '/about', bilingual ? { en: aboutEn, de: aboutDe } : { en: aboutEn }),
    makePage(PAGE_IDS.contact, 'CONTACT', '/contact', bilingual ? { en: contactEn, de: contactDe } : { en: contactEn }),
    makePage(
      PAGE_IDS.privacy,
      'PRIVACY',
      '/privacy',
      bilingual
        ? {
            en: { root: { props: { title: 'Privacy Policy' } }, content: [makeRichTextBlock('priv-en', [{ text: 'Privacy policy details.' }])] },
            de: { root: { props: { title: 'Datenschutz' } }, content: [makeRichTextBlock('priv-de', [{ text: 'Datenschutzerklaerung.' }])] },
          }
        : {
            en: { root: { props: { title: 'Privacy Policy' } }, content: [makeRichTextBlock('priv-en', [{ text: 'Privacy policy details.' }])] },
          },
    ),
    makePage(
      PAGE_IDS.terms,
      'TERMS',
      '/terms',
      bilingual
        ? {
            en: { root: { props: { title: 'Terms of Use' } }, content: [makeRichTextBlock('terms-en', [{ text: 'Terms of use details.' }])] },
            de: { root: { props: { title: 'Nutzungsbedingungen' } }, content: [makeRichTextBlock('terms-de', [{ text: 'Nutzungsbedingungen.' }])] },
          }
        : {
            en: { root: { props: { title: 'Terms of Use' } }, content: [makeRichTextBlock('terms-en', [{ text: 'Terms of use details.' }])] },
          },
    ),
    makePage(
      PAGE_IDS.notFound,
      'NOT_FOUND',
      '/404',
      bilingual
        ? {
            en: { root: { props: { title: 'Not Found' } }, content: [makeRichTextBlock('nf-en', [{ text: 'Page not found.' }])] },
            de: { root: { props: { title: 'Nicht gefunden' } }, content: [makeRichTextBlock('nf-de', [{ text: 'Seite nicht gefunden.' }])] },
          }
        : {
            en: { root: { props: { title: 'Not Found' } }, content: [makeRichTextBlock('nf-en', [{ text: 'Page not found.' }])] },
          },
    ),
  ]

  if (opts?.includeHiddenNoindexPage) {
    pages.push(
      makePage(
        PAGE_IDS.hidden,
        'CUSTOM',
        '/internal-guide',
        bilingual
          ? {
              en: {
                root: { props: { title: 'Secret Internal Draft Route', noindex: true } },
                content: [makeRichTextBlock('hid-en', [{ text: 'Hidden internal preview text.' }])],
              },
              de: {
                root: { props: { title: 'Geheimer Interner Entwurf', noindex: true } },
                content: [makeRichTextBlock('hid-de', [{ text: 'Versteckter interner Text.' }])],
              },
            }
          : {
              en: {
                root: { props: { title: 'Secret Internal Draft Route', noindex: true } },
                content: [makeRichTextBlock('hid-en', [{ text: 'Hidden internal preview text.' }])],
              },
            },
      ),
    )
  }

  return {
    settings: makeSettings(themeId, { bilingual, languageSwitcher: opts?.languageSwitcher }),
    pages,
  }
}

function extractImgTags(html: string): string[] {
  return html.match(/<img\b[^>]*>/gi) ?? []
}

function hasEventHandlerOutsideQuotes(html: string): boolean {
  const tags = html.match(/<[^>]+>/g) ?? []
  for (const tag of tags) {
    const withoutQuotedAttrs = tag.replace(/=\s*"[^"]*"/g, '').replace(/=\s*'[^']*'/g, '')
    if (/\son[a-z]+\s*=/i.test(withoutQuotedAttrs)) {
      return true
    }
  }
  return false
}

function expectAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  const appErr = caught as AppError
  expect(appErr.code).toBe(expectedCode)
  return appErr
}

function createInMemorySiteEngine(blockRegistry: ReturnType<typeof createStaticSiteRenderer>['fullBlockRegistry']) {
  const objects = new Map<string, { body: Uint8Array; meta: { key: string; tenantId: string; sizeBytes: number; sha256: string; contentType: string } }>()
  const kvRoutes = new Map<string, { hostname: string; tenantId: string; releaseId: string; storagePrefix: string }>()

  const storage: SiteEngineDeps['storage'] = {
    systemCode: 'cloudflare-r2',
    impl: 'builtin',
    async provisionTenant(tenantId, idempotencyKey) {
      return { externalOrgId: `r2-${tenantId}-${idempotencyKey}` }
    },
    async suspendTenant() {},
    async purgeTenantData(tenantId) {
      let deletedCount = 0
      for (const [k, v] of objects.entries()) {
        if (v.meta.tenantId === tenantId) {
          objects.delete(k)
          deletedCount += 1
        }
      }
      return { deletedCount, proofId: `proof-r2-${tenantId}` }
    },
    async hasAnyTenantData(tenantId) {
      for (const v of objects.values()) {
        if (v.meta.tenantId === tenantId) return true
      }
      return false
    },
    async putObject({ tenantId, path, body, contentType }) {
      const cleanPath = path.replace(/^\/+/, '')
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body)
      const key = `${tenantId}/${cleanPath}`
      const meta = { key, tenantId, sizeBytes: bytes.byteLength, sha256: sha256Hex(bytes), contentType }
      objects.set(key, { body: bytes, meta })
      return meta
    },
    async getObject({ tenantId, path }) {
      const cleanPath = path.replace(/^\/+/, '')
      const entry = objects.get(`${tenantId}/${cleanPath}`)
      return entry ? { body: new Uint8Array(entry.body), meta: entry.meta } : null
    },
    createSignedReadUrl({ tenantId, path }) {
      return `https://storage.local/read?tenantId=${encodeURIComponent(tenantId)}&path=${encodeURIComponent(path)}`
    },
    verifySignedReadUrl() {
      return { valid: false }
    },
  }

  const edgeKv: SiteEngineDeps['edgeKv'] = {
    systemCode: 'cloudflare-kv',
    impl: 'builtin',
    async provisionTenant(tenantId, idempotencyKey) {
      return { externalOrgId: `kv-${tenantId}-${idempotencyKey}` }
    },
    async suspendTenant() {},
    async purgeTenantData(tenantId) {
      let deletedCount = 0
      for (const [host, ptr] of kvRoutes.entries()) {
        if (ptr.tenantId === tenantId) {
          kvRoutes.delete(host)
          deletedCount += 1
        }
      }
      return { deletedCount, proofId: `proof-kv-${tenantId}` }
    },
    async hasAnyTenantData(tenantId) {
      for (const ptr of kvRoutes.values()) {
        if (ptr.tenantId === tenantId) return true
      }
      return false
    },
    async putRoute(pointer) {
      kvRoutes.set(pointer.hostname.toLowerCase(), pointer)
    },
    async resolveHost(hostname) {
      return kvRoutes.get(hostname.toLowerCase()) ?? null
    },
    async deleteRoute(hostname, tenantId) {
      const hit = kvRoutes.get(hostname.toLowerCase())
      if (hit && hit.tenantId === tenantId) kvRoutes.delete(hostname.toLowerCase())
    },
    async reconcileWithTruth(truthRoutes) {
      kvRoutes.clear()
      for (const r of truthRoutes) kvRoutes.set(r.hostname.toLowerCase(), r)
      return { added: truthRoutes.length, updated: 0, removed: 0 }
    },
  }

  const customDomain: SiteEngineDeps['customDomain'] = {
    systemCode: 'cloudflare-custom-hostnames',
    impl: 'sandbox',
    sandbox: true,
    async provisionTenant(tenantId, idempotencyKey) {
      return { externalOrgId: `cd-${tenantId}-${idempotencyKey}` }
    },
    async suspendTenant() {},
    async purgeTenantData(tenantId) {
      return { deletedCount: 0, proofId: `proof-cd-${tenantId}` }
    },
    async hasAnyTenantData() {
      return false
    },
    async requestHostnameSsl({ hostname }) {
      return {
        sandbox: true,
        txtRecordName: `_cf-custom-hostname.${hostname}`,
        txtRecordValue: 'test-txt-verification-token',
        status: 'PENDING_DNS',
      }
    },
  }

  return createSiteEngine({
    edgeKv,
    storage,
    customDomain,
    blockRegistry,
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.control-plane.test',
    signingSecret: TEST_SIGNING_SECRET,
  })
}

describe('PKG-16 @platform/renderer（C1 40区块与主题 + C7 静态站点编译与性能预算）', () => {
  describe('1. C1 完整 40+ 外贸 B2B 区块目录与迁移自洽性（C1-01/02/06/07/08）', () => {
    it('fullBlockRegistry 至少包含 40 个区块、完整保留 16 个核心区块，并覆盖全部 9 个 BLOCK_GROUPS', () => {
      const renderer = createStaticSiteRenderer()
      const registry = renderer.fullBlockRegistry
      expect(registry.size).toBeGreaterThanOrEqual(40)
      expect(registry.list().length).toBe(registry.size)
      expect(registry.types().length).toBe(registry.size)

      for (const coreDef of CORE_BLOCKS) {
        const regDef = registry.get(coreDef.type)
        expect(regDef, `core block ${coreDef.type} missing`).toBeDefined()
        expect(regDef?.group).toBe(coreDef.group)
      }

      const presentGroups = new Set(registry.list().map((d) => d.group))
      for (const group of BLOCK_GROUPS) {
        expect(presentGroups.has(group), `missing block group ${group}`).toBe(true)
      }

      const expectedExtendedBlocks: readonly (readonly [string, BlockGroup])[] = [
        ['Header', 'navigation'],
        ['Footer', 'navigation'],
        ['Breadcrumb', 'navigation'],
        ['CategoryGrid', 'product'],
        ['ProductGallery', 'product'],
        ['DownloadList', 'product'],
        ['ComparisonTable', 'product'],
        ['CustomerLogos', 'trust'],
        ['Testimonials', 'trust'],
        ['TradeShows', 'trust'],
        ['ContactForm', 'conversion'],
        ['WhatsAppButton', 'conversion'],
        ['InquiryCart', 'conversion'],
        ['AboutStory', 'company'],
        ['OemProcess', 'company'],
        ['CookieNotice', 'compliance'],
        ['AiDisclosureBadge', 'compliance'],
        ['LegalDocument', 'compliance'],
      ]
      for (const [type, group] of expectedExtendedBlocks) {
        const def = registry.get(type)
        expect(def, `expected block ${type} to exist`).toBeDefined()
        expect(def?.group).toBe(group)
      }
    })

    it('注册表中全部区块定义自洽：Zod defaults 校验通过、双语命名齐全、实例可过 validatePageData 且拒绝未建模 HTML/脚本属性', () => {
      const renderer = createStaticSiteRenderer()
      const registry = renderer.fullBlockRegistry
      const defs = registry.list()
      expect(new Set(defs.map((d) => d.type)).size).toBe(defs.length)
      expect(new Set(defs.map((d) => d.label['zh-CN'])).size).toBe(defs.length)
      expect(new Set(defs.map((d) => d.label.en)).size).toBe(defs.length)

      for (const def of defs) {
        expect(def.type).toMatch(/^[A-Z][A-Za-z0-9]{1,39}$/)
        expect(BLOCK_GROUPS).toContain(def.group)
        expect(def.label['zh-CN'].trim().length).toBeGreaterThan(0)
        expect(def.label.en.trim().length).toBeGreaterThan(0)
        expect(Number.isInteger(def.version) && def.version >= 1).toBe(true)

        const parsedDefaults = def.props.safeParse(def.defaults)
        expect(parsedDefaults.success, `${def.type} defaults failed Zod validation`).toBe(true)

        const shape = def.props.shape as Record<string, unknown>
        for (const slotKey of def.slots ?? []) {
          expect(Object.hasOwn(shape, slotKey)).toBe(true)
        }

        const rejectedCustom = def.props.safeParse({ ...structuredClone(def.defaults), customHtml: '<script>alert(1)</script>' })
        expect(rejectedCustom.success).toBe(false)

        const instance = instantiateBlock(registry, def.type, `blk-${def.type.toLowerCase()}`)
        const pageCheck = validatePageData({ root: { props: { title: 'Block Check' } }, content: [instance] }, registry)
        expect(pageCheck.ok, `${def.type} instance validation failed: ${JSON.stringify(pageCheck.issues)}`).toBe(true)
      }
    })

    it('CustomerLogos 与 Testimonials 声明无素材不造假前置条件（requires），核心询盘入口保留 inquiryEntry', () => {
      const renderer = createStaticSiteRenderer()
      const registry = renderer.fullBlockRegistry

      const customerLogos = registry.get('CustomerLogos')
      const testimonials = registry.get('Testimonials')
      const certWall = registry.get('CertificateWall')
      const productGrid = registry.get('ProductGrid')
      const inquiryForm = registry.get('InquiryForm')
      const inquiryBar = registry.get('InquiryBar')

      expect(customerLogos?.requires ?? []).toContain('customer_logo_consent')
      expect(testimonials?.requires ?? []).toContain('testimonial_evidence')
      expect(certWall?.requires ?? []).toContain('certificates')
      expect(productGrid?.requires ?? []).toContain('products')
      expect(inquiryForm?.inquiryEntry).toBe(true)
      expect(inquiryBar?.inquiryEntry).toBe(true)
    })

    it('至少存在 version >= 2 且带完整 migrations 函数的区块，旧版属性可通过 migratePageData 无损升级', () => {
      const renderer = createStaticSiteRenderer()
      const registry = renderer.fullBlockRegistry

      const versionedDefs = registry.list().filter((d) => d.version >= 2)
      expect(versionedDefs.length).toBeGreaterThanOrEqual(1)

      for (const def of versionedDefs) {
        for (let v = 1; v < def.version; v += 1) {
          expect(typeof def.migrations?.[v]).toBe('function')
        }
      }

      const targetDef: BlockDefinition = requireItem(versionedDefs, 0, 'versioned block definition')
      const legacyProps = structuredClone(targetDef.defaults) as Record<string, unknown>

      let preservedMarker: string | null = null
      for (const [key, val] of Object.entries(legacyProps)) {
        if (typeof val === 'string') {
          const candidate = { ...legacyProps, [key]: 'Legacy Custom Copy' }
          if (targetDef.props.safeParse(candidate).success) {
            legacyProps[key] = 'Legacy Custom Copy'
            preservedMarker = 'Legacy Custom Copy'
            break
          }
        }
      }

      const legacyPage: PageData = {
        root: { props: { title: 'Legacy Page' } },
        content: [
          {
            type: targetDef.type,
            props: {
              ...legacyProps,
              id: 'legacy-block-1',
              _v: 1,
            },
          },
        ],
      }

      const beforeValidation = validatePageData(legacyPage, registry)
      expect(beforeValidation.ok).toBe(false)
      expect(beforeValidation.issues.some((i) => i.code === 'outdated_block')).toBe(true)

      const firstMigration = migratePageData(legacyPage, registry)
      expect(firstMigration.changes).toEqual([{ id: 'legacy-block-1', type: targetDef.type, from: 1, to: targetDef.version }])
      expect(firstMigration.data.content[0]?.props._v).toBe(targetDef.version)

      const afterValidation = validatePageData(firstMigration.data, registry)
      expect(afterValidation.ok, JSON.stringify(afterValidation.issues)).toBe(true)
      expect(afterValidation.issues).toEqual([])

      if (preservedMarker !== null) {
        expect(JSON.stringify(firstMigration.data.content[0])).toContain(preservedMarker)
      }

      const secondMigration = migratePageData(firstMigration.data, registry)
      expect(secondMigration.changes).toEqual([])
      expect(secondMigration.data).toEqual(firstMigration.data)
    })
  })

  describe('2. C1-04 行业差异化主题与 WCAG 2.2 AA 对比度达标', () => {
    it('lighting 与 small_appliance 各自拥有至少 3 套内置主题，未知行业返回空数组', () => {
      const renderer = createStaticSiteRenderer()
      const lightingThemes = renderer.getThemesForIndustry('lighting')
      const applianceThemes = renderer.getThemesForIndustry('small_appliance')

      expect(renderer.builtinThemes.length).toBeGreaterThanOrEqual(6)
      expect(lightingThemes.length).toBeGreaterThanOrEqual(3)
      expect(applianceThemes.length).toBeGreaterThanOrEqual(3)
      expect(new Set(renderer.builtinThemes.map((t) => t.id)).size).toBe(renderer.builtinThemes.length)
      expect(renderer.getThemesForIndustry('nonexistent_industry')).toEqual([])
    })

    it('全部内置主题均通过 @platform/sitespec themeSchema 校验且归属行业一致', () => {
      const renderer = createStaticSiteRenderer()
      for (const theme of renderer.builtinThemes) {
        const parsed = themeSchema.parse(theme)
        expect(parsed.id).toBe(theme.id)
      }
      for (const t of renderer.getThemesForIndustry('lighting')) {
        expect(t.industry).toBe('lighting')
      }
      for (const t of renderer.getThemesForIndustry('small_appliance')) {
        expect(t.industry).toBe('small_appliance')
      }
    })

    it('全部内置主题均满足 WCAG 2.2 AA 对比度 >= 4.5:1（checkContrast 返回空数组）', () => {
      const renderer = createStaticSiteRenderer()
      for (const theme of renderer.builtinThemes) {
        expect(checkContrast(theme.tokens), `contrast failure in theme ${theme.id}`).toEqual([])
      }
    })

    it('同行业任意两套主题 layoutDistance >= 2（版式骨架显著差异化而非仅换色）', () => {
      const renderer = createStaticSiteRenderer()
      for (const industry of ['lighting', 'small_appliance'] as const) {
        const themes: readonly Theme[] = renderer.getThemesForIndustry(industry)
        expect(themes.length).toBeGreaterThanOrEqual(3)
        for (let i = 0; i < themes.length; i += 1) {
          for (let j = i + 1; j < themes.length; j += 1) {
            const left = requireItem(themes, i, `${industry} theme`)
            const right = requireItem(themes, j, `${industry} theme`)
            expect(layoutDistance(left, right), `${left.id} vs ${right.id} layoutDistance`).toBeGreaterThanOrEqual(2)
          }
        }
      }
    })
  })

  describe('3. C7-01/02/C1-03 服务端确定性静态编译、事实多语言格式化与防 XSS 转义', () => {
    it('合法多语言（en + de）SiteSpec 编译生成 index.html、de/index.html、内容哈希 CSS、robots.txt、sitemap.xml 及语义地标', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, { bilingual: true, interactiveBlocks: true })

      const siteValidation = validateSite({ settings: site.settings, pages: site.pages }, renderer.fullBlockRegistry)
      expect(siteValidation.ok, JSON.stringify(siteValidation.issues)).toBe(true)

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-lumina',
        releaseId: 'rel-001',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      expect(artifact.hashedCssPath).toMatch(/^assets\/site\.[a-f0-9]{6,}\.css$/)
      expect(artifact.files[artifact.hashedCssPath]).toBeDefined()
      expect(artifact.files[artifact.hashedCssPath]?.contentType).toContain('text/css')
      expect(artifact.files['index.html']).toBeDefined()
      expect(artifact.files['de/index.html']).toBeDefined()
      expect(artifact.files['robots.txt']).toBeDefined()
      expect(artifact.files['sitemap.xml']).toBeDefined()

      const enHtml = artifact.files['index.html']?.content ?? ''
      const deHtml = artifact.files['de/index.html']?.content ?? ''

      expect(enHtml).toMatch(/<html\b[^>]*\blang="en"/i)
      expect(deHtml).toMatch(/<html\b[^>]*\blang="de"/i)
      expect(enHtml).toContain('<header')
      expect(enHtml).toContain('<main')
      expect(enHtml).toContain('<footer')
      expect(enHtml).toContain(artifact.hashedCssPath)
      expect(deHtml).toContain(artifact.hashedCssPath)

      expect(artifact.files['robots.txt']?.content).toContain(`Sitemap: ${BASE_URL}/sitemap.xml`)
      expect(artifact.files['sitemap.xml']?.content).toContain('<urlset')
      expect(artifact.files['sitemap.xml']?.content).toContain(`${BASE_URL}/`)
      expect(artifact.files['sitemap.xml']?.content).toContain(`${BASE_URL}/de`)
    })

    it('已确认事实按语言地区精确格式化渲染（en 1,500.5 lm / Yes vs de 1.500,5 lm / Ja）', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, { bilingual: true, interactiveBlocks: true })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-lumina',
        releaseId: 'rel-002',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      const enHtml = artifact.files['index.html']?.content ?? ''
      const deHtml = artifact.files['de/index.html']?.content ?? ''

      expect(enHtml).toContain('1,500.5 lm')
      expect(enHtml).toContain('IP66')
      expect(enHtml).toContain('Yes')

      expect(deHtml).toContain('1.500,5 lm')
      expect(deHtml).toContain('IP66')
      expect(deHtml).toContain('Ja')
    })

    it('引用 DRAFT 未确认事实时 compileStaticSiteRelease 抛 AppError(fact_unconfirmed) 拒绝生成脏静态页', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, {
        bilingual: false,
        extraFactRefOnHome: FACT_IDS.draftSecret,
      })

      expectAppError(
        () =>
          renderer.compileStaticSiteRelease({
            tenantId: 'tenant-lumina',
            releaseId: 'rel-draft-reject',
            baseUrl: BASE_URL,
            trustLevel: 'T1',
            today: TODAY,
            site,
            theme,
            confirmedFacts: makeFacts(),
            assets: makeAssets(),
          }),
        'fact_unconfirmed',
      )
    })

    it('引用当天到期（today >= validUntil）、已过期（EXPIRED）或缺失事实时抛 AppError(fact_unconfirmed)', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const facts = makeFacts()
      const assets = makeAssets()

      for (const badFactId of [FACT_IDS.expiringToday, FACT_IDS.expiredStatus, FACT_IDS.missing]) {
        const site = buildStandardSite(theme.id, {
          bilingual: false,
          extraFactRefOnHome: badFactId,
        })
        expectAppError(
          () =>
            renderer.compileStaticSiteRelease({
              tenantId: 'tenant-lumina',
              releaseId: `rel-bad-${badFactId.slice(-4)}`,
              baseUrl: BASE_URL,
              trustLevel: 'T1',
              today: TODAY,
              site,
              theme,
              confirmedFacts: facts,
              assets,
            }),
          'fact_unconfirmed',
        )
      }
    })

    it('文案/事实/替代文本试图夹带 <script>alert(1)</script> 或 onerror= 时输出的静态 HTML 严格实体转义', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, {
        bilingual: false,
        interactiveBlocks: true,
        xssContentOnHome: true,
      })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-lumina',
        releaseId: 'rel-xss-safe',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      const html = artifact.files['index.html']?.content ?? ''
      expect(html).not.toContain('<script>alert')
      expect(html).not.toMatch(/<script\b[^>]*>[\s\S]*alert/i)
      expect(hasEventHandlerOutsideQuotes(html)).toBe(false)
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
      expect(html).toContain('&quot;')
    })

    it('同一输入重复编译两次产出全部文件名（含内容哈希）与内容字节级 100% 完全一致', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('small_appliance'), 0, 'small_appliance theme')
      const site = buildStandardSite(theme.id, { bilingual: true, interactiveBlocks: true })
      const input = {
        tenantId: 'tenant-appliance',
        releaseId: 'rel-deterministic',
        baseUrl: BASE_URL,
        trustLevel: 'T1' as TrustLevel,
        servingState: 'NORMAL' as const,
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      }

      const first = renderer.compileStaticSiteRelease(input)
      const second = renderer.compileStaticSiteRelease(input)

      expect(first.hashedCssPath).toBe(second.hashedCssPath)
      expect(first.hashedInteractiveJsPath).toBe(second.hashedInteractiveJsPath)
      expect(first.interactiveScriptGzipBytes).toBe(second.interactiveScriptGzipBytes)
      expect(first.searchDocumentsCount).toBe(second.searchDocumentsCount)
      expect(Object.keys(first.files).sort()).toEqual(Object.keys(second.files).sort())
      expect(first.files).toEqual(second.files)
    })
  })

  describe('4. C7-01/07/08 按需脚本加载、图片优先级与 MWG 性能预算审计', () => {
    it('纯静态展示站点（无表单/轮播/语言切换/询盘车）编译零客户端 JS（hashedInteractiveJsPath === null）', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, {
        bilingual: false,
        languageSwitcher: false,
        interactiveBlocks: false,
        heroCarousel: false,
      })

      expect(validateSite({ settings: site.settings, pages: site.pages }, renderer.fullBlockRegistry).ok).toBe(true)

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-static-only',
        releaseId: 'rel-zero-js',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      expect(artifact.hashedInteractiveJsPath).toBeNull()
      expect(artifact.interactiveScriptGzipBytes).toBe(0)
      expect(artifact.files['index.html']?.content).not.toMatch(/<script\b/i)
    })

    it('含 InquiryForm 或 Hero 轮播的站点生成带哈希的轻量交互脚本且 gzip <= 70 KB，全站零外部第三方脚本', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 1, 'lighting theme 2')
      const site = buildStandardSite(theme.id, {
        bilingual: true,
        languageSwitcher: true,
        interactiveBlocks: true,
        heroCarousel: true,
      })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-interactive',
        releaseId: 'rel-with-js',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      expect(artifact.hashedInteractiveJsPath).not.toBeNull()
      const jsPath = artifact.hashedInteractiveJsPath ?? ''
      expect(jsPath).toMatch(/^assets\/[a-z0-9-]+\.[a-f0-9]{6,}\.js$/i)
      const jsEntry = artifact.files[jsPath]
      expect(jsEntry).toBeDefined()
      expect(jsEntry?.contentType).toContain('javascript')
      expect(artifact.interactiveScriptGzipBytes).toBeGreaterThan(0)
      expect(artifact.interactiveScriptGzipBytes).toBeLessThanOrEqual(70 * 1024)

      const measuredGzip = gzipSync(Buffer.from(jsEntry?.content ?? '', 'utf8')).byteLength
      expect(measuredGzip).toBeLessThanOrEqual(70 * 1024)

      for (const [filePath, file] of Object.entries(artifact.files)) {
        if (filePath.endsWith('.html')) {
          expect(file.content).not.toMatch(/<script\b[^>]*\bsrc\s*=\s*["']https?:\/\//i)
        }
      }
      expect(artifact.files['index.html']?.content).toContain(jsPath)
    })

    it('首屏 Hero 主图 <img> 必带 fetchpriority="high" 与显式宽高且绝不带 loading="lazy"；屏下图片带 loading="lazy" 与显式宽高', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('small_appliance'), 1, 'small_appliance theme 2')
      const site = buildStandardSite(theme.id, {
        bilingual: false,
        interactiveBlocks: true,
        heroCarousel: false,
      })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-images',
        releaseId: 'rel-img-priority',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      const html = artifact.files['index.html']?.content ?? ''
      const imgs = extractImgTags(html)
      const heroImg = imgs.find((tag) => tag.includes('/media/hero-highbay.webp'))
      const offscreenImg = imgs.find((tag) => tag.includes('/media/workshop-line.webp'))

      expect(heroImg, 'Hero image tag missing').toBeDefined()
      expect(heroImg).toMatch(/\bfetchpriority\s*=\s*["']high["']/i)
      expect(heroImg).toMatch(/\bwidth\s*=\s*["']?1600["']?/i)
      expect(heroImg).toMatch(/\bheight\s*=\s*["']?900["']?/i)
      expect(heroImg).not.toMatch(/\bloading\s*=\s*["']lazy["']/i)

      expect(offscreenImg, 'Offscreen image tag missing').toBeDefined()
      expect(offscreenImg).toMatch(/\bloading\s*=\s*["']lazy["']/i)
      expect(offscreenImg).toMatch(/\bwidth\s*=\s*["']?800["']?/i)
      expect(offscreenImg).toMatch(/\bheight\s*=\s*["']?600["']?/i)
    })

    it('auditCompiledReleasePerformance 对合规产物返回 withinBudget: true，对第三方脚本、首屏懒加载、缺宽高与超 70KB 脚本准确报错', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, { bilingual: false, interactiveBlocks: true })

      const validArtifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-perf',
        releaseId: 'rel-perf-ok',
        baseUrl: BASE_URL,
        trustLevel: 'T1',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      const cleanAudit = renderer.auditCompiledReleasePerformance(validArtifact)
      expect(cleanAudit.withinBudget).toBe(true)
      expect(cleanAudit.violations).toEqual([])
      expect(cleanAudit.hasLcpHeroHighPriority).toBe(true)
      expect(cleanAudit.allOffscreenImagesLazy).toBe(true)
      expect(cleanAudit.allImagesHaveDimensions).toBe(true)
      expect(cleanAudit.thirdPartyScriptCount).toBe(0)
      expect(cleanAudit.compressedScriptBytes).toBeLessThanOrEqual(70 * 1024)

      const baseIndex = validArtifact.files['index.html']
      expect(baseIndex).toBeDefined()

      // 1. 外部第三方脚本违规
      const withThirdParty: CompiledReleaseArtifact = {
        ...validArtifact,
        files: {
          ...validArtifact.files,
          'index.html': {
            contentType: 'text/html; charset=utf-8',
            content: (baseIndex?.content ?? '').replace('</body>', '<script src="https://tracker.thirdparty.test/pixel.js"></script></body>'),
          },
        },
      }
      const thirdPartyAudit = renderer.auditCompiledReleasePerformance(withThirdParty)
      expect(thirdPartyAudit.withinBudget).toBe(false)
      expect(thirdPartyAudit.thirdPartyScriptCount).toBeGreaterThanOrEqual(1)
      expect(thirdPartyAudit.violations.length).toBeGreaterThan(0)

      // 2. 首屏主图误加 loading="lazy" 且缺少 fetchpriority="high"
      const withLazyHero: CompiledReleaseArtifact = {
        ...validArtifact,
        files: {
          ...validArtifact.files,
          'index.html': {
            contentType: 'text/html; charset=utf-8',
            content: (baseIndex?.content ?? '').replace(
              /<img\b[^>]*hero-highbay\.webp[^>]*>/i,
              '<img src="/media/hero-highbay.webp" alt="Hero" width="1600" height="900" loading="lazy">',
            ),
          },
        },
      }
      const lazyHeroAudit = renderer.auditCompiledReleasePerformance(withLazyHero)
      expect(lazyHeroAudit.withinBudget).toBe(false)
      expect(lazyHeroAudit.hasLcpHeroHighPriority).toBe(false)
      expect(lazyHeroAudit.violations.length).toBeGreaterThan(0)

      // 3. 图片缺少显式 width/height 防 CLS 违规
      const missingDims: CompiledReleaseArtifact = {
        ...validArtifact,
        files: {
          ...validArtifact.files,
          'index.html': {
            contentType: 'text/html; charset=utf-8',
            content: (baseIndex?.content ?? '').replace(/\swidth="800"\sheight="600"/i, ''),
          },
        },
      }
      const dimsAudit = renderer.auditCompiledReleasePerformance(missingDims)
      expect(dimsAudit.withinBudget).toBe(false)
      expect(dimsAudit.allImagesHaveDimensions).toBe(false)
      expect(dimsAudit.violations.length).toBeGreaterThan(0)

      // 4. 交互脚本压缩后超出 70 KB 预算
      const chunks: string[] = ['/* oversized interactive bundle */']
      for (let i = 0; i < 2600; i += 1) {
        chunks.push(createHash('sha256').update(`chunk-${i}`).digest('base64'))
      }
      const oversizedJs = `${chunks.join('\n')}\n`
      const oversizedGzip = gzipSync(Buffer.from(oversizedJs, 'utf8')).byteLength
      expect(oversizedGzip).toBeGreaterThan(70 * 1024)

      const jsPath = validArtifact.hashedInteractiveJsPath ?? 'assets/site.deadbeef.js'
      const oversizedArtifact: CompiledReleaseArtifact = {
        ...validArtifact,
        hashedInteractiveJsPath: jsPath,
        interactiveScriptGzipBytes: oversizedGzip,
        files: {
          ...validArtifact.files,
          [jsPath]: { content: oversizedJs, contentType: 'application/javascript; charset=utf-8' },
        },
      }
      const oversizedAudit = renderer.auditCompiledReleasePerformance(oversizedArtifact)
      expect(oversizedAudit.withinBudget).toBe(false)
      expect(oversizedAudit.compressedScriptBytes).toBeGreaterThan(70 * 1024)
      expect(oversizedAudit.violations.length).toBeGreaterThan(0)
    })
  })

  describe('5. C7-10 站内静态离线搜索索引与 T0 noindex 防护', () => {
    it('生成按语言拆分的 search-index.en.json 与 search-index.de.json，含可索引页字段且绝不包含草稿或 noindex 页内容', () => {
      const renderer = createStaticSiteRenderer()
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 2, 'lighting theme 3')
      const site = buildStandardSite(theme.id, {
        bilingual: true,
        interactiveBlocks: true,
        includeHiddenNoindexPage: true,
      })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId: 'tenant-search',
        releaseId: 'rel-search-001',
        baseUrl: BASE_URL,
        trustLevel: 'T0',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      const enRaw = artifact.files['search-index.en.json']
      const deRaw = artifact.files['search-index.de.json']
      expect(enRaw).toBeDefined()
      expect(deRaw).toBeDefined()
      expect(enRaw?.contentType).toContain('application/json')
      expect(deRaw?.contentType).toContain('application/json')

      const enDocs = JSON.parse(enRaw?.content ?? '[]') as SearchIndexDocument[]
      const deDocs = JSON.parse(deRaw?.content ?? '[]') as SearchIndexDocument[]

      expect(Array.isArray(enDocs)).toBe(true)
      expect(Array.isArray(deDocs)).toBe(true)
      expect(enDocs.length).toBeGreaterThanOrEqual(3)
      expect(deDocs.length).toBeGreaterThanOrEqual(3)
      expect(enDocs.length + deDocs.length).toBe(artifact.searchDocumentsCount)

      for (const doc of [...enDocs, ...deDocs]) {
        expect(typeof doc.id).toBe('string')
        expect(doc.route.startsWith('/')).toBe(true)
        expect(doc.title.length).toBeGreaterThan(0)
        expect(doc.excerpt.length).toBeGreaterThan(0)
        expect(Array.isArray(doc.keywords)).toBe(true)
      }

      expect(enDocs.every((d) => d.locale === 'en')).toBe(true)
      expect(deDocs.every((d) => d.locale === 'de')).toBe(true)
      expect(enDocs.some((d) => d.route === '/')).toBe(true)
      expect(enDocs.some((d) => d.route === '/about')).toBe(true)
      expect(deDocs.some((d) => d.route === '/de' || d.route === '/de/')).toBe(true)

      const allSearchJson = `${enRaw?.content ?? ''}\n${deRaw?.content ?? ''}`
      expect(allSearchJson).not.toContain('Secret Internal Draft Route')
      expect(allSearchJson).not.toContain('/internal-guide')
      expect(allSearchJson).not.toContain('/404')
      expect(allSearchJson).not.toContain('CONFIDENTIAL-DRAFT-999')
      expect(allSearchJson).not.toContain('tenant-search')

      expect(artifact.files['sitemap.xml']?.content).not.toContain('/internal-guide')
      expect(artifact.files['sitemap.xml']?.content).not.toContain('/404')
      expect(artifact.files['robots.txt']?.content).toContain('Disallow: /')
      expect(artifact.files['index.html']?.content).toMatch(/<meta\b[^>]*name="robots"[^>]*content="[^"]*noindex/i)
    })
  })

  describe('6. C7 编译产物对接 @platform/site-engine 边缘发布与请求闭环', () => {
    it('compileStaticSiteRelease 产物直接传入 siteEngine.publishStaticRelease，handleStorefrontRequest 返回 HTTP 200 与完整渲染 HTML及资源', async () => {
      const renderer = createStaticSiteRenderer()
      const siteEngine = createInMemorySiteEngine(renderer.fullBlockRegistry)
      const tenantId = 'tenant-e2e-render'
      const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'lumina-edge')
      const theme = requireItem(renderer.getThemesForIndustry('lighting'), 0, 'lighting theme')
      const site = buildStandardSite(theme.id, { bilingual: true, interactiveBlocks: true })

      const artifact = renderer.compileStaticSiteRelease({
        tenantId,
        releaseId: 'rel-edge-001',
        baseUrl: `https://${hostname}`,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        today: TODAY,
        site,
        theme,
        confirmedFacts: makeFacts(),
        assets: makeAssets(),
      })

      await siteEngine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-edge-001',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: artifact.files,
      })

      const homeRes = await siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname,
        pathname: '/',
      })
      expect(homeRes.status).toBe(200)
      expect(homeRes.headers['content-type']).toContain('text/html')
      expect(homeRes.headers['set-cookie']).toBeUndefined()
      expect(homeRes.headers['x-content-type-options']).toBe('nosniff')
      expect(homeRes.body).toBe(artifact.files['index.html']?.content)
      expect(homeRes.body).toContain('Commercial LED High Bay Manufacturer')
      expect(homeRes.body).toContain('1,500.5 lm')

      const deRes = await siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname,
        pathname: '/de/',
      })
      expect(deRes.status).toBe(200)
      expect(deRes.body).toBe(artifact.files['de/index.html']?.content)
      expect(deRes.body).toContain('1.500,5 lm')

      const cssRes = await siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname,
        pathname: `/${artifact.hashedCssPath}`,
      })
      expect(cssRes.status).toBe(200)
      expect(cssRes.headers['content-type']).toContain('text/css')
      expect(cssRes.headers['cache-control']).toContain('immutable')
      expect(cssRes.body).toBe(artifact.files[artifact.hashedCssPath]?.content)

      const searchRes = await siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname,
        pathname: '/search-index.en.json',
      })
      expect(searchRes.status).toBe(200)
      expect(searchRes.headers['content-type']).toContain('application/json')
      const parsedDocs = JSON.parse(searchRes.body) as SearchIndexDocument[]
      expect(parsedDocs.length).toBeGreaterThanOrEqual(3)

      const robotsRes = await siteEngine.handleStorefrontRequest({
        method: 'GET',
        hostname,
        pathname: '/robots.txt',
      })
      expect(robotsRes.status).toBe(200)
      expect(robotsRes.body).toContain('Sitemap:')
    })
  })
})
