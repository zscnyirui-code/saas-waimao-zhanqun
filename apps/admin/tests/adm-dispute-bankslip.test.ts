// @vitest-environment happy-dom
// ADM-DISPUTE-BANKSLIP（UI-MB-13b / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/finance/disputes/** 文件完整性、纯领域模型无 'use client'、Tokens v2 零硬编码色值与非语义色板、
//    loading.tsx / 'use client' error.tsx 边界行为、中英双语键集 100% 对称且零内部研发代号泄漏；
// 2. 纯领域模型：BigInt 整数最小货币单位（结合 @platform/core currencyExponent 支持 USD/CNY/VND 等多币种零浮点误差）、
//    36 位原始 UUID 全量脱敏、财务/所有者角色权限守卫、机构截止时间判定、水单阻断原因分类与退款余额上限校验；
// 3. 路由鉴权（requireSession）、未开通本地演示会话守卫（isUnprovisionedLocalDemoSession -> LocalDemoNotice）、
//    页头导航入口与 GET /api/merchant/disputes/evidence-queue + GET /api/finance/bank-slips 404/501 诚实降级；
// 4. 财务角色守卫与 HTTP 403 无权态：非财务/所有者角色或接口返回 403 时渲染明确无权态，隐藏全部核销/举证/退款写入按钮；
// 5. 拒付举证面板：补传签收证明与举证摘要、已过机构截止时间（deadline_passed）强拦截提交按钮并提示截止已过、
//    裁决状态呈现（支持商户 won / 维持拒付 lost / 人工录入审核中 under_review）与“裁决状态仅展示人工录入结果”诚实说明；
// 6. 水单与流水匹配面板：单一语义化响应式表格（390px 卡片化折行）、BigInt 分位金额比对、可手工核销闭环与不可手工核销态
//    （金额不符、币种不符、已核销、渠道托管单）禁用核销按钮并说明阻断原因；
// 7. 退款金额与授权检查：BigInt 分位金额严格 > 0n 且 <= 可退余额上限（超 1 分即实时 role="alert" 拦截）、
//    原生 <dialog>（showModal、零冗余 role="dialog"/aria-modal）二次确认、未确认零请求、404/501 诚实提示后端未接通、
//    200 成功后进入 awaiting_issuer_receipt（等待机构退款回执）诚实态，绝不伪造已退款到账；
// 8. 英文（en）全链路（含原生 <dialog> 打开态与回执态）零中文字符残留、零 36 位 UUID 泄漏与全部交互控件 >=44px（min-h-11）。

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
const DISPUTES_DIR = resolve(HERE, '../src/app/finance/disputes')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type FinanceActorRole = 'owner' | 'finance' | 'admin' | 'operations' | 'sales' | 'viewer' | 'unknown'
type DisputeChecklistItemKind = 'PROFORMA_INVOICE' | 'COMMUNICATION' | 'DELIVERY_PROOF' | 'OTHER'
type DisputeChecklistStatus = 'MISSING' | 'READY'
type DisputeRulingStatus = 'open' | 'under_review' | 'won' | 'lost'
type DisputeCasePhase = 'actionable' | 'deadline_passed' | 'under_review' | 'closed_won' | 'closed_lost'
type BankSlipBlockReason = 'NONE' | 'AMOUNT_MISMATCH' | 'CURRENCY_MISMATCH' | 'ALREADY_RECONCILED' | 'CHANNEL_ESCROW' | 'LEDGER_PENDING'
type RefundOrderStatus = 'refundable' | 'awaiting_issuer_receipt'

interface DisputeChecklistEntry {
  readonly item: DisputeChecklistItemKind
  readonly status: DisputeChecklistStatus
}

interface DisputeCaseInput {
  readonly id: string
  readonly orderLabel?: string
  readonly status?: string
  readonly rulingStatus?: DisputeRulingStatus
  readonly evidenceDueAt: string | null
  readonly deadlinePassed?: boolean
  readonly amountMinor?: bigint | number | string | null
  readonly currency?: string
  readonly checklist: readonly DisputeChecklistEntry[]
  readonly deliveryProofRef?: string | null
  readonly evidenceSummary?: string | null
}

interface NormalizedDisputeCase {
  readonly shortRef: string
  readonly orderLabel: string
  readonly rulingStatus: DisputeRulingStatus
  readonly phase: DisputeCasePhase
  readonly evidenceDueAt: string | null
  readonly isDeadlinePassed: boolean
  readonly canSubmitEvidence: boolean
  readonly amountMinor: bigint | null
  readonly currency: string
  readonly checklist: readonly DisputeChecklistEntry[]
  readonly missingCount: number
  readonly deliveryProofRef: string
  readonly evidenceSummary: string
  readonly rulingManualOnly: boolean
}

interface BankSlipMatchInput {
  readonly id: string
  readonly orderRef?: string
  readonly payerName: string
  readonly bankReference?: string
  readonly slipAmountMinor: bigint | number | string
  readonly slipCurrency: string
  readonly ledgerTxnId?: string | null
  readonly ledgerAmountMinor?: bigint | number | string | null
  readonly ledgerCurrency?: string | null
  readonly channelMode?: 'BANK_TRANSFER' | 'CHANNEL_ESCROW'
  readonly status?: 'PENDING_MATCH' | 'RECONCILED'
  readonly submittedAt?: string
  readonly writeOffNote?: string | null
}

