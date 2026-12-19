// @vitest-environment happy-dom
// ADM-WALLET-LIVE（P1 · J2-03 测试先行与一次锁定）：
// 1. 独占目录 apps/admin/src/app/wallet/usage-ledger/** 文件契约、纯领域模型零 'use client'、Tokens v2 零硬编码色值与零 100vw；
// 2. messages.zh-CN.json 与 messages.en.json 100% 递归键对称、英文零中文残留、全文件零内部规格编号泄露；
// 3. 路由级 loading.tsx 与 'use client' error.tsx 无障碍与错误堆栈脱敏；
// 4. 钱包概览无损 BigInt + Intl 金额格式化、未连接（—）与真实零余额（0n -> ¥ 0.00 / CNY 0.00）严格区分；
// 5. 硬性规则 1：真实可用余额为 0n 时自动渲染零余额引导卡（明确仍正常可用基础功能与受暂停智能生成功能），支付机构未配置时在线充值按钮禁用并诚实标注；
// 6. 用量流水语义化 <table>（含 <caption> 与 <th scope="col">）、分页请求与单笔详情面板（模型名称、输入/输出 Token、单价、扣减金额、36 位 UUID 脱敏关联任务号）；
// 7. 开票原生 <dialog>（showModal + aria-labelledby，零冗余 role/aria-modal）：税号格式非法时立即内联报错并阻断请求（0 POST），合法提交完整覆盖编辑 -> 确认 -> 加载中 -> 失败保稿重试 -> 成功回执四态；
// 8. 账单争议原生 <dialog> 提交工单回执，财务调整分录列表严格只读（0 编辑/篡改控件）；
// 9. 403 只读角色隐藏开票与争议写操作入口；1440 桌面与 390 移动双视口零横向溢出、全部交互控件 min-h-11（>=44px）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WalletCurrency } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const USAGE_LEDGER_DIR = resolve(HERE, '../src/app/wallet/usage-ledger')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const FORBIDDEN_INTERNAL_CODE_PATTERNS: readonly RegExp[] = [
  /\bUI-DK-\d+[a-z]?\b/i,
  /\bUI-OV-\d+[a-z]?\b/i,
  /\bD17\b/,
  /\bD30\b/,
  /\bRD18\b/,
  /\bRD19\b/,
  /\bRD20\b/,
  /\bB-007\b/,
  /\bA3-(?:04|06|15)\b/,
  /\bB2-(?:05|06|07)\b/,
  /\bC9-(?:04|05)\b/,
  /\bL09\b/,
  /\bL12\b/,
  /·\s*R3\b/,
  /[（(]R3[）)]/,
  /R3\s*接入/,
  /[（(]O\d+(?:\.\d+)?(?:\s*\/\s*O\d+)?[）)]/,
  /[（(]I1[）)]/,
  /不展示写死假数/,
  /本地预览模拟/,
  /就绪（模拟）/,
  /本地接管演练/,
  /本地草稿演练/,
  /绝不展示虚构成功率/,
]

interface NormalizedBillingAdjustmentRecord {
  readonly shortId: string
  readonly recordedAt: string
  readonly direction: 'CREDIT' | 'DEBIT'
  readonly deltaMinor: bigint
  readonly currency: WalletCurrency
  readonly reason: string
  readonly relatedTicketRef: string | null
}

interface NormalizedMerchantWalletOverview {
  readonly connected: boolean
  readonly canWrite: boolean
  readonly pspConfigured: boolean
  readonly currency: WalletCurrency
  readonly availableBalanceMinor: bigint | null
  readonly monthlyUsageMinor: bigint | null
  readonly monthlyBudgetCapMinor: bigint | null
  readonly invoiceableBalanceMinor: bigint | null
  readonly isZeroBalance: boolean
  readonly adjustments: readonly NormalizedBillingAdjustmentRecord[]
}

interface NormalizedUsageLedgerItem {
  readonly shortId: string
  readonly occurredAt: string
  readonly summary: string
  readonly modelName: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly unitPriceLabel: string
  readonly deductedMinor: bigint
  readonly balanceAfterMinor: bigint | null
  readonly taskShortRef: string
  readonly status: 'SETTLED' | 'DISPUTED' | 'ADJUSTED'
  readonly currency: WalletCurrency
  readonly canDispute: boolean
}

interface NormalizedUsageLedgerPage {
  readonly connected: boolean
  readonly items: readonly NormalizedUsageLedgerItem[]
  readonly page: number
  readonly pageSize: number
  readonly totalItems: number
  readonly totalPages: number
  readonly hasPrevPage: boolean
  readonly hasNextPage: boolean
}

