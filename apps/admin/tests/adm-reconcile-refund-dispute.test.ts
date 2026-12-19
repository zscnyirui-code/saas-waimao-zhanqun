// @vitest-environment happy-dom
// ADM-RECONCILE-REFUND-DISPUTE 独立验收测试（J2-03 TDD 先红后锁）：
// 1. 独占目录 apps/admin/src/app/quotes/reconcile-dispute/** 文件齐备、纯领域模型无 'use client'、Tokens v2 零硬编码色值/零非语义色板/零 100vw、双语字典 100% 递归对称且零内部代号泄露；
// 2. 纯领域模型：无损 BigInt 最小货币单位换算（0/2/3 位小数与超大整数）、水单金额与付款附言匹配核对、财务角色门禁、退款余额校验、争议倒计时与 36 位 UUID 全量脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话 LocalDemoNotice 守卫、loading.tsx 骨架屏与 error.tsx 错误边界脱敏；
// 4. 水单核销抽屉：水单金额与付款附言匹配核销 POST /api/payment-requests/[id]/reconcile 并生成核销回执，金额或附言不匹配时拦截；
// 5. 硬性规则 1（仅财务/所有者可核销）：sales / editor / viewer 非财务角色严禁渲染核销提交按钮，仅展示只读水单状态与财务角色权限说明；
// 6. 硬性规则 2（超可退余额前端硬拦截）：部分退款金额 > refundableBalanceMinor 或 <= 0n 时立即内联报错且 0 写请求拦截；
// 7. 硬性规则 3（step_up_required 原生 <dialog> 二次验证）：退款返回 step_up_required 时唤起原生 <dialog>（showModal + aria-labelledby，零冗余 role/aria-modal），6 位验证码续提成功后生成含原路退回说明与 RF- 退款单 PDF 链接的退款回执；
// 8. 网关未连接诚实降级：未连接在线支付通道时诚实展示“在线退款通道未连接，当前仅开放线下水单核销”，阻断在线退款同时保留线下水单核销；
// 9. 争议举证清单逐项标记、截止倒计时展示（逾期自动禁用拦截 0 请求）、POST /api/merchant/disputes/[id]/evidence 举证回执与核销/退款/争议三回执同屏完备；
// 10. 失败保稿可重试与防重连点保护、1440 桌面语义化 <table>（含 <caption> 与 <th scope="col">）+ 390 移动卡片、min-h-11 触控目标、英文全链路零中文残留与全 DOM 零 36 位 UUID 泄漏。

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
const TARGET_DIR = resolve(HERE, '../src/app/quotes/reconcile-dispute')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const FORBIDDEN_INTERNAL_CODES_RE =
  /\b(?:UI-PAY-08|UI-DK-00|D40|D51|RD13|RD14|RD15|OX01|E3-09|E4-04|B-007|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|L09|L12)\b|·\s*R3\b|[（(](?:R3|I1|O\d+(?:\.\d+)?)[）)]|R3\s*接入|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/

const NON_SEMANTIC_PALETTE_RE =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/

type ReconcileActorRole = 'owner' | 'finance' | 'sales' | 'editor' | 'viewer'
type RefundMode = 'FULL' | 'PARTIAL'
type DisputeEvidenceKind = 'CONTRACT_INVOICE' | 'COMMUNICATION_LOG' | 'LOGISTICS_PROOF'

interface BankSlipItemInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerAccountTail?: string | null
  readonly currency: string
  readonly expectedAmountMinor: bigint | number | string
  readonly slipAmountMinor: bigint | number | string
  readonly expectedMemo: string
  readonly slipMemo: string
  readonly slipSerial: string
  readonly slipFileName: string
  readonly submittedAtIso: string
  readonly status?: 'PENDING_REVIEW' | 'RECONCILED'
}

interface RefundOrderItemInput {
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly currency: string
  readonly paidAmountMinor: bigint | number | string
  readonly refundedAmountMinor?: bigint | number | string
  readonly channelLabel?: string
  readonly settledAtIso: string
}

interface DisputeChecklistEntryInput {
  readonly kind?: DisputeEvidenceKind | string
  readonly item?: string
  readonly ready?: boolean
  readonly status?: 'READY' | 'MISSING'
  readonly referenceNote?: string
}

interface DisputeCaseItemInput {
  readonly id: string
  readonly quoteNumber?: string
  readonly buyerName?: string
  readonly currency?: string
  readonly disputedAmountMinor?: bigint | number | string
  readonly reasonSummary?: string
  readonly evidenceDueAtIso: string
  readonly checklist?: readonly DisputeChecklistEntryInput[]
}

interface ReconcileDisputeSnapshotInput {
  readonly actorRole?: string
  readonly onlineGatewayConnected?: boolean
  readonly gatewayProviderName?: string | null
  readonly referenceNowIso?: string
  readonly bankSlips?: readonly BankSlipItemInput[]
  readonly refundableOrders?: readonly RefundOrderItemInput[]
  readonly disputes?: readonly DisputeCaseItemInput[]
}

interface ReconcileDisputeWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ReconcileDisputeSnapshotInput
}

interface ReconcileDisputeWorkbenchModule {
  readonly ReconcileDisputeWorkbench: ComponentType<ReconcileDisputeWorkbenchProps>
}

