// @vitest-environment happy-dom
// CT-NEW-SKU-BATCH-GATE (UI-CT-03) 独立验收锁测（J2-03 TDD 测试先行 · P1）：
// 覆盖：
// 1. 独占路径与架构边界：apps/admin/src/app/products/new-sku/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 new-sku-model.ts、new-sku-workbench.tsx、batch-preflight-panel.tsx、trilingual-copy-panel.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍结构与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 100vw、零 <ul>/<ol> 包裹 checkbox/radio、zh-CN/en 键集 100% 对称、英文零中文残留、零内部代号与“模拟/演示/Prototype”违禁词；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈/36 位 UUID 泄漏；
// 4. 纯领域模型（new-sku-model.ts）：36 位 UUID 全量脱敏、按行业包规则计算四维完整度整数评分（必填规格 / 来源证明 / 主图与媒体 / 包装物流信息），低于行业包门槛严格阻断上架并逐项列出缺失修复清单；
// 5. 纯领域模型批量预检（parseBatchImportText / evaluateBatchSkuPreflight）：逐条识别字段异常与完整度未达标条目，严格将其隔离在 publishPayload 之外，仅允许合格条目进入批量文案与发布载荷；
// 6. 页面会话与本地未开通守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态挂载 AppShell current="/products"，全 DOM（含 innerHTML 属性）零 36 位 UUID 泄漏、全交互控件 min-h-11；
// 7. 单品新建完整度门禁交互：未达门槛时锁定上架按钮并逐项列出缺失清单，允许先存草稿（DRAFT）；补齐四维必填项达标后解锁上架（ACTIVE），并支持 404/501 诚实接口降级保留输入；
// 8. 批量导入预检交互：桌面语义化 <table> + 390px 卡片双形态呈现合格/未达标/字段异常分流，预览合格条目批量文案，提交发布请求时严禁混入任何不达标或字段异常 SKU，并支持 404/501 诚实降级；
// 9. 三语（en / zh-CN / zh-TW）标签页文案编辑与产品文件复用（/api/merchant/products/:id/assets）：三语独立读取与 PUT 保存（expected + next 快照契约），资产 ID 脱敏展示；
// 10. B-005 AI 文案诚实手动降级与英文全流程零中文残留：AI 接口返回 404/501 时诚实提示手动填写，绝不伪造自动翻译内容，支持键盘左右方向键切换三语标签页。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const NEW_SKU_DIR = resolve(HERE, '../src/app/products/new-sku')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/
const HARDCODED_HEX_RE = /#[0-9a-fA-F]{3,8}\b/
const HARDCODED_COLOR_FN_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/
const INTERNAL_CODE_RE = /\b(?:B4-08|B-005|UI-CT-03|CT-NEW-SKU-BATCH-GATE|J2-03)\b/i
const FORBIDDEN_MOCK_WORDS_RE = /(?:模拟|演示|假装|Prototype|Mock\b|Demo\b)/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_PRODUCT_UUID_1 = '33333333-4444-4555-8666-777777777777'
const RAW_PRODUCT_UUID_2 = '44444444-5555-4666-8777-888888888888'
const RAW_CATEGORY_UUID = '55555555-6666-4777-8888-999999999999'
const RAW_ASSET_MAIN_UUID = '66666666-7777-4888-8999-aaaaaaaaaaaa'
const RAW_ASSET_DOC_UUID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const RAW_VARIANT_UUID = '88888888-9999-4aaa-8bbb-cccccccccccc'

type TrilingualLocale = 'en' | 'zh-CN' | 'zh-TW'
type SourceProofKind = 'NONE' | 'TEST_REPORT' | 'SPEC_SHEET' | 'FACTORY_LEDGER'
type CompletenessDimensionKey = 'required_specs' | 'source_proof' | 'primary_media' | 'packaging_logistics'
type BatchRowVerdict = 'QUALIFIED' | 'BELOW_THRESHOLD' | 'FIELD_ANOMALY'

interface NewSkuDraftInput {
  readonly packCode: string
  readonly nameZh: string
  readonly sku: string
  readonly modelNo: string
  readonly slug: string
  readonly moq: string
  readonly originCountry: string
  readonly specs: Readonly<Record<string, string>>
  readonly sourceProofKind: SourceProofKind
  readonly sourceEvidenceRef: string
  readonly sourceConfirmed: boolean
  readonly hasPrimaryImage: boolean
  readonly primaryMediaAlt: string
  readonly datasheetAttached: boolean
  readonly cartonDimensionsMm: string
  readonly grossWeightKg: string
  readonly unitsPerCarton: string
}

interface CompletenessMissingItem {
  readonly id: string
  readonly dimension: CompletenessDimensionKey
  readonly fieldKey: string
  readonly reasonCode: string
  readonly pointsImpact: number
  readonly hardBlocker: boolean
}

interface NewSkuCompletenessReport {
  readonly packCode: string
  readonly threshold: number
  readonly score: number
  readonly dimensions: {
    readonly requiredSpecs: { readonly earned: number; readonly max: number; readonly complete: boolean }
    readonly sourceProof: { readonly earned: number; readonly max: number; readonly complete: boolean }
    readonly primaryMedia: { readonly earned: number; readonly max: number; readonly complete: boolean }
    readonly packagingLogistics: { readonly earned: number; readonly max: number; readonly complete: boolean }
  }
  readonly missingItems: readonly CompletenessMissingItem[]
  readonly canSaveDraft: boolean
  readonly canPublishActive: boolean
}

interface BatchSkuCandidateRow extends NewSkuDraftInput {
  readonly rowId: string
  readonly copyTitleEn: string
  readonly copyTitleZhCn: string
  readonly copyTitleZhTw: string
}

