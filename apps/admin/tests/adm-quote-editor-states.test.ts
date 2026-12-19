// @vitest-environment happy-dom
// ADM-QUOTE-EDITOR-STATES（UI-DK-04a / P0 · J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/quotes/editor/[quoteId]/** 完备性、纯同构领域模型零 'use client' 与零浮点金额运算、
//    Tokens v2 零硬编码色值/零 100vw、原生 <dialog> + showModal() 零冗余 role="dialog"/aria-modal、中英双语递归键集 100% 对称与零内部代号；
// 2. 纯领域模型无损 BigInt 核算：支持 >2^53 超大整数最小货币单位、小数数量定点数缩放、整数基点（bps）税费、运费与折扣汇总，
//    多币种（USD/EUR/CNY/JPY 0 位小数/KWD 3 位小数）双语格式化，36 位 UUID 全量确定性短码脱敏与买家邮箱脱敏；
// 3. RSC 动态路由 page.tsx（requireSession + LocalDemoNotice + AppShell）、loading.tsx 骨架屏（aria-busy + reduced-motion + 零重复 <main>）
//    与 'use client' error.tsx（role="alert" + min-h-11 重试调用 reset() + 绝不泄露原始 SQL/堆栈/凭据）；
// 4. 报价单详情编辑器交互与状态锁定：行项目增删改（SKU、品名、数量、单价最小货币单位整数、税率）、多币种、运费与 Incoterms（FOB/CIF/EXW/DDP）实时无损 BigInt 汇总，
//    非草稿态（SENT / CONFIRMED / SUPERSEDED / WITHDRAWN）自动只读锁定全部编辑与提交控件；
// 5. PDF 双类预览（正式报价单 Quote PDF 与形式发票 Proforma Invoice PDF）：200 预览与安全下载、500/超时生成失败时 100% 保留未保存草稿并提供一键重试恢复、
//    404/501 诚实展示 PDF 渲染服务未接入提示；
// 6. 乐观锁 409 版本冲突原生 <dialog>：保存与发送请求携带 expectedVersion，409 Conflict 时弹出 showModal() 原生 <dialog> 并排展示本地未保存修改摘要与服务端最新版本号，
//    绝不静默覆盖他人修改，支持“返回继续核对”（保留本地草稿）与“加载服务端最新版本”（拉取最新快照并同步 expectedVersion）；
// 7. 旧版已替代台账（SUPERSEDED）：顶部明确提示“当前为旧版报价（已被新版本替代）”，禁用全部编辑与发送控件，展示历史版本台账并提供直达最新有效版本的链接（可见文本零 36 位 UUID）；
// 8. 角色权限拦截、超限额审批门禁与发信通道诚实二次确认：VIEWER 或 403 时全局只读拦截（0 写请求）；超出销售限额或需审批角色展示审批门禁并切换为“提交审批”；
//    发送给买家前弹出原生 <dialog> 二次确认（脱敏买家邮箱、总金额、有效期），emailConfigured === false 时诚实提示发信通道未接入需改用站内安全分享链接交付，绝不伪造邮件已发送；
// 9. 四态守卫（loading / empty / 500 可重试 / 404·501 未接入诚实态）、英文零中文残留、36 位 UUID 零泄漏、全交互控件 min-h-11（>=44px）与 1440/390 双视口零横向溢出。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const EDITOR_DIR = resolve(HERE, '../src/app/quotes/editor/[quoteId]')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type QuoteIncoterm = 'FOB' | 'CIF' | 'EXW' | 'DDP' | 'FCA' | 'CFR' | 'CPT' | 'CIP' | 'DAP' | 'DPU' | 'FAS'
type QuoteLifecycleStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'SENT' | 'VIEWED' | 'ACCEPTED' | 'CONFIRMED' | 'SUPERSEDED' | 'WITHDRAWN' | 'EXPIRED'
type QuoteActorRole = 'OWNER' | 'ADMIN' | 'SALES' | 'EDITOR' | 'FINANCE' | 'VIEWER'

interface QuoteLineItemInput {
  readonly id: string
  readonly sku?: string | null
  readonly description: string
  readonly quantity: string
  readonly unit?: string | null
  readonly unitPriceMinor: bigint | number | string
  readonly taxBps?: number | string | null
}

interface QuoteRevisionRecordInput {
  readonly id: string
  readonly quoteId: string
  readonly version: number
  readonly number?: string | null
  readonly status: QuoteLifecycleStatus | string
  readonly currency: string
  readonly totalMinor: bigint | number | string
  readonly updatedAtIso: string
  readonly updatedBy?: string | null
}

interface QuoteDetailRecordInput {
  readonly id: string
  readonly number?: string | null
  readonly version?: number
  readonly status: QuoteLifecycleStatus | string
  readonly currency: string
  readonly incoterm?: QuoteIncoterm | string | null
  readonly incotermPlace?: string | null
  readonly freightMinor?: bigint | number | string | null
  readonly discountMinor?: bigint | number | string | null
  readonly paymentTerms?: string | null
  readonly leadTime?: string | null
  readonly validUntilIso?: string | null
  readonly notes?: string | null
  readonly buyerCompany?: string | null
  readonly buyerEmail?: string | null
  readonly supersededByQuoteId?: string | null
  readonly supersededByVersion?: number | null
  readonly shareUrl?: string | null
  readonly lines: readonly QuoteLineItemInput[]
}

interface QuoteEditorSnapshotInput {
  readonly actorRole?: QuoteActorRole | string | null
  readonly canDirectSend?: boolean
  readonly salesLimitMinor?: bigint | number | string | null
  readonly maxSelfApproveDiscountBps?: number | null
  readonly approverDisplay?: string | null
  readonly emailConfigured?: boolean
  readonly pdfServiceConnected?: boolean
  readonly quote?: QuoteDetailRecordInput | null
  readonly revisions?: readonly QuoteRevisionRecordInput[]
}

