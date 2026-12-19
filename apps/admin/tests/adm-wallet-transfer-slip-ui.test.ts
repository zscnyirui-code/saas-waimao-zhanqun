// @vitest-environment happy-dom
// ADM-WALLET-TRANSFER-SLIP-UI（P1 · J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/transfer-slip/** 文件完备性、纯领域模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> 零冗余 role/aria-modal、中英双语键结构 100% 递归对称与零内部规格代号泄露；
// 2. 钱包概览三卡（可用余额、任务冻结中、本月已用）基于无损 BigInt 最小货币单位格式化（零浮点误差），在线直充诚实标注暂不开放；
// 3. 硬性规则 1：当 GET /api/wallet/summary 返回未连接 / 404 / 501 / 503 时，三卡统一显示 — 及清晰未连接原因，页面严禁出现 0、0.00 或 ¥0.00；
// 4. 硬性规则 2：原生 <dialog>（showModal + aria-labelledby + 关闭焦点归还触发按钮）提交对公转账凭证，校验正数金额、币种、付款账户、流水号及 PDF/PNG/JPG 大小白名单，
//    精确区分 pending（待核对含凭证号与核对时效）、duplicate（同一凭证号已登记未重复入账并链接原凭证记录编号）、matched（已入账含入账流水号、金额与时间）三态回执；
// 5. 硬性规则 3：对接 GET /api/wallet/rates 语义化 <table>（含 <caption> 与 <th scope="col">）按版本号展示费用分类、计费单位、无损单价与生效时间，
//    且仅 owner / finance 可见提交按钮，viewer / editor / sales 或 403 完全不渲染提交按钮仅展示只读权限说明；
// 6. 提交失败保留草稿可重试、飞行中防重连点禁用按钮、36 位 UUID 全量脱敏、全部交互控件 min-h-11（>=44px）及 1440 双栏 / 390 单列全屏抽屉零横向溢出。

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
const ROUTE_DIR = resolve(HERE, '../src/app/wallet/transfer-slip')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '10101010-2020-4303-8404-505050505011'
const USER_UUID = 'a0a0a0a0-b1b1-4c2c-8d3d-e4e4e4e4e422'
const SLIP_UUID_PENDING = '30303030-4141-4242-8383-717171717101'
const SLIP_UUID_ORIGINAL = '30303030-4141-4242-8383-717171717102'
const LEDGER_UUID_MATCHED = '90909090-8181-4747-8686-616161616103'

type WalletCurrency = 'CNY' | 'USD' | 'EUR'
type WalletActorRole = 'owner' | 'finance' | 'admin' | 'editor' | 'sales' | 'viewer'
type UnconnectedReasonCode = 'NOT_CONNECTED' | 'HTTP_404' | 'HTTP_501' | 'HTTP_503'
type TransferSlipFieldKey = 'amountMajor' | 'payerAccountName' | 'slipReferenceNo' | 'voucherFile'

interface WalletTransferAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: WalletActorRole
  readonly scopeKey: string
}

interface TransferSlipFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

interface TransferSlipDraftInput {
  readonly amountMajor: string
  readonly currency: WalletCurrency
  readonly payerAccountName: string
  readonly slipReferenceNo: string
  readonly voucherFile: TransferSlipFileCandidate | null
  readonly voucherCode?: string
}

interface ValidatedTransferSlipPayload {
  readonly amountMinor: bigint
  readonly amountMinorString: string
  readonly normalizedMajor: string
  readonly currency: WalletCurrency
  readonly payerAccountName: string
  readonly slipReferenceNo: string
  readonly normalizedSlipRef: string
  readonly fileName: string
  readonly fileMimeType: string
  readonly fileSizeBytes: number
  readonly voucherCode: string
}

type WalletSummarySnapshot =
  | {
      readonly status: 'ready'
      readonly currency: WalletCurrency
      readonly availableMinor: bigint
      readonly frozenMinor: bigint
      readonly monthlyUsedMinor: bigint
      readonly actorRole: WalletActorRole | null
      readonly updatedAtIso: string | null
    }
  | {
      readonly status: 'unconnected'
      readonly reasonCode: UnconnectedReasonCode
      readonly actorRole: WalletActorRole | null
    }
  | {
      readonly status: 'forbidden'
      readonly actorRole: WalletActorRole
    }
  | {
      readonly status: 'error'
      readonly actorRole: WalletActorRole | null
    }

interface WalletRateRow {
  readonly rowId: string
  readonly category: string
  readonly billingUnit: string
  readonly currency: WalletCurrency
  readonly unitPriceMinor: bigint
  readonly priceScale: 2 | 4
  readonly effectiveFromIso: string
}

interface WalletRateSchedule {
  readonly version: string
  readonly effectiveFromIso: string
  readonly isActive: boolean
  readonly rows: readonly WalletRateRow[]
}

type WalletRatesSnapshot =
  | { readonly status: 'ready'; readonly schedules: readonly WalletRateSchedule[] }
  | { readonly status: 'unconnected'; readonly reasonCode: UnconnectedReasonCode }
  | { readonly status: 'error' }