interface ReconcileDisputePageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface ReconcileDisputeModelModule {
  readonly DISPUTE_EVIDENCE_KINDS: readonly DisputeEvidenceKind[]
  readonly normalizeActorRole: (rawRole?: string | null) => ReconcileActorRole
  readonly canAuthorizeFinanceWrite: (role: ReconcileActorRole) => boolean
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'PAY' | 'SLP' | 'RCN' | 'RF' | 'DSP' | 'EVD' | 'QTE' | 'SCP' | 'REF') => string
  readonly currencyFractionDigits: (currency: string) => 0 | 2 | 3
  readonly parseMajorAmountToMinor: (
    rawInput: string,
    currency: string,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE' }
  readonly formatMinorAmount: (minor: bigint, currency: string) => string
  readonly normalizeBankSlipItem: (input: BankSlipItemInput) => {
    readonly shortRef: string
    readonly paymentShortRef: string
    readonly expectedAmountMinor: bigint
    readonly slipAmountMinor: bigint
    readonly amountMatched: boolean
    readonly memoMatched: boolean
    readonly fullyMatched: boolean
  }
  readonly evaluateSlipReconcileGate: (params: {
    readonly actorRole: ReconcileActorRole
    readonly item: ReturnType<ReconcileDisputeModelModule['normalizeBankSlipItem']>
    readonly note: string
  }) => { readonly ok: true; readonly cleanNote: string } | { readonly ok: false; readonly code: string }
  readonly normalizeRefundOrderItem: (input: RefundOrderItemInput) => {
    readonly paymentRequestId: string
    readonly paymentShortRef: string
    readonly currency: string
    readonly paidAmountMinor: bigint
    readonly refundedAmountMinor: bigint
    readonly refundableBalanceMinor: bigint
  }
  readonly validateRefundSubmission: (params: {
    readonly onlineGatewayConnected: boolean
    readonly actorRole: ReconcileActorRole
    readonly order: ReturnType<ReconcileDisputeModelModule['normalizeRefundOrderItem']> | null
    readonly mode: RefundMode
    readonly partialAmountInput: string
    readonly reason: string
  }) =>
    | { readonly ok: true; readonly refundMinor: bigint; readonly remainingBalanceMinor: bigint; readonly cleanReason: string }
    | { readonly ok: false; readonly code: string }
  readonly validateStepUpCode: (rawCode: string) => boolean
  readonly isStepUpRequiredResponse: (status: number, payload: unknown) => boolean
  readonly normalizeRefundConfirmationNo: (rawNo?: string | null, seed?: string) => string
  readonly buildRefundPdfHref: (rfConfirmationNo: string) => string
  readonly computeDisputeCountdown: (
    dueAtIso: string,
    nowIso: string,
  ) => {
    readonly isExpired: boolean
    readonly remainingMs: number
    readonly days: number
    readonly hours: number
    readonly minutes: number
  }
}

async function loadTargetModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(TARGET_DIR, fileName))) as T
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
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

const SLIP_MATCHED_UUID = '1a2b3c4d-1111-4222-8333-444455556666'
const SLIP_MISMATCH_UUID = '2b3c4d5e-2222-4333-9444-555566667777'
const PAY_REQ_WIRE_UUID = '3c4d5e6f-3333-4444-8555-666677778888'
const PAY_REQ_MISMATCH_UUID = '4d5e6f70-4444-4555-9666-777788889999'
const PAY_REQ_ONLINE_UUID = '5e6f7081-5555-4666-8777-88889999aaaa'
const DISPUTE_ACTIVE_UUID = '6f708192-6666-4777-9888-9999aaaabbbb'
const DISPUTE_EXPIRED_UUID = '708192a3-7777-4888-8999-aaaabbbbcccc'
const TENANT_UUID = '8192a3b4-8888-4999-9aaa-bbbbccccdddd'
const USER_UUID = '92a3b4c5-9999-4aaa-8bbb-ccccddddeeee'

const BASE_NOW_ISO = '2026-12-17T10:00:00.000Z'

const SAMPLE_MATCHED_SLIP: BankSlipItemInput = {
  id: SLIP_MATCHED_UUID,
  paymentRequestId: PAY_REQ_WIRE_UUID,
  quoteNumber: 'Q-2026-8801',
  payerName: `Nordic Harbor Lighting GmbH (${TENANT_UUID})`,
  payerAccountTail: 'DE89370400440532013000',
  currency: 'USD',
  expectedAmountMinor: '125000',
  slipAmountMinor: '125000',
  expectedMemo: 'PI-2026-8801',
  slipMemo: '  pi-2026-8801 ',
  slipSerial: 'HSBC-20261217-0192',
  slipFileName: 'nordic-wire-slip-8801.pdf',
  submittedAtIso: '2026-12-17T08:15:00.000Z',
  status: 'PENDING_REVIEW',
}

const SAMPLE_MISMATCH_SLIP: BankSlipItemInput = {
  id: SLIP_MISMATCH_UUID,
  paymentRequestId: PAY_REQ_MISMATCH_UUID,
  quoteNumber: 'Q-2026-8802',
  payerName: 'Baltic Industrial Supply Oy',
  payerAccountTail: 'FI2112345600000785',
  currency: 'USD',
  expectedAmountMinor: '98000',
  slipAmountMinor: '95000',
  expectedMemo: 'PI-2026-8802',
  slipMemo: 'WIRE-UNKNOWN-REF',
  slipSerial: 'SEB-20261217-0441',
  slipFileName: 'baltic-short-slip.pdf',
  submittedAtIso: '2026-12-17T09:00:00.000Z',
  status: 'PENDING_REVIEW',
}

const SAMPLE_REFUND_ORDER: RefundOrderItemInput = {
  paymentRequestId: PAY_REQ_ONLINE_UUID,
  quoteNumber: 'Q-2026-9105',
  buyerName: 'Alpine Kitchen Appliances AG',
  currency: 'USD',
  paidAmountMinor: '200000',
  refundedAmountMinor: '50000',
  channelLabel: 'Card Acquiring',
  settledAtIso: '2026-12-15T14:20:00.000Z',
}

