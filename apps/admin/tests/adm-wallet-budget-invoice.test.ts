// @vitest-environment happy-dom
// ADM-WALLET-BUDGET-INVOICE（UI-OV-06b / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/budget-invoice/** 文件完整性、纯 RSC 模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义色板/零 100vw、loading.tsx / 'use client' error.tsx 边界脱敏与双语字典 100% 递归对称（且符合 ux-hygiene-guard）；
// 2. 纯领域模型：无损 BigInt 最小货币单位与 micros 单价校验格式化（对齐 @platform/core money.ts 语义）、月度预算与零/低余额提醒判定、
//    自动充值阈值（单次补足额 > 0、月度熔断上限 >= 单次补足额、支付机构未接入拦截）、开票抬头与邮箱校验、价目表 30 天通知期计算与 36 位 UUID 脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话守卫（LocalDemoNotice）、GET /api/wallet/budget-invoice 加载骨架态、空价目表态、500 错误可重试态及 404/501 未接入诚实态；
// 4. 月度预算表单无损 BigInt 校验保存（PUT /api/wallet/budget）及零余额/低余额 Toast + 界面横幅 + 站内信通知三端联动展示；
// 5. 自动充值阈值（PUT /api/wallet/auto-topup）及支付机构未接入诚实守卫（pspConnected === false 时禁用自动充值开关与保存并说明“支付机构未接入”，
//    但月度预算表单与税务开票抬头表单依然正常开放可保存！）以及 viewer / 403 只读角色拦截；
// 6. 税务开票抬头表单必填与邮箱格式校验保存回执（PUT /api/wallet/invoices/profile）及版本化按量计费价目表（当前生效版本 + 提前 30 天通知即将生效版本与单价单位明细）；
// 7. 原生 <dialog>（showModal()、aria-labelledby，零冗余 role="dialog" / aria-modal）1440 桌面居中弹窗 + 390 移动底部弹层双形态、
//    Escape 关闭与焦点回退、英文（en）全链路零中文残留、零 36 位 UUID 泄漏及全交互控件 >=44px（min-h-11）。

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
import { ToastProvider } from '@/components/ui/toast-viewport'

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
const BUDGET_INVOICE_DIR = resolve(HERE, '../src/app/wallet/budget-invoice')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type WalletActorRole = 'owner' | 'admin' | 'finance' | 'editor' | 'viewer'
type BudgetInvoiceDialogMode = 'budget' | 'auto_topup' | 'invoice' | 'rates'
type RateVersionStatus = 'active' | 'upcoming'
type RateItemCategory = 'model' | 'third_party'
type RateChangeKind = 'unchanged' | 'increase_30d_notice' | 'decrease_immediate'

interface WalletBudgetConfigInput {
  readonly monthlyCapMinor?: bigint | number | string
  readonly warningRatioPct?: number
  readonly lowBalanceThresholdMinor?: bigint | number | string
  readonly hardStopOnCap?: boolean
  readonly zeroBalanceToastEnabled?: boolean
  readonly zeroBalanceInboxEnabled?: boolean
  readonly updatedAt?: string
}

interface WalletAutoTopupConfigInput {
  readonly enabled?: boolean
  readonly triggerBelowMinor?: bigint | number | string
  readonly rechargeAmountMinor?: bigint | number | string
  readonly monthlyAutoCapMinor?: bigint | number | string
  readonly monthAutoTopupUsedMinor?: bigint | number | string
  readonly updatedAt?: string
}

interface WalletInvoiceProfileInput {
  readonly configured?: boolean
  readonly legalName?: string
  readonly taxId?: string
  readonly registeredAddress?: string
  readonly billingEmail?: string
  readonly updatedAt?: string
}

interface WalletRateLineItemInput {
  readonly id: string
  readonly category: RateItemCategory
  readonly titleZh: string
  readonly titleEn: string
  readonly unitLabelZh: string
  readonly unitLabelEn: string
  readonly unitPriceMicros: bigint | number | string
  readonly currency?: WalletCurrency
  readonly changeKind?: RateChangeKind
}

interface WalletRateScheduleVersionInput {
  readonly id: string
  readonly version: string
  readonly status: RateVersionStatus
  readonly effectiveFrom: string
  readonly announcedAt?: string
  readonly summaryZh?: string
  readonly summaryEn?: string
  readonly items: readonly WalletRateLineItemInput[]
}

interface WalletInAppAlertMessageInput {
  readonly id: string
  readonly kind: 'zero_balance' | 'low_balance' | 'budget_warning' | 'budget_reached'
  readonly createdAt: string
  readonly unread?: boolean
}

interface WalletBudgetInvoiceSummaryInput {
  readonly apiConnected?: boolean
  readonly pspConnected?: boolean
  readonly role?: WalletActorRole | string
  readonly currency?: WalletCurrency
  readonly availableBalanceMinor?: bigint | number | string
  readonly monthUsedMinor?: bigint | number | string
  readonly budget?: WalletBudgetConfigInput
  readonly autoTopup?: WalletAutoTopupConfigInput
  readonly invoiceProfile?: WalletInvoiceProfileInput
  readonly rateVersions?: readonly WalletRateScheduleVersionInput[]
  readonly inAppMessages?: readonly WalletInAppAlertMessageInput[]
}

interface WalletBudgetInvoiceWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletBudgetInvoiceSummaryInput
  readonly defaultDialogMode?: BudgetInvoiceDialogMode | null
}

interface WalletBudgetInvoiceWorkbenchModule {
  readonly WalletBudgetInvoiceWorkbench: ComponentType<WalletBudgetInvoiceWorkbenchProps>
}

interface WalletBudgetInvoicePageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletBudgetInvoiceModelModule {
  readonly MAX_WALLET_MINOR_UNITS: bigint
  readonly MIN_WARNING_RATIO_PCT: number
  readonly MAX_WARNING_RATIO_PCT: number
  readonly MIN_PRICE_INCREASE_NOTICE_DAYS: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'BDG' | 'ATP' | 'INV' | 'RAT' | 'MSG' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeWalletCurrency: (raw?: string) => WalletCurrency
  readonly normalizeActorRole: (raw?: string) => WalletActorRole
  readonly canActorManageBudgetInvoice: (role: WalletActorRole) => boolean
  readonly toMinorUnitsBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: WalletCurrency,
    options?: { readonly allowZero?: boolean },
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: string }
  readonly formatMinorAmount: (minor: bigint | number, locale?: EnabledAdminLocale, currency?: WalletCurrency) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number, currency?: WalletCurrency) => string
  readonly formatMicrosUnitPrice: (micros: bigint | number | string, locale?: EnabledAdminLocale, currency?: WalletCurrency) => string
  readonly computeNoticeDaysBetweenDates: (announcedAt: string, effectiveFrom: string) => number
  readonly evaluateWalletAlertState: (params: {
    readonly availableBalanceMinor: bigint
    readonly monthUsedMinor: bigint
    readonly monthlyCapMinor: bigint
    readonly warningRatioPct: number
    readonly lowBalanceThresholdMinor: bigint
    readonly zeroBalanceToastEnabled: boolean
    readonly zeroBalanceInboxEnabled: boolean
  }) => {
    readonly level: 'none' | 'zero_balance' | 'low_balance' | 'budget_reached' | 'budget_warning'
    readonly shouldShowToastBanner: boolean
    readonly shouldSyncInAppInbox: boolean
    readonly usageRatioBps: number
  }
  readonly validateBudgetFormInput: (params: {
    readonly canManage: boolean
    readonly currency?: WalletCurrency
    readonly monthlyCapMajor: string
    readonly warningRatioInput: string
    readonly lowBalanceThresholdMajor: string
    readonly hardStopOnCap: boolean
    readonly zeroBalanceToastEnabled: boolean
    readonly zeroBalanceInboxEnabled: boolean
  }) =>
    | {
        readonly ok: true
        readonly monthlyCapMinor: bigint
        readonly warningRatioPct: number
        readonly lowBalanceThresholdMinor: bigint
        readonly hardStopOnCap: boolean
        readonly zeroBalanceToastEnabled: boolean
        readonly zeroBalanceInboxEnabled: boolean
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly validateAutoTopupFormInput: (params: {
    readonly canManage: boolean
    readonly pspConnected: boolean
    readonly currency?: WalletCurrency
    readonly enabled: boolean
    readonly triggerBelowMajor: string
    readonly rechargeAmountMajor: string
    readonly monthlyAutoCapMajor: string
  }) =>
    | {
        readonly ok: true
        readonly enabled: boolean
        readonly triggerBelowMinor: bigint
        readonly rechargeAmountMinor: bigint
        readonly monthlyAutoCapMinor: bigint
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly validateInvoiceProfileInput: (params: {
    readonly canManage: boolean
    readonly legalName: string
    readonly taxId: string
    readonly registeredAddress: string
    readonly billingEmail: string
  }) =>
    | {
        readonly ok: true
        readonly legalName: string
        readonly taxId: string
        readonly registeredAddress: string
        readonly billingEmail: string
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
}

async function loadBudgetInvoiceModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(BUDGET_INVOICE_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntlAndToast(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, h(ToastProvider, { locale, children }))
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

function setCheckboxChecked(el: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set
  setter?.call(el, checked)
  el.dispatchEvent(new Event('click', { bubbles: true }))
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

const CONNECTED_FIXTURE: WalletBudgetInvoiceSummaryInput = {
  apiConnected: true,
  pspConnected: true,
  role: 'owner',
  currency: 'CNY',
  availableBalanceMinor: 85000n, // ¥ 850.00
  monthUsedMinor: 160000n, // ¥ 1,600.00
  budget: {
    monthlyCapMinor: 200000n, // ¥ 2,000.00
    warningRatioPct: 80,
    lowBalanceThresholdMinor: 20000n, // ¥ 200.00
    hardStopOnCap: true,
    zeroBalanceToastEnabled: true,
    zeroBalanceInboxEnabled: true,
    updatedAt: '2026-12-16 08:00 UTC',
  },
  autoTopup: {
    enabled: false,
    triggerBelowMinor: 20000n, // ¥ 200.00
    rechargeAmountMinor: 50000n, // ¥ 500.00
    monthlyAutoCapMinor: 300000n, // ¥ 3,000.00
    monthAutoTopupUsedMinor: 0n,
    updatedAt: '2026-12-16 08:00 UTC',
  },
  invoiceProfile: {
    configured: true,
    legalName: 'Shanghai Yirui Export Equipment Co., Ltd.',
    taxId: '91310115MA1K48927X',
    registeredAddress: 'Room 602, No. 88 Keyuan Road, Pudong New Area, Shanghai (ref 9b12d440-1c22-4e98-9a2b-66d011223344)',
    billingEmail: 'ap-billing@yirui-export.example.com',
    updatedAt: '2026-12-15 10:00 UTC',
  },
  rateVersions: [
    {
      id: '3f12a811-7e31-4c90-9f1a-882211004455',
      version: 'v2026.11',
      status: 'active',
      effectiveFrom: '2026-11-01',
      announcedAt: '2026-09-28',
      summaryZh: '当前生效按量计费标准，建站、托管与买家询盘接收永久免费。',
      summaryEn: 'Active pay-as-you-go schedule. Storefront hosting and inquiry intake remain permanently free.',
      items: [
        {
          id: 'item-llm-translate',
          category: 'model',
          titleZh: '多语言商品目录神经翻译与术语质检',
          titleEn: 'Multilingual catalog neural translation & terminology QA',
          unitLabelZh: '每百万输入 Token',
          unitLabelEn: 'per 1M input tokens',
          unitPriceMicros: 4500000n, // ¥ 4.50 / CNY 4.50
          currency: 'CNY',
          changeKind: 'unchanged',
        },
        {
          id: 'item-whatsapp-dispatch',
          category: 'third_party',
          titleZh: '海外买家通知通道按次投递代收',
          titleEn: 'International buyer notification pass-through delivery',
          unitLabelZh: '每条成功送达通知',
          unitLabelEn: 'per delivered message',
          unitPriceMicros: 320000n, // ¥ 0.32 / CNY 0.32
          currency: 'CNY',
          changeKind: 'unchanged',
        },
      ],
    },
    {
      id: '8a91e402-5c44-4d19-8e23-776655443322',
      version: 'v2027.01',
      status: 'upcoming',
      effectiveFrom: '2027-01-20',
      announcedAt: '2026-12-16', // 提前 35 天通知（>= 30 天）
      summaryZh: '外部国际通道商费率上调提前至少 30 天公示，生效前已产生用量仍按旧版结算。',
      summaryEn: 'Carrier pass-through rate adjustment announced at least 30 days ahead; prior usage settles at active rates.',
      items: [
        {
          id: 'item-whatsapp-dispatch-v2',
          category: 'third_party',
          titleZh: '海外买家通知通道按次投递代收',
          titleEn: 'International buyer notification pass-through delivery',
          unitLabelZh: '每条成功送达通知',
          unitLabelEn: 'per delivered message',
          unitPriceMicros: 360000n, // ¥ 0.36 / CNY 0.36
          currency: 'CNY',
          changeKind: 'increase_30d_notice',
        },
      ],
    },
  ],
  inAppMessages: [],
}

describe('ADM-WALLET-BUDGET-INVOICE · 月度预算与零余额提醒、自动充值阈值与支付未接入诚实守卫、开票抬头与版本价目表工作台（UI-OV-06b）', () => {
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

  async function mountWorkbench(props: WalletBudgetInvoiceWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { WalletBudgetInvoiceWorkbench } = await loadBudgetInvoiceModule<WalletBudgetInvoiceWorkbenchModule>('wallet-budget-invoice-workbench.tsx')
    await act(async () => {
      root.render(withIntlAndToast(props.locale, h(WalletBudgetInvoiceWorkbench, props)))
    })
    await flushUi()
  }

  async function mountBudgetInvoicePage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadBudgetInvoiceModule<WalletBudgetInvoicePageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/budget-invoice')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntlAndToast(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值/零 100vw、双语对称零内部代号与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-budget-invoice-model.ts',
      'wallet-budget-invoice-overlay.tsx',
      'wallet-budget-invoice-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(BUDGET_INVOICE_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(BUDGET_INVOICE_DIR, 'wallet-budget-invoice-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(BUDGET_INVOICE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(BUDGET_INVOICE_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(BUDGET_INVOICE_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、100vw、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b100vw\b|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(BUDGET_INVOICE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(BUDGET_INVOICE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-005|B-007|B-008|B-010|UI-OV-06b|UI-OV-06a|UI-OV-06|UI-OV-05|UI-OV-01|ADM-WALLET-BUDGET-INVOICE|OW01|OW02|OW03|OW04|OW05|OW06|OW07|OW08|OW09|OW10|OX01|F06W|RM18|RM20|A5-\d+|A3-\d+|B2-\d+|C9-\d+|L09|L12|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数|绝不展示虚构成功率/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadBudgetInvoiceModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntlAndToast('zh-CN', h(loadingMod.default)))
    })
    await flushUi()
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadBudgetInvoiceModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntlAndToast(
          'zh-CN',
          h(errorMod.default, {
            error: new Error(
              'postgres://wallet_user:secret@db.internal:5432/prod SELECT * FROM wallet_budgets WHERE tenant_id=4e9a1c20-6b12-4d8e-9a11-77f2049e8821',
            ),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[data-route-state="error"] [role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM wallet_budgets')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：无损 BigInt 最小货币单位与 micros 单价校验、零/低余额与预算预警判定、自动充值熔断上限与支付未接入拦截、开票抬头校验、30 天通知期与 UUID 脱敏', async () => {
    const model = await loadBudgetInvoiceModule<WalletBudgetInvoiceModelModule>('wallet-budget-invoice-model.ts')

    // 1) 无损 BigInt 金额与 micros 单价格式化（对齐 @platform/core money.ts 币种精度语义）
    expect(model.formatMinorAmount(0n, 'zh-CN', 'CNY')).toBe('¥ 0.00')
    expect(model.formatMinorAmount(350050n, 'zh-CN', 'CNY')).toBe('¥ 3,500.50')
    expect(model.formatMinorAmount(350050n, 'en', 'CNY')).toBe('CNY 3,500.50')
    expect(model.formatMinorAmount(19995n, 'en', 'USD')).toBe('USD 199.95')
    expect(model.formatMinorAmount(2500000n, 'en', 'VND')).toBe('VND 2,500,000')
    expect(model.formatMinorToPlainMajor(350050n, 'CNY')).toBe('3500.50')
    expect(model.formatMinorToPlainMajor(2500000n, 'VND')).toBe('2500000')

    expect(model.formatMicrosUnitPrice(4500000n, 'zh-CN', 'CNY')).toBe('¥ 4.50')
    expect(model.formatMicrosUnitPrice(12500n, 'en', 'USD')).toBe('USD 0.0125')
    expect(model.formatMicrosUnitPrice(1500000000n, 'en', 'VND')).toBe('VND 1,500')

    expect(model.parseMajorToMinorBigInt('3500.50', 'CNY')).toEqual({ ok: true, minor: 350050n })
    expect(model.parseMajorToMinorBigInt('0', 'CNY', { allowZero: true })).toEqual({ ok: true, minor: 0n })
    expect(model.parseMajorToMinorBigInt('0', 'CNY')).toMatchObject({ ok: false })
    for (const bad of ['', '  ', '-10', '18.999', '1e4', 'NaN', '999999999999.99']) {
      expect(model.parseMajorToMinorBigInt(bad, 'CNY').ok, `CNY 应拒绝非法金额: ${bad}`).toBe(false)
    }
    expect(model.parseMajorToMinorBigInt('1200.5', 'VND').ok).toBe(false)

    // 2) 零余额 / 低余额 / 月度预算比例预警判定
    const zeroAlert = model.evaluateWalletAlertState({
      availableBalanceMinor: 0n,
      monthUsedMinor: 50000n,
      monthlyCapMinor: 200000n,
      warningRatioPct: 80,
      lowBalanceThresholdMinor: 20000n,
      zeroBalanceToastEnabled: true,
      zeroBalanceInboxEnabled: true,
    })
    expect(zeroAlert.level).toBe('zero_balance')
    expect(zeroAlert.shouldShowToastBanner).toBe(true)
    expect(zeroAlert.shouldSyncInAppInbox).toBe(true)

    const lowAlert = model.evaluateWalletAlertState({
      availableBalanceMinor: 15000n,
      monthUsedMinor: 50000n,
      monthlyCapMinor: 200000n,
      warningRatioPct: 80,
      lowBalanceThresholdMinor: 20000n,
      zeroBalanceToastEnabled: true,
      zeroBalanceInboxEnabled: false,
    })
    expect(lowAlert.level).toBe('low_balance')
    expect(lowAlert.shouldShowToastBanner).toBe(true)
    expect(lowAlert.shouldSyncInAppInbox).toBe(false)

    // 3) 自动充值阈值校验：pspConnected=false 必须拦截；单次补足额必须 > 0；月度自动充值熔断上限必须 >= 单次补足额
    const pspBlocked = model.validateAutoTopupFormInput({
      canManage: true,
      pspConnected: false,
      currency: 'CNY',
      enabled: true,
      triggerBelowMajor: '200.00',
      rechargeAmountMajor: '500.00',
      monthlyAutoCapMajor: '2000.00',
    })
    expect(pspBlocked.ok).toBe(false)
    if (!pspBlocked.ok) expect(pspBlocked.errors.psp).toBe('PSP_UNCONNECTED')

    const zeroRecharge = model.validateAutoTopupFormInput({
      canManage: true,
      pspConnected: true,
      currency: 'CNY',
      enabled: true,
      triggerBelowMajor: '200.00',
      rechargeAmountMajor: '0',
      monthlyAutoCapMajor: '2000.00',
    })
    expect(zeroRecharge.ok).toBe(false)

    const capBelowRecharge = model.validateAutoTopupFormInput({
      canManage: true,
      pspConnected: true,
      currency: 'CNY',
      enabled: true,
      triggerBelowMajor: '200.00',
      rechargeAmountMajor: '1000.00',
      monthlyAutoCapMajor: '500.00',
    })
    expect(capBelowRecharge.ok).toBe(false)
    if (!capBelowRecharge.ok) expect(capBelowRecharge.errors.monthlyAutoCap).toBe('AUTO_CAP_BELOW_RECHARGE')

    const validAutoTopup = model.validateAutoTopupFormInput({
      canManage: true,
      pspConnected: true,
      currency: 'CNY',
      enabled: true,
      triggerBelowMajor: '200.00',
      rechargeAmountMajor: '600.00',
      monthlyAutoCapMajor: '2400.00',
    })
    expect(validAutoTopup).toEqual({
      ok: true,
      enabled: true,
      triggerBelowMinor: 20000n,
      rechargeAmountMinor: 60000n,
      monthlyAutoCapMinor: 240000n,
    })

    // 4) 开票抬头与收票邮箱格式校验 + 价目表 30 天通知期计算 + UUID 脱敏
    expect(
      model.validateInvoiceProfileInput({
        canManage: true,
        legalName: '',
        taxId: '12',
        registeredAddress: 'abc',
        billingEmail: 'invalid-email',
      }).ok,
    ).toBe(false)

    const sampleUuid = '4e9a1c20-6b12-4d8e-9a11-77f2049e8821'
    const validInvoice = model.validateInvoiceProfileInput({
      canManage: true,
      legalName: '  Ningbo Precision Valve Co., Ltd.  ',
      taxId: '91330200ma2812345k',
      registeredAddress: `No. 188 Binhai Road, Ningbo (${sampleUuid})`,
      billingEmail: 'Finance@Precision-Valve.example.com',
    })
    expect(validInvoice.ok).toBe(true)
    if (validInvoice.ok) {
      expect(validInvoice.taxId).toBe('91330200MA2812345K')
      expect(validInvoice.billingEmail).toBe('finance@precision-valve.example.com')
      expect(model.containsRawUuid(validInvoice.registeredAddress)).toBe(false)
    }

    expect(model.computeNoticeDaysBetweenDates('2026-12-16', '2027-01-20')).toBe(35)
    expect(model.computeNoticeDaysBetweenDates('2026-12-16', '2027-01-20')).toBeGreaterThanOrEqual(model.MIN_PRICE_INCREASE_NOTICE_DAYS)
    expect(model.containsRawUuid(model.redactRawUuids(`id=${sampleUuid}`, 'BDG'))).toBe(false)
    expect(model.containsRawUuid(model.toShortEntityRef(sampleUuid, 'INV'))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(sampleUuid, sampleUuid, 'zh-CN'))).toBe(false)
    expect(model.canActorManageBudgetInvoice('viewer')).toBe(false)
    expect(model.canActorManageBudgetInvoice('finance')).toBe(true)
  })

  it('③ 路由鉴权、LocalDemoNotice 守卫及 GET /api/wallet/budget-invoice 加载骨架态、404/501 未接入诚实态与 500 错误重试恢复空价目表态', async () => {
    // 1) 未登录重定向至 /login
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadBudgetInvoiceModule<WalletBudgetInvoicePageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 未开通本地演示会话渲染温和 LocalDemoNotice（无 role="alert"）并保留钱包导航（全部 min-h-11）
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountBudgetInvoicePage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/topup"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/billing"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/refund-dispute"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)

    // 3) GET /api/wallet/budget-invoice 加载骨架态（pending promise）
    let resolvePendingFetch: ((res: Response) => void) | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolvePendingFetch = resolve
          }),
      ),
    )
    const { WalletBudgetInvoiceWorkbench } = await loadBudgetInvoiceModule<WalletBudgetInvoiceWorkbenchModule>('wallet-budget-invoice-workbench.tsx')
    await act(async () => {
      root.render(withIntlAndToast('zh-CN', h(WalletBudgetInvoiceWorkbench, { locale: 'zh-CN', autoFetch: true })))
    })
    expect(host.querySelector('[data-workbench-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => {
      resolvePendingFetch?.(new Response(null, { status: 404 }))
    })
    await flushUi()

    // 4) GET /api/wallet/budget-invoice 404 / 501 后端接口未接入诚实态（绝不伪造 ¥ 0.00 或伪装为空价目表）
    for (const status of [404, 501]) {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status })))
      await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
      expect(host.querySelector('[data-notice="budget-invoice-api-unconnected"]')).not.toBeNull()
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent?.trim()).toBe('—')
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="monthly-budget"]').textContent?.trim()).toBe('—')
      expect(host.querySelector('[data-empty-state="rate-versions"]')).toBeNull()
    }

    // 5) GET /api/wallet/budget-invoice 500 错误可重试态 → 重试恢复至真实空价目表态
    let loadAttempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        loadAttempt += 1
        if (loadAttempt === 1) {
          return jsonResponse({ error: 'internal_server_error' }, 500)
        }
        return jsonResponse({
          apiConnected: true,
          pspConnected: true,
          role: 'owner',
          currency: 'CNY',
          availableBalanceMinor: '45000',
          monthUsedMinor: '12000',
          rateVersions: [],
        })
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-slot="wallet-load-error"][role="alert"]')).not.toBeNull()
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="retry-load"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    await flushUi()

    expect(host.querySelector('[data-slot="wallet-load-error"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 450.00')
    expect(host.querySelector('[data-empty-state="rate-versions"]')).not.toBeNull()
  })

  it('④ 月度预算表单无损 BigInt 校验保存与零余额提醒联动：非法金额拦截 → 501 未接入 / 500 重试 → 保存生效并联动 Toast + 界面横幅 + 站内信通知', async () => {
    const budgetPuts: Array<Record<string, unknown>> = []
    let budgetPutMode: 'unconnected_501' | 'server_500' | 'ok_200' = 'unconnected_501'

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'PUT' && url.endsWith('/api/wallet/budget')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          budgetPuts.push(body)
          if (budgetPutMode === 'unconnected_501') {
            return jsonResponse({ error: 'not_implemented' }, 501)
          }
          if (budgetPutMode === 'server_500') {
            return jsonResponse({ error: 'db_timeout' }, 500)
          }
          return jsonResponse({
            budgetId: 'a1b2c3d4-e5f6-4a70-8b91-001122334455',
            updatedAt: '2026-12-16 14:10 UTC',
            inAppNotificationId: 'f9e8d7c6-b5a4-4321-9876-554433221100',
          })
        }
        return jsonResponse(CONNECTED_FIXTURE)
      }),
    )

    // 挂载零余额快照（availableBalanceMinor = 0n），验证零余额保护提示与保存预算/提醒后的三端联动
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_FIXTURE,
        availableBalanceMinor: 0n,
        monthUsedMinor: 120000n,
      },
    })

    // 零余额状态横幅与站内信初始联动已就位
    expect(host.querySelector('[data-alert-banner="zero-or-low-balance"]')).not.toBeNull()

    // 1) 打开月度预算与零余额提醒原生 <dialog>
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-budget-dialog"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.hasAttribute('role')).toBe(false)
    expect(dialog.hasAttribute('aria-modal')).toBe(false)

    const budgetForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="budget"]')
    const capInput = mustQuery<HTMLInputElement>(budgetForm, 'input[name="monthlyCapMajor"]')
    const ratioInput = mustQuery<HTMLInputElement>(budgetForm, 'input[name="warningRatioPct"]')
    const lowBalanceInput = mustQuery<HTMLInputElement>(budgetForm, 'input[name="lowBalanceThresholdMajor"]')

    // 2) 非法 BigInt 金额（0、三位小数 18.999）与越界比例（120）拦截，零 PUT 请求
    await act(async () => {
      setControlValue(capInput, '18.999')
      setControlValue(ratioInput, '120')
      setControlValue(lowBalanceInput, '-5')
      budgetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(capInput.getAttribute('aria-invalid')).toBe('true')
    expect(ratioInput.getAttribute('aria-invalid')).toBe('true')
    expect(lowBalanceInput.getAttribute('aria-invalid')).toBe('true')
    expect(budgetPuts).toHaveLength(0)

    // 3) 填入合法无损金额 3500.50、告警比例 85%、低余额提醒 300.00：先测 501 未接入诚实态（绝不伪造已保存）
    await act(async () => {
      setControlValue(capInput, '3500.50')
      setControlValue(ratioInput, '85')
      setControlValue(lowBalanceInput, '300.00')
      budgetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(budgetPuts).toHaveLength(1)
    expect(budgetPuts[0]?.monthlyCapMinor).toBe('350050')
    expect(budgetPuts[0]?.lowBalanceThresholdMinor).toBe('30000')
    expect(budgetPuts[0]?.warningRatioPct).toBe(85)
    expect(dialog.querySelector('[data-dialog-notice="api-unconnected"][role="alert"]')).not.toBeNull()
    expect(dialog.querySelector('[data-budget-flow="saved"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="monthly-budget"]').textContent).toContain('¥ 2,000.00')

    // 4) 再测 500 错误可重试态 → 点击重试返回 200 成功保存
    budgetPutMode = 'server_500'
    await act(async () => {
      budgetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(budgetPuts).toHaveLength(2)
    expect(dialog.querySelector('[data-dialog-error="submit-failed"][role="alert"]')).not.toBeNull()

    budgetPutMode = 'ok_200'
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-action="retry-submit"]').click()
    })
    await flushUi()

    expect(budgetPuts).toHaveLength(3)
    const savedBox = mustQuery<HTMLElement>(dialog, '[data-budget-flow="saved"]')
    expect(savedBox.getAttribute('role')).toBe('status')
    expect(savedBox.textContent).toContain('¥ 3,500.50')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="monthly-budget"]').textContent).toContain('¥ 3,500.50')

    // 验证零余额/低余额提醒三端联动：界面横幅 + Toast（role="status"）+ 站内信通知列表项，且全链路零原始 UUID
    expect(host.querySelector('[data-alert-banner="zero-or-low-balance"]')).not.toBeNull()
    expect(host.querySelector('[data-toast-notice="balance-alert"][role="status"]')).not.toBeNull()
    const inboxSlot = mustQuery<HTMLElement>(host, '[data-slot="in-app-inbox-linkage"]')
    expect(inboxSlot.querySelector('[data-inbox-alert="zero-or-low-balance"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑤ 自动充值阈值与支付机构未接入诚实守卫（pspConnected=false 禁用自动充值但保留月度预算与开票抬头表单正常可保存！）及 viewer/403 只读拦截', async () => {
    const autoTopupPuts: Array<Record<string, unknown>> = []
    const budgetPuts: Array<Record<string, unknown>> = []
    const invoicePuts: Array<Record<string, unknown>> = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        if (method === 'PUT' && url.endsWith('/api/wallet/auto-topup')) {
          autoTopupPuts.push(body)
          return jsonResponse({ autoTopupId: '12345678-9abc-4def-8123-456789abcdef', updatedAt: '2026-12-16 15:00 UTC' })
        }
        if (method === 'PUT' && url.endsWith('/api/wallet/budget')) {
          budgetPuts.push(body)
          return jsonResponse({ budgetId: '22345678-9abc-4def-8123-456789abcdef', updatedAt: '2026-12-16 15:05 UTC' })
        }
        if (method === 'PUT' && url.endsWith('/api/wallet/invoices/profile')) {
          invoicePuts.push(body)
          return jsonResponse({ invoiceProfileId: '32345678-9abc-4def-8123-456789abcdef', updatedAt: '2026-12-16 15:10 UTC' })
        }
        return jsonResponse(CONNECTED_FIXTURE)
      }),
    )

    // Part A: pspConnected = true 时，自动充值校验单次补足额 > 0 且月度熔断上限 >= 单次补足额后正常保存
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').click()
    })
    await flushUi()

    const dialogA = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const autoFormA = mustQuery<HTMLFormElement>(dialogA, 'form[data-form="auto-topup"]')
    const enabledCheckA = mustQuery<HTMLInputElement>(autoFormA, 'input[type="checkbox"][name="autoTopupEnabled"]')
    const triggerInputA = mustQuery<HTMLInputElement>(autoFormA, 'input[name="triggerBelowMajor"]')
    const rechargeInputA = mustQuery<HTMLInputElement>(autoFormA, 'input[name="rechargeAmountMajor"]')
    const autoCapInputA = mustQuery<HTMLInputElement>(autoFormA, 'input[name="monthlyAutoCapMajor"]')

    // 单次补足额 1200 > 月度熔断上限 800 → 拦截提交
    await act(async () => {
      setCheckboxChecked(enabledCheckA, true)
      setControlValue(triggerInputA, '300.00')
      setControlValue(rechargeInputA, '1200.00')
      setControlValue(autoCapInputA, '800.00')
      autoFormA.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(autoCapInputA.getAttribute('aria-invalid')).toBe('true')
    expect(autoTopupPuts).toHaveLength(0)

    // 修正月度熔断上限为 4800.00 → 成功保存
    await act(async () => {
      setControlValue(autoCapInputA, '4800.00')
      autoFormA.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(autoTopupPuts).toHaveLength(1)
    expect(autoTopupPuts[0]?.triggerBelowMinor).toBe('30000')
    expect(autoTopupPuts[0]?.rechargeAmountMinor).toBe('120000')
    expect(autoTopupPuts[0]?.monthlyAutoCapMinor).toBe('480000')
    expect(dialogA.querySelector('[data-auto-topup-flow="saved"][role="status"]')).not.toBeNull()

    // Part B: 核心业务红线 —— pspConnected = false（支付机构未接入）
    // 自动充值开关与保存按钮严格禁用并清晰说明“支付机构未接入”，但月度预算表单与税务开票抬头表单依然正常开放可保存！
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_FIXTURE,
        pspConnected: false,
      },
    })

    const pspNotice = mustQuery<HTMLElement>(host, '[data-notice="psp-unconnected"]')
    expect(pspNotice.textContent).toContain('支付机构未接入')

    const autoCard = mustQuery<HTMLElement>(host, '[data-card="auto-topup"]')
    expect(autoCard.querySelector('[data-psp-guard="auto-topup-disabled"]')?.textContent).toContain('支付机构未接入')
    const overviewAutoBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-auto-topup-dialog"]')
    if (overviewAutoBtn) {
      expect(overviewAutoBtn.disabled).toBe(true)
    }

    // 1) 在 pspConnected = false 下打开月度预算表单并成功保存！
    const openBudgetBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-budget-dialog"]')
    expect(openBudgetBtn.disabled).toBe(false)
    await act(async () => openBudgetBtn.click())
    await flushUi()

    const dialogB = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const budgetFormB = mustQuery<HTMLFormElement>(dialogB, 'form[data-form="budget"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(budgetFormB, 'input[name="monthlyCapMajor"]'), '2800.00')
      budgetFormB.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(budgetPuts).toHaveLength(1)
    expect(budgetPuts[0]?.monthlyCapMinor).toBe('280000')
    expect(dialogB.querySelector('[data-budget-flow="saved"]')).not.toBeNull()

    // 切换到弹层内自动充值标签页核验：自动充值开关与保存按钮同样严格禁用并说明“支付机构未接入”，绝不发请求
    const autoTabBtn = dialogB.querySelector<HTMLButtonElement>('button[data-dialog-tab="auto_topup"]')
    if (autoTabBtn) {
      await act(async () => autoTabBtn.click())
      await flushUi()
      expect(dialogB.querySelector('[data-psp-guard="auto-topup-disabled"]')?.textContent).toContain('支付机构未接入')
      expect(mustQuery<HTMLInputElement>(dialogB, 'input[type="checkbox"][name="autoTopupEnabled"]').disabled).toBe(true)
      expect(mustQuery<HTMLButtonElement>(dialogB, 'button[data-action="save-auto-topup"]').disabled).toBe(true)
    }
    expect(autoTopupPuts).toHaveLength(1) // 未新增任何自动充值 PUT

    // 2) 在 pspConnected = false 下打开税务开票抬头表单并成功保存！
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-invoice-dialog"]').click()
    })
    await flushUi()

    const invoiceFormB = mustQuery<HTMLFormElement>(dialogB, 'form[data-form="invoice-profile"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(invoiceFormB, 'input[name="legalName"]'), 'Suzhou Harbor Machinery Co., Ltd.')
      setControlValue(mustQuery<HTMLInputElement>(invoiceFormB, 'input[name="taxId"]'), '91320594MA1W88219B')
      setControlValue(mustQuery<HTMLTextAreaElement>(invoiceFormB, 'textarea[name="registeredAddress"]'), 'No. 66 Xinggang Street, Suzhou Industrial Park')
      setControlValue(mustQuery<HTMLInputElement>(invoiceFormB, 'input[name="billingEmail"]'), 'tax@harbor-machinery.example.com')
      invoiceFormB.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(invoicePuts).toHaveLength(1)
    expect(invoicePuts[0]?.legalName).toBe('Suzhou Harbor Machinery Co., Ltd.')
    expect(dialogB.querySelector('[data-invoice-flow="saved"]')).not.toBeNull()

    // Part C: viewer 只读角色与 403 权限拦截
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_FIXTURE,
        role: 'viewer',
      },
    })
    expect(host.querySelector('[data-notice="readonly-role"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-budget-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-auto-topup-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-invoice-dialog"]')).toBeNull()
    expect(host.querySelector('[data-section="rate-schedule"]')).not.toBeNull()

    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403)))
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-workbench-state="forbidden"][role="alert"]')).not.toBeNull()
  })

  it('⑥ 税务开票抬头必填与邮箱校验保存回执 + 版本化按量计费价目表（当前生效版本、提前 30 天通知生效日期及计费项单价单位明细）', async () => {
    const invoicePuts: Array<Record<string, unknown>> = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'PUT' && url.endsWith('/api/wallet/invoices/profile')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          invoicePuts.push(body)
          return jsonResponse({
            receiptId: '77a1b2c3-d4e5-4f60-9a81-112233445566',
            updatedAt: '2026-12-16 16:00 UTC',
          })
        }
        return jsonResponse(CONNECTED_FIXTURE)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    // 1) 版本化按量计费价目表：同时展示当前生效版本 v2026.11 与即将生效版本 v2027.01（含提前 30 天通知生效日期 2027-01-20 与单价/单位明细）
    const rateSection = mustQuery<HTMLElement>(host, '[data-section="rate-schedule"]')
    const activeVer = mustQuery<HTMLElement>(rateSection, '[data-rate-version-status="active"]')
    const upcomingVer = mustQuery<HTMLElement>(rateSection, '[data-rate-version-status="upcoming"]')
    expect(activeVer.textContent).toContain('v2026.11')
    expect(activeVer.textContent).toContain('¥ 4.50')
    expect(activeVer.textContent).toContain('每百万输入 Token')
    expect(upcomingVer.textContent).toContain('v2027.01')
    expect(upcomingVer.textContent).toContain('2027-01-20')
    expect(upcomingVer.textContent).toContain('¥ 0.36')

    const thirtyDayNotice = mustQuery<HTMLElement>(upcomingVer, '[data-rate-notice="upcoming-30d"]')
    expect(thirtyDayNotice.textContent).toContain('30')
    expect(thirtyDayNotice.textContent).toContain('2027-01-20')

    // 2) 打开开票抬头表单：测试必填项与非法邮箱拦截
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-invoice-dialog"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const invoiceForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="invoice-profile"]')
    const legalNameInput = mustQuery<HTMLInputElement>(invoiceForm, 'input[name="legalName"]')
    const taxIdInput = mustQuery<HTMLInputElement>(invoiceForm, 'input[name="taxId"]')
    const addressInput = mustQuery<HTMLTextAreaElement>(invoiceForm, 'textarea[name="registeredAddress"]')
    const emailInput = mustQuery<HTMLInputElement>(invoiceForm, 'input[name="billingEmail"]')

    await act(async () => {
      setControlValue(legalNameInput, '')
      setControlValue(taxIdInput, 'bad')
      setControlValue(addressInput, '12')
      setControlValue(emailInput, 'not-an-email')
      invoiceForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(legalNameInput.getAttribute('aria-invalid')).toBe('true')
    expect(taxIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(addressInput.getAttribute('aria-invalid')).toBe('true')
    expect(emailInput.getAttribute('aria-invalid')).toBe('true')
    expect(invoicePuts).toHaveLength(0)

    // 3) 提交合法开票抬头信息 → 验证保存回执与工作台卡片同步更新，且全链路无 UUID 泄漏
    await act(async () => {
      setControlValue(legalNameInput, 'Hangzhou Cross-Border Optics Ltd.')
      setControlValue(taxIdInput, '91330108ma2799881q')
      setControlValue(addressInput, 'Building A, No. 500 Jiangnan Avenue, Binjiang District, Hangzhou')
      setControlValue(emailInput, 'Billing@hz-optics.example.com')
      invoiceForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(invoicePuts).toHaveLength(1)
    expect(invoicePuts[0]?.taxId).toBe('91330108MA2799881Q')
    expect(invoicePuts[0]?.billingEmail).toBe('billing@hz-optics.example.com')

    const savedInvoiceReceipt = mustQuery<HTMLElement>(dialog, '[data-invoice-flow="saved"]')
    expect(savedInvoiceReceipt.getAttribute('role')).toBe('status')
    expect(savedInvoiceReceipt.textContent).toContain('Hangzhou Cross-Border Optics Ltd.')
    expect(savedInvoiceReceipt.textContent).toContain('91330108MA2799881Q')
    expect(savedInvoiceReceipt.textContent).toContain('billing@hz-optics.example.com')
    expect(mustQuery<HTMLElement>(host, '[data-card="invoice-profile"]').textContent).toContain('Hangzhou Cross-Border Optics Ltd.')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 1440 桌面居中弹窗 + 390 移动底部弹层双形态原生 <dialog>、Escape 关闭与焦点回退、英文全链路零中文残留及 min-h-11 触控目标', async () => {
    // 1) 390 移动底部弹层形态（打开版本价目表弹层）：装饰手柄 aria-hidden、safe-area 留白、无冗余 role/aria-modal、Escape 关闭精准回退焦点
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'mobile',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    const mobileRatesTrigger = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-rates-dialog"]')
    mobileRatesTrigger.focus()
    await act(async () => mobileRatesTrigger.click())
    await flushUi()

    const mobileDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    expect(mobileDialog.open).toBe(true)
    expect(mobileDialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(mobileDialog.hasAttribute('role')).toBe(false)
    expect(mobileDialog.hasAttribute('aria-modal')).toBe(false)
    expect(mobileDialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(mobileDialog.className).toContain('env(safe-area-inset-bottom)')
    expect(mobileDialog.querySelector('[data-bottom-sheet-handle][aria-hidden="true"]')).not.toBeNull()
    expect(mobileDialog.textContent).toContain('2027-01-20')

    await act(async () => {
      mobileDialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    await flushUi()
    expect(mobileDialog.open).toBe(false)
    expect(document.activeElement).toBe(mobileRatesTrigger)

    // 2) 英文（en）整页 + 1440 桌面居中模态形态：零中文字符残留、零 UUID 泄漏、全部交互控件满足 min-h-11
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CONNECTED_FIXTURE)))
    const mainEn = await mountBudgetInvoicePage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/topup"]')).not.toBeNull()

    await mountWorkbench({
      locale: 'en',
      viewportMode: 'desktop',
      initialSnapshot: CONNECTED_FIXTURE,
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).toContain('CNY 850.00')
    expect(host.textContent).toContain('CNY 2,000.00')
    expect(host.textContent).toContain('per 1M input tokens')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-budget-dialog"]').click()
    })
    await flushUi()

    const desktopDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    expect(desktopDialog.open).toBe(true)
    expect(desktopDialog.getAttribute('data-overlay-mode')).toBe('desktop')
    expect(desktopDialog.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(10)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }
  })
})