interface NormalizedBankSlipMatch {
  readonly shortRef: string
  readonly orderShortRef: string
  readonly payerName: string
  readonly bankReference: string
  readonly slipAmountMinor: bigint
  readonly slipCurrency: string
  readonly ledgerTxnShortRef: string | null
  readonly ledgerAmountMinor: bigint | null
  readonly ledgerCurrency: string | null
  readonly signedDeltaMinor: bigint | null
  readonly absDeltaMinor: bigint | null
  readonly channelMode: 'BANK_TRANSFER' | 'CHANNEL_ESCROW'
  readonly status: 'PENDING_MATCH' | 'RECONCILED'
  readonly blockReason: BankSlipBlockReason
  readonly canManualWriteOff: boolean
  readonly submittedAt: string
  readonly writeOffNote: string
}

interface RefundablePaymentInput {
  readonly id: string
  readonly orderTitle: string
  readonly buyerLabel?: string
  readonly currency: string
  readonly capturedMinor: bigint | number | string
  readonly alreadyRefundedMinor?: bigint | number | string
  readonly status?: RefundOrderStatus
  readonly activeRefundRef?: string | null
  readonly updatedAt?: string
}

interface NormalizedRefundablePayment {
  readonly shortRef: string
  readonly orderTitle: string
  readonly buyerLabel: string
  readonly currency: string
  readonly capturedMinor: bigint
  readonly alreadyRefundedMinor: bigint
  readonly refundableBalanceMinor: bigint
  readonly status: RefundOrderStatus
  readonly activeRefundRef: string | null
  readonly updatedAt: string
}

interface DisputeBankslipWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly actorRole?: FinanceActorRole | string
  readonly referenceNowIso?: string
  readonly pspDisputeConnected?: boolean
  readonly autoFetch?: boolean
  readonly initialDisputes?: readonly DisputeCaseInput[]
  readonly initialBankSlips?: readonly BankSlipMatchInput[]
  readonly initialRefundablePayments?: readonly RefundablePaymentInput[]
}

interface DisputeBankslipWorkbenchModule {
  readonly DisputeBankslipWorkbench: ComponentType<DisputeBankslipWorkbenchProps>
}

interface FinanceDisputesPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface DisputeBankslipModelModule {
  readonly MAX_FINANCE_AMOUNT_MINOR: bigint
  readonly FINANCE_WRITE_ROLES: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortFinanceRef: (rawId: string, prefix?: 'DSP' | 'SLP' | 'TXN' | 'RFD' | 'WSP' | 'SCP' | 'RCP' | 'ORD' | 'REF') => string
  readonly buildWorkspaceRef: (rawTenantId?: string) => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly canManageFinanceDisputes: (role?: string | null) => boolean
  readonly isExplicitlyForbiddenRole: (role?: string | null) => boolean
  readonly normalizeCurrencyCode: (raw?: string | null) => string
  readonly toMinorUnitsBigInt: (raw: bigint | number | string) => bigint
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: string,
  ) => { readonly ok: true; readonly minor: bigint; readonly currency: string } | { readonly ok: false; readonly code: string }
  readonly formatMinorAmount: (minor: bigint | number | string, currency?: string, locale?: EnabledAdminLocale) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number | string, currency?: string) => string
  readonly isDisputeDeadlinePassed: (evidenceDueAt: string | null, referenceNowIso?: string, explicitDeadlinePassed?: boolean) => boolean
  readonly normalizeDisputeCase: (
    input: DisputeCaseInput,
    options?: { readonly referenceNowIso?: string; readonly pspDisputeConnected?: boolean },
  ) => NormalizedDisputeCase
  readonly validateDisputeEvidenceInput: (
    caseItem: NormalizedDisputeCase,
    draft: { readonly deliveryProofRef: string; readonly evidenceSummary: string },
  ) => { readonly ok: true; readonly deliveryProofRef: string; readonly evidenceSummary: string } | { readonly ok: false; readonly code: string }
  readonly normalizeBankSlipMatch: (input: BankSlipMatchInput) => NormalizedBankSlipMatch
  readonly validateBankSlipWriteOff: (
    item: NormalizedBankSlipMatch,
    note: string,
  ) => { readonly ok: true; readonly cleanNote: string } | { readonly ok: false; readonly code: string; readonly blockReason?: BankSlipBlockReason }
  readonly normalizeRefundablePayment: (input: RefundablePaymentInput) => NormalizedRefundablePayment
  readonly evaluateRefundAmountDraft: (
    rawMajor: string,
    payment: Pick<NormalizedRefundablePayment, 'currency' | 'refundableBalanceMinor'>,
  ) =>
    | { readonly state: 'empty' }
    | { readonly state: 'invalid'; readonly code: string }
    | {
        readonly state: 'over_limit'
        readonly code: 'EXCEEDS_REFUNDABLE_BALANCE'
        readonly requestedMinor: bigint
        readonly maxMinor: bigint
        readonly excessMinor: bigint
      }
    | {
        readonly state: 'valid'
        readonly requestedMinor: bigint
        readonly remainingAfterRefundMinor: bigint
        readonly isFullRefund: boolean
      }
  readonly validateRefundDialogSubmission: (params: {
    readonly payment: NormalizedRefundablePayment
    readonly rawMajor: string
    readonly reason: string
    readonly authConfirmed: boolean
  }) =>
    | { readonly ok: true; readonly refundMinor: bigint; readonly remainingAfterRefundMinor: bigint; readonly cleanReason: string }
    | { readonly ok: false; readonly errors: Partial<Record<'amount' | 'reason' | 'authConfirmed', string>> }
}

