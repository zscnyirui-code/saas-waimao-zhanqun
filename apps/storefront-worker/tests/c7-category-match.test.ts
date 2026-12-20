// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-CATEGORY-MATCH 独立验收测试（J2-03 TDD 先行锁定）：
// B4-01/02、C2-04、C7-01/03 R1：B06 三级分类筛选按商品所属分类树分支匹配，不按商品标题全文误匹配。
// 覆盖：配件改名为含灯具分类词（"UFO High Bay Reflector"）重发后，父分类保留子类灯具、叶分类仅对应型号、
// 配件仅出现在 Accessories / Optical / Reflectors 分支，计数与可见卡片严格一致；
// 同时保留关键词搜索命中两件、认证筛选组合、清除恢复、详情页参数核验及原有 bt-* 组件样式。

import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CatalogCategoryNode, type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

interface DomNode {
  querySelectorAll(selector: string): ArrayLike<DomNode>
  getAttribute(name: string): string | null
  readonly textContent: string | null
  readonly hidden: boolean
  value: string
  click(): void
  dispatchEvent(event: Event): boolean
}

declare const DOMParser: {
  new (): { parseFromString(html: string, type: 'text/html'): DomNode }
}

function only(parent: DomNode, selector: string): DomNode {
  const matches = parent.querySelectorAll(selector)
  const node = matches[0]
  if (matches.length !== 1 || !node) {
    throw new Error(`Expected exactly 1 ${selector}, got ${matches.length}`)
  }
  return node
}

function buildDetailPage(id: string, sku: string, route: string, specLabel: string, factId: string): CompileInput['site']['pages'][number] {
  const content = [
    {
      type: 'Hero',
      props: {
        id: `hero-${sku.toLowerCase()}`,
        _v: 1,
        headline: sku,
        media: { kind: 'none' },
        align: 'start',
      },
    },
    {
      type: 'SpecTable',
      props: {
        id: `spec-${sku.toLowerCase()}`,
        _v: 1,
        striped: false,
        source: {
          kind: 'rows',
          rows: [{ label: specLabel, value: { $fact: factId } }],
        },
      },
    },
  ]
  return {
    id,
    route,
    type: 'CUSTOM',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: sku } },
          content,
        },
      },
    },
  }
}

