// @vitest-environment happy-dom
// CT-VARIANT-PRICE-VALIDITY 独立验收锁测（J2-03 TDD 先行 · UI-CT-02b / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/products/variants/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 variant-price-validity-model.ts、variant-specs-table.tsx、variant-price-validity-panel.tsx、variant-workbench.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍结构与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 100vw/w-screen、零 <ul> 包裹 checkbox/radio、零 role="tab" 带 aria-controls、zh-CN/en 键集 100% 对称、英文零中文残留、零内部代号泄漏；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈泄漏；
// 4. 纯领域模型：36 位 UUID 全量脱敏、严格公历日期校验（含闰年校验）、整数最小货币单位解析（严禁伪造 0.00）、型号规格来源上架门禁、价格有效期临期提醒（<=7 天）与到期自动切换询盘模式（RFQ，不输出过期价与内部成本/底价）；
// 5. 页面会话与本地演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell current="/products/variants"，全 DOM 零 36 位 UUID 泄漏；
// 6. 内置 4 套跨品类行业包示例（lighting 照明 T3 / appliance 小家电 AF2 / industrial_hardware 工业五金 PL66 / home_outdoor 家居户外 W8）单行 tablist 键盘切换与目录资料/草稿视图切换；
// 7. 按型号（SKU / Variant）规格参数与来源标记核对：缺来源型号阻断公开上架并给出明确双语引导，补齐可核验来源后解除阻断，桌面语义化 <table> + 390px 卡片双形态无横向溢出；
// 8. 公开价格有效期（validUntil）配置、7 天临期提醒、到期自动转询盘（RFQ，零过期价、零 0.00、零内部成本泄漏）与交互后校验错误播报；
// 9. 诚实接通后端 API（GET /api/merchant/products、GET .../variants 含游标翻页、PATCH .../pricing）及 401/503 错误重试与 404/501 诚实降级提示；
// 10. 英文（en）全链路零中文残留与全交互控件 min-h-11（>=44px）触控目标核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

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
const VARIANTS_DIR = resolve(HERE, '../src/app/products/variants')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/

const FIXED_NOW_MS = Date.parse('2026-12-16T12:00:00.000Z')
const FIXED_TODAY = '2026-12-16'
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_PRODUCT_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_VARIANT_A_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_VARIANT_B_UUID = '55555555-6666-4777-8888-999999999999'

type VariantSpecSourceKind = 'TEST_REPORT' | 'FACTORY_MEASURED' | 'CONFIRMED_FACT' | 'MISSING'
type IndustrySampleKey = 'lighting' | 'appliance' | 'industrial_hardware' | 'home_outdoor'
type PriceConfigMode = 'TIERED_PUBLIC' | 'RANGE_REFERENCE' | 'INQUIRY_ONLY'
type SupportedCurrency = 'USD' | 'EUR' | 'GBP' | 'CNY'
type PriceValidityState = 'VALID' | 'EXPIRING_SOON' | 'EXPIRED_AUTO_RFQ' | 'UNSET_VALIDITY' | 'MANUAL_RFQ'

interface VariantWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
}

interface VariantSpecEntry {
  readonly attributeKey: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string
  readonly valueEn: string
  readonly requiredByPack: boolean
  readonly sourceKind: VariantSpecSourceKind
  readonly sourceRef: string | null
}

interface VariantWorkbenchItem {
  readonly variantRef: string
  readonly sku: string
  readonly modelNo: string
  readonly titleZh: string
  readonly titleEn: string
  readonly sortOrder: number
  readonly specs: readonly VariantSpecEntry[]
  readonly publicListed: boolean
}

interface PriceTierEntry {
  readonly minQty: number
  readonly unitPriceMinor: number
}

interface VariantPriceConfig {
  readonly configuredMode: PriceConfigMode
  readonly currency: SupportedCurrency
  readonly tiers: readonly PriceTierEntry[]
  readonly rangeMinMinor: number | null
  readonly rangeMaxMinor: number | null
  readonly validUntil: string | null
  readonly internalCostMinor: number | null
  readonly internalFloorMinor: number | null
}

interface IndustryPackSampleBundle {
  readonly key: IndustrySampleKey
  readonly packCode: string
  readonly modelCode: string
  readonly productRef: string
  readonly productNameZh: string
  readonly productNameEn: string
  readonly categoryNameZh: string
  readonly categoryNameEn: string
  readonly variants: readonly VariantWorkbenchItem[]
  readonly priceConfig: VariantPriceConfig
}