interface BatchPreflightSummary {
  readonly totalCount: number
  readonly qualifiedCount: number
  readonly heldCount: number
  readonly anomalyCount: number
  readonly belowThresholdCount: number
  readonly rows: ReadonlyArray<{
    readonly rowId: string
    readonly verdict: BatchRowVerdict
    readonly anomalies: readonly string[]
    readonly completeness: NewSkuCompletenessReport
  }>
  readonly qualifiedRows: ReadonlyArray<{ readonly candidate: BatchSkuCandidateRow }>
  readonly heldRows: ReadonlyArray<{ readonly candidate: BatchSkuCandidateRow; readonly verdict: BatchRowVerdict }>
  readonly publishPayload: {
    readonly items: ReadonlyArray<{
      readonly sku: string
      readonly slug: string
      readonly status: 'ACTIVE'
      readonly score: number
      readonly copyPreview: {
        readonly en: string
        readonly 'zh-CN': string | null
        readonly 'zh-TW': string | null
      }
    }>
  }
}

interface ProductLocaleCopyDraft {
  readonly locale: TrilingualLocale
  readonly title: string
  readonly description: string
  readonly sellingPointsText: string
  readonly applicationsText: string
}

interface ProductLocaleCopyApiSnapshot {
  readonly locale: TrilingualLocale
  readonly title: string
  readonly description: string | null
  readonly sellingPoints: string[]
  readonly applications: string[]
}

interface NewSkuModelModule {
  TRILINGUAL_LOCALES: readonly TrilingualLocale[]
  redactUuidRef: (raw: string | null | undefined, prefix?: 'WSP' | 'ACT' | 'PRD' | 'AST' | 'CAT' | 'VAR' | 'BAT') => string
  sanitizeDisplayText: (text: string | null | undefined) => string
  buildNewSkuWorkspaceContext: (input: { rawTenantId: string; rawUserId: string }) => { workspaceRef: string; accountRef: string }
  resolveIndustryPackRule: (packCode: string | null | undefined) => {
    packCode: string
    threshold: number
    requiredSpecs: ReadonlyArray<{ key: string }>
  }
  createEmptyNewSkuDraft: (packCode?: string) => NewSkuDraftInput
  evaluateNewSkuCompleteness: (draft: NewSkuDraftInput) => NewSkuCompletenessReport
  parseBatchImportText: (rawText: string, defaultPackCode?: string) => BatchSkuCandidateRow[]
  evaluateBatchSkuPreflight: (rows: ReadonlyArray<BatchSkuCandidateRow>, defaultPackCode?: string) => BatchPreflightSummary
  toCopyApiSnapshot: (draft: ProductLocaleCopyDraft) => ProductLocaleCopyApiSnapshot
  fromCopyApiSnapshot: (locale: TrilingualLocale, snap: ProductLocaleCopyApiSnapshot | null | undefined) => ProductLocaleCopyDraft
  normalizeProductAssetLinks: (payload: unknown) => {
    items: ReadonlyArray<{ assetRef: string; variantRef: string | null; role: string; sortOrder: number; confirmed: boolean }>
    hasConfirmedMainAsset: boolean
  }
}

function flattenMessages(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[path] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${path}[${idx}]`] = item
        else Object.assign(out, flattenMessages(item, `${path}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenMessages(v, path))
    }
  }
  return out
}

function collectSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...collectSourceFiles(full))
    } else if (/\.(?:ts|tsx|json)$/.test(entry.name)) {
      result.push(full)
    }
  }
  return result
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requireElement<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) {
    throw new Error(`Expected DOM element matching selector: ${selector}`)
  }
  return el
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(el: HTMLInputElement, nextChecked: boolean): void {
  if (el.checked !== nextChecked) {
    el.click()
  }
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

interface MockNewSkuApiConfig {
  onCreateProduct?: (body: Record<string, unknown>) => Response | Promise<Response>
  onPatchBasic?: (productId: string, body: Record<string, unknown>) => Response | Promise<Response>
  onBatchPublish?: (body: Record<string, unknown>) => Response | Promise<Response>
  onGetCopy?: (productId: string, locale: string) => Response | Promise<Response>
  onPutCopy?: (productId: string, locale: string, body: Record<string, unknown>) => Response | Promise<Response>
  onAiDraft?: (productId: string, locale: string) => Response | Promise<Response>
  onGetAssets?: (productId: string) => Response | Promise<Response>
  productNameOverride?: string
}

function createNewSkuFetchMock(cfg: MockNewSkuApiConfig = {}) {
  const copyStore = new Map<string, ProductLocaleCopyApiSnapshot>()
  copyStore.set(`${RAW_PRODUCT_UUID_1}:en`, {
    locale: 'en',
    title: 'Industrial UFO High Bay 200W',
    description: 'Die-cast aluminum luminaire for warehouse ceilings.',
    sellingPoints: ['150 lm/W luminous efficacy', 'IP65 sealed housing'],
    applications: ['Logistics warehouse', 'Assembly workshop'],
  })

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsedUrl = new URL(rawUrl, 'http://localhost:3100')
    const { pathname } = parsedUrl
    const method = (init?.method ?? 'GET').toUpperCase()
    const parsedBody = typeof init?.body === 'string' && init.body.length > 0 ? (JSON.parse(init.body) as Record<string, unknown>) : {}

    if (pathname === '/api/merchant/industry-packs' && method === 'GET') {
      return jsonResponse({
        packs: [
          { code: 'lighting', names: { 'zh-CN': '商业与户外灯饰照明', en: 'Commercial & Outdoor Lighting' } },
          { code: 'appliance', names: { 'zh-CN': '小家电与个人护理电器', en: 'Small Home & Personal Care Appliances' } },
        ],
        nextCursor: null,
      })
    }

    if (pathname === '/api/merchant/industry-pack/upgrade-preview' && method === 'GET') {
      return jsonResponse({
        pinned: {
          packCode: 'lighting',
          version: '1.0.0',
          status: 'PUBLISHED',
          publishedAt: '2026-12-01T00:00:00.000Z',
        },
        candidates: [],
        hasMore: false,
      })
    }

    if (pathname === '/api/merchant/products' && method === 'GET') {
      return jsonResponse({
        products: [
          {
            id: RAW_PRODUCT_UUID_1,
            categoryId: RAW_CATEGORY_UUID,
            categoryNameZh: cfg.productNameOverride ? 'Commercial Lighting' : '工矿照明',
            sku: 'HB-200W-V2',
            modelNo: 'UFO-200',
            nameZh: cfg.productNameOverride ?? '200W 工矿灯',
            slug: 'ufo-high-bay-200w',
            status: 'DRAFT',
            priceDisplay: 'INQUIRY',
            confirmedFactCount: 6,
            expiredFactCount: 0,
            mainAssetId: RAW_ASSET_MAIN_UUID,
            localesWithCopy: ['en'],
            revisionCount: 1,
            updatedAtIso: '2026-12-15T08:00:00.000Z',
          },
        ],
      })
    }

    if (pathname === '/api/merchant/products' && method === 'POST') {
      if (cfg.onCreateProduct) return cfg.onCreateProduct(parsedBody)
      return jsonResponse(
        {
          product: {
            id: RAW_PRODUCT_UUID_2,
            sku: parsedBody.sku ?? 'NEW-SKU-01',
            modelNo: parsedBody.modelNo ?? null,
            nameZh: parsedBody.nameZh ?? 'New SKU',
            slug: parsedBody.slug ?? 'new-sku-01',
            status: parsedBody.status ?? 'DRAFT',
          },
        },
        201,
      )
    }

    const basicMatch = /^\/api\/merchant\/products\/([^/]+)\/basic$/.exec(pathname)
    if (basicMatch && method === 'PATCH') {
      const productId = basicMatch[1] ?? ''
      if (cfg.onPatchBasic) return cfg.onPatchBasic(productId, parsedBody)
      return jsonResponse({
        product: {
          id: productId,
          status: parsedBody.status ?? 'ACTIVE',
        },
      })
    }

    if (pathname === '/api/merchant/products/batch-publish' && method === 'POST') {
      if (cfg.onBatchPublish) return cfg.onBatchPublish(parsedBody)
      const items = Array.isArray(parsedBody.items) ? parsedBody.items : []
      return jsonResponse(
        {
          batchId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
          publishedCount: items.length,
        },
        201,
      )
    }

    const assetsMatch = /^\/api\/merchant\/products\/([^/]+)\/assets$/.exec(pathname)
    if (assetsMatch && method === 'GET') {
      const productId = assetsMatch[1] ?? ''
      if (cfg.onGetAssets) return cfg.onGetAssets(productId)
      return jsonResponse({
        items: [
          { assetId: RAW_ASSET_MAIN_UUID, variantId: null, role: 'MAIN', sortOrder: 1, confirmed: true },
          { assetId: RAW_ASSET_DOC_UUID, variantId: RAW_VARIANT_UUID, role: 'DATASHEET', sortOrder: 2, confirmed: true },
        ],
        nextCursor: null,
      })
    }

    const aiDraftMatch = /^\/api\/merchant\/products\/([^/]+)\/copy\/([^/]+)\/ai-draft$/.exec(pathname)
    if (aiDraftMatch && method === 'POST') {
      const productId = aiDraftMatch[1] ?? ''
      const locale = decodeURIComponent(aiDraftMatch[2] ?? '')
      if (cfg.onAiDraft) return cfg.onAiDraft(productId, locale)
      return jsonResponse({ error: 'not_implemented' }, 501)
    }

    const copyMatch = /^\/api\/merchant\/products\/([^/]+)\/copy\/([^/]+)$/.exec(pathname)
    if (copyMatch) {
      const productId = copyMatch[1] ?? ''
      const locale = decodeURIComponent(copyMatch[2] ?? '')
      const storeKey = `${productId}:${locale}`
      if (method === 'GET') {
        if (cfg.onGetCopy) return cfg.onGetCopy(productId, locale)
        return jsonResponse({ copy: copyStore.get(storeKey) ?? null })
      }
      if (method === 'PUT') {
        if (cfg.onPutCopy) return cfg.onPutCopy(productId, locale, parsedBody)
        const nextSnap = parsedBody.next as ProductLocaleCopyApiSnapshot
        copyStore.set(storeKey, nextSnap)
        return jsonResponse({ changed: true })
      }
    }

    return jsonResponse({ error: 'not_found' }, 404)
  })
}