const CATEGORIES: readonly CatalogCategoryNode[] = [
  {
    id: 'ind-lighting',
    name: 'Industrial Lighting',
    count: 2,
    children: [
      {
        id: 'high-bay',
        name: 'High Bay',
        count: 2,
        children: [
          { id: 'ufo-high-bay', name: 'UFO High Bay', count: 1 },
          { id: 'linear-high-bay', name: 'Linear High Bay', count: 1 },
        ],
      },
    ],
  },
  {
    id: 'accessories',
    name: 'Accessories',
    count: 1,
    children: [
      {
        id: 'optical',
        name: 'Optical',
        count: 1,
        children: [{ id: 'reflectors', name: 'Reflectors', count: 1 }],
      },
    ],
  },
]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C7-CATEGORY-MATCH B06 三级分类按所属分支匹配而非商品标题匹配', () => {
  it('配件改名含灯具分类名重发后，父/子/叶分类仅命中所属分支且计数一致，同时保留关键词找两件、认证交集、清除与详情核验', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network fetch')
    })
    vi.stubGlobal('fetch', externalFetch)

    const now = () => new Date('2026-12-14T10:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const tenantId = 'c7000000-0000-4000-8000-000000000606'
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'highbay-catalog')
    const baseUrl = `https://${host}`
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const renderer = createStaticSiteRenderer()
    const demo = buildDemoCompileInput()

    const actor = { type: 'USER', id: 'catalog-owner' } as const
    const p1 = runtime.catalogFacts.upsertProduct({ tenantId, modelCode: 'HB-150U', categoryCode: 'lighting', variants: [] })
    const p2 = runtime.catalogFacts.upsertProduct({ tenantId, modelCode: 'HB-200L', categoryCode: 'lighting', variants: [] })
    const p3 = runtime.catalogFacts.upsertProduct({ tenantId, modelCode: 'RF-360', categoryCode: 'lighting', variants: [] })
    const c1 = await runtime.catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: p1.id,
      attributeKey: 'wattage',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: 150, unit: 'W' },
    })
    const c2 = await runtime.catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: p2.id,
      attributeKey: 'wattage',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: 200, unit: 'W' },
    })
    const c3 = await runtime.catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: p3.id,
      attributeKey: 'diameter',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: 360, unit: 'mm' },
    })
    for (const c of [c1, c2, c3]) {
      await runtime.catalogFacts.confirmFact({ tenantId, actor, factId: c.id, confirmedAtIso: now().toISOString() })
    }
    const confirmedFacts = await runtime.catalogFacts.readerForTenant(tenantId).getMany([c1.id, c2.id, c3.id])
    for (const [k, v] of demo.confirmedFacts.entries()) {
      confirmedFacts.set(k, v)
    }

    const detailPages: CompileInput['site']['pages'][number][] = [
      buildDetailPage('c7000000-0000-4000-8000-000000000611', 'HB-150U', '/products/hb-150u', 'Rated power', c1.id),
      buildDetailPage('c7000000-0000-4000-8000-000000000612', 'HB-200L', '/products/hb-200l', 'Rated power', c2.id),
      buildDetailPage('c7000000-0000-4000-8000-000000000613', 'RF-360', '/products/rf-360', 'Diameter', c3.id),
    ]

    const makeProducts = (accessoryTitle: string) => [
      {
        id: p1.id,
        sku: 'HB-150U',
        name: '150W Industrial UFO High Bay Luminaire',
        categoryPath: ['Industrial Lighting', 'High Bay', 'UFO High Bay'],
        powerLabel: '150 W',
        certifications: ['CE', 'UL'],
        moqLabel: 'MOQ 50 pcs',
        detailHref: '/products/hb-150u',
      },
      {
        id: p2.id,
        sku: 'HB-200L',
        name: '200W Warehouse Linear High Bay',
        categoryPath: ['Industrial Lighting', 'High Bay', 'Linear High Bay'],
        powerLabel: '200 W',
        certifications: ['CE'],
        moqLabel: 'MOQ 50 pcs',
        detailHref: '/products/hb-200l',
      },
      {
        id: p3.id,
        sku: 'RF-360',
        name: accessoryTitle,
        categoryPath: ['Accessories', 'Optical', 'Reflectors'],
        certifications: ['RoHS'],
        moqLabel: 'MOQ 100 pcs',
        detailHref: '/products/rf-360',
      },
    ]

    const publishRelease = async (releaseId: string, accessoryTitle: string) => {
      const compiled = renderer.compileStaticSiteRelease({
        ...demo,
        tenantId,
        releaseId,
        baseUrl,
        trustLevel: 'T1',
        today: '2026-12-14',
        confirmedFacts,
        site: {
          ...demo.site,
          pages: [...demo.site.pages, ...detailPages],
        },
        buyerPages: {
          catalog: {
            categories: CATEGORIES,
            products: makeProducts(accessoryTitle),
            certificationFilters: ['CE', 'UL', 'RoHS'],
          },
        },
      })
      await runtime.siteEngine.publishStaticRelease({
        tenantId,
        releaseId,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: compiled.files,
      })
      return compiled
    }

    // 第 1 版：普通标题 Reflector；第 2 版：配件改名为 "UFO High Bay Reflector" 重发
    await publishRelease('rel-cat-1', 'Aluminum Reflector')
    const rel2 = await publishRelease('rel-cat-2', 'UFO High Bay Reflector')

    const fetchText = async (path: string, expectedMime: string): Promise<string> => {
      const res = await worker.fetch(new Request(new URL(path, baseUrl)))
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type')).toContain(expectedMime)
      return await res.text()
    }

    const parser = new DOMParser()
    const catalogHtml = await fetchText('/products', 'text/html')
    // 保留原组件样式类名
    expect(catalogHtml).toContain('class="bt-tree"')
    expect(catalogHtml).toContain('class="bt-card bt-card-elevated"')
    expect(catalogHtml).toContain('class="bt-chip"')

    const doc = parser.parseFromString(catalogHtml, 'text/html')
    const scriptSrc = only(doc, 'script[defer][src^="/assets/buyer."]').getAttribute('src')
    if (!scriptSrc) throw new Error('Missing B06 externalized buyer script')
    const scriptCode = await fetchText(scriptSrc, 'application/javascript')
    expect(scriptCode).toBe(rel2.files[scriptSrc.slice(1)]?.content)

    runInNewContext(scriptCode, { document: doc, window: {}, fetch: externalFetch }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })

    const searchInput = only(doc, 'input[type="search"][data-catalog-search]')
    const btnIndLighting = only(doc, 'button[data-cat-filter="Industrial Lighting"]')
    const btnHighBay = only(doc, 'button[data-cat-filter="High Bay"]')
    const btnUfoHighBay = only(doc, 'button[data-cat-filter="UFO High Bay"]')
    const btnLinearHighBay = only(doc, 'button[data-cat-filter="Linear High Bay"]')
    const btnAccessories = only(doc, 'button[data-cat-filter="Accessories"]')
    const btnOptical = only(doc, 'button[data-cat-filter="Optical"]')
    const btnReflectors = only(doc, 'button[data-cat-filter="Reflectors"]')
    const btnCe = only(doc, 'button[data-cert-filter="ce"]')
    const btnUl = only(doc, 'button[data-cert-filter="ul"]')

    const setKeyword = (kw: string) => {
      searchInput.value = kw
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    }

    const expectVisibleSkus = (...expectedSkus: string[]) => {
      const visibleCards = Array.from(doc.querySelectorAll('[data-catalog-card]')).filter((c) => !c.hidden)
      const skus = visibleCards.map((c) => only(c, '.bt-mono').textContent?.trim())
      expect(skus).toEqual(expectedSkus)
      const countNum = Number.parseInt(only(doc, '#catalog-count[role="status"]').textContent ?? '', 10)
      expect(countNum).toBe(expectedSkus.length)
      return visibleCards
    }

    // 初始展示全部 3 件商品
    expectVisibleSkus('HB-150U', 'HB-200L', 'RF-360')

    // 1. 顶级与中级父类保留子类两款灯具，绝不混入标题含 "UFO High Bay" 的配件 RF-360
    btnIndLighting.click()
    expect(btnIndLighting.getAttribute('aria-pressed')).toBe('true')
    expectVisibleSkus('HB-150U', 'HB-200L')

    btnHighBay.click()
    expect(btnHighBay.getAttribute('aria-pressed')).toBe('true')
    expect(btnIndLighting.getAttribute('aria-pressed')).toBe('false')
    expectVisibleSkus('HB-150U', 'HB-200L')

    // 2. 叶类仅命中对应灯具型号
    btnUfoHighBay.click()
    expect(btnUfoHighBay.getAttribute('aria-pressed')).toBe('true')
    const [ufoCard] = expectVisibleSkus('HB-150U')

    btnLinearHighBay.click()
    expectVisibleSkus('HB-200L')

    // 3. 配件仅在 Accessories / Optical / Reflectors 所属分支出现
    btnAccessories.click()
    expectVisibleSkus('RF-360')

    btnOptical.click()
    expectVisibleSkus('RF-360')

    btnReflectors.click()
    const [reflectorCard] = expectVisibleSkus('RF-360')

    // 再次点击当前分类按钮清除分类筛选
    btnReflectors.click()
    expect(btnReflectors.getAttribute('aria-pressed')).toBe('false')
    expectVisibleSkus('HB-150U', 'HB-200L', 'RF-360')

    // 4. 保留关键词全文检索：搜索 "UFO High Bay" 同时找回灯具 HB-150U 与配件 RF-360 两件
    setKeyword('  ufo high bay  ')
    expectVisibleSkus('HB-150U', 'RF-360')

    // 5. 关键词 + 分类 + 认证组合与清除恢复
    btnHighBay.click()
    expectVisibleSkus('HB-150U')

    setKeyword('')
    expectVisibleSkus('HB-150U', 'HB-200L')

    btnUl.click()
    expect(btnUl.getAttribute('aria-pressed')).toBe('true')
    expectVisibleSkus('HB-150U')

    btnCe.click()
    expect([btnUl.getAttribute('aria-pressed'), btnCe.getAttribute('aria-pressed')]).toEqual(['false', 'true'])
    expectVisibleSkus('HB-150U', 'HB-200L')

    // 切到配件分支但保留 CE 认证应为 0 件，清除认证与分类后恢复 3 件
    btnReflectors.click()
    expectVisibleSkus()

    btnCe.click()
    expectVisibleSkus('RF-360')
    btnReflectors.click()
    expectVisibleSkus('HB-150U', 'HB-200L', 'RF-360')

    // 6. 沿卡片详情链接经 Worker 核对灯具 150 W 与配件 360 mm 真实规格
    if (!ufoCard || !reflectorCard) throw new Error('Missing expected product cards')
    const ufoHref = only(ufoCard, 'a.bt-btn-primary').getAttribute('href') ?? ''
    const rfHref = only(reflectorCard, 'a.bt-btn-primary').getAttribute('href') ?? ''
    expect(ufoHref).toBe('/products/hb-150u')
    expect(rfHref).toBe('/products/rf-360')

    const ufoDetail = parser.parseFromString(await fetchText(ufoHref, 'text/html'), 'text/html')
    expect(only(ufoDetail, 'main h1').textContent).toBe('HB-150U')
    expect(only(ufoDetail, 'main td').textContent).toBe('150 W')

    const rfDetail = parser.parseFromString(await fetchText(rfHref, 'text/html'), 'text/html')
    expect(only(rfDetail, 'main h1').textContent).toBe('RF-360')
    expect(only(rfDetail, 'main td').textContent).toBe('360 mm')

    expect(externalFetch).not.toHaveBeenCalled()
  })
})
