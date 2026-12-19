// @vitest-environment happy-dom
// ADM-COST-CAP-DIALOG（UI-OV-11a / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/cost-cap/** 文件完整性、纯领域模型无 'use client'、Tokens v2 零硬编码色值与非语义色板、
//    loading.tsx / 'use client' error.tsx 边界行为、中英双语键集 100% 对称且零内部研发代号泄漏；
// 2. 纯领域模型：BigInt 整数分（minor units）精确运算与 Intl 金额格式化（zh-CN: ¥ / en: CNY，零浮点误差）、
//    1.5× 成本上限阈值精确比对（1.50x 放行、超出 1 分即触发熔断）、36 位原始 UUID 全局脱敏、二次确认校验与状态机流转；
// 3. 路由鉴权（requireSession）、未开通本地演示会话守卫（isUnprovisionedLocalDemoSession -> LocalDemoNotice）、
//    /wallet、/wallet/billing 与 /wallet/transfer 导航入口、外部模型计费与支付网关未接通诚实降级提示；
// 4. 1.5× 成本上限熔断与原生 <dialog> 二次确认（showModal、aria-labelledby、绝无冗余 role="dialog" 或 aria-modal）：
//    未勾选风险确认或调整后上限低于预估成本一律拦截、回调失败不伪造回执、确认后按新上限恢复并展示诚实放行回执；
// 5. 拒绝新上限中止并释放冻结额（状态为 ABORTED_RELEASED 且冻结额回读严格为 0）、一键立即暂停与恢复放行守卫（超 1.5× 暂停后点击恢复仍须经 <dialog> 二次确认，严防绕过）；
// 6. 任务执行前 1.5× 成本上限预检沙箱表单校验与超阈值自动拉起原生 <dialog>；
// 7. 英文（en）全链路（含弹窗打开态与回执态）零中文字符残留、零 36 位 UUID 泄漏与全部交互控件 >=44px（min-h-11）触控目标。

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
const COST_CAP_DIR = resolve(HERE, '../src/app/wallet/cost-cap')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type CostCapJobStatus = 'RUNNING_WITHIN_CAP' | 'BREACHED_PENDING_CONFIRM' | 'PAUSED' | 'RESUMED_AT_NEW_CAP' | 'ABORTED_RELEASED'
type CostCapDecisionAction = 'APPROVE_NEW_CAP' | 'PAUSE_IMMEDIATE' | 'ABORT_RELEASE_HOLD' | 'RESUME_WITHIN_CAP'

interface CostCapJobInput {
  readonly id: string
  readonly title: string
  readonly scopeLabel?: string
  readonly originalBudgetCents: bigint | number
  readonly estimatedCostCents: bigint | number
  readonly frozenHoldCents?: bigint | number
  readonly approvedOverrideCapCents?: bigint | number | null
  readonly status?: CostCapJobStatus
  readonly updatedAt?: string
}

interface NormalizedCostCapJob {
  readonly shortRef: string
  readonly title: string
  readonly scopeLabel: string
  readonly originalBudgetCents: bigint
  readonly cap150Cents: bigint
  readonly estimatedCostCents: bigint
  readonly effectiveCapCents: bigint
  readonly approvedOverrideCapCents: bigint | null
  readonly frozenHoldCents: bigint
  readonly overCap150Cents: bigint
  readonly exceeds150Threshold: boolean
  readonly requiresSecondaryConfirm: boolean
  readonly multiplierLabel: string
  readonly status: CostCapJobStatus
  readonly updatedAt: string
}

interface CostCapActionReceipt {
  readonly receiptRef: string
  readonly jobShortRef: string
  readonly jobTitle: string
  readonly action: CostCapDecisionAction
  readonly resultingStatus: CostCapJobStatus
  readonly originalBudgetCents: bigint
  readonly cap150Cents: bigint
  readonly effectiveCapCents: bigint
  readonly estimatedCostCents: bigint
  readonly frozenHoldCents: bigint
  readonly actedAt: string
  readonly externalBillingConnected: boolean
  readonly settlementHonestyMode: 'UNCONNECTED_NO_CHARGE' | 'PREAUTH_HOLD_ONLY'
}

interface CostCapDecisionCallbackPayload {
  readonly jobShortRef: string
  readonly action: CostCapDecisionAction
  readonly approvedCapCents: bigint
  readonly estimatedCostCents: bigint
}

