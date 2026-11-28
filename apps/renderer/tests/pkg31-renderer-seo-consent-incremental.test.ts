// PKG-31 独立验收测试（J2-03）：C5-03 多语言 hreflang、C9-01 Open Graph 标签、C10-02 隐私同意横幅与零第三方追踪脚本、C6-12 增量静态编译。

import { createHash } from 'node:crypto'
import { type FactRecord, factRef } from '@platform/core'
import type { PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type CompileInput, compileIncrementalSiteRelease, compileStaticSiteRelease, createStaticSiteRenderer, type RenderAssetMeta } from '../src/index.ts'

const TODAY = '2026-11-28'
const BASE_URL = 'https://lumina-pkg31.sites.neutral-host.test'
const TENANT_ID = '00000000-0000-4000-8000-000000000031'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const sha256Hex = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex')

const PAGE_IDS = {
  home: uuid(0x101),
  about: uuid(0x102),
  contact: uuid(0x103),
  privacy: uuid(0x104),
  terms: uuid(0x105),
  notFound: uuid(0x106),
  hiddenDraft: uuid(0x107),
} as const

const FACT_IDS = {
  lumen: uuid(0x201),
  isoCert: uuid(0x202),
} as const

const ASSET_IDS = {
  hero: uuid(0x301),
  ogCard: uuid(0x302),
} as const

interface TestSitePage extends SitePageInput {
  readonly document: PageDocument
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
        altText: 'Industrial LED high bay luminaire',
        contentSha256: sha256Hex('pkg31-hero-highbay'),
      },
    ],
    [
      ASSET_IDS.ogCard,
      {
        id: ASSET_IDS.ogCard,
        publicPath: '/media/og-brand-card.webp',
        width: 1200,
        height: 630,
        altText: 'Lumina Industrial Open Graph Share Card',
        contentSha256: sha256Hex('pkg31-og-brand-card'),
      },
    ],
  ])
}

