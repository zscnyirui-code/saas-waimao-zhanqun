// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-PRODUCT-GRID：首页手选商品网格（ProductGrid manual 模式，C1-06、R-028）验收测试。
// 覆盖：手选顺序与数量上限、仅展示同版已发布且允许公开的商品（缺项不补其他款）、
// 换选后卡片与详情链接及增量编译一致、开启询盘按钮且有表单时链接可达（关闭或无表单时不显示）、保留目录与表单。

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const LOCALES = ['en', 'zh-CN'] as const
type TestLocale = (typeof LOCALES)[number]

const UNKNOWN_PRODUCT_ID = 'c7000000-0000-4000-8000-000000009999'

interface RegisteredLamp {
  readonly id: string
  readonly pageId: string
  readonly sku: string
  readonly slug: string
  readonly watts: number
  readonly factId: string
  readonly assetId: string
  readonly nameEn: string
  readonly nameZh: string
  readonly publicPublished: boolean
  readonly publicVisible: boolean
}

function buildDetailPage(lamp: RegisteredLamp): CompileInput['site']['pages'][number] {
  const mkLocale = (locale: TestLocale) => {
    const isZh = locale === 'zh-CN'
    const title = isZh ? lamp.nameZh : lamp.nameEn
    return {
      root: { props: { title, description: `${title} (${lamp.sku})` } },
      content: [
        {
          type: 'Hero',
          props: {
            id: `hero-${lamp.slug}`,
            _v: 1,
            headline: title,
            media: { kind: 'image', image: { assetId: lamp.assetId, alt: title } },
            align: 'start',
          },
        },
        {
          type: 'SpecTable',
          props: {
            id: `spec-${lamp.slug}`,
            _v: 1,
            title: isZh ? '技术规格' : 'Specifications',
            striped: true,
            source: {
              kind: 'rows',
              rows: [{ label: isZh ? '额定功率' : 'Rated power', value: { $fact: lamp.factId } }],
            },
          },
        },
      ],
    }
  }

  return {
    id: lamp.pageId,
    type: 'CUSTOM',
    route: `/products/${lamp.slug}`,
    document: {
      schemaVersion: 1,
      locales: {
        en: mkLocale('en'),
        'zh-CN': mkLocale('zh-CN'),
      },
    },
  }
}

function buildHomePageWithManualGrid(options: {
  readonly productIds: readonly string[]
  readonly limit: number
  readonly columns?: 2 | 3 | 4
  readonly showInquiryButton: boolean
  readonly includeHomeInquiryForm: boolean
}): CompileInput['site']['pages'][number]['document'] {
  const mkLocale = (locale: TestLocale) => {
    const isZh = locale === 'zh-CN'
    const content: Record<string, unknown>[] = [
      {
        type: 'Hero',
        props: {
          id: 'home-hero',
          _v: 1,
          headline: isZh ? '商用工程照明精选' : 'Featured Commercial Luminaires',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'ProductGrid',
        props: {
          id: 'home-featured-grid',
          _v: 1,
          title: isZh ? '主推灯具' : 'Featured Products',
          source: { kind: 'manual', productIds: [...options.productIds] },
          limit: options.limit,
          columns: options.columns ?? 3,
          showInquiryButton: options.showInquiryButton,
        },
      },
    ]
    if (options.includeHomeInquiryForm) {
      content.push({
        type: 'InquiryForm',
        props: {
          id: 'home-inquiry-form',
          _v: 1,
          title: isZh ? '首页快速询价' : 'Quick Project Inquiry',
          extraFields: ['company'],
          submitLabel: isZh ? '发送询盘' : 'Send inquiry',
          successMessage: isZh ? '感谢您的询盘。' : 'Thank you for your inquiry.',
          consentText: isZh ? '同意处理我的联系方式以回复报价。' : 'I agree to the processing of my details for quotation.',
        },
      })
    }
    return {
      root: {
        props: {
          title: isZh ? '首页' : 'Home',
          description: isZh ? '外贸工程照明制造商' : 'Commercial LED lighting manufacturer',
        },
      },
      content,
    }
  }

  return {
    schemaVersion: 1,
    locales: {
      en: mkLocale('en'),
      'zh-CN': mkLocale('zh-CN'),
    },
  }
}

interface ParsedNode {
  querySelector(selector: string): ParsedNode | null
  querySelectorAll(selector: string): Iterable<ParsedNode> & ArrayLike<ParsedNode>
  getAttribute(name: string): string | null
  readonly textContent: string | null
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): ParsedNode } }

