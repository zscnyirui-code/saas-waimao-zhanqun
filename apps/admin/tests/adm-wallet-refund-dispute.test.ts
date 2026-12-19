// @vitest-environment happy-dom
// ADM-WALLET-REFUND-DISPUTE（UI-OV-06c / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/refund-dispute/** 文件完整性、纯 RSC 模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义色板/零 100vw、loading.tsx / 'use client' error.tsx 边界脱敏与双语字典 100% 递归对称；
// 2. 纯领域模型：BigInt 最小货币单位精确计算（支持多币种小数位 @platform/core）、待到账（pendingArrivalMinor）与冻结额（frozenHoldMinor）
//    严禁计入可用与可退余额（0 < 退款额 <= 可退上限）、36 位 UUID 全量确定性脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话守卫（LocalDemoNotice）、钱包子导航与 GET 500 重试 / 403 无权守卫；
// 4. B-007 支付机构未接入诚实守卫：接口返回 404 / 501 / 503 或 pspConnected: false 时，严格隐藏自动原路退回按钮，
//    诚实展示“支付机构未接入（仅支持账本核对与人工工单）”，绝不伪造已原路退款成功；
// 5. 原路退回未用余额 + OX01 二次验证（StepUpDialog 6 位 TOTP）：超可退上限（含试图退回待到账/冻结额）直接拦截；
//    未通过 OX01 6 位 TOTP 二次验证前（打开弹窗、取消、空码、格式错误码）绝对不发出任何 POST /api/wallet/refunds 请求；
//    验证通过后发出携带 X-Step-Up-Code 的 POST /api/wallet/refunds 并更新可退上限与脱敏回执；
// 6. POST /api/wallet/refunds 运行时返回 401（验证码核验失败）或 503 / pspConnected: false 时诚实拦截降级，绝不扣减余额或伪造退款回执；
// 7. 单笔消耗账单争议（OX13）：仅已结算（SETTLED）消耗流水可发起争议，填写原因分类与说明对接 POST /api/wallet/disputes 并生成脱敏争议工单回执；
// 8. 任务超额授权确认/拒绝（对接 POST /api/wallet/holds/[id]/decision，拒绝后释放冻结额回读为 0 并同步回补可退上限）
//    及 1440 桌面原生 <dialog> + 390 移动底部弹层双形态无障碍验证；
// 9. 英文（en）全链路（含弹层与回执）零中文字符残留、零 36 位 UUID 泄漏与全部交互控件 >=44px（min-h-11）触控目标。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WalletCurrency } from '@platform/core'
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
const REFUND_DISPUTE_DIR = resolve(HERE, '../src/app/wallet/refund-dispute')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type UsageChargeStatus = 'SETTLED' | 'PENDING_HOLD' | 'DISPUTED' | 'REFUNDED'
type OverageHoldStatus = 'PENDING_AUTH' | 'AUTHORIZED' | 'REJECTED_ABORTED'
type OverageDecisionAction = 'AUTHORIZE_OVERAGE' | 'REJECT_RELEASE_HOLD'

interface WalletBalanceSnapshotInput {
  readonly settledBalanceMinor: bigint | number | string
  readonly pendingArrivalMinor?: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly nonRefundableGrantMinor?: bigint | number | string
  readonly currency?: WalletCurrency
}

interface ComputedWalletBalanceBreakdown {
  readonly currency: WalletCurrency
  readonly settledBalanceMinor: bigint
  readonly pendingArrivalMinor: bigint
  readonly frozenHoldMinor: bigint
  readonly nonRefundableGrantMinor: bigint
  readonly availableMinor: bigint
  readonly refundableMinor: bigint
}

interface RefundSourceRouteInput {
  readonly id: string
  readonly channelLabel: string
  readonly maskedAccount: string
  readonly maxRouteRefundableMinor?: bigint | number | string
}

interface NormalizedRefundSourceRoute {
  readonly shortRef: string
  readonly channelLabel: string
  readonly maskedAccount: string
  readonly maxRouteRefundableMinor: bigint | null
}

interface UsageChargeItemInput {
  readonly id: string
  readonly title: string
  readonly moduleLabel?: string
  readonly settledAt: string
  readonly amountMinor: bigint | number | string
  readonly currency?: WalletCurrency
  readonly status?: UsageChargeStatus
}

interface NormalizedUsageChargeItem {
  readonly shortRef: string
  readonly title: string
  readonly moduleLabel: string
  readonly settledAt: string
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly status: UsageChargeStatus
  readonly canDispute: boolean
}

