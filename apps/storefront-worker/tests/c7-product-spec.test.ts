// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-PRODUCT-SPEC：SpecTable 的 product 模式验收测试。
// 覆盖：仅展示所选商品当前有效、已确认且明确允许公开的规格并按语言格式化；
// 不混入他款、企业事实或内部事实；无可展示项时跳过空表；
// 合成两款灯具从目录进入详情各见 24 W、48 W；单款更正后增量编译与全量编译逐字节一致且另一款不重编不变；保留 rows 绑定与样式。

import type { FactRecord, SiteLocale } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

type SitePageEntry = CompileInput['site']['pages'][number]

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

const LOCALES = ['en', 'zh-CN', 'de'] as const

function clonePagesForLocales(pages: readonly SitePageEntry[]): SitePageEntry[] {
  return pages.map((page) => {
    const doc = page.document as { schemaVersion: number; locales: Record<string, unknown> }
    const enSeed = doc.locales.en
    return {
      ...page,
      document: {
        schemaVersion: doc.schemaVersion,
        locales: {
          ...doc.locales,
          de: doc.locales.de ?? enSeed,
        },
      },
    }
  })
}

function readSpecRows(doc: ParsedNode, blockSelector = '.block-spec-table'): Array<[string, string]> {
  const section = doc.querySelector(blockSelector)
  if (!section) return []
  return [...section.querySelectorAll('tbody tr')].map((tr) => [
    (tr.querySelector('th[scope="row"]')?.textContent ?? '').trim(),
    (tr.querySelector('td')?.textContent ?? '').trim(),
  ])
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C7-PRODUCT-SPEC 按商品绑定的规格表（SpecTable product 模式）', () => {
  async function setupFixture() {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Unexpected external network request')
      }),
    )

    const now = () => new Date('2026-12-14T09:00:00.000Z')
    const today = '2026-12-14'
    const runtime = createPlatformBackendRuntime({ now })
    const { catalogFacts, siteEngine, tenancy } = runtime

    const otp = await tenancy.requestLoginOtp({ ip: '192.0.2.91', email: 'owner@spec-lamps.test' })
    const { owner, tenant } = await tenancy.registerWithOtp({
      ip: '192.0.2.91',
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'spec-owner',
      tenantName: 'Spec Lamps',
      tenantSlug: 'spec-lamps',
      idempotencyKey: 'register-spec-lamps',
    })
    const tenantId = tenant.id
    const actor = { type: 'USER' as const, id: owner.userId }
    const host = siteEngine.allocatePlatformSubdomain(tenantId, 'spec-lamps')
    const baseUrl = `https://${host}`
    const renderer = createStaticSiteRenderer()
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })

    const lamp24 = catalogFacts.upsertProduct({ tenantId, modelCode: 'SL-24', categoryCode: 'lighting', variants: [] })
    const lamp48 = catalogFacts.upsertProduct({ tenantId, modelCode: 'SL-48', categoryCode: 'lighting', variants: [] })
    const lampEmpty = catalogFacts.upsertProduct({ tenantId, modelCode: 'SL-EMPTY', categoryCode: 'lighting', variants: [] })

    const allFactIds: string[] = []

    async function addFact(params: {
      readonly subjectType: FactRecord['subjectType']
      readonly subjectId: string | null
      readonly attributeKey: string
      readonly value: FactRecord['value']
      readonly confirm: boolean
      readonly validUntil?: string | null
      readonly confirmedAtIso?: string
    }) {
      const candidate = await catalogFacts.createCandidateFact({
        tenantId,
        actor,
        subjectType: params.subjectType,
        subjectId: params.subjectId,
        attributeKey: params.attributeKey,
        sourceKind: 'MERCHANT_INPUT',
        value: params.value,
        validUntil: params.validUntil ?? null,
      })
      allFactIds.push(candidate.id)
      if (!params.confirm) return candidate
      const { confirmed } = await catalogFacts.confirmFact({
        tenantId,
        actor,
        factId: candidate.id,
        confirmedAtIso: params.confirmedAtIso ?? now().toISOString(),
      })
      return confirmed
    }

    // 灯具 A：24 W、3600 lm、支持 OEM；外加未确认草稿 IP66、今日到期失效质保、内部成本/备注事实、企业级事实
    await addFact({ subjectType: 'PRODUCT', subjectId: lamp24.id, attributeKey: 'wattage', value: { t: 'number', n: 24, unit: 'W' }, confirm: true })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lamp24.id,
      attributeKey: 'luminous_flux',
      value: { t: 'number', n: 3600, unit: 'lm' },
      confirm: true,
    })
    await addFact({ subjectType: 'PRODUCT', subjectId: lamp24.id, attributeKey: 'oem_odm_supported', value: { t: 'boolean', b: true }, confirm: true })
    await addFact({ subjectType: 'PRODUCT', subjectId: lamp24.id, attributeKey: 'ip_rating', value: { t: 'text', text: 'IP66-DRAFT' }, confirm: false })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lamp24.id,
      attributeKey: 'warranty_months',
      value: { t: 'number', n: 60, unit: 'months' },
      confirm: true,
      validUntil: today, // B2-10：早前确认，至发布当天（today）到期后不可再对外使用
      confirmedAtIso: '2026-12-01T09:00:00.000Z',
    })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lamp24.id,
      attributeKey: 'cost_price',
      value: { t: 'text', text: 'USD 9.80 FOB INTERNAL' },
      confirm: true,
    })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lamp24.id,
      attributeKey: 'supplier_factory_code',
      value: { t: 'text', text: 'SUP-INTERNAL-77' },
      confirm: true,
    })
    const companyFact = await addFact({
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      value: { t: 'number', n: 320 },
      confirm: true,
    })

    // 灯具 B：48 W、7200 lm、不支持 OEM
    await addFact({ subjectType: 'PRODUCT', subjectId: lamp48.id, attributeKey: 'wattage', value: { t: 'number', n: 48, unit: 'W' }, confirm: true })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lamp48.id,
      attributeKey: 'luminous_flux',
      value: { t: 'number', n: 7200, unit: 'lm' },
      confirm: true,
    })
    await addFact({ subjectType: 'PRODUCT', subjectId: lamp48.id, attributeKey: 'oem_odm_supported', value: { t: 'boolean', b: false }, confirm: true })

    // 灯具 C：仅有未确认草稿和内部备注，无任何可公开展示规格
    await addFact({ subjectType: 'PRODUCT', subjectId: lampEmpty.id, attributeKey: 'wattage', value: { t: 'number', n: 99, unit: 'W' }, confirm: false })
    await addFact({
      subjectType: 'PRODUCT',
      subjectId: lampEmpty.id,
      attributeKey: 'floor_price',
      value: { t: 'text', text: 'USD 14.00 FLOOR' },
      confirm: true,
    })

    const pageId24 = 'c7000000-0000-4000-8000-000000000924'
    const pageId48 = 'c7000000-0000-4000-8000-000000000948'
    const pageIdEmpty = 'c7000000-0000-4000-8000-000000000900'

    function buildProductDetailPage(pageId: string, slug: string, sku: string, productId: string, includeRowsControl = false): SitePageEntry {
      const mkLocale = (loc: SiteLocale) => {
        const isZh = loc === 'zh-CN'
        const blocks: Record<string, unknown>[] = [
          {
            type: 'Hero',
            props: {
              id: `hero-${slug}`,
              _v: 1,
              headline: `Linear Light ${sku}`,
              media: { kind: 'none' },
              align: 'start',
            },
          },
          {
            type: 'SpecTable',
            props: {
              id: `product-spec-${slug}`,
              _v: 1,
              title: isZh ? '产品规格参数' : 'Product Specifications',
              striped: true,
              source: { kind: 'product', productId },
            },
          },
        ]
        if (includeRowsControl) {
          blocks.push({
            type: 'SpecTable',
            props: {
              id: `manual-rows-${slug}`,
              _v: 1,
              title: isZh ? '企业核验摘要' : 'Company Summary',
              striped: false,
              source: {
                kind: 'rows',
                rows: [{ label: isZh ? '员工规模' : 'Employees', value: { $fact: companyFact.id } }],
              },
            },
          })
        }
        return {
          root: { props: { title: `Linear Light ${sku}` } },
          content: blocks,
        }
      }

      return {
        id: pageId,
        type: 'CUSTOM',
        route: `/products/${slug}`,
        document: {
          schemaVersion: 1,
          locales: {
            en: mkLocale('en'),
            'zh-CN': mkLocale('zh-CN'),
            de: mkLocale('de'),
          },
        },
      }
    }

    async function buildInput(releaseId: string, extraFacts: readonly FactRecord[] = []): Promise<CompileInput> {
      const demo = buildDemoCompileInput()
      const readerMap = await catalogFacts.readerForTenant(tenantId).getMany(allFactIds)
      const mergedFacts = new Map<string, FactRecord>(readerMap)
      for (const f of extraFacts) {
        mergedFacts.set(f.id, f)
      }

      const localizedLabel = (enText: string, zhText: string, deText: string) => ({
        en: enText,
        'zh-CN': zhText,
        de: deText,
      })

      const basePages = clonePagesForLocales(demo.site.pages)
      const homeId = basePages.find((p) => p.type === 'HOME')?.id ?? ''
      const contactId = basePages.find((p) => p.type === 'CONTACT')?.id ?? ''

      const detailPages: SitePageEntry[] = [
        buildProductDetailPage(pageId24, 'sl-24', 'SL-24', lamp24.id, true),
        buildProductDetailPage(pageId48, 'sl-48', 'SL-48', lamp48.id, false),
        buildProductDetailPage(pageIdEmpty, 'sl-empty', 'SL-EMPTY', lampEmpty.id, false),
      ]

      return {
        ...demo,
        tenantId,
        releaseId,
        baseUrl,
        today,
        trustLevel: 'T1',
        confirmedFacts: mergedFacts,
        site: {
          pages: [...basePages, ...detailPages],
          settings: {
            ...demo.site.settings,
            defaultLocale: 'en',
            locales: [...LOCALES],
            header: {
              ...demo.site.settings.header,
              nav: [
                { label: localizedLabel('Home', '首页', 'Startseite'), link: { kind: 'page', pageId: homeId } },
                { label: localizedLabel('Contact', '联系我们', 'Kontakt'), link: { kind: 'page', pageId: contactId } },
              ],
              inquiryButton: {
                enabled: true,
                label: localizedLabel('Inquire now', '立即询盘', 'Anfragen'),
              },
            },
            footer: {
              ...demo.site.settings.footer,
              copyright: localizedLabel('Spec Lamps Ltd.', '规格照明有限公司', 'Spec Lamps GmbH'),
            },
            seo: {
              ...demo.site.settings.seo,
              titleTemplate: localizedLabel('%s · Spec Lamps', '%s · 规格照明', '%s · Spec Lamps'),
              defaultDescription: localizedLabel('LED luminaires.', 'LED 灯具制造商。', 'LED-Leuchten.'),
            },
          },
        },
        buyerPages: {
          catalog: {
            categories: [{ id: 'lighting', name: 'Lighting', count: 2 }],
            products: [
              {
                id: lamp24.id,
                sku: 'SL-24',
                name: 'Linear Light SL-24',
                categoryPath: ['Lighting'],
                powerLabel: '24 W',
                certifications: ['CE'],
                moqLabel: 'MOQ 100 pcs',
                detailHref: '/products/sl-24',
              },
              {
                id: lamp48.id,
                sku: 'SL-48',
                name: 'Linear Light SL-48',
                categoryPath: ['Lighting'],
                powerLabel: '48 W',
                certifications: ['CE'],
                moqLabel: 'MOQ 100 pcs',
                detailHref: '/products/sl-48',
              },
            ],
          },
        },
      }
    }

    async function fetchDoc(pathname: string): Promise<{ html: string; doc: ParsedNode }> {
      const res = await worker.fetch(new Request(new URL(pathname, baseUrl)))
      expect(res.status, pathname).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      return { html, doc: parseDoc(html) }
    }

    return {
      tenantId,
      actor,
      now,
      catalogFacts,
      siteEngine,
      renderer,
      lamp24,
      lamp48,
      lampEmpty,
      pageId24,
      pageId48,
      pageIdEmpty,
      addFact,
      buildInput,
      fetchDoc,
    }
  }

  it('从同版商品目录进入两款灯具详情页各见 24 W 与 48 W，按语言格式化，不混入他款/草稿/过期/内部事实，无可展示项时跳过空表并保留 rows 绑定与样式', async () => {
    const fx = await setupFixture()
    // 额外注入一条在内存 Map 中显式标记 dataLevel: INTERNAL 的同商品已确认事实，验证失败关闭不外泄
    const internalRuntimeFact = {
      id: 'c7000000-0000-4000-8000-000000000991',
      subjectType: 'PRODUCT' as const,
      subjectId: fx.lamp24.id,
      attributeKey: 'material',
      value: { t: 'text' as const, text: 'INTERNAL-ALLOY-BATCH-X' },
      status: 'CONFIRMED' as const,
      riskLevel: 'LOW' as const,
      validUntil: null,
      dataLevel: 'INTERNAL',
    } as unknown as FactRecord

    const input = await fx.buildInput('rel-spec-v1', [internalRuntimeFact])
    const artifact = fx.renderer.compileStaticSiteRelease(input)
    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: input.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: artifact.files,
    })

    // 1. 从 /products 目录沿真实详情链接进入两款灯具详情页
    const catalog = await fx.fetchDoc('/products')
    const catalogHrefs = [...catalog.doc.querySelectorAll('[data-catalog-card] a[href*="/products/"]')].map((a) => a.getAttribute('href'))
    expect(catalogHrefs).toEqual(['/products/sl-24', '/products/sl-48'])

    const detail24En = await fx.fetchDoc(catalogHrefs[0] ?? '/products/sl-24')
    const rows24En = readSpecRows(detail24En.doc, '#product-spec-sl-24')
    expect(rows24En).toEqual([
      ['OEM / ODM Customization', 'Yes'],
      ['Rated Wattage', '24 W'],
      ['Luminous Flux', '3,600 lm'],
    ])
    expect(detail24En.doc.querySelector('#product-spec-sl-24 table.spec-table.is-striped')).not.toBeNull()
    // 不混入另一款 48 W、草稿 IP66、到期质保、内部成本/供应商代码/INTERNAL 材质
    expect(detail24En.html).not.toContain('48 W')
    expect(detail24En.html).not.toContain('7,200 lm')
    expect(detail24En.html).not.toContain('IP66-DRAFT')
    expect(detail24En.html).not.toContain('60 months')
    expect(detail24En.html).not.toContain('USD 9.80')
    expect(detail24En.html).not.toContain('SUP-INTERNAL-77')
    expect(detail24En.html).not.toContain('INTERNAL-ALLOY-BATCH-X')
    // 同页的 rows 模式绑定与非斑马纹样式原样保留
    expect(readSpecRows(detail24En.doc, '#manual-rows-sl-24')).toEqual([['Employees', '320']])
    expect(detail24En.doc.querySelector('#manual-rows-sl-24 table.spec-table')?.getAttribute('class')).toBe('spec-table')

    // 第二款灯具详情页仅见自身 48 W、7,200 lm、No，不混入 24 W
    const detail48En = await fx.fetchDoc(catalogHrefs[1] ?? '/products/sl-48')
    expect(readSpecRows(detail48En.doc, '#product-spec-sl-48')).toEqual([
      ['OEM / ODM Customization', 'No'],
      ['Rated Wattage', '48 W'],
      ['Luminous Flux', '7,200 lm'],
    ])
    expect(detail48En.html).not.toContain('24 W')
    expect(detail48En.html).not.toContain('3,600 lm')

    // 2. 中文与德文按各自语言格式化数值千分位与布尔值
    const detail24Zh = await fx.fetchDoc('/zh-CN/products/sl-24')
    expect(readSpecRows(detail24Zh.doc, '#product-spec-sl-24')).toEqual([
      ['支持 OEM / ODM 定制', '是'],
      ['额定功率', '24 W'],
      ['光通量', '3,600 lm'],
    ])
    const detail48De = await fx.fetchDoc('/de/products/sl-48')
    expect(readSpecRows(detail48De.doc, '#product-spec-sl-48')).toEqual([
      ['OEM / ODM Customization', 'Nein'],
      ['Rated Wattage', '48 W'],
      ['Luminous Flux', '7.200 lm'],
    ])

    // 3. 无任何可展示公开已确认规格的商品（SL-EMPTY）必须直接跳过空表，不留空 <table> 或 .block-spec-table
    const detailEmpty = await fx.fetchDoc('/products/sl-empty')
    expect(detailEmpty.doc.querySelector('h1')?.textContent?.trim()).toBe('Linear Light SL-EMPTY')
    expect(detailEmpty.doc.querySelector('.block-spec-table')).toBeNull()
    expect(detailEmpty.doc.querySelector('table')).toBeNull()
    expect(detailEmpty.html).not.toContain('99 W')
    expect(detailEmpty.html).not.toContain('USD 14.00')
  })

  it('单款商品规格更正后，增量编译仅重编受影响商品页并与全量编译逐字节一致，另一款商品保持不变', async () => {
    const fx = await setupFixture()
    const v1Input = await fx.buildInput('rel-spec-inc-v1')
    const v1Artifact = fx.renderer.compileStaticSiteRelease(v1Input)

    // 仅更正 SL-24 的额定功率为 30 W（确认新事实会自动替代旧的 24 W 事实，页面文档本身不变）
    await fx.addFact({
      subjectType: 'PRODUCT',
      subjectId: fx.lamp24.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: 30, unit: 'W' },
      confirm: true,
    })

    const v2Input = await fx.buildInput('rel-spec-inc-v2')
    const incremental = compileIncrementalSiteRelease(v1Artifact, v1Input, v2Input, fx.renderer.fullBlockRegistry)
    const fullV2 = fx.renderer.compileStaticSiteRelease(v2Input)

    expect(incremental.mode).toBe('INCREMENTAL')
    expect(incremental.recompiledPageIds).toEqual([fx.pageId24])
    expect(incremental.reusedPageIds).toContain(fx.pageId48)
    expect(incremental.reusedPageIds).toContain(fx.pageIdEmpty)
    expect(incremental.artifact).toEqual(fullV2)

    await fx.siteEngine.publishStaticRelease({
      tenantId: fx.tenantId,
      releaseId: v2Input.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: incremental.artifact.files,
    })

    const updated24 = await fx.fetchDoc('/products/sl-24')
    expect(readSpecRows(updated24.doc, '#product-spec-sl-24')).toEqual([
      ['OEM / ODM Customization', 'Yes'],
      ['Rated Wattage', '30 W'],
      ['Luminous Flux', '3,600 lm'],
    ])
    expect(updated24.html).not.toContain('24 W')

    const unchanged48 = await fx.fetchDoc('/products/sl-48')
    expect(readSpecRows(unchanged48.doc, '#product-spec-sl-48')).toEqual([
      ['OEM / ODM Customization', 'No'],
      ['Rated Wattage', '48 W'],
      ['Luminous Flux', '7,200 lm'],
    ])
    expect(incremental.artifact.files['products/sl-48/index.html']).toEqual(v1Artifact.files['products/sl-48/index.html'])
  })
})