interface CostCapDecisionCallbackResult {
  readonly receiptRef: string
  readonly actedAt: string
  readonly frozenHoldCents?: bigint | number
}

interface WalletCostCapWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly billingConnected?: boolean
  readonly pspConnected?: boolean
  readonly initialBalanceCents?: bigint | number | null
  readonly jobs?: readonly CostCapJobInput[]
  readonly onDecideCostCap?: (
    payload: CostCapDecisionCallbackPayload,
  ) => CostCapDecisionCallbackResult | undefined | Promise<CostCapDecisionCallbackResult | undefined>
}

interface WalletCostCapWorkbenchModule {
  readonly WalletCostCapWorkbench: ComponentType<WalletCostCapWorkbenchProps>
}

interface WalletCostCapPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletCostCapModelModule {
  readonly MAX_COST_CAP_CENTS: bigint
  readonly COST_CAP_MULTIPLIER_NUM: bigint
  readonly COST_CAP_MULTIPLIER_DEN: bigint
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortJobRef: (rawId: string, prefix?: 'JOB' | 'CAP' | 'RCP' | 'SCP') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly toMinorCentsBigInt: (raw: bigint | number | string) => bigint
  readonly parseYuanToMinorCentsBigInt: (raw: string) => { readonly ok: true; readonly cents: bigint } | { readonly ok: false; readonly code: string }
  readonly formatMinorCents: (cents: bigint | number, locale?: EnabledAdminLocale) => string
  readonly formatMinorCentsToPlainYuan: (cents: bigint | number) => string
  readonly computeCap150Cents: (originalBudgetCents: bigint | number) => bigint
  readonly isExceeding150Cap: (estimatedCostCents: bigint | number, originalBudgetCents: bigint | number) => boolean
  readonly formatCostMultiplier: (estimatedCostCents: bigint | number, originalBudgetCents: bigint | number) => string
  readonly normalizeCostCapJob: (input: CostCapJobInput, options?: { readonly externalBillingConnected?: boolean }) => NormalizedCostCapJob
  readonly validateCapApprovalInput: (params: {
    readonly riskAccepted: boolean
    readonly adjustedCapYuan: string
    readonly estimatedCostCents: bigint
  }) =>
    | { readonly ok: true; readonly approvedCapCents: bigint }
    | { readonly ok: false; readonly errors: Partial<Record<'riskAccepted' | 'adjustedCapYuan', string>> }
  readonly applyCostCapDecision: (
    job: NormalizedCostCapJob,
    decision: {
      readonly action: CostCapDecisionAction
      readonly approvedCapCents?: bigint
      readonly actedAt: string
      readonly receiptRef?: string
      readonly externalBillingConnected: boolean
    },
  ) =>
    | { readonly ok: true; readonly job: NormalizedCostCapJob; readonly receipt: CostCapActionReceipt }
    | { readonly ok: false; readonly reason: 'REQUIRES_SECONDARY_CONFIRM' | 'CAP_BELOW_ESTIMATE' }
}

async function loadCostCapModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(COST_CAP_DIR, fileName))) as T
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

const SYNTHETIC_JOBS: readonly [CostCapJobInput, CostCapJobInput] = [
  {
    id: '4e9a1c20-6b12-4d8e-9a11-77f2049e8821',
    title: '12-Language Full Catalog Translation (batch 8b12d440-1c22-4e98-9a2b-66d011223344)',
    scopeLabel: 'Multilingual Catalog · 240 SKUs',
    originalBudgetCents: 10000n, // ¥ 100.00 -> 1.5x cap = ¥ 150.00 (15000n)
    estimatedCostCents: 18000n, // ¥ 180.00 -> 1.80x (exceeds 1.5x by ¥ 30.00)
    frozenHoldCents: 10000n,
    updatedAt: '2026-12-16 08:15 UTC',
  },
  {
    id: '9c31a2b4-5e6f-4a70-8b91-c2d3e4f5a602',
    title: 'Buyer FAQ Knowledge Base Sync',
    scopeLabel: 'Knowledge Base · 32 Articles',
    originalBudgetCents: 10000n, // ¥ 100.00 -> 1.5x cap = ¥ 150.00 (15000n)
    estimatedCostCents: 15000n, // ¥ 150.00 -> exact 1.50x (within 1.5x cap)
    frozenHoldCents: 15000n,
    updatedAt: '2026-12-16 08:10 UTC',
  },
]

