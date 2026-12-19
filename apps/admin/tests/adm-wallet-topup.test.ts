// @vitest-environment happy-dom
// ADM-WALLET-TOPUP（UI-OV-06a / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/topup/** 文件完整性、纯 RSC 模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义色板/零 100vw、loading.tsx / 'use client' error.tsx 边界脱敏与双语字典 100% 递归对称；
// 2. 纯领域模型：无损 BigInt 最小货币单位校验与格式化（对齐 @platform/core money.ts 小数位语义，拒绝 <= 0 与非整数越界小数位）、
//    对公转账水单附件 MIME 白名单与 10MB 大小上限校验、待到账金额（pendingAmountMinor）与当前可用余额（availableBalanceMinor）严格隔离、36 位 UUID 全量确定性脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话守卫（LocalDemoNotice）、GET /api/wallet/summary 加载态、空态、500 错误可重试态及 404/501 后端接口未接入诚实态；
// 4. 在线扫码/快捷支付完整状态机（OW01–04）：金额档位选择 + 自定义金额输入 → 扫码等待中（scanning，role="status" + 倒计时/刷新，绝不伪造成功）
//    → 充值成功回执（succeeded，真实确认后增加可用余额） / 充值失败可重试（failed）及 POST /api/wallet/topups 404/501 未接入诚实态；
// 5. 内测对公银行转账凭证提交（OW09–10）：汇款附言/流水参考号 + 水单上传校验，提交后进入待到账人工核对队列（pending_settlement），
//    核心财务红线断言：提交后 availableBalanceMinor 严格保持不变，仅 pendingAmountMinor 增加，且覆盖 POST /api/wallet/transfers 404/501 未接入与 500 重试态；
// 6. B-007 支付机构未接入诚实态（隐藏在线充值入口并说明“支付机构未接入”，仅开放对公转账提交与人工核对流程）及只读角色（viewer 或 403）拦截提交并说明权限要求；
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
const TOPUP_DIR = resolve(HERE, '../src/app/wallet/topup')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type TopupPaymentMethod = 'online_qr' | 'bank_transfer'
type TopupRecordStatus = 'scanning' | 'succeeded' | 'failed' | 'pending_settlement'
type WalletActorRole = 'owner' | 'admin' | 'finance' | 'editor' | 'viewer'

interface WalletTopupRecordInput {
  readonly id: string
  readonly method: TopupPaymentMethod
  readonly amountMinor: bigint | number | string
  readonly currency?: WalletCurrency
  readonly status: TopupRecordStatus
  readonly createdAt: string
  readonly remittanceRef?: string
  readonly slipFileName?: string
  readonly failureReason?: string
}

interface WalletTopupSummaryInput {
  readonly apiConnected?: boolean
  readonly pspConnected?: boolean
  readonly role?: WalletActorRole | string
  readonly currency?: WalletCurrency
  readonly availableBalanceMinor?: bigint | number | string
  readonly pendingAmountMinor?: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly bankAccountConfigured?: boolean
  readonly beneficiaryName?: string
  readonly beneficiaryBank?: string
  readonly beneficiaryAccountMasked?: string
  readonly records?: readonly WalletTopupRecordInput[]
}

interface ComputedWalletTopupBalances {
  readonly currency: WalletCurrency
  readonly availableBalanceMinor: bigint
  readonly pendingAmountMinor: bigint
  readonly frozenHoldMinor: bigint
}

interface SlipFileDescriptor {
  readonly name: string
  readonly type: string
  readonly size: number
}

interface WalletTopupWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletTopupSummaryInput
  readonly defaultDialogOpen?: boolean
}

interface WalletTopupWorkbenchModule {
  readonly WalletTopupWorkbench: ComponentType<WalletTopupWorkbenchProps>
}

