// @vitest-environment happy-dom
// ADM-RECON-REFUNDS（UI-DK-05 / D40 / RD13 / RD14 / RD15 / RD27 / RD28 / RD43 / RD44 / B-007 / OX01 · P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/quotes/reconciliation/** 文件完整性、纯 RSC 领域模型零 'use client'、
//    Tokens v2 零硬编码色值/零非语义色板/零 100vw、原生 <dialog> 零冗余 role/aria-modal、loading/error 边界脱敏与双语字典 100% 递归对称；
// 2. 纯领域模型：BigInt 整数最小货币单位（0/2/3 位小数与超大整数）无损转换、四档流水筛选、RD13/RD14 水单核销校验、
//    RD27 退款余额上限与财务角色授权校验、OX01 6 位数字 TOTP 校验、RD28 三阶段时间线推导及 36 位 UUID / 银行账号尾号脱敏；
// 3. 对账流水主工作台（/quotes/reconciliation，D40 四态）：requireSession 路由鉴权、未开通演示会话 LocalDemoNotice 守卫、
//    GET /api/merchant/ledger/transactions 加载骨架屏、真实空态、500 错误可重试态、以及 404/501 后端未接入诚实态（绝不伪装成空表）；
// 4. 流水四档筛选（全部 / 未匹配 / 已匹配 / 不可手工核销）与水单核销三态：
//    RD13 选择未匹配流水关联水单 POST /api/merchant/ledger/matches 后立即变为“已匹配”并展示 RD15 脱敏核销回执；
//    RD14 自动入账/锁定流水禁用核销按钮并通过 aria-describedby 清晰关联展示不可手工核销原因；
// 5. RD27 退款金额无损 BigInt 校验（<= 0 或超过可退余额时展示内联报错并禁用提交按钮）、角色授权检查（非财务角色拦截）与 B-007 未连接 PSP 诚实提示“支付机构未连接”；
// 6. RD43 / RD44 OX01 原生 <dialog> 6 位数字 TOTP 本人二次验证（未通过或取消时严格 0 次 POST /api/payment-requests/[id]/refunds 请求）与 RD28 等待机构退款回执状态时间线；
// 7. 1440 桌面表格 + 390 移动卡片双形态零横向溢出、原生 <dialog> Escape 关闭与焦点回退、英文（en）全链路零中文残留、零 36 位原始 UUID 泄漏与 min-h-11（>=44px）触控目标。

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
const RECON_DIR = resolve(HERE, '../src/app/quotes/reconciliation')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type LedgerMatchFilter = 'ALL' | 'UNMATCHED' | 'MATCHED' | 'AUTO_LOCKED'
type LedgerMatchStatus = 'UNMATCHED' | 'MATCHED' | 'AUTO_LOCKED'
type LedgerChannelSource = 'PSP_ONLINE' | 'OFFLINE_WIRE' | 'MANUAL_LEDGER'
type ManualMatchLockReasonCode = 'PSP_AUTO_SETTLED' | 'DISPUTE_FROZEN' | 'PERIOD_CLOSED'
type MerchantActorRole = 'OWNER' | 'FINANCE' | 'SALES' | 'VIEWER'
type RefundReasonCode = 'ORDER_CANCELLED' | 'SHORT_SHIPMENT' | 'QUALITY_CONCESSION' | 'OVERPAYMENT_RETURN'
type RefundTimelineStatus = 'SUBMITTED' | 'PSP_PROCESSING' | 'SUCCEEDED' | 'FAILED'

interface LedgerTransactionInput {
  readonly id: string
  readonly paymentRequestId?: string | null
  readonly quoteNumber?: string | null
  readonly occurredAtIso: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly refundedMinor?: bigint | number | string
  readonly payerName: string
  readonly payerAccountTail?: string | null
  readonly channelSource: LedgerChannelSource
  readonly providerLabel?: string | null
  readonly matchStatus: LedgerMatchStatus
  readonly manualMatchAllowed?: boolean
  readonly lockReasonCode?: ManualMatchLockReasonCode | null
  readonly matchedReceiptId?: string | null
  readonly matchedVoucherSerial?: string | null
}

interface PendingSlipVoucherInput {
  readonly id: string
  readonly voucherSerial: string
  readonly voucherFileName: string
  readonly payerName?: string
  readonly currency?: string
  readonly amountMinor?: bigint | number | string
}

interface RefundRecordInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly reason?: RefundReasonCode | string
  readonly status: RefundTimelineStatus
  readonly providerRef?: string | null
  readonly submittedAtIso: string
  readonly processingAtIso?: string | null
  readonly completedAtIso?: string | null
  readonly failureReason?: string | null
}

interface ReconciliationSnapshotInput {
  readonly pspConnected?: boolean
  readonly pspProviderName?: string | null
  readonly actorRole?: MerchantActorRole
  readonly canInitiateRefund?: boolean
  readonly transactions?: readonly LedgerTransactionInput[]
  readonly pendingSlips?: readonly PendingSlipVoucherInput[]
  readonly refunds?: readonly RefundRecordInput[]
}

interface ReconciliationWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ReconciliationSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

interface ReconciliationWorkbenchModule {
  readonly ReconciliationWorkbench: ComponentType<ReconciliationWorkbenchProps>
}

interface ReconciliationPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface NormalizedLedgerTransactionShape {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentRequestId: string | null
  readonly paymentShortRef: string | null
  readonly currency: string
  readonly amountMinor: bigint
  readonly refundedMinor: bigint
  readonly refundableMinor: bigint
  readonly channelSource: LedgerChannelSource
  readonly matchStatus: LedgerMatchStatus
  readonly manualMatchAllowed: boolean
  readonly lockReasonCode: ManualMatchLockReasonCode | null
}