describe('ADM-COST-CAP-DIALOG · 额度 1.5x 成本上限确认弹窗、暂停/恢复与放行回执（UI-OV-11a）', () => {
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

  async function mountWorkbench(props: WalletCostCapWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { WalletCostCapWorkbench } = await loadCostCapModule<WalletCostCapWorkbenchModule>('wallet-cost-cap-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(WalletCostCapWorkbench, props)))
    })
    await flushUi()
  }

  async function mountCostCapPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadCostCapModule<WalletCostCapPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/cost-cap')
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
      'wallet-cost-cap-model.ts',
      'cost-cap-confirm-dialog.tsx',
      'wallet-cost-cap-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(COST_CAP_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(COST_CAP_DIR, 'wallet-cost-cap-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(COST_CAP_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(COST_CAP_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(COST_CAP_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(COST_CAP_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(COST_CAP_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-005|B-007|B-008|B-010|UI-OV-11a|UI-OV-11|UI-OV-01|ADM-COST-CAP-DIALOG|OX10|OXCAP|OXRES|OXSTOP|OX01|FRZ09|A5-\d+|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadCostCapModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadCostCapModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://secret:pass@db.internal/wallet SELECT * FROM job_cost_caps'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM job_cost_caps')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：BigInt 整数分精确计算、1.5× 边界判定、UUID 脱敏、风险确认校验与状态机流转', async () => {
    const model = await loadCostCapModule<WalletCostCapModelModule>('wallet-cost-cap-model.ts')
    expect(model.COST_CAP_MULTIPLIER_NUM).toBe(3n)
    expect(model.COST_CAP_MULTIPLIER_DEN).toBe(2n)

    expect(model.formatMinorCents(0n, 'zh-CN')).toBe('¥ 0.00')
    expect(model.formatMinorCents(1999n, 'zh-CN')).toBe('¥ 19.99')
    expect(model.formatMinorCents(180050n, 'zh-CN')).toBe('¥ 1,800.50')
    expect(model.formatMinorCents(0n, 'en')).toBe('CNY 0.00')
    expect(model.formatMinorCents(180050n, 'en')).toBe('CNY 1,800.50')
    expect(model.formatMinorCentsToPlainYuan(18050n)).toBe('180.50')

    expect(model.parseYuanToMinorCentsBigInt('19.99')).toEqual({ ok: true, cents: 1999n })
    expect(model.parseYuanToMinorCentsBigInt('180.5')).toEqual({ ok: true, cents: 18050n })
    expect(model.parseYuanToMinorCentsBigInt('200')).toEqual({ ok: true, cents: 20000n })
    for (const bad of ['', '   ', '0', '0.00', '-15', '12.345', '1e4', 'abc']) {
      expect(model.parseYuanToMinorCentsBigInt(bad).ok, `应拒绝非法金额: ${bad}`).toBe(false)
    }

    // 1.5x 精确整数分边界：10000n -> 15000n；15000n 未超限，15001n 超限 1 分；奇数分 101n -> 151n（151*2 <= 303，152*2 > 303）
    expect(model.computeCap150Cents(10000n)).toBe(15000n)
    expect(model.isExceeding150Cap(15000n, 10000n)).toBe(false)
    expect(model.isExceeding150Cap(15001n, 10000n)).toBe(true)
    expect(model.computeCap150Cents(101n)).toBe(151n)
    expect(model.isExceeding150Cap(151n, 101n)).toBe(false)
    expect(model.isExceeding150Cap(152n, 101n)).toBe(true)
    expect(model.formatCostMultiplier(15000n, 10000n)).toBe('1.50x')
    expect(model.formatCostMultiplier(18000n, 10000n)).toBe('1.80x')

    const rawUuid = '4e9a1c20-6b12-4d8e-9a11-77f2049e8821'
    expect(model.containsRawUuid(`job ${rawUuid}`)).toBe(true)
    expect(model.containsRawUuid(model.redactRawUuids(`job ${rawUuid}`, 'JOB'))).toBe(false)
    expect(model.containsRawUuid(model.toShortJobRef(rawUuid, 'JOB'))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(rawUuid, rawUuid, 'zh-CN'))).toBe(false)

    // 校验：必须勾选确认风险且新上限 >= 预估成本
    expect(
      model.validateCapApprovalInput({
        riskAccepted: false,
        adjustedCapYuan: '180.00',
        estimatedCostCents: 18000n,
      }).ok,
    ).toBe(false)
    expect(
      model.validateCapApprovalInput({
        riskAccepted: true,
        adjustedCapYuan: '179.99',
        estimatedCostCents: 18000n,
      }).ok,
    ).toBe(false)
    expect(
      model.validateCapApprovalInput({
        riskAccepted: true,
        adjustedCapYuan: '220.00',
        estimatedCostCents: 18000n,
      }),
    ).toEqual({ ok: true, approvedCapCents: 22000n })

    // 状态机流转：超 1.5x 任务拒绝新上限后状态为 ABORTED_RELEASED 且冻结额严格为 0n
    const trippedJob = model.normalizeCostCapJob(SYNTHETIC_JOBS[0], { externalBillingConnected: false })
    expect(trippedJob.status).toBe('BREACHED_PENDING_CONFIRM')
    expect(trippedJob.overCap150Cents).toBe(3000n)
    expect(model.containsRawUuid(trippedJob.title)).toBe(false)

    const aborted = model.applyCostCapDecision(trippedJob, {
      action: 'ABORT_RELEASE_HOLD',
      actedAt: '2026-12-16T09:00:00Z',
      externalBillingConnected: false,
    })
    expect(aborted.ok).toBe(true)
    if (aborted.ok) {
      expect(aborted.job.status).toBe('ABORTED_RELEASED')
      expect(aborted.job.frozenHoldCents).toBe(0n)
      expect(aborted.receipt.frozenHoldCents).toBe(0n)
      expect(aborted.receipt.settlementHonestyMode).toBe('UNCONNECTED_NO_CHARGE')
    }

    // 超 1.5x 任务暂停后直接尝试 RESUME_WITHIN_CAP 必须被状态机拒绝（防止绕过二次确认）
    const paused = model.applyCostCapDecision(trippedJob, {
      action: 'PAUSE_IMMEDIATE',
      actedAt: '2026-12-16T09:01:00Z',
      externalBillingConnected: false,
    })
    expect(paused.ok).toBe(true)
    if (paused.ok) {
      expect(paused.job.status).toBe('PAUSED')
      expect(paused.job.frozenHoldCents).toBe(0n)
      const bypassAttempt = model.applyCostCapDecision(paused.job, {
        action: 'RESUME_WITHIN_CAP',
        actedAt: '2026-12-16T09:02:00Z',
        externalBillingConnected: false,
      })
      expect(bypassAttempt).toEqual({ ok: false, reason: 'REQUIRES_SECONDARY_CONFIRM' })
    }
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 隔离、钱包三级导航与外部计费未接通诚实降级提示', async () => {
    // 1) 未登录重定向拦截
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadCostCapModule<WalletCostCapPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 未开通本地演示会话渲染温和 LocalDemoNotice（无 role="alert"）并保留 /wallet、/wallet/billing、/wallet/transfer 导航
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountCostCapPage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/billing"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/transfer"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(demoMain.innerHTML).not.toMatch(RAW_UUID_RE)

    // 3) 正常登录会话默认未连接实时任务计费源：展示诚实降级提示，KPI 指标为 —，零虚构扣款
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveMain = await mountCostCapPage('zh-CN')
    const billingNotice = mustQuery<HTMLElement>(liveMain, '[data-notice="external-billing-unconnected"]')
    const freeNotice = mustQuery<HTMLElement>(liveMain, '[data-notice="free-core-unaffected"]')
    expect(billingNotice.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()
    expect(freeNotice.textContent).toContain('询盘')

    expect(mustQuery<HTMLElement>(liveMain, '[data-cap-metric="balance"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-cap-metric="frozen-hold"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-cap-metric="tripped-count"]').textContent?.trim()).toBe('—')
    expect(mustQuery<HTMLElement>(liveMain, '[data-cap-metric="active-cap-ceiling"]').textContent?.trim()).toBe('—')
    expect(liveMain.querySelector('[data-empty-state="jobs-unconnected"]')).not.toBeNull()
    expect(liveMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(liveMain.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('④ 1.5× 成本上限熔断与原生 <dialog> 二次确认：未勾选风险或新上限不足拦截、回调失败不伪造回执、确认后放行回执', async () => {
    const onDecideCostCap = vi.fn()
    await mountWorkbench({
      locale: 'zh-CN',
      billingConnected: false,
      pspConnected: false,
      initialBalanceCents: 300000n,
      jobs: SYNTHETIC_JOBS,
      onDecideCostCap,
    })

    // 2 条任务：第 1 条 1.80x 触发熔断拦截（BREACHED_PENDING_CONFIRM），第 2 条 1.50x 正常放行（RUNNING_WITHIN_CAP）
    const cards = host.querySelectorAll<HTMLElement>('article[data-job-card]')
    expect(cards).toHaveLength(2)
    const trippedCard = mustQuery<HTMLElement>(host, 'article[data-job-status="BREACHED_PENDING_CONFIRM"]')
    const normalCard = mustQuery<HTMLElement>(host, 'article[data-job-status="RUNNING_WITHIN_CAP"]')

    expect(trippedCard.querySelector('[data-circuit-breaker-alert][role="alert"]')).not.toBeNull()
    expect(mustQuery<HTMLElement>(trippedCard, '[data-job-field="original-budget"]').textContent).toBe('¥ 100.00')
    expect(mustQuery<HTMLElement>(trippedCard, '[data-job-field="cap-150"]').textContent).toBe('¥ 150.00')
    expect(mustQuery<HTMLElement>(trippedCard, '[data-job-field="estimated-cost"]').textContent).toBe('¥ 180.00')
    expect(mustQuery<HTMLElement>(trippedCard, '[data-job-field="multiplier"]').textContent).toBe('1.80x')
    expect(normalCard.querySelector('[data-circuit-breaker-alert]')).toBeNull()

    // 拉起原生 <dialog> 二次确认弹窗
    const openDialogBtn = mustQuery<HTMLButtonElement>(trippedCard, 'button[data-action="open-cap-dialog"]')
    await act(async () => openDialogBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-cost-cap-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    const labelledBy = dialogEl.getAttribute('aria-labelledby') ?? ''
    expect(labelledBy).not.toBe('')
    expect(dialogEl.querySelector(`#${CSS.escape(labelledBy)}`)).not.toBeNull()
    expect(dialogEl.querySelector('[data-dialog-honesty-notice]')).not.toBeNull()

    const capInput = mustQuery<HTMLInputElement>(dialogEl, 'input[name="adjustedCapYuan"]')
    const riskCheckbox = mustQuery<HTMLInputElement>(dialogEl, 'input[type="checkbox"][name="confirmOverrunRisk"]')
    const confirmBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-approve-cap"]')

    // 1) 未勾选风险确认直接点击放行 -> 拦截，不调回调，不关弹窗
    expect(riskCheckbox.checked).toBe(false)
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(onDecideCostCap).not.toHaveBeenCalled()
    expect(riskCheckbox.getAttribute('aria-invalid')).toBe('true')
    expect(dialogEl.open).toBe(true)
    expect(host.querySelector('[data-section="cost-cap-receipt"]')).toBeNull()

    // 2) 勾选风险确认，但将调整后预算上限改为低于预估成本（160.00 < 180.00） -> 拦截
    await act(async () => riskCheckbox.click())
    await act(async () => {
      setControlValue(capInput, '160.00')
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(onDecideCostCap).not.toHaveBeenCalled()
    expect(capInput.getAttribute('aria-invalid')).toBe('true')
    expect(dialogEl.open).toBe(true)

    // 3) 修正新上限为 220.00，模拟服务端回调失败 -> 保持弹窗开启并报错，绝不伪造放行回执
    onDecideCostCap.mockRejectedValueOnce(new Error('cost-cap endpoint unavailable'))
    await act(async () => {
      setControlValue(capInput, '220.00')
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(onDecideCostCap).toHaveBeenCalledTimes(1)
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.querySelector('[data-cap-submit-error][role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-section="cost-cap-receipt"]')).toBeNull()

    // 4) 服务端返回权威回执 -> 关闭弹窗，状态更新为 RESUMED_AT_NEW_CAP，展示诚实回执（含外部计费未接通无扣款声明）
    onDecideCostCap.mockResolvedValueOnce({
      receiptRef: 'CAP-AUTH-20261216-01',
      actedAt: '2026-12-16T09:15:00Z',
    })
    await act(async () => confirmBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(false)

    const resumedCard = mustQuery<HTMLElement>(host, 'article[data-job-status="RESUMED_AT_NEW_CAP"]')
    expect(mustQuery<HTMLElement>(resumedCard, '[data-job-field="effective-cap"]').textContent).toBe('¥ 220.00')

    const receiptEl = mustQuery<HTMLElement>(host, '[data-section="cost-cap-receipt"]')
    expect(receiptEl.getAttribute('role')).toBe('status')
    expect(receiptEl.textContent).toContain('CAP-AUTH-20261216-01')
    expect(receiptEl.textContent).toContain('2026-12-16T09:15:00Z')
    expect(receiptEl.textContent).toContain('¥ 220.00')
    expect(receiptEl.querySelector('[data-receipt-honesty-badge]')).not.toBeNull()
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
  })

  it('⑤ 拒绝新上限中止释放冻结额（回读为 0）与一键立即暂停/恢复放行状态机（超 1.5× 暂停后恢复仍强制二次确认）', async () => {
    // A. 弹窗内拒绝新上限 -> 任务状态为已中止（ABORTED_RELEASED），冻结额回读严格为 ¥ 0.00
    await mountWorkbench({
      locale: 'zh-CN',
      billingConnected: false,
      pspConnected: false,
      jobs: SYNTHETIC_JOBS,
    })

    const trippedCard = mustQuery<HTMLElement>(host, 'article[data-job-status="BREACHED_PENDING_CONFIRM"]')
    await act(async () => {
      mustQuery<HTMLButtonElement>(trippedCard, 'button[data-action="open-cap-dialog"]').click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-cost-cap-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    const rejectBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="reject-abort-cap"]')
    await act(async () => rejectBtn.click())
    await flushUi()

    expect(dialogEl.open).toBe(false)
    const abortedCard = mustQuery<HTMLElement>(host, 'article[data-job-status="ABORTED_RELEASED"]')
    expect(mustQuery<HTMLElement>(abortedCard, '[data-job-field="frozen-hold"]').textContent).toBe('¥ 0.00')
    const abortReceipt = mustQuery<HTMLElement>(host, '[data-section="cost-cap-receipt"]')
    expect(abortReceipt.textContent).toContain('¥ 0.00')

    // B. 重新挂载：验证一键暂停（PAUSED）与恢复守卫
    await mountWorkbench({
      locale: 'zh-CN',
      billingConnected: false,
      pspConnected: false,
      jobs: SYNTHETIC_JOBS,
    })

    // 1) 超 1.5x 的任务点击一键暂停 -> 进入 PAUSED，冻结额释放为 ¥ 0.00；点击恢复时绝不直接绕过，必须拉起 <dialog>
    const trippedAgain = mustQuery<HTMLElement>(host, 'article[data-job-status="BREACHED_PENDING_CONFIRM"]')
    const trippedRef = trippedAgain.getAttribute('data-job-ref') ?? ''
    await act(async () => {
      mustQuery<HTMLButtonElement>(trippedAgain, 'button[data-action="pause-job"]').click()
    })
    await flushUi()

    const pausedOverCapCard = mustQuery<HTMLElement>(host, `article[data-job-ref="${CSS.escape(trippedRef)}"][data-job-status="PAUSED"]`)
    expect(mustQuery<HTMLElement>(pausedOverCapCard, '[data-job-field="frozen-hold"]').textContent).toBe('¥ 0.00')
    expect(mustQuery<HTMLElement>(host, '[data-section="cost-cap-receipt"]').getAttribute('role')).toBe('status')

    await act(async () => {
      mustQuery<HTMLButtonElement>(pausedOverCapCard, 'button[data-action="resume-job"]').click()
    })
    await flushUi()
    const reopenedDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-cost-cap-confirm-dialog')
    expect(reopenedDialog.open).toBe(true)
    expect(pausedOverCapCard.getAttribute('data-job-status')).toBe('PAUSED')

    await act(async () => {
      mustQuery<HTMLButtonElement>(reopenedDialog, 'button[data-action="cancel-cap-dialog"]').click()
    })
    await flushUi()
    expect(reopenedDialog.open).toBe(false)

    // 2) 未超 1.5x（1.50x 边界内）的任务一键暂停 -> 之后点击恢复可直接恢复至 RUNNING_WITHIN_CAP 并生成诚实回执
    const withinCapCard = mustQuery<HTMLElement>(host, 'article[data-job-status="RUNNING_WITHIN_CAP"]')
    const withinRef = withinCapCard.getAttribute('data-job-ref') ?? ''
    await act(async () => {
      mustQuery<HTMLButtonElement>(withinCapCard, 'button[data-action="pause-job"]').click()
    })
    await flushUi()

    const pausedWithinCard = mustQuery<HTMLElement>(host, `article[data-job-ref="${CSS.escape(withinRef)}"][data-job-status="PAUSED"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(pausedWithinCard, 'button[data-action="resume-job"]').click()
    })
    await flushUi()
    expect(host.querySelector(`article[data-job-ref="${CSS.escape(withinRef)}"][data-job-status="RUNNING_WITHIN_CAP"]`)).not.toBeNull()
  })

  it('⑥ 任务执行前 1.5× 成本上限预检评估表单：非法金额拦截与超 1.5× 自动拉起原生 <dialog>', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
    })

    const form = mustQuery<HTMLFormElement>(host, 'form[data-form="preflight-evaluator"]')
    const titleInput = mustQuery<HTMLInputElement>(form, 'input[name="taskTitle"]')
    const budgetInput = mustQuery<HTMLInputElement>(form, 'input[name="originalBudgetYuan"]')
    const estimateInput = mustQuery<HTMLInputElement>(form, 'input[name="estimatedCostYuan"]')
    const evaluateBtn = mustQuery<HTMLButtonElement>(form, 'button[data-action="evaluate-preflight"]')

    // 非法输入拦截
    await act(async () => {
      setControlValue(titleInput, 'X')
      setControlValue(budgetInput, '0')
      setControlValue(estimateInput, '-20')
    })
    await act(async () => evaluateBtn.click())
    await flushUi()
    expect(budgetInput.getAttribute('aria-invalid')).toBe('true')
    expect(estimateInput.getAttribute('aria-invalid')).toBe('true')

    // 原预算 200.00 元，预估成本 360.00 元（1.80x > 1.5x） -> 自动生成拦截任务并拉起原生 <dialog>
    await act(async () => {
      setControlValue(titleInput, '欧洲四语站点产品说明书批量生成')
      setControlValue(budgetInput, '200.00')
      setControlValue(estimateInput, '360.00')
    })
    await act(async () => evaluateBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-cost-cap-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.textContent).toContain('¥ 200.00')
    expect(dialogEl.textContent).toContain('¥ 300.00')
    expect(dialogEl.textContent).toContain('¥ 360.00')
  })

  it('⑦ 英文（en）全链路（含弹窗与回执）零中文字符残留、零 UUID 泄漏与全部交互控件 >=44px（min-h-11）', async () => {
    const mainEn = await mountCostCapPage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/billing"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()

    await mountWorkbench({
      locale: 'en',
      billingConnected: false,
      pspConnected: false,
      initialBalanceCents: 120000n,
      jobs: SYNTHETIC_JOBS,
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).toContain('CNY 180.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 打开弹窗并在英文态完成一次确认放行，验证弹窗与回执均零中文残留且全部控件满足 min-h-11
    const trippedCard = mustQuery<HTMLElement>(host, 'article[data-job-status="BREACHED_PENDING_CONFIRM"]')
    await act(async () => {
      mustQuery<HTMLButtonElement>(trippedCard, 'button[data-action="open-cap-dialog"]').click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-cost-cap-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(10)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }

    const riskCheckbox = mustQuery<HTMLInputElement>(dialogEl, 'input[type="checkbox"][name="confirmOverrunRisk"]')
    await act(async () => riskCheckbox.click())
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-approve-cap"]').click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    const receiptEn = mustQuery<HTMLElement>(host, '[data-section="cost-cap-receipt"]')
    expect(receiptEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(receiptEn.textContent).toContain('CNY 180.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})