async function loadDisputesModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(DISPUTES_DIR, fileName))) as T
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

const REFERENCE_NOW_ISO = '2026-12-16T12:00:00.000Z'

const SYNTHETIC_DISPUTES: readonly DisputeCaseInput[] = [
  {
    id: '4e9a1c20-6b12-4d8e-9a11-77f2049e8821',
    orderLabel: 'Custom CNC Spindle Batch (ref 8b12d440-1c22-4e98-9a2b-66d011223344)',
    status: 'OPEN',
    rulingStatus: 'open',
    evidenceDueAt: '2026-12-20T18:00:00.000Z',
    amountMinor: 245000n,
    currency: 'USD',
    checklist: [
      { item: 'PROFORMA_INVOICE', status: 'READY' },
      { item: 'COMMUNICATION', status: 'READY' },
      { item: 'DELIVERY_PROOF', status: 'MISSING' },
    ],
  },
  {
    id: '9c31a2b4-5e6f-4a70-8b91-c2d3e4f5a602',
    orderLabel: 'Stainless Valve Sample Deposit',
    status: 'OPEN',
    rulingStatus: 'open',
    evidenceDueAt: '2026-12-14T23:59:59.000Z',
    amountMinor: 89000n,
    currency: 'USD',
    checklist: [
      { item: 'PROFORMA_INVOICE', status: 'READY' },
      { item: 'DELIVERY_PROOF', status: 'MISSING' },
    ],
  },
  {
    id: '7a11b2c3-4d5e-4f60-9a81-112233445566',
    orderLabel: 'Servo Motor Milestone #1',
    status: 'WON',
    rulingStatus: 'won',
    evidenceDueAt: '2026-12-05T12:00:00.000Z',
    amountMinor: 150000n,
    currency: 'USD',
    checklist: [
      { item: 'PROFORMA_INVOICE', status: 'READY' },
      { item: 'DELIVERY_PROOF', status: 'READY' },
    ],
  },
  {
    id: '2b33c4d5-6e7f-4a80-8b92-998877665544',
    orderLabel: 'Packaging Film Trial Lot',
    status: 'LOST',
    rulingStatus: 'lost',
    evidenceDueAt: '2026-12-02T12:00:00.000Z',
    amountMinor: 42000n,
    currency: 'USD',
    checklist: [{ item: 'PROFORMA_INVOICE', status: 'READY' }],
  },
]

const SYNTHETIC_BANK_SLIPS: readonly BankSlipMatchInput[] = [
  {
    id: '11a2b3c4-d5e6-4f70-8a91-bcdef0123451',
    orderRef: 'a1b2c3d4-e5f6-4a7b-8c9d-001122334455',
    payerName: 'Nordic Industrial Supply AB',
    bankReference: 'SWIFT-20261215-8831',
    slipAmountMinor: 320050n,
    slipCurrency: 'USD',
    ledgerTxnId: 'f1e2d3c4-b5a6-4987-8765-43210fedcba9',
    ledgerAmountMinor: 320050n,
    ledgerCurrency: 'USD',
    channelMode: 'BANK_TRANSFER',
    status: 'PENDING_MATCH',
    submittedAt: '2026-12-15T10:30:00Z',
  },
  {
    id: '22a2b3c4-d5e6-4f70-8a91-bcdef0123452',
    orderRef: 'ORD-202612-02',
    payerName: 'Rhein Werkzeug GmbH',
    bankReference: 'SEPA-20261215-4410',
    slipAmountMinor: 500000n,
    slipCurrency: 'USD',
    ledgerTxnId: 'TXN-202612-02',
    ledgerAmountMinor: 497500n,
    ledgerCurrency: 'USD',
    channelMode: 'BANK_TRANSFER',
    status: 'PENDING_MATCH',
    submittedAt: '2026-12-15T11:15:00Z',
  },
  {
    id: '33a2b3c4-d5e6-4f70-8a91-bcdef0123453',
    orderRef: 'ORD-202612-03',
    payerName: 'Penang Precision Engineering Sdn Bhd',
    bankReference: 'TT-20261215-7720',
    slipAmountMinor: 120000n,
    slipCurrency: 'USD',
    ledgerTxnId: 'TXN-202612-03',
    ledgerAmountMinor: 120000n,
    ledgerCurrency: 'SGD',
    channelMode: 'BANK_TRANSFER',
    status: 'PENDING_MATCH',
    submittedAt: '2026-12-15T13:00:00Z',
  },
  {
    id: '44a2b3c4-d5e6-4f70-8a91-bcdef0123454',
    orderRef: 'ORD-202612-04',
    payerName: 'Apex Pacific Machinery Pty Ltd',
    bankReference: 'PSP-ESCROW-9921',
    slipAmountMinor: 210000n,
    slipCurrency: 'USD',
    ledgerTxnId: 'TXN-202612-04',
    ledgerAmountMinor: 210000n,
    ledgerCurrency: 'USD',
    channelMode: 'CHANNEL_ESCROW',
    status: 'PENDING_MATCH',
    submittedAt: '2026-12-15T14:20:00Z',
  },
  {
    id: '55a2b3c4-d5e6-4f70-8a91-bcdef0123455',
    orderRef: 'ORD-202612-05',
    payerName: 'Baltic Automation OÜ',
    bankReference: 'SWIFT-20261214-1008',
    slipAmountMinor: 180000n,
    slipCurrency: 'USD',
    ledgerTxnId: 'TXN-202612-05',
    ledgerAmountMinor: 180000n,
    ledgerCurrency: 'USD',
    channelMode: 'BANK_TRANSFER',
    status: 'RECONCILED',
    submittedAt: '2026-12-14T16:00:00Z',
    writeOffNote: 'Verified matching TT advice',
  },
]