interface NormalizedRefundRecordShape {
  readonly rawId: string
  readonly shortRef: string
  readonly status: RefundTimelineStatus
}

interface ReconciliationModelModule {
  readonly LEDGER_MATCH_FILTERS: readonly LedgerMatchFilter[]
  readonly REFUND_REASON_CODES: readonly RefundReasonCode[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortReconRef: (rawId: string, prefix?: 'TXN' | 'PAY' | 'QTE' | 'SLP' | 'MCH' | 'RFD' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly maskPayerSummary: (payerName: string, accountIdentifier?: string | null) => string
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: string,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE' }
  readonly formatExactMinorAmount: (minor: bigint | number | string, currency?: string) => string
  readonly normalizeLedgerTransaction: (input: LedgerTransactionInput) => NormalizedLedgerTransactionShape
  readonly normalizeRefundRecord: (input: RefundRecordInput) => NormalizedRefundRecordShape
  readonly filterLedgerTransactions: (
    items: readonly NormalizedLedgerTransactionShape[],
    filter: LedgerMatchFilter,
  ) => readonly NormalizedLedgerTransactionShape[]
  readonly countLedgerTransactionsByFilter: (items: readonly NormalizedLedgerTransactionShape[]) => Readonly<Record<LedgerMatchFilter, number>>
  readonly validateSlipMatchDraft: (input: {
    readonly transaction: NormalizedLedgerTransactionShape | null
    readonly voucherSerial: string
    readonly voucherFileName: string
  }) =>
    | { readonly ok: true; readonly cleanSerial: string; readonly cleanFileName: string }
    | {
        readonly ok: false
        readonly code: 'TRANSACTION_REQUIRED' | 'MANUAL_MATCH_LOCKED' | 'ALREADY_MATCHED' | 'VOUCHER_FILE_REQUIRED' | 'VOUCHER_SERIAL_INVALID'
      }
  readonly canRoleInitiateRefund: (role: MerchantActorRole, explicitPermission?: boolean) => boolean
  readonly validateRefundDraft: (input: {
    readonly pspConnected: boolean
    readonly actorRole: MerchantActorRole
    readonly canInitiateRefund?: boolean
    readonly transaction: NormalizedLedgerTransactionShape | null
    readonly amountMajor: string
    readonly reason: string
    readonly note?: string
  }) =>
    | {
        readonly ok: true
        readonly refundMinor: bigint
        readonly remainingMinor: bigint
        readonly reason: RefundReasonCode
        readonly cleanNote: string
      }
    | {
        readonly ok: false
        readonly code:
          | 'PSP_UNCONNECTED'
          | 'ROLE_UNAUTHORIZED'
          | 'TRANSACTION_REQUIRED'
          | 'OFFLINE_CHANNEL_UNSUPPORTED'
          | 'REFUNDABLE_EXHAUSTED'
          | 'AMOUNT_EMPTY'
          | 'AMOUNT_INVALID_FORMAT'
          | 'AMOUNT_NON_POSITIVE'
          | 'AMOUNT_OUT_OF_RANGE'
          | 'AMOUNT_EXCEEDS_REFUNDABLE'
          | 'REASON_REQUIRED'
      }
  readonly validateOx01TotpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }
  readonly deriveRefundTimelineSteps: (record: NormalizedRefundRecordShape) => readonly {
    readonly stepKey: 'SUBMITTED' | 'PSP_PROCESSING' | 'OUTCOME'
    readonly state: 'done' | 'current' | 'pending' | 'failed'
    readonly outcomeKind?: 'SUCCEEDED' | 'FAILED' | 'PENDING'
  }[]
}

async function loadReconModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(RECON_DIR, fileName))) as T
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

const TXN_UNMATCHED_UUID = '1d9a4c2e-8f11-4a3b-9c22-112233445566'
const TXN_MATCHED_UUID = '2e8b5d3f-7a22-4b4c-8d33-223344556677'
const TXN_AUTOLOCKED_UUID = '3f7c6e40-6b33-4c5d-9e44-334455667788'
const PAY_REQ_WIRE_UUID = '7a112233-4455-4666-8777-8899aabbccdd'
const PAY_REQ_PSP_UUID = '8b223344-5566-4777-9888-99aabbccddee'
const SLIP_PENDING_UUID = '9c334455-6677-4888-8999-aabbccddeeff'
const REFUND_HISTORY_UUID = 'ad445566-7788-4999-9aaa-bbccddeeff00'

