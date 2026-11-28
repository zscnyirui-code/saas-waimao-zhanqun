import { createHash } from 'node:crypto'
import { type FactRecord, factRef } from '@platform/core'
import { REQUIRED_LEGAL_DOCS, runSiteReleaseQa } from '@platform/guards'
import { createStaticSiteRenderer, type RenderAssetMeta, type SiteSpec } from '@platform/renderer'
import { BENCHMARK_TODAY, confirmFactRecord, createDeterministicRuntime, deterministicUuid, registerMerchantTenant, toResolvableFactMap } from './helpers.ts'
import type { SyntheticMerchantEvalResult } from './types.ts'

type SiteSettings = SiteSpec['settings']
type SitePageInput = SiteSpec['pages'][number]
interface PageData {
  readonly root: { readonly props: { readonly title: string; readonly description?: string } }
  readonly content: ReadonlyArray<{ readonly type: string; readonly props: Record<string, unknown> }>
}
type KnownIds = NonNullable<Parameters<typeof runSiteReleaseQa>[0]['knownIds']>

interface SeedMerchantProfile {
  readonly index: number
  readonly packCode: 'lighting' | 'appliance'
  readonly subcategoryCode: string
  readonly slug: string
  readonly companyName: string
  readonly productLabel: string
  readonly specKey: string
  readonly specValue: number
  readonly specUnit: string
  readonly secondaryLocale: 'de' | 'es'
}

const LIGHTING_SUBCATEGORIES = [
  'commercial_lighting',
  'commercial_lighting',
  'outdoor_industrial',
  'outdoor_industrial',
  'residential_decorative',
  'residential_decorative',
  'led_strip_module',
  'led_strip_module',
  'solar_lighting',
  'smart_lighting',
] as const

const APPLIANCE_SUBCATEGORIES = [
  'kitchen_appliance',
  'kitchen_appliance',
  'kitchen_appliance',
  'personal_care',
  'personal_care',
  'personal_care',
  'environment_appliance',
  'environment_appliance',
  'cleaning_appliance',
  'cleaning_appliance',
] as const

function buildSeedMerchantProfiles(): readonly SeedMerchantProfile[] {
  const profiles: SeedMerchantProfile[] = []

  LIGHTING_SUBCATEGORIES.forEach((subcat, idx) => {
    const seq = idx + 1
    profiles.push({
      index: seq,
      packCode: 'lighting',
      subcategoryCode: subcat,
      slug: `seed-light-${String(seq).padStart(2, '0')}`,
      companyName: `Synth Lighting Manufacturing ${seq} Ltd`,
      productLabel: `Luminaire Series L${seq}`,
      specKey: 'luminous_flux',
      specValue: 12000 + seq * 500,
      specUnit: 'lm',
      secondaryLocale: idx % 2 === 0 ? 'de' : 'es',
    })
  })

  APPLIANCE_SUBCATEGORIES.forEach((subcat, idx) => {
    const seq = idx + 1
    profiles.push({
      index: 10 + seq,
      packCode: 'appliance',
      subcategoryCode: subcat,
      slug: `seed-appl-${String(seq).padStart(2, '0')}`,
      companyName: `Synth Appliance Manufacturing ${seq} Ltd`,
      productLabel: `Home Appliance Series A${seq}`,
      specKey: 'rated_power',
      specValue: 600 + seq * 100,
      specUnit: 'W',
      secondaryLocale: idx % 2 === 0 ? 'de' : 'es',
    })
  })

  return profiles
}

function makeRichTextBlock(id: string, text: string): PageData['content'][number] {
  return {
    type: 'RichText',
    props: {
      id,
      _v: 1,
      content: {
        blocks: [{ type: 'p', children: [{ text }] }],
      },
      width: 'normal',
    },
  }
}