function makeFacts(isoText = 'ISO 9001:2015'): Map<string, FactRecord> {
  return new Map<string, FactRecord>([
    [
      FACT_IDS.lumen,
      {
        id: FACT_IDS.lumen,
        subjectType: 'PRODUCT',
        subjectId: uuid(0x401),
        attributeKey: 'luminous_flux',
        value: { t: 'number', n: 24000, unit: 'lm' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: '2028-12-31',
      },
    ],
    [
      FACT_IDS.isoCert,
      {
        id: FACT_IDS.isoCert,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'iso_9001',
        value: { t: 'text', text: isoText },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2028-06-30',
      },
    ],
  ])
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

function makePage(id: string, type: PageType, route: string, locales: PageDocument['locales']): TestSitePage {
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

function buildTrilingualFixture(opts?: {
  theme?: Theme
  locales?: SiteSettings['locales']
  analytics?: SiteSettings['analytics']
  ogImage?: SiteSettings['seo']['ogImage']
  contactTextEn?: string
  homeTitleEn?: string
  homeDescriptionEn?: string
  headerButtonLabelEn?: string
  footerCopyrightEn?: string
  isoFactText?: string
  includeHiddenNoindexPage?: boolean
}): CompileInput {
  const renderer = createStaticSiteRenderer()
  const defaultTheme = renderer.getThemesForIndustry('lighting')[0]
  if (!defaultTheme) {
    throw new Error('Expected at least one lighting builtin theme')
  }
  const theme = opts?.theme ?? defaultTheme
  const locales: SiteSettings['locales'] = opts?.locales ?? ['en', 'de', 'ar']

  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales,
    header: {
      logo: null,
      nav: [
        {
          label: { en: 'Home', de: 'Startseite', ar: 'الرئيسية' },
          link: { kind: 'page', pageId: PAGE_IDS.home },
        },
        {
          label: { en: 'About', de: 'Ueber uns', ar: 'من نحن' },
          link: { kind: 'page', pageId: PAGE_IDS.about },
        },
        {
          label: { en: 'Contact', de: 'Kontakt', ar: 'اتصل بنا' },
          link: { kind: 'page', pageId: PAGE_IDS.contact },
        },
      ],
      languageSwitcher: locales.length > 1,
      inquiryButton: {
        enabled: true,
        label: {
          en: opts?.headerButtonLabelEn ?? 'Get a Quote',
          de: 'Angebot anfordern',
          ar: 'اطلب عرض سعر',
        },
      },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', de: 'Unternehmen', ar: 'الشركة' },
          links: [
            {
              label: { en: 'Contact', de: 'Kontakt', ar: 'اتصل بنا' },
              link: { kind: 'page', pageId: PAGE_IDS.contact },
            },
          ],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: {
        en: opts?.footerCopyrightEn ?? 'Lumina Industrial Co., Ltd.',
        de: 'Lumina Industrial GmbH',
        ar: 'شركة لومينا الصناعية',
      },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@lumina-industrial.example',
    },
    seo: {
      titleTemplate: {
        en: '%s | Lumina Lighting',
        de: '%s | Lumina Beleuchtung',
        ar: '%s | لومينا للإضاءة',
      },
      defaultDescription: {
        en: 'Industrial LED luminaire manufacturer for warehouses.',
        de: 'Hersteller industrieller LED-Hallenstrahler.',
        ar: 'مصنع وحدات الإضاءة الصناعية للمستودعات.',
      },
      ...(opts?.ogImage !== undefined ? { ogImage: opts.ogImage } : {}),
    },
    analytics: opts?.analytics ?? {},
  }

  const makeHeroBlock = (id: string, headline: string): PageData['content'][number] => ({
    type: 'Hero',
    props: {
      id,
      _v: 1,
      headline,
      subheadline: 'Verified optical engineering for industrial facilities.',
      media: {
        kind: 'image',
        image: { assetId: ASSET_IDS.hero, alt: 'Industrial LED high bay luminaire' },
      },
      align: 'start',
    },
  })

  const makeInquiryBlock = (id: string, title: string): PageData['content'][number] => ({
    type: 'InquiryForm',
    props: {
      id,
      _v: 1,
      title,
      extraFields: ['company', 'country'],
      submitLabel: 'Send Inquiry',
      successMessage: 'Thank you. Our sales engineers will respond within 24 hours.',
      consentText: 'By submitting this form you consent to inquiry processing.',
    },
  })

  const pages: TestSitePage[] = [
    makePage(PAGE_IDS.home, 'HOME', '/', {
      en: {
        root: {
          props: {
            title: opts?.homeTitleEn ?? 'Industrial High Bay LED',
            description: opts?.homeDescriptionEn ?? 'Factory-direct high bay LED luminaires.',
          },
        },
        content: [
          makeHeroBlock('hero-en', 'Industrial LED High Bay Manufacturer'),
          {
            type: 'FactoryStats',
            props: {
              id: 'stats-en',
              _v: 1,
              title: 'Photometric Output',
              items: [{ label: 'Rated Flux', value: factRef(FACT_IDS.lumen), icon: 'lightbulb' }],
            },
          },
          makeInquiryBlock('inq-home-en', 'Request Factory Quote'),
        ],
      },
      de: {
        root: {
          props: {
            title: 'Industrielle LED-Hallenstrahler',
            description: 'LED-Hallenstrahler direkt ab Werk.',
          },
        },
        content: [makeHeroBlock('hero-de', 'Hersteller von LED-Hallenstrahlern'), makeInquiryBlock('inq-home-de', 'Angebot anfordern')],
      },
      ar: {
        root: {
          props: {
            title: 'إضاءة مستودعات صناعية LED',
            description: 'وحدات إضاءة صناعية عالية الكفاءة من المصنع مباشرة.',
          },
        },
        content: [makeHeroBlock('hero-ar', 'مصنع إضاءة LED الصناعية'), makeInquiryBlock('inq-home-ar', 'اطلب عرض سعر')],
      },
    }),
    makePage(PAGE_IDS.about, 'ABOUT', '/about', {
      en: {
        root: { props: { title: 'About Our Factory', description: 'Certified luminaire production lines.' } },
        content: [makeRichTextBlock('about-rt-en', [{ text: 'Quality management certification: ' }, factRef(FACT_IDS.isoCert)])],
      },
      de: {
        root: { props: { title: 'Ueber unser Werk', description: 'Zertifizierte Fertigungslinien.' } },
        content: [makeRichTextBlock('about-rt-de', [{ text: 'Qualitaetszertifikat: ' }, factRef(FACT_IDS.isoCert)])],
      },
      ar: {
        root: { props: { title: 'عن المصنع', description: 'خطوط إنتاج معتمدة.' } },
        content: [makeRichTextBlock('about-rt-ar', [{ text: 'شهادة الجودة المعتمدة: ' }, factRef(FACT_IDS.isoCert)])],
      },
    }),
    makePage(PAGE_IDS.contact, 'CONTACT', '/contact', {
      en: {
        root: { props: { title: 'Contact Sales', description: 'Reach our export engineering team.' } },
        content: [
          makeRichTextBlock('contact-rt-en', [{ text: opts?.contactTextEn ?? 'Contact Shenzhen luminaire plant for IES files.' }]),
          makeInquiryBlock('inq-contact-en', 'Send Project Inquiry'),
        ],
      },
      de: {
        root: { props: { title: 'Kontakt', description: 'Kontaktieren Sie unser Exportteam.' } },
        content: [makeRichTextBlock('contact-rt-de', [{ text: 'Kontaktieren Sie unser Werk.' }])],
      },
      ar: {
        root: { props: { title: 'اتصل بالمبيعات', description: 'تواصل مع فريق التصدير الهندسي.' } },
        content: [makeRichTextBlock('contact-rt-ar', [{ text: 'تواصل مع قسم التصدير.' }])],
      },
    }),
    makePage(PAGE_IDS.privacy, 'PRIVACY', '/privacy', {
      en: { root: { props: { title: 'Privacy Policy' } }, content: [makeRichTextBlock('priv-en', [{ text: 'Buyer privacy protection policy.' }])] },
      de: { root: { props: { title: 'Datenschutz' } }, content: [makeRichTextBlock('priv-de', [{ text: 'Datenschutzerklaerung.' }])] },
      ar: { root: { props: { title: 'سياسة الخصوصية' } }, content: [makeRichTextBlock('priv-ar', [{ text: 'تفاصيل سياسة الخصوصية.' }])] },
    }),
    makePage(PAGE_IDS.terms, 'TERMS', '/terms', {
      en: { root: { props: { title: 'Terms of Use' } }, content: [makeRichTextBlock('terms-en', [{ text: 'Commercial terms of website use.' }])] },
      de: { root: { props: { title: 'Nutzungsbedingungen' } }, content: [makeRichTextBlock('terms-de', [{ text: 'Nutzungsbedingungen.' }])] },
      ar: { root: { props: { title: 'شروط الاستخدام' } }, content: [makeRichTextBlock('terms-ar', [{ text: 'شروط الاستخدام التجارية.' }])] },
    }),
    makePage(PAGE_IDS.notFound, 'NOT_FOUND', '/404', {
      en: { root: { props: { title: 'Page Not Found' } }, content: [makeRichTextBlock('nf-en', [{ text: 'Requested page could not be found.' }])] },
      de: { root: { props: { title: 'Seite nicht gefunden' } }, content: [makeRichTextBlock('nf-de', [{ text: 'Seite nicht gefunden.' }])] },
      ar: { root: { props: { title: 'الصفحة غير موجودة' } }, content: [makeRichTextBlock('nf-ar', [{ text: 'الصفحة غير موجودة.' }])] },
    }),
  ]

  if (opts?.includeHiddenNoindexPage) {
    pages.push(
      makePage(PAGE_IDS.hiddenDraft, 'CUSTOM', '/private-spec', {
        en: {
          root: { props: { title: 'Private Spec Preview', noindex: true } },
          content: [makeRichTextBlock('hid-en', [{ text: 'Unindexed internal preview page.' }])],
        },
        de: {
          root: { props: { title: 'Privater Entwurf', noindex: true } },
          content: [makeRichTextBlock('hid-de', [{ text: 'Nicht indexierte Vorschau.' }])],
        },
        ar: {
          root: { props: { title: 'معاينة داخلية', noindex: true } },
          content: [makeRichTextBlock('hid-ar', [{ text: 'صفحة داخلية غير مفهرسة.' }])],
        },
      }),
    )
  }

  return {
    tenantId: TENANT_ID,
    releaseId: 'rel-pkg31-001',
    baseUrl: BASE_URL,
    trustLevel: 'T2',
    today: TODAY,
    site: { settings, pages },
    theme,
    confirmedFacts: makeFacts(opts?.isoFactText),
    assets: makeAssets(),
  }
}

function extractHeadHtml(html: string): string {
  const match = /<head>([\s\S]*?)<\/head>/i.exec(html)
  expect(match).not.toBeNull()
  return match?.[1] ?? ''
}

describe('PKG-31 Renderer: C5-03 hreflang, C9-01 Open Graph, C10-02 Consent & C6-12 Incremental Build', () => {
  const renderer = createStaticSiteRenderer()

  it('C5-03: emits reciprocal hreflang (en, de, ar) and x-default links in <head> across all localized indexable pages', () => {
    const input = buildTrilingualFixture()
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)

    for (const homePath of ['index.html', 'de/index.html', 'ar/index.html']) {
      const head = extractHeadHtml(artifact.files[homePath]?.content ?? '')
      expect(head).toContain(`<link rel="alternate" hreflang="en" href="${BASE_URL}/">`)
      expect(head).toContain(`<link rel="alternate" hreflang="de" href="${BASE_URL}/de">`)
      expect(head).toContain(`<link rel="alternate" hreflang="ar" href="${BASE_URL}/ar">`)
      expect(head).toContain(`<link rel="alternate" hreflang="x-default" href="${BASE_URL}/">`)
    }

    for (const contactPath of ['contact/index.html', 'de/contact/index.html', 'ar/contact/index.html']) {
      const head = extractHeadHtml(artifact.files[contactPath]?.content ?? '')
      expect(head).toContain(`<link rel="alternate" hreflang="en" href="${BASE_URL}/contact">`)
      expect(head).toContain(`<link rel="alternate" hreflang="de" href="${BASE_URL}/de/contact">`)
      expect(head).toContain(`<link rel="alternate" hreflang="ar" href="${BASE_URL}/ar/contact">`)
      expect(head).toContain(`<link rel="alternate" hreflang="x-default" href="${BASE_URL}/contact">`)
    }
  })

  it('C5-03: omits hreflang alternate tags on 404 NOT_FOUND and noindex pages', () => {
    const input = buildTrilingualFixture({ includeHiddenNoindexPage: true })
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)

    for (const notFoundPath of ['404.html', 'de/404.html', 'ar/404.html']) {
      const head = extractHeadHtml(artifact.files[notFoundPath]?.content ?? '')
      expect(head).not.toContain('hreflang=')
    }

    const hiddenHead = extractHeadHtml(artifact.files['private-spec/index.html']?.content ?? '')
    expect(hiddenHead).not.toContain('hreflang=')
  })

  it('C9-01: renders Open Graph metadata (og:title, og:description, og:url, og:type, og:locale) and og:image when configured', () => {
    const inputWithOgImage = buildTrilingualFixture({
      ogImage: { assetId: ASSET_IDS.ogCard, alt: 'Lumina Industrial Share Banner' },
    })
    const artifact = compileStaticSiteRelease(inputWithOgImage, renderer.fullBlockRegistry)

    const enHead = extractHeadHtml(artifact.files['index.html']?.content ?? '')
    expect(enHead).toContain('<meta property="og:title" content="Industrial High Bay LED | Lumina Lighting">')
    expect(enHead).toContain('<meta property="og:description" content="Factory-direct high bay LED luminaires.">')
    expect(enHead).toContain(`<meta property="og:url" content="${BASE_URL}/">`)
    expect(enHead).toMatch(/<meta property="og:type" content="website">/)
    expect(enHead).toMatch(/<meta property="og:locale" content="en/)
    expect(enHead).toMatch(/<meta property="og:image" content="[^"]*\/media\/og-brand-card\.webp"/)

    const arHead = extractHeadHtml(artifact.files['ar/index.html']?.content ?? '')
    expect(arHead).toContain(`<meta property="og:url" content="${BASE_URL}/ar">`)
    expect(arHead).toMatch(/<meta property="og:locale" content="ar/)
  })

  it('C9-01: HTML-escapes quotes, ampersands, and attribute injection payloads inside Open Graph tags to prevent XSS', () => {
    const input = buildTrilingualFixture({
      homeTitleEn: `High-Bay "Pro" & 'Linear' " onload="alert(1)`,
      homeDescriptionEn: `240W & 300W " content="injected" onclick='alert(2)'`,
      ogImage: { assetId: ASSET_IDS.ogCard, alt: `Share " onerror="alert(3)` },
    })
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)
    const head = extractHeadHtml(artifact.files['index.html']?.content ?? '')

    expect(head).toContain('&quot; onload=&quot;alert(1)')
    expect(head).toContain('&amp;')
    expect(head).toContain('&#39;')
    expect(head).not.toContain('" onload="alert(1)')
    expect(head).not.toContain(`onclick='alert(2)'`)
  })

  it('C10-01 / C10-02: renders zero cookie consent banner when settings.analytics is empty {}', () => {
    const input = buildTrilingualFixture({ analytics: {} })
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)

    for (const htmlPath of ['index.html', 'de/index.html', 'ar/index.html', 'contact/index.html']) {
      const html = artifact.files[htmlPath]?.content ?? ''
      expect(html).not.toContain('data-cookie-consent-banner')
      expect(html).not.toContain('data-consent-accept')
      expect(html).not.toContain('data-consent-reject')
    }
  })

  it('C10-02: renders non-blocking consent banner with equal accept/reject buttons and zero third-party scripts before consent', () => {
    const input = buildTrilingualFixture({
      analytics: {
        ga4MeasurementId: 'G-TEST123456',
        metaPixelId: '123456789012',
      },
    })
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)
    const homeHtml = artifact.files['index.html']?.content ?? ''

    // 非阻断式同意横幅及同等显眼的接受/拒绝按钮
    expect(homeHtml).toContain('data-cookie-consent-banner')
    expect(homeHtml).toContain('data-consent-accept')
    expect(homeHtml).toContain('data-consent-reject')
    expect(homeHtml).not.toContain('aria-modal="true"')

    // 初始静态 HTML 严禁包含任何指向 googletagmanager.com 或 connect.facebook.net 的外部脚本标签
    expect(homeHtml).not.toMatch(/<script\b[^>]*src\s*=\s*["'][^"']*googletagmanager\.com/i)
    expect(homeHtml).not.toMatch(/<script\b[^>]*src\s*=\s*["'][^"']*connect\.facebook\.net/i)
    expect(homeHtml).not.toContain('https://www.googletagmanager.com')
    expect(homeHtml).not.toContain('https://connect.facebook.net')

    // 性能与第三方脚本预算审计必须 100% 通过
    const perfAudit = renderer.auditCompiledReleasePerformance(artifact, 'index.html')
    expect(perfAudit.thirdPartyScriptCount).toBe(0)
    expect(perfAudit.withinBudget).toBe(true)
    expect(perfAudit.violations).toEqual([])
  })

  it('C10-02: gates dynamic GA4 and Meta Pixel injection strictly behind [data-consent-accept] inside the local interactive script', () => {
    const input = buildTrilingualFixture({
      analytics: {
        ga4MeasurementId: 'G-TEST123456',
        metaPixelId: '123456789012',
      },
    })
    const artifact = compileStaticSiteRelease(input, renderer.fullBlockRegistry)

    expect(artifact.hashedInteractiveJsPath).not.toBeNull()
    const jsPath = artifact.hashedInteractiveJsPath ?? ''
    const jsSource = artifact.files[jsPath]?.content ?? ''

    expect(jsSource).toContain('data-consent-accept')
    expect(jsSource).toContain('data-consent-reject')
    expect(jsSource).toContain('G-TEST123456')
    expect(jsSource).toContain('123456789012')
    expect(jsSource).toContain('googletagmanager.com')
    expect(jsSource).toContain('connect.facebook.net')
  })

  it('C6-12: incrementally recompiles only the modified page when single-page copy changes and matches full build byte-for-byte', () => {
    const prevInput = buildTrilingualFixture({ contactTextEn: 'Initial Shenzhen plant contact text.' })
    const prevArtifact = compileStaticSiteRelease(prevInput, renderer.fullBlockRegistry)

    const nextInput = buildTrilingualFixture({ contactTextEn: 'Updated Ningbo & Shenzhen export office contact text.' })
    const expectedFullArtifact = compileStaticSiteRelease(nextInput, renderer.fullBlockRegistry)

    const incremental = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)

    expect(incremental.mode).toBe('INCREMENTAL')
    expect(incremental.recompiledPageIds).toEqual([PAGE_IDS.contact])
    expect([...incremental.reusedPageIds].sort()).toEqual([PAGE_IDS.home, PAGE_IDS.about, PAGE_IDS.privacy, PAGE_IDS.terms, PAGE_IDS.notFound].sort())
    expect(incremental.artifact).toEqual(expectedFullArtifact)
  })

  it('C6-12: incrementally recompiles only pages referencing a modified fact value and matches full build byte-for-byte', () => {
    const prevInput = buildTrilingualFixture({ isoFactText: 'ISO 9001:2015 Cert #CN-8801' })
    const prevArtifact = compileStaticSiteRelease(prevInput, renderer.fullBlockRegistry)

    const nextInput = buildTrilingualFixture({ isoFactText: 'ISO 9001:2015 & ISO 14001:2015 Cert #CN-9920' })
    const expectedFullArtifact = compileStaticSiteRelease(nextInput, renderer.fullBlockRegistry)

    const incremental = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)

    expect(incremental.mode).toBe('INCREMENTAL')
    expect(incremental.recompiledPageIds).toEqual([PAGE_IDS.about])
    expect([...incremental.reusedPageIds].sort()).toEqual([PAGE_IDS.home, PAGE_IDS.contact, PAGE_IDS.privacy, PAGE_IDS.terms, PAGE_IDS.notFound].sort())
    expect(incremental.artifact).toEqual(expectedFullArtifact)
  })

  it('C6-12: triggers FULL_REBUILD when global theme changes', () => {
    const lightingThemes = renderer.getThemesForIndustry('lighting')
    const themeA = lightingThemes[0]
    const themeB = lightingThemes[1]
    if (!themeA || !themeB) {
      throw new Error('Expected at least two lighting themes')
    }

    const prevInput = buildTrilingualFixture({ theme: themeA })
    const prevArtifact = compileStaticSiteRelease(prevInput, renderer.fullBlockRegistry)

    const nextInput = buildTrilingualFixture({ theme: themeB })
    const expectedFullArtifact = compileStaticSiteRelease(nextInput, renderer.fullBlockRegistry)

    const result = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)

    expect(result.mode).toBe('FULL_REBUILD')
    expect(result.reusedPageIds).toEqual([])
    expect(result.recompiledPageIds.length).toBe(nextInput.site.pages.length)
    expect(result.artifact).toEqual(expectedFullArtifact)
  })

  it('C6-12: triggers FULL_REBUILD when global settings.header, settings.footer, or settings.locales change', () => {
    const baseInput = buildTrilingualFixture()
    const baseArtifact = compileStaticSiteRelease(baseInput, renderer.fullBlockRegistry)

    const headerChangedInput = buildTrilingualFixture({ headerButtonLabelEn: 'Request OEM Sample' })
    const headerRes = compileIncrementalSiteRelease(baseArtifact, baseInput, headerChangedInput, renderer.fullBlockRegistry)
    expect(headerRes.mode).toBe('FULL_REBUILD')
    expect(headerRes.artifact).toEqual(compileStaticSiteRelease(headerChangedInput, renderer.fullBlockRegistry))

    const footerChangedInput = buildTrilingualFixture({ footerCopyrightEn: '2026 Lumina Optoelectronics Group.' })
    const footerRes = compileIncrementalSiteRelease(baseArtifact, baseInput, footerChangedInput, renderer.fullBlockRegistry)
    expect(footerRes.mode).toBe('FULL_REBUILD')
    expect(footerRes.artifact).toEqual(compileStaticSiteRelease(footerChangedInput, renderer.fullBlockRegistry))

    const localesChangedInput = buildTrilingualFixture({ locales: ['en', 'de'] })
    const localesRes = compileIncrementalSiteRelease(baseArtifact, baseInput, localesChangedInput, renderer.fullBlockRegistry)
    expect(localesRes.mode).toBe('FULL_REBUILD')
    expect(localesRes.artifact).toEqual(compileStaticSiteRelease(localesChangedInput, renderer.fullBlockRegistry))
  })
})