interface VariantPublishGateEvaluation {
  readonly canPublishPublicly: boolean
  readonly status: 'READY_FOR_PUBLIC' | 'BLOCKED_MISSING_SOURCE' | 'BLOCKED_NO_SPECS'
  readonly verifiedCount: number
  readonly totalCount: number
  readonly missingSourceKeys: readonly string[]
  readonly missingRequiredPackKeys: readonly string[]
}

interface PriceValidityEvaluation {
  readonly validityState: PriceValidityState
  readonly effectivePublicMode: 'PUBLIC_PRICE' | 'RFQ'
  readonly degradedDueToExpiry: boolean
  readonly daysRemaining: number | null
  readonly publicPriceText: string | null
}

interface BuyerStorefrontProjection {
  readonly variantRef: string
  readonly sku: string
  readonly variantPublicVisible: boolean
  readonly buyerPriceMode: 'PUBLIC_PRICE' | 'RFQ' | 'HIDDEN'
  readonly emittedPriceText: string | null
  readonly emittedJsonLdOffer: boolean
}

interface NormalizedLiveProductSummary {
  readonly apiProductId: string
  readonly productRef: string
  readonly sku: string
  readonly modelNo: string
  readonly nameZh: string
  readonly slug: string
  readonly status: string
  readonly priceDisplay: string
}