function buildSampleSnapshot(overrides: Partial<ReconcileDisputeSnapshotInput> = {}): ReconcileDisputeSnapshotInput {
  return {
    actorRole: 'finance',
    onlineGatewayConnected: true,
    gatewayProviderName: 'GlobalPay Checkout',
    referenceNowIso: BASE_NOW_ISO,
    bankSlips: [SAMPLE_MATCHED_SLIP, SAMPLE_MISMATCH_SLIP],
    refundableOrders: [SAMPLE_REFUND_ORDER],
    disputes: [
      {
        id: DISPUTE_ACTIVE_UUID,
        quoteNumber: 'Q-2026-7701',
        buyerName: 'Rhine Commercial Fixtures BV',
        currency: 'USD',
        disputedAmountMinor: '86000',
        reasonSummary: 'Buyer requested delivery receipt verification',
        evidenceDueAtIso: '2026-12-19T15:30:00.000Z',
        checklist: [
          { kind: 'CONTRACT_INVOICE', ready: false, referenceNote: '' },
          { kind: 'COMMUNICATION_LOG', ready: false, referenceNote: '' },
          { kind: 'LOGISTICS_PROOF', ready: false, referenceNote: '' },
        ],
      },
      {
        id: DISPUTE_EXPIRED_UUID,
        quoteNumber: 'Q-2026-7610',
        buyerName: 'WestCoast Retail Lighting LLC',
        currency: 'USD',
        disputedAmountMinor: '43000',
        reasonSummary: 'Submission window closed',
        evidenceDueAtIso: '2026-12-16T08:00:00.000Z',
        checklist: [
          { kind: 'CONTRACT_INVOICE', ready: true, referenceNote: 'PI-7610' },
          { kind: 'COMMUNICATION_LOG', ready: false, referenceNote: '' },
          { kind: 'LOGISTICS_PROOF', ready: false, referenceNote: '' },
        ],
      },
    ],
    ...overrides,
  }
}