const SYNTHETIC_REFUNDABLE_PAYMENTS: readonly RefundablePaymentInput[] = [
  {
    id: '66a2b3c4-d5e6-4f70-8a91-bcdef0123456',
    orderTitle: 'Hydraulic Manifold Sample Order (77b2c3d4-e5f6-4a70-8b91-001122334466)',
    buyerLabel: 'Midwest Fluid Power Inc.',
    currency: 'USD',
    capturedMinor: 100000n,
    alreadyRefundedMinor: 25000n,
    status: 'refundable',
    updatedAt: '2026-12-16T08:00:00Z',
  },
]

describe('ADM-DISPUTE-BANKSLIP · 拒付举证、水单流水匹配与退款授权检查工作台（UI-MB-13b）', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('/api/merchant/disputes/evidence-queue')) {
        return new Response(JSON.stringify({ items: [], hasMore: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.startsWith('/api/finance/bank-slips')) {
        return new Response(JSON.stringify({ error: 'not_implemented' }), {
          status: 501,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ error: 'not_implemented' }), {
        status: 501,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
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

  async function mountWorkbench(props: DisputeBankslipWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { DisputeBankslipWorkbench } = await loadDisputesModule<DisputeBankslipWorkbenchModule>('dispute-bankslip-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(DisputeBankslipWorkbench, props)))
    })
    await flushUi()
  }

  async function mountDisputesPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadDisputesModule<FinanceDisputesPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/finance/disputes')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值、双语键集对称零内部代号与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'dispute-bankslip-model.ts',
      'refund-confirm-dialog.tsx',
      'dispute-bankslip-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(DISPUTES_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(DISPUTES_DIR, 'dispute-bankslip-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(DISPUTES_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(DISPUTES_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(DISPUTES_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(DISPUTES_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(DISPUTES_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-005|B-007|B-008|B-010|UI-MB-13b|UI-MB-13a|UI-MB-13|UI-OV-09c|ADM-DISPUTE-BANKSLIP|XM\/F\d+|RM13|RM14|RM15|RM27|RM28|E3-\d+|E4-\d+|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部代号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部代号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadDisputesModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadDisputesModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://finance_admin:secret@db.internal/ledger SELECT * FROM dispute'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM dispute')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：BigInt 多币种分位金额（@platform/core currencyExponent）、UUID 脱敏、角色守卫、截止拦截、水单阻断与退款上限校验', async () => {
    const model = await loadDisputesModule<DisputeBankslipModelModule>('dispute-bankslip-model.ts')

    expect(model.formatMinorAmount(0n, 'USD', 'zh-CN')).toBe('USD 0.00')
    expect(model.formatMinorAmount(245050n, 'USD', 'en')).toBe('USD 2,450.50')
    expect(model.formatMinorAmount(180000n, 'CNY', 'zh-CN')).toBe('CNY 1,800.00')
    expect(model.formatMinorAmount(1500000n, 'VND', 'en')).toBe('VND 1,500,000')
    expect(model.formatMinorToPlainMajor(75000n, 'USD')).toBe('750.00')
    expect(model.formatMinorToPlainMajor(500000n, 'VND')).toBe('500000')

    expect(model.parseMajorToMinorBigInt('750.00', 'USD')).toEqual({ ok: true, minor: 75000n, currency: 'USD' })
    expect(model.parseMajorToMinorBigInt('19.5', 'USD')).toEqual({ ok: true, minor: 1950n, currency: 'USD' })
    expect(model.parseMajorToMinorBigInt('500000', 'VND')).toEqual({ ok: true, minor: 500000n, currency: 'VND' })
    expect(model.parseMajorToMinorBigInt('100.5', 'VND').ok).toBe(false)
    for (const bad of ['', '   ', '0', '0.00', '-25', '12.345', '1e3', 'abc']) {
      expect(model.parseMajorToMinorBigInt(bad, 'USD').ok, `应拒绝非法金额: ${bad}`).toBe(false)
    }

    const rawUuid = '4e9a1c20-6b12-4d8e-9a11-77f2049e8821'
    expect(model.containsRawUuid(`case ${rawUuid}`)).toBe(true)
    expect(model.containsRawUuid(model.redactRawUuids(`case ${rawUuid}`, 'DSP'))).toBe(false)
    expect(model.containsRawUuid(model.toShortFinanceRef(rawUuid, 'DSP'))).toBe(false)
    expect(model.containsRawUuid(model.buildWorkspaceRef(rawUuid))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(rawUuid, rawUuid, 'zh-CN'))).toBe(false)

    // 财务角色守卫：仅 owner 与 finance 拥有核销/举证/退款写权限
    expect(model.canManageFinanceDisputes('owner')).toBe(true)
    expect(model.canManageFinanceDisputes('finance')).toBe(true)
    expect(model.canManageFinanceDisputes('FINANCE')).toBe(true)
    for (const deniedRole of ['sales', 'viewer', 'operations', 'admin', 'guest']) {
      expect(model.canManageFinanceDisputes(deniedRole)).toBe(false)
      expect(model.isExplicitlyForbiddenRole(deniedRole)).toBe(true)
    }
    expect(model.isExplicitlyForbiddenRole(undefined)).toBe(false)

    // 拒付截止判定与举证提交守卫
    const actionable = model.normalizeDisputeCase(SYNTHETIC_DISPUTES[0] as DisputeCaseInput, {
      referenceNowIso: REFERENCE_NOW_ISO,
      pspDisputeConnected: false,
    })
    const expired = model.normalizeDisputeCase(SYNTHETIC_DISPUTES[1] as DisputeCaseInput, {
      referenceNowIso: REFERENCE_NOW_ISO,
      pspDisputeConnected: false,
    })
    expect(actionable.phase).toBe('actionable')
    expect(actionable.canSubmitEvidence).toBe(true)
    expect(actionable.rulingManualOnly).toBe(true)
    expect(model.containsRawUuid(actionable.orderLabel)).toBe(false)

    expect(expired.isDeadlinePassed).toBe(true)
    expect(expired.phase).toBe('deadline_passed')
    expect(expired.canSubmitEvidence).toBe(false)
    expect(
      model.validateDisputeEvidenceInput(expired, {
        deliveryProofRef: 'DHL-9988776655',
        evidenceSummary: 'Signed POD attached with buyer stamp',
      }),
    ).toEqual({ ok: false, code: 'DEADLINE_PASSED' })

    // 水单与入账流水匹配阻断原因矩阵
    const normalizedSlips = SYNTHETIC_BANK_SLIPS.map((s) => model.normalizeBankSlipMatch(s))
    expect(normalizedSlips[0]?.blockReason).toBe('NONE')
    expect(normalizedSlips[0]?.canManualWriteOff).toBe(true)
    expect(normalizedSlips[0]?.signedDeltaMinor).toBe(0n)

    expect(normalizedSlips[1]?.blockReason).toBe('AMOUNT_MISMATCH')
    expect(normalizedSlips[1]?.canManualWriteOff).toBe(false)
    expect(normalizedSlips[1]?.signedDeltaMinor).toBe(-2500n)
    expect(normalizedSlips[1]?.absDeltaMinor).toBe(2500n)

    expect(normalizedSlips[2]?.blockReason).toBe('CURRENCY_MISMATCH')
    expect(normalizedSlips[2]?.canManualWriteOff).toBe(false)

    expect(normalizedSlips[3]?.blockReason).toBe('CHANNEL_ESCROW')
    expect(normalizedSlips[3]?.canManualWriteOff).toBe(false)

    expect(normalizedSlips[4]?.blockReason).toBe('ALREADY_RECONCILED')
    expect(normalizedSlips[4]?.canManualWriteOff).toBe(false)

    // 退款上限分位精确边界：可退上限 75000n（USD 750.00），750.00 通过，750.01 超额 1n 立即拦截
    const refundable = model.normalizeRefundablePayment(SYNTHETIC_REFUNDABLE_PAYMENTS[0] as RefundablePaymentInput)
    expect(refundable.refundableBalanceMinor).toBe(75000n)
    expect(model.evaluateRefundAmountDraft('750.00', refundable)).toMatchObject({
      state: 'valid',
      requestedMinor: 75000n,
      remainingAfterRefundMinor: 0n,
      isFullRefund: true,
    })
    expect(model.evaluateRefundAmountDraft('750.01', refundable)).toEqual({
      state: 'over_limit',
      code: 'EXCEEDS_REFUNDABLE_BALANCE',
      requestedMinor: 75001n,
      maxMinor: 75000n,
      excessMinor: 1n,
    })
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 隔离与真实接口 404/501 诚实降级', async () => {
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadDisputesModule<FinanceDisputesPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountDisputesPage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/quotes"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(demoMain.innerHTML).not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveMain = await mountDisputesPage('zh-CN')
    expect(fetchMock).toHaveBeenCalledWith('/api/merchant/disputes/evidence-queue', expect.objectContaining({ method: 'GET' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/finance/bank-slips', expect.objectContaining({ method: 'GET' }))
    expect(liveMain.querySelector('[data-notice="ruling-manual-only"]')).not.toBeNull()
    expect(liveMain.querySelector('[data-state="bankslips-backend-pending"]')).not.toBeNull()
    expect(liveMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(liveMain.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('④ 财务角色守卫与 HTTP 403 无权态：非财务/所有者角色或接口返回 403 时渲染明确无权态并隐藏全部写入按钮', async () => {
    // 1) 显式传入非财务角色（sales） -> 直接渲染无权态，隐藏全部核销/举证/退款写入按钮且不发写请求
    await mountWorkbench({
      locale: 'zh-CN',
      actorRole: 'sales',
      autoFetch: false,
      initialDisputes: SYNTHETIC_DISPUTES,
      initialBankSlips: SYNTHETIC_BANK_SLIPS,
      initialRefundablePayments: SYNTHETIC_REFUNDABLE_PAYMENTS,
    })

    const forbiddenByRole = mustQuery<HTMLElement>(host, '[data-state="finance-forbidden"]')
    expect(forbiddenByRole.textContent).toContain('财务')
    expect(host.querySelector('button[data-action="submit-dispute-evidence"]')).toBeNull()
    expect(host.querySelector('button[data-action="writeoff-bankslip"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-refund-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="confirm-refund"]')).toBeNull()

    // 2) 接口 GET /api/merchant/disputes/evidence-queue 返回 403 -> 同样进入无权态，绝不渲染误导性空表或任何写入按钮
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }))
    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: true,
    })

    expect(host.querySelector('[data-state="finance-forbidden"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="submit-dispute-evidence"]')).toBeNull()
    expect(host.querySelector('button[data-action="writeoff-bankslip"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-refund-dialog"]')).toBeNull()
    expect(host.querySelector('[data-slot="bank-slips-table"]')).toBeNull()
  })

  it('⑤ 拒付举证面板：补传签收证明与摘要、已过机构截止时间强拦截、裁决状态（won/lost/under_review）与人工录入诚实说明', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      actorRole: 'finance',
      referenceNowIso: REFERENCE_NOW_ISO,
      pspDisputeConnected: false,
      autoFetch: false,
      initialDisputes: SYNTHETIC_DISPUTES,
      initialBankSlips: [],
      initialRefundablePayments: [],
    })

    const manualNotice = mustQuery<HTMLElement>(host, '[data-notice="ruling-manual-only"]')
    expect(manualNotice.textContent).toContain('人工录入')

    // 核验 4 张争议卡：可补传（actionable）、已过截止（deadline_passed）、支持商户（won）、维持拒付（lost）
    const actionableCard = mustQuery<HTMLElement>(host, 'article[data-dispute-phase="actionable"]')
    const expiredCard = mustQuery<HTMLElement>(host, 'article[data-dispute-phase="deadline_passed"]')
    const wonCard = mustQuery<HTMLElement>(host, 'article[data-ruling-status="won"]')
    const lostCard = mustQuery<HTMLElement>(host, 'article[data-ruling-status="lost"]')

    expect(wonCard.textContent).toContain('支持商户')
    expect(lostCard.textContent).toContain('维持拒付')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)

    // 1) 已过机构截止时间（deadline_passed）：必须明确提示截止已过，提交按钮严格 disabled，点击绝不发请求
    expect(expiredCard.querySelector('[data-deadline-passed-alert]')).not.toBeNull()
    const expiredSubmitBtn = mustQuery<HTMLButtonElement>(expiredCard, 'button[data-action="submit-dispute-evidence"]')
    expect(expiredSubmitBtn.disabled).toBe(true)
    fetchMock.mockClear()
    await act(async () => expiredSubmitBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()

    // 2) 可补传案件：空表单提交行内校验拦截
    const proofInput = mustQuery<HTMLInputElement>(actionableCard, 'input[name="deliveryProofRef"]')
    const summaryInput = mustQuery<HTMLTextAreaElement>(actionableCard, 'textarea[name="evidenceSummary"]')
    const activeSubmitBtn = mustQuery<HTMLButtonElement>(actionableCard, 'button[data-action="submit-dispute-evidence"]')
    expect(activeSubmitBtn.disabled).toBe(false)

    await act(async () => activeSubmitBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(proofInput.getAttribute('aria-invalid')).toBe('true')
    expect(summaryInput.getAttribute('aria-invalid')).toBe('true')

    // 3) 填写签收单号与举证摘要：先模拟后端 501 未接通 -> 展示诚实提示，不伪造已提交状态
    await act(async () => {
      setControlValue(proofInput, 'DHL-POD-20261216-9081')
      setControlValue(summaryInput, '买家仓库已签收全套主轴木箱，附签收章回单与形式发票对照。')
    })
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_implemented' }), { status: 501 }))
    await act(async () => activeSubmitBtn.click())
    await flushUi()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(actionableCard.querySelector('[data-dispute-backend-pending]')).not.toBeNull()
    expect(actionableCard.getAttribute('data-ruling-status')).toBe('open')

    // 4) 模拟后端 200 权威受理 -> 状态转为人工录入审核中（under_review），签收证明标为齐备并输出 role="status" 回执
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          receiptRef: 'EVD-20261216-01',
          submittedAt: '2026-12-16T12:05:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await act(async () => activeSubmitBtn.click())
    await flushUi()

    const reviewCards = host.querySelectorAll<HTMLElement>('article[data-ruling-status="under_review"]')
    expect(reviewCards.length).toBe(1)
    const receipt = mustQuery<HTMLElement>(host, '[data-section="dispute-evidence-receipt"]')
    expect(receipt.getAttribute('role')).toBe('status')
    expect(receipt.textContent).toContain('EVD-20261216-01')
    expect(receipt.textContent).toContain('DHL-POD-20261216-9081')
  })

  it('⑥ 水单与流水匹配面板：BigInt 分位金额比对、可手工核销闭环与不可手工核销态（金额/币种/托管/已核销）禁用及原因说明', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      actorRole: 'owner',
      autoFetch: false,
      initialDisputes: [],
      initialBankSlips: SYNTHETIC_BANK_SLIPS,
      initialRefundablePayments: [],
    })

    const table = mustQuery<HTMLTableElement>(host, 'table[data-slot="bank-slips-table"]')
    expect(table.querySelector('caption')).not.toBeNull()
    expect(table.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(4)

    const rows = table.querySelectorAll<HTMLTableRowElement>('tbody tr[data-slot="bank-slip-row"]')
    expect(rows).toHaveLength(5)

    // 不可手工核销的 4 种典型阻断态：按钮全部 disabled，且各自展示明确的阻断原因说明
    for (const reason of ['AMOUNT_MISMATCH', 'CURRENCY_MISMATCH', 'CHANNEL_ESCROW', 'ALREADY_RECONCILED'] as const) {
      const blockedRow = mustQuery<HTMLTableRowElement>(table, `tr[data-block-reason="${reason}"]`)
      const badge = mustQuery<HTMLElement>(blockedRow, '[data-slot="block-reason-badge"]')
      expect(badge.textContent?.trim().length).toBeGreaterThan(0)
      const btn = mustQuery<HTMLButtonElement>(blockedRow, 'button[data-action="writeoff-bankslip"]')
      expect(btn.disabled).toBe(true)
    }

    // 校验金额不符行的 BigInt 分位差额展示（水单 USD 5,000.00 vs 流水 USD 4,975.00，差额 USD -25.00）
    const mismatchRow = mustQuery<HTMLTableRowElement>(table, 'tr[data-block-reason="AMOUNT_MISMATCH"]')
    expect(mismatchRow.textContent).toContain('USD 5,000.00')
    expect(mismatchRow.textContent).toContain('USD 4,975.00')
    expect(mismatchRow.textContent).toContain('25.00')

    // 可手工核销行（NONE）：未填核销备注前拦截且不发 POST；填写备注后调 POST /api/finance/bank-slips 完成核销
    const eligibleRow = mustQuery<HTMLTableRowElement>(table, 'tr[data-block-reason="NONE"]')
    const eligibleRef = eligibleRow.getAttribute('data-slip-ref') ?? ''
    const noteInput = mustQuery<HTMLInputElement>(eligibleRow, 'input[name="writeOffNote"]')
    const writeOffBtn = mustQuery<HTMLButtonElement>(eligibleRow, 'button[data-action="writeoff-bankslip"]')
    expect(writeOffBtn.disabled).toBe(false)

    fetchMock.mockClear()
    await act(async () => writeOffBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(noteInput.getAttribute('aria-invalid')).toBe('true')

    // 先验证 501 后端未接通诚实反馈：绝不伪造已核销
    await act(async () => {
      setControlValue(noteInput, '已核对银行回单 SWIFT-20261215-8831 金额一致')
    })
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_implemented' }), { status: 501 }))
    await act(async () => writeOffBtn.click())
    await flushUi()
    expect(fetchMock).toHaveBeenCalledWith('/api/finance/bank-slips', expect.objectContaining({ method: 'POST' }))
    expect(host.querySelector('[data-bankslip-backend-pending]')).not.toBeNull()
    expect(mustQuery<HTMLTableRowElement>(table, `tr[data-slip-ref="${CSS.escape(eligibleRef)}"]`).getAttribute('data-block-reason')).toBe('NONE')

    // 再验证 200 权威核销成功 -> 该行转为 ALREADY_RECONCILED 且按钮禁用，输出核销回执
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          receiptRef: 'SLP-REC-20261216-01',
          reconciledAt: '2026-12-16T12:10:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await act(async () => writeOffBtn.click())
    await flushUi()

    const reconciledRow = mustQuery<HTMLTableRowElement>(table, `tr[data-slip-ref="${CSS.escape(eligibleRef)}"]`)
    expect(reconciledRow.getAttribute('data-block-reason')).toBe('ALREADY_RECONCILED')
    expect(mustQuery<HTMLButtonElement>(reconciledRow, 'button[data-action="writeoff-bankslip"]').disabled).toBe(true)

    const slipReceipt = mustQuery<HTMLElement>(host, '[data-section="bankslip-writeoff-receipt"]')
    expect(slipReceipt.getAttribute('role')).toBe('status')
    expect(slipReceipt.textContent).toContain('SLP-REC-20261216-01')
    expect(slipReceipt.textContent).toContain('USD 3,200.50')
  })

  it('⑦ 退款金额与授权检查：超可退上限实时 role="alert" 拦截、原生 <dialog> 二次确认、404/501 诚实降级与 awaiting_issuer_receipt 态', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      actorRole: 'finance',
      autoFetch: false,
      initialDisputes: [],
      initialBankSlips: [],
      initialRefundablePayments: SYNTHETIC_REFUNDABLE_PAYMENTS,
    })

    const refundCard = mustQuery<HTMLElement>(host, 'article[data-refund-card]')
    expect(refundCard.textContent).toContain('USD 1,000.00')
    expect(refundCard.textContent).toContain('USD 250.00')
    expect(refundCard.textContent).toContain('USD 750.00')

    const amountInput = mustQuery<HTMLInputElement>(refundCard, 'input[name="refundAmountMajor"]')
    const reasonInput = mustQuery<HTMLInputElement>(refundCard, 'input[name="refundReason"]')
    const openDialogBtn = mustQuery<HTMLButtonElement>(refundCard, 'button[data-action="open-refund-dialog"]')

    // 1) 输入超出可退余额 1 分（750.01 > 750.00） -> 实时弹出 role="alert" 拦截，且点击按钮绝不拉起 <dialog>、不发请求
    fetchMock.mockClear()
    await act(async () => {
      setControlValue(amountInput, '750.01')
      setControlValue(reasonInput, '协商退回部分样品测试费')
    })
    await flushUi()

    const overlimitAlert = mustQuery<HTMLElement>(refundCard, '[data-refund-overlimit-alert]')
    expect(overlimitAlert.getAttribute('role')).toBe('alert')
    expect(overlimitAlert.textContent).toContain('USD 0.01')
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')

    await act(async () => openDialogBtn.click())
    await flushUi()
    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#finance-refund-confirm-dialog')
    expect(dialogEl.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 2) 输入 0 -> 拦截，不拉起 <dialog>
    await act(async () => {
      setControlValue(amountInput, '0.00')
    })
    await act(async () => openDialogBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(false)

    // 3) 输入合法金额 300.00 -> 拉起原生 <dialog> 二次确认（无 role="dialog"、无 aria-modal），确认前请求数仍为 0
    await act(async () => {
      setControlValue(amountInput, '300.00')
    })
    await act(async () => openDialogBtn.click())
    await flushUi()

    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    const labelledBy = dialogEl.getAttribute('aria-labelledby') ?? ''
    expect(labelledBy).not.toBe('')
    expect(dialogEl.querySelector(`#${CSS.escape(labelledBy)}`)).not.toBeNull()
    expect(dialogEl.textContent).toContain('USD 300.00')
    expect(dialogEl.textContent).toContain('USD 450.00')
    expect(fetchMock).not.toHaveBeenCalled()

    const authCheckbox = mustQuery<HTMLInputElement>(dialogEl, 'input[type="checkbox"][name="confirmRefundAuth"]')
    const confirmRefundBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-refund"]')

    // 4) 未勾选原路退款授权确认复选框 -> 拦截，请求数为 0
    expect(authCheckbox.checked).toBe(false)
    await act(async () => confirmRefundBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(authCheckbox.getAttribute('aria-invalid')).toBe('true')
    expect(dialogEl.open).toBe(true)

    // 5) 勾选确认后后端返回 501 未接通 -> 诚实提示后端退款接口尚未接通，绝不伪造已退款到账或 awaiting_issuer_receipt
    await act(async () => authCheckbox.click())
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_implemented' }), { status: 501 }))
    await act(async () => confirmRefundBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-refund-backend-pending]')).not.toBeNull()
    expect(refundCard.getAttribute('data-refund-status')).toBe('refundable')
    expect(host.querySelector('[data-section="refund-awaiting-receipt"]')).toBeNull()

    // 6) 重新确认，后端返回 200 受理 -> 关闭弹窗，进入 awaiting_issuer_receipt（等待机构退款回执）诚实态
    if (!dialogEl.open) {
      await act(async () => openDialogBtn.click())
      await flushUi()
      const reopenedCheckbox = mustQuery<HTMLInputElement>(dialogEl, 'input[type="checkbox"][name="confirmRefundAuth"]')
      if (!reopenedCheckbox.checked) {
        await act(async () => reopenedCheckbox.click())
      }
    }
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          refundRef: 'RFD-20261216-77',
          status: 'awaiting_issuer_receipt',
          requestedAt: '2026-12-16T12:20:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await act(async () => mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-refund"]').click())
    await flushUi()

    expect(dialogEl.open).toBe(false)
    const awaitingCard = mustQuery<HTMLElement>(host, 'article[data-refund-status="awaiting_issuer_receipt"]')
    expect(awaitingCard).not.toBeNull()
    const awaitingReceipt = mustQuery<HTMLElement>(host, '[data-section="refund-awaiting-receipt"]')
    expect(awaitingReceipt.getAttribute('role')).toBe('status')
    expect(awaitingReceipt.textContent).toContain('RFD-20261216-77')
    expect(awaitingReceipt.textContent).toContain('USD 300.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
  })

  it('⑧ 英文（en）全链路（含原生 <dialog> 打开态与等待机构回执态）零中文字符残留、零 UUID 泄漏与全部交互控件 >=44px（min-h-11）', async () => {
    const mainEn = await mountDisputesPage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.textContent).not.toMatch(RAW_UUID_RE)
    expect(mainEn.innerHTML).not.toMatch(RAW_UUID_RE)

    await mountWorkbench({
      locale: 'en',
      actorRole: 'finance',
      referenceNowIso: REFERENCE_NOW_ISO,
      pspDisputeConnected: false,
      autoFetch: false,
      initialDisputes: SYNTHETIC_DISPUTES,
      initialBankSlips: SYNTHETIC_BANK_SLIPS,
      initialRefundablePayments: SYNTHETIC_REFUNDABLE_PAYMENTS,
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const refundCard = mustQuery<HTMLElement>(host, 'article[data-refund-card]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(refundCard, 'input[name="refundAmountMajor"]'), '150.00')
      setControlValue(mustQuery<HTMLInputElement>(refundCard, 'input[name="refundReason"]'), 'Partial sample fee adjustment agreed with buyer')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(refundCard, 'button[data-action="open-refund-dialog"]').click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#finance-refund-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(12)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          refundRef: 'RFD-EN-20261216-09',
          status: 'awaiting_issuer_receipt',
          requestedAt: '2026-12-16T12:25:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await act(async () => {
      mustQuery<HTMLInputElement>(dialogEl, 'input[type="checkbox"][name="confirmRefundAuth"]').click()
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-refund"]').click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    const awaitingEn = mustQuery<HTMLElement>(host, '[data-section="refund-awaiting-receipt"]')
    expect(awaitingEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(awaitingEn.textContent).toContain('USD 150.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})