type TransferSlipReceipt =
  | {
      readonly state: 'pending'
      readonly receiptRef: string
      readonly slipReferenceNo: string
      readonly currency: WalletCurrency
      readonly submittedAmountMinor: bigint
      readonly payerAccountName: string
      readonly reviewSlaHours: number
      readonly submittedAtIso: string | null
    }
  | {
      readonly state: 'duplicate'
      readonly slipReferenceNo: string
      readonly originalRecordRef: string
      readonly originalRecordAnchor: string
      readonly currency: WalletCurrency
      readonly submittedAmountMinor: bigint
      readonly originalSubmittedAtIso: string | null
    }
  | {
      readonly state: 'matched'
      readonly receiptRef: string
      readonly slipReferenceNo: string
      readonly ledgerEntryNo: string
      readonly currency: WalletCurrency
      readonly creditedAmountMinor: bigint
      readonly creditedAtIso: string
    }

type TransferSlipSubmitOutcome =
  | { readonly ok: true; readonly receipt: TransferSlipReceipt }
  | { readonly ok: false; readonly reason: 'FORBIDDEN' | 'UNCONNECTED' | 'SERVER_ERROR' }

interface TransferSlipModelModule {
  readonly WALLET_TRANSFER_SLIP_ENDPOINTS: {
    readonly summary: '/api/wallet/summary'
    readonly rates: '/api/wallet/rates'
    readonly transferSlips: '/api/wallet/transfer-slips'
  }
  readonly SUPPORTED_WALLET_CURRENCIES: readonly WalletCurrency[]
  readonly TRANSFER_SLIP_SUBMITTER_ROLES: readonly WalletActorRole[]
  readonly TRANSFER_SLIP_MAX_FILE_BYTES: number
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortWalletRef: (rawId: string, prefix?: 'ORG' | 'ACT' | 'SLP' | 'LED' | 'RAT' | 'REF') => string
  readonly redactRawUuids: (value: string, prefix?: 'ORG' | 'ACT' | 'SLP' | 'LED' | 'RAT' | 'REF') => string
  readonly parseWalletActorRole: (raw: unknown, fallback?: WalletActorRole) => WalletActorRole
  readonly canSubmitTransferSlip: (role: WalletActorRole, forbiddenByServer?: boolean) => boolean
  readonly buildWalletTransferAccountSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly actorRole?: WalletActorRole
    readonly locale?: string
  }) => WalletTransferAccountSummary
  readonly parseMinorUnitsBigInt: (raw: unknown) => bigint | null
  readonly formatMinorUnitsBigInt: (minor: bigint, currency: WalletCurrency, locale: EnabledAdminLocale) => string
  readonly formatScaledMinorBigInt: (minor: bigint, currency: WalletCurrency, locale: EnabledAdminLocale, scale?: 2 | 4) => string
  readonly parseMajorAmountToMinorBigInt: (
    rawInput: string,
  ) =>
    | { readonly ok: true; readonly minor: bigint; readonly normalizedMajor: string }
    | { readonly ok: false; readonly errorCode: 'REQUIRED' | 'INVALID_FORMAT' | 'TOO_MANY_DECIMALS' | 'NON_POSITIVE' }
  readonly validateTransferSlipFile: (
    file: TransferSlipFileCandidate | null | undefined,
  ) =>
    | { readonly ok: true; readonly fileName: string; readonly mimeType: string; readonly sizeBytes: number }
    | { readonly ok: false; readonly errorCode: 'FILE_REQUIRED' | 'EMPTY_FILE' | 'UNSUPPORTED_FILE_TYPE' | 'FILE_TOO_LARGE' }
  readonly validateTransferSlipDraft: (
    input: TransferSlipDraftInput,
  ) =>
    | { readonly ok: true; readonly payload: ValidatedTransferSlipPayload }
    | { readonly ok: false; readonly fieldErrors: Partial<Record<TransferSlipFieldKey, string>> }
  readonly resolveWalletSummaryFromHttp: (httpStatus: number, payload: unknown, fallbackRole?: WalletActorRole | null) => WalletSummarySnapshot
  readonly resolveWalletRatesFromHttp: (httpStatus: number, payload: unknown) => WalletRatesSnapshot
  readonly resolveTransferSlipReceiptFromHttp: (httpStatus: number, payload: unknown, submitted: ValidatedTransferSlipPayload) => TransferSlipSubmitOutcome
  readonly formatWalletTimestamp: (iso: string | null | undefined, locale: EnabledAdminLocale) => string | null
}

interface TransferSlipWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: WalletTransferAccountSummary
  readonly initialSummary?: WalletSummarySnapshot | null
  readonly initialRates?: WalletRatesSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface TransferSlipWorkbenchModule {
  readonly TransferSlipWorkbench: ComponentType<TransferSlipWorkbenchProps>
}

interface TransferSlipPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTE_DIR, relFile))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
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