interface OverageHoldItemInput {
  readonly id: string
  readonly taskTitle: string
  readonly scopeLabel?: string
  readonly approvedBudgetMinor: bigint | number | string
  readonly requestedTotalMinor: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly authorizedCeilingMinor?: bigint | number | string | null
  readonly status?: OverageHoldStatus
  readonly updatedAt?: string
  readonly currency?: WalletCurrency
}

interface NormalizedOverageHoldItem {
  readonly shortRef: string
  readonly taskTitle: string
  readonly scopeLabel: string
  readonly approvedBudgetMinor: bigint
  readonly requestedTotalMinor: bigint
  readonly overageDeltaMinor: bigint
  readonly frozenHoldMinor: bigint
  readonly authorizedCeilingMinor: bigint | null
  readonly status: OverageHoldStatus
  readonly updatedAt: string
  readonly currency: WalletCurrency
}

interface WalletRefundDisputeSnapshotInput {
  readonly pspConnected?: boolean
  readonly ledgerConnected?: boolean
  readonly balance?: WalletBalanceSnapshotInput | null
  readonly sourceRoutes?: readonly RefundSourceRouteInput[]
  readonly usageCharges?: readonly UsageChargeItemInput[]
  readonly overageHolds?: readonly OverageHoldItemInput[]
}

interface WalletRefundDisputeWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletRefundDisputeSnapshotInput
}

interface WalletRefundDisputeWorkbenchModule {
  readonly WalletRefundDisputeWorkbench: ComponentType<WalletRefundDisputeWorkbenchProps>
}

interface WalletRefundDisputePageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletRefundDisputeModelModule {
  readonly MAX_REFUND_MINOR_UNITS: bigint
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'RFD' | 'DSP' | 'HLD' | 'CHG' | 'SRC' | 'RCP' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeWalletCurrency: (raw?: string) => WalletCurrency
  readonly toMinorUnitsBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: WalletCurrency,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: string }
  readonly formatMinorAmount: (minor: bigint | number, locale?: EnabledAdminLocale, currency?: WalletCurrency) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number, currency?: WalletCurrency) => string
  readonly computeWalletBalanceBreakdown: (input: WalletBalanceSnapshotInput) => ComputedWalletBalanceBreakdown
  readonly normalizeRefundSourceRoute: (input: RefundSourceRouteInput) => NormalizedRefundSourceRoute
  readonly normalizeUsageChargeItem: (input: UsageChargeItemInput, fallbackCurrency?: WalletCurrency) => NormalizedUsageChargeItem
  readonly normalizeOverageHoldItem: (input: OverageHoldItemInput, fallbackCurrency?: WalletCurrency) => NormalizedOverageHoldItem
  readonly validateRefundRequestInput: (params: {
    readonly pspConnected: boolean
    readonly amountMajor: string
    readonly currency?: WalletCurrency
    readonly refundableMinor: bigint
    readonly selectedRoute: NormalizedRefundSourceRoute | null
    readonly reasonCode: string
    readonly note?: string
  }) =>
    | {
        readonly ok: true
        readonly amountMinor: bigint
        readonly effectiveCapMinor: bigint
        readonly sourceRouteRef: string
        readonly reasonCode: string
        readonly cleanNote: string
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly validateDisputeRequestInput: (params: {
    readonly targetCharge: NormalizedUsageChargeItem | null
    readonly category: string
    readonly detail: string
  }) =>
    | { readonly ok: true; readonly chargeShortRef: string; readonly category: string; readonly cleanDetail: string }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly validateOverageAuthInput: (params: {
    readonly riskAccepted: boolean
    readonly authorizedCapMajor: string
    readonly requestedTotalMinor: bigint
    readonly currency?: WalletCurrency
  }) => { readonly ok: true; readonly authorizedCapMinor: bigint } | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly applyApprovedRefundToBalance: (balance: ComputedWalletBalanceBreakdown, refundedMinor: bigint) => ComputedWalletBalanceBreakdown
  readonly applyOverageDecisionToState: (params: {
    readonly hold: NormalizedOverageHoldItem
    readonly balance: ComputedWalletBalanceBreakdown | null
    readonly action: OverageDecisionAction
    readonly authorizedCapMinor?: bigint
    readonly actedAt: string
    readonly receiptRef?: string
    readonly pspConnected: boolean
  }) => {
    readonly ok: true
    readonly hold: NormalizedOverageHoldItem
    readonly balance: ComputedWalletBalanceBreakdown | null
    readonly receipt: {
      readonly receiptRef: string
      readonly holdShortRef: string
      readonly action: OverageDecisionAction
      readonly resultingStatus: OverageHoldStatus
      readonly authorizedCapMinor: bigint
      readonly frozenHoldMinor: bigint
      readonly actedAt: string
    }
  }
}

