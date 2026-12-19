// @vitest-environment happy-dom
// ADM-WALLET-BILLING-INVOICES-UI（UI-DK-17 / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/billing/** 文件完整性、RSC 纯领域模型无 'use client'、Tokens v2 零硬编码色值与非语义色板、
//    loading.tsx / 'use client' error.tsx 边界行为、中英双语键集 100% 对称且零内部研发代号泄漏；
// 2. 纯领域模型：整数分 Intl 金额格式化（zh-CN: ¥ / en: CNY，零浮点误差）、账期与纳税人识别号严格校验、
//    36 位 UUID 全局脱敏与短参考号映射、正式发票引用与非税务核对样票严格隔离（样票绝不带正式税票号或下载附件）；
// 3. 路由鉴权（requireSession）、未开通本地演示租户守卫（isUnprovisionedLocalDemoSession -> LocalDemoNotice）、
//    /wallet 与 /wallet/transfer 双向导航入口、在线充值/自动扣款未接入与法务税率待审定诚实降级提示、未连接账单源诚实空态；
// 4. 账期选择器、单据分类筛选、MWG sortable-table 列排序（仅当前排序列带 aria-sort）、不可信附件安全阻断（禁渲染 <a download>）
//    以及全 DOM（textContent 与 innerHTML）零 36 位原始 UUID 泄漏；
// 5. 零余额保护引导卡（余额为 0 时展示免费常驻能力与暂停按量项，余额 > 0 时自动收起）；
// 6. 开票资料校验与保存失败草稿保留、开票主体结构化预览（零虚构增值税率）、非税务样票（样票仅供核对，不可作税务凭证 / Sample statement for reference only）
//    单笔用量明细、只读调整分录与一键复制/打印导出；
// 7. 账单核查争议原生 <dialog>（showModal、无冗余 role/aria-modal、必填理由校验、回调失败不伪造回执、权威回执展示）；
// 8. 英文全链路零中文字符残留与全部交互控件 >=44px（min-h-11）触控目标。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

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
const BILLING_DIR = resolve(HERE, '../src/app/wallet/billing')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type BillingDocumentKind = 'official_invoice' | 'sample_statement'
type BillingDocumentFilter = 'all' | BillingDocumentKind
type BillingDocumentStatus = 'ISSUED' | 'SAMPLE_ONLY' | 'PENDING_REVIEW' | 'ATTACHMENT_BLOCKED' | 'DISPUTED'
type BillingSortKey = 'issuedDate' | 'kind' | 'amountCents' | 'status'
type BillingSortDirection = 'none' | 'asc' | 'desc'

interface BillingSortState {
  readonly key: BillingSortKey | null
  readonly direction: BillingSortDirection
}

interface BillingTaxProfileInput {
  readonly legalTitle: string
  readonly taxId: string
  readonly billingEmail: string
  readonly addressPhone?: string
  readonly bankAccountMasked?: string
}

interface ValidatedBillingTaxProfile {
  readonly legalTitle: string
  readonly taxId: string
  readonly billingEmail: string
  readonly addressPhone: string
  readonly bankAccountMasked: string
}

interface BillingDocumentRecordInput {
  readonly id: string
  readonly period: string
  readonly issuedDate: string
  readonly kind: BillingDocumentKind
  readonly title: string
  readonly amountCents: number
  readonly modelUsageCents?: number
  readonly passThroughCents?: number
  readonly adjustmentCents?: number
  readonly status: BillingDocumentStatus
  readonly officialInvoiceRef?: string | null
  readonly attachmentUrl?: string | null
  readonly attachmentTrusted?: boolean
}

interface BillingDocumentRecord {
  readonly shortRef: string
  readonly period: string
  readonly issuedDate: string
  readonly kind: BillingDocumentKind
  readonly title: string
  readonly amountCents: number
  readonly modelUsageCents: number
  readonly passThroughCents: number
  readonly adjustmentCents: number
  readonly status: BillingDocumentStatus
  readonly officialInvoiceRef: string | null
  readonly attachmentTrusted: boolean
  readonly canDownloadAttachment: boolean
  readonly safeAttachmentUrl: string | null
}