interface WalletTopupPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletTopupModelModule {
  readonly MAX_TOPUP_MINOR_UNITS: bigint
  readonly MAX_SLIP_SIZE_BYTES: number
  readonly ACCEPTED_SLIP_MIME_TYPES: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'TOP' | 'TRF' | 'RCP' | 'ORD' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeWalletCurrency: (raw?: string) => WalletCurrency
  readonly normalizeActorRole: (raw?: string) => WalletActorRole
  readonly canActorSubmitTopup: (role: WalletActorRole) => boolean
  readonly getPresetTopupTiersMinor: (currency?: WalletCurrency) => readonly bigint[]
  readonly toMinorUnitsBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: WalletCurrency,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: string }
  readonly formatMinorAmount: (minor: bigint | number, locale?: EnabledAdminLocale, currency?: WalletCurrency) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number, currency?: WalletCurrency) => string
  readonly computeWalletTopupBalances: (input: {
    readonly availableBalanceMinor?: bigint | number | string
    readonly pendingAmountMinor?: bigint | number | string
    readonly frozenHoldMinor?: bigint | number | string
    readonly currency?: WalletCurrency
  }) => ComputedWalletTopupBalances
  readonly validateSlipAttachment: (
    file: SlipFileDescriptor | null | undefined,
  ) =>
    | { readonly ok: true; readonly cleanFileName: string; readonly mimeType: string; readonly sizeBytes: number }
    | { readonly ok: false; readonly code: string }
  readonly validateOnlineTopupInput: (params: {
    readonly pspConnected: boolean
    readonly canSubmitTopup: boolean
    readonly amountMajor: string
    readonly currency?: WalletCurrency
  }) => { readonly ok: true; readonly amountMinor: bigint } | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly validateBankTransferInput: (params: {
    readonly canSubmitTopup: boolean
    readonly amountMajor: string
    readonly currency?: WalletCurrency
    readonly remittanceRef: string
    readonly slipFile: SlipFileDescriptor | null | undefined
    readonly note?: string
  }) =>
    | {
        readonly ok: true
        readonly amountMinor: bigint
        readonly cleanRemittanceRef: string
        readonly cleanFileName: string
        readonly mimeType: string
        readonly sizeBytes: number
        readonly cleanNote: string
      }
    | { readonly ok: false; readonly errors: Record<string, string | undefined> }
  readonly applyOnlineTopupScanningOrFailed: (balances: ComputedWalletTopupBalances) => ComputedWalletTopupBalances
  readonly applyOnlineTopupSettled: (balances: ComputedWalletTopupBalances, settledAmountMinor: bigint) => ComputedWalletTopupBalances
  readonly applyBankTransferPendingSettlement: (balances: ComputedWalletTopupBalances, transferAmountMinor: bigint) => ComputedWalletTopupBalances
}

async function loadTopupModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(TOPUP_DIR, fileName))) as T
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