const SAMPLE_TRANSACTIONS: readonly LedgerTransactionInput[] = [
  {
    id: TXN_UNMATCHED_UUID,
    paymentRequestId: PAY_REQ_WIRE_UUID,
    quoteNumber: 'Q-2026-0188',
    occurredAtIso: '2026-12-16T08:30:00.000Z',
    currency: 'USD',
    amountMinor: '125000',
    refundedMinor: '0',
    payerName: 'Nordic Harbor Lighting GmbH (ref 5a6b7c8d-1111-4222-8333-444455556666)',
    payerAccountTail: 'DE89370400440532013000',
    channelSource: 'OFFLINE_WIRE',
    providerLabel: 'Wire Transfer',
    matchStatus: 'UNMATCHED',
    manualMatchAllowed: true,
  },
  {
    id: TXN_MATCHED_UUID,
    paymentRequestId: '5e112233-4455-4666-8777-001122334455',
    quoteNumber: 'Q-2026-0175',
    occurredAtIso: '2026-12-15T14:15:00.000Z',
    currency: 'EUR',
    amountMinor: '89000',
    refundedMinor: '0',
    payerName: 'Atelier Lumiere SAS',
    payerAccountTail: '7741',
    channelSource: 'OFFLINE_WIRE',
    providerLabel: 'Wire Transfer',
    matchStatus: 'MATCHED',
    manualMatchAllowed: false,
    matchedReceiptId: '6f223344-5566-4777-9888-112233445566',
    matchedVoucherSerial: 'BNK-20261215-7741',
  },
  {
    id: TXN_AUTOLOCKED_UUID,
    paymentRequestId: PAY_REQ_PSP_UUID,
    quoteNumber: 'Q-2026-0192',
    occurredAtIso: '2026-12-16T10:45:00.000Z',
    currency: 'USD',
    amountMinor: '100000',
    refundedMinor: '25000',
    payerName: 'Pacific Horizon Imports LLC',
    payerAccountTail: '4242',
    channelSource: 'PSP_ONLINE',
    providerLabel: 'Airwallex',
    matchStatus: 'AUTO_LOCKED',
    manualMatchAllowed: false,
    lockReasonCode: 'PSP_AUTO_SETTLED',
  },
]

const SAMPLE_PENDING_SLIPS: readonly PendingSlipVoucherInput[] = [
  {
    id: SLIP_PENDING_UUID,
    voucherSerial: 'SLIP-20261216-8801',
    voucherFileName: 'nordic_wire_advice_dec16.pdf',
    payerName: 'Nordic Harbor Lighting GmbH',
    currency: 'USD',
    amountMinor: '125000',
  },
]

const BASE_SNAPSHOT: ReconciliationSnapshotInput = {
  pspConnected: true,
  pspProviderName: 'Airwallex',
  actorRole: 'FINANCE',
  canInitiateRefund: true,
  transactions: SAMPLE_TRANSACTIONS,
  pendingSlips: SAMPLE_PENDING_SLIPS,
  refunds: [
    {
      id: REFUND_HISTORY_UUID,
      paymentRequestId: PAY_REQ_PSP_UUID,
      currency: 'USD',
      amountMinor: '25000',
      reason: 'SHORT_SHIPMENT',
      status: 'SUCCEEDED',
      providerRef: 'awx_rfd_99112233-4455-4666-8777-889900aabbcc',
      submittedAtIso: '2026-12-16T11:00:00.000Z',
      processingAtIso: '2026-12-16T11:02:00.000Z',
      completedAtIso: '2026-12-16T11:10:00.000Z',
    },
  ],
}

