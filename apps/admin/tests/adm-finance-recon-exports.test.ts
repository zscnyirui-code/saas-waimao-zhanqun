// @vitest-environment happy-dom
// ADM-FINANCE-RECON-EXPORTS 独立验收测试（P1 · J2-03 TDD 先红后锁）：
// 1. 独占路径文件完整性、纯领域模型无 'use client'、Tokens v2 零硬编码色值、交互控件 min-h-11；
// 2. 双语 messages.zh-CN.json / messages.en.json 键结构 100% 递归对称、英文零中文残留、全量零内部规格或画框代号泄露；
// 3. loading.tsx 与 'use client' error.tsx 路由状态边界行为及错误脱敏；
// 4. page.tsx 服务端会话鉴权（requireSession）、未开通本地演示租户守卫（LocalDemoNotice）与 36 位 UUID 全量脱敏；
// 5. BigInt 整数最小货币单位无损计算与多币种汇总（USD/EUR/CNY 2 位小数、JPY 0 位小数、超 MAX_SAFE_INTEGER 零精度损失）；
// 6. CSV 表头与前 20 行结构化截断预览、防 CSV 公式注入（=、+、-、@ 自动单引号转义）、RFC 4180 转义与校验摘要；
// 7. GET /api/finance/settlements 日结（daily）/月结（monthly）、币种与账期多维筛选，1440px 语义化表格与 390px 移动卡片化；
// 8. 外部支付收单网关未接通（externalGatewayConnected=false 及 404/501/503）诚实降级说明，严禁伪造外部银行清算流水号；
// 9. 导出生命周期：就绪可生成 -> 生成进行中（防连点互斥锁 + 202 未完成轮询刷新） -> 已生成回执（脱敏编号、行数、校验摘要与 CSV 下载）；
// 10. 导出生命周期：500 生成失败保留全部筛选参数并支持一键重试恢复；
// 11. 导出生命周期：非财务/所有者角色（如 sales）与 HTTP 403 财务角色门禁阻断（隐藏导出按钮并展示角色门禁说明）；
// 12. 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄露与全部交互控件 >=44px（min-h-11）。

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
const RECON_DIR = resolve(HERE, '../src/app/finance/reconciliation-exports')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type ReconPeriodType = 'daily' | 'monthly'
type ReconPeriodFilter = 'all' | ReconPeriodType
type ReconSourceChannelMode = 'EXTERNAL_GATEWAY' | 'INTERNAL_LEDGER_ONLY'

interface SettlementReportItemInput {
  readonly id: string
  readonly periodType?: ReconPeriodType | string
  readonly billingPeriod: string
  readonly currency: string
  readonly grossMinor: bigint | number | string
  readonly refundMinor?: bigint | number | string
  readonly feeMinor?: bigint | number | string
  readonly netMinor?: bigint | number | string | null
  readonly transactionCount?: number
  readonly counterpartyLabel?: string | null
  readonly sourceMode?: ReconSourceChannelMode | string
  readonly externalClearingRef?: string | null
  readonly settledAt?: string | null
}

interface NormalizedSettlementItem {
  readonly shortRef: string
  readonly periodType: ReconPeriodType
  readonly billingPeriod: string
  readonly currency: string
  readonly grossMinor: bigint
  readonly refundMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
  readonly transactionCount: number
  readonly counterpartyLabel: string
  readonly sourceMode: ReconSourceChannelMode
  readonly externalClearingRef: string | null
  readonly settledAt: string | null
}

interface ReconFilterCriteria {
  readonly periodType: ReconPeriodFilter
  readonly currency: string
  readonly billingPeriod: string
}

interface CurrencySummaryBucket {
  readonly currency: string
  readonly reportCount: number
  readonly transactionCount: number
  readonly grossMinor: bigint
  readonly refundMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
}

interface CsvPreviewTable {
  readonly headers: readonly string[]
  readonly previewRows: readonly (readonly string[])[]
  readonly totalRowCount: number
  readonly truncatedCount: number
  readonly csvText: string
  readonly checksumDigest: string
}

interface ReconExportsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly actorRole?: string
  readonly autoFetch?: boolean
  readonly initialSettlements?: readonly SettlementReportItemInput[]
  readonly initialExternalGatewayConnected?: boolean
}