interface WalletLiveModelModule {
  readonly DISPUTE_REASON_CODES: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortWalletRef: (rawId: string, prefix?: 'USG' | 'TSK' | 'INV' | 'DSP' | 'ADJ' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly formatWalletMinorAmount: (minor: bigint | null | undefined, locale?: EnabledAdminLocale, currency?: WalletCurrency) => string
  readonly formatTokenCount: (count: number | bigint | null | undefined, locale?: EnabledAdminLocale) => string
  readonly createUnconnectedWalletOverview: () => NormalizedMerchantWalletOverview
  readonly normalizeMerchantWalletOverview: (raw: unknown) => NormalizedMerchantWalletOverview
  readonly normalizeUsageLedgerPage: (raw: unknown, fallbackCurrency?: WalletCurrency) => NormalizedUsageLedgerPage
  readonly validateInvoiceTaxId: (
    raw: string,
  ) =>
    | { readonly ok: true; readonly normalized: string }
    | { readonly ok: false; readonly code: 'TAX_ID_EMPTY' | 'TAX_ID_INVALID_CHARS' | 'TAX_ID_INVALID_LENGTH' | 'TAX_ID_INVALID_FORMAT' }
  readonly validateInvoiceApplicationInput: (input: {
    readonly invoiceTitle: string
    readonly taxId: string
    readonly amountMajor: string
    readonly recipientEmail: string
    readonly currency?: WalletCurrency
    readonly maxInvoiceableMinor?: bigint | null
  }) =>
    | {
        readonly ok: true
        readonly normalized: {
          readonly invoiceTitle: string
          readonly taxId: string
          readonly amountMinor: bigint
          readonly currency: WalletCurrency
          readonly recipientEmail: string
        }
      }
    | { readonly ok: false; readonly errors: Partial<Record<'invoiceTitle' | 'taxId' | 'amountMajor' | 'recipientEmail', string>> }
}

interface WalletLiveWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialWallet?: unknown
  readonly initialUsagePage?: unknown
  readonly pageSize?: number
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadUsageLedgerModule<T>(relPath: string): Promise<T> {
  const abs = resolve(USAGE_LEDGER_DIR, relPath)
  return (await import(/* @vite-ignore */ abs)) as T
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

function setViewport(width: number, height = 900) {
  const win = window as unknown as { happyDOM?: { setViewport: (size: { width: number; height: number }) => void } }
  win.happyDOM?.setViewport({ width, height })
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

const SAMPLE_USAGE_UUID_1 = '18a91e40-6b1c-4d21-9b2f-7a5019f00101'
const SAMPLE_TASK_UUID_1 = '92f4c810-3e19-4c88-a731-55b028e00201'
const SAMPLE_USAGE_UUID_2 = '28b92f50-7c2d-4e32-8c3a-8b612af00102'
const SAMPLE_TASK_UUID_2 = 'a3e5d920-4f2a-4d99-b842-66c139f00202'
const SAMPLE_ADJ_UUID_1 = 'c5a7e140-8b3e-4a11-9d55-77d24af00301'
const SAMPLE_INVOICE_UUID = 'e7b8f250-9c4f-4b22-8e66-88e35bf00401'
const SAMPLE_DISPUTE_UUID = 'f8c9a360-ad50-4c33-9f77-99f46cf00501'

describe('ADM-WALLET-LIVE · 商户钱包用量流水分页单笔详情、零余额引导与开票争议回执专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    setViewport(1440, 900)
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '7f110000-0000-4000-8000-000000000001',
      userId: '7f110000-0000-4000-8000-000000000099',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch call'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    if (typeof HTMLDialogElement !== 'undefined') {
      if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
        HTMLDialogElement.prototype.showModal = function showModalPolyfill(this: HTMLDialogElement) {
          this.setAttribute('open', '')
        }
      }
      if (typeof HTMLDialogElement.prototype.close !== 'function') {
        HTMLDialogElement.prototype.close = function closePolyfill(this: HTMLDialogElement) {
          this.removeAttribute('open')
          this.dispatchEvent(new Event('close'))
        }
      }
    }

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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
    await flushUi()
  }