interface UsageLineItemInput {
  readonly id: string
  readonly period: string
  readonly occurredAt: string
  readonly category: 'model' | 'pass_through'
  readonly modelOrChannel: string
  readonly tokensCount?: number | null
  readonly unitRateNote: string
  readonly taskId: string
  readonly amountCents: number
}

interface UsageLineItem {
  readonly shortId: string
  readonly period: string
  readonly occurredAt: string
  readonly category: 'model' | 'pass_through'
  readonly modelOrChannel: string
  readonly tokensCount: number | null
  readonly unitRateNote: string
  readonly taskShortRef: string
  readonly amountCents: number
}

interface BillingAdjustmentEntryInput {
  readonly id: string
  readonly period: string
  readonly recordedAt: string
  readonly reason: string
  readonly deltaCents: number
}

interface BillingAdjustmentEntry {
  readonly shortId: string
  readonly period: string
  readonly recordedAt: string
  readonly reason: string
  readonly deltaCents: number
}

interface MonthlyBillingSummary {
  readonly period: string
  readonly modelUsageCents: number
  readonly passThroughCents: number
  readonly adjustmentCents: number
  readonly netSettlementCents: number
  readonly officialInvoiceCount: number
  readonly sampleStatementCount: number
}

interface WalletBillingWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialPeriod?: string
  readonly availablePeriods?: readonly string[]
  readonly initialBalanceCents?: number | null
  readonly ledgerConnected?: boolean
  readonly statements?: readonly BillingDocumentRecordInput[]
  readonly usageItems?: readonly UsageLineItemInput[]
  readonly adjustments?: readonly BillingAdjustmentEntryInput[]
  readonly initialTaxProfile?: BillingTaxProfileInput | null
  readonly onSaveTaxProfile?: (profile: ValidatedBillingTaxProfile) => void | Promise<void>
  readonly onSubmitDispute?: (payload: {
    readonly targetShortRef: string
    readonly period: string
    readonly reason: string
  }) =>
    | { readonly inquiryRef: string; readonly submittedAt: string }
    | undefined
    | Promise<{ readonly inquiryRef: string; readonly submittedAt: string } | undefined>
}

interface WalletBillingWorkbenchModule {
  readonly WalletBillingWorkbench: ComponentType<WalletBillingWorkbenchProps>
}

interface WalletBillingPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletBillingModelModule {
  readonly DEFAULT_BILLING_PERIODS: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortBillingRef: (rawId: string, prefix?: 'INV' | 'STM' | 'USG' | 'TSK' | 'ADJ' | 'SCP') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly formatBillingCents: (cents: number, locale?: EnabledAdminLocale) => string
  readonly validateBillingPeriod: (raw: string) => boolean
  readonly validateTaxpayerId: (raw: string) => { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly code: string }
  readonly validateBillingEmail: (raw: string) => { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly code: string }
  readonly validateTaxProfileInput: (
    input: BillingTaxProfileInput,
  ) =>
    | { readonly ok: true; readonly profile: ValidatedBillingTaxProfile }
    | { readonly ok: false; readonly errors: Partial<Record<'legalTitle' | 'taxId' | 'billingEmail', string>> }
  readonly normalizeBillingDocument: (input: BillingDocumentRecordInput) => BillingDocumentRecord
  readonly normalizeUsageLineItem: (input: UsageLineItemInput) => UsageLineItem
  readonly normalizeAdjustmentEntry: (input: BillingAdjustmentEntryInput) => BillingAdjustmentEntry
  readonly computeMonthlySummary: (
    period: string,
    docs: readonly BillingDocumentRecord[],
    usageItems: readonly UsageLineItem[],
    adjustments: readonly BillingAdjustmentEntry[],
  ) => MonthlyBillingSummary
  readonly nextBillingSortState: (current: BillingSortState, key: BillingSortKey) => BillingSortState
  readonly filterAndSortDocuments: (
    docs: readonly BillingDocumentRecord[],
    period: string,
    filter: BillingDocumentFilter,
    sort: BillingSortState,
  ) => BillingDocumentRecord[]
  readonly buildSampleStatementPlainText: (params: {
    readonly locale: EnabledAdminLocale
    readonly period: string
    readonly summary: MonthlyBillingSummary | null
    readonly ledgerConnected: boolean
    readonly taxProfile: ValidatedBillingTaxProfile | null
    readonly usageItems: readonly UsageLineItem[]
    readonly adjustments: readonly BillingAdjustmentEntry[]
  }) => string
}