interface ReconExportsWorkbenchModule {
  readonly ReconExportsWorkbench: ComponentType<ReconExportsWorkbenchProps>
}

interface FinanceReconExportsPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface ReconExportsModelModule {
  readonly FINANCE_EXPORT_ROLES: readonly string[]
  readonly MAX_CSV_PREVIEW_ROWS: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortReconRef: (rawId: string, prefix?: 'STL' | 'EXP' | 'TXN' | 'WSP' | 'SCP' | 'ORD' | 'REF') => string
  readonly buildWorkspaceRef: (rawTenantId?: string) => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly canExportFinanceReconciliation: (role?: string | null) => boolean
  readonly isExplicitlyForbiddenExportRole: (role?: string | null) => boolean
  readonly normalizeCurrencyCode: (raw?: string | null) => string
  readonly toSignedMinorBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly toNonNegativeMinorBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly computeNetSettlementMinor: (grossMinor: bigint, refundMinor: bigint, feeMinor: bigint) => bigint
  readonly formatMinorAmount: (minor: bigint | number | string, currency?: string, locale?: EnabledAdminLocale) => string
  readonly formatMinorToPlainMajor: (minor: bigint | number | string, currency?: string) => string
  readonly formatMinorToCsvAmount: (minor: bigint | number | string, currency?: string) => string
  readonly sanitizeCsvCell: (raw: string) => string
  readonly encodeCsvField: (raw: string) => string
  readonly normalizeSettlementItem: (input: SettlementReportItemInput, options?: { readonly externalGatewayConnected?: boolean }) => NormalizedSettlementItem
  readonly filterSettlementItems: (items: readonly NormalizedSettlementItem[], filter: ReconFilterCriteria) => NormalizedSettlementItem[]
  readonly summarizeSettlementsByCurrency: (items: readonly NormalizedSettlementItem[]) => CurrencySummaryBucket[]
  readonly buildSettlementCsvPreview: (
    items: readonly NormalizedSettlementItem[],
    options: {
      readonly headers: readonly string[]
      readonly periodLabels: Readonly<Record<ReconPeriodType, string>>
      readonly internalLedgerLabel: string
    },
  ) => CsvPreviewTable
  readonly computeCsvChecksumDigest: (csvText: string) => string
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

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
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

const SAMPLE_SETTLEMENTS: readonly SettlementReportItemInput[] = [
  {
    id: '4e9a1c20-6b12-4d8e-9a11-77f2049e8821',
    periodType: 'daily',
    billingPeriod: '2026-12-17',
    currency: 'USD',
    grossMinor: '250075',
    refundMinor: '15025',
    feeMinor: '5050',
    transactionCount: 8,
    counterpartyLabel: 'Nordic CNC Batch (order 8b12d440-1c22-4e98-9a2b-66d011223344)',
    sourceMode: 'INTERNAL_LEDGER_ONLY',
    externalClearingRef: 'FAKE-CLR-SHOULD-NEVER-APPEAR',
    settledAt: '2026-12-17T08:30:00.000Z',
  },
  {
    id: '7c31a2b4-5e6f-4a70-8b91-c2d3e4f5a602',
    periodType: 'daily',
    billingPeriod: '2026-12-16',
    currency: 'USD',
    grossMinor: '100025',
    refundMinor: '0',
    feeMinor: '2000',
    transactionCount: 3,
    counterpartyLabel: 'Alpine Valve Supply GmbH',
    sourceMode: 'INTERNAL_LEDGER_ONLY',
    settledAt: '2026-12-16T23:50:00.000Z',
  },
  {
    id: '2a11b2c3-4d5e-4f60-9a81-112233445566',
    periodType: 'monthly',
    billingPeriod: '2026-12',
    currency: 'JPY',
    grossMinor: '158900',
    refundMinor: '8900',
    feeMinor: '3000',
    transactionCount: 14,
    counterpartyLabel: 'Osaka Precision Robotics Co.',
    sourceMode: 'INTERNAL_LEDGER_ONLY',
    settledAt: '2026-12-17T01:00:00.000Z',
  },
  {
    id: '9b33c4d5-6e7f-4a80-8b92-998877665544',
    periodType: 'monthly',
    billingPeriod: '2026-11',
    currency: 'EUR',
    grossMinor: '420050',
    refundMinor: '20000',
    feeMinor: '8005',
    transactionCount: 11,
    counterpartyLabel: 'Rhine Industrial Packaging BV',
    sourceMode: 'INTERNAL_LEDGER_ONLY',
    settledAt: '2026-11-30T23:55:00.000Z',
  },
]

describe('ADM-FINANCE-RECON-EXPORTS · 财务日结月结对账报表预览、无损 BigInt 汇总、五态导出回执与财务角色门禁', () => {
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

    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/finance/settlements')) {
        return new Response(
          JSON.stringify({
            externalGatewayConnected: false,
            items: SAMPLE_SETTLEMENTS.map((item) => ({
              ...item,
              grossMinor: String(item.grossMinor),
              refundMinor: String(item.refundMinor ?? '0'),
              feeMinor: String(item.feeMinor ?? '0'),
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 })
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
    while (document.body.firstChild) {
      document.body.firstChild.remove()
    }
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: ReconExportsWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { ReconExportsWorkbench } = await loadReconModule<ReconExportsWorkbenchModule>('recon-exports-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(ReconExportsWorkbench, props)))
    })
    await flushUi()
  }

  async function mountReconPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadReconModule<FinanceReconExportsPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/finance/reconciliation-exports')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('1. 独占路径文件完整性、纯模型无 use client、Tokens v2 零硬编码色值及双语键集 100% 递归对称零内部代号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'recon-exports-model.ts',
      'recon-exports-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(RECON_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(RECON_DIR, 'recon-exports-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(RECON_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const workbenchSrc = readFileSync(join(RECON_DIR, 'recon-exports-workbench.tsx'), 'utf8').trimStart()
    expect(workbenchSrc).toMatch(/^['"]use client['"]/)

    const forbiddenInternalRe =
      /\b(?:UI-MB-\d+[a-z]?|UI-DK-\d+|XM|F0[0-9]|F1[0-6]|RM\d+|B-\d{3}|A3-\d+|B2-\d+|C9-\d+|L09|L12|R3|O\d+(?:\.\d+)?|I1|I3|ADM-FINANCE-RECON-EXPORTS)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/

    const entries = readdirSync(RECON_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(RECON_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${fileName} 禁止泄露内部规格或画框代号`).not.toMatch(forbiddenInternalRe)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止 rgb/hsl、任意像素字号与非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\btext-\[[0-9.]+(?:px|rem|em)\]|\b(?:bg-black|bg-white|text-white|text-black|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|emerald-\d+|green-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(RECON_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(RECON_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k}`).not.toMatch(forbiddenInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k}`).not.toMatch(forbiddenInternalRe)
    }
  })

  it('2. loading.tsx 与 error.tsx 路由边界具备无障碍属性、min-h-11 重试动作且绝不泄露原始错误堆栈或数据库凭据', async () => {
    const loadingMod = await loadReconModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadReconModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: Object.assign(new Error('FATAL postgres://recon_user:secret@db.internal/ledger SELECT * FROM settlements'), {
              digest: 'DIGEST_RECON_500',
            }),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('SELECT * FROM settlements')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('3. page.tsx 强制执行 requireSession 鉴权、未开通本地演示会话隔离（LocalDemoNotice）且全页零 36 位 UUID 透传', async () => {
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadReconModule<FinanceReconExportsPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountReconPage('zh-CN')
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.innerHTML).not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveMain = await mountReconPage('zh-CN')
    expect(liveMain.querySelector('[data-workbench="finance-recon-exports"]')).not.toBeNull()
    expect(liveMain.querySelector('a[href="/quotes"]')?.className).toContain('min-h-11')
    expect(liveMain.querySelector('a[href="/wallet"]')?.className).toContain('min-h-11')
    expect(liveMain.textContent).not.toMatch(RAW_UUID_RE)
    expect(liveMain.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('4. 纯领域模型：BigInt 最小货币单位无损运算汇总、USD/EUR/CNY 2 位与 JPY 0 位格式化（含超 MAX_SAFE_INTEGER 大整数精度）', async () => {
    const model = await loadReconModule<ReconExportsModelModule>('recon-exports-model.ts')

    // 2 位小数币种与 0 位小数币种精确格式化
    expect(model.formatMinorAmount(0n, 'USD', 'zh-CN')).toBe('USD 0.00')
    expect(model.formatMinorAmount(1234567n, 'USD', 'en')).toBe('USD 12,345.67')
    expect(model.formatMinorAmount(842005n, 'EUR', 'en')).toBe('EUR 8,420.05')
    expect(model.formatMinorAmount(6500080n, 'CNY', 'zh-CN')).toBe('CNY 65,000.80')
    expect(model.formatMinorAmount(-5005n, 'USD', 'en')).toBe('USD -50.05')
    expect(model.formatMinorAmount(158900n, 'JPY', 'en')).toBe('JPY 158,900')
    expect(model.formatMinorAmount(0n, 'JPY', 'zh-CN')).toBe('JPY 0')
    expect(model.formatMinorToPlainMajor(158900n, 'JPY')).toBe('158900')
    expect(model.formatMinorToPlainMajor(230000n, 'USD')).toBe('2300.00')

    // 超 Number.MAX_SAFE_INTEGER (9_007_199_254_740_991) 的无损 BigInt 运算与格式化
    const hugeJpyMinor = 9_007_199_254_740_993n
    expect(model.formatMinorAmount(hugeJpyMinor, 'JPY', 'en')).toBe('JPY 9,007,199,254,740,993')
    const hugeUsdMinor = 900_719_925_474_099_375n
    expect(model.formatMinorAmount(hugeUsdMinor, 'USD', 'en')).toBe('USD 9,007,199,254,740,993.75')

    // 净结算金额 = 收款总额 - 退款抵扣 - 手续费（纯 BigInt，严禁浮点）
    expect(model.computeNetSettlementMinor(250075n, 15025n, 5050n)).toBe(230000n)
    expect(model.computeNetSettlementMinor(10000n, 12000n, 500n)).toBe(-2500n)

    // 按币种分组无损汇总（绝不跨币种混加）
    const normalized = SAMPLE_SETTLEMENTS.map((item) => model.normalizeSettlementItem(item, { externalGatewayConnected: false }))
    const buckets = model.summarizeSettlementsByCurrency(normalized)
    const usdBucket = buckets.find((b) => b.currency === 'USD')
    const jpyBucket = buckets.find((b) => b.currency === 'JPY')
    const eurBucket = buckets.find((b) => b.currency === 'EUR')

    expect(usdBucket).toEqual({
      currency: 'USD',
      reportCount: 2,
      transactionCount: 11,
      grossMinor: 350100n,
      refundMinor: 15025n,
      feeMinor: 7050n,
      netMinor: 328025n,
    })
    expect(jpyBucket).toEqual({
      currency: 'JPY',
      reportCount: 1,
      transactionCount: 14,
      grossMinor: 158900n,
      refundMinor: 8900n,
      feeMinor: 3000n,
      netMinor: 147000n,
    })
    expect(eurBucket?.netMinor).toBe(392045n)
  })

  it('5. 纯领域模型：CSV 表头与前 20 行结构化截断预览、防 CSV 公式注入（=、+、-、@ 自动转义）与 36 位 UUID 全脱敏', async () => {
    const model = await loadReconModule<ReconExportsModelModule>('recon-exports-model.ts')

    expect(model.MAX_CSV_PREVIEW_ROWS).toBe(20)
    expect(model.sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0")
    expect(model.sanitizeCsvCell('+SUM(A1:A10)')).toBe("'+SUM(A1:A10)")
    expect(model.sanitizeCsvCell('-2+3+IMPORTDATA()')).toBe("'-2+3+IMPORTDATA()")
    expect(model.sanitizeCsvCell('@HYPERLINK("https://evil.example")')).toBe('\'@HYPERLINK("https://evil.example")')
    expect(model.sanitizeCsvCell('  =1+1')).toBe("'  =1+1")
    expect(model.sanitizeCsvCell('Safe Industrial Co., Ltd.')).toBe('Safe Industrial Co., Ltd.')

    const dangerousPayloads = [
      '=HYPERLINK("http://malicious.invalid","Click")',
      '+cmd|"/c calc"!A0',
      '-100+SUM(B1:B9)',
      '@IMPORTXML("http://malicious.invalid")',
    ]

    const twentyFiveItems = Array.from({ length: 25 }, (_, idx) =>
      model.normalizeSettlementItem(
        {
          id: `550e8400-e29b-41d4-a716-4466554400${String(idx).padStart(2, '0')}`,
          periodType: idx % 2 === 0 ? 'daily' : 'monthly',
          billingPeriod: idx % 2 === 0 ? `2026-12-${String((idx % 17) + 1).padStart(2, '0')}` : '2026-12',
          currency: idx % 3 === 0 ? 'JPY' : 'USD',
          grossMinor: BigInt(100000 + idx * 100),
          refundMinor: 500n,
          feeMinor: 250n,
          transactionCount: 2,
          counterpartyLabel:
            idx < dangerousPayloads.length ? `${dangerousPayloads[idx]} (ref 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d)` : `Merchant Batch #${idx + 1}`,
        },
        { externalGatewayConnected: false },
      ),
    )

    const preview = model.buildSettlementCsvPreview(twentyFiveItems, {
      headers: ['报表编号', '周期类型', '账期', '币种', '收款总额', '退款抵扣', '手续费', '净结算金额', '交易对手与摘要', '清算来源'],
      periodLabels: { daily: '日结', monthly: '月结' },
      internalLedgerLabel: '站内账本流水（外部未接入）',
    })

    expect(preview.totalRowCount).toBe(25)
    expect(preview.previewRows).toHaveLength(20)
    expect(preview.truncatedCount).toBe(5)
    expect(preview.headers).toHaveLength(10)

    // 前 4 行公式注入文本均已被单引号安全转义，且任何单元格不以裸 = / + / - / @ 开头
    for (let i = 0; i < 4; i += 1) {
      const counterpartyCell = preview.previewRows[i]?.[8] ?? ''
      expect(counterpartyCell.startsWith("'")).toBe(true)
      expect(counterpartyCell).not.toMatch(RAW_UUID_RE)
    }
    for (const row of preview.previewRows) {
      for (const cell of row) {
        expect(cell).not.toMatch(/^[\t\r ]*[=+\-@]/)
        expect(cell).not.toMatch(RAW_UUID_RE)
      }
    }

    // 完整 CSV 文本包含表头 + 25 行数据（共 26 行），零原始 UUID，且生成确定性校验摘要
    const csvLines = preview.csvText.trim().split('\n')
    expect(csvLines).toHaveLength(26)
    expect(preview.csvText).not.toMatch(RAW_UUID_RE)
    expect(preview.checksumDigest).toMatch(/^CHK-[A-Z0-9]{8}$/)
  })

  it('6. 日结/月结、币种与账期多维筛选 + 1440px 语义表格与 390px 移动卡片化同步更新汇总与 CSV 预览', async () => {
    await mountWorkbench({ locale: 'zh-CN', actorRole: 'finance', autoFetch: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const table = mustQuery<HTMLTableElement>(host, 'table[data-slot="settlements-table"]')
    expect(table.querySelector('caption')).not.toBeNull()
    expect(table.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(6)
    expect(table.className).toContain('md:table')
    expect(table.querySelectorAll('tbody tr[data-slot="settlement-row"]')).toHaveLength(4)
    expect(table.querySelectorAll('tbody th[scope="row"]')).toHaveLength(4)

    // 初始展示 USD 2 位小数与 JPY 0 位小数
    expect(host.textContent).toContain('USD 3,280.25')
    expect(host.textContent).toContain('JPY 147,000')
    expect(host.textContent).not.toContain('JPY 147,000.00')

    // 筛选日结（daily） -> 仅保留 2 条 USD 日结
    const periodSelect = mustQuery<HTMLSelectElement>(host, 'select[name="periodType"]')
    await act(async () => {
      setControlValue(periodSelect, 'daily')
    })
    expect(host.querySelectorAll('tr[data-slot="settlement-row"]')).toHaveLength(2)
    expect(host.querySelectorAll('tr[data-slot="csv-preview-row"]')).toHaveLength(2)

    // 进一步按账期 2026-12-17 过滤 -> 仅保留 1 条（净结算 USD 2,300.00）
    const billingInput = mustQuery<HTMLInputElement>(host, 'input[name="billingPeriod"]')
    await act(async () => {
      setControlValue(billingInput, '2026-12-17')
    })
    expect(host.querySelectorAll('tr[data-slot="settlement-row"]')).toHaveLength(1)
    const usdCard = mustQuery<HTMLElement>(host, '[data-slot="currency-summary-card"][data-currency="USD"]')
    expect(usdCard.textContent).toContain('USD 2,300.00')

    // 切换月结（monthly） + JPY + 清空账期 -> 仅保留 1 条 JPY 月结
    const currencySelect = mustQuery<HTMLSelectElement>(host, 'select[name="currency"]')
    await act(async () => {
      setControlValue(periodSelect, 'monthly')
      setControlValue(currencySelect, 'JPY')
      setControlValue(billingInput, '')
    })
    const rows = host.querySelectorAll('tr[data-slot="settlement-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain('JPY 158,900')
    expect(rows[0]?.textContent).toContain('JPY 147,000')
  })

  it('7. 外部收单网关未接通（externalGatewayConnected=false 及 404/501/503）诚实标注站内账本预览且严禁伪造外部银行清算流水号', async () => {
    // 场景 A：200 返回 externalGatewayConnected=false，即使原始输入带 externalClearingRef 也必须剥离，不得展示伪造银行清算流水号
    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner', autoFetch: true })
    const honestyBanner = mustQuery<HTMLElement>(host, '[data-state="external-gateway-unconnected"]')
    expect(honestyBanner.textContent).toContain('当前基于站内账本流水生成预览，外部支付渠道结算单尚未接入')
    expect(host.textContent).not.toContain('FAKE-CLR-SHOULD-NEVER-APPEAR')

    // 场景 B：接口返回 503（外部通道服务未接通/不可用）时同样诚实提示站内账本预览，不崩溃且不伪造清算流水号
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'GATEWAY_UNAVAILABLE' }), { status: 503 }))
    await mountWorkbench({
      locale: 'zh-CN',
      actorRole: 'finance',
      autoFetch: true,
      initialSettlements: SAMPLE_SETTLEMENTS.slice(0, 2),
      initialExternalGatewayConnected: false,
    })
    const degradedBanner = mustQuery<HTMLElement>(host, '[data-state="external-gateway-unconnected"]')
    expect(degradedBanner.textContent).toContain('当前基于站内账本流水生成预览，外部支付渠道结算单尚未接入')
    expect(host.textContent).not.toContain('FAKE-CLR-SHOULD-NEVER-APPEAR')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('8. 导出生命周期：就绪可生成 -> 生成进行中（防连点互斥锁 + 202 未完成轮询刷新） -> 已生成回执（脱敏编号、行数、校验摘要与 CSV 下载）', async () => {
    let resolvePost!: (res: Response) => void
    let postCallCount = 0
    let pollCallCount = 0

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url.includes('/api/finance/settlements/exports/')) {
        pollCallCount += 1
        return new Response(
          JSON.stringify({
            status: 'completed',
            exportId: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
            generatedAt: '2026-12-17T10:15:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (method === 'POST' && url.endsWith('/api/finance/settlements/exports')) {
        postCallCount += 1
        return await new Promise<Response>((resolve) => {
          resolvePost = resolve
        })
      }
      return new Response(
        JSON.stringify({
          externalGatewayConnected: false,
          items: SAMPLE_SETTLEMENTS,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'finance', autoFetch: true })

    // 态 1：就绪可生成
    const rootEl = mustQuery<HTMLElement>(host, '[data-workbench="finance-recon-exports"]')
    expect(rootEl.getAttribute('data-export-phase')).toBe('ready')
    const generateBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="generate-export"]')
    expect(generateBtn.disabled).toBe(false)
    expect(generateBtn.className).toContain('min-h-11')

    // 快速连续点击 3 次 -> 防连点互斥锁确保仅发出 1 次 POST 请求
    await act(async () => {
      generateBtn.click()
      generateBtn.click()
      generateBtn.click()
    })
    expect(postCallCount).toBe(1)
    expect(rootEl.getAttribute('data-export-phase')).toBe('generating')
    expect(generateBtn.disabled).toBe(true)
    expect(generateBtn.getAttribute('aria-busy')).toBe('true')

    // 返回 202 异步处理中 -> 保持 generating 未完成态并展示轮询/刷新状态按钮
    await act(async () => {
      resolvePost(
        new Response(
          JSON.stringify({
            status: 'processing',
            exportId: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
            pollAfterSeconds: 3,
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      )
    })
    await flushUi()

    expect(rootEl.getAttribute('data-export-phase')).toBe('generating')
    const generatingNotice = mustQuery<HTMLElement>(host, '[data-state="export-generating"]')
    expect(generatingNotice.textContent).not.toMatch(RAW_UUID_RE)
    expect(generatingNotice.textContent).toMatch(/EXP-[A-Z0-9]{6}/)

    // 态 2 -> 态 3：点击刷新导出状态，轮询返回 completed 后进入已生成回执态
    const pollBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="poll-export-status"]')
    expect(pollBtn.className).toContain('min-h-11')
    await act(async () => {
      pollBtn.click()
    })
    await flushUi()

    expect(pollCallCount).toBe(1)
    expect(rootEl.getAttribute('data-export-phase')).toBe('completed')
    const receiptSection = mustQuery<HTMLElement>(host, '[data-section="export-receipt"]')
    expect(receiptSection.textContent).toMatch(/EXP-[A-Z0-9]{6}/)
    expect(receiptSection.textContent).toContain('4')
    expect(receiptSection.textContent).toMatch(/CHK-[A-Z0-9]{8}/)
    expect(receiptSection.textContent).not.toMatch(RAW_UUID_RE)

    const downloadBtn = mustQuery<HTMLButtonElement>(receiptSection, 'button[data-action="download-csv"]')
    expect(downloadBtn.className).toContain('min-h-11')
    expect(downloadBtn.getAttribute('data-download-filename')).toMatch(/\.csv$/)
  })

  it('9. 导出生命周期：500 生成失败严格保留全部筛选参数并支持一键重试成功生成回执', async () => {
    const submittedBodies: Array<Record<string, unknown>> = []
    let exportAttempt = 0

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.endsWith('/api/finance/settlements/exports')) {
        exportAttempt += 1
        submittedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        if (exportAttempt === 1) {
          return new Response(JSON.stringify({ error: 'EXPORT_WORKER_FAILURE' }), { status: 500 })
        }
        return new Response(
          JSON.stringify({
            status: 'completed',
            exportId: 'd94a4180-65aa-42ec-a945-5fd21dec9999',
            generatedAt: '2026-12-17T11:00:00.000Z',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ externalGatewayConnected: false, items: SAMPLE_SETTLEMENTS }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    await mountWorkbench({ locale: 'zh-CN', actorRole: 'owner', autoFetch: true })

    const periodSelect = mustQuery<HTMLSelectElement>(host, 'select[name="periodType"]')
    const currencySelect = mustQuery<HTMLSelectElement>(host, 'select[name="currency"]')
    const billingInput = mustQuery<HTMLInputElement>(host, 'input[name="billingPeriod"]')

    await act(async () => {
      setControlValue(periodSelect, 'monthly')
      setControlValue(currencySelect, 'JPY')
      setControlValue(billingInput, '2026-12')
    })

    const generateBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="generate-export"]')
    await act(async () => {
      generateBtn.click()
    })
    await flushUi()

    // 态 5：生成失败，显示 role="alert"，且筛选控件值 100% 保留未丢失
    const rootEl = mustQuery<HTMLElement>(host, '[data-workbench="finance-recon-exports"]')
    expect(rootEl.getAttribute('data-export-phase')).toBe('failed')
    const failedAlert = mustQuery<HTMLElement>(host, '[data-state="export-failed"]')
    expect(failedAlert.getAttribute('role')).toBe('alert')
    expect(periodSelect.value).toBe('monthly')
    expect(currencySelect.value).toBe('JPY')
    expect(billingInput.value).toBe('2026-12')

    // 点击一键重试 -> 携带完全相同的筛选参数重新请求并成功生成回执
    const retryBtn = mustQuery<HTMLButtonElement>(failedAlert, 'button[data-action="retry-export"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(exportAttempt).toBe(2)
    expect(submittedBodies[0]).toMatchObject({ periodType: 'monthly', currency: 'JPY', billingPeriod: '2026-12' })
    expect(submittedBodies[1]).toMatchObject({ periodType: 'monthly', currency: 'JPY', billingPeriod: '2026-12' })
    expect(rootEl.getAttribute('data-export-phase')).toBe('completed')
    expect(host.querySelector('[data-section="export-receipt"]')).not.toBeNull()
  })

  it('10. 导出生命周期：非财务/所有者角色（sales）与 HTTP 403 财务角色门禁阻断，隐藏导出按钮并展示清晰角色说明', async () => {
    // 场景 A：前端已知非财务角色（sales）直接阻断，零导出按钮且不发起越权请求
    await mountWorkbench({ locale: 'zh-CN', actorRole: 'sales', autoFetch: true })
    const rootSales = mustQuery<HTMLElement>(host, '[data-workbench="finance-recon-exports"]')
    expect(rootSales.getAttribute('data-export-phase')).toBe('forbidden')
    expect(host.querySelector('[data-state="export-forbidden"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="generate-export"]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 场景 B：接口返回 HTTP 403 -> 动态进入 forbidden 财务门禁态并隐藏导出按钮
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'FORBIDDEN_FINANCE_ROLE_REQUIRED' }), { status: 403 }))
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    const root403 = mustQuery<HTMLElement>(host, '[data-workbench="finance-recon-exports"]')
    expect(root403.getAttribute('data-export-phase')).toBe('forbidden')
    const gateCard = mustQuery<HTMLElement>(host, '[data-state="export-forbidden"]')
    expect(gateCard.textContent).toContain('403')
    expect(host.querySelector('button[data-action="generate-export"]')).toBeNull()
  })

  it('11. 英文（en）全链路（22 行截断 CSV 预览、外部未接通提示与导出回执）零中文残留、零 36 位 UUID 泄露且交互控件全部 min-h-11', async () => {
    const twentyTwoRows: SettlementReportItemInput[] = Array.from({ length: 22 }, (_, i) => ({
      id: `660e8400-e29b-41d4-a716-4466554400${String(i).padStart(2, '0')}`,
      periodType: i % 2 === 0 ? 'daily' : 'monthly',
      billingPeriod: i % 2 === 0 ? '2026-12-17' : '2026-12',
      currency: i % 2 === 0 ? 'USD' : 'JPY',
      grossMinor: String(50000 + i * 250),
      refundMinor: '1000',
      feeMinor: '500',
      transactionCount: 4,
      counterpartyLabel: i === 0 ? '=SUM(1,2) Global Buyer 123e4567-e89b-12d3-a456-426614174000' : `Global Buyer #${i + 1}`,
      sourceMode: 'INTERNAL_LEDGER_ONLY',
      settledAt: '2026-12-17T09:00:00.000Z',
    }))

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.endsWith('/api/finance/settlements/exports')) {
        return new Response(
          JSON.stringify({
            status: 'completed',
            exportId: '770e8400-e29b-41d4-a716-446655440099',
            generatedAt: '2026-12-17T12:00:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ externalGatewayConnected: false, items: twentyTwoRows }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    await mountWorkbench({ locale: 'en', actorRole: 'finance', autoFetch: true })

    // CSV 预览严格截断为前 20 行
    expect(host.querySelectorAll('tr[data-slot="csv-preview-row"]')).toHaveLength(20)

    const generateBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="generate-export"]')
    await act(async () => {
      generateBtn.click()
    })
    await flushUi()

    expect(host.querySelector('[data-section="export-receipt"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 校验所有可见交互控件均满足 >=44px (min-h-11)
    const controls = host.querySelectorAll<HTMLElement>('button, a[href], input, select')
    expect(controls.length).toBeGreaterThanOrEqual(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件 ${ctrl.tagName} 缺少 min-h-11`).toContain('min-h-11')
    }
  })
})