describe('ADM-RECONCILE-REFUND-DISPUTE · 水单核销财务门禁、二次验证原路退款与争议举证三回执专页', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)

    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mount(node: ReactNode, locale: EnabledAdminLocale = 'zh-CN'): Promise<void> {
    await act(async () => {
      root.render(withIntl(locale, node))
    })
    await flushUi()
  }

  it('1. 独占目录文件齐备、Tokens v2 零硬编码色值/零非语义色板/零 100vw、双语字典 100% 递归对称且零内部代号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'reconcile-dispute-model.ts',
      'reconcile-dispute-overlay.tsx',
      'quotes-reconcile-drawer.tsx',
      'quotes-refund-dialog.tsx',
      'reconcile-dispute-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(TARGET_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(TARGET_DIR, 'reconcile-dispute-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(TARGET_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allEntries = readdirSync(TARGET_DIR)
    for (const entry of allEntries) {
      const content = readFileSync(join(TARGET_DIR, entry), 'utf8')
      expect(content, `${entry} 不得泄露内部编号或调试字样`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
      if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
        expect(content, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(content, `${entry} 禁止 rgb/hsl 硬编码函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(content, `${entry} 禁止 100vw 导致横向滚动条溢出`).not.toMatch(/\b100vw\b/)
        expect(content, `${entry} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
        expect(content, `${entry} 禁止非语义默认色板`).not.toMatch(NON_SEMANTIC_PALETTE_RE)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(TARGET_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(TARGET_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不能为空`).not.toBe('')
      expect(v, `en:${k} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不能为空`).not.toBe('')
    }
  })

  it('2. 纯领域模型：无损 BigInt 多币种换算、水单金额与附言匹配、角色授权门禁、退款上限与倒计时计算准确', async () => {
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')

    // 0 / 2 / 3 位小数与超 Number.MAX_SAFE_INTEGER 无损 BigInt 解析
    expect(model.currencyFractionDigits('VND')).toBe(0)
    expect(model.currencyFractionDigits('USD')).toBe(2)
    expect(model.currencyFractionDigits('KWD')).toBe(3)

    expect(model.parseMajorAmountToMinor('50000', 'VND')).toEqual({ ok: true, minor: 50000n })
    expect(model.parseMajorAmountToMinor('1250.5', 'USD')).toEqual({ ok: true, minor: 125050n })
    expect(model.parseMajorAmountToMinor('12.345', 'KWD')).toEqual({ ok: true, minor: 12345n })
    expect(model.parseMajorAmountToMinor('9007199254740993.07', 'USD')).toEqual({
      ok: true,
      minor: 900719925474099307n,
    })
    expect(model.parseMajorAmountToMinor('0', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorAmountToMinor('12.999', 'USD')).toEqual({ ok: false, code: 'INVALID_FORMAT' })

    // 角色门禁：仅 owner / finance 允许财务写操作
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('OWNER'))).toBe(true)
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('finance'))).toBe(true)
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('sales'))).toBe(false)
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('editor'))).toBe(false)
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('viewer'))).toBe(false)
    expect(model.canAuthorizeFinanceWrite(model.normalizeActorRole('unknown'))).toBe(false)

    // 水单金额 + 附言匹配与门禁
    const matchedSlip = model.normalizeBankSlipItem(SAMPLE_MATCHED_SLIP)
    const mismatchedSlip = model.normalizeBankSlipItem(SAMPLE_MISMATCH_SLIP)
    expect(matchedSlip.amountMatched).toBe(true)
    expect(matchedSlip.memoMatched).toBe(true)
    expect(matchedSlip.fullyMatched).toBe(true)
    expect(mismatchedSlip.amountMatched).toBe(false)
    expect(mismatchedSlip.memoMatched).toBe(false)

    expect(model.evaluateSlipReconcileGate({ actorRole: 'sales', item: matchedSlip, note: 'Checked' })).toEqual({
      ok: false,
      code: 'ROLE_FORBIDDEN',
    })
    expect(model.evaluateSlipReconcileGate({ actorRole: 'finance', item: mismatchedSlip, note: 'Checked' })).toEqual({
      ok: false,
      code: 'AMOUNT_MISMATCH',
    })
    expect(model.evaluateSlipReconcileGate({ actorRole: 'finance', item: matchedSlip, note: '   ' })).toEqual({
      ok: false,
      code: 'NOTE_REQUIRED',
    })
    expect(model.evaluateSlipReconcileGate({ actorRole: 'finance', item: matchedSlip, note: '  Bank wire verified  ' })).toEqual({
      ok: true,
      cleanNote: 'Bank wire verified',
    })

    // 退款上限校验与 RF- 单号规范化
    const order = model.normalizeRefundOrderItem(SAMPLE_REFUND_ORDER)
    expect(order.refundableBalanceMinor).toBe(150000n)
    expect(
      model.validateRefundSubmission({
        onlineGatewayConnected: true,
        actorRole: 'finance',
        order,
        mode: 'PARTIAL',
        partialAmountInput: '1500.01',
        reason: 'Partial return',
      }),
    ).toEqual({ ok: false, code: 'AMOUNT_EXCEEDS_BALANCE' })
    expect(
      model.validateRefundSubmission({
        onlineGatewayConnected: true,
        actorRole: 'finance',
        order,
        mode: 'FULL',
        partialAmountInput: '',
        reason: 'Order cancelled',
      }),
    ).toEqual({
      ok: true,
      refundMinor: 150000n,
      remainingBalanceMinor: 0n,
      cleanReason: 'Order cancelled',
    })

    const rfFromUuid = model.normalizeRefundConfirmationNo(PAY_REQ_ONLINE_UUID)
    expect(rfFromUuid.startsWith('RF-')).toBe(true)
    expect(model.containsRawUuid(rfFromUuid)).toBe(false)
    expect(model.containsRawUuid(model.buildRefundPdfHref(rfFromUuid))).toBe(false)

    // 争议倒计时与逾期判定
    const activeCountdown = model.computeDisputeCountdown('2026-12-19T15:30:00.000Z', BASE_NOW_ISO)
    expect(activeCountdown).toMatchObject({ isExpired: false, days: 2, hours: 5, minutes: 30 })
    const expiredCountdown = model.computeDisputeCountdown('2026-12-16T08:00:00.000Z', BASE_NOW_ISO)
    expect(expiredCountdown.isExpired).toBe(true)
  })

  it('3. 路由鉴权、LocalDemoNotice 守卫及 loading.tsx / error.tsx 边界无内部堆栈与 UUID 泄露', async () => {
    const pageMod = await loadTargetModule<ReconcileDisputePageModule>('page.tsx')
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mount(demoTree)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    const loadingMod = await loadTargetModule<{ readonly default: () => Promise<ReactElement> }>('loading.tsx')
    await mount(await loadingMod.default())
    const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadTargetModule<{ readonly default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/app tenant=${TENANT_UUID}`), {
      digest: 'ERR_RECON_502',
      stack: 'Error: secret-stack\n  at /srv/internal/payments.ts:99:3',
    })
    await mount(h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('secret-stack')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
  })

  it('4. 水单核销抽屉：金额与附言匹配核销调用 POST /api/payment-requests/[id]/reconcile 并生成核销回执，不匹配单据硬拦截', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const matchedShort = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')
    const mismatchShort = model.toShortEntityRef(SLIP_MISMATCH_UUID, 'SLP')

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        receiptNo: 'RCN-20261217-01',
        status: 'RECONCILED',
        reconciledAtIso: '2026-12-17T10:05:00.000Z',
      }),
    )

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance' }),
      }),
    )

    // 先打开金额/附言不匹配的水单，确认阻断不可提交且 0 请求
    const openMismatchBtn = mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${mismatchShort}"]`)
    await act(async () => openMismatchBtn.click())
    await flushUi()

    const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
    expect(drawer.open).toBe(true)
    expect(drawer.getAttribute('aria-labelledby')).toBeTruthy()
    expect(drawer.hasAttribute('role')).toBe(false)
    expect(drawer.hasAttribute('aria-modal')).toBe(false)
    expect(drawer.querySelector('[data-amount-match="mismatch"]')).not.toBeNull()
    expect(drawer.querySelector('[data-memo-match="mismatch"]')).not.toBeNull()

    const mismatchSubmitBtn = mustQuery<HTMLButtonElement>(drawer, 'button[data-action="submit-reconcile"]')
    expect(mismatchSubmitBtn.disabled).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()

    // 关闭后打开金额 + 付款附言完全匹配的水单完成核销
    const closeBtn = mustQuery<HTMLButtonElement>(drawer, 'button[data-action="close-overlay"]')
    await act(async () => closeBtn.click())
    await flushUi()

    const openMatchedBtn = mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedShort}"]`)
    await act(async () => openMatchedBtn.click())
    await flushUi()

    expect(drawer.open).toBe(true)
    expect(drawer.querySelector('[data-amount-match="matched"]')).not.toBeNull()
    expect(drawer.querySelector('[data-memo-match="matched"]')).not.toBeNull()

    const noteInput = mustQuery<HTMLTextAreaElement>(drawer, 'textarea[data-field="reconcile-note"]')
    await act(async () => setControlValue(noteInput, '汇丰水单金额 USD 1,250.00 与附言 PI-2026-8801 核对无误'))

    const submitBtn = mustQuery<HTMLButtonElement>(drawer, 'button[data-action="submit-reconcile"]')
    expect(submitBtn.disabled).toBe(false)
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl).toBe(`/api/payment-requests/${encodeURIComponent(PAY_REQ_WIRE_UUID)}/reconcile`)
    expect(reqInit.method).toBe('POST')
    const sentBody = JSON.parse(String(reqInit.body)) as Record<string, unknown>
    expect(sentBody.verifiedAmountMinor).toBe('125000')
    expect(sentBody.note).toContain('PI-2026-8801')

    const receipt = mustQuery<HTMLElement>(host, '[data-receipt-kind="reconcile"]')
    expect(receipt.textContent ?? '').toContain('RCN-20261217-01')
    expect(receipt.textContent ?? '').toContain('USD 1,250.00')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('5. 硬性规则 1（仅财务/所有者可核销）：sales / editor / viewer 严禁渲染核销提交按钮，仅展示只读水单状态与权限说明', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const matchedShort = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')

    for (const nonFinanceRole of ['sales', 'editor', 'viewer'] as const) {
      await mount(
        h(ReconcileDisputeWorkbench, {
          locale: 'zh-CN',
          autoFetch: false,
          viewportMode: 'desktop',
          initialSnapshot: buildSampleSnapshot({ actorRole: nonFinanceRole }),
        }),
      )

      expect(host.querySelector('[data-slot="finance-role-notice"]')).not.toBeNull()
      expect(host.querySelector('[data-action="submit-reconcile"]')).toBeNull()

      // 即使点开水单抽屉预览，也严禁渲染核销提交按钮，仅展示只读水单状态与财务角色权限说明
      const previewBtn = mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedShort}"]`)
      await act(async () => previewBtn.click())
      await flushUi()

      const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
      expect(drawer.open).toBe(true)
      expect(drawer.querySelector('[data-slot="reconcile-role-readonly-notice"]')).not.toBeNull()
      expect(drawer.querySelector('[data-action="submit-reconcile"]')).toBeNull()
      expect(drawer.querySelector('textarea[data-field="reconcile-note"]')).toBeNull()
      expect(host.querySelector('[data-action="submit-reconcile"]')).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })

  it('6. 硬性规则 2（超可退余额前端硬拦截）：部分退款超过剩余可退余额或 <= 0n 时立即内联报错且 0 写请求', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'owner', onlineGatewayConnected: true }),
      }),
    )

    // 当前订单实收 2000.00，已退 500.00，剩余可退余额 1,500.00 (150000n)
    const balanceEl = mustQuery<HTMLElement>(host, '[data-slot="refundable-balance"]')
    expect(balanceEl.textContent ?? '').toContain('USD 1,500.00')

    const partialModeBtn = mustQuery<HTMLButtonElement>(host, 'button[data-refund-mode="PARTIAL"]')
    await act(async () => partialModeBtn.click())
    await flushUi()

    const amountInput = mustQuery<HTMLInputElement>(host, 'input[data-field="partial-refund-amount"]')
    const reasonInput = mustQuery<HTMLInputElement | HTMLTextAreaElement>(host, '[data-field="refund-reason"]')
    const initiateBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="initiate-refund"]')

    await act(async () => setControlValue(reasonInput, '短装差额部分退回'))

    // 场景 A：输入 1500.01（超出可退余额 1 美分） -> 内联报错 + 0 请求
    await act(async () => setControlValue(amountInput, '1500.01'))
    await act(async () => initiateBtn.click())
    await flushUi()

    const errOver = mustQuery<HTMLElement>(host, '[data-slot="refund-amount-error"]')
    expect(errOver.getAttribute('role')).toBe('alert')
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(fetchMock).not.toHaveBeenCalled()

    // 场景 B：输入 0（<= 0n） -> 内联报错 + 0 请求
    await act(async () => setControlValue(amountInput, '0'))
    await act(async () => initiateBtn.click())
    await flushUi()

    expect(host.querySelector('[data-slot="refund-amount-error"]')).not.toBeNull()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('7. 硬性规则 3（step_up_required 原生 <dialog> 二次验证）：自动唤起弹窗完成 6 位动态码续提，生成原路退回说明与 RF- PDF 链接退款回执', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')

    // 第一次请求返回 step_up_required，第二次携带 6 位动态验证码返回成功回执
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'step_up_required', message: 'Dynamic verification required' }, 401)).mockResolvedValueOnce(
      jsonResponse({
        refundId: '9f8e7d6c-5555-4321-8765-123456789abc',
        confirmationNo: 'RF-20261217-0918',
        status: 'PROCESSING',
        processedAtIso: '2026-12-17T10:12:00.000Z',
      }),
    )

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance', onlineGatewayConnected: true }),
      }),
    )

    // 切换为部分退款 600.00 (60000n)
    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-refund-mode="PARTIAL"]').click())
    await flushUi()

    const amountInput = mustQuery<HTMLInputElement>(host, 'input[data-field="partial-refund-amount"]')
    const reasonInput = mustQuery<HTMLInputElement | HTMLTextAreaElement>(host, '[data-field="refund-reason"]')
    await act(async () => {
      setControlValue(amountInput, '600.00')
      setControlValue(reasonInput, '客户部分退货协商一致')
    })

    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-action="initiate-refund"]').click())
    await flushUi()

    // 首次请求已发出，因返回 step_up_required 自动唤起原生 <dialog>
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const stepUpDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-step-up-dialog]')
    expect(stepUpDialog.open).toBe(true)
    expect(stepUpDialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(stepUpDialog.hasAttribute('role')).toBe(false)
    expect(stepUpDialog.hasAttribute('aria-modal')).toBe(false)

    // 输入不足 6 位验证码时前端内联阻断，不发第二次请求
    const codeInput = mustQuery<HTMLInputElement>(stepUpDialog, 'input[data-field="step-up-code-input"]')
    const confirmStepUpBtn = mustQuery<HTMLButtonElement>(stepUpDialog, 'button[data-action="confirm-step-up-refund"]')
    await act(async () => setControlValue(codeInput, '12345'))
    await act(async () => confirmStepUpBtn.click())
    await flushUi()

    expect(stepUpDialog.querySelector('[data-slot="step-up-error"]')).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 输入合法 6 位动态验证码后续提成功
    await act(async () => setControlValue(codeInput, '842913'))
    await act(async () => confirmStepUpBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [secondUrl, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(secondUrl).toBe(`/api/payment-requests/${encodeURIComponent(PAY_REQ_ONLINE_UUID)}/refund`)
    const headers = new Headers(secondInit.headers)
    expect(headers.get('X-Step-Up-Code')).toBe('842913')
    const secondBody = JSON.parse(String(secondInit.body)) as Record<string, unknown>
    expect(secondBody.stepUpCode).toBe('842913')
    expect(secondBody.amountMinor).toBe('60000')
    expect(secondBody.mode).toBe('PARTIAL')

    // 弹窗关闭，剩余可退余额扣减为 USD 900.00，展示原路退回说明、退款回执及 RF- PDF 下载链接
    expect(stepUpDialog.open).toBe(false)
    expect(mustQuery<HTMLElement>(host, '[data-slot="refundable-balance"]').textContent ?? '').toContain('USD 900.00')

    const refundReceipt = mustQuery<HTMLElement>(host, '[data-receipt-kind="refund"]')
    expect(refundReceipt.textContent ?? '').toContain('RF-20261217-0918')
    expect(refundReceipt.textContent ?? '').toContain('USD 600.00')
    expect(refundReceipt.querySelector('[data-slot="original-route-notice"]')).not.toBeNull()

    const pdfLink = mustQuery<HTMLAnchorElement>(refundReceipt, 'a[data-slot="refund-pdf-link"]')
    expect(pdfLink.getAttribute('href') ?? '').toContain('RF-20261217-0918')
    expect(pdfLink.getAttribute('href') ?? '').toContain('.pdf')
    expect(pdfLink.className).toContain('min-h-11')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('8. 支付通道未连接诚实降级：展示“在线退款通道未连接，当前仅开放线下水单核销”，阻断在线退款同时保持线下核销可用', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const matchedShort = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')

    fetchMock.mockResolvedValueOnce(jsonResponse({ receiptNo: 'RCN-OFFLINE-08', status: 'RECONCILED' }))

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance', onlineGatewayConnected: false }),
      }),
    )

    const disconnectedNotice = mustQuery<HTMLElement>(host, '[data-slot="refund-gateway-disconnected"]')
    expect(disconnectedNotice.textContent ?? '').toContain('在线退款通道未连接，当前仅开放线下水单核销')
    expect(host.querySelector('button[data-action="initiate-refund"]')).toBeNull()

    // 线下水单核销依旧完全可用
    await act(async () => mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedShort}"]`).click())
    await flushUi()
    const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
    await act(async () => setControlValue(mustQuery<HTMLTextAreaElement>(drawer, 'textarea[data-field="reconcile-note"]'), '线下电汇到账核销'))
    await act(async () => mustQuery<HTMLButtonElement>(drawer, 'button[data-action="submit-reconcile"]').click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mustQuery<HTMLElement>(host, '[data-receipt-kind="reconcile"]').textContent ?? '').toContain('RCN-OFFLINE-08')
  })

  it('9. 争议证据清单逐项就绪、截止倒计时（逾期拦截 0 请求）、争议举证回执及核销/退款/争议三回执完备同屏', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const activeCaseRef = model.toShortEntityRef(DISPUTE_ACTIVE_UUID, 'DSP')
    const expiredCaseRef = model.toShortEntityRef(DISPUTE_EXPIRED_UUID, 'DSP')
    const matchedSlipRef = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'owner', onlineGatewayConnected: true }),
      }),
    )

    // 逾期争议案件：倒计时标记已逾期，提交按钮禁用，点击无请求
    const expiredCard = mustQuery<HTMLElement>(host, `article[data-dispute-case="${expiredCaseRef}"]`)
    const expiredCountdown = mustQuery<HTMLElement>(expiredCard, '[data-slot="dispute-countdown"]')
    expect(expiredCountdown.getAttribute('data-expired')).toBe('true')
    expect(expiredCard.querySelector('[data-slot="dispute-expired-notice"]')).not.toBeNull()
    const expiredSubmitBtn = mustQuery<HTMLButtonElement>(expiredCard, 'button[data-action="submit-dispute-evidence"]')
    expect(expiredSubmitBtn.disabled).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()

    // 未逾期案件：展示倒计时（2 天 5 小时 30 分），未勾选任何就绪材料时前端提示并拦截
    const activeCard = mustQuery<HTMLElement>(host, `article[data-dispute-case="${activeCaseRef}"]`)
    const activeCountdown = mustQuery<HTMLElement>(activeCard, '[data-slot="dispute-countdown"]')
    expect(activeCountdown.getAttribute('data-expired')).toBe('false')
    expect(activeCountdown.textContent ?? '').toContain('2')

    const activeSubmitBtn = mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="submit-dispute-evidence"]')
    await act(async () => activeSubmitBtn.click())
    await flushUi()
    expect(activeCard.querySelector('[data-slot="dispute-validation-error"]')).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 逐项勾选三类证据（合同发票、沟通记录、物流凭证）并填写编号与举证说明
    for (const kind of ['CONTRACT_INVOICE', 'COMMUNICATION_LOG', 'LOGISTICS_PROOF'] as const) {
      const toggleBtn = mustQuery<HTMLButtonElement>(activeCard, `button[data-action="toggle-evidence-item"][data-evidence-kind="${kind}"]`)
      await act(async () => toggleBtn.click())
      const refInput = mustQuery<HTMLInputElement>(activeCard, `input[data-field="evidence-ref"][data-evidence-kind="${kind}"]`)
      await act(async () => setControlValue(refInput, `DOC-${kind}-01`))
    }
    const statementInput = mustQuery<HTMLTextAreaElement>(activeCard, 'textarea[data-field="dispute-statement"]')
    await act(async () => setControlValue(statementInput, '形式发票、往来邮件与 DHL 签收底单已全部核验归档'))

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        evidenceReceiptNo: 'EVD-20261217-7701',
        submittedAtIso: '2026-12-17T10:15:00.000Z',
      }),
    )

    await act(async () => activeSubmitBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [disputeUrl, disputeInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(disputeUrl).toBe(`/api/merchant/disputes/${encodeURIComponent(DISPUTE_ACTIVE_UUID)}/evidence`)
    expect(disputeInit.method).toBe('POST')
    const disputePayload = JSON.parse(String(disputeInit.body)) as { checklist: { kind: string; ready: boolean }[]; statement: string }
    expect(disputePayload.checklist.filter((c) => c.ready)).toHaveLength(3)
    expect(disputePayload.statement).toContain('DHL')

    // 再依次完成水单核销与全额退款（预先填入 6 位动态验证码直接通过），验证三种回执同时完备呈现
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ receiptNo: 'RCN-20261217-8801', status: 'RECONCILED' }))
      .mockResolvedValueOnce(jsonResponse({ confirmationNo: 'RF-20261217-9105', status: 'SUCCEEDED' }))

    await act(async () => mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedSlipRef}"]`).click())
    await flushUi()
    const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
    await act(async () => setControlValue(mustQuery<HTMLTextAreaElement>(drawer, 'textarea[data-field="reconcile-note"]'), '全额电汇水单核销完成'))
    await act(async () => mustQuery<HTMLButtonElement>(drawer, 'button[data-action="submit-reconcile"]').click())
    await flushUi()

    // 全额退款携带 6 位动态验证码直接提交
    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-refund-mode="FULL"]').click())
    await flushUi()
    await act(async () => setControlValue(mustQuery<HTMLInputElement | HTMLTextAreaElement>(host, '[data-field="refund-reason"]'), '订单取消全额原路退回'))
    await act(async () => setControlValue(mustQuery<HTMLInputElement>(host, 'input[data-field="inline-step-up-code"]'), '369258'))
    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-action="initiate-refund"]').click())
    await flushUi()

    expect(host.querySelector('[data-receipt-kind="reconcile"]')).not.toBeNull()
    expect(host.querySelector('[data-receipt-kind="refund"]')).not.toBeNull()
    expect(host.querySelector('[data-receipt-kind="dispute"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('10. 失败保稿可重试与防重连点：请求在途锁定提交按钮防连点，500 失败保留已填草稿并支持重试成功', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const activeCaseRef = model.toShortEntityRef(DISPUTE_ACTIVE_UUID, 'DSP')

    let resolveInFlight: ((res: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInFlight = resolvePromise
        }),
    )

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance' }),
      }),
    )

    const activeCard = mustQuery<HTMLElement>(host, `article[data-dispute-case="${activeCaseRef}"]`)
    await act(async () => mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="toggle-evidence-item"][data-evidence-kind="CONTRACT_INVOICE"]').click())
    const statementInput = mustQuery<HTMLTextAreaElement>(activeCard, 'textarea[data-field="dispute-statement"]')
    await act(async () => setControlValue(statementInput, '首次提交保留的证据陈述稿件'))

    const submitBtn = mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="submit-dispute-evidence"]')

    // 连续点击两次，防重连点确保只触发 1 次请求
    await act(async () => {
      submitBtn.click()
      submitBtn.click()
    })
    expect(submitBtn.disabled).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 首次返回 500 失败 -> 保留陈述文本与勾选状态，展示错误提示
    await act(async () => {
      resolveInFlight?.(jsonResponse({ error: 'temporary_upstream_error' }, 500))
    })
    await flushUi()

    expect(activeCard.querySelector('[data-slot="dispute-submit-error"]')).not.toBeNull()
    expect(statementInput.value).toBe('首次提交保留的证据陈述稿件')
    expect(
      mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="toggle-evidence-item"][data-evidence-kind="CONTRACT_INVOICE"]').getAttribute(
        'aria-pressed',
      ),
    ).toBe('true')

    // 重试返回 200 -> 生成举证回执
    fetchMock.mockResolvedValueOnce(jsonResponse({ evidenceReceiptNo: 'EVD-RETRY-OK' }))
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mustQuery<HTMLElement>(host, '[data-receipt-kind="dispute"]').textContent ?? '').toContain('EVD-RETRY-OK')
  })

  it('11. 双视口响应式与无障碍：1440 桌面语义化 <table>（含 <caption> 与 <th scope="col">）、390 移动卡片、min-h-11 触控与 Escape 焦点回退', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const matchedShort = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')

    // 1440 桌面语义化表格校验
    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance' }),
      }),
    )

    const table = mustQuery<HTMLTableElement>(host, '[data-layout-mode="desktop-table"] table')
    expect(table.querySelector('caption')?.textContent?.trim()).toBeTruthy()
    const colHeaders = Array.from(table.querySelectorAll('thead th'))
    expect(colHeaders.length).toBeGreaterThanOrEqual(5)
    for (const th of colHeaders) {
      expect(th.getAttribute('scope')).toBe('col')
    }
    expect(host.querySelector('[data-layout-mode="mobile-cards"]')).toBeNull()

    // 打开抽屉后按 Escape 关闭并将焦点归还触发按钮
    const triggerBtn = mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedShort}"]`)
    triggerBtn.focus()
    await act(async () => triggerBtn.click())
    await flushUi()

    const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
    expect(drawer.open).toBe(true)
    await act(async () => {
      drawer.dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }))
      drawer.close()
    })
    await flushUi()
    expect(drawer.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    // 390 移动卡片视口与全控件 min-h-11 校验
    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'mobile',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'finance' }),
      }),
    )

    expect(host.querySelector('[data-layout-mode="desktop-table"]')).toBeNull()
    const mobileCards = mustQuery<HTMLElement>(host, '[data-layout-mode="mobile-cards"]')
    expect(mobileCards.className).toContain('min-w-0')

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, input, select, textarea'))
    expect(controls.length).toBeGreaterThan(8)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName}`).toContain('min-h-11')
    }
  })

  it('12. 英文（en）全链路（含原生弹窗与三种回执）零中文字符残留且全 DOM innerHTML 零 36 位原始 UUID 泄漏', async () => {
    const { ReconcileDisputeWorkbench } = await loadTargetModule<ReconcileDisputeWorkbenchModule>('reconcile-dispute-workbench.tsx')
    const model = await loadTargetModule<ReconcileDisputeModelModule>('reconcile-dispute-model.ts')
    const matchedShort = model.toShortEntityRef(SLIP_MATCHED_UUID, 'SLP')
    const activeCaseRef = model.toShortEntityRef(DISPUTE_ACTIVE_UUID, 'DSP')

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ receiptNo: PAY_REQ_WIRE_UUID, status: 'RECONCILED' }))
      .mockResolvedValueOnce(jsonResponse({ code: 'step_up_required' }, 401))
      .mockResolvedValueOnce(jsonResponse({ confirmationNo: PAY_REQ_ONLINE_UUID, status: 'SUCCEEDED' }))
      .mockResolvedValueOnce(jsonResponse({ evidenceReceiptNo: DISPUTE_ACTIVE_UUID }))

    await mount(
      h(ReconcileDisputeWorkbench, {
        locale: 'en',
        autoFetch: false,
        viewportMode: 'desktop',
        initialSnapshot: buildSampleSnapshot({ actorRole: 'owner', onlineGatewayConnected: true }),
      }),
      'en',
    )

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 1) 英文水单核销（即使后端返回原始 UUID 作为 receiptNo 也会被前端全量脱敏）
    await act(async () => mustQuery<HTMLButtonElement>(host, `button[data-action="open-reconcile-drawer"][data-slip-ref="${matchedShort}"]`).click())
    await flushUi()
    const drawer = mustQuery<HTMLDialogElement>(host, 'dialog[data-reconcile-drawer]')
    expect(drawer.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => setControlValue(mustQuery<HTMLTextAreaElement>(drawer, 'textarea[data-field="reconcile-note"]'), 'Verified wire payment in English'))
    await act(async () => mustQuery<HTMLButtonElement>(drawer, 'button[data-action="submit-reconcile"]').click())
    await flushUi()

    // 2) 英文二次验证弹窗与退款回执（即使后端返回原始 UUID 作为 confirmationNo 也脱敏为 RF-...）
    await act(async () => setControlValue(mustQuery<HTMLInputElement | HTMLTextAreaElement>(host, '[data-field="refund-reason"]'), 'Full customer refund'))
    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-action="initiate-refund"]').click())
    await flushUi()
    const stepUpDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-step-up-dialog]')
    expect(stepUpDialog.open).toBe(true)
    expect(stepUpDialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => setControlValue(mustQuery<HTMLInputElement>(stepUpDialog, 'input[data-field="step-up-code-input"]'), '753159'))
    await act(async () => mustQuery<HTMLButtonElement>(stepUpDialog, 'button[data-action="confirm-step-up-refund"]').click())
    await flushUi()

    // 3) 英文争议举证回执
    const activeCard = mustQuery<HTMLElement>(host, `article[data-dispute-case="${activeCaseRef}"]`)
    await act(async () => mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="toggle-evidence-item"][data-evidence-kind="LOGISTICS_PROOF"]').click())
    await act(async () =>
      setControlValue(mustQuery<HTMLTextAreaElement>(activeCard, 'textarea[data-field="dispute-statement"]'), 'Signed courier POD attached'),
    )
    await act(async () => mustQuery<HTMLButtonElement>(activeCard, 'button[data-action="submit-dispute-evidence"]').click())
    await flushUi()

    expect(host.querySelector('[data-receipt-kind="reconcile"]')).not.toBeNull()
    expect(host.querySelector('[data-receipt-kind="refund"]')).not.toBeNull()
    expect(host.querySelector('[data-receipt-kind="dispute"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})