  it('1. 独占目录文件完备、纯模型零 use client、Tokens v2 零硬编码色值与零 100vw', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-live-model.ts',
      'wallet-invoice-dispute-dialog.tsx',
      'wallet-live-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    expect(existsSync(USAGE_LEDGER_DIR), '缺少 apps/admin/src/app/wallet/usage-ledger 目录').toBe(true)
    for (const file of expectedFiles) {
      expect(existsSync(join(USAGE_LEDGER_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(USAGE_LEDGER_DIR, 'wallet-live-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'wallet-invoice-dispute-dialog.tsx', 'wallet-live-workbench.tsx']) {
      const src = readFileSync(join(USAGE_LEDGER_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须以 'use client' 开头`).toMatch(/^['"]use client['"]/)
    }

    for (const entry of readdirSync(USAGE_LEDGER_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const src = readFileSync(join(USAGE_LEDGER_DIR, entry), 'utf8')
      expect(src, `${entry} 严禁硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${entry} 严禁硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${entry} 严禁使用易引发横向滚动条溢出的 100vw`).not.toContain('100vw')
      expect(src, `${entry} 严禁任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })

  it('2. zh-CN 与 en 消息文件 100% 递归对称、英文零中文残留、全源码与消息零内部代号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(join(USAGE_LEDGER_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(USAGE_LEDGER_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      for (const pattern of FORBIDDEN_INTERNAL_CODE_PATTERNS) {
        expect(val, `消息键 ${key} 不得泄露内部编号或调试口吻 ${String(pattern)}`).not.toMatch(pattern)
      }
    }

    for (const entry of readdirSync(USAGE_LEDGER_DIR)) {
      const content = readFileSync(join(USAGE_LEDGER_DIR, entry), 'utf8')
      for (const pattern of FORBIDDEN_INTERNAL_CODE_PATTERNS) {
        expect(content, `文件 ${entry} 不得包含内部编号 ${String(pattern)}`).not.toMatch(pattern)
      }
    }
  })

  it('3. loading.tsx 渲染 aria-busy 骨架屏，error.tsx 渲染 role="alert" 且绝不泄露敏感堆栈并支持 >=44px 重试', async () => {
    const loadingMod = await loadUsageLedgerModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadUsageLedgerModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@db.internal:5432/wallet'), {
      digest: 'WALLET_ERR_01',
      stack: 'Error: internal-secret-frame at /srv/wallet/query.ts:19:3',
    })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: leakyErr, reset }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('internal-secret-frame')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('4. 纯领域模型：无损 BigInt + Intl 格式化、未连接与 0n 区分、税号严格校验与 36 位 UUID 全量脱敏', async () => {
    const model = await loadUsageLedgerModule<WalletLiveModelModule>('wallet-live-model.ts')

    // 未连接为 null，诚实返回 '—' 而非伪造 0
    expect(model.formatWalletMinorAmount(null, 'zh-CN', 'CNY')).toBe('—')
    expect(model.formatWalletMinorAmount(undefined, 'en', 'CNY')).toBe('—')

    // 真实 0n 余额
    expect(model.formatWalletMinorAmount(0n, 'zh-CN', 'CNY')).toBe('¥ 0.00')
    expect(model.formatWalletMinorAmount(0n, 'en', 'CNY')).toBe('CNY 0.00')

    // 超出 Number.MAX_SAFE_INTEGER 的无损 BigInt 精度核验
    expect(model.formatWalletMinorAmount(9_007_199_254_740_993n, 'zh-CN', 'CNY')).toBe('¥ 90,071,992,547,409.93')
    expect(model.formatWalletMinorAmount(9_007_199_254_740_993n, 'en', 'CNY')).toBe('CNY 90,071,992,547,409.93')
    expect(model.formatWalletMinorAmount(-250n, 'zh-CN', 'CNY')).toBe('¥ -2.50')

    // 未连接 vs 真实 0n 概览归一化
    const unconnected = model.normalizeMerchantWalletOverview({ connected: false })
    expect(unconnected.connected).toBe(false)
    expect(unconnected.availableBalanceMinor).toBeNull()
    expect(unconnected.isZeroBalance).toBe(false)

    const zeroConnected = model.normalizeMerchantWalletOverview({
      connected: true,
      availableBalanceMinor: '0',
      monthlyUsageMinor: '12600',
      monthlyBudgetCapMinor: '300000',
      pspConfigured: false,
    })
    expect(zeroConnected.connected).toBe(true)
    expect(zeroConnected.availableBalanceMinor).toBe(0n)
    expect(zeroConnected.isZeroBalance).toBe(true)
    expect(zeroConnected.pspConfigured).toBe(false)

    // 税号校验：空值、长度不足、非法字符、全零均拦截；合法 15-20 位大写字母数字放行
    expect(model.validateInvoiceTaxId('')).toEqual({ ok: false, code: 'TAX_ID_EMPTY' })
    expect(model.validateInvoiceTaxId('91310000')).toEqual({ ok: false, code: 'TAX_ID_INVALID_LENGTH' })
    expect(model.validateInvoiceTaxId('913100-ABCD#889900')).toEqual({ ok: false, code: 'TAX_ID_INVALID_CHARS' })
    expect(model.validateInvoiceTaxId('000000000000000000')).toEqual({ ok: false, code: 'TAX_ID_INVALID_FORMAT' })
    expect(model.validateInvoiceTaxId('91310000717865432x')).toEqual({ ok: true, normalized: '91310000717865432X' })

    // 36 位 UUID 全量脱敏
    const page = model.normalizeUsageLedgerPage({
      connected: true,
      page: 1,
      pageSize: 10,
      totalItems: 1,
      items: [
        {
          id: SAMPLE_USAGE_UUID_1,
          occurredAt: '2026-12-17 10:15 UTC',
          summary: `产品多语种详情生成 ${SAMPLE_TASK_UUID_1}`,
          modelName: 'gemini-2.5-pro',
          inputTokens: 8200,
          outputTokens: 2100,
          unitPriceLabel: '¥ 0.008 / 1K 输入 · ¥ 0.024 / 1K 输出',
          deductedMinor: '116',
          taskId: SAMPLE_TASK_UUID_1,
          status: 'SETTLED',
        },
      ],
    })
    expect(page.items[0]?.shortId).toMatch(/^USG-[A-Z0-9]{6}$/)
    expect(page.items[0]?.taskShortRef).toMatch(/^TSK-[A-Z0-9]{6}$/)
    expect(model.containsRawUuid(JSON.stringify(page))).toBe(false)
  })

  it('5. page.tsx 执行 requireSession 鉴权、未开通本地演示会话降级 LocalDemoNotice 并提供钱包返回导航', async () => {
    const pageMod = await loadUsageLedgerModule<{ default: () => Promise<ReactElement> }>('page.tsx')

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', demoEl)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('6. 对接 GET /api/merchant/wallet：未连接时诚实展示 — 且不误触零余额卡，已连接正常余额时准确展示且收起零余额卡', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    // 场景 A：后端未连接（503）-> 展示 —，不伪造 0，不渲染零余额引导卡
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('/api/merchant/wallet/usage')) return jsonResponse({ connected: false, items: [], page: 1, pageSize: 10, totalItems: 0 }, 503)
      if (url.startsWith('/api/merchant/wallet')) return jsonResponse({ connected: false }, 503)
      return jsonResponse({}, 404)
    })

    await mountWithIntl('zh-CN', h(WalletLiveWorkbench, { locale: 'zh-CN' }))
    expect(host.querySelector('[data-wallet-unconnected="true"]')).not.toBeNull()
    expect(host.querySelector('[data-kpi="availableBalance"]')?.textContent).toContain('—')
    expect(host.querySelector('[data-kpi="monthlyUsage"]')?.textContent).toContain('—')
    expect(host.querySelector('[data-kpi="monthlyBudgetCap"]')?.textContent).toContain('—')
    expect(host.querySelector('[data-zero-balance-guide="true"]')).toBeNull()

    // 场景 B：已连接且可用余额 > 0n -> 渲染精确金额，不渲染零余额引导卡
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('/api/merchant/wallet/usage')) {
        return jsonResponse({ connected: true, items: [], page: 1, pageSize: 10, totalItems: 0 })
      }
      if (url.startsWith('/api/merchant/wallet')) {
        return jsonResponse({
          connected: true,
          pspConfigured: true,
          currency: 'CNY',
          availableBalanceMinor: '128560',
          monthlyUsageMinor: '43210',
          monthlyBudgetCapMinor: '500000',
          adjustments: [],
        })
      }
      return jsonResponse({}, 404)
    })

    await mountWithIntl('zh-CN', h(WalletLiveWorkbench, { locale: 'zh-CN', autoFetch: true }))
    expect(host.querySelector('[data-kpi="availableBalance"]')?.textContent).toContain('¥ 1,285.60')
    expect(host.querySelector('[data-kpi="monthlyUsage"]')?.textContent).toContain('¥ 432.10')
    expect(host.querySelector('[data-kpi="monthlyBudgetCap"]')?.textContent).toContain('¥ 5,000.00')
    expect(host.querySelector('[data-zero-balance-guide="true"]')).toBeNull()
  })

  it('7. 硬性验收规则 1：真实可用余额为 0n 时渲染零余额引导卡（明确仍可用功能与暂停项），未开通支付机构时在线充值禁用且显式提示', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('/api/merchant/wallet/usage')) {
        return jsonResponse({ connected: true, items: [], page: 1, pageSize: 10, totalItems: 0 })
      }
      if (url.startsWith('/api/merchant/wallet')) {
        return jsonResponse({
          connected: true,
          pspConfigured: false,
          currency: 'CNY',
          availableBalanceMinor: '0',
          monthlyUsageMinor: '20000',
          monthlyBudgetCapMinor: '20000',
          adjustments: [],
        })
      }
      return jsonResponse({}, 404)
    })

    await mountWithIntl('zh-CN', h(WalletLiveWorkbench, { locale: 'zh-CN' }))
    expect(host.querySelector('[data-kpi="availableBalance"]')?.textContent).toContain('¥ 0.00')

    const guideCard = host.querySelector<HTMLElement>('[data-zero-balance-guide="true"]')
    expect(guideCard, '余额为 0n 时必须渲染零余额引导卡').not.toBeNull()

    const activeListText = guideCard?.querySelector('[data-zero-balance-active-list="true"]')?.textContent ?? ''
    expect(activeListText).toContain('买家站点')
    expect(activeListText).toContain('询盘')
    expect(activeListText).toContain('历史订单与账单')

    const pausedListText = guideCard?.querySelector('[data-zero-balance-paused-list="true"]')?.textContent ?? ''
    expect(pausedListText.length).toBeGreaterThan(6)

    // 对公转账入口可用 + 在线充值按钮显式标注“支付机构未开通”且禁用
    const transferLink = guideCard?.querySelector<HTMLAnchorElement>('a[href="/wallet/transfer"]')
    expect(transferLink).not.toBeNull()

    const onlineTopupBtn = guideCard?.querySelector<HTMLButtonElement>('button[data-action="online-topup"]')
    expect(onlineTopupBtn).not.toBeNull()
    expect(onlineTopupBtn?.disabled).toBe(true)
    expect(onlineTopupBtn?.textContent ?? '').toContain('支付机构未开通')
  })

  it('8. 对接 GET /api/merchant/wallet/usage 分页表格（含 caption 与 th scope="col"）及单笔计量详情面板（模型、Token、单价与脱敏任务号）', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    const requestedUrls: string[] = []
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.startsWith('/api/merchant/wallet/usage')) {
        const parsedUrl = new URL(url, 'http://localhost')
        const page = Number(parsedUrl.searchParams.get('page') ?? '1')
        if (page === 2) {
          return jsonResponse({
            connected: true,
            page: 2,
            pageSize: 1,
            totalItems: 2,
            items: [
              {
                id: SAMPLE_USAGE_UUID_2,
                occurredAt: '2026-12-17 11:20 UTC',
                summary: '多语种目录翻译批处理',
                modelName: 'gemini-2.5-flash',
                inputTokens: 15000,
                outputTokens: 4500,
                unitPriceLabel: '¥ 0.002 / 1K 输入 · ¥ 0.006 / 1K 输出',
                deductedMinor: '57',
                balanceAfterMinor: '8943',
                taskId: SAMPLE_TASK_UUID_2,
                status: 'SETTLED',
              },
            ],
          })
        }
        return jsonResponse({
          connected: true,
          page: 1,
          pageSize: 1,
          totalItems: 2,
          items: [
            {
              id: SAMPLE_USAGE_UUID_1,
              occurredAt: '2026-12-17 09:40 UTC',
              summary: '询盘技术规格核对起草',
              modelName: 'gemini-2.5-pro',
              inputTokens: 12400,
              outputTokens: 3600,
              unitPriceLabel: '¥ 0.008 / 1K 输入 · ¥ 0.024 / 1K 输出',
              deductedMinor: '186',
              balanceAfterMinor: '9000',
              taskId: SAMPLE_TASK_UUID_1,
              status: 'SETTLED',
            },
          ],
        })
      }
      if (url.startsWith('/api/merchant/wallet')) {
        return jsonResponse({
          connected: true,
          pspConfigured: false,
          currency: 'CNY',
          availableBalanceMinor: '9000',
          monthlyUsageMinor: '243',
          monthlyBudgetCapMinor: '100000',
          adjustments: [],
        })
      }
      return jsonResponse({}, 404)
    })

    await mountWithIntl('zh-CN', h(WalletLiveWorkbench, { locale: 'zh-CN', pageSize: 1 }))

    const ledgerSection = host.querySelector<HTMLElement>('[data-usage-ledger-section="true"]')
    expect(ledgerSection).not.toBeNull()
    const table = ledgerSection?.querySelector('table')
    expect(table?.querySelector('caption')).not.toBeNull()
    const colHeaders = table?.querySelectorAll('thead th[scope="col"]') ?? []
    expect(colHeaders.length).toBeGreaterThanOrEqual(4)

    // 点击第一页流水行，展开单笔详情面板
    const firstRowTrigger = ledgerSection?.querySelector<HTMLButtonElement>('button[data-usage-row-trigger]')
    expect(firstRowTrigger).not.toBeNull()
    await act(async () => firstRowTrigger?.click())
    await flushUi()

    const detailPanel = host.querySelector<HTMLElement>('[data-usage-detail-panel="true"]')
    expect(detailPanel, '点击流水行后必须展开单笔计量详情面板').not.toBeNull()
    expect(detailPanel?.querySelector('[data-detail-field="modelName"]')?.textContent).toContain('gemini-2.5-pro')
    expect(detailPanel?.querySelector('[data-detail-field="tokens"]')?.textContent).toContain('12,400')
    expect(detailPanel?.querySelector('[data-detail-field="tokens"]')?.textContent).toContain('3,600')
    expect(detailPanel?.querySelector('[data-detail-field="unitPrice"]')?.textContent).toContain('¥ 0.008 / 1K 输入')
    expect(detailPanel?.querySelector('[data-detail-field="deductedAmount"]')?.textContent).toContain('¥ 1.86')
    expect(detailPanel?.querySelector('[data-detail-field="taskRef"]')?.textContent).toMatch(/TSK-[A-Z0-9]{6}/)

    // 点击下一页按钮触发 page=2 请求
    const nextBtn = host.querySelector<HTMLButtonElement>('button[data-page-action="next"]')
    expect(nextBtn?.disabled).toBe(false)
    await act(async () => nextBtn?.click())
    await flushUi()

    expect(requestedUrls.some((u) => u.includes('/api/merchant/wallet/usage') && u.includes('page=2'))).toBe(true)
    expect(ledgerSection?.textContent).toContain('gemini-2.5-flash')

    // 全 DOM 严禁泄露任何原始 36 位 UUID
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('9. 开票原生 <dialog>：税号非法立即内联报错且 0 请求，合法提交覆盖编辑 -> 确认 -> 加载中 -> 失败保稿重试 -> 成功回执四态', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    let invoicePostCount = 0
    let resolvePendingInvoice: ((res: Response) => void) | null = null

    fetchSpy.mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/merchant/invoices' && init?.method === 'POST') {
        invoicePostCount += 1
        if (invoicePostCount === 1) {
          return new Promise<Response>((resolvePromise) => {
            resolvePendingInvoice = resolvePromise
          })
        }
        return Promise.resolve(
          jsonResponse({
            invoiceId: SAMPLE_INVOICE_UUID,
            submittedAt: '2026-12-17 14:25 UTC',
          }),
        )
      }
      return Promise.resolve(jsonResponse({}, 404))
    })

    await mountWithIntl(
      'zh-CN',
      h(WalletLiveWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialWallet: {
          connected: true,
          canWrite: true,
          pspConfigured: false,
          currency: 'CNY',
          availableBalanceMinor: '80000',
          monthlyUsageMinor: '52000',
          monthlyBudgetCapMinor: '200000',
          invoiceableBalanceMinor: '52000',
          adjustments: [],
        },
        initialUsagePage: { connected: true, page: 1, pageSize: 10, totalItems: 0, items: [] },
      }),
    )

    const openInvoiceBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-invoice-dialog"]')
    expect(openInvoiceBtn).not.toBeNull()
    await act(async () => openInvoiceBtn?.click())
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog#wallet-invoice-dialog')
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()

    const titleInput = dialog?.querySelector<HTMLInputElement>('input[name="invoiceTitle"]')
    const taxIdInput = dialog?.querySelector<HTMLInputElement>('input[name="taxId"]')
    const amountInput = dialog?.querySelector<HTMLInputElement>('input[name="amountMajor"]')
    const emailInput = dialog?.querySelector<HTMLInputElement>('input[name="recipientEmail"]')
    if (!titleInput || !taxIdInput || !amountInput || !emailInput) {
      throw new Error('缺少开票表单输入框')
    }

    // 税号含非法字符与长度不足时立即内联报错，阻断进入确认态且 0 请求
    await act(async () => {
      setInputValue(titleInput, '上海远航精密机械有限公司')
      setInputValue(taxIdInput, '9131-INVALID#')
      setInputValue(amountInput, '360.00')
      setInputValue(emailInput, 'tax@yuanhang-export.example')
    })
    const reviewBtn = dialog?.querySelector<HTMLButtonElement>('button[data-invoice-action="review-confirm"]')
    await act(async () => reviewBtn?.click())
    await flushUi()

    expect(dialog?.querySelector('[data-field-error="taxId"]')?.textContent?.trim().length).toBeGreaterThan(2)
    expect(taxIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(dialog?.querySelector('[data-invoice-step="editing"]')).not.toBeNull()
    expect(invoicePostCount).toBe(0)

    // 修正为合法 18 位统一社会信用代码 -> 进入确认态（confirming）
    await act(async () => {
      setInputValue(taxIdInput, '91310000717865432x')
    })
    await act(async () => reviewBtn?.click())
    await flushUi()

    expect(dialog?.querySelector('[data-invoice-step="confirming"]')).not.toBeNull()
    expect(dialog?.textContent).toContain('91310000717865432X')
    expect(invoicePostCount).toBe(0)

    // 点击确认提交 -> 进入加载中（submitting）
    const confirmSubmitBtn = dialog?.querySelector<HTMLButtonElement>('button[data-invoice-action="confirm-submit"]')
    await act(async () => {
      confirmSubmitBtn?.click()
    })
    expect(invoicePostCount).toBe(1)
    expect(dialog?.querySelector('[data-invoice-step="submitting"]')).not.toBeNull()
    expect(dialog?.querySelector<HTMLButtonElement>('button[data-invoice-action="confirm-submit"]')?.getAttribute('aria-busy')).toBe('true')

    // 第一次请求返回 500 -> 进入失败保稿态（failed），原填写的抬头/税号/金额/邮箱完整保留
    await act(async () => {
      resolvePendingInvoice?.(jsonResponse({ error: `upstream failure ${SAMPLE_INVOICE_UUID}` }, 500))
    })
    await flushUi()

    expect(dialog?.querySelector('[data-invoice-step="failed"]')).not.toBeNull()
    expect(dialog?.querySelector('[role="alert"]')).not.toBeNull()
    expect(dialog?.querySelector<HTMLInputElement>('input[name="invoiceTitle"]')?.value).toBe('上海远航精密机械有限公司')
    expect(dialog?.querySelector<HTMLInputElement>('input[name="taxId"]')?.value).toBe('91310000717865432X')
    expect(dialog?.querySelector<HTMLInputElement>('input[name="amountMajor"]')?.value).toBe('360.00')
    expect(dialog?.querySelector<HTMLInputElement>('input[name="recipientEmail"]')?.value).toBe('tax@yuanhang-export.example')

    // 点击失败重试 -> 第二次 POST 成功，渲染脱敏成功回执（succeeded）
    const retryBtn = dialog?.querySelector<HTMLButtonElement>('button[data-invoice-action="retry-submit"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushUi()

    expect(invoicePostCount).toBe(2)
    expect(dialog?.querySelector('[data-invoice-step="succeeded"]')).not.toBeNull()
    const receipt = dialog?.querySelector('[data-invoice-receipt="true"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toMatch(/INV-[A-Z0-9]{6}/)
    expect(receipt?.textContent).toContain('¥ 360.00')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('10. 单笔流水账单争议原生 <dialog> 提交返回工单回执，财务调整分录列表严格只读（0 编辑控件）', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    let disputePostCount = 0
    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/merchant/billing/disputes' && init?.method === 'POST') {
        disputePostCount += 1
        return jsonResponse({
          ticketId: SAMPLE_DISPUTE_UUID,
          submittedAt: '2026-12-17 15:00 UTC',
        })
      }
      return jsonResponse({}, 404)
    })

    await mountWithIntl(
      'zh-CN',
      h(WalletLiveWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialWallet: {
          connected: true,
          canWrite: true,
          pspConfigured: false,
          currency: 'CNY',
          availableBalanceMinor: '45000',
          monthlyUsageMinor: '12000',
          monthlyBudgetCapMinor: '100000',
          adjustments: [
            {
              id: SAMPLE_ADJ_UUID_1,
              recordedAt: '2026-12-15 16:30 UTC',
              direction: 'CREDIT',
              deltaMinor: '320',
              reason: '重复任务超时调减补退',
              relatedTicketId: SAMPLE_DISPUTE_UUID,
            },
          ],
        },
        initialUsagePage: {
          connected: true,
          page: 1,
          pageSize: 10,
          totalItems: 1,
          items: [
            {
              id: SAMPLE_USAGE_UUID_1,
              occurredAt: '2026-12-17 09:40 UTC',
              summary: '产品卖点提炼批处理',
              modelName: 'gemini-2.5-pro',
              inputTokens: 9000,
              outputTokens: 2500,
              unitPriceLabel: '¥ 0.008 / 1K 输入 · ¥ 0.024 / 1K 输出',
              deductedMinor: '132',
              taskId: SAMPLE_TASK_UUID_1,
              status: 'SETTLED',
            },
          ],
        },
      }),
    )

    // 校验财务调整分录表严格只读（0 button/input/select/textarea/contenteditable）
    const adjustmentsSection = host.querySelector<HTMLElement>('[data-adjustments-section="true"]')
    expect(adjustmentsSection).not.toBeNull()
    expect(adjustmentsSection?.querySelector('table caption')).not.toBeNull()
    expect(adjustmentsSection?.textContent).toContain('¥ 3.20')
    expect(adjustmentsSection?.querySelectorAll('button, input, select, textarea, [contenteditable]').length).toBe(0)

    // 展开单笔流水并打开账单争议原生 <dialog>
    const rowTrigger = host.querySelector<HTMLButtonElement>('button[data-usage-row-trigger]')
    await act(async () => rowTrigger?.click())
    await flushUi()

    const openDisputeBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-dispute"]')
    expect(openDisputeBtn).not.toBeNull()
    await act(async () => openDisputeBtn?.click())
    await flushUi()

    const disputeDialog = host.querySelector<HTMLDialogElement>('dialog#wallet-dispute-dialog')
    expect(disputeDialog?.hasAttribute('open')).toBe(true)
    expect(disputeDialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(disputeDialog?.getAttribute('role')).toBeNull()
    expect(disputeDialog?.getAttribute('aria-modal')).toBeNull()

    // 说明过短时内联拦截，0 请求
    const detailTextarea = disputeDialog?.querySelector<HTMLTextAreaElement>('textarea[name="disputeDetail"]')
    if (!detailTextarea) throw new Error('缺少争议说明输入框')
    await act(async () => setInputValue(detailTextarea, '太贵'))
    const submitDisputeBtn = disputeDialog?.querySelector<HTMLButtonElement>('button[data-dispute-action="submit"]')
    await act(async () => submitDisputeBtn?.click())
    await flushUi()

    expect(disputeDialog?.querySelector('[data-field-error="disputeDetail"]')).not.toBeNull()
    expect(disputePostCount).toBe(0)

    // 填写合法争议说明 -> 提交成功返回脱敏工单回执
    await act(async () => setInputValue(detailTextarea, '该批次任务因上游超时中断，实际未产出译文，申请核实退回扣减金额。'))
    await act(async () => submitDisputeBtn?.click())
    await flushUi()

    expect(disputePostCount).toBe(1)
    const disputeReceipt = host.querySelector('[data-dispute-receipt="true"]')
    expect(disputeReceipt).not.toBeNull()
    expect(disputeReceipt?.textContent).toMatch(/DSP-[A-Z0-9]{6}/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('11. 403 只读角色门禁：隐藏开票申请与账单争议写提交按钮并展示只读提示', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    // 场景 A：GET /api/merchant/wallet 返回 HTTP 403
    fetchSpy.mockImplementation(async () => jsonResponse({ error: 'forbidden' }, 403))
    await mountWithIntl('zh-CN', h(WalletLiveWorkbench, { locale: 'zh-CN' }))
    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-invoice-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-dispute"]')).toBeNull()

    // 场景 B：只读成员快照（canWrite: false）查看流水详情时仍严格隐藏写入口
    await mountWithIntl(
      'zh-CN',
      h(WalletLiveWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialWallet: {
          connected: true,
          canWrite: false,
          pspConfigured: false,
          currency: 'CNY',
          availableBalanceMinor: '25000',
          monthlyUsageMinor: '5000',
          monthlyBudgetCapMinor: '100000',
          adjustments: [],
        },
        initialUsagePage: {
          connected: true,
          page: 1,
          pageSize: 10,
          totalItems: 1,
          items: [
            {
              id: SAMPLE_USAGE_UUID_1,
              occurredAt: '2026-12-17 09:40 UTC',
              summary: '只读审计查阅测试',
              modelName: 'gemini-2.5-pro',
              inputTokens: 4000,
              outputTokens: 1000,
              unitPriceLabel: '¥ 0.008 / 1K 输入',
              deductedMinor: '56',
              taskId: SAMPLE_TASK_UUID_1,
              status: 'SETTLED',
            },
          ],
        },
      }),
    )

    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-invoice-dialog"]')).toBeNull()
    const rowTrigger = host.querySelector<HTMLButtonElement>('button[data-usage-row-trigger]')
    await act(async () => rowTrigger?.click())
    await flushUi()
    expect(host.querySelector('[data-usage-detail-panel="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-dispute"]')).toBeNull()
  })

  it('12. 1440 桌面与 390 移动双视口、英文全链路零中文残留及全部交互控件 min-h-11（>=44px）核验', async () => {
    const { WalletLiveWorkbench } = await loadUsageLedgerModule<{
      WalletLiveWorkbench: ComponentType<WalletLiveWorkbenchProps>
    }>('wallet-live-workbench.tsx')

    for (const mode of [
      { width: 1440, height: 900, viewportMode: 'desktop' as const },
      { width: 390, height: 844, viewportMode: 'mobile' as const },
    ]) {
      setViewport(mode.width, mode.height)
      await mountWithIntl(
        'en',
        h(WalletLiveWorkbench, {
          locale: 'en',
          autoFetch: false,
          viewportMode: mode.viewportMode,
          initialWallet: {
            connected: true,
            canWrite: true,
            pspConfigured: false,
            currency: 'CNY',
            availableBalanceMinor: '0',
            monthlyUsageMinor: '18500',
            monthlyBudgetCapMinor: '200000',
            invoiceableBalanceMinor: '18500',
            adjustments: [
              {
                id: SAMPLE_ADJ_UUID_1,
                recordedAt: '2026-12-16 12:00 UTC',
                direction: 'CREDIT',
                deltaMinor: '150',
                reason: 'Timeout retry credit adjustment',
                relatedTicketId: SAMPLE_DISPUTE_UUID,
              },
            ],
          },
          initialUsagePage: {
            connected: true,
            page: 1,
            pageSize: 10,
            totalItems: 1,
            items: [
              {
                id: SAMPLE_USAGE_UUID_1,
                occurredAt: '2026-12-17 08:30 UTC',
                summary: 'Multilingual product specification draft',
                modelName: 'gemini-2.5-pro',
                inputTokens: 6400,
                outputTokens: 1800,
                unitPriceLabel: 'CNY 0.008 / 1K in · CNY 0.024 / 1K out',
                deductedMinor: '94',
                taskId: SAMPLE_TASK_UUID_1,
                status: 'SETTLED',
              },
            ],
          },
        }),
      )

      const rowTrigger = host.querySelector<HTMLButtonElement>('button[data-usage-row-trigger]')
      await act(async () => rowTrigger?.click())
      const openInvoiceBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-invoice-dialog"]')
      await act(async () => openInvoiceBtn?.click())
      await flushUi()

      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.querySelector('[data-zero-balance-guide="true"]')?.textContent).toContain('Payment provider not activated')

      const controls = host.querySelectorAll<HTMLElement>('button, input, select, textarea')
      expect(controls.length).toBeGreaterThan(5)
      for (const ctrl of controls) {
        expect(ctrl.className, `控件 ${ctrl.tagName} 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