function parseDoc(html: string): ParsedNode {
  return new DOMParser().parseFromString(html, 'text/html')
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C7-PRODUCT-GRID 首页手选商品网格（ProductGrid manual 模式）', () => {
  async function createFixture() {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Unexpected external network request')
      }),
    )

    const now = () => new Date('2026-12-14T08:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const { adapters, catalogFacts, siteEngine, tenancy } = runtime
    const otp = await tenancy.requestLoginOtp({ ip: '192.0.2.88', email: 'owner@grid-lighting.test' })
    const { owner, tenant } = await tenancy.registerWithOtp({
      ip: '192.0.2.88',
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'grid-owner',
      tenantName: 'Grid Lighting',
      tenantSlug: 'grid-lighting',
      idempotencyKey: 'register-grid-lighting',
    })
    const tenantId = tenant.id
    const actor = { type: 'USER' as const, id: owner.userId }
    const host = siteEngine.allocatePlatformSubdomain(tenantId, 'grid-lighting')
    const baseUrl = `https://${host}`
    const renderer = createStaticSiteRenderer()
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })

    const assets = new Map<string, RenderAssetMeta>()
    const specs = [
      { idx: 1, sku: 'HB-100', slug: 'hb-100', watts: 100, en: 'High Bay HB-100', zh: '工矿灯 HB-100', pub: true, vis: true },
      { idx: 2, sku: 'HB-150', slug: 'hb-150', watts: 150, en: 'High Bay HB-150', zh: '工矿灯 HB-150', pub: true, vis: true },
      { idx: 3, sku: 'HB-200', slug: 'hb-200', watts: 200, en: 'High Bay HB-200', zh: '工矿灯 HB-200', pub: true, vis: true },
      { idx: 4, sku: 'HB-DRAFT', slug: 'hb-draft', watts: 60, en: 'Draft Bay HB-DRAFT', zh: '草稿灯 HB-DRAFT', pub: false, vis: true },
      { idx: 5, sku: 'HB-PRIV', slug: 'hb-priv', watts: 80, en: 'Private Bay HB-PRIV', zh: '未公开灯 HB-PRIV', pub: false, vis: false },
    ] as const

    const lamps: RegisteredLamp[] = []
    const factIds: string[] = []
    for (const s of specs) {
      const prod = catalogFacts.upsertProduct({
        tenantId,
        modelCode: s.sku,
        categoryCode: 'lighting',
        variants: [],
      })
      const media = catalogFacts.registerAsset({
        tenantId,
        origin: 'MERCHANT',
        sha256: String(s.idx).repeat(64),
        width: 1200,
        height: 900,
        hasThirdPartyWatermark: false,
      })
      assets.set(media.id, {
        id: media.id,
        publicPath: `/assets/${s.slug}.webp`,
        width: 1200,
        height: 900,
        altText: s.en,
        contentSha256: media.sha256,
      })
      const candidate = await catalogFacts.createCandidateFact({
        tenantId,
        actor,
        subjectType: 'PRODUCT',
        subjectId: prod.id,
        attributeKey: 'wattage',
        sourceKind: 'MERCHANT_INPUT',
        value: { t: 'number', n: s.watts, unit: 'W' },
      })
      const { confirmed } = await catalogFacts.confirmFact({
        tenantId,
        actor,
        factId: candidate.id,
        confirmedAtIso: now().toISOString(),
      })
      factIds.push(confirmed.id)
      lamps.push({
        id: prod.id,
        pageId: `c7000000-0000-4000-8000-00000000080${s.idx}`,
        sku: s.sku,
        slug: s.slug,
        watts: s.watts,
        factId: confirmed.id,
        assetId: media.id,
        nameEn: s.en,
        nameZh: s.zh,
        publicPublished: s.pub,
        publicVisible: s.vis,
      })
    }

    const confirmedFacts = await catalogFacts.readerForTenant(tenantId).getMany(factIds)
    const [hb100, hb150, hb200, hbDraft, hbPrivate] = lamps as [RegisteredLamp, RegisteredLamp, RegisteredLamp, RegisteredLamp, RegisteredLamp]
    const publicLamps = [hb100, hb150, hb200]

    function makeCompileInput(params: {
      readonly releaseId: string
      readonly productIds: readonly string[]
      readonly limit: number
      readonly showInquiryButton: boolean
      readonly includeHomeInquiryForm?: boolean
      readonly includeContactInquiryForm?: boolean
      readonly enableHeaderInquiryButton?: boolean
    }): CompileInput {
      const demo = buildDemoCompileInput()
      const includeHomeForm = params.includeHomeInquiryForm ?? false
      const includeContactForm = params.includeContactInquiryForm ?? true
      const enableHeaderBtn = params.enableHeaderInquiryButton ?? !(includeContactForm || includeHomeForm)

      const basePages = demo.site.pages.map((p) => {
        if (p.type === 'HOME') {
          return {
            ...p,
            document: buildHomePageWithManualGrid({
              productIds: params.productIds,
              limit: params.limit,
              showInquiryButton: params.showInquiryButton,
              includeHomeInquiryForm: includeHomeForm,
            }),
          }
        }
        if (p.type === 'CONTACT' && !includeContactForm) {
          return {
            ...p,
            document: {
              schemaVersion: 1,
              locales: {
                en: {
                  root: { props: { title: 'Contact Office' } },
                  content: [
                    {
                      type: 'RichText',
                      props: {
                        id: 'contact-plain-note',
                        _v: 1,
                        width: 'normal',
                        content: { blocks: [{ type: 'p', children: [{ text: 'Email export@demo.example for assistance.' }] }] },
                      },
                    },
                  ],
                },
                'zh-CN': {
                  root: { props: { title: '联系办事处' } },
                  content: [
                    {
                      type: 'RichText',
                      props: {
                        id: 'contact-plain-note',
                        _v: 1,
                        width: 'normal',
                        content: { blocks: [{ type: 'p', children: [{ text: '请发送邮件至 export@demo.example。' }] }] },
                      },
                    },
                  ],
                },
              },
            },
          }
        }
        return p
      })

      const detailPages = publicLamps.map((lamp) => buildDetailPage(lamp))
      const catalogProducts = publicLamps.map((lamp) => ({
        id: lamp.id,
        sku: lamp.sku,
        name: lamp.nameEn,
        categoryPath: ['Lighting', 'High Bay'],
        powerLabel: `${lamp.watts} W`,
        certifications: ['CE'],
        moqLabel: 'MOQ 50 pcs',
        detailHref: `/products/${lamp.slug}`,
      }))

      return {
        ...demo,
        tenantId,
        releaseId: params.releaseId,
        baseUrl,
        today: '2026-12-14',
        trustLevel: 'T1',
        confirmedFacts,
        assets,
        site: {
          settings: {
            ...demo.site.settings,
            header: {
              ...demo.site.settings.header,
              inquiryButton: enableHeaderBtn ? { enabled: true, label: { en: 'Inquire now', 'zh-CN': '立即询盘' } } : { enabled: false, label: {} },
            },
          },
          pages: [...basePages, ...detailPages],
        },
        products: lamps.map((lamp) => ({
          id: lamp.id,
          sku: lamp.sku,
          name: { en: lamp.nameEn, 'zh-CN': lamp.nameZh },
          summary: { en: `${lamp.watts} W · MOQ 50 pcs`, 'zh-CN': `${lamp.watts} W · 起订 50 件` },
          image: { assetId: lamp.assetId, alt: { en: lamp.nameEn, 'zh-CN': lamp.nameZh } },
          detailHref: `/products/${lamp.slug}`,
          status: lamp.publicPublished ? ('ACTIVE' as const) : ('DRAFT' as const),
          publicVisible: lamp.publicVisible,
        })),
        buyerPages: {
          catalog: {
            categories: [{ id: 'lighting', name: 'Lighting', count: publicLamps.length }],
            products: catalogProducts,
            certificationFilters: ['CE'],
          },
        },
      }
    }

    async function fetchHtml(pathname: string, expectedStatus = 200): Promise<{ html: string; doc: ParsedNode }> {
      const res = await worker.fetch(new Request(new URL(pathname, baseUrl)))
      expect(res.status, pathname).toBe(expectedStatus)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      return { html, doc: parseDoc(html) }
    }

    return {
      adapters,
      siteEngine,
      renderer,
      worker,
      tenantId,
      host,
      baseUrl,
      hb100,
      hb150,
      hb200,
      hbDraft,
      hbPrivate,
      makeCompileInput,
      fetchHtml,
    }
  }

  it('按手选顺序与数量上限仅展示同版已发布且允许公开的商品，缺项绝不补其他公开款，同时保留同版公开目录页', async () => {
    const fx = await createFixture()

    // 1. 手选 [HB-200, HB-DRAFT, HB-100, HB-PRIV, HB-150] 且 limit=2：
    // 跳过草稿与未公开款，严格按手选顺序展示 [HB-200, HB-100]，不因目录顺序变成 [HB-100, HB-150]，也不超出上限展示 HB-150
    const relCap = fx.makeCompileInput({
      releaseId: 'rel-grid-order-limit',
      productIds: [fx.hb200.id, fx.hbDraft.id, fx.hb100.id, fx.hbPrivate.id, fx.hb150.id],
      limit: 2,
      showInquiryButton: true,
    })
    const compiledCap = fx.renderer.compileStaticSiteRelease(relCap)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: relCap.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: compiledCap.files,
    })

    for (const locale of LOCALES) {
      const homePath = locale === 'en' ? '/' : '/zh-CN'
      const { doc } = await fx.fetchHtml(homePath)
      const grid = doc.querySelector('#home-featured-grid')
      expect(grid).not.toBeNull()
      const cards = [...(grid?.querySelectorAll('article.card') ?? [])]
      expect(cards).toHaveLength(2)

      const headings = cards.map((card) => card.querySelector('h3')?.textContent?.trim())
      expect(headings).toEqual(locale === 'en' ? [fx.hb200.nameEn, fx.hb100.nameEn] : [fx.hb200.nameZh, fx.hb100.nameZh])
      expect(grid?.textContent).not.toContain(fx.hbDraft.sku)
      expect(grid?.textContent).not.toContain(fx.hbPrivate.sku)
      expect(grid?.textContent).not.toContain(fx.hb150.sku)

      // 同版公开目录 /products 仍保留全部 3 款公开上架商品，不混入草稿或未公开款
      const catalogPath = locale === 'en' ? '/products' : '/zh-CN/products'
      const catalogPage = await fx.fetchHtml(catalogPath)
      const catalogCards = [...catalogPage.doc.querySelectorAll('[data-catalog-card]')]
      expect(catalogCards).toHaveLength(3)
      expect(catalogPage.html).not.toContain(fx.hbDraft.sku)
      expect(catalogPage.html).not.toContain(fx.hbPrivate.sku)
    }

    // 2. 手选 [HB-DRAFT, HB-150, HB-PRIV, UNKNOWN_PRODUCT_ID] 且 limit=3：
    // 仅有 HB-150 属于同版已发布公开商品，必须只渲染 1 张卡片，绝不拿同版目录里的 HB-100 / HB-200 补位
    const relNoBackfill = fx.makeCompileInput({
      releaseId: 'rel-grid-no-backfill',
      productIds: [fx.hbDraft.id, fx.hb150.id, fx.hbPrivate.id, UNKNOWN_PRODUCT_ID],
      limit: 3,
      showInquiryButton: false,
    })
    const compiledNoBackfill = fx.renderer.compileStaticSiteRelease(relNoBackfill)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: relNoBackfill.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: compiledNoBackfill.files,
    })

    const enNoBackfill = await fx.fetchHtml('/')
    const sparseCards = [...enNoBackfill.doc.querySelectorAll('#home-featured-grid article.card')]
    expect(sparseCards).toHaveLength(1)
    expect(sparseCards[0]?.querySelector('h3')?.textContent?.trim()).toBe(fx.hb150.nameEn)
    expect(enNoBackfill.doc.querySelector('#home-featured-grid')?.textContent).not.toContain(fx.hb100.sku)
    expect(enNoBackfill.doc.querySelector('#home-featured-grid')?.textContent).not.toContain(fx.hb200.sku)
  })

  it('仅传入同版公开目录（buyerPages.catalog）时同样能按手选顺序解析卡片并校验同版详情页可达', async () => {
    const fx = await createFixture()
    const baseInput = fx.makeCompileInput({
      releaseId: 'rel-catalog-only-source',
      productIds: [fx.hb150.id, fx.hbDraft.id, fx.hb100.id],
      limit: 3,
      showInquiryButton: true,
    })
    const { products: _omitExplicitProducts, ...catalogOnlyInput } = baseInput
    const compiled = fx.renderer.compileStaticSiteRelease(catalogOnlyInput)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: catalogOnlyInput.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: compiled.files,
    })

    const { doc } = await fx.fetchHtml('/zh-CN')
    const cards = [...doc.querySelectorAll('#home-featured-grid article.card')]
    expect(cards).toHaveLength(2)
    const detailHrefs = cards.map((c) => c.querySelector('a[href*="/products/"]')?.getAttribute('href'))
    expect(detailHrefs).toEqual(['/zh-CN/products/hb-150', '/zh-CN/products/hb-100'])
  })

  it('换选商品后卡片、双语详情链接与增量编译产物准确更新，点击详情链接直达对应型号已确认参数', async () => {
    const fx = await createFixture()

    const v1Input = fx.makeCompileInput({
      releaseId: 'rel-swap-v1',
      productIds: [fx.hb100.id, fx.hb200.id],
      limit: 3,
      showInquiryButton: true,
    })
    const v1Artifact = fx.renderer.compileStaticSiteRelease(v1Input)

    // 换选为 [HB-150, HB-200]，移除 HB-100
    const v2Input = fx.makeCompileInput({
      releaseId: 'rel-swap-v2',
      productIds: [fx.hb150.id, fx.hb200.id],
      limit: 3,
      showInquiryButton: true,
    })
    const incremental = compileIncrementalSiteRelease(v1Artifact, v1Input, v2Input, fx.renderer.fullBlockRegistry)
    const fullV2 = fx.renderer.compileStaticSiteRelease(v2Input)
    expect(incremental.artifact).toEqual(fullV2)

    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: v2Input.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: incremental.artifact.files,
    })

    for (const locale of LOCALES) {
      const prefix = locale === 'en' ? '' : '/zh-CN'
      const { doc } = await fx.fetchHtml(prefix || '/')
      const cards = [...doc.querySelectorAll('#home-featured-grid article.card')]
      expect(cards).toHaveLength(2)

      const expectedLamps = [fx.hb150, fx.hb200]
      for (const [index, expected] of expectedLamps.entries()) {
        const card = cards[index]
        expect(card).toBeDefined()
        const expectedTitle = locale === 'en' ? expected.nameEn : expected.nameZh
        expect(card?.querySelector('h3')?.textContent?.trim()).toBe(expectedTitle)

        const img = card?.querySelector('img.card-img')
        expect(img?.getAttribute('src')).toBe(`/assets/${expected.slug}.webp`)
        expect(img?.getAttribute('width')).toBe('1200')
        expect(img?.getAttribute('height')).toBe('900')

        const detailLinks = [...(card?.querySelectorAll('a') ?? [])].filter((a) => (a.getAttribute('href') ?? '').includes('/products/'))
        expect(detailLinks).toHaveLength(1)
        const detailHref = detailLinks[0]?.getAttribute('href') ?? ''
        expect(detailHref).toBe(`${prefix}/products/${expected.slug}`)

        const detailPage = await fx.fetchHtml(detailHref)
        expect(detailPage.doc.querySelector('h1')?.textContent?.trim()).toBe(expectedTitle)
        expect(detailPage.html).toContain(`${expected.watts} W`)
        expect(detailPage.html).not.toContain(`${fx.hb100.watts} W`)
      }
    }
  })

  it('开启询盘按钮且有表单时链接可达（同页锚点或联系页表单），关闭或全站无表单时不显示失效按钮（C1-06、R-028）', async () => {
    const fx = await createFixture()

    // 场景 A：首页无表单、联系页有表单，开启 showInquiryButton -> 指向同语言联系页 #inquiry 且表单真实可达
    const crossPageFormInput = fx.makeCompileInput({
      releaseId: 'rel-inq-contact',
      productIds: [fx.hb100.id, fx.hb150.id],
      limit: 2,
      showInquiryButton: true,
      includeHomeInquiryForm: false,
      includeContactInquiryForm: true,
      enableHeaderInquiryButton: false,
    })
    const crossPageArtifact = fx.renderer.compileStaticSiteRelease(crossPageFormInput)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: crossPageFormInput.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: crossPageArtifact.files,
    })

    for (const locale of LOCALES) {
      const prefix = locale === 'en' ? '' : '/zh-CN'
      const home = await fx.fetchHtml(prefix || '/')
      const cards = [...home.doc.querySelectorAll('#home-featured-grid article.card')]
      expect(cards).toHaveLength(2)
      for (const card of cards) {
        const inqLinks = [...card.querySelectorAll('a')].filter((a) => (a.getAttribute('href') ?? '').includes('#inquiry'))
        expect(inqLinks).toHaveLength(1)
        const href = inqLinks[0]?.getAttribute('href') ?? ''
        expect(href).toBe(`${prefix}/contact#inquiry`)

        const targetUrl = new URL(href, fx.baseUrl)
        const contactPage = await fx.fetchHtml(targetUrl.pathname)
        const anchorSection = contactPage.doc.querySelector('#inquiry')
        expect(anchorSection).not.toBeNull()
        expect(anchorSection?.querySelector('form[data-inquiry-form="true"]')?.getAttribute('action')).toBe('/_api/inquiry')
      }
    }

    // 场景 B：首页自身含 InquiryForm，开启 showInquiryButton -> 直接指向同页 #inquiry 锚点
    const samePageFormInput = fx.makeCompileInput({
      releaseId: 'rel-inq-same-page',
      productIds: [fx.hb100.id],
      limit: 2,
      showInquiryButton: true,
      includeHomeInquiryForm: true,
      includeContactInquiryForm: true,
    })
    const samePageArtifact = fx.renderer.compileStaticSiteRelease(samePageFormInput)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: samePageFormInput.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: samePageArtifact.files,
    })
    const samePageHome = await fx.fetchHtml('/')
    expect(samePageHome.doc.querySelector('#inquiry form[data-inquiry-form="true"]')).not.toBeNull()
    const samePageInqLinks = [...samePageHome.doc.querySelectorAll('#home-featured-grid article.card a')].filter((a) => a.getAttribute('href') === '#inquiry')
    expect(samePageInqLinks).toHaveLength(1)

    // 场景 C：showInquiryButton=false -> 即使同页与联系页都有表单，卡片上也不显示询盘按钮
    const disabledBtnInput = fx.makeCompileInput({
      releaseId: 'rel-inq-disabled',
      productIds: [fx.hb100.id, fx.hb150.id],
      limit: 2,
      showInquiryButton: false,
      includeHomeInquiryForm: true,
      includeContactInquiryForm: true,
    })
    const disabledArtifact = fx.renderer.compileStaticSiteRelease(disabledBtnInput)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: disabledBtnInput.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: disabledArtifact.files,
    })
    const disabledHome = await fx.fetchHtml('/')
    const disabledCards = [...disabledHome.doc.querySelectorAll('#home-featured-grid article.card')]
    expect(disabledCards).toHaveLength(2)
    for (const card of disabledCards) {
      const allLinks = [...card.querySelectorAll('a')]
      expect(allLinks).toHaveLength(1)
      expect(allLinks[0]?.getAttribute('href')).toMatch(/^\/products\//)
    }

    // 场景 D：showInquiryButton=true 但全站任何页面都没有询盘表单 -> 不渲染指向不存在锚点的失效询盘链接
    const noFormAnywhereInput = fx.makeCompileInput({
      releaseId: 'rel-inq-no-form',
      productIds: [fx.hb100.id],
      limit: 2,
      showInquiryButton: true,
      includeHomeInquiryForm: false,
      includeContactInquiryForm: false,
      enableHeaderInquiryButton: true,
    })
    const noFormArtifact = fx.renderer.compileStaticSiteRelease(noFormAnywhereInput)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: noFormAnywhereInput.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: noFormArtifact.files,
    })
    const noFormHome = await fx.fetchHtml('/')
    const noFormCards = [...noFormHome.doc.querySelectorAll('#home-featured-grid article.card')]
    expect(noFormCards).toHaveLength(1)
    const noFormInqLinks = [...(noFormCards[0]?.querySelectorAll('a') ?? [])].filter((a) => (a.getAttribute('href') ?? '').includes('#inquiry'))
    expect(noFormInqLinks).toHaveLength(0)
  })
})