function collectShapePaths(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object') return [prefix]
  if (Array.isArray(obj)) {
    return obj.flatMap((item, idx) => collectShapePaths(item, `${prefix}[${idx}]`))
  }
  const entries = Object.entries(obj as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return entries.flatMap(([k, v]) => {
    const next = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object') return collectShapePaths(v, next)
    return [`${next}:${typeof v}`]
  })
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectFileOnInput(el: HTMLInputElement, file: File): void {
  Object.defineProperty(el, 'files', {
    value: [file],
    configurable: true,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

const SAMPLE_RATES_PAYLOAD = {
  schedules: [
    {
      version: 'v2026.12',
      effectiveFrom: '2026-12-01T00:00:00Z',
      isActive: true,
      items: [
        {
          id: '44444444-5555-4666-8777-888888888801',
          category: '多语产品内容生成',
          billingUnit: '每千词元',
          currency: 'CNY',
          unitPriceMinor: '180',
          priceScale: 2,
          effectiveFrom: '2026-12-01T00:00:00Z',
        },
        {
          id: '44444444-5555-4666-8777-888888888802',
          category: '跨境海关编码核验',
          billingUnit: '每次查询',
          currency: 'CNY',
          unitPriceMinor: '350',
          priceScale: 2,
          effectiveFrom: '2026-12-01T00:00:00Z',
        },
      ],
    },
    {
      version: 'v2026.09',
      effectiveFrom: '2026-09-01T00:00:00Z',
      isActive: false,
      items: [
        {
          id: '44444444-5555-4666-8777-888888888803',
          category: '多语产品内容生成',
          billingUnit: '每千词元',
          currency: 'CNY',
          unitPriceMinor: '220',
          priceScale: 2,
          effectiveFrom: '2026-09-01T00:00:00Z',
        },
      ],
    },
  ],
}

const SAMPLE_RATES_PAYLOAD_EN = {
  schedules: [
    {
      version: 'v2026.12',
      effectiveFrom: '2026-12-01T00:00:00Z',
      isActive: true,
      items: [
        {
          id: '44444444-5555-4666-8777-888888888811',
          category: 'Multilingual catalog generation',
          billingUnit: 'Per 1k tokens',
          currency: 'USD',
          unitPriceMinor: '25',
          priceScale: 2,
          effectiveFrom: '2026-12-01T00:00:00Z',
        },
      ],
    },
  ],
}

describe('ADM-WALLET-TRANSFER-SLIP-UI · 商户钱包概览未连接诚实展示、对公转账凭证三态回执与版本化价目表专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    const viewport = window as unknown as { happyDOM?: { setViewport: (size: { width: number; height: number }) => void } }
    viewport.happyDOM?.setViewport({ width: 1440, height: 900 })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountNode(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    activeLocale = locale
    await act(async () => {
      root.render(withIntl(locale, node))
    })
    await flushUi()
  }

  async function mountWorkbench(overrides: Partial<TransferSlipWorkbenchProps> & { readonly actorRole?: WalletActorRole } = {}): Promise<void> {
    const locale = overrides.locale ?? 'zh-CN'
    const model = await importRouteModule<TransferSlipModelModule>('transfer-slip-model.ts')
    const { TransferSlipWorkbench } = await importRouteModule<TransferSlipWorkbenchModule>('transfer-slip-workbench.tsx')
    const accountSummary =
      overrides.accountSummary ??
      model.buildWalletTransferAccountSummary({
        rawTenantId: TENANT_UUID,
        rawUserId: USER_UUID,
        actorRole: overrides.actorRole ?? 'owner',
        locale,
      })

    await mountNode(
      locale,
      h(TransferSlipWorkbench, {
        locale,
        accountSummary,
        initialSummary: overrides.initialSummary,
        initialRates: overrides.initialRates,
        autoFetch: overrides.autoFetch ?? true,
        viewportMode: overrides.viewportMode ?? 'auto',
      }),
    )
  }

  it('1. 独占路径 8 个文件齐全、纯模型零 use client、Tokens v2 零硬编码色值/零 100vw 且原生 <dialog> 零冗余 role/aria-modal', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'transfer-slip-model.ts',
      'transfer-slip-drawer-dialog.tsx',
      'transfer-slip-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = stripComments(readFileSync(join(ROUTE_DIR, 'transfer-slip-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const dialogSrc = stripComments(readFileSync(join(ROUTE_DIR, 'transfer-slip-drawer-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/\brole\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/\baria-modal\b/)

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx') && !entry.endsWith('.json')) continue
      const raw = readFileSync(join(ROUTE_DIR, entry), 'utf8')
      const code = entry.endsWith('.json') ? raw : stripComments(raw)
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl/oklch 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/)
      expect(code, `${entry} 禁止非语义 Tailwind 色板`).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
      )
      expect(code, `${entry} 禁止使用 100vw 导致横向溢出`).not.toContain('100vw')
    }
  })

  it('2. messages.zh-CN.json 与 messages.en.json 100% 递归对称、英文零中文残留且全部文件零内部规格代号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown

    expect(collectShapePaths(zhRaw)).toEqual(collectShapePaths(enRaw))

    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(25)

    const forbiddenInternalCodeRe =
      /\b(?:UI-DX-\d+[a-z]?|UI-DK-\d+|F06W|0151|0152|B-007|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|L09|L12|R3|O11|I1|ADM-WALLET-TRANSFER-SLIP-UI)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/i

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en 泄露内部代号: ${k}`).not.toMatch(forbiddenInternalCodeRe)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部代号: ${k}`).not.toMatch(forbiddenInternalCodeRe)
    }
  })

  it('3. 纯领域模型无损 BigInt 金额换算（支持超 IEEE-754 安全整数大数）、文件白名单校验与 36 位 UUID 全量脱敏', async () => {
    const model = await importRouteModule<TransferSlipModelModule>('transfer-slip-model.ts')

    // 超过 Number.MAX_SAFE_INTEGER (9007199254740991) 的无损 BigInt 分单位格式化与解析
    const hugeMinor = 9007199254740999n
    expect(model.parseMinorUnitsBigInt('9007199254740999')).toBe(hugeMinor)
    expect(model.formatMinorUnitsBigInt(hugeMinor, 'CNY', 'zh-CN')).toBe('¥90,071,992,547,409.99')
    expect(model.formatMinorUnitsBigInt(hugeMinor, 'CNY', 'en')).toBe('CNY 90,071,992,547,409.99')
    expect(model.formatMinorUnitsBigInt(1258005n, 'USD', 'en')).toBe('USD 12,580.05')
    expect(model.formatScaledMinorBigInt(25n, 'USD', 'en', 4)).toBe('USD 0.0025')

    const parsedHuge = model.parseMajorAmountToMinorBigInt('90071992547409.99')
    expect(parsedHuge).toEqual({ ok: true, minor: hugeMinor, normalizedMajor: '90071992547409.99' })

    // 严格拦截空值、0、负数、非数字及超过两位小数
    expect(model.parseMajorAmountToMinorBigInt('')).toEqual({ ok: false, errorCode: 'REQUIRED' })
    expect(model.parseMajorAmountToMinorBigInt('0')).toEqual({ ok: false, errorCode: 'NON_POSITIVE' })
    expect(model.parseMajorAmountToMinorBigInt('0.00')).toEqual({ ok: false, errorCode: 'NON_POSITIVE' })
    expect(model.parseMajorAmountToMinorBigInt('-88.50')).toEqual({ ok: false, errorCode: 'NON_POSITIVE' })
    expect(model.parseMajorAmountToMinorBigInt('12.345')).toEqual({ ok: false, errorCode: 'TOO_MANY_DECIMALS' })
    expect(model.parseMajorAmountToMinorBigInt('abc')).toEqual({ ok: false, errorCode: 'INVALID_FORMAT' })

    // 文件白名单（PDF / PNG / JPG）与 10MB 大小上限
    expect(model.TRANSFER_SLIP_MAX_FILE_BYTES).toBe(10 * 1024 * 1024)
    expect(model.validateTransferSlipFile(null)).toEqual({ ok: false, errorCode: 'FILE_REQUIRED' })
    expect(model.validateTransferSlipFile({ name: 'empty.pdf', size: 0, type: 'application/pdf' })).toEqual({
      ok: false,
      errorCode: 'EMPTY_FILE',
    })
    expect(model.validateTransferSlipFile({ name: 'vector.svg', size: 1024, type: 'image/svg+xml' })).toEqual({
      ok: false,
      errorCode: 'UNSUPPORTED_FILE_TYPE',
    })
    expect(model.validateTransferSlipFile({ name: 'oversize.png', size: 10 * 1024 * 1024 + 1, type: 'image/png' })).toEqual({
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
    })
    expect(model.validateTransferSlipFile({ name: 'bank-slip.pdf', size: 204800, type: 'application/pdf' }).ok).toBe(true)
    expect(model.validateTransferSlipFile({ name: 'receipt.jpg', size: 102400, type: 'image/jpeg' }).ok).toBe(true)

    // 36 位 UUID 全量脱敏且短引用不含字符 0
    expect(model.containsRawUuid(TENANT_UUID)).toBe(true)
    const shortSlip = model.toShortWalletRef(SLIP_UUID_PENDING, 'SLP')
    expect(model.containsRawUuid(shortSlip)).toBe(false)
    expect(shortSlip.startsWith('SLP-')).toBe(true)
    expect(shortSlip).not.toContain('0')
    expect(model.redactRawUuids(`凭证 ${SLIP_UUID_PENDING} 已登记`, 'SLP')).not.toMatch(RAW_UUID_RE)
  })

  it('4. RSC page.tsx 鉴权与本地演示守卫、loading.tsx 骨架屏与 error.tsx 安全错误边界（零堆栈泄露）', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '580000',
          frozenMinor: '32000',
          monthlyUsedMinor: '145000',
          actorRole: 'owner',
        })
      }
      return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
    })

    const pageMod = await importRouteModule<TransferSlipPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.props.current).toBe('/wallet/transfer-slip')
    await mountNode('zh-CN', pageEl)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.querySelector('a[href="/wallet"]')).not.toBeNull()

    // 未开通本地演示会话渲染 LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoEl = await pageMod.default()
    await mountNode('zh-CN', demoEl)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    // loading.tsx
    const loadingMod = await importRouteModule<{ default: ComponentType }>('loading.tsx')
    await mountNode('zh-CN', h(loadingMod.default))
    const loadingEl = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingEl.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://user:pwd@db.internal/wallet ${TENANT_UUID}`), {
      stack: 'Error: secret-wallet-stack\n    at /srv/wallet/secret.ts:19:3',
    })
    await mountNode('zh-CN', h(errorMod.default, { error: leakyErr, reset }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('secret-wallet-stack')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('5. 钱包概览三卡对接 GET /api/wallet/summary 无损 BigInt 展示，且在线直充区域诚实标注暂不开放', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '9007199254740999',
          frozenMinor: '125600',
          monthlyUsedMinor: '489050',
          actorRole: 'owner',
          updatedAt: '2026-12-17T08:30:00Z',
        })
      }
      return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })

    expect(mustQuery(host, '[data-summary-card="available"] [data-summary-value]').textContent).toBe('¥90,071,992,547,409.99')
    expect(mustQuery(host, '[data-summary-card="frozen"] [data-summary-value]').textContent).toBe('¥1,256.00')
    expect(mustQuery(host, '[data-summary-card="monthly-used"] [data-summary-value]').textContent).toBe('¥4,890.50')

    const onlineDirectSection = mustQuery(host, '[data-section="online-direct-topup"]')
    expect(onlineDirectSection.textContent).toContain('暂不开放，请使用对公转账凭证提交')
  })

  it('6. 硬性规则 1 · 未连接 / 404 / 501 / 503 时三卡统一显示 — 及清晰未连接原因，页面严禁出现 0、0.00 或 ¥0.00', async () => {
    const scenarios: readonly {
      readonly label: string
      readonly status: number
      readonly body: unknown
      readonly expectedCode: UnconnectedReasonCode
    }[] = [
      { label: 'connected=false payload', status: 200, body: { connected: false }, expectedCode: 'NOT_CONNECTED' },
      { label: 'HTTP 404', status: 404, body: { error: 'not_found' }, expectedCode: 'HTTP_404' },
      { label: 'HTTP 501', status: 501, body: { error: 'not_implemented' }, expectedCode: 'HTTP_501' },
      { label: 'HTTP 503', status: 503, body: { error: 'service_unavailable' }, expectedCode: 'HTTP_503' },
    ]

    for (const scenario of scenarios) {
      fetchMock.mockReset().mockImplementation(async () => jsonResponse(scenario.status, scenario.body))

      await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })

      for (const cardKey of ['available', 'frozen', 'monthly-used'] as const) {
        const valueText = mustQuery(host, `[data-summary-card="${cardKey}"] [data-summary-value]`).textContent?.trim()
        expect(valueText, `${scenario.label} -> ${cardKey} 必须为 —`).toBe('—')
      }

      const reasonBanner = mustQuery<HTMLElement>(host, '[data-summary-unconnected-reason]')
      expect(reasonBanner.getAttribute('data-unconnected-code')).toBe(scenario.expectedCode)
      expect((reasonBanner.textContent ?? '').trim().length).toBeGreaterThan(8)

      // 整个工作台页面严禁出现 0、0.00、¥0.00 或 CNY 0.00 误导商户
      const workbenchText = mustQuery(host, '[data-wallet-transfer-slip-workbench]').textContent ?? ''
      expect(workbenchText, `${scenario.label} 不得出现 ¥0.00`).not.toContain('¥0.00')
      expect(workbenchText, `${scenario.label} 不得出现 CNY 0.00`).not.toContain('CNY 0.00')
      expect(workbenchText, `${scenario.label} 不得出现 0.00`).not.toContain('0.00')
      expect(workbenchText, `${scenario.label} 不得出现任何数字 0`).not.toContain('0')
    }
  })

  it('7. 原生 <dialog> 提交转账凭证：无冗余 ARIA 属性、表单白名单校验零误发请求，且关闭（X / 取消 / Escape）焦点自动归还触发按钮', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '250000',
          frozenMinor: '15000',
          monthlyUsedMinor: '62000',
          actorRole: 'owner',
        })
      }
      return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })

    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-transfer-slip-dialog"]')
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await act(async () => triggerBtn.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.hasAttribute('role')).toBe(false)
    expect(dialog.hasAttribute('aria-modal')).toBe(false)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // 初次未交互时不应提前挂 aria-invalid="true"（MWG accessible-error-announcement）
    const amountInput = mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]')
    expect(amountInput.getAttribute('aria-invalid')).toBeNull()

    // 空提交 + 非法文件拦截，不得发出 POST /api/wallet/transfer-slips
    const fileInput = mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]')
    selectFileOnInput(fileInput, new File(['<svg></svg>'], 'malicious.svg', { type: 'image/svg+xml' }))
    setControlValue(amountInput, '0.00')

    const submitBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]')
    await act(async () => submitBtn.click())
    await flushUi()

    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(amountInput.getAttribute('aria-describedby')).toBeTruthy()
    expect(fileInput.getAttribute('aria-invalid')).toBe('true')
    const postCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/wallet/transfer-slips'))
    expect(postCalls).toHaveLength(0)

    // 1) 点击右上角关闭按钮 X -> 关闭并归焦触发按钮
    const closeXBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="close-transfer-slip"]')
    await act(async () => closeXBtn.click())
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    // 2) 再次打开后点击底部取消按钮 -> 关闭并归焦触发按钮
    await act(async () => triggerBtn.click())
    await flushUi()
    expect(dialog.open).toBe(true)
    const cancelBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="cancel-transfer-slip"]')
    await act(async () => cancelBtn.click())
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    // 3) 再次打开后按 Escape 键 -> 关闭并归焦触发按钮
    await act(async () => triggerBtn.click())
    await flushUi()
    expect(dialog.open).toBe(true)
    const activeInside = document.activeElement instanceof HTMLElement ? document.activeElement : dialog
    await act(async () => {
      activeInside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('8. 硬性规则 2a · 提交凭证回执 pending 态：展示脱敏提交凭证号与核对时效，待核对期间可用余额保持不变，关闭后归焦触发按钮', async () => {
    const postedBodies: Record<string, unknown>[] = []
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '300000',
          frozenMinor: '20000',
          monthlyUsedMinor: '50000',
          actorRole: 'finance',
        })
      }
      if (url.endsWith('/api/wallet/rates')) {
        return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
      }
      if (url.endsWith('/api/wallet/transfer-slips') && init?.method === 'POST') {
        postedBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return jsonResponse(201, {
          status: 'pending',
          receiptId: SLIP_UUID_PENDING,
          slipReferenceNo: 'BOC-20261217-7788',
          reviewSlaHours: 24,
          submittedAt: '2026-12-17T10:15:00Z',
        })
      }
      return jsonResponse(404, {})
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'finance' })

    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-transfer-slip-dialog"]')
    triggerBtn.focus()
    await act(async () => triggerBtn.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]'), '1580.65')
    setControlValue(mustQuery<HTMLSelectElement>(dialog, 'select[name="currency"]'), 'CNY')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]'), '宁波远航精密制造有限公司')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]'), 'BOC-20261217-7788')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="voucherCode"]'), 'VCH-20261217-A1')
    selectFileOnInput(
      mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]'),
      new File(['%PDF-1.7-mock'], 'boc-transfer-7788.pdf', { type: 'application/pdf' }),
    )

    await act(async () => mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]').click())
    await flushUi()

    expect(postedBodies).toHaveLength(1)
    const postedBody = postedBodies[0]
    expect(postedBody?.amountMinor).toBe('158065')
    expect(postedBody?.currency).toBe('CNY')
    expect(postedBody?.payerAccountName).toBe('宁波远航精密制造有限公司')
    expect(postedBody?.slipReferenceNo).toBe('BOC-20261217-7788')

    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    const receiptCard = mustQuery<HTMLElement>(host, '[data-receipt-card][data-receipt-state="pending"]')
    expect(receiptCard.textContent).toContain('待财务核对')
    expect(receiptCard.textContent).toContain('尚未入账')
    expect(mustQuery(receiptCard, '[data-receipt-ref]').textContent).toMatch(/^SLP-[A-Z2-9]{6}$/)
    expect(mustQuery(receiptCard, '[data-receipt-sla]').textContent).toContain('24')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 核对入账前可用余额严格保持 ¥3,000.00，不提前虚增
    expect(mustQuery(host, '[data-summary-card="available"] [data-summary-value]').textContent).toBe('¥3,000.00')
  })

  it('9. 硬性规则 2b · 提交凭证回执 duplicate 态：同一凭证号重复提交不重复入账，显式展示“该凭证已登记，未重复入账”并链接原凭证记录编号', async () => {
    let submitCount = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '500000',
          frozenMinor: '10000',
          monthlyUsedMinor: '80000',
          actorRole: 'owner',
        })
      }
      if (url.endsWith('/api/wallet/rates')) {
        return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
      }
      if (url.endsWith('/api/wallet/transfer-slips') && init?.method === 'POST') {
        submitCount += 1
        if (submitCount === 1) {
          return jsonResponse(201, {
            status: 'pending',
            receiptId: SLIP_UUID_ORIGINAL,
            slipReferenceNo: 'ICBC-20261217-9922',
            reviewSlaHours: 24,
            submittedAt: '2026-12-17T09:00:00Z',
          })
        }
        return jsonResponse(409, {
          status: 'duplicate',
          originalRecordId: SLIP_UUID_ORIGINAL,
          slipReferenceNo: 'ICBC-20261217-9922',
          originalSubmittedAt: '2026-12-17T09:00:00Z',
        })
      }
      return jsonResponse(404, {})
    })

    const model = await importRouteModule<TransferSlipModelModule>('transfer-slip-model.ts')
    const expectedOriginalRef = model.toShortWalletRef(SLIP_UUID_ORIGINAL, 'SLP')

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })
    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-transfer-slip-dialog"]')

    // 第一次提交：登记原凭证记录
    await act(async () => triggerBtn.click())
    await flushUi()
    let dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]'), '2000.00')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]'), '苏州华贸机电进出口有限公司')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]'), 'ICBC-20261217-9922')
    selectFileOnInput(mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]'), new File(['png-bytes'], 'icbc-9922.png', { type: 'image/png' }))
    await act(async () => mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]').click())
    await flushUi()

    // 第二次提交同一凭证流水号：触发 duplicate 回执
    await act(async () => triggerBtn.click())
    await flushUi()
    dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]'), '2000.00')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]'), '苏州华贸机电进出口有限公司')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]'), 'ICBC-20261217-9922')
    selectFileOnInput(mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]'), new File(['png-bytes'], 'icbc-9922.png', { type: 'image/png' }))
    await act(async () => mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]').click())
    await flushUi()

    const duplicateCard = mustQuery<HTMLElement>(host, '[data-receipt-card][data-receipt-state="duplicate"]')
    expect(duplicateCard.textContent).toContain('该凭证已登记，未重复入账')

    const originalLink = mustQuery<HTMLAnchorElement>(duplicateCard, 'a[data-duplicate-original-ref]')
    expect(originalLink.textContent).toContain(expectedOriginalRef)
    expect(originalLink.getAttribute('href')).toBe(`#slip-record-${expectedOriginalRef}`)
    expect(host.querySelector(`#slip-record-${expectedOriginalRef}`)).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 可用余额绝不重复入账
    expect(mustQuery(host, '[data-summary-card="available"] [data-summary-value]').textContent).toBe('¥5,000.00')
  })

  it('10. 硬性规则 2c · 提交凭证回执 matched 态：展示已核对入账、脱敏入账流水号、无损入账金额与入账时间', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '400000',
          frozenMinor: '10000',
          monthlyUsedMinor: '30000',
          actorRole: 'owner',
        })
      }
      if (url.endsWith('/api/wallet/rates')) {
        return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
      }
      if (url.endsWith('/api/wallet/transfer-slips') && init?.method === 'POST') {
        return jsonResponse(200, {
          status: 'matched',
          receiptId: SLIP_UUID_PENDING,
          slipReferenceNo: 'CMB-20261217-5566',
          ledgerEntryId: LEDGER_UUID_MATCHED,
          currency: 'CNY',
          creditedAmountMinor: '680050',
          creditedAt: '2026-12-17T11:20:00Z',
        })
      }
      return jsonResponse(404, {})
    })

    const model = await importRouteModule<TransferSlipModelModule>('transfer-slip-model.ts')
    const expectedLedgerNo = model.toShortWalletRef(LEDGER_UUID_MATCHED, 'LED')

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })
    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-transfer-slip-dialog"]')
    await act(async () => triggerBtn.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]'), '6800.50')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]'), '深圳海川智能装备股份有限公司')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]'), 'CMB-20261217-5566')
    selectFileOnInput(mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]'), new File(['jpeg-bytes'], 'cmb-5566.jpg', { type: 'image/jpeg' }))

    await act(async () => mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]').click())
    await flushUi()

    const matchedCard = mustQuery<HTMLElement>(host, '[data-receipt-card][data-receipt-state="matched"]')
    expect(matchedCard.textContent).toContain('已核对入账')
    expect(mustQuery(matchedCard, '[data-matched-ledger-no]').textContent).toBe(expectedLedgerNo)
    expect(mustQuery(matchedCard, '[data-matched-amount]').textContent).toBe('¥6,800.50')
    expect(mustQuery(matchedCard, '[data-matched-at]').textContent).toContain('2026-12-17 11:20 UTC')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('11. 提交飞行中防重连点禁用按钮，且提交失败（500 / 网络异常）保持抽屉打开、展示安全错误提示并完整保留草稿直接重试成功', async () => {
    const pendingResolvers: Array<(res: Response) => void> = []
    let postAttempt = 0

    fetchMock.mockImplementation((input, init) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return Promise.resolve(
          jsonResponse(200, {
            currency: 'CNY',
            availableMinor: '120000',
            frozenMinor: '5000',
            monthlyUsedMinor: '30000',
            actorRole: 'owner',
          }),
        )
      }
      if (url.endsWith('/api/wallet/rates')) {
        return Promise.resolve(jsonResponse(200, SAMPLE_RATES_PAYLOAD))
      }
      if (url.endsWith('/api/wallet/transfer-slips') && init?.method === 'POST') {
        postAttempt += 1
        if (postAttempt === 1) {
          return new Promise<Response>((resolve) => {
            pendingResolvers.push(resolve)
          })
        }
        return Promise.resolve(
          jsonResponse(201, {
            status: 'pending',
            receiptRef: 'SLP-RETRY88',
            slipReferenceNo: 'CCB-20261217-3344',
            reviewSlaHours: 24,
            submittedAt: '2026-12-17T12:00:00Z',
          }),
        )
      }
      return Promise.resolve(jsonResponse(404, {}))
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner' })
    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-transfer-slip-dialog"]')
    await act(async () => triggerBtn.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dialog="transfer-slip-drawer"]')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]'), '960.00')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]'), '厦门远东供应链有限公司')
    setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]'), 'CCB-20261217-3344')
    selectFileOnInput(mustQuery<HTMLInputElement>(dialog, 'input[name="voucherFile"]'), new File(['%PDF-1.7'], 'ccb-3344.pdf', { type: 'application/pdf' }))

    const submitBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="submit-transfer-slip"]')
    // 快速连续点击两次，必须只发出 1 次 POST 请求且按钮处于 disabled
    await act(async () => {
      submitBtn.click()
      submitBtn.click()
    })
    expect(submitBtn.disabled).toBe(true)
    expect(postAttempt).toBe(1)

    // 第一次返回 500 错误：保持弹窗打开、不伪造回执、完整保留草稿
    await act(async () => {
      pendingResolvers[0]?.(jsonResponse(500, { error: `internal postgres://secret ${TENANT_UUID}` }))
    })
    await flushUi()

    expect(dialog.open).toBe(true)
    expect(submitBtn.disabled).toBe(false)
    expect(host.querySelector('[data-receipt-card]')).toBeNull()
    const errAlert = mustQuery<HTMLElement>(dialog, '[role="alert"][data-submit-error]')
    expect(errAlert.textContent ?? '').not.toContain('postgres://')
    expect(errAlert.textContent ?? '').not.toMatch(RAW_UUID_RE)

    expect(mustQuery<HTMLInputElement>(dialog, 'input[name="amountMajor"]').value).toBe('960.00')
    expect(mustQuery<HTMLInputElement>(dialog, 'input[name="payerAccountName"]').value).toBe('厦门远东供应链有限公司')
    expect(mustQuery<HTMLInputElement>(dialog, 'input[name="slipReferenceNo"]').value).toBe('CCB-20261217-3344')

    // 直接点击重试 -> 第二次 POST 成功并生成回执
    await act(async () => submitBtn.click())
    await flushUi()
    expect(postAttempt).toBe(2)
    expect(dialog.open).toBe(false)
    expect(mustQuery(host, '[data-receipt-card][data-receipt-state="pending"] [data-receipt-ref]').textContent).toBe('SLP-RETRY88')
  })

  it('12. 硬性规则 3 · 仅 owner/finance 渲染提交按钮（viewer/editor/sales/403 完全不渲染按钮仅展示权限说明）+ 版本化价目表语义化 <table> + 英文零中文与 min-h-11 响应式布局', async () => {
    // A. 版本化价目表切换与语义化 <table>（含 <caption> 与 <th scope="col">）
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(200, {
          currency: 'CNY',
          availableMinor: '800000',
          frozenMinor: '40000',
          monthlyUsedMinor: '120000',
          actorRole: 'owner',
        })
      }
      return jsonResponse(200, SAMPLE_RATES_PAYLOAD)
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner', viewportMode: 'desktop' })
    const layoutGrid = mustQuery<HTMLElement>(host, '[data-layout-grid]')
    expect(layoutGrid.className).toContain('lg:grid-cols-12')

    const ratesTable = mustQuery<HTMLTableElement>(host, 'table[data-table="wallet-rates"]')
    expect(ratesTable.querySelector('caption')).not.toBeNull()
    const colHeaders = Array.from(ratesTable.querySelectorAll('thead th[scope="col"]'))
    expect(colHeaders.length).toBe(4)
    expect(ratesTable.textContent).toContain('¥1.80')
    expect(ratesTable.textContent).toContain('¥3.50')
    expect(ratesTable.textContent).toContain('2026-12-01')

    // 切换到历史版本 v2026.09
    const oldVersionBtn = mustQuery<HTMLButtonElement>(host, 'button[data-rate-version-select="v2026.09"]')
    await act(async () => oldVersionBtn.click())
    await flushUi()
    expect(oldVersionBtn.getAttribute('aria-pressed')).toBe('true')
    expect(ratesTable.textContent).toContain('¥2.20')
    expect(ratesTable.textContent).toContain('2026-09-01')

    // 校验所有按钮、输入框、下拉框具备 min-h-11（>=44px 触控目标）
    for (const control of Array.from(host.querySelectorAll<HTMLElement>('button, input, select'))) {
      expect(control.className, `控件缺少 min-h-11: ${control.tagName}`).toContain('min-h-11')
    }

    // B. 非 owner/finance 角色（viewer / editor / sales）及 403 严禁渲染提交按钮，仅展示只读权限边界说明
    for (const restrictedRole of ['viewer', 'editor', 'sales'] as const) {
      fetchMock.mockReset().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/api/wallet/summary')) {
          return jsonResponse(200, {
            currency: 'USD',
            availableMinor: '250000',
            frozenMinor: '10000',
            monthlyUsedMinor: '45000',
            actorRole: restrictedRole,
          })
        }
        return jsonResponse(200, SAMPLE_RATES_PAYLOAD_EN)
      })

      await mountWorkbench({ locale: 'en', actorRole: restrictedRole, viewportMode: 'mobile' })
      expect(host.querySelector('button[data-action="open-transfer-slip-dialog"]')).toBeNull()
      expect(host.querySelector('dialog[data-dialog="transfer-slip-drawer"]')).toBeNull()
      const boundary = mustQuery<HTMLElement>(host, '[data-permission-boundary="readonly"]')
      expect((boundary.textContent ?? '').trim().length).toBeGreaterThan(15)
      // 英文模式全页面零中文字符残留
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // C. 服务端返回 HTTP 403 时同样完全隐藏提交按钮并展示权限边界说明
    fetchMock.mockReset().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/wallet/summary')) {
        return jsonResponse(403, { error: 'forbidden' })
      }
      return jsonResponse(200, SAMPLE_RATES_PAYLOAD_EN)
    })
    await mountWorkbench({ locale: 'en', actorRole: 'owner' })
    expect(host.querySelector('button[data-action="open-transfer-slip-dialog"]')).toBeNull()
    expect(host.querySelector('[data-permission-boundary="readonly"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