describe('ADM-RECON-REFUNDS · 对账流水、水单核销三态、无损 BigInt 退款上限、OX01 二次验证与回执时间线（UI-DK-05）', () => {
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

  async function mountWorkbench(props: ReconciliationWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { ReconciliationWorkbench } = await loadReconModule<ReconciliationWorkbenchModule>('reconciliation-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(ReconciliationWorkbench, props)))
    })
    await flushUi()
  }

  async function mountReconciliationPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadReconModule<ReconciliationPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/quotes/reconciliation')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型零 use client、Tokens v2 零硬编码色值/零 100vw、原生 dialog 无冗余 ARIA、双语递归对称与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'reconciliation-model.ts',
      'reconciliation-overlay.tsx',
      'reconciliation-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(RECON_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(RECON_DIR, 'reconciliation-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(RECON_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc.startsWith("'use client'") || errorSrc.startsWith('"use client"')).toBe(true)

    const overlaySrc = readFileSync(join(RECON_DIR, 'reconciliation-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(overlaySrc).not.toMatch(/aria-modal\s*=/)

    const allSourceFiles = readdirSync(RECON_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    const rawTailwindPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d{1,3})?\b/

    for (const file of allSourceFiles) {
      const content = readFileSync(join(RECON_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 严禁使用 100vw 引发横向溢出`).not.toMatch(/\b100vw\b/)
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${file} 严禁使用非语义 Tailwind 色板类名`).not.toMatch(rawTailwindPaletteRe)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(RECON_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(RECON_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 空字符串: ${key}`).toBeGreaterThan(0)
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `禁止泄露内部画板编号或调试口吻: ${key}`).not.toMatch(
        /\b(?:UI-DK-05|D40|RD13|RD14|RD15|RD27|RD28|RD43|RD44|B-007|OX01|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地草稿演练|绝不展示虚构成功率/,
      )
    }

    // 验证 loading.tsx 与 error.tsx 脱敏边界
    const loadingMod = await loadReconModule<{ default: () => Promise<ReactElement> }>('loading.tsx')
    const loadingEl = await loadingMod.default()
    await act(async () => {
      root.render(withIntl('zh-CN', loadingEl))
    })
    await flushUi()
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadReconModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const retrySpy = vi.fn()
    const sensitiveErr = Object.assign(new Error('PG_FATAL ledger_token=secret_ledger_999 tenant=1d9a4c2e-8f11-4a3b-9c22-112233445566'), {
      digest: 'RECON_ERR_503',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveErr, reset: retrySpy })))
    })
    await flushUi()
    expect(host.textContent ?? '').not.toContain('PG_FATAL')
    expect(host.textContent ?? '').not.toContain('secret_ledger_999')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    mustQuery<HTMLButtonElement>(host, '[data-route-action="retry"]').click()
    expect(retrySpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：无损 BigInt 金额解析格式化、四档筛选、RD13/RD14 核销校验、RD27 余额上限与角色授权、OX01 TOTP、RD28 时间线与脱敏', async () => {
    const model = await loadReconModule<ReconciliationModelModule>('reconciliation-model.ts')

    expect(model.LEDGER_MATCH_FILTERS).toEqual(['ALL', 'UNMATCHED', 'MATCHED', 'AUTO_LOCKED'])

    // 1) 超出 IEEE-754 MAX_SAFE_INTEGER 的大额 BigInt 无损解析与格式化（90,071,992,547,409.93 USD -> 9007199254740993n）
    const hugeParsed = model.parseMajorToMinorBigInt('90071992547409.93', 'USD')
    expect(hugeParsed).toEqual({ ok: true, minor: 9007199254740993n })
    expect(model.formatExactMinorAmount(9007199254740993n, 'USD')).toBe('USD 90,071,992,547,409.93')
    expect(model.parseMajorToMinorBigInt('180000', 'JPY')).toEqual({ ok: true, minor: 180000n })
    expect(model.parseMajorToMinorBigInt('180.5', 'JPY')).toEqual({ ok: false, code: 'INVALID_FORMAT' })
    expect(model.parseMajorToMinorBigInt('45.125', 'KWD')).toEqual({ ok: true, minor: 45125n })
    expect(model.parseMajorToMinorBigInt('0', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorToMinorBigInt('-12.50', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })

    // 2) 流水归一化与四档筛选计数
    const normalizedTxns = SAMPLE_TRANSACTIONS.map((item) => model.normalizeLedgerTransaction(item))
    const counts = model.countLedgerTransactionsByFilter(normalizedTxns)
    expect(counts).toEqual({ ALL: 3, UNMATCHED: 1, MATCHED: 1, AUTO_LOCKED: 1 })
    expect(model.filterLedgerTransactions(normalizedTxns, 'UNMATCHED').length).toBe(1)
    expect(model.filterLedgerTransactions(normalizedTxns, 'AUTO_LOCKED')[0]?.lockReasonCode).toBe('PSP_AUTO_SETTLED')

    // 3) RD13 / RD14 水单核销校验
    const unmatchedTxn = normalizedTxns[0] ?? null
    const autoLockedTxn = normalizedTxns[2] ?? null
    expect(
      model.validateSlipMatchDraft({
        transaction: autoLockedTxn,
        voucherSerial: 'SLIP-20261216-8801',
        voucherFileName: 'slip.pdf',
      }),
    ).toEqual({ ok: false, code: 'MANUAL_MATCH_LOCKED' })
    expect(
      model.validateSlipMatchDraft({
        transaction: unmatchedTxn,
        voucherSerial: '',
        voucherFileName: 'slip.pdf',
      }),
    ).toEqual({ ok: false, code: 'VOUCHER_SERIAL_INVALID' })
    expect(
      model.validateSlipMatchDraft({
        transaction: unmatchedTxn,
        voucherSerial: 'SLIP-20261216-8801',
        voucherFileName: 'nordic_wire_advice_dec16.pdf',
      }),
    ).toEqual({
      ok: true,
      cleanSerial: 'SLIP-20261216-8801',
      cleanFileName: 'nordic_wire_advice_dec16.pdf',
    })

    // 4) RD27 角色授权与退款上限 BigInt 校验
    expect(model.canRoleInitiateRefund('OWNER')).toBe(true)
    expect(model.canRoleInitiateRefund('FINANCE')).toBe(true)
    expect(model.canRoleInitiateRefund('SALES')).toBe(false)
    expect(model.canRoleInitiateRefund('VIEWER')).toBe(false)

    expect(
      model.validateRefundDraft({
        pspConnected: false,
        actorRole: 'FINANCE',
        transaction: autoLockedTxn,
        amountMajor: '100.00',
        reason: 'SHORT_SHIPMENT',
      }),
    ).toEqual({ ok: false, code: 'PSP_UNCONNECTED' })

    expect(
      model.validateRefundDraft({
        pspConnected: true,
        actorRole: 'SALES',
        transaction: autoLockedTxn,
        amountMajor: '100.00',
        reason: 'SHORT_SHIPMENT',
      }),
    ).toEqual({ ok: false, code: 'ROLE_UNAUTHORIZED' })

    expect(
      model.validateRefundDraft({
        pspConnected: true,
        actorRole: 'FINANCE',
        transaction: autoLockedTxn,
        amountMajor: '750.01',
        reason: 'SHORT_SHIPMENT',
      }),
    ).toEqual({ ok: false, code: 'AMOUNT_EXCEEDS_REFUNDABLE' })

    const exactCapValid = model.validateRefundDraft({
      pspConnected: true,
      actorRole: 'FINANCE',
      transaction: autoLockedTxn,
      amountMajor: '750.00',
      reason: 'QUALITY_CONCESSION',
      note: 'Partial defect concession',
    })
    expect(exactCapValid).toEqual({
      ok: true,
      refundMinor: 75000n,
      remainingMinor: 0n,
      reason: 'QUALITY_CONCESSION',
      cleanNote: 'Partial defect concession',
    })

    // 5) RD28 时间线阶段推导、OX01 TOTP 与 36 位 UUID / 银行长账号脱敏
    const processingRec = model.normalizeRefundRecord({
      id: REFUND_HISTORY_UUID,
      paymentRequestId: PAY_REQ_PSP_UUID,
      currency: 'USD',
      amountMinor: 10000n,
      status: 'PSP_PROCESSING',
      submittedAtIso: '2026-12-16T12:00:00.000Z',
    })
    const steps = model.deriveRefundTimelineSteps(processingRec)
    expect(steps.map((s) => `${s.stepKey}:${s.state}`)).toEqual(['SUBMITTED:done', 'PSP_PROCESSING:current', 'OUTCOME:pending'])

    expect(model.validateOx01TotpCode('')).toEqual({ ok: false, reason: 'EMPTY' })
    expect(model.validateOx01TotpCode('12ab56')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.validateOx01TotpCode(' 482910 ')).toEqual({ ok: true, code: '482910' })

    const maskedPayer = model.maskPayerSummary('Nordic GmbH 1d9a4c2e-8f11-4a3b-9c22-112233445566', 'DE89370400440532013000')
    expect(model.containsRawUuid(maskedPayer)).toBe(false)
    expect(maskedPayer).not.toContain('DE89370400440532013000')
    expect(maskedPayer).toContain('3000')
    expect(model.containsRawUuid(model.toShortReconRef(TXN_UNMATCHED_UUID, 'TXN'))).toBe(false)
  })

  it('③ 对账流水主工作台 D40 四态：LocalDemoNotice 守卫、加载骨架屏、真实空态、500 错误可重试及 404/501 诚实未接入态（绝不伪装成空表）', async () => {
    // 1) 未开通本地演示工作区 -> LocalDemoNotice，0 业务请求
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoFetchSpy = vi.fn()
    vi.stubGlobal('fetch', demoFetchSpy)
    const demoMain = await mountReconciliationPage('zh-CN')
    expect(demoFetchSpy).not.toHaveBeenCalled()
    expect(demoMain.querySelector('[data-recon-state]')).toBeNull()

    // 2) 加载骨架屏 -> 随后返回 200 空数组呈现真实空态
    let resolveEmptyFetch!: (res: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveEmptyFetch = resolve
          }),
      ),
    )
    const { ReconciliationWorkbench } = await loadReconModule<ReconciliationWorkbenchModule>('reconciliation-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(ReconciliationWorkbench, { locale: 'zh-CN', autoFetch: true })))
    })
    expect(mustQuery(host, '[data-recon-state="loading"]').getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveEmptyFetch(jsonResponse({ pspConnected: true, actorRole: 'FINANCE', transactions: [] }, 200))
    })
    await flushUi()
    expect(host.querySelector('[data-recon-state="ready"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="ledger-empty-state"]')).not.toBeNull()
    expect(host.querySelector('[data-backend-status="unconnected"]')).toBeNull()

    // 3) 首次 GET 500 -> 显示可重试错误态，点击重试后恢复 200 正常列表且零原始 UUID 泄漏
    let attempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/merchant/ledger/transactions')) {
          attempts += 1
          if (attempts === 1) return jsonResponse({ error: 'ledger_db_timeout' }, 500)
          return jsonResponse(BASE_SNAPSHOT, 200)
        }
        return jsonResponse({ refunds: BASE_SNAPSHOT.refunds }, 200)
      }),
    )

    const liveMain = await mountReconciliationPage('zh-CN')
    expect(liveMain.querySelector('[data-recon-state="error"]')).not.toBeNull()

    await act(async () => {
      mustQuery<HTMLButtonElement>(liveMain, '[data-action="retry-load"]').click()
    })
    await flushUi()

    expect(attempts).toBe(2)
    expect(liveMain.querySelector('[data-recon-state="ready"]')).not.toBeNull()
    expect(liveMain.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 4) GET 404 与 501 -> 必须诚实渲染后端接口未接入态，绝不伪装成真实空表！
    for (const status of [404, 501]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ error: 'not_implemented' }, status)),
      )
      await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
      expect(host.querySelector('[data-recon-state="unconnected"]'), `${status} 必须进入 unconnected 诚实态`).not.toBeNull()
      expect(host.querySelector('[data-backend-status="unconnected"]')).not.toBeNull()
      expect(host.querySelector('[data-slot="ledger-empty-state"]'), `${status} 严禁伪装为空表`).toBeNull()
    }
  })

  it('④ 流水四档筛选与水单核销三态：RD14 自动入账禁用核销并展示原因、RD13 关联水单 POST /matches 后立即更新为“已匹配”并展示 RD15 脱敏回执', async () => {
    const model = await loadReconModule<ReconciliationModelModule>('reconciliation-model.ts')
    const unmatchedShortRef = model.toShortReconRef(TXN_UNMATCHED_UUID, 'TXN')
    const autoLockedShortRef = model.toShortReconRef(TXN_AUTOLOCKED_UUID, 'TXN')

    const matchPostPayloads: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/merchant/ledger/matches' && init?.method === 'POST') {
          const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
          matchPostPayloads.push(parsed)
          return jsonResponse(
            {
              matchId: 'c1234567-89ab-4cde-8f01-23456789abcd',
              transactionId: TXN_UNMATCHED_UUID,
              matchStatus: 'MATCHED',
              matchedAtIso: '2026-12-16T12:15:00.000Z',
            },
            200,
          )
        }
        return jsonResponse({ refunds: BASE_SNAPSHOT.refunds }, 200)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'desktop',
      initialSnapshot: BASE_SNAPSHOT,
    })

    // 1) 四档筛选切换：全部(3) / 未匹配(1) / 已匹配(1) / 不可手工核销(1)
    expect(mustQuery(host, '[data-filter-count="ALL"]').textContent).toBe('3')
    expect(mustQuery(host, '[data-filter-count="UNMATCHED"]').textContent).toBe('1')
    expect(mustQuery(host, '[data-filter-count="MATCHED"]').textContent).toBe('1')
    expect(mustQuery(host, '[data-filter-count="AUTO_LOCKED"]').textContent).toBe('1')

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-filter="AUTO_LOCKED"]').click()
    })
    await flushUi()
    expect(host.querySelectorAll('tbody tr[data-txn-row]').length).toBe(1)

    // 2) RD14 不可手工核销：按钮严格 disabled 且 aria-describedby 指向 RD14 原因节点
    const lockedRow = mustQuery<HTMLElement>(host, `tr[data-txn-row="${autoLockedShortRef}"]`)
    const lockedMatchBtn = mustQuery<HTMLButtonElement>(lockedRow, '[data-action="open-match-dialog"]')
    expect(lockedMatchBtn.disabled).toBe(true)
    const lockReasonId = lockedMatchBtn.getAttribute('aria-describedby') ?? ''
    expect(lockReasonId.length).toBeGreaterThan(0)
    const lockReasonEl = host.querySelector<HTMLElement>(`#${CSS.escape(lockReasonId)}`)
    expect(lockReasonEl).not.toBeNull()
    expect(lockReasonEl?.getAttribute('data-rd-frame')).toBe('RD14')
    expect(lockReasonEl?.getAttribute('data-lock-reason')).toBe('PSP_AUTO_SETTLED')

    // 3) 切换至“未匹配”筛选并发起 RD13 水单核销
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-filter="UNMATCHED"]').click()
    })
    await flushUi()
    expect(host.querySelectorAll('tbody tr[data-txn-row]').length).toBe(1)

    const unmatchedRow = mustQuery<HTMLElement>(host, `tr[data-txn-row="${unmatchedShortRef}"]`)
    const openMatchBtn = mustQuery<HTMLButtonElement>(unmatchedRow, '[data-action="open-match-dialog"]')
    expect(openMatchBtn.disabled).toBe(false)

    await act(async () => {
      openMatchBtn.click()
    })
    await flushUi()

    const matchDialog = mustQuery<HTMLDialogElement>(host, 'dialog#recon-slip-match-dialog')
    expect(matchDialog.open).toBe(true)

    // 选择待核销水单凭证并提交核销
    const candidateSelect = mustQuery<HTMLSelectElement>(matchDialog, '[data-input="candidate-slip"]')
    await act(async () => {
      setControlValue(candidateSelect, SLIP_PENDING_UUID)
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(matchDialog, '[data-action="submit-slip-match"]').click()
    })
    await flushUi()

    expect(matchPostPayloads.length).toBe(1)
    expect(matchPostPayloads[0]?.transactionId).toBe(TXN_UNMATCHED_UUID)
    expect(matchPostPayloads[0]?.voucherSerial).toBe('SLIP-20261216-8801')
    expect(matchPostPayloads[0]?.voucherFileName).toBe('nordic_wire_advice_dec16.pdf')
    expect(matchDialog.open).toBe(false)

    // 4) 核销成功后：未匹配计数降为 0、已匹配计数升为 2，切回“全部”见该流水状态已变为 MATCHED，且展示 RD15 脱敏核销回执
    expect(mustQuery(host, '[data-filter-count="UNMATCHED"]').textContent).toBe('0')
    expect(mustQuery(host, '[data-filter-count="MATCHED"]').textContent).toBe('2')

    const rd15Receipt = mustQuery<HTMLElement>(host, '[data-rd-frame="RD15"][data-slot="match-receipt"]')
    expect(rd15Receipt.textContent ?? '').toContain('MCH-')
    expect(rd15Receipt.textContent ?? '').toContain('SLIP-20261216-8801')
    expect(rd15Receipt.textContent ?? '').not.toMatch(RAW_UUID_RE)

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-filter="ALL"]').click()
    })
    await flushUi()
    const updatedRow = mustQuery<HTMLElement>(host, `tr[data-txn-row="${unmatchedShortRef}"]`)
    expect(updatedRow.getAttribute('data-match-status')).toBe('MATCHED')
  })

  it('⑤ RD27 退款金额无损 BigInt 校验（<= 0 或超可退余额内联报错且禁用提交）、非财务角色授权拦截与 B-007 支付机构未连接诚实态', async () => {
    const model = await loadReconModule<ReconciliationModelModule>('reconciliation-model.ts')
    const pspShortRef = model.toShortReconRef(TXN_AUTOLOCKED_UUID, 'TXN')

    // 1) B-007 支付机构未连接诚实态：流水仅支持线下登记，退款按钮禁用并诚实提示“支付机构未连接”
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'desktop',
      initialSnapshot: {
        ...BASE_SNAPSHOT,
        pspConnected: false,
      },
    })

    expect(host.querySelector('[data-b007-state="unconnected"]')).not.toBeNull()
    const b007RowRefundBtn = mustQuery<HTMLButtonElement>(host, `tr[data-txn-row="${pspShortRef}"] [data-action="select-refund-target"]`)
    expect(b007RowRefundBtn.disabled).toBe(true)
    expect(b007RowRefundBtn.textContent ?? '').toContain('支付机构未连接')
    const b007SubmitBtn = mustQuery<HTMLButtonElement>(host, '[data-action="request-refund-stepup"]')
    expect(b007SubmitBtn.disabled).toBe(true)
    expect(b007SubmitBtn.textContent ?? '').toContain('支付机构未连接')

    // 2) 非财务/无权角色（SALES）拦截：展示角色权限受限说明且禁用退款提交
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'desktop',
      initialSnapshot: {
        ...BASE_SNAPSHOT,
        pspConnected: true,
        actorRole: 'SALES',
      },
    })

    const roleGateEl = mustQuery<HTMLElement>(host, '[data-role-gate="blocked"]')
    const unauthorizedSubmitBtn = mustQuery<HTMLButtonElement>(host, '[data-action="request-refund-stepup"]')
    expect(unauthorizedSubmitBtn.disabled).toBe(true)
    expect(unauthorizedSubmitBtn.getAttribute('aria-describedby')).toBe(roleGateEl.id)

    // 3) 财务角色（FINANCE）+ PSP 已连接：验证 RD27 BigInt 可退余额上限（已收 USD 1,000.00 - 已退 USD 250.00 = 可退 USD 750.00）
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'desktop',
      initialSnapshot: BASE_SNAPSHOT,
    })

    expect(mustQuery(host, '[data-slot="refundable-balance"]').textContent ?? '').toContain('USD 750.00')
    const amountInput = mustQuery<HTMLInputElement>(host, '[data-input="refund-amount"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, '[data-action="request-refund-stepup"]')

    // 输入 0 -> 内联报错 + aria-invalid="true" + 提交按钮严格禁用
    await act(async () => {
      setControlValue(amountInput, '0')
    })
    await flushUi()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(mustQuery(host, '[data-error-for="refundAmount"]').getAttribute('data-error-code')).toBe('AMOUNT_NON_POSITIVE')
    expect(submitBtn.disabled).toBe(true)

    // 输入负数 -20.00 -> 内联报错 + 提交按钮严格禁用
    await act(async () => {
      setControlValue(amountInput, '-20.00')
    })
    await flushUi()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(mustQuery(host, '[data-error-for="refundAmount"]').getAttribute('data-error-code')).toBe('AMOUNT_NON_POSITIVE')
    expect(submitBtn.disabled).toBe(true)

    // 输入超过可退余额 1 美分（750.01 > 750.00） -> 内联报错明确展示上限且提交按钮严格禁用！
    await act(async () => {
      setControlValue(amountInput, '750.01')
    })
    await flushUi()
    const capError = mustQuery<HTMLElement>(host, '[data-error-for="refundAmount"]')
    expect(capError.getAttribute('data-error-code')).toBe('AMOUNT_EXCEEDS_REFUNDABLE')
    expect(capError.textContent ?? '').toContain('USD 750.00')
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(submitBtn.disabled).toBe(true)

    // 修正为等于可退上限 750.00 -> 报错消除且提交按钮立即解除禁用
    await act(async () => {
      setControlValue(amountInput, '750.00')
    })
    await flushUi()
    expect(host.querySelector('[data-error-for="refundAmount"]')).toBeNull()
    expect(amountInput.getAttribute('aria-invalid')).toBe('false')
    expect(submitBtn.disabled).toBe(false)
  })

  it('⑥ RD43 / RD44 OX01 原生 <dialog> 本人二次验证（未通过严格 0 次 POST 调用）与 RD28 等待机构退款回执状态时间线', async () => {
    let refundPostCalls = 0
    let lastStepUpHeader: string | null = null
    const refundPostPayloads: Record<string, unknown>[] = []

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `/api/payment-requests/${PAY_REQ_PSP_UUID}/refunds` && init?.method === 'POST') {
        refundPostCalls += 1
        const headers = new Headers(init.headers)
        lastStepUpHeader = headers.get('X-Step-Up-Code')
        refundPostPayloads.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>)
        return jsonResponse(
          {
            refund: {
              id: 'ef556677-8899-4aaa-8bbb-ccddeeff0011',
              paymentRequestId: PAY_REQ_PSP_UUID,
              currency: 'USD',
              amountMinor: '30000',
              reason: 'QUALITY_CONCESSION',
              status: 'PSP_PROCESSING',
              providerRef: 'awx_pending_22334455-6677-4888-9999-001122334455',
              submittedAtIso: '2026-12-16T13:00:00.000Z',
              processingAtIso: '2026-12-16T13:00:05.000Z',
            },
          },
          201,
        )
      }
      if (url === `/api/payment-requests/${PAY_REQ_PSP_UUID}/refunds` && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ refunds: BASE_SNAPSHOT.refunds }, 200)
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'desktop',
      verifyTotpCode: (code) => code === '482910',
      initialSnapshot: BASE_SNAPSHOT,
    })

    const amountInput = mustQuery<HTMLInputElement>(host, '[data-input="refund-amount"]')
    const reasonSelect = mustQuery<HTMLSelectElement>(host, '[data-input="refund-reason"]')
    const requestRefundBtn = mustQuery<HTMLButtonElement>(host, '[data-action="request-refund-stepup"]')

    await act(async () => {
      setControlValue(amountInput, '300.00')
      setControlValue(reasonSelect, 'QUALITY_CONCESSION')
    })
    await flushUi()
    expect(requestRefundBtn.disabled).toBe(false)

    // 1) 点击提交退款仅打开 RD43 OX01 原生 <dialog>，此时 POST 调用严格为 0
    await act(async () => {
      requestRefundBtn.click()
    })
    await flushUi()

    const ox01Dialog = mustQuery<HTMLDialogElement>(host, 'dialog#recon-refund-ox01-dialog')
    expect(ox01Dialog.open).toBe(true)
    expect(ox01Dialog.querySelector('[data-rd-frame="RD43"]')).not.toBeNull()
    expect(refundPostCalls).toBe(0)

    const totpInput = mustQuery<HTMLInputElement>(ox01Dialog, '[data-input="ox01-totp"]')
    const confirmRefundBtn = mustQuery<HTMLButtonElement>(ox01Dialog, '[data-action="confirm-ox01-refund"]')

    // 2) 非 6 位数字格式（12ab） -> RD44 验证失败告警，POST 调用严格为 0
    await act(async () => {
      setControlValue(totpInput, '12ab')
      confirmRefundBtn.click()
    })
    await flushUi()
    expect(ox01Dialog.querySelector('[data-rd-frame="RD44"][data-ox01-state="failed"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(refundPostCalls).toBe(0)

    // 3) 6 位数字但 TOTP 错误（000000 !== 482910） -> RD44 验证失败告警，POST 调用依然严格为 0！
    await act(async () => {
      setControlValue(totpInput, '000000')
      confirmRefundBtn.click()
    })
    await flushUi()
    expect(ox01Dialog.querySelector('[data-rd-frame="RD44"][data-ox01-state="failed"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(refundPostCalls).toBe(0)

    // 4) 按 Escape 关闭弹窗 -> 弹窗关闭，POST 调用依然严格为 0！
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (ox01Dialog.dispatchEvent(cancelEv) && ox01Dialog.open) {
        ox01Dialog.close()
      }
    })
    await flushUi()
    expect(ox01Dialog.open).toBe(false)
    expect(refundPostCalls).toBe(0)

    // 5) 重新打开并输入正确 6 位 TOTP（482910） -> 发出唯一 1 次 POST /api/payment-requests/[id]/refunds，更新可退余额并渲染 RD28 时间线
    await act(async () => {
      requestRefundBtn.click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(ox01Dialog, '[data-input="ox01-totp"]'), '482910')
      mustQuery<HTMLButtonElement>(ox01Dialog, '[data-action="confirm-ox01-refund"]').click()
    })
    await flushUi()

    expect(refundPostCalls).toBe(1)
    expect(lastStepUpHeader).toBe('482910')
    expect(refundPostPayloads[0]?.amountMinor).toBe('30000')
    expect(refundPostPayloads[0]?.reason).toBe('QUALITY_CONCESSION')
    expect(ox01Dialog.open).toBe(false)

    // 可退余额从 USD 750.00 无损扣减为 USD 450.00
    expect(mustQuery(host, '[data-slot="refundable-balance"]').textContent ?? '').toContain('USD 450.00')

    // RD28 机构退款回执时间线同时包含新提交的 PSP_PROCESSING（当前步骤 aria-current="step"）与历史 SUCCEEDED 记录，且零 UUID 泄漏
    const timelineSection = mustQuery<HTMLElement>(host, '[data-rd-frame="RD28"][data-slot="refund-timeline"]')
    const processingCard = mustQuery<HTMLElement>(timelineSection, '[data-refund-status="PSP_PROCESSING"]')
    expect(mustQuery(processingCard, '[data-timeline-step="PSP_PROCESSING"]').getAttribute('aria-current')).toBe('step')
    expect(timelineSection.querySelector('[data-refund-status="SUCCEEDED"]')).not.toBeNull()
    expect(timelineSection.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 1440 桌面表格 + 390 移动卡片双形态、英文（en）全链路零中文残留、Escape 焦点回退、零 UUID 泄漏与 min-h-11 触控目标', async () => {
    await mountWorkbench({
      locale: 'en',
      viewportMode: 'mobile',
      verifyTotpCode: (code) => code === '654321',
      initialSnapshot: BASE_SNAPSHOT,
    })

    // 390 移动形态渲染卡片列表而非宽表格，且英文全链路零中文、零 36 位原始 UUID
    expect(host.querySelector('[data-layout-mode="mobile-cards"]')).not.toBeNull()
    expect(host.querySelector('[data-layout-mode="desktop-table"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 全部交互控件满足 min-h-11（>=44px）触控目标
    const controls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(controls.length).toBeGreaterThan(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.getAttribute('data-action') ?? ''}`).toContain(
        'min-h-11',
      )
    }

    // 触发超额退款内联报错，断言英文模式零中文残留
    const amountInput = mustQuery<HTMLInputElement>(host, '[data-input="refund-amount"]')
    await act(async () => {
      setControlValue(amountInput, '999.99')
    })
    await flushUi()
    expect(host.querySelector('[data-error-for="refundAmount"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 修正金额并聚焦触发按钮打开 390 移动底部弹层 <dialog>，验证 Escape 关闭与焦点回退
    await act(async () => {
      setControlValue(amountInput, '100.00')
    })
    await flushUi()

    const triggerBtn = mustQuery<HTMLButtonElement>(host, '[data-action="request-refund-stepup"]')
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()

    const ox01Dialog = mustQuery<HTMLDialogElement>(host, 'dialog#recon-refund-ox01-dialog')
    expect(ox01Dialog.open).toBe(true)
    expect(ox01Dialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(ox01Dialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(ox01Dialog.className).toContain('safe-area-inset-bottom')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 触发 RD44 失败态断言英文零中文
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(ox01Dialog, '[data-input="ox01-totp"]'), '999999')
      mustQuery<HTMLButtonElement>(ox01Dialog, '[data-action="confirm-ox01-refund"]').click()
    })
    await flushUi()
    expect(ox01Dialog.querySelector('[data-rd-frame="RD44"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 按 Escape 关闭原生 <dialog> 并归还焦点至触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (ox01Dialog.dispatchEvent(cancelEv) && ox01Dialog.open) {
        ox01Dialog.close()
      }
    })
    await flushUi()
    expect(ox01Dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })
})