function buildMerchantSiteSpec(opts: {
  readonly profile: SeedMerchantProfile
  readonly themeId: string
  readonly phoneFactId: string
  readonly specFactId: string
  readonly heroAssetId: string
  readonly workshopAssetId: string
  readonly productIds: readonly string[]
}): { readonly site: SiteSpec; readonly knownIds: KnownIds } {
  const { profile, themeId, phoneFactId, specFactId, heroAssetId, workshopAssetId, productIds } = opts
  const baseSeed = profile.index * 100
  const pageIds = {
    home: deterministicUuid(baseSeed + 1),
    contact: deterministicUuid(baseSeed + 2),
    privacy: deterministicUuid(baseSeed + 3),
    terms: deterministicUuid(baseSeed + 4),
    notFound: deterministicUuid(baseSeed + 5),
  } as const
  const sec = profile.secondaryLocale

  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: themeId },
    defaultLocale: 'en',
    locales: ['en', sec],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', [sec]: 'Inicio' }, link: { kind: 'page', pageId: pageIds.home } },
        { label: { en: 'Contact', [sec]: 'Contacto' }, link: { kind: 'page', pageId: pageIds.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get a Quote', [sec]: 'Solicitar' } },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', [sec]: 'Empresa' },
          links: [{ label: { en: 'Contact', [sec]: 'Contacto' }, link: { kind: 'page', pageId: pageIds.contact } }],
        },
      ],
      legal: { privacyPageId: pageIds.privacy, termsPageId: pageIds.terms },
      copyright: { en: profile.companyName, [sec]: profile.companyName },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: `sales@${profile.slug}.example`,
      phone: factRef(phoneFactId),
    },
    seo: {
      titleTemplate: { en: `%s | ${profile.companyName}`, [sec]: `%s | ${profile.companyName}` },
      defaultDescription: {
        en: `${profile.companyName} OEM export manufacturer.`,
        [sec]: `${profile.companyName} fabricante OEM para exportacion.`,
      },
    },
    analytics: {},
  }

  const makeLocaleHome = (loc: 'en' | 'de' | 'es'): PageData => ({
    root: {
      props: {
        title: loc === 'en' ? `${profile.companyName} Home` : `${profile.companyName} Portal`,
        description: `${profile.productLabel} OEM manufacturing.`,
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: `hero-${loc}`,
          _v: 1,
          headline: `${profile.companyName}`,
          subheadline: `Direct OEM manufacturing for ${profile.productLabel}.`,
          media: {
            kind: 'image',
            image: { assetId: heroAssetId, alt: `${profile.productLabel} production facility` },
          },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: `stats-${loc}`,
          _v: 1,
          title: 'Verified Specification',
          items: [{ label: profile.specKey, value: factRef(specFactId), icon: 'factory' }],
        },
      },
      {
        type: 'Image',
        props: {
          id: `img-${loc}`,
          _v: 1,
          image: { assetId: workshopAssetId, alt: `${profile.companyName} assembly line` },
          aspect: '16:9',
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: `inq-home-${loc}`,
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          successMessage: 'Thank you. We will reply within one business day.',
          consentText: 'By submitting this form you agree to inquiry processing.',
        },
      },
    ],
  })

  const makeContactPage = (loc: 'en' | 'de' | 'es'): PageData => ({
    root: { props: { title: loc === 'en' ? 'Contact Us' : 'Contact', description: 'Factory sales desk.' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: `inq-contact-${loc}`,
          _v: 1,
          title: 'Contact Export Sales',
          extraFields: ['company', 'country'],
          submitLabel: 'Submit',
          successMessage: 'Inquiry received.',
          consentText: 'Your details are used only to respond to your inquiry.',
        },
      },
    ],
  })

  const pages: SitePageInput[] = [
    {
      id: pageIds.home,
      type: 'HOME',
      route: '/',
      document: { schemaVersion: 1, locales: { en: makeLocaleHome('en'), [sec]: makeLocaleHome(sec) } },
    },
    {
      id: pageIds.contact,
      type: 'CONTACT',
      route: '/contact',
      document: { schemaVersion: 1, locales: { en: makeContactPage('en'), [sec]: makeContactPage(sec) } },
    },
    {
      id: pageIds.privacy,
      type: 'PRIVACY',
      route: '/privacy',
      document: {
        schemaVersion: 1,
        locales: {
          en: { root: { props: { title: 'Privacy Policy' } }, content: [makeRichTextBlock('priv-en', 'Inquiry data is processed solely for B2B replies.')] },
          [sec]: { root: { props: { title: 'Privacidad' } }, content: [makeRichTextBlock(`priv-${sec}`, 'Los datos se usan solo para responder consultas.')] },
        },
      },
    },
    {
      id: pageIds.terms,
      type: 'TERMS',
      route: '/terms',
      document: {
        schemaVersion: 1,
        locales: {
          en: { root: { props: { title: 'Terms of Use' } }, content: [makeRichTextBlock('terms-en', 'All quotations require formal written confirmation.')] },
          [sec]: {
            root: { props: { title: 'Terminos' } },
            content: [makeRichTextBlock(`terms-${sec}`, 'Todas las cotizaciones requieren confirmacion escrita.')],
          },
        },
      },
    },
    {
      id: pageIds.notFound,
      type: 'NOT_FOUND',
      route: '/404',
      document: {
        schemaVersion: 1,
        locales: {
          en: { root: { props: { title: 'Not Found' } }, content: [makeRichTextBlock('nf-en', 'Page not found.')] },
          [sec]: { root: { props: { title: 'No encontrado' } }, content: [makeRichTextBlock(`nf-${sec}`, 'Pagina no encontrada.')] },
        },
      },
    },
  ]

  const knownIds: KnownIds = {
    productIds: new Set(productIds),
    assetIds: new Set([heroAssetId, workshopAssetId]),
    themeIds: new Set([themeId]),
  }

  return { site: { settings, pages }, knownIds }
}