interface QuoteEditorWorkbenchProps {
  readonly quoteId: string
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: QuoteEditorSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface QuoteEditorWorkbenchModule {
  readonly QuoteEditorWorkbench: ComponentType<QuoteEditorWorkbenchProps>
}

interface QuoteEditorPageModule {
  readonly default: (props: { params: Promise<{ quoteId: string }> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface QuoteTotalsCalculation {
  readonly lines: ReadonlyArray<{
    readonly id: string
    readonly valid: boolean
    readonly subtotalMinor: bigint
    readonly taxMinor: bigint
    readonly totalMinor: bigint
  }>
  readonly itemsSubtotalMinor: bigint
  readonly taxTotalMinor: bigint
  readonly freightMinor: bigint
  readonly discountMinor: bigint
  readonly grandTotalMinor: bigint
  readonly hasInvalidLines: boolean
}

interface QuotePermissionEvaluation {
  readonly canEdit: boolean
  readonly canSaveDraft: boolean
  readonly canSendDirectly: boolean
  readonly requiresApproval: boolean
  readonly lockReason: 'NONE' | 'ROLE_VIEWER' | 'FORBIDDEN_403' | 'STATUS_SUPERSEDED' | 'STATUS_LOCKED'
  readonly approvalReason: 'NONE' | 'AMOUNT_LIMIT_EXCEEDED' | 'DISCOUNT_THRESHOLD_EXCEEDED' | 'ROLE_REQUIRES_APPROVAL'
}

interface QuoteEditorModelModule {
  readonly QUOTE_INCOTERMS: readonly QuoteIncoterm[]
  readonly SUPPORTED_QUOTE_CURRENCIES: readonly string[]
  readonly READONLY_QUOTE_STATUSES: readonly string[]
  readonly MAX_QUOTE_MINOR_UNITS: bigint
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortQuoteRef: (rawId: string, prefix?: 'QTE' | 'LIN' | 'REV' | 'APR' | 'INQ' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, quoteId: string, locale: string) => string
  readonly maskBuyerEmail: (email: string | null | undefined) => string
  readonly normalizeCurrencyCode: (raw?: string | null) => string
  readonly getCurrencyExponent: (currency: string) => 0 | 2 | 3
  readonly toMinorBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly parseMinorIntegerInput: (
    raw: string,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_INTEGER' | 'NEGATIVE' | 'OUT_OF_RANGE' }
  readonly parseQuantityScaled: (
    raw: string,
  ) =>
    | { readonly ok: true; readonly scaled: bigint; readonly scale: bigint; readonly normalized: string }
    | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' }
  readonly parseTaxBpsInput: (
    raw: string | number,
  ) => { readonly ok: true; readonly bps: number } | { readonly ok: false; readonly code: 'INVALID_TAX_RATE' | 'OUT_OF_RANGE' }
  readonly formatMinorMoney: (minor: bigint, currency: string, locale: EnabledAdminLocale) => string
  readonly calculateQuoteTotals: (input: {
    readonly lines: ReadonlyArray<{
      readonly id: string
      readonly sku?: string
      readonly description?: string
      readonly quantity: string
      readonly unit?: string
      readonly unitPriceMinor: bigint | string
      readonly taxBps?: number | string
    }>
    readonly freightMinor?: bigint | string
    readonly discountMinor?: bigint | string
  }) => QuoteTotalsCalculation
  readonly evaluateQuotePermissions: (input: {
    readonly status: QuoteLifecycleStatus
    readonly actorRole: QuoteActorRole
    readonly forbidden403?: boolean
    readonly grandTotalMinor: bigint
    readonly salesLimitMinor?: bigint | null
    readonly discountMinor?: bigint
    readonly itemsSubtotalMinor?: bigint
    readonly maxSelfApproveDiscountBps?: number | null
    readonly canDirectSend?: boolean
  }) => QuotePermissionEvaluation
}

async function loadEditorModule<T>(fileName: string): Promise<T> {
  const abs = join(EDITOR_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function wrapWithIntl(locale: EnabledAdminLocale, children: ReactNode): ReactElement {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(
    JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? String(value) : value)),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  )
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

const SAMPLE_QUOTE_ID = '3f9a1b2c-4d5e-4f60-8a9b-112233445566'
const LATEST_QUOTE_ID = '88888888-4444-4444-8888-999999999999'

function createDraftSnapshot(overrides: Partial<QuoteEditorSnapshotInput> = {}): QuoteEditorSnapshotInput {
  return {
    actorRole: 'SALES',
    canDirectSend: true,
    salesLimitMinor: 5_000_000n,
    maxSelfApproveDiscountBps: 1500,
    approverDisplay: 'Regional Sales Director',
    emailConfigured: true,
    pdfServiceConnected: true,
    quote: {
      id: SAMPLE_QUOTE_ID,
      number: 'Q-2026-0142',
      version: 2,
      status: 'DRAFT',
      currency: 'USD',
      incoterm: 'FOB',
      incotermPlace: 'Shenzhen Yantian',
      freightMinor: '35000',
      discountMinor: '10000',
      paymentTerms: '30% T/T deposit, 70% before shipment',
      leadTime: '21 working days after deposit',
      validUntilIso: '2026-12-31',
      notes: 'Export carton packaging with pallet reinforcement (ref 7a6b5c4d-1234-4567-89ab-cdef01234567)',
      buyerCompany: 'Nordic Lumina GmbH',
      buyerEmail: 'alex.procurement@nordiclumina.example',
      shareUrl: 'https://quotes.brightexport.example/s/q20260142',
      lines: [
        {
          id: '11111111-aaaa-4bbb-8ccc-000000000001',
          sku: 'NL-PANEL-6060',
          description: 'Cleanroom LED Panel 600x600 40W IP65',
          quantity: '100',
          unit: 'pcs',
          unitPriceMinor: '2400',
          taxBps: 1000,
        },
        {
          id: '11111111-aaaa-4bbb-8ccc-000000000002',
          sku: 'NL-DRV-DALI2',
          description: 'DALI-2 Flicker-Free Constant Current Driver',
          quantity: '50',
          unit: 'pcs',
          unitPriceMinor: '1200',
          taxBps: 0,
        },
      ],
    },
    revisions: [
      {
        id: '22222222-bbbb-4ccc-8ddd-000000000001',
        quoteId: '77777777-3333-4333-8333-666666666666',
        version: 1,
        number: 'Q-2026-0142-v1',
        status: 'SUPERSEDED',
        currency: 'USD',
        totalMinor: '290000',
        updatedAtIso: '2026-12-10T09:00:00.000Z',
        updatedBy: 'Sales Desk',
      },
      {
        id: '22222222-bbbb-4ccc-8ddd-000000000002',
        quoteId: SAMPLE_QUOTE_ID,
        version: 2,
        number: 'Q-2026-0142',
        status: 'DRAFT',
        currency: 'USD',
        totalMinor: '349000',
        updatedAtIso: '2026-12-16T14:30:00.000Z',
        updatedBy: 'Sales Desk',
      },
    ],
    ...overrides,
  }
}

describe('ADM-QUOTE-EDITOR-STATES · 报价单详情编辑器无损 BigInt、PDF 双预览重试、409 冲突弹窗与权限门禁（UI-DK-04a）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, element: ReactNode): Promise<void> {
    await act(async () => {
      root.render(wrapWithIntl(locale, element))
    })
    await flushUi()
  }

  it('1. 独占目录文件齐全、纯领域模型零 use client / 零浮点金额计算、Tokens v2 零硬编码色值、原生 dialog 零冗余 ARIA 且中英双语 100% 递归对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'quote-editor-model.ts',
      'quote-editor-overlay.tsx',
      'quote-editor-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(EDITOR_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(EDITOR_DIR, 'quote-editor-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/\bparseFloat\b/)
    expect(modelSrc).not.toMatch(/\bMath\.round\b/)
    expect(modelSrc).not.toMatch(/\.toFixed\s*\(/)

    const errorSrc = readFileSync(join(EDITOR_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = readdirSync(EDITOR_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    for (const name of codeFiles) {
      const src = readFileSync(join(EDITOR_DIR, name), 'utf8')
      expect(src, `${name} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 禁止 rgb/hsl 字面量`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${name} 禁止任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${name} 禁止 100vw 引发横向滚动`).not.toMatch(/\b100vw\b|\bw-screen\b/)
      expect(src, `${name} 原生 <dialog> 禁止冗余 role="dialog"`).not.toMatch(/role\s*=\s*['"]dialog['"]/)
      expect(src, `${name} 原生 <dialog> 禁止冗余 aria-modal`).not.toMatch(/aria-modal\s*=/)
    }

    const overlaySrc = readFileSync(join(EDITOR_DIR, 'quote-editor-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).toContain('aria-labelledby')

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(EDITOR_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(EDITOR_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenCodeRe =
      /\b(?:UI-DK-04a|UI-DK-\d+[a-z]?|D04|D23|D25|D26|RD10|RD11|RD12|RD26|OX01|OX14|B-005|B-007|B-008|E1-\d+|R2|R3|I1|I3)\b|模拟|原型演示|不展示写死假数/i
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空字符串: ${key}`).not.toBe('')
      expect(val, `en 残留中文: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en 泄露内部研发代号: ${key}`).not.toMatch(forbiddenCodeRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空字符串: ${key}`).not.toBe('')
      expect(val, `zh-CN 泄露内部研发代号: ${key}`).not.toMatch(forbiddenCodeRe)
    }
  })

  it('2. 纯领域模型无损 BigInt 核算支持 >2^53 超大整数、定点数数量与税率基点、多币种双语格式化及 UUID/买家邮箱脱敏', async () => {
    const model = await loadEditorModule<QuoteEditorModelModule>('quote-editor-model.ts')

    expect(model.QUOTE_INCOTERMS).toEqual(expect.arrayContaining(['FOB', 'CIF', 'EXW', 'DDP']))
    expect(model.getCurrencyExponent('USD')).toBe(2)
    expect(model.getCurrencyExponent('JPY')).toBe(0)
    expect(model.getCurrencyExponent('KWD')).toBe(3)

    // > 2^53 (Number.MAX_SAFE_INTEGER = 9_007_199_254_740_991) 精确无损校验
    const hugeUnitMinor = 9_007_199_254_740_993n
    const calc = model.calculateQuoteTotals({
      lines: [
        {
          id: 'l-huge',
          sku: 'TURBINE-GEN',
          description: 'Industrial Turbine Set',
          quantity: '2',
          unitPriceMinor: hugeUnitMinor,
          taxBps: 0,
        },
        {
          id: 'l-frac',
          sku: 'CABLE-HV',
          description: 'HV Armored Cable',
          quantity: '2.5',
          unitPriceMinor: '1000',
          taxBps: 750, // 7.50% -> 2500 * 750 / 10000 = 187.5 -> half-up 188n
        },
      ],
      freightMinor: '500',
      discountMinor: '100',
    })

    expect(calc.hasInvalidLines).toBe(false)
    expect(calc.lines[0]?.subtotalMinor).toBe(18_014_398_509_481_986n)
    expect(calc.lines[1]?.subtotalMinor).toBe(2500n)
    expect(calc.lines[1]?.taxMinor).toBe(188n)
    expect(calc.itemsSubtotalMinor).toBe(18_014_398_509_484_486n)
    expect(calc.taxTotalMinor).toBe(188n)
    expect(calc.freightMinor).toBe(500n)
    expect(calc.discountMinor).toBe(100n)
    expect(calc.grandTotalMinor).toBe(18_014_398_509_485_074n)

    expect(model.formatMinorMoney(125050n, 'USD', 'zh-CN')).toBe('US$1,250.50')
    expect(model.formatMinorMoney(125050n, 'USD', 'en')).toBe('USD 1,250.50')
    expect(model.formatMinorMoney(125000n, 'JPY', 'zh-CN')).toBe('JP¥125,000')
    expect(model.formatMinorMoney(125000n, 'JPY', 'en')).toBe('JPY 125,000')
    expect(model.formatMinorMoney(12345n, 'KWD', 'en')).toBe('KWD 12.345')

    expect(model.containsRawUuid(SAMPLE_QUOTE_ID)).toBe(true)
    const redacted = model.redactRawUuids(`Quote ${SAMPLE_QUOTE_ID} linked`, 'QTE')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/QTE-[A-Z0-9]{6}/)

    const maskedEmail = model.maskBuyerEmail('alex.procurement@nordiclumina.example')
    expect(maskedEmail).not.toContain('alex.procurement@')
    expect(maskedEmail).toContain('@nordiclumina.example')
    expect(maskedEmail).toContain('***')
  })

  it('3. 动态路由 page.tsx 鉴权与演示守卫、loading.tsx 骨架屏与 error.tsx 安全错误恢复边界完备', async () => {
    const pageMod = await loadEditorModule<QuoteEditorPageModule>('page.tsx')
    const loadingMod = await loadEditorModule<{ readonly default: () => Promise<ReactElement> }>('loading.tsx')
    const errorMod = await loadEditorModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 未开通本地演示租户 -> LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default({ params: Promise.resolve({ quoteId: SAMPLE_QUOTE_ID }) })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', demoTree)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    // loading.tsx 骨架屏不重复 <main> 且支持 reduced-motion
    for (const locale of ['zh-CN', 'en'] as const) {
      activeLocale = locale
      const loadingNode = await loadingMod.default()
      await mountWithIntl(locale, loadingNode)
      const loadingSection = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(loadingSection).not.toBeNull()
      expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }

    // error.tsx 不泄露敏感堆栈与连接串，重试调用 reset()
    const reset = vi.fn()
    const sensitiveError = Object.assign(new Error('FATAL postgres://admin:secret@10.0.0.8/prod SELECT * FROM quote_version'), {
      digest: 'QTE_ERR_502',
      stack: 'Error: secret-quote-stack\n    at /srv/internal/quote.ts:88:12',
    })
    await mountWithIntl('en', h(errorMod.default, { error: sensitiveError, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errorText = host.textContent ?? ''
    expect(errorText).not.toContain('postgres://')
    expect(errorText).not.toContain('SELECT * FROM quote_version')
    expect(errorText).not.toContain('secret-quote-stack')
    expect(errorText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('4. 行项目增删改、多币种、税率/运费与 Incoterms 无损 BigInt 实时汇总，以及已发送/已确认/已撤回状态自动只读锁定', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    await mountWithIntl(
      'en',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'en',
        initialSnapshot: createDraftSnapshot(),
        autoFetch: false,
      }),
    )

    // 初始合计：Line1 (100 * 2400 = 240000, tax 10% = 24000) + Line2 (50 * 1200 = 60000, tax 0)
    // itemsSubtotal = 300,000 ($3,000.00), tax = 24,000 ($240.00), freight = 35,000 ($350.00), discount = 10,000 ($100.00) -> grandTotal = 349,000 ($3,490.00)
    expect(host.querySelector('[data-total-metric="itemsSubtotal"]')?.textContent).toContain('USD 3,000.00')
    expect(host.querySelector('[data-total-metric="taxTotal"]')?.textContent).toContain('USD 240.00')
    expect(host.querySelector('[data-total-metric="freight"]')?.textContent).toContain('USD 350.00')
    expect(host.querySelector('[data-total-metric="grandTotal"]')?.textContent).toContain('USD 3,490.00')

    // 新增一行、修改币种为 EUR、贸易术语切换为 DDP、调整运费并删除第二行
    const addLineBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="add-line"]')
    expect(addLineBtn).not.toBeNull()
    await act(async () => {
      addLineBtn?.click()
    })

    const rows = host.querySelectorAll<HTMLElement>('[data-quote-line-row]')
    expect(rows.length).toBe(3)
    const thirdRow = rows[2] as HTMLElement
    const skuInput = thirdRow.querySelector<HTMLInputElement>('[data-line-field="sku"]')
    const descInput = thirdRow.querySelector<HTMLInputElement>('[data-line-field="description"]')
    const qtyInput = thirdRow.querySelector<HTMLInputElement>('[data-line-field="quantity"]')
    const priceInput = thirdRow.querySelector<HTMLInputElement>('[data-line-field="unitPriceMinor"]')
    const taxInput = thirdRow.querySelector<HTMLInputElement>('[data-line-field="taxPercent"]')

    await act(async () => {
      if (skuInput) setControlValue(skuInput, 'NL-MOUNT-KIT')
      if (descInput) setControlValue(descInput, 'Seismic Ceiling Suspension Kit')
      if (qtyInput) setControlValue(qtyInput, '20')
      if (priceInput) setControlValue(priceInput, '1500')
      if (taxInput) setControlValue(taxInput, '5')
    })

    // 删除第二行 (50 * 1200 = 60,000)
    const secondRowRemoveBtn = rows[1]?.querySelector<HTMLButtonElement>('button[data-quote-action="remove-line"]')
    expect(secondRowRemoveBtn).not.toBeNull()
    await act(async () => {
      secondRowRemoveBtn?.click()
    })

    // 切换币种 EUR、贸易条款 DDP、运费 50000 (500.00)
    const currencySelect = host.querySelector<HTMLSelectElement>('select[data-quote-field="currency"]')
    const incotermSelect = host.querySelector<HTMLSelectElement>('select[data-quote-field="incoterm"]')
    const freightInput = host.querySelector<HTMLInputElement>('input[data-quote-field="freightMinor"]')
    await act(async () => {
      if (currencySelect) setControlValue(currencySelect, 'EUR')
      if (incotermSelect) setControlValue(incotermSelect, 'DDP')
      if (freightInput) setControlValue(freightInput, '50000')
    })

    // 新合计：Line1 (240,000 + tax 24,000) + Line3 (20 * 1500 = 30,000 + tax 5% = 1,500)
    // itemsSubtotal = 270,000 (EUR 2,700.00), taxTotal = 25,500 (EUR 255.00), freight = 50,000 (EUR 500.00), discount = 10,000 (EUR 100.00) -> grandTotal = 335,500 (EUR 3,355.00)
    expect(incotermSelect?.value).toBe('DDP')
    expect(host.querySelector('[data-total-metric="itemsSubtotal"]')?.textContent).toContain('EUR 2,700.00')
    expect(host.querySelector('[data-total-metric="taxTotal"]')?.textContent).toContain('EUR 255.00')
    expect(host.querySelector('[data-total-metric="freight"]')?.textContent).toContain('EUR 500.00')
    expect(host.querySelector('[data-total-metric="grandTotal"]')?.textContent).toContain('EUR 3,355.00')

    // 非草稿态自动只读锁定（SENT / CONFIRMED / WITHDRAWN）
    for (const lockedStatus of ['SENT', 'CONFIRMED', 'WITHDRAWN'] as const) {
      const base = createDraftSnapshot()
      await mountWithIntl(
        'zh-CN',
        h(QuoteEditorWorkbench, {
          quoteId: SAMPLE_QUOTE_ID,
          locale: 'zh-CN',
          initialSnapshot: {
            ...base,
            quote: base.quote ? { ...base.quote, status: lockedStatus } : null,
          },
          autoFetch: false,
        }),
      )
      const rootEl = host.querySelector<HTMLElement>('[data-quote-editor-workbench]')
      expect(rootEl?.getAttribute('data-quote-readonly')).toBe('true')
      const lockedInputs = host.querySelectorAll<HTMLInputElement>('[data-line-field="unitPriceMinor"], input[data-quote-field="freightMinor"]')
      expect(lockedInputs.length).toBeGreaterThan(0)
      for (const inp of lockedInputs) {
        expect(inp.disabled, `${lockedStatus} 状态下输入框必须禁用`).toBe(true)
      }
      const saveBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="save-draft"]')
      expect(saveBtn === null || saveBtn.disabled).toBe(true)
    }
  })

  it('5. PDF 双类预览（正式报价单 Quote PDF 与形式发票 Proforma Invoice PDF）：500 失败零数据丢失保留全部已编辑草稿并可一键重试，404/501 诚实未接入提示', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    let piAttempt = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/pdf?kind=quote')) {
        return jsonResponse({
          kind: 'quote',
          fileName: 'Q-2026-0142-quote.pdf',
          pdfUrl: '/api/merchant/quotes/download/Q-2026-0142-quote.pdf',
          generatedAtIso: '2026-12-17T10:00:00.000Z',
        })
      }
      if (url.includes('/pdf?kind=pi')) {
        piAttempt += 1
        if (piAttempt === 1) {
          return jsonResponse({ error: { code: 'internal_error', message: 'PDF worker timeout' } }, 500)
        }
        if (piAttempt === 2) {
          return jsonResponse({
            kind: 'pi',
            fileName: 'PI-2026-0142-proforma.pdf',
            pdfUrl: '/api/merchant/quotes/download/PI-2026-0142-proforma.pdf',
            generatedAtIso: '2026-12-17T10:02:00.000Z',
          })
        }
        return jsonResponse({ error: { code: 'not_implemented' } }, 501)
      }
      return jsonResponse({ error: { code: 'not_found' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: createDraftSnapshot(),
        autoFetch: false,
      }),
    )

    // 先在内存中编辑草稿（未点保存）：改第一行 SKU、数量和运费
    const firstRow = host.querySelector<HTMLElement>('[data-quote-line-row]') as HTMLElement
    const firstSkuInput = firstRow.querySelector<HTMLInputElement>('[data-line-field="sku"]') as HTMLInputElement
    const firstQtyInput = firstRow.querySelector<HTMLInputElement>('[data-line-field="quantity"]') as HTMLInputElement
    const freightInput = host.querySelector<HTMLInputElement>('input[data-quote-field="freightMinor"]') as HTMLInputElement

    await act(async () => {
      setControlValue(firstSkuInput, 'EDITED-SKU-999')
      setControlValue(firstQtyInput, '200')
      setControlValue(freightInput, '42000')
    })

    // 1) 生成正式报价单 PDF 成功
    const quotePdfBtn = host.querySelector<HTMLButtonElement>('button[data-pdf-trigger="quote"]')
    expect(quotePdfBtn).not.toBeNull()
    await act(async () => {
      quotePdfBtn?.click()
    })
    await flushUi()

    const quotePdfPanel = host.querySelector<HTMLElement>('[data-pdf-panel="quote"]')
    expect(quotePdfPanel?.getAttribute('data-pdf-state')).toBe('ready')
    expect(host.querySelector<HTMLAnchorElement>('a[data-pdf-download="quote"]')?.getAttribute('href')).toContain('Q-2026-0142-quote.pdf')

    // 2) 生成形式发票 PDF 首次 500 失败 -> 必须保留全部未保存草稿内容并提供重试按钮
    const piPdfBtn = host.querySelector<HTMLButtonElement>('button[data-pdf-trigger="pi"]')
    expect(piPdfBtn).not.toBeNull()
    await act(async () => {
      piPdfBtn?.click()
    })
    await flushUi()

    const piPdfPanel = host.querySelector<HTMLElement>('[data-pdf-panel="pi"]')
    expect(piPdfPanel?.getAttribute('data-pdf-state')).toBe('error')
    expect(piPdfPanel?.querySelector('[role="alert"]')).not.toBeNull()

    // 验证零数据丢失：未保存的 SKU、数量、运费与重算总价完整保留
    expect(firstSkuInput.value).toBe('EDITED-SKU-999')
    expect(firstQtyInput.value).toBe('200')
    expect(freightInput.value).toBe('42000')
    // Line1: 200 * 2400 = 480,000 + tax 48,000; Line2: 50 * 1200 = 60,000; freight = 42,000; discount = 10,000 -> total = 620,000 (US$6,200.00)
    expect(host.querySelector('[data-total-metric="grandTotal"]')?.textContent).toContain('US$6,200.00')

    // 点击一键重试 -> 恢复 ready
    const retryPiBtn = host.querySelector<HTMLButtonElement>('button[data-pdf-retry="pi"]')
    expect(retryPiBtn).not.toBeNull()
    expect(retryPiBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryPiBtn?.click()
    })
    await flushUi()

    expect(piPdfPanel?.getAttribute('data-pdf-state')).toBe('ready')
    expect(host.querySelector<HTMLAnchorElement>('a[data-pdf-download="pi"]')?.getAttribute('href')).toContain('PI-2026-0142-proforma.pdf')

    // 3) 再次点击模拟 501 未接入 -> 诚实展示 unconnected 提示且仍保留草稿
    await act(async () => {
      piPdfBtn?.click()
    })
    await flushUi()
    expect(piPdfPanel?.getAttribute('data-pdf-state')).toBe('unconnected')
    expect(firstSkuInput.value).toBe('EDITED-SKU-999')
  })

  it('6. 乐观锁 409 版本冲突原生 <dialog>：携带 expectedVersion，冲突时阻断覆盖并排展示差异，支持返回继续核对与加载服务端最新版本', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    const patchPayloads: Array<Record<string, unknown>> = []
    const serverV5Snapshot = createDraftSnapshot({
      quote: {
        ...(createDraftSnapshot().quote as QuoteDetailRecordInput),
        version: 5,
        incoterm: 'CIF',
        incotermPlace: 'Hamburg Port',
        freightMinor: '60000',
        discountMinor: '0',
        lines: [
          {
            id: '11111111-aaaa-4bbb-8ccc-000000000001',
            sku: 'NL-PANEL-6060-PRO',
            description: 'Cleanroom LED Panel 600x600 Pro Revision 5',
            quantity: '150',
            unit: 'pcs',
            unitPriceMinor: '2500',
            taxBps: 0,
          },
        ],
      },
    })

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()

      if (method === 'PATCH' && url.includes(`/api/merchant/quotes/${SAMPLE_QUOTE_ID}`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        patchPayloads.push(body)
        if (body.expectedVersion !== 5) {
          return jsonResponse(
            {
              error: { code: 'conflict', message: 'version mismatch' },
              currentVersion: 5,
              currentRevision: 5,
              updatedBy: 'colleague.sales@acme.example',
              serverGrandTotalMinor: '435000',
            },
            409,
          )
        }
        return jsonResponse({
          quote: {
            ...(serverV5Snapshot.quote as QuoteDetailRecordInput),
            version: 6,
          },
        })
      }

      if (method === 'GET' && url.includes(`/api/merchant/quotes/${SAMPLE_QUOTE_ID}`)) {
        return jsonResponse(serverV5Snapshot)
      }

      return jsonResponse({ error: { code: 'not_found' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: createDraftSnapshot(), // version: 2
        autoFetch: false,
      }),
    )

    // 本地修改交货港后点保存
    const placeInput = host.querySelector<HTMLInputElement>('input[data-quote-field="incotermPlace"]') as HTMLInputElement
    await act(async () => {
      setControlValue(placeInput, 'Ningbo Beilun Local Edit')
    })

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="save-draft"]') as HTMLButtonElement
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()

    // 验证请求携带 expectedVersion: 2
    expect(patchPayloads.length).toBe(1)
    expect(patchPayloads[0]?.expectedVersion).toBe(2)

    // 409 弹出原生 <dialog>（showModal 打开，无冗余 ARIA）
    const conflictDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="version-conflict"]')
    expect(conflictDialog).not.toBeNull()
    expect(conflictDialog?.open).toBe(true)
    expect(conflictDialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(conflictDialog?.hasAttribute('role')).toBe(false)
    expect(conflictDialog?.hasAttribute('aria-modal')).toBe(false)

    // 并排展示本地未保存修改摘要与服务端最新版本号 v5
    const localSummary = conflictDialog?.querySelector<HTMLElement>('[data-conflict-side="local"]')
    const serverSummary = conflictDialog?.querySelector<HTMLElement>('[data-conflict-side="server"]')
    expect(localSummary?.textContent).toContain('v2')
    expect(localSummary?.textContent).toContain('Ningbo Beilun Local Edit')
    expect(serverSummary?.textContent).toContain('v5')

    // 选项 A：“返回继续核对”保留本地未保存草稿，不覆盖服务端
    const keepReviewingBtn = conflictDialog?.querySelector<HTMLButtonElement>('button[data-conflict-action="keep-reviewing"]')
    expect(keepReviewingBtn).not.toBeNull()
    await act(async () => {
      keepReviewingBtn?.click()
    })
    await flushUi()
    expect(conflictDialog?.open).toBe(false)
    expect(placeInput.value).toBe('Ningbo Beilun Local Edit')
    expect(patchPayloads.length).toBe(1)

    // 再次保存触发 409 后选择选项 B：“加载服务端最新版本”
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()
    expect(conflictDialog?.open).toBe(true)

    const loadLatestBtn = conflictDialog?.querySelector<HTMLButtonElement>('button[data-conflict-action="load-latest"]')
    expect(loadLatestBtn).not.toBeNull()
    await act(async () => {
      loadLatestBtn?.click()
    })
    await flushUi()

    expect(conflictDialog?.open).toBe(false)
    const refreshedPlaceInput = host.querySelector<HTMLInputElement>('input[data-quote-field="incotermPlace"]')
    expect(refreshedPlaceInput?.value).toBe('Hamburg Port')
    // 150 * 2500 + 60000 = 435,000 (US$4,350.00)
    expect(host.querySelector('[data-total-metric="grandTotal"]')?.textContent).toContain('US$4,350.00')

    // 拉取 v5 后再次保存携带 expectedVersion: 5 并正常通过
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()
    expect(patchPayloads.at(-1)?.expectedVersion).toBe(5)
    expect(conflictDialog?.open).toBe(false)
  })

  it('7. 旧版已替代态（SUPERSEDED）：顶部展示旧版被替代横幅、禁用全部编辑与发送按钮、提供直达最新有效版本链接且零原始 UUID 泄露', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    const base = createDraftSnapshot()
    const supersededSnapshot: QuoteEditorSnapshotInput = {
      ...base,
      quote: {
        ...(base.quote as QuoteDetailRecordInput),
        version: 1,
        status: 'SUPERSEDED',
        supersededByQuoteId: LATEST_QUOTE_ID,
        supersededByVersion: 3,
      },
      revisions: [
        {
          id: '22222222-bbbb-4ccc-8ddd-000000000001',
          quoteId: SAMPLE_QUOTE_ID,
          version: 1,
          number: 'Q-2026-0142-v1',
          status: 'SUPERSEDED',
          currency: 'USD',
          totalMinor: '349000',
          updatedAtIso: '2026-12-10T09:00:00.000Z',
          updatedBy: 'Sales Desk',
        },
        {
          id: '22222222-bbbb-4ccc-8ddd-000000000003',
          quoteId: LATEST_QUOTE_ID,
          version: 3,
          number: 'Q-2026-0142-v3',
          status: 'SENT',
          currency: 'USD',
          totalMinor: '362000',
          updatedAtIso: '2026-12-17T08:00:00.000Z',
          updatedBy: 'Regional Sales Director',
        },
      ],
    }

    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: supersededSnapshot,
        autoFetch: false,
      }),
    )

    const banner = host.querySelector<HTMLElement>('[data-quote-superseded-banner="true"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('已被新版本替代')

    const latestLink = host.querySelector<HTMLAnchorElement>('a[data-superseded-latest-link="true"]')
    expect(latestLink).not.toBeNull()
    expect(latestLink?.getAttribute('href')).toBe(`/quotes/editor/${LATEST_QUOTE_ID}`)
    expect(latestLink?.className).toContain('min-h-11')

    // 禁用全部编辑与发送按钮
    const controls = host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      'input[data-line-field], input[data-quote-field], select[data-quote-field], textarea[data-quote-field]',
    )
    expect(controls.length).toBeGreaterThan(0)
    for (const ctrl of controls) {
      expect(ctrl.disabled).toBe(true)
    }

    const addBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="add-line"]')
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="save-draft"]')
    const sendBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="open-send-confirm"]')
    expect(addBtn === null || addBtn.disabled).toBe(true)
    expect(saveBtn === null || saveBtn.disabled).toBe(true)
    expect(sendBtn === null || sendBtn.disabled).toBe(true)

    // 可见文本绝不泄露任何 36 位原始 UUID
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('8. 角色权限拦截（VIEWER / 403）、超限额审批门禁与发送确认原生 <dialog>（买家邮箱脱敏 + emailConfigured=false 诚实分享链接提示）', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    // A) VIEWER 只读成员拦截
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: createDraftSnapshot({ actorRole: 'VIEWER' }),
        autoFetch: false,
      }),
    )

    expect(host.querySelector('[data-permission-banner="readonly"]')).not.toBeNull()
    const viewerSaveBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="save-draft"]')
    const viewerSendBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="open-send-confirm"]')
    expect(viewerSaveBtn === null || viewerSaveBtn.disabled).toBe(true)
    expect(viewerSendBtn === null || viewerSendBtn.disabled).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()

    // B) 后端 GET 返回 403 -> 只读权限拦截态
    const fetch403 = vi.fn(async () => jsonResponse({ error: { code: 'forbidden' } }, 403))
    vi.stubGlobal('fetch', fetch403)
    await mountWithIntl(
      'en',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'en',
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-permission-banner="readonly"]')).not.toBeNull()

    // C) 超出销售限额触发审批门禁 -> 禁止直接发送，展示“提交审批”
    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: createDraftSnapshot({
          salesLimitMinor: 100_000n, // $1,000.00 < $3,490.00
        }),
        autoFetch: false,
      }),
    )
    expect(host.querySelector('[data-permission-banner="approval-required"]')).not.toBeNull()
    const blockedDirectSend = host.querySelector<HTMLButtonElement>('button[data-quote-action="open-send-confirm"]')
    expect(blockedDirectSend === null || blockedDirectSend.disabled).toBe(true)
    const submitApprovalBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="submit-approval"]')
    expect(submitApprovalBtn).not.toBeNull()
    expect(submitApprovalBtn?.disabled).toBe(false)

    // D) 发送二次确认 <dialog> + emailConfigured === false 诚实披露（绝不伪造已发送邮件）
    const sendRequests: Array<Record<string, unknown>> = []
    const sendFetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      sendRequests.push(body)
      return jsonResponse({
        quote: {
          ...(createDraftSnapshot().quote as QuoteDetailRecordInput),
          status: 'SENT',
          version: 3,
          shareUrl: 'https://quotes.brightexport.example/s/q20260142',
        },
        emailDispatched: false,
      })
    })
    vi.stubGlobal('fetch', sendFetchMock)

    await mountWithIntl(
      'zh-CN',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'zh-CN',
        initialSnapshot: createDraftSnapshot({ emailConfigured: false }),
        autoFetch: false,
      }),
    )

    const openSendBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="open-send-confirm"]')
    expect(openSendBtn).not.toBeNull()
    await act(async () => {
      openSendBtn?.click()
    })
    await flushUi()

    // 打开确认框前绝不提前发请求
    expect(sendRequests.length).toBe(0)

    const sendDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="send-confirm"]')
    expect(sendDialog).not.toBeNull()
    expect(sendDialog?.open).toBe(true)
    expect(sendDialog?.hasAttribute('role')).toBe(false)
    expect(sendDialog?.hasAttribute('aria-modal')).toBe(false)

    // 脱敏买家邮箱、总金额与有效期完整展示
    const emailSummary = sendDialog?.querySelector('[data-send-summary="buyerEmail"]')?.textContent ?? ''
    expect(emailSummary).toContain('@nordiclumina.example')
    expect(emailSummary).toContain('***')
    expect(emailSummary).not.toContain('alex.procurement@')
    expect(sendDialog?.querySelector('[data-send-summary="grandTotal"]')?.textContent).toContain('US$3,490.00')
    expect(sendDialog?.querySelector('[data-send-summary="validUntil"]')?.textContent).toContain('2026-12-31')

    // 诚实标注发信通道未接入，引导站内安全分享链接交付
    const unconfiguredNotice = sendDialog?.querySelector('[data-email-channel-notice="unconfigured"]')
    expect(unconfiguredNotice).not.toBeNull()
    expect(unconfiguredNotice?.textContent).toContain('发信通道未接入')

    const confirmSendBtn = sendDialog?.querySelector<HTMLButtonElement>('button[data-send-confirm-action="confirm"]')
    expect(confirmSendBtn).not.toBeNull()
    await act(async () => {
      confirmSendBtn?.click()
    })
    await flushUi()

    expect(sendRequests.length).toBe(1)
    expect(sendRequests[0]?.expectedVersion).toBe(2)
    const shareReceipt = host.querySelector('[data-send-receipt="share-link-only"]')
    expect(shareReceipt).not.toBeNull()
    expect(shareReceipt?.textContent).not.toContain('邮件已发送成功')
  })

  it('9. 四态守卫（empty / 500 错误重试 / 404·501 未接入诚实态）、英文零中文残留、触控 min-h-11 与 1440/390 双视口适配', async () => {
    const { QuoteEditorWorkbench } = await loadEditorModule<QuoteEditorWorkbenchModule>('quote-editor-workbench.tsx')

    // 1) 404 / 501 诚实未接入态
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'not_implemented' } }, 501)),
    )
    await mountWithIntl(
      'en',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'en',
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-quote-editor-workbench]')?.getAttribute('data-quote-state')).toBe('unconnected')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 2) 500 错误态 + 一键重试恢复 ready
    let loadCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        loadCalls += 1
        if (loadCalls === 1) {
          return jsonResponse({ error: { code: 'internal_error' } }, 500)
        }
        return jsonResponse(createDraftSnapshot())
      }),
    )
    await mountWithIntl(
      'en',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'en',
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-quote-editor-workbench]')?.getAttribute('data-quote-state')).toBe('error')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-quote-action="retry-load"]')
    expect(retryLoadBtn).not.toBeNull()
    expect(retryLoadBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryLoadBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-quote-editor-workbench]')?.getAttribute('data-quote-state')).toBe('ready')

    // 3) 空行项目空态（empty）可添加首条行项目
    const base = createDraftSnapshot()
    await mountWithIntl(
      'en',
      h(QuoteEditorWorkbench, {
        quoteId: SAMPLE_QUOTE_ID,
        locale: 'en',
        initialSnapshot: {
          ...base,
          quote: { ...(base.quote as QuoteDetailRecordInput), lines: [] },
        },
        autoFetch: false,
      }),
    )
    expect(host.querySelector('[data-quote-editor-workbench]')?.getAttribute('data-quote-state')).toBe('empty')

    // 4) 1440 桌面与 390 移动双形态 en 零中文残留、零 36 位 UUID 泄漏且所有交互按钮/输入框满足 min-h-11
    for (const mode of ['desktop', 'mobile'] as const) {
      await mountWithIntl(
        'en',
        h(QuoteEditorWorkbench, {
          quoteId: SAMPLE_QUOTE_ID,
          locale: 'en',
          initialSnapshot: createDraftSnapshot(),
          autoFetch: false,
          viewportMode: mode,
        }),
      )
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

      const interactiveEls = host.querySelectorAll<HTMLElement>('button, input, select')
      expect(interactiveEls.length).toBeGreaterThan(8)
      for (const el of interactiveEls) {
        expect(el.className, `${mode} 视口下控件缺少 min-h-11: ${el.tagName}`).toContain('min-h-11')
      }
    }
  })
})
