// @vitest-environment happy-dom
// ADM-PAYMENT-REFUND-DIALOGS（UI-OV-09c / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/payments/refund-payout/** 文件完整性、纯 RSC 模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义色板/零 100vw、原生 <dialog> 零冗余 role/aria-modal、loading/error 边界与双语字典 100% 递归对称；
// 2. 纯领域模型：BigInt 整数最小货币单位校验 0n < refundMinor <= refundableMinor（支持 0/2/3 位小数币种与 >53 位超大整数）、
//    OX01 6 位数字 TOTP 校验、线下水单币种/金额/流水号校验、24 小时冷静期毫秒级边界计算与 36 位 UUID 全量确定性脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话守卫（LocalDemoNotice）、AppShell 挂载及 GET 500 重试 / 403 无权态；
// 4. PSP 沙箱 / 离线 / B-007 未接入诚实态（OT03 + RM45/RM46/RM47）：严格区分 B007_UNCONNECTED、OFFLINE_MANUAL、PSP_SANDBOX 与 PSP_LIVE，
//    绝不静默降级为“空数据”或伪造线上切换成功；
// 5. OT06 BigInt 退款 + OX01 6 位 TOTP 二次验证门禁 + RM44 失败态 0 请求保证：超额/零/负数/非法精度直接拦截；
//    TOTP 格式错误或核验拒绝时呈现标准 RM44 拒绝/失败态并确保 0 请求发出；验证通过后携带 X-Step-Up-Code 提交并精确扣减可退余额；
// 6. POST /api/payments/refunds 运行时返回 401（进入 RM44）或 503（降级 B007_UNCONNECTED）时诚实守卫，绝不扣减可退额或伪造退款回执；
// 7. OX02 线下银行水单人工对账确认弹窗：凭证勾选 + 币种/BigInt 金额/银行流水号核对 + 防误触二步二次确认（未勾二次确认 0 请求）；
// 8. OX03/OT05 收款/提现账户 24 小时冷静期锁定：24h 内新绑/变更账户严格阻止创建收款/提现请求（0 请求发出）并展示剩余冷静期，修改账户走 OX01 后立即进入 24h 锁定；
// 9. 原生 <dialog> Escape 关闭与焦点归还、390px 移动底部弹层双形态适配；
// 10. 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄漏及全部交互控件 min-h-11（>=44px）触控目标。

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
const REFUND_PAYOUT_DIR = resolve(HERE, '../src/app/payments/refund-payout')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type PspChannelMode = 'PSP_LIVE' | 'PSP_SANDBOX' | 'OFFLINE_MANUAL' | 'B007_UNCONNECTED'
type SandboxCheckState = 'RM45_CHECK_REQUIRED' | 'RM46_RECEIPT_INCOMPLETE' | 'RM47_SANDBOX_VERIFIED'

interface RefundablePaymentItemInput {
  readonly id: string
  readonly quoteId?: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly settlementMethod: 'PSP' | 'BANK_TRANSFER'
  readonly providerLabel?: string
  readonly currency: string
  readonly paidMinor: bigint | number | string
  readonly refundedMinor?: bigint | number | string
  readonly status: 'SUCCEEDED' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'PENDING'
  readonly settledAtIso: string
}

interface NormalizedRefundablePaymentItem {
  readonly rawId: string
  readonly shortRef: string
  readonly quoteShortRef: string
  readonly quoteNumber: string
  readonly buyerName: string
  readonly settlementMethod: 'PSP' | 'BANK_TRANSFER'
  readonly providerLabel: string
  readonly currency: string
  readonly paidMinor: bigint
  readonly refundedMinor: bigint
  readonly refundableMinor: bigint
  readonly status: 'SUCCEEDED' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'PENDING'
  readonly settledAtDisplay: string
}

interface OfflineBankSlipItemInput {
  readonly id: string
  readonly paymentRequestId: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerBankName: string
  readonly expectedCurrency: string
  readonly expectedAmountMinor: bigint | number | string
  readonly uploadedSlipSerial?: string
  readonly voucherFileName: string
  readonly submittedAtIso: string
  readonly status?: 'PENDING_REVIEW' | 'RECONCILED'
}

interface NormalizedOfflineBankSlipItem {
  readonly rawId: string
  readonly shortRef: string
  readonly paymentShortRef: string
  readonly quoteNumber: string
  readonly payerName: string
  readonly payerBankName: string
  readonly expectedCurrency: string
  readonly expectedAmountMinor: bigint
  readonly uploadedSlipSerial: string
  readonly voucherFileName: string
  readonly submittedAtDisplay: string
  readonly status: 'PENDING_REVIEW' | 'RECONCILED'
}

interface PayoutAccountItemInput {
  readonly id: string
  readonly label: string
  readonly bankName: string
  readonly accountHolder: string
  readonly currency: string
  readonly accountLast4: string
  readonly boundAtIso?: string | null
  readonly updatedAtIso?: string | null
  readonly cooldownUntilIso?: string | null
}

interface PayoutAccountCooldownEvaluation {
  readonly isLocked: boolean
  readonly remainingMs: number
  readonly remainingHours: number
  readonly remainingMinutes: number
  readonly unlockAtIso: string | null
}

interface NormalizedPayoutAccountItem {
  readonly rawId: string
  readonly shortRef: string
  readonly label: string
  readonly bankName: string
  readonly accountHolder: string
  readonly currency: string
  readonly accountLast4: string
  readonly boundAtIso: string | null
  readonly updatedAtIso: string | null
  readonly cooldownUntilIso: string | null
}

interface SandboxChecksInput {
  readonly attempted?: boolean
  readonly webhookSignatureVerified?: boolean
  readonly testCaptureSucceeded?: boolean
  readonly testRefundCallbackReceived?: boolean
  readonly liveCredentialsReady?: boolean
  readonly checkedAtIso?: string | null
}