async function loadRefundDisputeModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(REFUND_DISPUTE_DIR, fileName))) as T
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

const CONNECTED_FIXTURE: WalletRefundDisputeSnapshotInput = {
  pspConnected: true,
  ledgerConnected: true,
  balance: {
    settledBalanceMinor: 120000n, // ¥ 1,200.00 已入账
    pendingArrivalMinor: 80000n, // ¥ 800.00 待到账（严禁计入可退余额！）
    frozenHoldMinor: 20000n, // ¥ 200.00 冻结额（严禁计入可退余额！）
    nonRefundableGrantMinor: 0n,
    currency: 'CNY',
  },
  sourceRoutes: [
    {
      id: '3f8a92c1-4d5e-4a12-9b88-112233445566',
      channelLabel: 'Corporate Card Return Channel',
      maskedAccount: '**** 4821',
      maxRouteRefundableMinor: 150000n,
    },
  ],
  usageCharges: [
    {
      id: '7a1b2c3d-4e5f-4a60-8b71-c2d3e4f5a601',
      title: 'Catalog 8-Locale Product Copy Generation (batch 9b12d440-1c22-4e98-9a2b-66d011223344)',
      moduleLabel: 'AI Localization',
      settledAt: '2026-12-16 07:45 UTC',
      amountMinor: 6850n,
      currency: 'CNY',
      status: 'SETTLED',
    },
    {
      id: '8b2c3d4e-5f60-4b71-9c82-d3e4f5a6b702',
      title: 'In-flight Video Storyboard Pre-hold',
      moduleLabel: 'Media Studio',
      settledAt: '2026-12-16 08:10 UTC',
      amountMinor: 20000n,
      currency: 'CNY',
      status: 'PENDING_HOLD',
    },
  ],
  overageHolds: [
    {
      id: '1c2d3e4f-5a6b-4c70-8d81-e2f3a4b5c601',
      taskTitle: 'DE/FR/ES Technical Datasheet Translation (job 5e6f7a8b-1234-4567-89ab-cdef01234567)',
      scopeLabel: '180 Industrial SKUs',
      approvedBudgetMinor: 10000n, // ¥ 100.00
      requestedTotalMinor: 16500n, // ¥ 165.00 (+¥ 65.00 overage)
      frozenHoldMinor: 10000n, // ¥ 100.00
      status: 'PENDING_AUTH',
      updatedAt: '2026-12-16 08:20 UTC',
      currency: 'CNY',
    },
    {
      id: '2d3e4f5a-6b7c-4d81-9e92-f3a4b5c6d702',
      taskTitle: 'Buyer Inquiry Auto-Summary Batch',
      scopeLabel: '95 Threads',
      approvedBudgetMinor: 10000n,
      requestedTotalMinor: 14000n,
      frozenHoldMinor: 10000n,
      status: 'PENDING_AUTH',
      updatedAt: '2026-12-16 08:25 UTC',
      currency: 'CNY',
    },
  ],
}