function setFileInput(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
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

const CONNECTED_SUMMARY_FIXTURE: WalletTopupSummaryInput = {
  apiConnected: true,
  pspConnected: true,
  role: 'owner',
  currency: 'CNY',
  availableBalanceMinor: 100000n, // ¥ 1,000.00 当前可用余额
  pendingAmountMinor: 50000n, // ¥ 500.00 待到账金额（严禁计入可用余额）
  frozenHoldMinor: 15000n, // ¥ 150.00 任务冻结额
  bankAccountConfigured: true,
  beneficiaryName: 'Shanghai Yirui Cross-Border Tech Co., Ltd.',
  beneficiaryBank: 'Bank of China Shanghai Zhangjiang Sub-branch',
  beneficiaryAccountMasked: '4429 **** **** 8816',
  records: [
    {
      id: '7a1b2c3d-4e5f-4a60-8b71-c2d3e4f5a601',
      method: 'bank_transfer',
      amountMinor: 50000n,
      currency: 'CNY',
      status: 'pending_settlement',
      createdAt: '2026-12-16 08:30 UTC',
      remittanceRef: 'BOC-INIT-20261216 (batch 9b12d440-1c22-4e98-9a2b-66d011223344)',
      slipFileName: 'initial-slip.pdf',
    },
  ],
}

describe('ADM-WALLET-TOPUP · 钱包充值支付全状态机、对公转账水单核对、待到账隔离与 B-007 诚实守卫工作台（UI-OV-06a）', () => {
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

  async function mountWorkbench(props: WalletTopupWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { WalletTopupWorkbench } = await loadTopupModule<WalletTopupWorkbenchModule>('wallet-topup-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(WalletTopupWorkbench, props)))
    })
    await flushUi()
  }

  async function mountTopupPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadTopupModule<WalletTopupPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/topup')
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
      'wallet-topup-model.ts',
      'wallet-topup-overlay.tsx',
      'wallet-topup-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(TOPUP_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(TOPUP_DIR, 'wallet-topup-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(TOPUP_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(TOPUP_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(TOPUP_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl、100vw、任意字号或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b100vw\b|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(TOPUP_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(TOPUP_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-005|B-007|B-008|B-010|UI-OV-06a|UI-OV-06|UI-OV-05|UI-OV-01|ADM-WALLET-TOPUP|OW01|OW02|OW03|OW04|OW09|OW10|OX01|F06W|RM18|RM20|A5-\d+|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部研发编号`).not.toMatch(leakedInternalRe)
    }

    const loadingMod = await loadTopupModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    await flushUi()
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadTopupModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://wallet_user:secret@db.internal:5432/prod SELECT * FROM wallet_topups WHERE id=4e9a1c20-6b12-4d8e-9a11-77f2049e8821'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[data-route-state="error"] [role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM wallet_topups')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：无损 BigInt 最小货币单位校验（对齐 core/money.ts）、水单大小与白名单 MIME 校验、待到账与可用余额严格隔离及 UUID 脱敏', async () => {
    const model = await loadTopupModule<WalletTopupModelModule>('wallet-topup-model.ts')

    // BigInt 金额格式化、档位与解析（2 位小数 CNY/USD 与 0 位小数 VND）
    expect(model.formatMinorAmount(0n, 'zh-CN', 'CNY')).toBe('¥ 0.00')
    expect(model.formatMinorAmount(180050n, 'zh-CN', 'CNY')).toBe('¥ 1,800.50')
    expect(model.formatMinorAmount(180050n, 'en', 'CNY')).toBe('CNY 1,800.50')
    expect(model.formatMinorAmount(9995n, 'en', 'USD')).toBe('USD 99.95')
    expect(model.formatMinorAmount(1500000n, 'en', 'VND')).toBe('VND 1,500,000')
    expect(model.formatMinorToPlainMajor(80050n, 'CNY')).toBe('800.50')
    expect(model.formatMinorToPlainMajor(1500000n, 'VND')).toBe('1500000')
    expect(model.getPresetTopupTiersMinor('CNY')).toEqual([50000n, 100000n, 300000n, 500000n])
    expect(model.getPresetTopupTiersMinor('VND')).toEqual([500000n, 1000000n, 3000000n, 5000000n])

    expect(model.parseMajorToMinorBigInt('500', 'CNY')).toEqual({ ok: true, minor: 50000n })
    expect(model.parseMajorToMinorBigInt('1280.55', 'CNY')).toEqual({ ok: true, minor: 128055n })
    expect(model.parseMajorToMinorBigInt('1500000', 'VND')).toEqual({ ok: true, minor: 1500000n })

    for (const bad of ['', '   ', '0', '0.00', '-50.00', '12.345', '1e3', 'abc', '999999999999.99']) {
      expect(model.parseMajorToMinorBigInt(bad, 'CNY').ok, `CNY 应拒绝非法金额: ${bad}`).toBe(false)
    }
    expect(model.parseMajorToMinorBigInt('1500.5', 'VND').ok).toBe(false)

    // 水单附件 MIME 白名单（PDF/JPG/PNG）与 10MB 大小校验
    expect(model.validateSlipAttachment(null)).toEqual({ ok: false, code: 'SLIP_REQUIRED' })
    expect(model.validateSlipAttachment({ name: 'empty.pdf', type: 'application/pdf', size: 0 })).toEqual({
      ok: false,
      code: 'SLIP_EMPTY_FILE',
    })
    expect(model.validateSlipAttachment({ name: 'payload.html', type: 'text/html', size: 1024 })).toEqual({
      ok: false,
      code: 'SLIP_INVALID_MIME',
    })
    expect(model.validateSlipAttachment({ name: 'huge.png', type: 'image/png', size: model.MAX_SLIP_SIZE_BYTES + 1 })).toEqual({
      ok: false,
      code: 'SLIP_TOO_LARGE',
    })
    const okSlip = model.validateSlipAttachment({
      name: 'voucher-4e9a1c20-6b12-4d8e-9a11-77f2049e8821.pdf',
      type: 'application/pdf',
      size: 204800,
    })
    expect(okSlip.ok).toBe(true)
    if (okSlip.ok) {
      expect(model.containsRawUuid(okSlip.cleanFileName)).toBe(false)
    }

    // 核心财务红线：待到账（pendingAmountMinor）严禁计入当前可用余额（availableBalanceMinor）！
    const initialBalances = model.computeWalletTopupBalances({
      availableBalanceMinor: 120000n, // ¥ 1,200.00
      pendingAmountMinor: 300000n, // ¥ 3,000.00
      frozenHoldMinor: 15000n,
      currency: 'CNY',
    })
    expect(initialBalances.availableBalanceMinor).toBe(120000n)
    expect(initialBalances.pendingAmountMinor).toBe(300000n)

    const afterScanning = model.applyOnlineTopupScanningOrFailed(initialBalances)
    expect(afterScanning.availableBalanceMinor).toBe(120000n)
    expect(afterScanning.pendingAmountMinor).toBe(300000n)

    const afterTransfer = model.applyBankTransferPendingSettlement(initialBalances, 250000n)
    expect(afterTransfer.availableBalanceMinor).toBe(120000n) // 可用余额分文不变！
    expect(afterTransfer.pendingAmountMinor).toBe(550000n) // 仅待到账汇总增加！

    const afterOnlineSettled = model.applyOnlineTopupSettled(initialBalances, 80000n)
    expect(afterOnlineSettled.availableBalanceMinor).toBe(200000n)
    expect(afterOnlineSettled.pendingAmountMinor).toBe(300000n)

    // 36 位 UUID 全量脱敏与角色门禁
    const sampleUuid = '4e9a1c20-6b12-4d8e-9a11-77f2049e8821'
    expect(model.containsRawUuid(sampleUuid)).toBe(true)
    expect(model.containsRawUuid(model.redactRawUuids(`order=${sampleUuid}`, 'TOP'))).toBe(false)
    expect(model.containsRawUuid(model.toShortEntityRef(sampleUuid, 'TRF'))).toBe(false)
    expect(model.containsRawUuid(model.buildScopeHashKey(sampleUuid, sampleUuid, 'zh-CN'))).toBe(false)
    expect(model.canActorSubmitTopup('viewer')).toBe(false)
    expect(model.canActorSubmitTopup('owner')).toBe(true)
  })

  it('③ 路由鉴权、LocalDemoNotice 守卫及 GET /api/wallet/summary 加载态、空态、404/501 未接入诚实态与 500 错误重试恢复', async () => {
    // 1) 未登录重定向至 /login
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadTopupModule<WalletTopupPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 未开通本地演示会话渲染温和 LocalDemoNotice（无 role="alert"）并保留钱包导航
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountTopupPage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/transfer"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/billing"]')?.className).toContain('min-h-11')
    expect(demoMain.querySelector('a[href="/wallet/refund-dispute"]')?.className).toContain('min-h-11')
    expect(demoMain.textContent).not.toMatch(RAW_UUID_RE)

    // 3) GET /api/wallet/summary 加载态（pending promise）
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
    const { WalletTopupWorkbench } = await loadTopupModule<WalletTopupWorkbenchModule>('wallet-topup-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletTopupWorkbench, { locale: 'zh-CN', autoFetch: true })))
    })
    expect(host.querySelector('[data-workbench-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => {
      resolvePendingFetch?.(new Response(null, { status: 404 }))
    })
    await flushUi()

    // 4) GET /api/wallet/summary 404 / 501 后端接口未接入诚实态（绝不伪装为空表或 ¥ 0.00）
    for (const status of [404, 501]) {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status })))
      await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
      expect(host.querySelector('[data-notice="summary-api-unconnected"]')).not.toBeNull()
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent?.trim()).toBe('—')
      expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent?.trim()).toBe('—')
      expect(host.querySelector('[data-empty-state="topup-records"]')).toBeNull()
    }

    // 5) GET /api/wallet/summary 500 错误可重试态 → 重试恢复至真实空记录态（empty state）
    let summaryAttempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        summaryAttempt += 1
        if (summaryAttempt === 1) {
          return jsonResponse({ error: 'internal_server_error' }, 500)
        }
        return jsonResponse({
          apiConnected: true,
          pspConnected: true,
          role: 'owner',
          currency: 'CNY',
          availableBalanceMinor: '60000',
          pendingAmountMinor: '0',
          frozenHoldMinor: '0',
          records: [],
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
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 600.00')
    expect(host.querySelector('[data-empty-state="topup-records"]')).not.toBeNull()
  })

  it('④ 在线扫码支付全状态机（OW01–04）：档位与金额校验 → POST 501 未接入诚实态 → scanning（role="status" + 倒计时/刷新，不伪造成功）→ failed 可重试 → succeeded 真实入账', async () => {
    const postTopupBodies: Array<Record<string, unknown>> = []
    let postTopupMode: 'unconnected_501' | 'create_scanning' = 'unconnected_501'
    let pollStatusMode: 'still_scanning' | 'failed' | 'succeeded' = 'still_scanning'

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.endsWith('/api/wallet/topups')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          postTopupBodies.push(body)
          if (postTopupMode === 'unconnected_501') {
            return jsonResponse({ error: 'not_implemented' }, 501)
          }
          return jsonResponse(
            {
              topupId: '8f14e45f-ceea-467f-a269-112233445566',
              status: 'scanning',
              expiresInSec: 180,
              qrCodeText: 'weixin://wxpay/bizpayurl?pr=DEMO20261216',
            },
            201,
          )
        }
        if (method === 'GET' && url.includes('/api/wallet/topups/')) {
          if (pollStatusMode === 'still_scanning') {
            return jsonResponse({
              topupId: '8f14e45f-ceea-467f-a269-112233445566',
              status: 'scanning',
              expiresInSec: 152,
            })
          }
          if (pollStatusMode === 'failed') {
            return jsonResponse({
              topupId: '8f14e45f-ceea-467f-a269-112233445566',
              status: 'failed',
              failureReason: 'Payment session expired at institution',
            })
          }
          return jsonResponse({
            topupId: '8f14e45f-ceea-467f-a269-112233445566',
            status: 'succeeded',
            settledAt: '2026-12-16T12:00:00Z',
          })
        }
        return jsonResponse(CONNECTED_SUMMARY_FIXTURE)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: CONNECTED_SUMMARY_FIXTURE,
    })

    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,000.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 500.00')

    // 1) 打开在线充值原生 <dialog>
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-online-topup"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-topup-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.hasAttribute('role')).toBe(false)
    expect(dialog.hasAttribute('aria-modal')).toBe(false)
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()

    // 2) 快捷档位选择 + 非法自定义金额（0 与 3 位小数）拦截，零 POST
    const tier1000Btn = mustQuery<HTMLButtonElement>(dialog, 'button[data-tier-minor="100000"]')
    await act(async () => tier1000Btn.click())
    const amountInput = mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]')
    expect(amountInput.value).toBe('1000.00')

    const onlineForm = mustQuery<HTMLFormElement>(dialog, 'form[data-topup-form="online_qr"]')
    for (const badAmount of ['0', '12.345']) {
      await act(async () => {
        setControlValue(amountInput, badAmount)
        onlineForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()
      expect(amountInput.getAttribute('aria-invalid')).toBe('true')
      expect(postTopupBodies).toHaveLength(0)
    }

    // 3) 输入合法自定义金额 800.50，后端返回 501 未接入 → 诚实报错，绝不进入 scanning 或伪造 succeeded
    await act(async () => {
      setControlValue(amountInput, '800.50')
      onlineForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(postTopupBodies).toHaveLength(1)
    expect(postTopupBodies[0]?.amountMinor).toBe('80050')
    expect(dialog.querySelector('[data-topup-notice="api-unconnected"][role="alert"]')).not.toBeNull()
    expect(dialog.querySelector('[data-online-flow="scanning"]')).toBeNull()
    expect(dialog.querySelector('[data-online-flow="succeeded"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,000.00')

    // 4) 后端接通返回 scanning → 进入 OW02 扫码等待态（role="status" + 倒计时），刷新仍为 scanning 时绝不伪造成功且余额不变
    postTopupMode = 'create_scanning'
    await act(async () => {
      onlineForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const scanningBox = mustQuery<HTMLElement>(dialog, '[data-online-flow="scanning"]')
    expect(scanningBox.getAttribute('role')).toBe('status')
    expect(scanningBox.querySelector('[data-scanning-countdown]')?.textContent).toContain('180')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,000.00')
    expect(dialog.textContent).not.toMatch(RAW_UUID_RE)

    await act(async () => {
      mustQuery<HTMLButtonElement>(scanningBox, 'button[data-action="check-topup-status"]').click()
    })
    await flushUi()
    expect(dialog.querySelector('[data-online-flow="scanning"]')).not.toBeNull()
    expect(dialog.querySelector('[data-online-flow="succeeded"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,000.00')

    // 5) 支付超时或失败 → 进入 OW04 failed 态（role="alert" + 可重试按钮），可用余额依然严格不变
    pollStatusMode = 'failed'
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-action="check-topup-status"]').click()
    })
    await flushUi()
    const failedBox = mustQuery<HTMLElement>(dialog, '[data-online-flow="failed"]')
    expect(failedBox.getAttribute('role')).toBe('alert')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,000.00')

    // 6) 点击重试（重新进入 scanning）→ 轮询返回 succeeded → 进入 OW03 成功回执态，可用余额精确增加 +800.50 = ¥ 1,800.50，待到账保持 ¥ 500.00
    await act(async () => {
      mustQuery<HTMLButtonElement>(failedBox, 'button[data-action="retry-online-topup"]').click()
    })
    await flushUi()
    expect(dialog.querySelector('[data-online-flow="scanning"]')).not.toBeNull()

    pollStatusMode = 'succeeded'
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-action="check-topup-status"]').click()
    })
    await flushUi()

    const succeededBox = mustQuery<HTMLElement>(dialog, '[data-online-flow="succeeded"]')
    expect(succeededBox.getAttribute('role')).toBe('status')
    expect(succeededBox.textContent).toContain('¥ 800.50')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,800.50')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 500.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑤ 对公银行转账凭证提交与待到账余额严格隔离（OW09–10）：水单校验、404 未接入、500 重试、提交进 pending_settlement 且可用余额严格不变', async () => {
    const transferPosts: Array<Record<string, unknown>> = []
    let transferMode: 'unconnected_404' | 'server_500' | 'accepted_201' = 'unconnected_404'

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.endsWith('/api/wallet/transfers')) {
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          transferPosts.push(body)
          if (transferMode === 'unconnected_404') {
            return new Response(null, { status: 404 })
          }
          if (transferMode === 'server_500') {
            return jsonResponse({ error: 'storage_unavailable' }, 500)
          }
          return jsonResponse(
            {
              transferId: 'c9a2e811-77b3-4f10-9a32-998877665544',
              status: 'pending_settlement',
              submittedAt: '2026-12-16T12:20:00Z',
            },
            201,
          )
        }
        return jsonResponse(CONNECTED_SUMMARY_FIXTURE)
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_SUMMARY_FIXTURE,
        availableBalanceMinor: 120000n, // ¥ 1,200.00
        pendingAmountMinor: 30000n, // ¥ 300.00
      },
    })

    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 300.00')

    // 1) 打开对公转账弹层
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-bank-transfer"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-topup-dialog')
    const transferForm = mustQuery<HTMLFormElement>(dialog, 'form[data-topup-form="bank_transfer"]')
    const amountInput = mustQuery<HTMLInputElement>(transferForm, 'input[name="amountMajor"]')
    const remittanceInput = mustQuery<HTMLInputElement>(transferForm, 'input[name="remittanceRef"]')
    const slipInput = mustQuery<HTMLInputElement>(transferForm, 'input[type="file"][name="slipFile"]')

    // 2) 校验非法水单 MIME（text/html）、超大文件（>10MB）及过短汇款参考号 → 全部拦截，零 POST
    await act(async () => {
      setControlValue(amountInput, '2500.00')
      setControlValue(remittanceInput, 'AB')
      setFileInput(slipInput, new File(['<html>bad</html>'], 'exploit.html', { type: 'text/html' }))
      transferForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(remittanceInput.getAttribute('aria-invalid')).toBe('true')
    expect(slipInput.getAttribute('aria-invalid')).toBe('true')
    expect(transferPosts).toHaveLength(0)

    const oversizedBytes = new Uint8Array(10 * 1024 * 1024 + 64)
    await act(async () => {
      setControlValue(remittanceInput, 'BOC-20261216-8891')
      setFileInput(slipInput, new File([oversizedBytes], 'oversized.png', { type: 'image/png' }))
      transferForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(slipInput.getAttribute('aria-invalid')).toBe('true')
    expect(transferPosts).toHaveLength(0)

    // 3) 上传合法 PDF 水单：先测 404 后端未接入诚实态 → 不伪造待到账入列、不篡改任何余额
    await act(async () => {
      setFileInput(slipInput, new File(['%PDF-1.7 bank slip'], 'bank-slip-20261216.pdf', { type: 'application/pdf' }))
      transferForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(transferPosts).toHaveLength(1)
    expect(dialog.querySelector('[data-topup-notice="api-unconnected"][role="alert"]')).not.toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 300.00')

    // 4) 再测 500 服务端错误可重试态 → 展示告警与重试按钮，余额不变
    transferMode = 'server_500'
    await act(async () => {
      transferForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(transferPosts).toHaveLength(2)
    expect(dialog.querySelector('[data-topup-error="submit-failed"][role="alert"]')).not.toBeNull()
    const retryTransferBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="retry-bank-transfer"]')

    // 5) 点击重试返回 201 pending_settlement → 进入待到账核对队列，pendingAmountMinor +2500.00 = ¥ 2,800.00，availableBalanceMinor 严格保持 ¥ 1,200.00！
    transferMode = 'accepted_201'
    await act(async () => retryTransferBtn.click())
    await flushUi()

    expect(transferPosts).toHaveLength(3)
    expect(transferPosts[2]?.amountMinor).toBe('250000')
    expect(transferPosts[2]?.remittanceRef).toBe('BOC-20261216-8891')
    expect(transferPosts[2]?.slipMimeType).toBe('application/pdf')

    const pendingReceipt = mustQuery<HTMLElement>(dialog, '[data-transfer-flow="pending_settlement"]')
    expect(pendingReceipt.getAttribute('role')).toBe('status')
    expect(pendingReceipt.textContent).toContain('¥ 2,500.00')

    // 核心财务红线验证：可用余额保持 ¥ 1,200.00 分文未变，仅待到账汇总增加至 ¥ 2,800.00！
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 1,200.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 2,800.00')
    expect(host.querySelectorAll('[data-record-status="pending_settlement"]').length).toBeGreaterThanOrEqual(2)
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ B-007 支付机构未接入诚实态（隐藏在线支付并说明“支付机构未接入”，仅开放对公转账）及 viewer / 403 只读角色拦截', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            transferId: 'd8b3f922-88c4-4a21-8b43-001122334455',
            status: 'pending_settlement',
            submittedAt: '2026-12-16T13:00:00Z',
          },
          201,
        ),
      ),
    )

    // Part A: B-007 pspConnected = false -> 隐藏在线充值按钮，清晰说明“支付机构未接入”，仅开放对公转账提交与人工核对
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_SUMMARY_FIXTURE,
        pspConnected: false,
        availableBalanceMinor: 90000n, // ¥ 900.00
        pendingAmountMinor: 10000n, // ¥ 100.00
      },
    })

    const pspNotice = mustQuery<HTMLElement>(host, '[data-notice="psp-unconnected"]')
    expect(pspNotice.textContent).toContain('支付机构未接入')
    expect(host.querySelector('button[data-action="open-online-topup"]')).toBeNull()

    const openTransferBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-bank-transfer"]')
    await act(async () => openTransferBtn.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-topup-dialog')
    const onlineRadio = mustQuery<HTMLInputElement>(dialog, 'input[type="radio"][name="paymentMethod"][value="online_qr"]')
    const transferRadio = mustQuery<HTMLInputElement>(dialog, 'input[type="radio"][name="paymentMethod"][value="bank_transfer"]')
    expect(onlineRadio.disabled).toBe(true)
    expect(transferRadio.checked).toBe(true)

    const transferForm = mustQuery<HTMLFormElement>(dialog, 'form[data-topup-form="bank_transfer"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(transferForm, 'input[name="amountMajor"]'), '1000.00')
      setControlValue(mustQuery<HTMLInputElement>(transferForm, 'input[name="remittanceRef"]'), 'ICBC-B007-20261216')
      setFileInput(
        mustQuery<HTMLInputElement>(transferForm, 'input[type="file"][name="slipFile"]'),
        new File(['png-bytes'], 'icbc-slip.png', { type: 'image/png' }),
      )
      transferForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(dialog.querySelector('[data-transfer-flow="pending_settlement"]')).not.toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="available-balance"]').textContent).toBe('¥ 900.00')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="pending-amount"]').textContent).toBe('¥ 1,100.00')

    // Part B: viewer 只读角色 -> 拦截全部充值与对公转账提交入口并说明权限要求
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: {
        ...CONNECTED_SUMMARY_FIXTURE,
        role: 'viewer',
        pspConnected: true,
      },
    })
    expect(host.querySelector('[data-notice="readonly-role"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-online-topup"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-bank-transfer"]')).toBeNull()

    // Part C: GET /api/wallet/summary 返回 403 -> 无权警告态且零提交入口
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403)))
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-workbench-state="forbidden"][role="alert"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-online-topup"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-bank-transfer"]')).toBeNull()
  })

  it('⑦ 1440 桌面居中弹窗 + 390 移动底部弹层双形态原生 <dialog>、Escape 关闭与焦点回退、英文全链路零中文残留及 min-h-11 触控目标', async () => {
    // 1) 390 移动底部弹层形态：装饰手柄 aria-hidden、safe-area 留白、无冗余 role/aria-modal、Escape 关闭精准回退焦点
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'mobile',
      initialSnapshot: CONNECTED_SUMMARY_FIXTURE,
    })

    const mobileTrigger = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-online-topup"]')
    mobileTrigger.focus()
    await act(async () => mobileTrigger.click())
    await flushUi()

    const mobileDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-topup-dialog')
    expect(mobileDialog.open).toBe(true)
    expect(mobileDialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(mobileDialog.hasAttribute('role')).toBe(false)
    expect(mobileDialog.hasAttribute('aria-modal')).toBe(false)
    expect(mobileDialog.className).toContain('env(safe-area-inset-bottom)')
    expect(mobileDialog.querySelector('[data-bottom-sheet-handle][aria-hidden="true"]')).not.toBeNull()

    await act(async () => {
      mobileDialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    await flushUi()
    expect(mobileDialog.open).toBe(false)
    expect(document.activeElement).toBe(mobileTrigger)

    // 2) 英文（en）整页 + 1440 桌面居中模态形态：零中文字符残留、零 UUID 泄漏、全部交互控件满足 min-h-11
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(CONNECTED_SUMMARY_FIXTURE)))
    const mainEn = await mountTopupPage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(mainEn.querySelector('a[href="/wallet/transfer"]')).not.toBeNull()

    await mountWorkbench({
      locale: 'en',
      viewportMode: 'desktop',
      initialSnapshot: CONNECTED_SUMMARY_FIXTURE,
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).toContain('CNY 1,000.00')
    expect(host.textContent).toContain('CNY 500.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-online-topup"]').click()
    })
    await flushUi()

    const desktopDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-topup-dialog')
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