describe('CT-NEW-SKU-BATCH-GATE（UI-CT-03 新建产品完整度评分门禁、批量预检过滤与三语文案编辑）', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    demoGuardMock.mockReset()
    requireSessionMock.mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockResolvedValue(false)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(element: ReactElement, locale: EnabledAdminLocale = activeLocale): Promise<void> {
    root = createRoot(host)
    await act(async () => {
      root?.render(
        h(
          NextIntlClientProvider,
          {
            locale,
            messages: MESSAGES[locale],
          },
          element,
        ),
      )
    })
    await flushUi()
  }

  it('1. 独占路径结构、纯 RSC 模型边界、Tokens v2 零硬编码色值、MWG 语义与双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'new-sku-model.ts',
      'new-sku-workbench.tsx',
      'batch-preflight-panel.tsx',
      'trilingual-copy-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(NEW_SKU_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(NEW_SKU_DIR, 'new-sku-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'new-sku-workbench.tsx', 'batch-preflight-panel.tsx', 'trilingual-copy-panel.tsx']) {
      const src = readFileSync(join(NEW_SKU_DIR, clientFile), 'utf8')
      expect(src.trimStart().startsWith("'use client'") || src.trimStart().startsWith('"use client"')).toBe(true)
    }

    const allFiles = collectSourceFiles(NEW_SKU_DIR)
    for (const file of allFiles) {
      if (file.endsWith('.json')) continue
      const content = readFileSync(file, 'utf8')
      const strippedComments = content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(HARDCODED_HEX_RE.test(strippedComments), `${file} 存在硬编码十六进制颜色`).toBe(false)
      expect(HARDCODED_COLOR_FN_RE.test(strippedComments), `${file} 存在硬编码 rgb/hsl 函数`).toBe(false)
      expect(RAW_TAILWIND_PALETTE_RE.test(strippedComments), `${file} 存在非令牌 Tailwind 调色板类名`).toBe(false)
      expect(strippedComments).not.toContain('100vw')
      expect(/<(?:ul|ol)\b[^>]*>[\s\S]*?type=['"](?:checkbox|radio)['"]/i.test(strippedComments), `${file} 使用列表包裹复选/单选框`).toBe(false)
    }

    const zhRaw = JSON.parse(readFileSync(join(NEW_SKU_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(NEW_SKU_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenMessages(zhRaw)
    const enFlat = flattenMessages(enRaw)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    for (const [key, zhVal] of Object.entries(zhFlat)) {
      expect(zhVal.trim().length, `zh-CN 键 ${key} 为空`).toBeGreaterThan(0)
      expect(INTERNAL_CODE_RE.test(zhVal), `zh-CN 键 ${key} 泄漏内部编号: ${zhVal}`).toBe(false)
      expect(FORBIDDEN_MOCK_WORDS_RE.test(zhVal), `zh-CN 键 ${key} 含禁用词: ${zhVal}`).toBe(false)
    }
    for (const [key, enVal] of Object.entries(enFlat)) {
      expect(enVal.trim().length, `en 键 ${key} 为空`).toBeGreaterThan(0)
      expect(CJK_RE.test(enVal), `en 键 ${key} 残留中文字符: ${enVal}`).toBe(false)
      expect(INTERNAL_CODE_RE.test(enVal), `en 键 ${key} 泄漏内部编号: ${enVal}`).toBe(false)
      expect(FORBIDDEN_MOCK_WORDS_RE.test(enVal), `en 键 ${key} 含禁用词: ${enVal}`).toBe(false)
    }
  })

  it('2. loading.tsx 与 error.tsx 满足 Tokens v2 无障碍骨架屏、role="alert" 恢复重试与零敏感堆栈泄漏', async () => {
    const { default: NewSkuLoading } = (await import('@/app/products/new-sku/loading')) as {
      default: ComponentType
    }
    const { default: NewSkuError } = (await import('@/app/products/new-sku/error')) as {
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }

    await mountWithIntl(h(NewSkuLoading))
    const loadingEl = host.querySelector('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('progress')).not.toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    await act(async () => {
      root?.unmount()
      root = null
    })

    const resetSpy = vi.fn()
    const sensitiveError = Object.assign(new Error(`DB fatal tenant=${RAW_TENANT_UUID} secret_stack_trace`), {
      digest: RAW_PRODUCT_UUID_1,
    })
    await mountWithIntl(h(NewSkuError, { error: sensitiveError, reset: resetSpy }))

    const alertBox = host.querySelector('[role="alert"]')
    expect(alertBox).not.toBeNull()
    expect(host.innerHTML).not.toContain('secret_stack_trace')
    expect(UUID_RE.test(host.innerHTML)).toBe(false)

    const retryBtn = requireElement<HTMLButtonElement>(host, 'button[data-action="new-sku-error-retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('3. 纯领域模型：36 位 UUID 脱敏、行业包差异门槛（lighting 80 vs appliance 85）与四维完整度评分门禁', async () => {
    const model = (await import('@/app/products/new-sku/new-sku-model')) as unknown as NewSkuModelModule

    expect(model.TRILINGUAL_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])

    const ctx = model.buildNewSkuWorkspaceContext({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_USER_UUID })
    expect(ctx.workspaceRef).toMatch(/^WSP-[A-Z0-9]{6}$/)
    expect(ctx.accountRef).toMatch(/^ACT-[A-Z0-9]{6}$/)
    expect(UUID_RE.test(ctx.workspaceRef)).toBe(false)
    expect(UUID_RE.test(model.sanitizeDisplayText(`Item ${RAW_PRODUCT_UUID_1} bound to ${RAW_ASSET_MAIN_UUID}`))).toBe(false)

    const lightingRule = model.resolveIndustryPackRule('lighting')
    const applianceRule = model.resolveIndustryPackRule('appliance')
    expect(lightingRule.threshold).toBe(80)
    expect(applianceRule.threshold).toBe(85)

    // 空草稿：四维均缺项，禁止保存草稿与禁止上架
    const emptyDraft = model.createEmptyNewSkuDraft('lighting')
    const emptyReport = model.evaluateNewSkuCompleteness(emptyDraft)
    expect(emptyReport.score).toBe(0)
    expect(emptyReport.canSaveDraft).toBe(false)
    expect(emptyReport.canPublishActive).toBe(false)
    const missingDims = new Set(emptyReport.missingItems.map((item) => item.dimension))
    expect(missingDims.has('required_specs')).toBe(true)
    expect(missingDims.has('source_proof')).toBe(true)
    expect(missingDims.has('primary_media')).toBe(true)
    expect(missingDims.has('packaging_logistics')).toBe(true)

    // 仅填基础名称与合法 slug：可存草稿（DRAFT），但低于行业包门槛严格阻断上架（ACTIVE）
    const partialDraft: NewSkuDraftInput = {
      ...emptyDraft,
      nameZh: '150W 工业防尘工矿灯',
      sku: 'HB-150W',
      slug: 'industrial-high-bay-150w',
      moq: '50',
      originCountry: 'CN',
    }
    const partialReport = model.evaluateNewSkuCompleteness(partialDraft)
    expect(partialReport.canSaveDraft).toBe(true)
    expect(partialReport.score).toBeLessThan(lightingRule.threshold)
    expect(partialReport.canPublishActive).toBe(false)
    expect(partialReport.missingItems.length).toBeGreaterThan(3)

    // 完整填齐小家电（appliance 门槛 85）四维必填项后通过门禁
    const completeAppliance: NewSkuDraftInput = {
      packCode: 'appliance',
      nameZh: '商用低噪空气净化器',
      sku: 'AP-450-PRO',
      modelNo: 'AP-450',
      slug: 'commercial-air-purifier-ap450',
      moq: '100',
      originCountry: 'CN',
      specs: {
        rated_voltage_frequency: '220-240V 50/60Hz',
        rated_power: '65',
        plug_type: 'EU / UK / US',
        safety_protections: 'Overheat & Tip-over Cut-off',
      },
      sourceProofKind: 'TEST_REPORT',
      sourceEvidenceRef: 'SGS-2026-88412',
      sourceConfirmed: true,
      hasPrimaryImage: true,
      primaryMediaAlt: 'Front studio view of AP-450 air purifier',
      datasheetAttached: true,
      cartonDimensionsMm: '420x360x620',
      grossWeightKg: '8.6',
      unitsPerCarton: '1',
    }
    const fullReport = model.evaluateNewSkuCompleteness(completeAppliance)
    expect(fullReport.score).toBe(100)
    expect(fullReport.score).toBeGreaterThanOrEqual(applianceRule.threshold)
    expect(fullReport.missingItems).toHaveLength(0)
    expect(fullReport.canPublishActive).toBe(true)
  })

  it('4. 纯领域模型批量预检：精确分流 QUALIFIED / BELOW_THRESHOLD / FIELD_ANOMALY，发布载荷严禁混入不达标条目', async () => {
    const model = (await import('@/app/products/new-sku/new-sku-model')) as unknown as NewSkuModelModule

    const qualifiedCandidate: BatchSkuCandidateRow = {
      rowId: 'row-1',
      packCode: 'lighting',
      nameZh: '200W 仓储高天棚工矿灯',
      sku: 'HB-200W-OK',
      modelNo: 'UFO-200-OK',
      slug: 'warehouse-ufo-high-bay-200w',
      moq: '50',
      originCountry: 'CN',
      specs: {
        wattage: '200',
        luminous_flux: '30000',
        color_temperature_cct: '4000K / 5000K',
        cri_ra: 'ra80',
      },
      sourceProofKind: 'TEST_REPORT',
      sourceEvidenceRef: 'TUV-LM79-2026-09',
      sourceConfirmed: true,
      hasPrimaryImage: true,
      primaryMediaAlt: '200W UFO high bay front luminaire photo',
      datasheetAttached: true,
      cartonDimensionsMm: '380x380x190',
      grossWeightKg: '4.2',
      unitsPerCarton: '1',
      copyTitleEn: '200W UFO LED High Bay Light',
      copyTitleZhCn: '200W 仓储高天棚工矿灯',
      copyTitleZhTw: '200W 倉儲高天棚工礦燈',
    }

    const belowThresholdCandidate: BatchSkuCandidateRow = {
      ...model.createEmptyNewSkuDraft('lighting'),
      rowId: 'row-2',
      nameZh: '100W 待补规格投光灯',
      sku: 'FL-100W-HOLD',
      modelNo: 'FL-100',
      slug: 'flood-light-100w-hold',
      moq: '100',
      originCountry: 'CN',
      copyTitleEn: '100W Flood Light',
      copyTitleZhCn: '',
      copyTitleZhTw: '',
    }

    const anomalyCandidate: BatchSkuCandidateRow = {
      ...qualifiedCandidate,
      rowId: 'row-3',
      nameZh: '字段异常路灯',
      sku: 'SL-ERR-99',
      slug: 'INVALID SLUG WITH SPACES!!',
      grossWeightKg: '-5',
      copyTitleEn: 'Street Light Anomaly',
    }

    const summary = model.evaluateBatchSkuPreflight([qualifiedCandidate, belowThresholdCandidate, anomalyCandidate], 'lighting')
    expect(summary.totalCount).toBe(3)
    expect(summary.qualifiedCount).toBe(1)
    expect(summary.belowThresholdCount).toBe(1)
    expect(summary.anomalyCount).toBe(1)
    expect(summary.heldCount).toBe(2)

    expect(summary.publishPayload.items).toHaveLength(1)
    expect(summary.publishPayload.items[0]?.sku).toBe('HB-200W-OK')
    expect(summary.publishPayload.items.some((item) => item.sku === 'FL-100W-HOLD')).toBe(false)
    expect(summary.publishPayload.items.some((item) => item.sku === 'SL-ERR-99')).toBe(false)

    // 校验管道文本解析器能正确解析多行导入文本
    const rawTsv = [
      'HB-240W-PRO\t240W 高效工矿灯\thigh-bay-240w-pro\tlighting\t50\tCN\t240|36000|5000K|ra80\tTEST_REPORT\tIES-2026-77\ttrue\ttrue\t240W high bay main photo\t420x420x210\t5.1\t1\t240W Industrial High Bay',
      'HB-BAD-01\t异常条目\tInvalid_Slug!!\tlighting\t-10\tCN\t\tNONE\t\tfalse\tfalse\t\tbad-dim\t0\t0\t',
    ].join('\n')
    const parsedRows = model.parseBatchImportText(rawTsv, 'lighting')
    expect(parsedRows).toHaveLength(2)
    const parsedSummary = model.evaluateBatchSkuPreflight(parsedRows, 'lighting')
    expect(parsedSummary.qualifiedCount).toBe(1)
    expect(parsedSummary.anomalyCount).toBe(1)
    expect(parsedSummary.publishPayload.items.map((i) => i.sku)).toEqual(['HB-240W-PRO'])
  })

  it('5. page.tsx 会话守卫、未开通本地工作区守卫、AppShell current="/products"、全 DOM 零 36 位 UUID 与 min-h-11 触控目标', async () => {
    const fetchMock = createNewSkuFetchMock()
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }

    // 未开通本地演示工作区：渲染 LocalDemoNotice，不发起商户数据接口请求
    demoGuardMock.mockResolvedValueOnce(true)
    const demoEl = await NewSkuPage()
    await mountWithIntl(demoEl)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()

    await act(async () => {
      root?.unmount()
      root = null
    })

    // 正式会话工作区
    demoGuardMock.mockResolvedValue(false)
    const liveEl = await NewSkuPage()
    await mountWithIntl(liveEl)

    expect(UUID_RE.test(host.innerHTML)).toBe(false)
    expect(host.querySelector('h1')).not.toBeNull()

    const interactiveControls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])'))
    expect(interactiveControls.length).toBeGreaterThan(8)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件 ${ctrl.tagName}#${ctrl.id} 缺少 min-h-11 或 size-11`).toMatch(/\b(?:min-h-11|size-11)\b/)
    }
  })

  it('6. 单品新建完整度门禁（B4-08）：低于门槛严格锁定上架并列出缺项，支持先存草稿，补齐达标后解锁上架及 404/501 诚实降级', async () => {
    const seenCreates: Record<string, unknown>[] = []
    const seenPatches: Array<{ productId: string; body: Record<string, unknown> }> = []
    let degradePublishPatch = true

    const fetchMock = createNewSkuFetchMock({
      onCreateProduct: (body) => {
        seenCreates.push(body)
        return jsonResponse(
          {
            product: {
              id: RAW_PRODUCT_UUID_2,
              sku: body.sku ?? 'HB-300W-NEW',
              nameZh: body.nameZh ?? '300W 工矿灯',
              slug: body.slug ?? 'ufo-high-bay-300w',
              status: body.status ?? 'DRAFT',
            },
          },
          201,
        )
      },
      onPatchBasic: (productId, body) => {
        seenPatches.push({ productId, body })
        if (degradePublishPatch) {
          return jsonResponse({ error: 'not_implemented' }, 501)
        }
        return jsonResponse({ product: { id: productId, status: 'ACTIVE' } }, 200)
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }
    await mountWithIntl(await NewSkuPage())

    // 初始状态：完整度低于门槛，阻断上架按钮
    const gateBox = host.querySelector('[data-completeness-gate]')
    expect(gateBox?.getAttribute('data-completeness-gate')).toBe('blocked')
    const publishBtn = requireElement<HTMLButtonElement>(host, 'button[data-action="publish-active-sku"]')
    const draftBtn = requireElement<HTMLButtonElement>(host, 'button[data-action="save-draft-sku"]')
    expect(publishBtn.disabled).toBe(true)
    expect(host.querySelectorAll('[data-missing-checklist] [data-missing-field]').length).toBeGreaterThan(4)

    // 填写基础身份后可先存为草稿（DRAFT），但上架仍被严格阻断
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-name'), '300W 工业高天棚工矿灯')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-code'), 'HB-300W-NEW')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-model-no'), 'UFO-300')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-slug'), 'ufo-high-bay-300w')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-moq'), '50')
    setSelectValue(requireElement<HTMLSelectElement>(host, '#new-sku-origin'), 'CN')
    await flushUi()

    expect(publishBtn.disabled).toBe(true)
    expect(draftBtn.disabled).toBe(false)

    await act(async () => {
      draftBtn.click()
    })
    await flushUi()

    expect(seenCreates).toHaveLength(1)
    expect(seenCreates[0]?.status).toBe('DRAFT')
    expect(host.querySelector('[data-sku-save-receipt]')?.textContent).toMatch(/PRD-[A-Z0-9]{6}/)
    expect(UUID_RE.test(host.innerHTML)).toBe(false)

    // 补齐行业包必填规格、来源证明、主图媒体、包装物流信息后达标解锁上架
    setInputValue(requireElement<HTMLInputElement>(host, '[data-spec-input="wattage"]'), '300')
    setInputValue(requireElement<HTMLInputElement>(host, '[data-spec-input="luminous_flux"]'), '45000')
    setInputValue(requireElement<HTMLInputElement>(host, '[data-spec-input="color_temperature_cct"]'), '5000K')
    setInputValue(requireElement<HTMLInputElement>(host, '[data-spec-input="cri_ra"]'), 'ra80')

    setSelectValue(requireElement<HTMLSelectElement>(host, '#new-sku-source-kind'), 'TEST_REPORT')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-source-ref'), 'UL-LM79-2026-300')
    toggleCheckbox(requireElement<HTMLInputElement>(host, '#new-sku-source-confirmed'), true)

    toggleCheckbox(requireElement<HTMLInputElement>(host, '#new-sku-primary-image'), true)
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-media-alt'), '300W UFO high bay luminaire front photo')
    toggleCheckbox(requireElement<HTMLInputElement>(host, '#new-sku-datasheet'), true)

    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-carton-dim'), '450x450x220')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-gross-weight'), '6.4')
    setInputValue(requireElement<HTMLInputElement>(host, '#new-sku-units-carton'), '1')
    await flushUi()

    expect(host.querySelector('[data-completeness-gate]')?.getAttribute('data-completeness-gate')).toBe('passed')
    expect(host.querySelectorAll('[data-missing-checklist] [data-missing-field]')).toHaveLength(0)
    expect(publishBtn.disabled).toBe(false)

    // 第一次点击上架：后端返回 501 时诚实降级并保留已填数据
    await act(async () => {
      publishBtn.click()
    })
    await flushUi()

    expect(seenPatches).toHaveLength(1)
    expect(seenPatches[0]?.productId).toBe(RAW_PRODUCT_UUID_2)
    expect(seenPatches[0]?.body.status).toBe('ACTIVE')
    expect(host.querySelector('[data-api-degraded="publish"]')).not.toBeNull()
    expect(requireElement<HTMLInputElement>(host, '#new-sku-name').value).toBe('300W 工业高天棚工矿灯')

    // 后端恢复 200 后再次上架成功
    degradePublishPatch = false
    await act(async () => {
      publishBtn.click()
    })
    await flushUi()

    expect(seenPatches).toHaveLength(2)
    expect(host.querySelector('[data-api-degraded="publish"]')).toBeNull()
    expect(host.querySelector('[data-sku-save-receipt]')?.textContent).toMatch(/PRD-[A-Z0-9]{6}/)
    expect(UUID_RE.test(host.innerHTML)).toBe(false)
  })

  it('7. 批量导入/建档预检交互：过滤隔离不达标与字段异常条目，预览合格批量文案，发布载荷严禁混入不合格项', async () => {
    const seenBatchPayloads: Record<string, unknown>[] = []
    let batchStatus: 201 | 404 = 404

    const fetchMock = createNewSkuFetchMock({
      onBatchPublish: (body) => {
        seenBatchPayloads.push(body)
        if (batchStatus === 404) return jsonResponse({ error: 'not_found' }, 404)
        return jsonResponse({ batchId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', publishedCount: 1 }, 201)
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }
    await mountWithIntl(await NewSkuPage())

    const batchTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-workbench-tab="batch"]')
    await act(async () => {
      batchTab.click()
    })
    await flushUi()

    // 载入内置三行对照模板（包含合格条目、完整度未达标条目、字段异常条目）
    const loadTplBtn = requireElement<HTMLButtonElement>(host, 'button[data-action="load-batch-template"]')
    await act(async () => {
      loadTplBtn.click()
    })
    await flushUi()

    // 语义化桌面表格与移动端卡片同时具备完整预检分流标记
    const table = requireElement<HTMLTableElement>(host, 'table[data-batch-preflight-table]')
    expect(table.querySelector('caption')).not.toBeNull()
    expect(table.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(4)
    expect(table.querySelectorAll('tbody th[scope="row"]').length).toBeGreaterThanOrEqual(3)
    expect(host.querySelector('[data-batch-mobile-cards]')).not.toBeNull()

    const qualifiedRows = host.querySelectorAll('[data-batch-preflight-table] [data-batch-verdict="QUALIFIED"]')
    const belowRows = host.querySelectorAll('[data-batch-preflight-table] [data-batch-verdict="BELOW_THRESHOLD"]')
    const anomalyRows = host.querySelectorAll('[data-batch-preflight-table] [data-batch-verdict="FIELD_ANOMALY"]')
    expect(qualifiedRows.length).toBeGreaterThanOrEqual(1)
    expect(belowRows.length).toBeGreaterThanOrEqual(1)
    expect(anomalyRows.length).toBeGreaterThanOrEqual(1)

    const heldSkus = Array.from(
      host.querySelectorAll<HTMLElement>(
        '[data-batch-preflight-table] [data-batch-verdict="BELOW_THRESHOLD"], [data-batch-preflight-table] [data-batch-verdict="FIELD_ANOMALY"]',
      ),
    ).map((el) => el.getAttribute('data-batch-row-sku'))

    // 批量文案与发布预览区仅展示合格 SKU，绝不展示被拦截 SKU
    const previewSkus = Array.from(host.querySelectorAll<HTMLElement>('[data-batch-copy-preview] [data-preview-sku]')).map((el) =>
      el.getAttribute('data-preview-sku'),
    )
    expect(previewSkus.length).toBe(qualifiedRows.length)
    for (const heldSku of heldSkus) {
      expect(previewSkus).not.toContain(heldSku)
    }

    // 点击批量发布：首先验证 404 诚实降级且请求体仅含合格条目
    const submitBatchBtn = requireElement<HTMLButtonElement>(host, 'button[data-action="submit-qualified-batch"]')
    expect(submitBatchBtn.disabled).toBe(false)
    await act(async () => {
      submitBatchBtn.click()
    })
    await flushUi()

    expect(seenBatchPayloads).toHaveLength(1)
    const sentItems = (seenBatchPayloads[0]?.items ?? []) as Array<{ sku: string }>
    expect(sentItems.length).toBe(qualifiedRows.length)
    for (const heldSku of heldSkus) {
      expect(sentItems.some((item) => item.sku === heldSku)).toBe(false)
    }
    expect(host.querySelector('[data-batch-publish-degraded="true"]')).not.toBeNull()

    // 接口就绪返回 201 时展示脱敏批次发布回执
    batchStatus = 201
    await act(async () => {
      submitBatchBtn.click()
    })
    await flushUi()

    expect(seenBatchPayloads).toHaveLength(2)
    expect(host.querySelector('[data-batch-publish-degraded="true"]')).toBeNull()
    expect(host.querySelector('[data-batch-publish-receipt]')?.textContent).toMatch(/BAT-[A-Z0-9]{6}/)
    expect(UUID_RE.test(host.innerHTML)).toBe(false)
  })

  it('8. 三语（en / zh-CN / zh-TW）标签页文案编辑与产品文件资产复用：三语均能独立读取与 PUT 保存，资产 ID 全量脱敏', async () => {
    const savedCopyRequests: Array<{ productId: string; locale: string; body: Record<string, unknown> }> = []
    const fetchMock = createNewSkuFetchMock({
      onPutCopy: (productId, locale, body) => {
        savedCopyRequests.push({ productId, locale, body })
        return jsonResponse({ changed: true }, 200)
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }
    await mountWithIntl(await NewSkuPage())

    const copyWorkbenchTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-workbench-tab="copy"]')
    await act(async () => {
      copyWorkbenchTab.click()
    })
    await flushUi()

    // 产品文件面板已加载 /api/merchant/products/:id/assets 并完成 UUID 脱敏
    const assetRows = host.querySelectorAll('[data-product-assets-panel] [data-asset-ref]')
    expect(assetRows.length).toBe(2)
    expect(assetRows[0]?.getAttribute('data-asset-ref')).toMatch(/^AST-[A-Z0-9]{6}$/)
    expect(UUID_RE.test(host.innerHTML)).toBe(false)

    // 默认 en 标签页已回填已存英文文案，修改并保存 en
    const enTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="en"]')
    const zhCnTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="zh-CN"]')
    const zhTwTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="zh-TW"]')
    expect(enTab.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-active-copy-editor="en"]')?.getAttribute('lang')).toBe('en')

    const enTitle = requireElement<HTMLInputElement>(host, '#copy-title-input')
    expect(enTitle.value).toBe('Industrial UFO High Bay 200W')
    setInputValue(enTitle, 'Industrial UFO High Bay 200W Pro')
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="save-locale-copy"]').click()
    })
    await flushUi()

    // 切换到 zh-CN 填写并保存
    await act(async () => {
      zhCnTab.click()
    })
    await flushUi()
    expect(zhCnTab.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-active-copy-editor="zh-CN"]')?.getAttribute('lang')).toBe('zh-CN')

    setInputValue(requireElement<HTMLInputElement>(host, '#copy-title-input'), '200W 工业级高天棚工矿灯')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-description-input'), '压铸铝一体散热灯体，适用于高挑空物流仓与装配车间。')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-selling-points-input'), '整灯光效 150 lm/W\nIP65 防护等级')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-applications-input'), '物流仓储中心\n重工制造车间')
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="save-locale-copy"]').click()
    })
    await flushUi()

    // 切换到 zh-TW 填写并保存
    await act(async () => {
      zhTwTab.click()
    })
    await flushUi()
    expect(zhTwTab.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-active-copy-editor="zh-TW"]')?.getAttribute('lang')).toBe('zh-TW')

    setInputValue(requireElement<HTMLInputElement>(host, '#copy-title-input'), '200W 工業級高天棚工礦燈')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-description-input'), '壓鑄鋁一體散熱燈體，適用於高挑空物流倉與裝配車間。')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-selling-points-input'), '整燈光效 150 lm/W\nIP65 防護等級')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-applications-input'), '物流倉儲中心')
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="save-locale-copy"]').click()
    })
    await flushUi()

    expect(savedCopyRequests).toHaveLength(3)
    expect(savedCopyRequests.map((r) => r.locale)).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(savedCopyRequests[0]?.productId).toBe(RAW_PRODUCT_UUID_1)
    expect((savedCopyRequests[0]?.body.expected as ProductLocaleCopyApiSnapshot | null)?.title).toBe('Industrial UFO High Bay 200W')
    expect((savedCopyRequests[0]?.body.next as ProductLocaleCopyApiSnapshot).title).toBe('Industrial UFO High Bay 200W Pro')
    expect(savedCopyRequests[1]?.body.expected).toBeNull()
    expect((savedCopyRequests[1]?.body.next as ProductLocaleCopyApiSnapshot).sellingPoints).toEqual(['整灯光效 150 lm/W', 'IP65 防护等级'])
    expect((savedCopyRequests[2]?.body.next as ProductLocaleCopyApiSnapshot).locale).toBe('zh-TW')
    expect(host.querySelector('[data-copy-save-receipt="zh-TW"]')).not.toBeNull()
  })

  it('9. B-005 诚实降级铁律：AI 文案接口返回 404/501 时绝不伪造自动翻译结果，文案保存 404/501 时保留手填内容', async () => {
    const fetchMock = createNewSkuFetchMock({
      onAiDraft: () => jsonResponse({ error: 'not_implemented' }, 501),
      onPutCopy: () => jsonResponse({ error: 'not_found' }, 404),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }
    await mountWithIntl(await NewSkuPage())

    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-workbench-tab="copy"]').click()
    })
    await flushUi()

    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="zh-TW"]').click()
    })
    await flushUi()

    // 空输入下请求 AI 起草：返回 501，输入框必须保持为空，绝不伪造翻译文本
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="request-ai-copy"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-ai-copy-degraded="manual"]')).not.toBeNull()
    expect(requireElement<HTMLInputElement>(host, '#copy-title-input').value).toBe('')
    expect(requireElement<HTMLTextAreaElement>(host, '#copy-description-input').value).toBe('')
    expect(requireElement<HTMLTextAreaElement>(host, '#copy-selling-points-input').value).toBe('')

    // 手动输入文案后再次触发 AI 降级与 PUT 404：手填文本必须逐字保留
    setInputValue(requireElement<HTMLInputElement>(host, '#copy-title-input'), '手填繁體產品標題')
    setInputValue(requireElement<HTMLTextAreaElement>(host, '#copy-description-input'), '手填繁體規格說明正文')

    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="request-ai-copy"]').click()
    })
    await flushUi()
    expect(requireElement<HTMLInputElement>(host, '#copy-title-input').value).toBe('手填繁體產品標題')
    expect(requireElement<HTMLTextAreaElement>(host, '#copy-description-input').value).toBe('手填繁體規格說明正文')

    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[data-action="save-locale-copy"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-copy-save-degraded="true"]')).not.toBeNull()
    expect(requireElement<HTMLInputElement>(host, '#copy-title-input').value).toBe('手填繁體產品標題')
    expect(requireElement<HTMLTextAreaElement>(host, '#copy-description-input').value).toBe('手填繁體規格說明正文')
  })

  it('10. 英文界面（locale="en"）三面板全流程零中文残留，三语标签页支持键盘 ArrowRight/ArrowLeft 导航', async () => {
    activeLocale = 'en'
    const fetchMock = createNewSkuFetchMock({ productNameOverride: '200W High Bay Luminaire' })
    vi.stubGlobal('fetch', fetchMock)

    const { default: NewSkuPage } = (await import('@/app/products/new-sku/page')) as {
      default: () => Promise<ReactElement>
    }
    await mountWithIntl(await NewSkuPage(), 'en')

    // 单品门禁面板零中文残留（忽略顶栏语言切换器自身的本地化语言名选项，仅断言 main 工作区）
    const mainEl = host.querySelector('main') ?? host
    expect(CJK_RE.test(mainEl.textContent ?? '')).toBe(false)

    // 批量预检面板零中文残留
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-workbench-tab="batch"]').click()
    })
    await flushUi()
    expect(CJK_RE.test(mainEl.textContent ?? '')).toBe(false)

    // 三语文案面板零中文残留，且键盘左右方向键可切换语种标签
    await act(async () => {
      requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-workbench-tab="copy"]').click()
    })
    await flushUi()
    expect(CJK_RE.test(mainEl.textContent ?? '')).toBe(false)

    const enTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="en"]')
    const zhCnTab = requireElement<HTMLButtonElement>(host, 'button[role="tab"][data-copy-locale-tab="zh-CN"]')
    await act(async () => {
      enTab.focus()
      enTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await flushUi()
    expect(zhCnTab.getAttribute('aria-selected')).toBe('true')
    expect(UUID_RE.test(host.innerHTML)).toBe(false)
  })
})