async function loadBillingModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(BILLING_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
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

const SYNTHETIC_STATEMENTS: readonly [BillingDocumentRecordInput, BillingDocumentRecordInput, BillingDocumentRecordInput, BillingDocumentRecordInput] = [
  {
    id: '2f9c4e10-7b21-4a8d-9f3c-18a2049e7711',
    period: '2026-12',
    issuedDate: '2026-12-15',
    kind: 'sample_statement',
    title: '2026-12 Metered Usage Reconciliation (batch 9a18e440-3c12-4d98-8a2b-77e011223344)',
    amountCents: 128050,
    modelUsageCents: 98050,
    passThroughCents: 32000,
    adjustmentCents: -2000,
    status: 'SAMPLE_ONLY',
    officialInvoiceRef: 'FAKE-SHOULD-BE-STRIPPED-8899',
    attachmentUrl: 'https://cdn.example.com/sample.pdf',
    attachmentTrusted: true,
  },
  {
    id: '8a41b2c3-5d6e-4f70-8a91-b2c3d4e5f601',
    period: '2026-12',
    issuedDate: '2026-12-08',
    kind: 'official_invoice',
    title: 'Offline Bank Top-Up Invoice Reference',
    amountCents: 300000,
    modelUsageCents: 0,
    passThroughCents: 0,
    adjustmentCents: 0,
    status: 'ISSUED',
    officialInvoiceRef: 'INV-REF-202612-0018',
    attachmentUrl: '/files/invoices/inv-202612-0018.pdf',
    attachmentTrusted: true,
  },
  {
    id: '7c32a9d1-1e2f-4b5a-9c8d-0123456789ab',
    period: '2026-12',
    issuedDate: '2026-12-03',
    kind: 'official_invoice',
    title: 'Unverified External Attachment Invoice Reference',
    amountCents: 85000,
    modelUsageCents: 0,
    passThroughCents: 0,
    adjustmentCents: 0,
    status: 'ATTACHMENT_BLOCKED',
    officialInvoiceRef: 'INV-REF-202612-0004',
    attachmentUrl: 'https://untrusted.example.com/7c32a9d1-1e2f-4b5a-9c8d-0123456789ab.pdf',
    attachmentTrusted: false,
  },
  {
    id: '5b19d8e2-4c3a-4e11-8f22-998877665544',
    period: '2026-11',
    issuedDate: '2026-11-30',
    kind: 'sample_statement',
    title: '2026-11 Monthly Reconciliation Sample',
    amountCents: 46000,
    modelUsageCents: 36000,
    passThroughCents: 10000,
    adjustmentCents: 0,
    status: 'SAMPLE_ONLY',
  },
]

const SYNTHETIC_USAGE_ITEMS: readonly UsageLineItemInput[] = [
  {
    id: 'd1111111-2222-4333-8444-555555555555',
    period: '2026-12',
    occurredAt: '2026-12-14 10:20 UTC',
    category: 'model',
    modelOrChannel: 'Multilingual Catalog Translation',
    tokensCount: 184200,
    unitRateNote: 'Metered token batch',
    taskId: 'e2222222-3333-4444-8555-666666666666',
    amountCents: 98050,
  },
  {
    id: 'f3333333-4444-4555-8666-777777777777',
    period: '2026-12',
    occurredAt: '2026-12-12 16:05 UTC',
    category: 'pass_through',
    modelOrChannel: 'WhatsApp Notification Dispatch',
    tokensCount: null,
    unitRateNote: 'Per-delivery pass-through',
    taskId: 'a4444444-5555-4666-8777-888888888888',
    amountCents: 32000,
  },
]

const SYNTHETIC_ADJUSTMENTS: readonly BillingAdjustmentEntryInput[] = [
  {
    id: 'c5555555-6666-4777-8888-999999999999',
    period: '2026-12',
    recordedAt: '2026-12-15 09:00 UTC',
    reason: 'Retry deduplication credit for task e2222222-3333-4444-8555-666666666666',
    deltaCents: -2000,
  },
]

describe('ADM-WALLET-BILLING-INVOICES-UI · 钱包账单明细、发票历史与样票核对工作台（UI-DK-17）', () => {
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
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: WalletBillingWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { WalletBillingWorkbench } = await loadBillingModule<WalletBillingWorkbenchModule>('wallet-billing-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(WalletBillingWorkbench, props)))
    })
    await flushUi()
  }

  async function mountBillingPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadBillingModule<WalletBillingPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/billing')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯模型无 use client、Tokens v2 零硬编码色值、双语键集对称零内部代号与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-billing-model.ts',
      'billing-history-section.tsx',
      'tax-profile-sample-section.tsx',
      'wallet-billing-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(BILLING_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(BILLING_DIR, 'wallet-billing-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(BILLING_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(BILLING_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(BILLING_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(BILLING_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(BILLING_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-007|B-010|B-005|UI-DK-17|UI-DX-03|ADM-WALLET-BILLING-INVOICES-UI|F06W|D17|D30|RD18|RD19|RD20|A5-\d+|OX01|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadBillingModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadBillingModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://secret:pass@db.internal/billing SELECT * FROM invoices'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM invoices')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：整数分 Intl 格式化、账期与税号严格校验、UUID 脱敏、样票禁伪造税票号与对账文本生成', async () => {
    const model = await loadBillingModule<WalletBillingModelModule>('wallet-billing-model.ts')
    expect(model.DEFAULT_BILLING_PERIODS).toContain('2026-12')

    expect(model.formatBillingCents(0, 'zh-CN')).toBe('¥ 0.00')
    expect(model.formatBillingCents(1999, 'zh-CN')).toBe('¥ 19.99')
    expect(model.formatBillingCents(128050, 'zh-CN')).toBe('¥ 1,280.50')
    expect(model.formatBillingCents(-2000, 'zh-CN')).toBe('¥ -20.00')
    expect(model.formatBillingCents(0, 'en')).toBe('CNY 0.00')
    expect(model.formatBillingCents(128050, 'en')).toBe('CNY 1,280.50')

    expect(model.validateBillingPeriod('2026-12')).toBe(true)
    expect(model.validateBillingPeriod('2026-01')).toBe(true)
    expect(model.validateBillingPeriod('2026-00')).toBe(false)
    expect(model.validateBillingPeriod('2026-13')).toBe(false)
    expect(model.validateBillingPeriod('2026/12')).toBe(false)

    expect(model.validateTaxpayerId(' 91330100ma2789012x ')).toEqual({
      ok: true,
      normalized: '91330100MA2789012X',
    })
    for (const badTaxId of ['', '   ', '12345', '000000000000000000', 'ABCDEFGHIJKLMNOPQR', '91330100-MA27-8901']) {
      expect(model.validateTaxpayerId(badTaxId).ok, `应拒绝非法税号: ${badTaxId}`).toBe(false)
    }

    const rawUuid = '2f9c4e10-7b21-4a8d-9f3c-18a2049e7711'
    expect(model.containsRawUuid(`item ${rawUuid}`)).toBe(true)
    const redacted = model.redactRawUuids(`batch ${rawUuid}`, 'REF')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(model.containsRawUuid(model.toShortBillingRef(rawUuid, 'STM'))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(rawUuid, rawUuid, 'zh-CN'))).toBe(false)

    // 样票即使传入 officialInvoiceRef 或 attachmentTrusted: true，模型层也强制剥离税票号与下载权限
    const normalizedSample = model.normalizeBillingDocument(SYNTHETIC_STATEMENTS[0])
    expect(normalizedSample.officialInvoiceRef).toBeNull()
    expect(normalizedSample.canDownloadAttachment).toBe(false)
    expect(normalizedSample.safeAttachmentUrl).toBeNull()
    expect(model.containsRawUuid(normalizedSample.shortRef)).toBe(false)
    expect(model.containsRawUuid(normalizedSample.title)).toBe(false)

    // 不可信附件的正式发票引用严格阻断下载
    const blockedOfficial = model.normalizeBillingDocument(SYNTHETIC_STATEMENTS[2])
    expect(blockedOfficial.officialInvoiceRef).toBe('INV-REF-202612-0004')
    expect(blockedOfficial.canDownloadAttachment).toBe(false)
    expect(blockedOfficial.safeAttachmentUrl).toBeNull()

    const docs = SYNTHETIC_STATEMENTS.map((d) => model.normalizeBillingDocument(d))
    const usage = SYNTHETIC_USAGE_ITEMS.map((u) => model.normalizeUsageLineItem(u))
    const adjs = SYNTHETIC_ADJUSTMENTS.map((a) => model.normalizeAdjustmentEntry(a))
    const summaryDec = model.computeMonthlySummary('2026-12', docs, usage, adjs)
    expect(summaryDec.modelUsageCents).toBe(98050)
    expect(summaryDec.passThroughCents).toBe(32000)
    expect(summaryDec.adjustmentCents).toBe(-2000)
    expect(summaryDec.netSettlementCents).toBe(128050)
    expect(summaryDec.officialInvoiceCount).toBe(2)
    expect(summaryDec.sampleStatementCount).toBe(1)

    const zhText = model.buildSampleStatementPlainText({
      locale: 'zh-CN',
      period: '2026-12',
      summary: summaryDec,
      ledgerConnected: true,
      taxProfile: {
        legalTitle: '浙江远航机电设备有限公司',
        taxId: '91330100MA2789012X',
        billingEmail: 'finance@yuanhang.example',
        addressPhone: '',
        bankAccountMasked: '',
      },
      usageItems: usage,
      adjustments: adjs,
    })
    expect(zhText).toContain('样票仅供核对，不可作税务凭证')
    expect(zhText).toContain('SAMPLE-2026-12')
    expect(zhText).toContain('91330100MA2789012X')
    expect(model.containsRawUuid(zhText)).toBe(false)

    const enText = model.buildSampleStatementPlainText({
      locale: 'en',
      period: '2026-12',
      summary: summaryDec,
      ledgerConnected: true,
      taxProfile: null,
      usageItems: usage,
      adjustments: adjs,
    })
    expect(enText).toContain('Sample statement for reference only')
    expect(enText).toContain('SAMPLE-2026-12')
    expect(enText).not.toMatch(/[\u4e00-\u9fff]/)
    expect(model.containsRawUuid(enText)).toBe(false)
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 隔离、双向 /wallet 导航与未接入数据源诚实降级提示', async () => {
    // 1) 未登录重定向拦截
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadBillingModule<WalletBillingPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 未开通本地演示会话渲染温和 LocalDemoNotice（无 role="alert"）并保留顶部 /wallet 与 /wallet/transfer 导航
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountBillingPage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/transfer"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(demoMain.innerHTML).not.toMatch(RAW_UUID_RE)

    // 3) 正常登录会话默认未连接账单源：展示两条诚实降级提示，KPI 为 —，零虚构金额与税率
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveMain = await mountBillingPage('zh-CN')
    const onlineNotice = mustQuery<HTMLElement>(liveMain, '[data-notice="online-topup-degraded"]')
    const counselNotice = mustQuery<HTMLElement>(liveMain, '[data-notice="tax-counsel-pending"]')
    expect(onlineNotice.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()
    expect(counselNotice.textContent).toContain('样票仅供核对，不可作税务凭证')
    expect(counselNotice.textContent).not.toMatch(/\b(?:6|9|13)%/)

    expect(mustQuery<HTMLElement>(liveMain, '[data-billing-metric="balance"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-billing-metric="model-usage"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-billing-metric="pass-through"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-billing-metric="net-settlement"]').textContent?.trim()).toBe('—')
    expect(liveMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(liveMain.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('④ 账期切换、正式发票引用与非税务样票区分、不可信附件阻断下载、MWG 列排序与全 DOM 零 UUID 泄漏', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      initialPeriod: '2026-12',
      availablePeriods: ['2026-12', '2026-11', '2026-10'],
      initialBalanceCents: 245000,
      ledgerConnected: true,
      statements: SYNTHETIC_STATEMENTS,
      usageItems: SYNTHETIC_USAGE_ITEMS,
      adjustments: SYNTHETIC_ADJUSTMENTS,
    })

    // 2026-12 汇总核算
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="balance"]').textContent).toBe('¥ 2,450.00')
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="model-usage"]').textContent).toBe('¥ 980.50')
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="pass-through"]').textContent).toBe('¥ 320.00')
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="net-settlement"]').textContent).toBe('¥ 1,280.50')

    // 2026-12 共 3 条单据（2 条正式发票引用 + 1 条非税务样票）
    const rowsDec = host.querySelectorAll('tbody tr[data-doc-row]')
    expect(rowsDec).toHaveLength(3)

    const sampleRows = host.querySelectorAll('tbody tr[data-doc-kind="sample_statement"]')
    expect(sampleRows).toHaveLength(1)
    expect(sampleRows[0]?.querySelector('[data-badge="sample-statement"]')).not.toBeNull()
    expect(sampleRows[0]?.textContent).toContain('样票仅供核对，不可作税务凭证')
    expect(sampleRows[0]?.textContent).not.toContain('FAKE-SHOULD-BE-STRIPPED-8899')
    expect(sampleRows[0]?.querySelector('a[download]')).toBeNull()

    const officialRows = Array.from(host.querySelectorAll<HTMLTableRowElement>('tbody tr[data-doc-kind="official_invoice"]'))
    expect(officialRows).toHaveLength(2)
    const issuedRow = officialRows.find((r) => r.getAttribute('data-doc-status') === 'ISSUED')
    const blockedRow = officialRows.find((r) => r.getAttribute('data-doc-status') === 'ATTACHMENT_BLOCKED')
    expect(issuedRow?.querySelector('[data-badge="official-invoice"]')).not.toBeNull()
    expect(issuedRow?.textContent).toContain('INV-REF-202612-0018')
    expect(issuedRow?.querySelector('a[download]')).not.toBeNull()

    // 不可信附件必须展示 blocked 标识且绝不渲染 <a download>
    expect(blockedRow?.querySelector('[data-attachment-state="blocked"]')).not.toBeNull()
    expect(blockedRow?.querySelector('a[download]')).toBeNull()

    // MWG sortable-table：仅激活排序列设置 aria-sort，其余列不带 aria-sort
    const amountTh = mustQuery<HTMLTableCellElement>(host, 'th[data-sort-col="amountCents"]')
    const dateTh = mustQuery<HTMLTableCellElement>(host, 'th[data-sort-col="issuedDate"]')
    expect(amountTh.hasAttribute('aria-sort')).toBe(false)
    await act(async () => {
      mustQuery<HTMLButtonElement>(amountTh, 'button').click()
    })
    expect(amountTh.getAttribute('aria-sort')).toBe('ascending')
    expect(dateTh.hasAttribute('aria-sort')).toBe(false)
    const ascFirstText = host.querySelectorAll('tbody tr[data-doc-row]')[0]?.textContent ?? ''
    expect(ascFirstText).toContain('¥ 850.00')

    await act(async () => {
      mustQuery<HTMLButtonElement>(amountTh, 'button').click()
    })
    expect(amountTh.getAttribute('aria-sort')).toBe('descending')
    const descFirstText = host.querySelectorAll('tbody tr[data-doc-row]')[0]?.textContent ?? ''
    expect(descFirstText).toContain('¥ 3,000.00')

    // 单据分类筛选
    const filterSampleBtn = mustQuery<HTMLButtonElement>(host, 'button[data-filter-kind="sample_statement"]')
    await act(async () => filterSampleBtn.click())
    expect(filterSampleBtn.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelectorAll('tbody tr[data-doc-row]')).toHaveLength(1)

    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-filter-kind="all"]').click())
    expect(host.querySelectorAll('tbody tr[data-doc-row]')).toHaveLength(3)

    // 切换账期至 2026-11 -> 自动重算汇总与表格
    const periodSelect = mustQuery<HTMLSelectElement>(host, 'select[data-control="period-select"]')
    await act(async () => {
      setControlValue(periodSelect, '2026-11')
    })
    await flushUi()
    expect(host.querySelectorAll('tbody tr[data-doc-row]')).toHaveLength(1)
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="net-settlement"]').textContent).toBe('¥ 460.00')

    // 零 36 位原始 UUID 泄漏
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑤ 零余额保护引导卡：余额为 0 时清晰说明免费常驻功能与充值入口，余额大于 0 时不误报', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      initialBalanceCents: 0,
      ledgerConnected: true,
      statements: [],
    })

    const zeroBanner = mustQuery<HTMLElement>(host, '[data-section="zero-balance-safeguard"]')
    expect(zeroBanner.textContent).toContain('建站')
    expect(zeroBanner.textContent).toContain('询盘')
    const transferCta = mustQuery<HTMLAnchorElement>(zeroBanner, 'a[href="/wallet/transfer"]')
    expect(transferCta.className).toContain('min-h-11')

    await mountWorkbench({
      locale: 'zh-CN',
      initialBalanceCents: 50000,
      ledgerConnected: true,
      statements: [],
    })
    expect(host.querySelector('[data-section="zero-balance-safeguard"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-billing-metric="balance"]').textContent).toBe('¥ 500.00')
  })

  it('⑥ 开票资料内联校验、保存失败保留输入、主体结构化预览与非税务样票一键复制/打印导出', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    })
    const printMock = vi.fn()
    vi.stubGlobal('print', printMock)

    const onSaveTaxProfile = vi.fn()
    await mountWorkbench({
      locale: 'zh-CN',
      initialPeriod: '2026-12',
      ledgerConnected: true,
      statements: SYNTHETIC_STATEMENTS,
      usageItems: SYNTHETIC_USAGE_ITEMS,
      adjustments: SYNTHETIC_ADJUSTMENTS,
      onSaveTaxProfile,
    })

    const form = mustQuery<HTMLFormElement>(host, 'form[data-form="tax-profile"]')
    const titleInput = mustQuery<HTMLInputElement>(form, 'input[name="legalTitle"]')
    const taxIdInput = mustQuery<HTMLInputElement>(form, 'input[name="taxId"]')
    const emailInput = mustQuery<HTMLInputElement>(form, 'input[name="billingEmail"]')
    const submitBtn = mustQuery<HTMLButtonElement>(form, 'button[type="submit"]')

    // 1) 非法税号与邮箱提交：内联报错且不触发回调
    await act(async () => {
      setControlValue(titleInput, 'A')
      setControlValue(taxIdInput, '12345')
      setControlValue(emailInput, 'not-an-email')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(onSaveTaxProfile).not.toHaveBeenCalled()
    expect(titleInput.getAttribute('aria-invalid')).toBe('true')
    expect(taxIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(emailInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-tax-error-summary][role="alert"]')).not.toBeNull()

    // 2) 回调失败时保留用户输入并显示错误提示，不伪造已保存态
    onSaveTaxProfile.mockRejectedValueOnce(new Error('save rejected'))
    await act(async () => {
      setControlValue(titleInput, '浙江远航机电设备有限公司')
      setControlValue(taxIdInput, '91330100ma2789012x')
      setControlValue(emailInput, 'finance@yuanhang-export.example')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(onSaveTaxProfile).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-tax-save-error][role="alert"]')).not.toBeNull()
    expect(titleInput.value).toBe('浙江远航机电设备有限公司')
    expect(mustQuery<HTMLElement>(host, '[data-section="tax-profile-preview"]').textContent).not.toContain('91330100MA2789012X')

    // 3) 再次提交成功 -> 更新开票主体预览（零虚构增值税率）与非税务样票核对明细
    onSaveTaxProfile.mockResolvedValueOnce(undefined)
    await act(async () => submitBtn.click())
    await flushUi()

    const profilePreview = mustQuery<HTMLElement>(host, '[data-section="tax-profile-preview"]')
    expect(profilePreview.textContent).toContain('浙江远航机电设备有限公司')
    expect(profilePreview.textContent).toContain('91330100MA2789012X')
    expect(profilePreview.textContent).toContain('finance@yuanhang-export.example')
    expect(profilePreview.textContent).not.toMatch(/\b(?:6|9|13)%/)

    const samplePanel = mustQuery<HTMLElement>(host, '[data-section="sample-statement-preview"]')
    expect(mustQuery<HTMLElement>(samplePanel, '[data-sample-watermark]').textContent).toContain('样票仅供核对，不可作税务凭证')
    expect(samplePanel.textContent).toContain('SAMPLE-2026-12')
    expect(mustQuery<HTMLElement>(samplePanel, '[data-section="usage-line-items"]').textContent).toContain('184,200')
    expect(mustQuery<HTMLElement>(samplePanel, '[data-section="adjustment-entries"]').textContent).toContain('¥ -20.00')

    // 复制与打印样票
    const copyBtn = mustQuery<HTMLButtonElement>(samplePanel, 'button[data-action="copy-sample-statement"]')
    const printBtn = mustQuery<HTMLButtonElement>(samplePanel, 'button[data-action="print-sample-statement"]')
    await act(async () => copyBtn.click())
    await flushUi()
    expect(writeTextMock).toHaveBeenCalledTimes(1)
    const copiedPayload = String(writeTextMock.mock.calls[0]?.[0] ?? '')
    expect(copiedPayload).toContain('样票仅供核对，不可作税务凭证')
    expect(copiedPayload).toContain('SAMPLE-2026-12')
    expect(copiedPayload).toContain('91330100MA2789012X')
    expect(copiedPayload).not.toMatch(RAW_UUID_RE)
    expect(mustQuery<HTMLElement>(samplePanel, '[data-sample-export-status]').getAttribute('role')).toBe('status')

    await act(async () => printBtn.click())
    await flushUi()
    expect(printMock).toHaveBeenCalledTimes(1)
  })

  it('⑦ 账单核查争议原生 <dialog> 闭环：必填理由拦截、回调失败不伪造回执、权威回执展示', async () => {
    const onSubmitDispute = vi.fn()
    await mountWorkbench({
      locale: 'zh-CN',
      initialPeriod: '2026-12',
      ledgerConnected: true,
      statements: SYNTHETIC_STATEMENTS,
      onSubmitDispute,
    })

    const openDisputeBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-dispute"]')
    await act(async () => openDisputeBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-billing-dispute-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)

    const reasonInput = mustQuery<HTMLTextAreaElement>(dialogEl, 'textarea[name="disputeReason"]')
    const confirmBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-dispute"]')

    // 1) 理由过短拦截
    await act(async () => {
      setControlValue(reasonInput, '太少')
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(onSubmitDispute).not.toHaveBeenCalled()
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(dialogEl.open).toBe(true)

    // 2) 服务端回调失败时不关闭弹窗、不伪造争议工单回执
    onSubmitDispute.mockRejectedValueOnce(new Error('503 service unavailable'))
    await act(async () => {
      setControlValue(reasonInput, '12 月 14 日多语目录翻译批次存在重复计费需要人工核查')
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(onSubmitDispute).toHaveBeenCalledTimes(1)
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.querySelector('[data-dispute-submit-error][role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-section="dispute-receipt"]')).toBeNull()

    // 3) 服务端返回权威核查单号后关闭弹窗并展示回执
    onSubmitDispute.mockResolvedValueOnce({
      inquiryRef: 'INQ-BIL-202612-09',
      submittedAt: '2026-12-16T08:00:00Z',
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(false)
    const receiptEl = mustQuery<HTMLElement>(host, '[data-section="dispute-receipt"]')
    expect(receiptEl.textContent).toContain('INQ-BIL-202612-09')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
  })

  it('⑧ 英文（en）全链路零中文字符残留、样票英文警示语对齐与全部交互控件 >=44px（min-h-11）', async () => {
    const mainEn = await mountBillingPage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.textContent).toContain('Sample statement for reference only')
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()

    await mountWorkbench({
      locale: 'en',
      initialPeriod: '2026-12',
      initialBalanceCents: 0,
      ledgerConnected: true,
      statements: SYNTHETIC_STATEMENTS,
      usageItems: SYNTHETIC_USAGE_ITEMS,
      adjustments: SYNTHETIC_ADJUSTMENTS,
      initialTaxProfile: {
        legalTitle: 'Horizon Industrial Co., Ltd.',
        taxId: '91330100MA2789012X',
        billingEmail: 'ap@horizon-ind.example',
      },
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).toContain('Sample statement for reference only')
    expect(host.textContent).toContain('CNY 1,280.50')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(12)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }
  })
})