describe('ADM-WALLET-REFUND-DISPUTE · 原路退回未用余额、单笔账单争议、超额授权与二次验证工作台（UI-OV-06c）', () => {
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

  async function mountWorkbench(props: WalletRefundDisputeWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { WalletRefundDisputeWorkbench } = await loadRefundDisputeModule<WalletRefundDisputeWorkbenchModule>('wallet-refund-dispute-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(WalletRefundDisputeWorkbench, props)))
    })
    await flushUi()
  }

  async function mountRefundDisputePage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadRefundDisputeModule<WalletRefundDisputePageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/refund-dispute')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值/零 100vw、双语对称零内部代号与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-refund-dispute-model.ts',
      'refund-dispute-overlay.tsx',
      'wallet-refund-dispute-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(REFUND_DISPUTE_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(REFUND_DISPUTE_DIR, 'wallet-refund-dispute-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(REFUND_DISPUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(REFUND_DISPUTE_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(REFUND_DISPUTE_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、100vw、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b100vw\b|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(REFUND_DISPUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(REFUND_DISPUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-005|B-007|B-008|B-010|UI-OV-06c|UI-OV-06|UI-OV-05|UI-OV-01|ADM-WALLET-REFUND-DISPUTE|OX01|OX13|F06W|RM18|RM20|A5-\d+|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadRefundDisputeModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadRefundDisputeModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://wallet_user:secret@db.internal:5432/prod SELECT * FROM wallet_refunds'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM wallet_refunds')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：BigInt 最小货币单位精确计算、待到账与冻结额严禁计入可退余额、多币种解析与 36 位 UUID 全量脱敏', async () => {
    const model = await loadRefundDisputeModule<WalletRefundDisputeModelModule>('wallet-refund-dispute-model.ts')

    // BigInt 金额格式化与解析（含 2 位小数 CNY/USD 与 0 位小数 VND）
    expect(model.formatMinorAmount(0n, 'zh-CN', 'CNY')).toBe('¥ 0.00')
    expect(model.formatMinorAmount(120050n, 'zh-CN', 'CNY')).toBe('¥ 1,200.50')
    expect(model.formatMinorAmount(120050n, 'en', 'CNY')).toBe('CNY 1,200.50')
    expect(model.formatMinorAmount(9995n, 'en', 'USD')).toBe('USD 99.95')
    expect(model.formatMinorAmount(150000n, 'en', 'VND')).toBe('VND 150,000')
    expect(model.formatMinorToPlainMajor(60025n, 'CNY')).toBe('600.25')
    expect(model.formatMinorToPlainMajor(150000n, 'VND')).toBe('150000')

    expect(model.parseMajorToMinorBigInt('600.25', 'CNY')).toEqual({ ok: true, minor: 60025n })
    expect(model.parseMajorToMinorBigInt('150000', 'VND')).toEqual({ ok: true, minor: 150000n })
    for (const bad of ['', '   ', '0', '0.00', '-12.00', '10.123', '1e3', 'abc']) {
      expect(model.parseMajorToMinorBigInt(bad, 'CNY').ok, `CNY 应拒绝非法金额: ${bad}`).toBe(false)
    }
    expect(model.parseMajorToMinorBigInt('150.5', 'VND').ok).toBe(false)

    // 核心红线：待到账（pendingArrivalMinor）与冻结额（frozenHoldMinor）绝对不计入可用与可退余额！
    const baseBreakdown = model.computeWalletBalanceBreakdown({
      settledBalanceMinor: 100000n, // ¥ 1,000.00 已入账
      pendingArrivalMinor: 500000n, // ¥ 5,000.00 待到账
      frozenHoldMinor: 30000n, // ¥ 300.00 冻结额
      nonRefundableGrantMinor: 10000n, // ¥ 100.00 不可退赠送额
      currency: 'CNY',
    })
    expect(baseBreakdown.availableMinor).toBe(70000n) // 仅 1000.00 - 300.00 = 700.00
    expect(baseBreakdown.refundableMinor).toBe(60000n) // 仅 700.00 - 100.00 = 600.00（待到账 5000.00 分文不计入！）

    const hugePendingBreakdown = model.computeWalletBalanceBreakdown({
      settledBalanceMinor: 100000n,
      pendingArrivalMinor: 999999900n, // 待到账暴增至近千万元
      frozenHoldMinor: 30000n,
      nonRefundableGrantMinor: 10000n,
      currency: 'CNY',
    })
    expect(hugePendingBreakdown.availableMinor).toBe(70000n)
    expect(hugePendingBreakdown.refundableMinor).toBe(60000n)

    const route = model.normalizeRefundSourceRoute({
      id: '3f8a92c1-4d5e-4a12-9b88-112233445566',
      channelLabel: 'Stripe Card',
      maskedAccount: '**** 4821',
      maxRouteRefundableMinor: 100000n,
    })
    expect(model.containsRawUuid(route.shortRef)).toBe(false)

    // 退款校验：0 < 金额 <= 可退上限（600.00 放行，600.01 超 1 分即拒绝，pspConnected=false 直接拒绝）
    expect(
      model.validateRefundRequestInput({
        pspConnected: false,
        amountMajor: '100.00',
        currency: 'CNY',
        refundableMinor: 60000n,
        selectedRoute: route,
        reasonCode: 'UNUSED_PROJECT_BALANCE',
      }).ok,
    ).toBe(false)
    expect(
      model.validateRefundRequestInput({
        pspConnected: true,
        amountMajor: '600.01',
        currency: 'CNY',
        refundableMinor: 60000n,
        selectedRoute: route,
        reasonCode: 'UNUSED_PROJECT_BALANCE',
      }),
    ).toMatchObject({ ok: false, errors: { amount: 'AMOUNT_EXCEEDS_REFUNDABLE_CAP' } })
    expect(
      model.validateRefundRequestInput({
        pspConnected: true,
        amountMajor: '600.00',
        currency: 'CNY',
        refundableMinor: 60000n,
        selectedRoute: route,
        reasonCode: 'UNUSED_PROJECT_BALANCE',
        note: 'Order 4e9a1c20-6b12-4d8e-9a11-77f2049e8821 unused balance',
      }),
    ).toMatchObject({
      ok: true,
      amountMinor: 60000n,
      effectiveCapMinor: 60000n,
    })

    // UUID 全量脱敏
    const sampleUuid = '4e9a1c20-6b12-4d8e-9a11-77f2049e8821'
    expect(model.containsRawUuid(sampleUuid)).toBe(true)
    expect(model.containsRawUuid(model.redactRawUuids(`ref=${sampleUuid}`, 'REF'))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(sampleUuid, sampleUuid, 'zh-CN'))).toBe(false)
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 守卫、钱包导航以及 GET 500 重试恢复与 403 无权守卫', async () => {
    // 1) 未登录重定向
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadRefundDisputeModule<WalletRefundDisputePageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 未开通本地演示会话渲染温和 LocalDemoNotice（无 role="alert"）并保留钱包导航
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountRefundDisputePage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/billing"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/cost-cap"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/transfer"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)

    // 3) GET /api/wallet/refund-dispute 先 500 后重试恢复，以及 403 无权态
    let attempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        attempt += 1
        if (attempt === 1) return jsonResponse({ error: 'internal_error' }, 500)
        if (attempt === 2) return jsonResponse(CONNECTED_FIXTURE, 200)
        return jsonResponse({ error: 'forbidden' }, 403)
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-slot="wallet-load-error"][role="alert"]')).not.toBeNull()
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="retry-load"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    await flushUi()
    expect(host.querySelector('[data-slot="wallet-load-error"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 1,000.00')

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-workbench-state="forbidden"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-refund-overlay"]')).toBeNull()
  })

  it('④ B-007 支付机构未接入诚实守卫：404 / 501 / 503 与 pspConnected: false 时隐藏自动原路退回按钮并诚实说明', async () => {
    for (const unconnectedStatus of [404, 501, 503]) {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: unconnectedStatus })))
      await mountWorkbench({ locale: 'zh-CN', autoFetch: true })

      const notice = mustQuery<HTMLElement>(host, '[data-notice="psp-unconnected"]')
      expect(notice.textContent).toContain('支付机构未接入（仅支持账本核对与人工工单）')
      expect(host.querySelector('button[data-action="open-refund-overlay"]')).toBeNull()
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="settled-balance"]').textContent?.trim()).toBe('—')
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent?.trim()).toBe('—')
    }

    // 账本已连接但支付机构 pspConnected: false 时：可核对账本金额与流水，但自动原路退回按钮依然严格隐藏！
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          ...CONNECTED_FIXTURE,
          pspConnected: false,
          ledgerConnected: true,
        }),
      ),
    )
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    const notice = mustQuery<HTMLElement>(host, '[data-notice="psp-unconnected"]')
    expect(notice.textContent).toContain('支付机构未接入（仅支持账本核对与人工工单）')
    expect(host.querySelector('button[data-action="open-refund-overlay"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="settled-balance"]').textContent).toBe('¥ 1,200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-arrival"]').textContent).toBe('¥ 800.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 1,000.00')
  })

  it('⑤ 原路退回未用余额 + OX01 二次验证（StepUpDialog）：待到账不计入可退上限，未通过 6 位 TOTP 再验证绝不发 POST /api/wallet/refunds', async () => {
    const refundCalls: Array<{ stepUpHeader: string | null; body: Record<string, unknown> }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.endsWith('/api/wallet/refunds')) {
          const headers = new Headers(init?.headers)
          const rawBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          refundCalls.push({
            stepUpHeader: headers.get('X-Step-Up-Code'),
            body: rawBody,
          })
          return jsonResponse(
            {
              refundId: '99887766-5544-4332-8110-aabbccddeeff',
              status: 'SUBMITTED_TO_PSP',
              amountMinor: '60000',
              submittedAt: '2026-12-16T10:00:00Z',
              pspConnected: true,
            },
            201,
          )
        }
        return jsonResponse(CONNECTED_FIXTURE)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    // 已入账 1200.00、待到账 800.00、冻结 200.00 -> 可退上限严格为 ¥ 1,000.00（待到账与冻结额分文不计入！）
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="settled-balance"]').textContent).toBe('¥ 1,200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-arrival"]').textContent).toBe('¥ 800.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="frozen-hold"]').textContent).toBe('¥ 200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 1,000.00')

    // 1) 打开原路退款原生 <dialog> -> 尚未发出任何 POST
    const openRefundBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-refund-overlay"]')
    await act(async () => openRefundBtn.click())
    await flushUi()

    const refundDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-refund-overlay')
    expect(refundDialog.open).toBe(true)
    expect(refundDialog.hasAttribute('role')).toBe(false)
    expect(refundDialog.hasAttribute('aria-modal')).toBe(false)
    expect(refundCalls).toHaveLength(0)

    // 2) 试图连同待到账金额一并退回（输入 1500.00 > 可退上限 1000.00） -> 表单行内报错拦截，绝不进入 StepUpDialog，零 POST
    const amountInput = mustQuery<HTMLInputElement>(refundDialog, 'input[name="refundAmountMajor"]')
    const proceedStepUpBtn = mustQuery<HTMLButtonElement>(refundDialog, 'button[data-action="proceed-refund-stepup"]')
    await act(async () => {
      setControlValue(amountInput, '1500.00')
    })
    await act(async () => proceedStepUpBtn.click())
    await flushUi()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(refundDialog.open).toBe(true)
    expect(host.querySelector('input[name="totpCode"]')).toBeNull()
    expect(refundCalls).toHaveLength(0)

    // 3) 输入合法可退金额 600.00 点击下一步 -> 关闭表单弹窗并拉起 OX01 StepUpDialog，此时尚未验证，依然零 POST！
    await act(async () => {
      setControlValue(amountInput, '600.00')
    })
    await act(async () => proceedStepUpBtn.click())
    await flushUi()
    expect(refundDialog.open).toBe(false)
    expect(refundCalls).toHaveLength(0)

    const stepUpDlg1 = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    const cancelStepUpBtn = Array.from(stepUpDlg1.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.type === 'button')
    expect(cancelStepUpBtn).toBeDefined()

    // 4) 在 StepUpDialog 中点击取消 -> 关闭二次验证，依然零 POST！
    await act(async () => cancelStepUpBtn?.click())
    await flushUi()
    expect(refundCalls).toHaveLength(0)

    // 5) 重新拉起并提交非法 TOTP（空码、5 位码、含字母码） -> StepUpDialog 内 role="alert" 拦截，依然零 POST！
    await act(async () => openRefundBtn.click())
    await flushUi()
    const amountInput2 = mustQuery<HTMLInputElement>(host, 'dialog#wallet-refund-overlay input[name="refundAmountMajor"]')
    await act(async () => {
      setControlValue(amountInput2, '600.00')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'dialog#wallet-refund-overlay button[data-action="proceed-refund-stepup"]').click()
    })
    await flushUi()

    const stepUpDlg2 = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    const totpInput = mustQuery<HTMLInputElement>(stepUpDlg2, 'input[name="totpCode"]')
    const stepUpForm = mustQuery<HTMLFormElement>(stepUpDlg2, 'form')

    for (const invalidCode of ['', '12345', '12a456']) {
      await act(async () => {
        setControlValue(totpInput, invalidCode)
        stepUpForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()
      expect(stepUpDlg2.querySelector('[role="alert"]')).not.toBeNull()
      expect(refundCalls).toHaveLength(0)
    }

    // 6) 输入合法 6 位 TOTP '654321' 提交 -> 发出唯一 1 次 POST /api/wallet/refunds，更新可退上限并渲染脱敏回执！
    await act(async () => {
      setControlValue(totpInput, '654321')
      stepUpForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(refundCalls).toHaveLength(1)
    expect(refundCalls[0]?.stepUpHeader).toBe('654321')
    expect(refundCalls[0]?.body.amountMinor).toBe('60000')
    expect(refundCalls[0]?.body.totpCode).toBe('654321')

    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="settled-balance"]').textContent).toBe('¥ 600.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-arrival"]').textContent).toBe('¥ 800.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 400.00')

    const receipt = mustQuery<HTMLElement>(host, '[data-section="refund-receipt"]')
    expect(receipt.getAttribute('role')).toBe('status')
    expect(receipt.textContent).toContain('¥ 600.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ POST /api/wallet/refunds 返回 401（TOTP 服务端拒收）或 503（B-007 网关未接通）时：诚实报错降级，绝不扣减余额或伪造退款成功', async () => {
    let responseMode: 'unauthorized' | 'psp_unconnected' = 'unauthorized'
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        if (responseMode === 'unauthorized') {
          return jsonResponse({ error: 'step_up_invalid' }, 401)
        }
        return jsonResponse({ error: 'psp_not_configured', pspConnected: false }, 503)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    // A. 401 TOTP 服务端拒收 -> 展示错误告警，不扣减可退余额，不生成成功回执
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-refund-overlay"]').click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#wallet-refund-overlay input[name="refundAmountMajor"]'), '300.00')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'dialog#wallet-refund-overlay button[data-action="proceed-refund-stepup"]').click()
    })
    await flushUi()
    const stepUp1 = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(stepUp1, 'input[name="totpCode"]'), '111222')
      mustQuery<HTMLFormElement>(stepUp1, 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-section="refund-receipt"]')).toBeNull()
    expect(host.querySelector('[data-refund-submit-error][role="alert"]')).not.toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 1,000.00')

    // B. 503 B-007 支付机构未接入 -> 立即转入诚实未接入守卫态，隐藏原路退回按钮，展示“支付机构未接入（仅支持账本核对与人工工单）”，绝不伪造已退款
    responseMode = 'psp_unconnected'
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-refund-overlay"]').click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#wallet-refund-overlay input[name="refundAmountMajor"]'), '300.00')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'dialog#wallet-refund-overlay button[data-action="proceed-refund-stepup"]').click()
    })
    await flushUi()
    const stepUp2 = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(stepUp2, 'input[name="totpCode"]'), '333444')
      mustQuery<HTMLFormElement>(stepUp2, 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-section="refund-receipt"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-refund-overlay"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-notice="psp-unconnected"]').textContent).toContain('支付机构未接入（仅支持账本核对与人工工单）')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="refundable-cap"]').textContent).toBe('¥ 1,000.00')
  })

  it('⑦ 单笔消耗账单争议（OX13）：仅已结算流水可发起争议，校验分类与说明后对接 POST /api/wallet/disputes 并生成脱敏回执', async () => {
    const disputeCalls: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.endsWith('/api/wallet/disputes')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          disputeCalls.push(body)
          return jsonResponse(
            {
              disputeId: 'aa11bb22-cc33-4dd4-8ee5-ff6677889900',
              submittedAt: '2026-12-16T10:15:00Z',
              status: 'OPEN',
            },
            201,
          )
        }
        return new Response(null, { status: 404 })
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    // PENDING_HOLD 冻结中流水不得暴露可用争议发起按钮；仅 SETTLED 已结算流水可点击发起争议
    const pendingRows = host.querySelectorAll('[data-charge-status="PENDING_HOLD"] button[data-action="open-dispute-overlay"]')
    expect(pendingRows).toHaveLength(0)

    const openDisputeBtn = mustQuery<HTMLButtonElement>(host, '[data-charge-status="SETTLED"] button[data-action="open-dispute-overlay"]')
    await act(async () => openDisputeBtn.click())
    await flushUi()

    const disputeDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-dispute-overlay')
    expect(disputeDialog.open).toBe(true)
    expect(disputeDialog.hasAttribute('role')).toBe(false)
    expect(disputeDialog.hasAttribute('aria-modal')).toBe(false)

    const categorySelect = mustQuery<HTMLSelectElement>(disputeDialog, 'select[name="disputeCategory"]')
    const detailTextarea = mustQuery<HTMLTextAreaElement>(disputeDialog, 'textarea[name="disputeDetail"]')
    const submitDisputeBtn = mustQuery<HTMLButtonElement>(disputeDialog, 'button[data-action="submit-dispute"]')

    // 说明过短（< 8 字符）直接拦截，零 POST
    await act(async () => {
      setControlValue(detailTextarea, '太贵了')
    })
    await act(async () => submitDisputeBtn.click())
    await flushUi()
    expect(detailTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(disputeCalls).toHaveLength(0)

    // 填写原因分类与详实说明提交 -> 触发 POST /api/wallet/disputes，流水更新为 DISPUTED，展示脱敏回执
    await act(async () => {
      setControlValue(categorySelect, 'FAILED_JOB_BILLED')
      setControlValue(detailTextarea, '目录批量翻译任务在中途超时失败，但账单仍结算扣除了 68.50 元。')
    })
    await act(async () => submitDisputeBtn.click())
    await flushUi()

    expect(disputeCalls).toHaveLength(1)
    expect(disputeCalls[0]?.category).toBe('FAILED_JOB_BILLED')
    expect(disputeDialog.open).toBe(false)

    const disputeReceipt = mustQuery<HTMLElement>(host, '[data-section="dispute-receipt"]')
    expect(disputeReceipt.getAttribute('role')).toBe('status')
    expect(host.querySelectorAll('[data-charge-status="DISPUTED"]').length).toBeGreaterThanOrEqual(1)
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑧ 任务超额授权确认/拒绝与 1440 桌面原生 <dialog> + 390 移动底部弹层双形态闭环（拒绝后释放冻结额回补可退上限）', async () => {
    const holdDecisionCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.includes('/api/wallet/holds/')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          holdDecisionCalls.push({ url, body })
          return jsonResponse(
            {
              receiptRef: 'RCP-HLD-20261216',
              actedAt: '2026-12-16T10:30:00Z',
            },
            200,
          )
        }
        return new Response(null, { status: 404 })
      }),
    )

    // 先以 390 移动底部弹层形态挂载（验证双形态 bottom-sheet 手柄与无障碍语义）
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'mobile',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    const holdCards = host.querySelectorAll<HTMLElement>('article[data-overage-card][data-overage-status="PENDING_AUTH"]')
    expect(holdCards).toHaveLength(2)
    const firstHoldCard = holdCards[0]
    if (!firstHoldCard) throw new Error('Expected first pending overage card')

    // 第 1 笔超额任务：打开移动底部弹层，未勾选风险声明拦截，勾选后确认超额授权
    await act(async () => {
      mustQuery<HTMLButtonElement>(firstHoldCard, 'button[data-action="open-overage-overlay"]').click()
    })
    await flushUi()

    const overageDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-overage-overlay')
    expect(overageDialog.open).toBe(true)
    expect(overageDialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(overageDialog.querySelector('[data-bottom-sheet-handle][aria-hidden="true"]')).not.toBeNull()
    expect(overageDialog.hasAttribute('role')).toBe(false)
    expect(overageDialog.hasAttribute('aria-modal')).toBe(false)

    const riskCheckbox = mustQuery<HTMLInputElement>(overageDialog, 'input[type="checkbox"][name="confirmOverageRisk"]')
    const confirmOverageBtn = mustQuery<HTMLButtonElement>(overageDialog, 'button[data-action="confirm-overage"]')

    await act(async () => confirmOverageBtn.click())
    await flushUi()
    expect(riskCheckbox.getAttribute('aria-invalid')).toBe('true')
    expect(holdDecisionCalls).toHaveLength(0)

    await act(async () => riskCheckbox.click())
    await act(async () => confirmOverageBtn.click())
    await flushUi()

    expect(holdDecisionCalls).toHaveLength(1)
    expect(holdDecisionCalls[0]?.body.action).toBe('AUTHORIZE_OVERAGE')
    expect(overageDialog.open).toBe(false)
    expect(host.querySelector('article[data-overage-status="AUTHORIZED"]')).not.toBeNull()

    // 第 2 笔超额任务（原冻结 ¥ 100.00）：拒绝超额授权 -> 状态变为 REJECTED_ABORTED，该笔冻结额归零，释放冻结额回补可退上限！
    const remainingPendingCard = mustQuery<HTMLElement>(host, 'article[data-overage-card][data-overage-status="PENDING_AUTH"]')
    await act(async () => {
      mustQuery<HTMLButtonElement>(remainingPendingCard, 'button[data-action="open-overage-overlay"]').click()
    })
    await flushUi()

    const overageDialog2 = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-overage-overlay')
    const rejectOverageBtn = mustQuery<HTMLButtonElement>(overageDialog2, 'button[data-action="reject-overage"]')
    await act(async () => rejectOverageBtn.click())
    await flushUi()

    expect(holdDecisionCalls).toHaveLength(2)
    expect(holdDecisionCalls[1]?.body.action).toBe('REJECT_RELEASE_HOLD')
    const rejectedCard = mustQuery<HTMLElement>(host, 'article[data-overage-status="REJECTED_ABORTED"]')
    expect(mustQuery<HTMLElement>(rejectedCard, '[data-overage-field="frozen-hold"]').textContent).toBe('¥ 0.00')
    expect(mustQuery<HTMLElement>(host, '[data-section="overage-receipt"]').getAttribute('role')).toBe('status')
  })

  it('⑨ 英文（en）全链路（含桌面 1440 原生 <dialog> 与回执）零中文字符残留、零 UUID 泄漏与全部交互控件 >=44px（min-h-11）', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CONNECTED_FIXTURE)))

    const mainEn = await mountRefundDisputePage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/billing"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/cost-cap"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()

    await mountWorkbench({
      locale: 'en',
      viewportMode: 'desktop',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).toContain('CNY 1,000.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 打开桌面 1440 形态原路退款弹窗，检查无中文残留及全工作台交互控件均满足 min-h-11
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-refund-overlay"]').click()
    })
    await flushUi()

    const refundDialogEn = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-refund-overlay')
    expect(refundDialogEn.open).toBe(true)
    expect(refundDialogEn.getAttribute('data-overlay-mode')).toBe('desktop')
    expect(refundDialogEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(10)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }
  })
})