interface PaymentRefundPayoutSnapshotInput {
  readonly b007Connected?: boolean
  readonly pspMode?: PspChannelMode | 'UNCONNECTED'
  readonly livemode?: boolean | null
  readonly pspProviderName?: string | null
  readonly stepUpEnrolled?: boolean
  readonly sandboxChecks?: SandboxChecksInput | null
  readonly payments?: readonly RefundablePaymentItemInput[]
  readonly bankSlips?: readonly OfflineBankSlipItemInput[]
  readonly payoutAccounts?: readonly PayoutAccountItemInput[]
}

interface PaymentRefundPayoutWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PaymentRefundPayoutSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

interface PaymentRefundPayoutWorkbenchModule {
  readonly PaymentRefundPayoutWorkbench: ComponentType<PaymentRefundPayoutWorkbenchProps>
}

interface PaymentRefundPayoutPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface RefundPayoutModelModule {
  readonly COOLDOWN_WINDOW_MS: number
  readonly MAX_PAYMENT_MINOR_UNITS: bigint
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'PAY' | 'RFD' | 'SLP' | 'ACC' | 'QTE' | 'PSP' | 'RCP' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly getCurrencyExponent: (currency: string) => number
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: string,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: string }
  readonly formatExactMinorAmount: (minor: bigint | number | string, currency?: string) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number | string, currency?: string) => string
  readonly validateOx01TotpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }
  readonly normalizeRefundablePaymentItem: (input: RefundablePaymentItemInput) => NormalizedRefundablePaymentItem
  readonly validatePaymentRefundInput: (params: {
    readonly channelMode: PspChannelMode
    readonly payment: NormalizedRefundablePaymentItem | null
    readonly amountMajor: string
    readonly reasonCode: string
    readonly note?: string
  }) =>
    | {
        readonly ok: true
        readonly refundMinor: bigint
        readonly remainingRefundableMinor: bigint
        readonly reasonCode: string
        readonly cleanNote: string
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly applyRefundToPaymentItem: (item: NormalizedRefundablePaymentItem, refundedDeltaMinor: bigint) => NormalizedRefundablePaymentItem
  readonly normalizeOfflineBankSlipItem: (input: OfflineBankSlipItemInput) => NormalizedOfflineBankSlipItem
  readonly validateBankSlipReconcileInput: (params: {
    readonly slip: NormalizedOfflineBankSlipItem | null
    readonly bankSerialInput: string
    readonly receivedCurrencyInput: string
    readonly receivedAmountMajor: string
    readonly voucherChecked: boolean
    readonly finalDoubleConfirmed?: boolean
    readonly requireFinalConfirm?: boolean
  }) =>
    | {
        readonly ok: true
        readonly receivedMinor: bigint
        readonly normalizedSerial: string
        readonly currency: string
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly normalizePayoutAccountItem: (input: PayoutAccountItemInput) => NormalizedPayoutAccountItem
  readonly evaluatePayoutAccountCooldown: (
    account: {
      readonly boundAtIso?: string | null
      readonly updatedAtIso?: string | null
      readonly cooldownUntilIso?: string | null
    },
    nowMs: number,
  ) => PayoutAccountCooldownEvaluation
  readonly validateCreatePaymentOrPayoutInput: (params: {
    readonly account: NormalizedPayoutAccountItem | null
    readonly quoteRef: string
    readonly amountMajor: string
    readonly currency?: string
    readonly nowMs: number
  }) =>
    | {
        readonly ok: true
        readonly amountMinor: bigint
        readonly cleanQuoteRef: string
        readonly accountShortRef: string
      }
    | {
        readonly ok: false
        readonly errors: Record<string, string | undefined>
        readonly cooldown?: PayoutAccountCooldownEvaluation
      }
  readonly deriveChannelAndSandboxStatus: (input?: PaymentRefundPayoutSnapshotInput | null) => {
    readonly channelMode: PspChannelMode
    readonly sandboxState: SandboxCheckState
    readonly missingSandboxReceipts: readonly ('WEBHOOK_SIGNATURE' | 'TEST_CAPTURE' | 'TEST_REFUND_CALLBACK')[]
    readonly canOnlinePspRefund: boolean
    readonly canActivateLiveMode: boolean
  }
}

async function loadRefundPayoutModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(REFUND_PAYOUT_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function mustAt<T>(items: ArrayLike<T>, index: number, label = 'item'): T {
  const item = items[index]
  if (item === undefined) {
    throw new Error(`Expected ${label} at index ${index}, but length is ${items.length}`)
  }
  return item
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

function setCheckboxValue(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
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

const FIXED_NOW_ISO = '2026-12-16T18:00:00.000Z'

const PRIMARY_USD_PAYMENT: RefundablePaymentItemInput = {
  id: '3f8a92c1-4d5e-4a12-9b88-112233445566',
  quoteId: '9c8b7a65-4321-4fed-8cba-987654321011',
  quoteNumber: 'PI-2026-0198',
  buyerName: 'Nordic Lumina GmbH (ref 7e11d220-3a44-4b55-8c66-77889900aabb)',
  settlementMethod: 'PSP',
  providerLabel: 'Global Trade PSP',
  currency: 'USD',
  paidMinor: 100000n, // USD 1,000.00
  refundedMinor: 15000n, // USD 150.00 already refunded -> refundable USD 850.00 (85000n)
  status: 'PARTIALLY_REFUNDED',
  settledAtIso: '2026-12-15T14:30:00.000Z',
}

const LIVE_CONNECTED_FIXTURE: PaymentRefundPayoutSnapshotInput = {
  b007Connected: true,
  pspMode: 'PSP_LIVE',
  livemode: true,
  pspProviderName: 'Global Trade PSP',
  stepUpEnrolled: true,
  sandboxChecks: {
    attempted: true,
    webhookSignatureVerified: true,
    testCaptureSucceeded: true,
    testRefundCallbackReceived: true,
    liveCredentialsReady: true,
    checkedAtIso: '2026-12-15T10:00:00.000Z',
  },
  payments: [
    PRIMARY_USD_PAYMENT,
    {
      id: '5b2c3d4e-5f60-4b71-9c82-d3e4f5a6b702',
      quoteId: '2a1b3c4d-5e6f-4a70-8b81-c2d3e4f5a602',
      quoteNumber: 'PI-2026-0204',
      buyerName: 'Osaka Precision Co., Ltd.',
      settlementMethod: 'PSP',
      providerLabel: 'Global Trade PSP',
      currency: 'JPY',
      paidMinor: 250000n, // JPY 250,000 (0-decimal currency)
      refundedMinor: 0n,
      status: 'SUCCEEDED',
      settledAtIso: '2026-12-16T06:15:00.000Z',
    },
  ],
  bankSlips: [
    {
      id: '7a1b2c3d-4e5f-4a60-8b71-c2d3e4f5a601',
      paymentRequestId: '8b2c3d4e-5f60-4b71-9c82-d3e4f5a6b799',
      quoteNumber: 'PI-2026-0211',
      payerName: 'Alpen Industrial Trading AG',
      payerBankName: 'Deutsche Handelsbank Frankfurt',
      expectedCurrency: 'USD',
      expectedAmountMinor: 120000n, // USD 1,200.00
      uploadedSlipSerial: 'SWIFT-20261216-883920',
      voucherFileName: 'wire-receipt-20261216.pdf',
      submittedAtIso: '2026-12-16T11:20:00.000Z',
      status: 'PENDING_REVIEW',
    },
  ],
  payoutAccounts: [
    {
      id: '1c2d3e4f-5a6b-4c70-8d81-e2f3a4b5c601',
      label: 'Newly Updated USD Beneficiary Account',
      bankName: 'HSBC Hong Kong Commercial',
      accountHolder: 'Shenzhen BrightExport Co., Ltd.',
      currency: 'USD',
      accountLast4: '9042',
      boundAtIso: '2026-12-01T00:00:00.000Z',
      updatedAtIso: '2026-12-16T16:00:00.000Z', // Only 2h before FIXED_NOW_ISO -> 22h remaining in 24h cooldown!
    },
    {
      id: '2d3e4f5a-6b7c-4d81-9e92-f3a4b5c6d702',
      label: 'Mature Verified USD Settlement Account',
      bankName: 'Standard Chartered Singapore',
      accountHolder: 'Shenzhen BrightExport Co., Ltd.',
      currency: 'USD',
      accountLast4: '3318',
      boundAtIso: '2026-12-10T08:00:00.000Z',
      updatedAtIso: '2026-12-14T10:00:00.000Z', // 56h before FIXED_NOW_ISO -> unlocked!
    },
  ],
}

describe('ADM-PAYMENT-REFUND-DIALOGS · 收款退款、OX01 TOTP 门禁、线下水单对账、24h 冷静期与 PSP 诚实态工作台（UI-OV-09c）', () => {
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

  async function mountWorkbench(props: PaymentRefundPayoutWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { PaymentRefundPayoutWorkbench } = await loadRefundPayoutModule<PaymentRefundPayoutWorkbenchModule>('refund-payout-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(PaymentRefundPayoutWorkbench, props)))
    })
    await flushUi()
  }

  async function mountRefundPayoutPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadRefundPayoutModule<PaymentRefundPayoutPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/payments/refund-payout')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值/零 100vw、原生 dialog 无冗余 ARIA、双语对称与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'refund-payout-model.ts',
      'refund-payout-overlay.tsx',
      'refund-payout-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(REFUND_PAYOUT_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(REFUND_PAYOUT_DIR, 'refund-payout-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(REFUND_PAYOUT_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc.startsWith("'use client'") || errorSrc.startsWith('"use client"')).toBe(true)

    const overlaySrc = readFileSync(join(REFUND_PAYOUT_DIR, 'refund-payout-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(overlaySrc).not.toMatch(/aria-modal\s*=/)

    const allSourceFiles = readdirSync(REFUND_PAYOUT_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    const rawTailwindPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d{1,3})?\b/

    for (const file of allSourceFiles) {
      const content = readFileSync(join(REFUND_PAYOUT_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 严禁使用 100vw 引发滚动条横向溢出`).not.toMatch(/\b100vw\b/)
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${file} 严禁使用非语义 Tailwind 色板类名`).not.toMatch(rawTailwindPaletteRe)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(REFUND_PAYOUT_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(REFUND_PAYOUT_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 空字符串: ${key}`).toBeGreaterThan(0)
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `禁止泄露调试自证口吻: ${key}`).not.toMatch(/不展示写死假数|本地预览模拟|就绪（模拟）|绝不展示虚构成功率/)
    }

    // 验证 loading.tsx 与 error.tsx 脱敏边界
    const loadingMod = await loadRefundPayoutModule<{ default: () => Promise<ReactElement> | ReactElement }>('loading.tsx')
    const loadingEl = await loadingMod.default()
    await act(async () => {
      root.render(withIntl('zh-CN', loadingEl))
    })
    await flushUi()
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadRefundPayoutModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const retrySpy = vi.fn()
    const sensitiveErr = Object.assign(new Error('PG_FATAL secret_token=sk_live_999 tenant=3f8a92c1-4d5e-4a12-9b88-112233445566'), {
      digest: 'PAY_ERR_502',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveErr, reset: retrySpy })))
    })
    await flushUi()
    expect(host.textContent ?? '').not.toContain('PG_FATAL')
    expect(host.textContent ?? '').not.toContain('sk_live_999')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    mustQuery<HTMLButtonElement>(host, '[data-route-action="retry"]').click()
    expect(retrySpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：BigInt 最小货币单位校验（0n < refundMinor <= refundableMinor、多币种指数与 >53 位整数）、24h 冷静期计算与 UUID 脱敏', async () => {
    const model = await loadRefundPayoutModule<RefundPayoutModelModule>('refund-payout-model.ts')

    // 1) 多币种指数与 > Number.MAX_SAFE_INTEGER 精度无损解析格式化
    expect(model.getCurrencyExponent('USD')).toBe(2)
    expect(model.getCurrencyExponent('JPY')).toBe(0)
    expect(model.getCurrencyExponent('KWD')).toBe(3)

    const hugeMinor = 9007199254740993n // > Number.MAX_SAFE_INTEGER (9007199254740991)
    expect(model.formatExactMinorAmount(hugeMinor, 'USD')).toBe('USD 90,071,992,547,409.93')
    const parsedHuge = model.parseMajorToMinorBigInt('9007199254740993', 'JPY')
    expect(parsedHuge).toEqual({ ok: true, minor: 9007199254740993n })

    expect(model.parseMajorToMinorBigInt('12.345', 'KWD')).toEqual({ ok: true, minor: 12345n })
    expect(model.parseMajorToMinorBigInt('12.345', 'USD')).toEqual({ ok: false, code: 'INVALID_FORMAT' })
    expect(model.parseMajorToMinorBigInt('100.5', 'JPY')).toEqual({ ok: false, code: 'INVALID_FORMAT' })
    expect(model.parseMajorToMinorBigInt('0', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorToMinorBigInt('0.00', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorToMinorBigInt('-25.00', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorToMinorBigInt('abc', 'USD')).toEqual({ ok: false, code: 'INVALID_FORMAT' })

    // 2) BigInt 退款上限校验：paid 100000n - refunded 15000n = refundable 85000n
    const payment = model.normalizeRefundablePaymentItem(PRIMARY_USD_PAYMENT)
    expect(payment.refundableMinor).toBe(85000n)
    expect(model.containsRawUuid(payment.shortRef)).toBe(false)
    expect(model.containsRawUuid(payment.buyerName)).toBe(false)

    const overCap = model.validatePaymentRefundInput({
      channelMode: 'PSP_LIVE',
      payment,
      amountMajor: '850.01',
      reasonCode: 'BUYER_ORDER_CANCELLED',
    })
    expect(overCap.ok).toBe(false)
    if (!overCap.ok) {
      expect(overCap.errors.amount).toBe('AMOUNT_EXCEEDS_REFUNDABLE')
    }

    const exactCap = model.validatePaymentRefundInput({
      channelMode: 'PSP_LIVE',
      payment,
      amountMajor: '850.00',
      reasonCode: 'BUYER_ORDER_CANCELLED',
      note: 'Order 3f8a92c1-4d5e-4a12-9b88-112233445566 full remaining refund',
    })
    expect(exactCap.ok).toBe(true)
    if (exactCap.ok) {
      expect(exactCap.refundMinor).toBe(85000n)
      expect(exactCap.remainingRefundableMinor).toBe(0n)
      expect(model.containsRawUuid(exactCap.cleanNote)).toBe(false)
    }

    // 3) 24 小时冷静期毫秒级边界：23h59m 锁定，恰好 24h 解锁
    const baseMs = Date.parse('2026-12-16T00:00:00.000Z')
    const at23h59m = model.evaluatePayoutAccountCooldown({ updatedAtIso: '2026-12-16T00:00:00.000Z' }, baseMs + 23 * 3_600_000 + 59 * 60_000)
    expect(at23h59m.isLocked).toBe(true)
    expect(at23h59m.remainingHours).toBe(0)
    expect(at23h59m.remainingMinutes).toBe(1)

    const atExact24h = model.evaluatePayoutAccountCooldown({ updatedAtIso: '2026-12-16T00:00:00.000Z' }, baseMs + model.COOLDOWN_WINDOW_MS)
    expect(atExact24h.isLocked).toBe(false)
    expect(atExact24h.remainingMs).toBe(0)
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 守卫与 GET 500 重试 / 403 无权态', async () => {
    // 1) 未开通本地演示工作区 -> 渲染 LocalDemoNotice，不挂载业务请求
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const fetchDemoSpy = vi.fn()
    vi.stubGlobal('fetch', fetchDemoSpy)
    const demoMain = await mountRefundPayoutPage('zh-CN')
    expect(fetchDemoSpy).not.toHaveBeenCalled()
    expect(demoMain.querySelector('[data-section="refundable-payments"]')).toBeNull()

    // 2) 正常已开通会话：首次 GET 500 失败 -> 显示重试卡片，点击重试后 200 恢复正常渲染
    let getCalls = 0
    const fetchLiveSpy = vi.fn(async () => {
      getCalls += 1
      if (getCalls === 1) {
        return jsonResponse({ error: { code: 'internal_error' } }, 500)
      }
      return jsonResponse(LIVE_CONNECTED_FIXTURE, 200)
    })
    vi.stubGlobal('fetch', fetchLiveSpy)

    const mainEl = await mountRefundPayoutPage('zh-CN')
    expect(getCalls).toBe(1)
    const retryBtn = mustQuery<HTMLButtonElement>(mainEl, '[data-action="retry-load"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()
    expect(getCalls).toBe(2)
    expect(mainEl.querySelector('[data-section="refundable-payments"]')).not.toBeNull()
    expect(mainEl.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 3) GET 403 无权访问 -> 渲染诚实无权态
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'forbidden' } }, 403)),
    )
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true, nowIso: FIXED_NOW_ISO })
    expect(host.querySelector('[data-workbench-state="forbidden"]')).not.toBeNull()
  })

  it('④ PSP 沙箱 / 离线 / B-007 未接入诚实态（OT03 + RM45/RM46/RM47）：严禁伪造成功或静默降级为“空数据”', async () => {
    // 1) B-007 未接入（GET 返回 501） -> 诚实展示 B007_UNCONNECTED 横幅，禁用线上自动原路退款，绝不伪装成空列表
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'psp_not_configured' } }, 501)),
    )
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true, nowIso: FIXED_NOW_ISO })
    const b007Banner = mustQuery<HTMLElement>(host, '[data-section="channel-honest-banner"]')
    expect(b007Banner.getAttribute('data-channel-mode')).toBe('B007_UNCONNECTED')

    // 传入带收款单但 b007Connected=false 的快照：线上退款按钮必须严格 disabled
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...LIVE_CONNECTED_FIXTURE,
        b007Connected: false,
        pspMode: 'B007_UNCONNECTED',
      },
    })
    expect(mustQuery(host, '[data-section="channel-honest-banner"]').getAttribute('data-channel-mode')).toBe('B007_UNCONNECTED')
    const disabledRefundBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-refund-dialog"]')
    expect(disabledRefundBtn.disabled).toBe(true)

    // 2) OFFLINE_MANUAL 离线手动模式 -> 明确标识线下电汇人工核销模式，禁用线上 PSP 退款但开放线下水单核销
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...LIVE_CONNECTED_FIXTURE,
        b007Connected: true,
        pspMode: 'OFFLINE_MANUAL',
        livemode: false,
      },
    })
    expect(mustQuery(host, '[data-section="channel-honest-banner"]').getAttribute('data-channel-mode')).toBe('OFFLINE_MANUAL')
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="open-refund-dialog"]').disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="open-reconcile-dialog"]').disabled).toBe(false)

    // 3) PSP_SANDBOX + RM46 沙箱回执不完整 -> 打开沙箱检查弹窗，明确列出缺失回执且禁止切换正式模式（0 伪造请求）
    const sandboxFetchSpy = vi.fn()
    vi.stubGlobal('fetch', sandboxFetchSpy)
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...LIVE_CONNECTED_FIXTURE,
        b007Connected: true,
        pspMode: 'PSP_SANDBOX',
        livemode: false,
        sandboxChecks: {
          attempted: true,
          webhookSignatureVerified: true,
          testCaptureSucceeded: true,
          testRefundCallbackReceived: false, // 缺失退款回调回执 -> RM46
          liveCredentialsReady: true,
        },
      },
    })
    expect(mustQuery(host, '[data-section="channel-honest-banner"]').getAttribute('data-channel-mode')).toBe('PSP_SANDBOX')
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-sandbox-check-dialog"]').click()
    })
    await flushUi()

    const sandboxDialog = mustQuery<HTMLDialogElement>(host, 'dialog#psp-sandbox-check-dialog')
    expect(sandboxDialog.getAttribute('data-sandbox-state')).toBe('RM46_RECEIPT_INCOMPLETE')
    const switchLiveBtn = mustQuery<HTMLButtonElement>(sandboxDialog, '[data-action="switch-to-live"]')
    expect(switchLiveBtn.disabled).toBe(true)
    expect(sandboxFetchSpy).not.toHaveBeenCalled()

    // 4) PSP_SANDBOX + RM47 沙箱验证已通过（但生产凭据未就绪时仍诚实阻断切正式；生产凭据就绪时呈现 RM47_SANDBOX_VERIFIED）
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...LIVE_CONNECTED_FIXTURE,
        b007Connected: true,
        pspMode: 'PSP_SANDBOX',
        livemode: false,
        sandboxChecks: {
          attempted: true,
          webhookSignatureVerified: true,
          testCaptureSucceeded: true,
          testRefundCallbackReceived: true,
          liveCredentialsReady: false,
        },
      },
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-sandbox-check-dialog"]').click()
    })
    await flushUi()
    expect(mustQuery(host, 'dialog#psp-sandbox-check-dialog').getAttribute('data-sandbox-state')).toBe('RM47_SANDBOX_VERIFIED')
    expect(mustQuery<HTMLButtonElement>(host, 'dialog#psp-sandbox-check-dialog [data-action="switch-to-live"]').disabled).toBe(true)
  })

  it('⑤ OT06 BigInt 退款校验 + OX01 6 位 TOTP 二次验证门禁：校验失败呈现 RM44 拒绝/失败态并确保 0 请求发出，通过后精确扣减可退额', async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(
        {
          refund: {
            id: 'a9b8c7d6-e5f4-4321-8765-1234567890ab',
            refundMinor: '35025',
            currency: 'USD',
            createdAtIso: '2026-12-16T18:05:00.000Z',
          },
        },
        201,
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    // 注入本地 TOTP 校验器：仅 '654321' 通过，其余 6 位码（如 '000000'）视为校验失败，验证 RM44 态下严格 0 请求发出
    const verifyTotpSpy = vi.fn((code: string) => code === '654321')

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
      verifyTotpCode: verifyTotpSpy,
    })

    // 打开第一笔 USD 收款（可退上限 USD 850.00 = 85000n）退款弹窗
    const openBtns = host.querySelectorAll<HTMLButtonElement>('[data-action="open-refund-dialog"]')
    expect(openBtns.length).toBe(2)
    await act(async () => {
      mustAt(openBtns, 0, 'open-refund-dialog button').click()
    })
    await flushUi()

    const refundDialog = mustQuery<HTMLDialogElement>(host, 'dialog#payment-refund-dialog')
    const amountInput = mustQuery<HTMLInputElement>(refundDialog, 'input[name="refundAmountMajor"]')
    const proceedBtn = mustQuery<HTMLButtonElement>(refundDialog, '[data-action="proceed-refund-stepup"]')

    // 初始未交互时 aria-invalid 为 "false"
    expect(amountInput.getAttribute('aria-invalid')).toBe('false')

    // 1) 输入超额退款 850.01（> 850.00） -> BigInt 拦截，role="alert"，不进入 OX01，0 请求
    await act(async () => {
      setControlValue(amountInput, '850.01')
      proceedBtn.click()
    })
    await flushUi()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(refundDialog.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('dialog#payment-stepup-dialog[open]')).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) 输入 0 与负数 -5.00 与非法三位小数 10.125 -> 全部拦截，0 请求
    for (const invalidVal of ['0', '-5.00', '10.125']) {
      await act(async () => {
        setControlValue(amountInput, invalidVal)
        proceedBtn.click()
      })
      await flushUi()
      expect(amountInput.getAttribute('aria-invalid')).toBe('true')
      expect(fetchSpy).toHaveBeenCalledTimes(0)
    }

    // 3) 输入合法退款金额 350.25 -> 进入 OX01 6 位 TOTP 二次验证弹窗（RM43 待验证态），此时仍为 0 请求
    await act(async () => {
      setControlValue(amountInput, '350.25')
      proceedBtn.click()
    })
    await flushUi()

    const stepUpDialog = mustQuery<HTMLDialogElement>(host, 'dialog#payment-stepup-dialog')
    expect(stepUpDialog.getAttribute('data-stepup-state')).toBe('RM43')
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    const totpInput = mustQuery<HTMLInputElement>(stepUpDialog, 'input[name="totpCode"]')
    const verifyBtn = mustQuery<HTMLButtonElement>(stepUpDialog, '[data-action="verify-stepup-submit"]')

    // 4) 输入非 6 位数字（'12345'）提交 -> 立即进入标准 RM44 拒绝/失败态，且严格 0 请求发出！
    await act(async () => {
      setControlValue(totpInput, '12345')
      verifyBtn.click()
    })
    await flushUi()
    expect(stepUpDialog.getAttribute('data-stepup-state')).toBe('RM44')
    expect(mustQuery(stepUpDialog, '[data-rm-frame="RM44"]').getAttribute('role')).toBe('alert')
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 5) 输入错误 6 位数字（'000000'，verifyTotpCode 返回 false） -> 依然呈现标准 RM44 拒绝/失败态，且严格 0 请求发出！
    await act(async () => {
      setControlValue(totpInput, '000000')
      verifyBtn.click()
    })
    await flushUi()
    expect(verifyTotpSpy).toHaveBeenCalledWith('000000')
    expect(stepUpDialog.getAttribute('data-stepup-state')).toBe('RM44')
    expect(stepUpDialog.querySelector('[data-rm-frame="RM44"]')).not.toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 6) 输入正确 6 位数字（'654321'） -> 通过门禁，发出唯一 1 次 POST /api/payments/refunds，精确扣减可退额至 USD 499.75
    await act(async () => {
      setControlValue(totpInput, '654321')
      verifyBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = mustAt(fetchSpy.mock.calls, 0, 'refund fetch call')
    expect(String(reqUrl)).toBe('/api/payments/refunds')
    expect(reqInit?.method).toBe('POST')
    const headers = new Headers(reqInit?.headers)
    expect(headers.get('X-Step-Up-Code')).toBe('654321')
    const reqBody = JSON.parse(String(reqInit?.body ?? '{}')) as Record<string, unknown>
    expect(reqBody.refundMinor).toBe('35025')
    expect(reqBody.currency).toBe('USD')

    const receiptEl = mustQuery<HTMLElement>(host, '[data-section="refund-receipt"]')
    expect(receiptEl.textContent ?? '').toContain('USD 350.25')
    expect(receiptEl.textContent ?? '').not.toMatch(RAW_UUID_RE)
    // 剩余可退 85000n - 35025n = 49975n -> USD 499.75
    expect(mustQuery(host, '[data-section="refundable-payments"]').textContent ?? '').toContain('USD 499.75')
  })

  it('⑥ POST /api/payments/refunds 服务端返回 401（进入 RM44）或 503（降级 B-007 未接入）时诚实拦截，不扣减可退余额', async () => {
    let serverStatus = 401
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      serverStatus === 401
        ? jsonResponse({ error: { code: 'step_up_invalid' } }, 401)
        : jsonResponse({ error: { code: 'psp_unconnected' }, b007Connected: false }, 503),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
    })

    // 第 1 次：服务端返回 401 -> 回到 RM44 拒绝/失败态，无虚假退款回执，可退额保持 USD 850.00
    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-refund-dialog"]'), 0).click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#payment-refund-dialog input[name="refundAmountMajor"]'), '100.00')
      mustQuery<HTMLButtonElement>(host, 'dialog#payment-refund-dialog [data-action="proceed-refund-stepup"]').click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#payment-stepup-dialog input[name="totpCode"]'), '123456')
      mustQuery<HTMLButtonElement>(host, 'dialog#payment-stepup-dialog [data-action="verify-stepup-submit"]').click()
    })
    await flushUi()

    expect(mustQuery(host, 'dialog#payment-stepup-dialog').getAttribute('data-stepup-state')).toBe('RM44')
    expect(host.querySelector('[data-section="refund-receipt"]')).toBeNull()
    expect(mustQuery(host, '[data-section="refundable-payments"]').textContent ?? '').toContain('USD 850.00')

    // 第 2 次：服务端返回 503 -> 诚实降级为 B007_UNCONNECTED，不伪造退款回执，可退额仍保持 USD 850.00
    serverStatus = 503
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#payment-stepup-dialog input[name="totpCode"]'), '654321')
      mustQuery<HTMLButtonElement>(host, 'dialog#payment-stepup-dialog [data-action="verify-stepup-submit"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-section="channel-honest-banner"]').getAttribute('data-channel-mode')).toBe('B007_UNCONNECTED')
    expect(host.querySelector('[data-section="refund-receipt"]')).toBeNull()
    expect(mustQuery(host, '[data-section="refundable-payments"]').textContent ?? '').toContain('USD 850.00')
  })

  it('⑦ OX02 线下银行水单人工对账确认弹窗：凭证/币种/BigInt 金额/流水号校验与防误触二步确认闭环', async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(
        {
          reconciliation: {
            id: 'f1e2d3c4-b5a6-4789-8012-3456789abcde',
            status: 'RECONCILED',
            reconciledAtIso: '2026-12-16T18:10:00.000Z',
          },
        },
        200,
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
    })

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-reconcile-dialog"]').click()
    })
    await flushUi()

    const dlg = mustQuery<HTMLDialogElement>(host, 'dialog#bank-slip-reconcile-dialog')
    expect(dlg.getAttribute('data-reconcile-step')).toBe('1')

    const serialInput = mustQuery<HTMLInputElement>(dlg, 'input[name="bankSerialNumber"]')
    const currencySelect = mustQuery<HTMLSelectElement>(dlg, 'select[name="receivedCurrency"]')
    const amountInput = mustQuery<HTMLInputElement>(dlg, 'input[name="receivedAmountMajor"]')
    const voucherCheckbox = mustQuery<HTMLInputElement>(dlg, 'input[name="voucherVerified"]')
    const nextStepBtn = mustQuery<HTMLButtonElement>(dlg, '[data-action="reconcile-next-step"]')

    // 1) 币种不符（EUR vs USD）或金额差 1 分（1199.99 vs 1200.00）或未勾选水单凭证 -> 停留在第 1 步，0 请求
    await act(async () => {
      setControlValue(serialInput, 'SWIFT-20261216-883920')
      setControlValue(currencySelect, 'EUR')
      setControlValue(amountInput, '1199.99')
      nextStepBtn.click()
    })
    await flushUi()
    expect(dlg.getAttribute('data-reconcile-step')).toBe('1')
    expect(dlg.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) 修正为精确匹配的 USD + 1200.00 + 合法银行流水号 + 勾选水单原件核验 -> 进入第 2 步防误触二次确认，此时仍 0 请求
    await act(async () => {
      setControlValue(currencySelect, 'USD')
      setControlValue(amountInput, '1200.00')
      setCheckboxValue(voucherCheckbox, true)
    })
    await flushUi()
    await act(async () => {
      nextStepBtn.click()
    })
    await flushUi()

    expect(dlg.getAttribute('data-reconcile-step')).toBe('2')
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 3) 第 2 步未勾选最终不可逆确认框直接点提交 -> role="alert" 拦截，仍 0 请求
    const finalSubmitBtn = mustQuery<HTMLButtonElement>(dlg, '[data-action="confirm-reconcile-submit"]')
    await act(async () => {
      finalSubmitBtn.click()
    })
    await flushUi()
    expect(dlg.querySelector('[role="alert"]')).not.toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 4) 勾选二次确认框后提交 -> 发出唯一 1 次 POST 水单核销请求并渲染脱敏回执
    const finalCheckbox = mustQuery<HTMLInputElement>(dlg, 'input[name="finalReconcileConfirm"]')
    await act(async () => {
      setCheckboxValue(finalCheckbox, true)
    })
    await flushUi()
    await act(async () => {
      finalSubmitBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = mustAt(fetchSpy.mock.calls, 0, 'reconcile fetch call')
    expect(String(url)).toContain('/api/payments/bank-slips/')
    expect(String(url)).toContain('/reconcile')
    expect(init?.method).toBe('POST')

    const receipt = mustQuery<HTMLElement>(host, '[data-section="reconcile-receipt"]')
    expect(receipt.textContent ?? '').toContain('USD 1,200.00')
    expect(receipt.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('⑧ OX03/OT05 收款/提现账户 24 小时冷静期锁定：冷静期内严格阻止创建请求（0 请求），修改账户经 OX01 后立即锁定 24h', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/payments/payout-requests' && init?.method === 'POST') {
        return jsonResponse(
          {
            payoutRequest: {
              id: 'c3d4e5f6-a1b2-4345-8678-90abcdef1234',
              amountMinor: '50000',
              currency: 'USD',
              createdAtIso: FIXED_NOW_ISO,
            },
          },
          201,
        )
      }
      if (url === '/api/payments/payout-account' && init?.method === 'PUT') {
        return jsonResponse(
          {
            payoutAccount: {
              id: '2d3e4f5a-6b7c-4d81-9e92-f3a4b5c6d702',
              label: 'Updated Euro Settlement Account',
              bankName: 'Commerzbank Corporate',
              accountHolder: 'Shenzhen BrightExport Co., Ltd.',
              currency: 'EUR',
              accountLast4: '7741',
              updatedAtIso: FIXED_NOW_ISO,
            },
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
    })

    // 账户 0 距 FIXED_NOW_ISO 仅 2h（剩余 22h 冷静期），账户 1 已满 56h（已解锁）
    const accountCards = host.querySelectorAll<HTMLElement>('[data-payout-account-card]')
    expect(accountCards.length).toBe(2)
    const card0 = mustAt(accountCards, 0, 'payout account card 0')
    const card1 = mustAt(accountCards, 1, 'payout account card 1')
    expect(card0.getAttribute('data-cooldown-locked')).toBe('true')
    expect(card0.querySelector('[data-cooldown-remaining]')?.getAttribute('aria-live')).toBe('polite')
    expect(card0.textContent ?? '').toContain('22')
    expect(card1.getAttribute('data-cooldown-locked')).toBe('false')

    // 1) 打开创建收款/提现请求弹窗并选中处于 24h 冷静期的账户 0 -> 严格阻止提交，0 请求发出！
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-create-payout-request-dialog"]').click()
    })
    await flushUi()

    const createDlg = mustQuery<HTMLDialogElement>(host, 'dialog#create-payment-payout-dialog')
    const accountSelect = mustQuery<HTMLSelectElement>(createDlg, 'select[name="payoutAccountRef"]')
    const quoteRefInput = mustQuery<HTMLInputElement>(createDlg, 'input[name="quoteRef"]')
    const reqAmountInput = mustQuery<HTMLInputElement>(createDlg, 'input[name="requestAmountMajor"]')
    const lockedAccountRef = card0.getAttribute('data-account-ref') ?? ''
    const unlockedAccountRef = card1.getAttribute('data-account-ref') ?? ''

    await act(async () => {
      setControlValue(accountSelect, lockedAccountRef)
      setControlValue(quoteRefInput, 'PI-2026-0301')
      setControlValue(reqAmountInput, '500.00')
    })
    await flushUi()

    expect(createDlg.querySelector('[data-cooldown-guard="locked"]')).not.toBeNull()
    const createSubmitBtn = mustQuery<HTMLButtonElement>(createDlg, '[data-action="submit-payout-request"]')
    await act(async () => {
      createSubmitBtn.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) 切换为已过 24h 冷静期的账户 1 -> 允许提交并发出 POST /api/payments/payout-requests
    await act(async () => {
      setControlValue(accountSelect, unlockedAccountRef)
    })
    await flushUi()
    expect(createDlg.querySelector('[data-cooldown-guard="locked"]')).toBeNull()

    await act(async () => {
      createSubmitBtn.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(mustQuery(host, '[data-section="payout-request-receipt"]').textContent ?? '').toContain('USD 500.00')

    // 3) 修改原已解锁的账户 1（OX03）：必须经 OX01 6 位 TOTP 门禁，更新成功后立即进入 24 小时冷静期锁定！
    const updateBtns = host.querySelectorAll<HTMLButtonElement>('[data-action="open-update-account-dialog"]')
    await act(async () => {
      mustAt(updateBtns, 1, 'update account button 1').click()
    })
    await flushUi()

    const updateDlg = mustQuery<HTMLDialogElement>(host, 'dialog#payout-account-update-dialog')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(updateDlg, 'input[name="bankName"]'), 'Commerzbank Corporate')
      setControlValue(mustQuery<HTMLInputElement>(updateDlg, 'input[name="accountHolder"]'), 'Shenzhen BrightExport Co., Ltd.')
      setControlValue(mustQuery<HTMLSelectElement>(updateDlg, 'select[name="currency"]'), 'EUR')
      setControlValue(mustQuery<HTMLInputElement>(updateDlg, 'input[name="accountLast4"]'), '7741')
      setCheckboxValue(mustQuery<HTMLInputElement>(updateDlg, 'input[name="acknowledgeCooldown"]'), true)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(updateDlg, '[data-action="proceed-account-stepup"]').click()
    })
    await flushUi()

    // 尚未完成 OX01 TOTP，PUT 请求尚未发出
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const accountStepUpDlg = mustQuery<HTMLDialogElement>(host, 'dialog#payment-stepup-dialog')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(accountStepUpDlg, 'input[name="totpCode"]'), '888999')
      mustQuery<HTMLButtonElement>(accountStepUpDlg, '[data-action="verify-stepup-submit"]').click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const updatedCards = host.querySelectorAll<HTMLElement>('[data-payout-account-card]')
    expect(mustAt(updatedCards, 1, 'updated payout account card 1').getAttribute('data-cooldown-locked')).toBe('true')
  })

  it('⑨ 原生 <dialog> Escape 键盘关闭与焦点归还、390px 移动底部弹层双形态无横向溢出', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      viewportMode: 'mobile',
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
    })

    const triggerBtn = mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-refund-dialog"]'), 0, 'open-refund-dialog')
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#payment-refund-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(dialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(dialog.className).toContain('safe-area-inset-bottom')

    // 模拟键盘 Escape 触发原生 <dialog> cancel + close，关闭后焦点回到触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = dialog.dispatchEvent(cancelEv)
      if (notPrevented && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('⑩ 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄漏及全部交互控件 >=44px（min-h-11）', async () => {
    await mountWorkbench({
      locale: 'en',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: LIVE_CONNECTED_FIXTURE,
      verifyTotpCode: (code) => code === '246810',
    })

    // 主界面零中文、零 36 位 UUID
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 打开退款弹窗 -> 进入 OX01 -> 故意触发 RM44 拒绝态检查英文零中文
    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-refund-dialog"]'), 0).click()
    })
    await flushUi()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#payment-refund-dialog input[name="refundAmountMajor"]'), '50.00')
      mustQuery<HTMLButtonElement>(host, 'dialog#payment-refund-dialog [data-action="proceed-refund-stepup"]').click()
    })
    await flushUi()

    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#payment-stepup-dialog input[name="totpCode"]'), '111111')
      mustQuery<HTMLButtonElement>(host, 'dialog#payment-stepup-dialog [data-action="verify-stepup-submit"]').click()
    })
    await flushUi()

    expect(mustQuery(host, 'dialog#payment-stepup-dialog').getAttribute('data-stepup-state')).toBe('RM44')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 全部交互按钮、输入框、下拉框、文本域均具备 min-h-11（>=44px）触控高度保障
    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveControls.length).toBeGreaterThan(8)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.getAttribute('data-action') ?? ''}`).toContain('min-h-11')
    }
  })
})