interface VariantPriceValidityModelModule {
  readonly PRICE_EXPIRING_REMINDER_DAYS: number
  readonly VARIANT_SPEC_SOURCE_KINDS: readonly VariantSpecSourceKind[]
  readonly INDUSTRY_SAMPLE_KEYS: readonly IndustrySampleKey[]
  readonly PRICE_CONFIG_MODES: readonly PriceConfigMode[]
  readonly SUPPORTED_CURRENCIES: readonly SupportedCurrency[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly buildVariantWorkspaceContext: (input?: { rawTenantId?: string; rawUserId?: string }) => VariantWorkspaceContext
  readonly toUtcIsoDate: (nowMs: number) => string
  readonly addUtcCalendarDays: (baseIsoDate: string, offsetDays: number) => string
  readonly validateIsoCalendarDate: (
    raw: string,
  ) => { ok: true; isoDate: string } | { ok: false; errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'INVALID_CALENDAR_DATE' }
  readonly utcCalendarDaysDiff: (fromIsoDate: string, toIsoDate: string) => number
  readonly parseMajorPriceToMinor: (raw: string) => { ok: true; minor: number } | { ok: false; errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE_ZERO' }
  readonly formatMinorAmount: (minor: number, currency: SupportedCurrency) => string
  readonly evaluateVariantPublishGate: (variant: Pick<VariantWorkbenchItem, 'specs'>) => VariantPublishGateEvaluation
  readonly evaluatePriceValidity: (config: VariantPriceConfig, todayIsoDate: string, reminderWindowDays?: number) => PriceValidityEvaluation
  readonly buildBuyerStorefrontProjection: (
    variant: VariantWorkbenchItem,
    config: VariantPriceConfig,
    todayIsoDate: string,
    reminderWindowDays?: number,
  ) => BuyerStorefrontProjection
  readonly buildIndustrySampleBundles: (todayIsoDate: string) => Readonly<Record<IndustrySampleKey, IndustryPackSampleBundle>>
  readonly normalizeLiveProductsPayload: (payload: unknown) => { ok: true; products: readonly NormalizedLiveProductSummary[] } | { ok: false }
  readonly normalizeLiveVariantsPayload: (
    payload: unknown,
  ) => { ok: true; variants: readonly VariantWorkbenchItem[]; nextCursor: string | null } | { ok: false }
}

interface VariantWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: VariantWorkspaceContext
  readonly nowMs?: number
}

interface VariantWorkbenchModule {
  readonly VariantWorkbench: ComponentType<VariantWorkbenchProps>
}

interface VariantPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadVariantsModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(VARIANTS_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  descriptor?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('CT-VARIANT-PRICE-VALIDITY · 按型号核对规格来源、公开价格有效期与跨品类样例工作台（UI-CT-02b）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    demoGuardMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(node: ReactNode, locale: EnabledAdminLocale = activeLocale) {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale] }, node))
    })
  }

  it('1. 独占目录架构齐全：page/loading/error、无 use client 纯模型、组件与双语字典均就位', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'variant-price-validity-model.ts',
      'variant-specs-table.tsx',
      'variant-price-validity-panel.tsx',
      'variant-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const fileName of requiredFiles) {
      expect(existsSync(join(VARIANTS_DIR, fileName)), `缺少必需文件 ${fileName}`).toBe(true)
    }

    const modelSource = stripComments(readFileSync(join(VARIANTS_DIR, 'variant-price-validity-model.ts'), 'utf8'))
    expect(modelSource).not.toMatch(/['"]use client['"]/)

    const errorSource = readFileSync(join(VARIANTS_DIR, 'error.tsx'), 'utf8')
    expect(errorSource.trimStart().startsWith("'use client'") || errorSource.trimStart().startsWith('"use client"')).toBe(true)

    const pageSource = readFileSync(join(VARIANTS_DIR, 'page.tsx'), 'utf8')
    expect(pageSource).toContain('requireSession')
    expect(pageSource).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSource).toContain('AppShell')
  })

  it('2. Tokens v2、MWG 无障碍结构与双语字典卫生：零硬编码色值、零原始色板类、零内部代号泄漏、中英键 100% 对称', () => {
    const sourceFiles = readdirSync(VARIANTS_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(sourceFiles.length).toBeGreaterThanOrEqual(7)

    const rawPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/
    const hexOrRgbRe = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/

    for (const fileName of sourceFiles) {
      const stripped = stripComments(readFileSync(join(VARIANTS_DIR, fileName), 'utf8'))
      expect(stripped, `${fileName} 禁止硬编码 hex/rgb/hsl 色值`).not.toMatch(hexOrRgbRe)
      expect(stripped, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(rawPaletteRe)
      expect(stripped, `${fileName} 禁止 100vw 或 w-screen`).not.toMatch(/\b100vw\b|\bw-screen\b/)
      expect(stripped, `${fileName} 禁止用 <ul> 包裹 radio/checkbox`).not.toMatch(/<ul[\s\S]*?type=["'](?:radio|checkbox)["']/)
      expect(stripped, `${fileName} role="tab" 禁止带 aria-controls`).not.toMatch(/role=["']tab["'][^>]*aria-controls=/)
    }

    const zhRaw = JSON.parse(readFileSync(join(VARIANTS_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(VARIANTS_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenCodes = /\b(?:B4-05|B4-03|UI-CT-02b|CT-VARIANT-PRICE-VALIDITY|B-005|B-006|R1|R3)\b/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN#${k} 不可为空`).not.toBe('')
      expect(v, `zh-CN#${k} 不得泄露内部编号`).not.toMatch(forbiddenCodes)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en#${k} 不可为空`).not.toBe('')
      expect(v, `en#${k} 英文不得残留中文`).not.toMatch(CJK_RE)
      expect(v, `en#${k} 不得泄露内部编号`).not.toMatch(forbiddenCodes)
    }
  })

  it('3. 路由 loading.tsx 与 error.tsx：无障碍骨架屏、motion-reduce 与安全错误恢复边界（零堆栈泄露）', async () => {
    const loadingMod = await loadVariantsModule<{ default: () => Promise<ReactElement> | ReactElement }>('loading.tsx')
    const errorMod = await loadVariantsModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      activeLocale = locale
      const loadingEl = await loadingMod.default()
      await mountWithIntl(loadingEl, locale)
      const loadingSection = host.querySelector('[data-route-state="loading"]')
      expect(loadingSection).toBeTruthy()
      expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('progress')).toBeTruthy()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') {
        expect(host.textContent).not.toMatch(CJK_RE)
      }
    }

    const resetSpy = vi.fn()
    const sensitiveError = Object.assign(new Error('FATAL_PG_SECRET_CONNECTION_STRING_LEAK'), {
      digest: 'ERR_VAR_2026',
    })
    activeLocale = 'zh-CN'
    await mountWithIntl(h(errorMod.default, { error: sensitiveError, reset: resetSpy }), 'zh-CN')

    const alertBox = host.querySelector('[role="alert"]')
    expect(alertBox).toBeTruthy()
    expect(host.textContent).not.toContain('FATAL_PG_SECRET_CONNECTION_STRING_LEAK')
    expect(host.textContent).toContain('ERR_VAR_2026')

    const retryBtn = host.querySelector<HTMLButtonElement>('[data-route-action="retry"]')
    expect(retryBtn).toBeTruthy()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)

    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/products"]')
    expect(backLink).toBeTruthy()
    expect(backLink?.className).toContain('min-h-11')
  })

  it('4. 纯领域模型：UUID 脱敏、严格公历与闰年校验、防 0.00 价格解析、来源上架门禁与 B4-05 到期自动转 RFQ 投影', async () => {
    const model = await loadVariantsModule<VariantPriceValidityModelModule>('variant-price-validity-model.ts')

    expect(model.PRICE_EXPIRING_REMINDER_DAYS).toBe(7)
    expect(model.INDUSTRY_SAMPLE_KEYS).toEqual(['lighting', 'appliance', 'industrial_hardware', 'home_outdoor'])

    // UUID 脱敏
    expect(model.containsRawUuid(`tenant:${RAW_TENANT_UUID}`)).toBe(true)
    const redacted = model.redactRawUuid(RAW_PRODUCT_UUID, 'PRD')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted.startsWith('PRD-')).toBe(true)

    const ctx = model.buildVariantWorkspaceContext({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_USER_UUID })
    expect(ctx.workspaceRef).not.toMatch(UUID_RE)
    expect(ctx.accountRef).not.toMatch(UUID_RE)

    // 严格公历日期校验（拒绝平年 2 月 29 日与非法月日，允许真实闰年）
    expect(model.validateIsoCalendarDate('')).toEqual({ ok: false, errorCode: 'EMPTY' })
    expect(model.validateIsoCalendarDate('2026/12/20')).toEqual({ ok: false, errorCode: 'INVALID_FORMAT' })
    expect(model.validateIsoCalendarDate('2026-12-20T00:00:00Z')).toEqual({ ok: false, errorCode: 'INVALID_FORMAT' })
    expect(model.validateIsoCalendarDate('2025-02-29')).toEqual({ ok: false, errorCode: 'INVALID_CALENDAR_DATE' })
    expect(model.validateIsoCalendarDate('2100-02-29')).toEqual({ ok: false, errorCode: 'INVALID_CALENDAR_DATE' })
    expect(model.validateIsoCalendarDate('2026-04-31')).toEqual({ ok: false, errorCode: 'INVALID_CALENDAR_DATE' })
    expect(model.validateIsoCalendarDate('2028-02-29')).toEqual({ ok: true, isoDate: '2028-02-29' })

    // 整数最小货币单位解析：严禁 0 / 0.00 伪造价格
    expect(model.parseMajorPriceToMinor('')).toEqual({ ok: false, errorCode: 'EMPTY' })
    expect(model.parseMajorPriceToMinor('0')).toEqual({ ok: false, errorCode: 'NON_POSITIVE_ZERO' })
    expect(model.parseMajorPriceToMinor('0.00')).toEqual({ ok: false, errorCode: 'NON_POSITIVE_ZERO' })
    expect(model.parseMajorPriceToMinor('-10.00')).toEqual({ ok: false, errorCode: 'INVALID_FORMAT' })
    expect(model.parseMajorPriceToMinor('18.555')).toEqual({ ok: false, errorCode: 'INVALID_FORMAT' })
    expect(model.parseMajorPriceToMinor('18.50')).toEqual({ ok: true, minor: 1850 })
    expect(model.formatMinorAmount(1850, 'USD')).toBe('USD 18.50')

    // 4 套行业包示例与型号来源门禁
    const bundles = model.buildIndustrySampleBundles(FIXED_TODAY)
    const lightingReady = bundles.lighting.variants[0]!
    const lightingBlocked = bundles.lighting.variants[1]!
    expect(model.evaluateVariantPublishGate(lightingReady)).toMatchObject({
      canPublishPublicly: true,
      status: 'READY_FOR_PUBLIC',
      missingSourceKeys: [],
    })
    const blockedEval = model.evaluateVariantPublishGate(lightingBlocked)
    expect(blockedEval.canPublishPublicly).toBe(false)
    expect(blockedEval.status).toBe('BLOCKED_MISSING_SOURCE')
    expect(blockedEval.missingSourceKeys.length).toBeGreaterThan(0)

    // 价格有效期与 B4-05 到期自动切换 RFQ（当日及过去日期均降级 RFQ，绝不输出过期价或 0.00 或内部成本）
    const basePriceConfig: VariantPriceConfig = {
      configuredMode: 'TIERED_PUBLIC',
      currency: 'USD',
      tiers: [{ minQty: 100, unitPriceMinor: 2480 }],
      rangeMinMinor: null,
      rangeMaxMinor: null,
      validUntil: '2026-12-30',
      internalCostMinor: 1390,
      internalFloorMinor: 1750,
    }

    const validEval = model.evaluatePriceValidity(basePriceConfig, FIXED_TODAY)
    expect(validEval).toMatchObject({
      validityState: 'VALID',
      effectivePublicMode: 'PUBLIC_PRICE',
      degradedDueToExpiry: false,
      daysRemaining: 14,
    })
    expect(validEval.publicPriceText).toContain('24.80')
    expect(validEval.publicPriceText).not.toContain('13.90')
    expect(validEval.publicPriceText).not.toContain('17.50')

    const expiringEval = model.evaluatePriceValidity({ ...basePriceConfig, validUntil: '2026-12-23' }, FIXED_TODAY)
    expect(expiringEval).toMatchObject({
      validityState: 'EXPIRING_SOON',
      effectivePublicMode: 'PUBLIC_PRICE',
      degradedDueToExpiry: false,
      daysRemaining: 7,
    })

    for (const expiredDate of ['2026-12-16', '2026-12-12']) {
      const expiredEval = model.evaluatePriceValidity({ ...basePriceConfig, validUntil: expiredDate }, FIXED_TODAY)
      expect(expiredEval).toMatchObject({
        validityState: 'EXPIRED_AUTO_RFQ',
        effectivePublicMode: 'RFQ',
        degradedDueToExpiry: true,
        publicPriceText: null,
      })

      const projection = model.buildBuyerStorefrontProjection(lightingReady, { ...basePriceConfig, validUntil: expiredDate }, FIXED_TODAY)
      expect(projection).toEqual({
        variantRef: lightingReady.variantRef,
        sku: lightingReady.sku,
        variantPublicVisible: true,
        buyerPriceMode: 'RFQ',
        emittedPriceText: null,
        emittedJsonLdOffer: false,
      })
    }

    const hiddenProjection = model.buildBuyerStorefrontProjection(lightingBlocked, basePriceConfig, FIXED_TODAY)
    expect(hiddenProjection).toMatchObject({
      variantPublicVisible: false,
      buyerPriceMode: 'HIDDEN',
      emittedPriceText: null,
      emittedJsonLdOffer: false,
    })
  })

  it('5. page.tsx 会话守卫与未开通本地演示租户隔离：全 DOM 零 36 位 UUID 泄漏', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    requireSessionMock.mockResolvedValue({ tenantId: RAW_TENANT_UUID, userId: RAW_USER_UUID })
    demoGuardMock.mockResolvedValueOnce(true)

    const pageMod = await loadVariantsModule<VariantPageModule>('page.tsx')
    const demoEl = await pageMod.default()
    expect(demoEl.props.current).toBe('/products/variants')
    await mountWithIntl(demoEl.props.children, 'zh-CN')
    expect(host.querySelector('a[href="/onboarding"]')).toBeTruthy()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    demoGuardMock.mockResolvedValueOnce(false)
    const liveEl = await pageMod.default()
    await mountWithIntl(liveEl.props.children, 'zh-CN')
    expect(host.querySelector('[data-variant-workbench]')).toBeTruthy()
    expect(host.querySelector('a[href="/products"]')).toBeTruthy()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('6. 内置 4 套跨品类行业包示例（照明/小家电/工业五金/家居户外）键盘切换与目录/草稿双视图核对', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const { VariantWorkbench } = await loadVariantsModule<VariantWorkbenchModule>('variant-workbench.tsx')
    await mountWithIntl(h(VariantWorkbench, { locale: 'zh-CN', nowMs: FIXED_NOW_MS }), 'zh-CN')

    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'))
    expect(tabs).toHaveLength(4)
    expect(tabs.map((t) => t.dataset.packKey)).toEqual(['lighting', 'appliance', 'industrial_hardware', 'home_outdoor'])

    // 初始为照明 T3（7 天内临期提醒）
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-price-validity-state="EXPIRING_SOON"]')).toBeTruthy()
    expect(host.textContent).toContain('T3')

    // 键盘 ArrowRight 切换到小家电 AF2（已过期自动转 RFQ）
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-price-validity-state="EXPIRED_AUTO_RFQ"]')).toBeTruthy()
    expect(host.textContent).toContain('AF2')

    // 点击切换到工业五金 PL66（有效期内公开参考价）
    await act(async () => {
      tabs[2]?.click()
    })
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-price-validity-state="VALID"]')).toBeTruthy()
    expect(host.textContent).toContain('PL66')

    // 键盘 End 切换到家居户外 W8（手动询盘模式）
    await act(async () => {
      tabs[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(tabs[3]?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-price-validity-state="MANUAL_RFQ"]')).toBeTruthy()
    expect(host.textContent).toContain('W8')

    // 切换目录资料（CATALOG）与草稿（DRAFT）视图阶段
    const draftStageBtn = host.querySelector<HTMLButtonElement>('[data-stage-toggle="DRAFT"]')
    expect(draftStageBtn).toBeTruthy()
    await act(async () => {
      draftStageBtn?.click()
    })
    expect(host.querySelector('[data-active-view-stage="DRAFT"]')).toBeTruthy()
  })

  it('7. 按型号核对规格来源标记：无来源型号阻断公开上架并给出明确引导，补齐来源后可上架，移除来源立即撤回上架', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const { VariantWorkbench } = await loadVariantsModule<VariantWorkbenchModule>('variant-workbench.tsx')
    await mountWithIntl(h(VariantWorkbench, { locale: 'zh-CN', nowMs: FIXED_NOW_MS }), 'zh-CN')

    // 桌面语义化表格 + 移动端卡片容器并存且无溢出
    const table = host.querySelector('table')
    expect(table).toBeTruthy()
    expect(table?.querySelector('caption')).toBeTruthy()
    expect(table?.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(4)
    expect(table?.querySelectorAll('th[scope="row"]').length).toBeGreaterThanOrEqual(4)
    expect(host.querySelector('[data-mobile-spec-cards]')).toBeTruthy()

    // 切换到含待补充来源的第二个候选型号（T3-PRO-US）
    const variantButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-variant-select]'))
    expect(variantButtons.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      variantButtons[1]?.click()
    })

    const blockedAlert = host.querySelector('[data-publish-gate-blocked="true"]')
    expect(blockedAlert).toBeTruthy()
    expect(blockedAlert?.getAttribute('role')).toBe('alert')

    const publishBtn = host.querySelector<HTMLButtonElement>('[data-action="publish-variant"]')
    expect(publishBtn).toBeTruthy()
    expect(publishBtn?.disabled).toBe(true)
    expect(host.querySelector('[data-buyer-price-projection]')?.getAttribute('data-projection-mode')).toBe('HIDDEN')

    // 将所有 MISSING 来源标记补齐为检测报告 / 工厂实测
    const sourceSelects = Array.from(host.querySelectorAll<HTMLSelectElement>('select[data-spec-source-select]'))
    expect(sourceSelects.length).toBeGreaterThan(0)
    await act(async () => {
      for (const sel of sourceSelects) {
        if (sel.value === 'MISSING') {
          setNativeValue(sel, 'TEST_REPORT')
        }
      }
    })

    expect(host.querySelector('[data-publish-gate-blocked="true"]')).toBeNull()
    expect(publishBtn?.disabled).toBe(false)

    // 点击公开上架 -> 买家投影变为 PUBLIC_PRICE
    await act(async () => {
      publishBtn?.click()
    })
    expect(host.querySelector('[data-buyer-price-projection]')?.getAttribute('data-projection-mode')).toBe('PUBLIC_PRICE')

    // 若将任一规格改回待补充（MISSING），立即自动撤回公开上架并重新阻断
    await act(async () => {
      setNativeValue(sourceSelects[0]!, 'MISSING')
    })
    expect(host.querySelector('[data-publish-gate-blocked="true"]')).toBeTruthy()
    expect(publishBtn?.disabled).toBe(true)
    expect(host.querySelector('[data-buyer-price-projection]')?.getAttribute('data-projection-mode')).toBe('HIDDEN')
  })

  it('8. 公开价格有效期（validUntil）、到期自动切换询盘模式（RFQ，零过期价、零 0.00、零内部成本）与表单校验', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const { VariantWorkbench } = await loadVariantsModule<VariantWorkbenchModule>('variant-workbench.tsx')
    await mountWithIntl(h(VariantWorkbench, { locale: 'zh-CN', nowMs: FIXED_NOW_MS }), 'zh-CN')

    // 切到小家电 AF2（默认价格已于 2026-12-12 过期 -> EXPIRED_AUTO_RFQ）
    const applianceTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-pack-key="appliance"]')
    await act(async () => {
      applianceTab?.click()
    })

    expect(host.querySelector('[data-price-validity-state="EXPIRED_AUTO_RFQ"]')).toBeTruthy()
    const projectionCard = host.querySelector('[data-buyer-price-projection]')
    expect(projectionCard?.getAttribute('data-projection-mode')).toBe('RFQ')
    // 买家端编译投影绝不展示过期公开价 24.80，绝不伪造 0.00，也绝不泄露内部成本/底价
    expect(projectionCard?.textContent).not.toContain('24.80')
    expect(projectionCard?.textContent).not.toContain('0.00')

    // 输入非法平年闰日 2025-02-29 与 0.00 价格提交 -> 前端拦截并同步 aria-invalid="true" + aria-describedby
    const priceInput = host.querySelector<HTMLInputElement>('input[name="unitPriceMajor"]')!
    const dateInput = host.querySelector<HTMLInputElement>('input[name="validUntil"]')!
    const form = host.querySelector<HTMLFormElement>('form[data-price-validity-form]')!

    expect(priceInput.getAttribute('aria-invalid')).toBe('false')
    expect(dateInput.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      setNativeValue(priceInput, '0.00')
      setNativeValue(dateInput, '2025-02-29')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(priceInput.getAttribute('aria-invalid')).toBe('true')
    expect(priceInput.getAttribute('aria-describedby')).toBeTruthy()
    expect(dateInput.getAttribute('aria-invalid')).toBe('true')
    expect(dateInput.getAttribute('aria-describedby')).toBeTruthy()

    // 修正输入后立即清除错误状态并恢复有效公开价与 +30 天有效期
    await act(async () => {
      setNativeValue(priceInput, '26.50')
      setNativeValue(dateInput, '2027-02-15')
    })
    expect(priceInput.getAttribute('aria-invalid')).toBe('false')
    expect(dateInput.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(host.querySelector('[data-price-validity-state="VALID"]')).toBeTruthy()
    expect(host.querySelector('[data-buyer-price-projection]')?.getAttribute('data-projection-mode')).toBe('PUBLIC_PRICE')
    expect(host.querySelector('[data-buyer-price-projection]')?.textContent).toContain('26.50')
  })

  it('9. 诚实接通后端 API（列表 + 游标加载更多型号 + PATCH 价格有效期）及 503 重试与 404/501 降级提示', async () => {
    let productsCallCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'

      if (url === '/api/merchant/products' && method === 'GET') {
        productsCallCount += 1
        if (productsCallCount === 1) {
          return new Response(JSON.stringify({ error: 'external_unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: RAW_PRODUCT_UUID,
                categoryId: null,
                categoryNameZh: '工业照明',
                sku: 'HB-200W-MASTER',
                modelNo: 'HB-200',
                nameZh: '工矿灯旗舰系列',
                slug: 'high-bay-hb200',
                status: 'DRAFT',
                priceDisplay: 'AUTO',
                confirmedFactCount: 2,
                expiredFactCount: 0,
                mainAssetId: null,
                localesWithCopy: ['zh-CN', 'en'],
                revisionCount: 1,
                updatedAtIso: '2026-12-16T08:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (url === `/api/merchant/products/${RAW_PRODUCT_UUID}/variants` && method === 'GET') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: RAW_VARIANT_A_UUID,
                modelNo: 'HB-200-EU',
                sku: 'HB200-EU-5000K',
                optionValues: { power_w: 200, plug_type: 'EU' },
                sortOrder: 0,
              },
            ],
            nextCursor: RAW_VARIANT_A_UUID,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (url === `/api/merchant/products/${RAW_PRODUCT_UUID}/variants?after=${RAW_VARIANT_A_UUID}` && method === 'GET') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: RAW_VARIANT_B_UUID,
                modelNo: 'HB-200-US',
                sku: 'HB200-US-4000K',
                optionValues: { power_w: 200, plug_type: 'US' },
                sortOrder: 1,
              },
            ],
            nextCursor: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (url === `/api/merchant/products/${RAW_PRODUCT_UUID}/pricing` && method === 'PATCH') {
        return new Response(JSON.stringify({ error: 'not_implemented' }), {
          status: 501,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
    })

    vi.stubGlobal('fetch', fetchMock)

    const { VariantWorkbench } = await loadVariantsModule<VariantWorkbenchModule>('variant-workbench.tsx')
    await mountWithIntl(h(VariantWorkbench, { locale: 'zh-CN', nowMs: FIXED_NOW_MS }), 'zh-CN')

    // 首次请求返回 503 -> 诚实报错并提供重试按钮
    expect(host.querySelector('[data-live-sync-error]')).toBeTruthy()
    const retrySyncBtn = host.querySelector<HTMLButtonElement>('[data-action="retry-live-sync"]')!
    expect(retrySyncBtn).toBeTruthy()

    // 点击重试 -> 加载到真实商品 HB-200W-MASTER 与第一页型号 HB200-EU-5000K，且全 DOM 零 36 位 UUID
    await act(async () => {
      retrySyncBtn.click()
    })
    expect(host.textContent).toContain('HB200-EU-5000K')
    expect(host.innerHTML).not.toMatch(UUID_RE)
    // 后端未绑定来源的规格组合默认处于待补充（MISSING）阻断态，不伪造已核验事实
    expect(host.querySelector('[data-publish-gate-blocked="true"]')).toBeTruthy()

    // 点击加载更多游标分页型号 -> 拉取第二页 HB200-US-4000K，游标 UUID 不泄露到 DOM
    const loadMoreBtn = host.querySelector<HTMLButtonElement>('[data-action="load-more-variants"]')!
    expect(loadMoreBtn).toBeTruthy()
    await act(async () => {
      loadMoreBtn.click()
    })
    expect(host.textContent).toContain('HB200-US-4000K')
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 提交价格有效期保存 -> 触发 PATCH /api/merchant/products/<uuid>/pricing，收到 501 时诚实展示未连接降级提示
    const priceInput = host.querySelector<HTMLInputElement>('input[name="unitPriceMajor"]')!
    const dateInput = host.querySelector<HTMLInputElement>('input[name="validUntil"]')!
    const form = host.querySelector<HTMLFormElement>('form[data-price-validity-form]')!

    await act(async () => {
      setNativeValue(priceInput, '89.00')
      setNativeValue(dateInput, '2027-03-01')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    const degradedBanner = host.querySelector('[data-api-degraded="pricing-write-unconnected"]')
    expect(degradedBanner).toBeTruthy()
    expect(degradedBanner?.getAttribute('role')).toBe('status')
    expect(priceInput.value).toBe('89.00')
    expect(dateInput.value).toBe('2027-03-01')
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('10. 英文（en）全流程零中文残留与全交互控件 min-h-11（>=44px）触控目标审计', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'not_found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    activeLocale = 'en'
    const { VariantWorkbench } = await loadVariantsModule<VariantWorkbenchModule>('variant-workbench.tsx')
    await mountWithIntl(h(VariantWorkbench, { locale: 'en', nowMs: FIXED_NOW_MS }), 'en')

    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'))
    expect(tabs).toHaveLength(4)

    for (const tab of tabs) {
      await act(async () => {
        tab.click()
      })
      expect(host.textContent, `英文模式下 ${tab.dataset.packKey} 不得出现中文`).not.toMatch(CJK_RE)
      expect(host.innerHTML).not.toMatch(UUID_RE)
    }

    // 审计工作台内所有 button、select、非 radio/checkbox input 与链接均满足 min-h-11（>=44px）触控高度
    const controls = Array.from(
      host.querySelectorAll<HTMLElement>('[data-variant-workbench] button, [data-variant-workbench] select, [data-variant-workbench] a[href]'),
    )
    expect(controls.length).toBeGreaterThan(8)
    for (const el of controls) {
      expect(el.className, `控件 ${el.tagName} (${el.textContent?.trim() ?? ''}) 必须包含 min-h-11`).toContain('min-h-11')
    }

    const textInputs = Array.from(host.querySelectorAll<HTMLInputElement>('[data-variant-workbench] input:not([type="radio"]):not([type="checkbox"])'))
    expect(textInputs.length).toBeGreaterThan(1)
    for (const inp of textInputs) {
      expect(inp.className, `输入框 ${inp.name} 必须包含 min-h-11`).toContain('min-h-11')
    }

    const radioLabels = Array.from(host.querySelectorAll<HTMLElement>('[data-variant-workbench] label[data-radio-option]'))
    expect(radioLabels.length).toBeGreaterThanOrEqual(3)
    for (const lbl of radioLabels) {
      expect(lbl.className).toContain('min-h-11')
    }
  })
})