/** 评估 20 家合成种子商户（灯饰 10 家覆盖 6 细分 + 小家电 10 家覆盖 4 细分）全链路就绪度、C6 质检与 C7 静态编译 + CWV 预算 */
export async function runSynthetic20MerchantBenchmark(): Promise<SyntheticMerchantEvalResult> {
  const { runtime, nowIso } = createDeterministicRuntime()
  const renderer = createStaticSiteRenderer()
  const profiles = buildSeedMerchantProfiles()

  let lightingCount = 0
  let applianceCount = 0
  let onboardingReadinessPassedCount = 0
  let staticCompileAndCwvPassedCount = 0
  let releaseQaPassedCount = 0

  for (const profile of profiles) {
    if (profile.packCode === 'lighting') lightingCount += 1
    else applianceCount += 1

    const { tenantId, ownerUserId, ownerCtx } = await registerMerchantTenant(runtime, {
      email: `${profile.slug}@example.com`,
      userId: `u-${profile.slug}`,
      tenantName: profile.companyName,
      tenantSlug: profile.slug,
      ip: `203.0.113.${10 + profile.index}`,
    })

    runtime.orchestration.startOrResumeOnboarding(ownerCtx, profile.packCode)

    await confirmFactRecord(runtime, {
      tenantId,
      userId: ownerUserId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: profile.companyName },
      confirmedAtIso: nowIso(),
    })

    const phoneFact = await confirmFactRecord(runtime, {
      tenantId,
      userId: ownerUserId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'contact_phone',
      value: { t: 'text', text: `+60-3-8000-${String(1000 + profile.index)}` },
      confirmedAtIso: nowIso(),
    })

    const primaryProdId = deterministicUuid(profile.index * 100 + 11)
    const specFact = await confirmFactRecord(runtime, {
      tenantId,
      userId: ownerUserId,
      subjectType: 'PRODUCT',
      subjectId: primaryProdId,
      attributeKey: profile.specKey,
      value: { t: 'number', n: profile.specValue, unit: profile.specUnit },
      confirmedAtIso: nowIso(),
    })

    const assetIds: string[] = []
    const productIds: string[] = []
    for (let k = 1; k <= 3; k += 1) {
      const prodId = deterministicUuid(profile.index * 100 + 10 + k)
      const shaHex = createHash('sha256').update(`${profile.slug}-asset-${k}`).digest('hex')
      const asset = runtime.catalogFacts.registerAsset({
        tenantId,
        sha256: shaHex,
        width: 1200,
        height: 900,
        origin: 'MERCHANT',
        hasThirdPartyWatermark: false,
      })
      runtime.catalogFacts.upsertProduct({
        tenantId,
        productId: prodId,
        modelCode: `${profile.slug.toUpperCase()}-M${k}`,
        categoryCode: profile.subcategoryCode,
        variants: [{ sku: `${profile.slug.toUpperCase()}-SKU${k}`, attributes: {} }],
        primaryAssetId: asset.id,
      })
      assetIds.push(asset.id)
      productIds.push(prodId)
    }

    const readiness = await runtime.orchestration.checkMinimumReadiness(tenantId)
    if (readiness.ready && readiness.qualifiedProductCount >= 3) {
      onboardingReadinessPassedCount += 1
    }

    const subdomain = runtime.siteEngine.allocatePlatformSubdomain(tenantId, profile.slug)
    const themeIndustry = profile.packCode === 'lighting' ? 'lighting' : 'small_appliance'
    const industryThemes = renderer.getThemesForIndustry(themeIndustry)
    const chosenTheme = industryThemes[profile.index % industryThemes.length] ?? industryThemes[0]
    if (!chosenTheme) {
      throw new Error(`missing builtin theme for ${themeIndustry}`)
    }

    const heroAssetId = assetIds[0] ?? ''
    const workshopAssetId = assetIds[1] ?? heroAssetId
    const { site, knownIds } = buildMerchantSiteSpec({
      profile,
      themeId: chosenTheme.id,
      phoneFactId: phoneFact.id,
      specFactId: specFact.id,
      heroAssetId,
      workshopAssetId,
      productIds,
    })

    const rawFactsMap = await runtime.catalogFacts.readerForTenant(tenantId).getMany([phoneFact.id, specFact.id])
    const resolvableFacts = toResolvableFactMap(rawFactsMap)

    const qaReport = runSiteReleaseQa({
      today: BENCHMARK_TODAY,
      site: { settings: site.settings, pages: site.pages },
      blockRegistry: renderer.fullBlockRegistry,
      knownIds,
      facts: resolvableFacts,
      allowedDomains: [subdomain],
      acceptedLegalDocs: new Set(REQUIRED_LEGAL_DOCS),
      formDeliveryProbeOk: true,
      assets: new Map([
        [heroAssetId, { id: heroAssetId, exists: true, bytes: 120_000, altText: 'Production line', publishable: true }],
        [workshopAssetId, { id: workshopAssetId, exists: true, bytes: 110_000, altText: 'Assembly line', publishable: true }],
      ]),
      industry: {
        registry: runtime.industryRegistry,
        packCode: profile.packCode,
        subcategoryCode: profile.subcategoryCode,
      },
    })
    if (qaReport.passed && qaReport.blockers.length === 0) {
      releaseQaPassedCount += 1
    }

    const confirmedFacts = new Map<string, FactRecord>(rawFactsMap)
    const renderAssets = new Map<string, RenderAssetMeta>([
      [
        heroAssetId,
        {
          id: heroAssetId,
          publicPath: `/media/${profile.slug}-hero.webp`,
          width: 1200,
          height: 900,
          altText: `${profile.productLabel} production facility`,
          contentSha256: createHash('sha256').update(`${profile.slug}-hero`).digest('hex'),
        },
      ],
      [
        workshopAssetId,
        {
          id: workshopAssetId,
          publicPath: `/media/${profile.slug}-workshop.webp`,
          width: 1200,
          height: 900,
          altText: `${profile.companyName} assembly line`,
          contentSha256: createHash('sha256').update(`${profile.slug}-workshop`).digest('hex'),
        },
      ],
    ])

    const compiled = renderer.compileStaticSiteRelease({
      tenantId,
      releaseId: `rel-seed-${profile.index}`,
      baseUrl: `https://${subdomain}`,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      today: BENCHMARK_TODAY,
      site,
      theme: chosenTheme,
      confirmedFacts,
      assets: renderAssets,
    })
    const perfAudit = renderer.auditCompiledReleasePerformance(compiled)
    if (compiled.searchDocumentsCount > 0 && perfAudit.withinBudget && perfAudit.thirdPartyScriptCount === 0) {
      staticCompileAndCwvPassedCount += 1
    }
  }

  const allPassed =
    profiles.length === 20 &&
    lightingCount === 10 &&
    applianceCount === 10 &&
    onboardingReadinessPassedCount === 20 &&
    staticCompileAndCwvPassedCount === 20 &&
    releaseQaPassedCount === 20

  return {
    totalMerchants: 20,
    lightingCount: 10,
    applianceCount: 10,
    onboardingReadinessPassedCount,
    staticCompileAndCwvPassedCount,
    releaseQaPassedCount,
    allPassed,
  }
}
