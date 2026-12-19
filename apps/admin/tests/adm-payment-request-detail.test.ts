// @vitest-environment happy-dom
// ADM-PAYMENT-REQUEST-DETAIL（UI-PAY-07 / UI-DK-04b / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/quotes/payments/[requestId]/** 文件完备、纯 RSC 领域模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义色板/零 100vw、原生 <dialog> + showModal 零冗余 role/aria-modal、loading/error 边界与双语字典 100% 递归对称；
// 2. 纯领域模型：BigInt 整数最小货币单位按语言与币种格式化（zh-CN 使用 ¥/US$/JP¥ 等本地货币符号，en 使用 CNY/USD/JPY/KWD 3 位代码，支持 >53 位超大整数）、
//    36 位 UUID 全量确定性脱敏、状态时间线（创建 → 已发送 → 已查看 → 已付 / 部分付 / 过期 / 取消）推导、角色门禁与 OX01 6 位数字 TOTP 校验；
// 3. D26 主工作台与 RSC 路由：requireSession 鉴权、LocalDemoNotice 守卫、AppShell 挂载、里程碑/到期日/链接属性（E3-03）/状态时间线/事件日志完整展示，
//    接线 GET /api/payment-requests/[requestId]/status 与详情接口，404/501 时诚实展示“未接入 / unconnected”降级态（绝不伪造成功或假空），403 无权态与 500 重试态；
// 4. 6 × 4 = 24 个操作态完整变体矩阵（data-pr-action × data-pr-state）：
//    copy / share / remind / edit / offline / cancel 六个动作逐一走通 confirm → loading → error（可重试）→ loading → receipt 四态，
//    全部 24 种 DOM 组合逐一精确断言，且 receipt 回执含脱敏请求短编号（PRQ-******）零原始 UUID；
// 5. 角色权限门禁：非财务角色（sales / viewer / editor）禁止执行“标记线下收款（offline）”（按钮禁用并展示明确原因，点击 0 请求），只读 viewer 全部写动作禁用并说明原因，财务角色（finance / owner / admin）正常执行；
// 6. 高危动作（cancel 取消与 edit 编辑）双重门禁：必须勾选二次确认并通过 OX01 6 位数字 TOTP 二次验证，未勾选或 TOTP 格式错误/校验拒绝时展示无障碍错误且 0 写请求发出；
// 7. RD26 收款通道受限横幅与 B-008 发信通道未连接诚实门禁：B-007 无可用支付通道时展示 RD26 受限横幅（含原因与前往 /settings/payments 指引）并禁用 share 与 remind；B-008 无发信凭据时 remind 诚实显示“发信通道未连接”；
// 8. 状态轮询可见性节流：document.hidden === true 时自动暂停轮询（0 次 /status 请求），切换回可见时立即恢复轮询并同步最新状态；
// 9. 原生 <dialog> Escape 关闭与焦点归还、1440px 桌面 / 390px 移动底部弹层双形态无横向溢出、英文（en）零中文残留、零 36 位 UUID 泄漏与全部交互控件 min-h-11（>=44px）。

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
const DETAIL_DIR = resolve(HERE, '../src/app/quotes/payments/[requestId]')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type PaymentRequestAction = 'copy' | 'share' | 'remind' | 'edit' | 'offline' | 'cancel'
type PaymentRequestActionState = 'confirm' | 'loading' | 'receipt' | 'error'
type ViewerRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'

interface PaymentRequestEventInput {
  readonly id: string
  readonly type: string
  readonly actorLabel?: string | null
  readonly summary?: string | null
  readonly occurredAtIso: string
}

interface PaymentRequestLinkAttributesInput {
  readonly checkoutUrl?: string | null
  readonly domain?: string | null
  readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly provider?: string | null
  readonly livemode?: boolean | null
  readonly transferReference?: string | null
  readonly idempotencyKey?: string | null
  readonly requiresManualRiskReview?: boolean
}

interface PaymentRequestDetailItemInput {
  readonly id: string
  readonly quoteId?: string | null
  readonly quoteNumber?: string | null
  readonly buyerName?: string | null
  readonly buyerEmail?: string | null
  readonly milestoneSeq?: number
  readonly milestoneKind?: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM' | string
  readonly label?: string | null
  readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly provider?: string | null
  readonly status: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly paidMinor?: bigint | number | string
  readonly livemode?: boolean | null
  readonly expiresAtIso: string
  readonly createdAtIso?: string | null
  readonly sentAtIso?: string | null
  readonly viewedAtIso?: string | null
  readonly statusChangedAtIso?: string | null
  readonly note?: string | null
  readonly linkAttributes?: PaymentRequestLinkAttributesInput | null
}

interface PaymentRequestDetailSnapshotInput {
  readonly b007Connected?: boolean
  readonly b007RestrictionReason?: string | null
  readonly b008Connected?: boolean
  readonly detailEndpointConnected?: boolean
  readonly viewerRole?: string | null
  readonly paymentRequest?: PaymentRequestDetailItemInput | null
  readonly events?: readonly PaymentRequestEventInput[]
}

interface PaymentRequestDetailWorkbenchProps {
  readonly requestId: string
  readonly locale: EnabledAdminLocale
  readonly viewerRole?: string
  readonly autoFetch?: boolean
  readonly pollingEnabled?: boolean
  readonly pollIntervalMs?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PaymentRequestDetailSnapshotInput | null
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
  readonly copyText?: (text: string) => Promise<void>
}

interface PaymentRequestDetailWorkbenchModule {
  readonly PaymentRequestDetailWorkbench: ComponentType<PaymentRequestDetailWorkbenchProps>
}

interface PaymentRequestDetailPageModule {
  readonly default: (props: { params: Promise<{ requestId: string }> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface DerivedTimelineStep {
  readonly step: 'CREATED' | 'SENT' | 'VIEWED' | 'PAID' | 'PARTIAL_PAID' | 'EXPIRED' | 'CANCELLED'
  readonly state: 'completed' | 'current' | 'upcoming' | 'terminal-warn' | 'terminal-danger'
  readonly timestampDisplay: string | null
}

interface ActionGateEvaluation {
  readonly allowed: boolean
  readonly reasonCode: 'OK' | 'ROLE_READ_ONLY' | 'ROLE_FINANCE_REQUIRED' | 'RD26_CHANNEL_RESTRICTED' | 'B008_EMAIL_UNCONNECTED' | 'TERMINAL_STATUS'
}

interface PaymentRequestDetailModelModule {
  readonly PAYMENT_REQUEST_ACTIONS: readonly PaymentRequestAction[]
  readonly PAYMENT_REQUEST_ACTION_STATES: readonly PaymentRequestActionState[]
  readonly FINANCE_CAPABLE_ROLES: readonly ('OWNER' | 'ADMIN' | 'FINANCE')[]
  readonly MAX_PAYMENT_MINOR_UNITS: bigint
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'PRQ' | 'QTE' | 'EVT' | 'RCP' | 'SLP' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, requestId: string, locale: string) => string
  readonly normalizeCurrencyCode: (raw?: string) => string
  readonly getCurrencyExponent: (currency: string) => number
  readonly toMinorBigInt: (raw: bigint | number | string | null | undefined) => bigint
  readonly parseMajorToMinorBigInt: (
    raw: string,
    currency?: string,
  ) => { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: string }
  readonly formatMinorToPlainMajor: (minor: bigint | number | string, currency?: string) => string
  readonly formatLocalizedMinorAmount: (minor: bigint | number | string, currency: string, locale: EnabledAdminLocale) => string
  readonly validateOx01TotpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }
  readonly normalizeViewerRole: (raw?: string | null) => ViewerRole
  readonly isFinanceCapableRole: (role?: string | null) => boolean
  readonly canMutatePaymentRequestRole: (role?: string | null) => boolean
  readonly derivePaymentTimelineSteps: (input: {
    readonly status: string
    readonly amountMinor: bigint
    readonly paidMinor?: bigint
    readonly createdAtIso?: string | null
    readonly sentAtIso?: string | null
    readonly viewedAtIso?: string | null
    readonly statusChangedAtIso?: string | null
  }) => readonly DerivedTimelineStep[]
  readonly evaluatePaymentRequestActionGates: (params: {
    readonly role?: string | null
    readonly status: string
    readonly b007Connected: boolean
    readonly b008Connected: boolean
  }) => Readonly<Record<PaymentRequestAction, ActionGateEvaluation>>
}

async function loadDetailModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(DETAIL_DIR, fileName))) as T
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

function createDeferred<T>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void
  let rejectPromise!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res
    rejectPromise = rej
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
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

const SAMPLE_REQUEST_ID = '4f8b92c1-7d5e-4a12-9b88-112233445566'

const BASE_CONNECTED_SNAPSHOT: PaymentRequestDetailSnapshotInput = {
  b007Connected: true,
  b008Connected: true,
  detailEndpointConnected: true,
  viewerRole: 'FINANCE',
  paymentRequest: {
    id: SAMPLE_REQUEST_ID,
    quoteId: '9c8b7a65-4321-4fed-8cba-987654321011',
    quoteNumber: 'PI-2026-0318',
    buyerName: 'Nordic Lumina GmbH (buyer 7e11d220-3a44-4b55-8c66-77889900aabb)',
    buyerEmail: 'ap@nordiclumina.example',
    milestoneSeq: 1,
    milestoneKind: 'DEPOSIT',
    label: '30% Order Deposit',
    method: 'PSP',
    provider: 'Airwallex Enterprise',
    status: 'PENDING',
    currency: 'USD',
    amountMinor: 125000n, // USD 1,250.00
    paidMinor: 0n,
    livemode: true,
    expiresAtIso: '2026-12-28T16:00:00.000Z',
    createdAtIso: '2026-12-15T09:00:00.000Z',
    sentAtIso: '2026-12-15T09:10:00.000Z',
    viewedAtIso: '2026-12-16T08:25:00.000Z',
    statusChangedAtIso: '2026-12-16T08:25:00.000Z',
    note: 'T/T or hosted checkout settlement before production start',
    linkAttributes: {
      checkoutUrl: `https://pay.brightexport.example/checkout/${SAMPLE_REQUEST_ID}`,
      domain: 'pay.brightexport.example',
      method: 'PSP',
      provider: 'Airwallex Enterprise',
      livemode: true,
      transferReference: 'INV-20260318-DEP1',
      idempotencyKey: 'idem_prq_20260318_dep1',
      requiresManualRiskReview: false,
    },
  },
  events: [
    {
      id: '1a2b3c4d-1111-4222-8333-444455556601',
      type: 'payment_request.created',
      actorLabel: 'Sales Desk (actor 8a7b6c5d-1111-4222-8333-444455556699)',
      summary: 'Created 30% deposit payment request for PI-2026-0318',
      occurredAtIso: '2026-12-15T09:00:00.000Z',
    },
    {
      id: '1a2b3c4d-1111-4222-8333-444455556602',
      type: 'payment_request.sent',
      actorLabel: 'Outbound Mailer',
      summary: 'Dispatched hosted checkout link to ap@nordiclumina.example',
      occurredAtIso: '2026-12-15T09:10:00.000Z',
    },
    {
      id: '1a2b3c4d-1111-4222-8333-444455556603',
      type: 'payment_request.viewed',
      actorLabel: 'Buyer Checkout Session',
      summary: 'Buyer opened hosted payment page',
      occurredAtIso: '2026-12-16T08:25:00.000Z',
    },
  ],
}

describe('ADM-PAYMENT-REQUEST-DETAIL · D26 收款单详情、24 态操作矩阵、角色与 OX01 门禁、RD26/B-008 诚实态工作台（UI-PAY-07 / UI-DK-04b）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: PaymentRequestDetailWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { PaymentRequestDetailWorkbench } = await loadDetailModule<PaymentRequestDetailWorkbenchModule>('payment-request-detail-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(PaymentRequestDetailWorkbench, props)))
    })
    await flushUi()
  }

  async function mountDetailPage(locale: EnabledAdminLocale, requestId = SAMPLE_REQUEST_ID): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadDetailModule<PaymentRequestDetailPageModule>('page.tsx')
    const pageEl = await pageMod.default({ params: Promise.resolve({ requestId }) })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/quotes')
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
      'payment-request-detail-model.ts',
      'payment-request-detail-overlay.tsx',
      'payment-request-detail-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(DETAIL_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(DETAIL_DIR, 'payment-request-detail-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(DETAIL_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc.startsWith("'use client'") || errorSrc.startsWith('"use client"')).toBe(true)

    const overlaySrc = readFileSync(join(DETAIL_DIR, 'payment-request-detail-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(overlaySrc).not.toMatch(/aria-modal\s*=/)

    const allSourceFiles = readdirSync(DETAIL_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    const rawTailwindPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d{1,3})?\b/

    for (const file of allSourceFiles) {
      const content = readFileSync(join(DETAIL_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 严禁使用 100vw 引发滚动条横向溢出`).not.toMatch(/\b100vw\b/)
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${file} 严禁使用非语义 Tailwind 色板类名`).not.toMatch(rawTailwindPaletteRe)
        expect(content, `${file} 严禁叠加冗余 role="dialog"`).not.toMatch(/role\s*=\s*['"]dialog['"]/)
        expect(content, `${file} 严禁叠加冗余 aria-modal`).not.toMatch(/aria-modal\s*=/)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(DETAIL_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(DETAIL_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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

    const loadingMod = await loadDetailModule<{ default: () => Promise<ReactElement> | ReactElement }>('loading.tsx')
    const loadingEl = await loadingMod.default()
    await act(async () => {
      root.render(withIntl('zh-CN', loadingEl))
    })
    await flushUi()
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadDetailModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const retrySpy = vi.fn()
    const sensitiveErr = Object.assign(new Error(`PG_FATAL api_key=sk_live_secret tenant=${SAMPLE_REQUEST_ID}`), {
      digest: 'PRQ_ERR_503',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveErr, reset: retrySpy })))
    })
    await flushUi()
    expect(host.textContent ?? '').not.toContain('PG_FATAL')
    expect(host.textContent ?? '').not.toContain('sk_live_secret')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    mustQuery<HTMLButtonElement>(host, '[data-route-action="retry"]').click()
    expect(retrySpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：BigInt 金额按语言与币种无损格式化（zh-CN 货币符号 vs en ISO 代码 + >53 位整数）、UUID 脱敏、状态时间线推导与权限矩阵', async () => {
    const model = await loadDetailModule<PaymentRequestDetailModelModule>('payment-request-detail-model.ts')

    expect(model.PAYMENT_REQUEST_ACTIONS).toEqual(['copy', 'share', 'remind', 'edit', 'offline', 'cancel'])
    expect(model.PAYMENT_REQUEST_ACTION_STATES).toEqual(['confirm', 'loading', 'receipt', 'error'])

    // 1) 按语言与币种精确格式化 BigInt 整数最小货币单位（zh-CN 使用 ¥ / US$ / JP¥，en 使用 CNY / USD / JPY / KWD 代码）
    expect(model.formatLocalizedMinorAmount(125000n, 'CNY', 'zh-CN')).toBe('¥1,250.00')
    expect(model.formatLocalizedMinorAmount(125000n, 'CNY', 'en')).toBe('CNY 1,250.00')
    expect(model.formatLocalizedMinorAmount(125000n, 'USD', 'zh-CN')).toBe('US$1,250.00')
    expect(model.formatLocalizedMinorAmount(125000n, 'USD', 'en')).toBe('USD 1,250.00')
    expect(model.formatLocalizedMinorAmount(250000n, 'JPY', 'zh-CN')).toBe('JP¥250,000')
    expect(model.formatLocalizedMinorAmount(250000n, 'JPY', 'en')).toBe('JPY 250,000')
    expect(model.formatLocalizedMinorAmount(12345n, 'KWD', 'en')).toBe('KWD 12.345')

    // > Number.MAX_SAFE_INTEGER (9007199254740991) 精度无损
    const hugeMinor = 9007199254740993n
    expect(model.formatLocalizedMinorAmount(hugeMinor, 'CNY', 'zh-CN')).toBe('¥90,071,992,547,409.93')
    expect(model.formatLocalizedMinorAmount(hugeMinor, 'USD', 'en')).toBe('USD 90,071,992,547,409.93')
    expect(model.parseMajorToMinorBigInt('9007199254740993', 'JPY')).toEqual({ ok: true, minor: hugeMinor })
    expect(model.parseMajorToMinorBigInt('0', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorToMinorBigInt('-12.50', 'USD')).toEqual({ ok: false, code: 'NON_POSITIVE' })

    // 2) 36 位 UUID 全量确定性脱敏
    const shortRef = model.toShortEntityRef(SAMPLE_REQUEST_ID, 'PRQ')
    expect(shortRef).toMatch(/^PRQ-[A-Z0-9]{6}$/)
    expect(model.containsRawUuid(shortRef)).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`checkout/${SAMPLE_REQUEST_ID}`, 'PRQ'))).toBe(false)

    // 3) 状态时间线（创建 → 已发送 → 已查看 → 已付 / 部分付 / 过期 / 取消）
    const paidSteps = model.derivePaymentTimelineSteps({
      status: 'SUCCEEDED',
      amountMinor: 100000n,
      paidMinor: 100000n,
      createdAtIso: '2026-12-15T09:00:00.000Z',
      sentAtIso: '2026-12-15T09:10:00.000Z',
      viewedAtIso: '2026-12-16T08:00:00.000Z',
      statusChangedAtIso: '2026-12-16T10:00:00.000Z',
    })
    expect(paidSteps.map((s) => s.step)).toEqual(['CREATED', 'SENT', 'VIEWED', 'PAID'])
    expect(paidSteps[3]?.state).toBe('completed')

    const partialSteps = model.derivePaymentTimelineSteps({
      status: 'PARTIAL_PAID',
      amountMinor: 100000n,
      paidMinor: 40000n,
      createdAtIso: '2026-12-15T09:00:00.000Z',
    })
    expect(partialSteps.map((s) => s.step)).toEqual(['CREATED', 'SENT', 'VIEWED', 'PARTIAL_PAID'])

    const expiredSteps = model.derivePaymentTimelineSteps({
      status: 'EXPIRED',
      amountMinor: 100000n,
      paidMinor: 0n,
    })
    expect(expiredSteps.map((s) => s.step)).toEqual(['CREATED', 'SENT', 'VIEWED', 'EXPIRED'])
    expect(expiredSteps[3]?.state).toBe('terminal-warn')

    const cancelledSteps = model.derivePaymentTimelineSteps({
      status: 'CANCELLED',
      amountMinor: 100000n,
      paidMinor: 0n,
    })
    expect(cancelledSteps.map((s) => s.step)).toEqual(['CREATED', 'SENT', 'VIEWED', 'CANCELLED'])
    expect(cancelledSteps[3]?.state).toBe('terminal-danger')

    // 4) 角色与通道门禁推导
    expect(model.isFinanceCapableRole('finance')).toBe(true)
    expect(model.isFinanceCapableRole('OWNER')).toBe(true)
    expect(model.isFinanceCapableRole('admin')).toBe(true)
    expect(model.isFinanceCapableRole('sales')).toBe(false)
    expect(model.isFinanceCapableRole('viewer')).toBe(false)

    const salesGates = model.evaluatePaymentRequestActionGates({
      role: 'sales',
      status: 'PENDING',
      b007Connected: true,
      b008Connected: true,
    })
    expect(salesGates.offline).toEqual({ allowed: false, reasonCode: 'ROLE_FINANCE_REQUIRED' })
    expect(salesGates.edit.allowed).toBe(true)

    const rd26Gates = model.evaluatePaymentRequestActionGates({
      role: 'finance',
      status: 'PENDING',
      b007Connected: false,
      b008Connected: true,
    })
    expect(rd26Gates.share).toEqual({ allowed: false, reasonCode: 'RD26_CHANNEL_RESTRICTED' })
    expect(rd26Gates.remind).toEqual({ allowed: false, reasonCode: 'RD26_CHANNEL_RESTRICTED' })
  })

  it('③ RSC 路由鉴权、LocalDemoNotice 守卫、D26 详情（金额/里程碑/到期日/链接属性 E3-03/时间线/事件日志）与 404/501 未接入诚实降级态', async () => {
    // 1) LocalDemoNotice 演示会话守卫
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoMain = await mountDetailPage('zh-CN')
    expect(demoMain.querySelector('[data-payment-request-detail-workbench]')).toBeNull()
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)

    // 2) 后端详情与 /status 接口均返回 404 / 501 时：诚实展示“未接入 / unconnected”降级态，绝不伪造成功或假空
    const unconnectedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/status')) return jsonResponse({ error: 'not_found' }, 404)
      return jsonResponse({ error: 'not_implemented' }, 501)
    })
    vi.stubGlobal('fetch', unconnectedFetch)

    await mountDetailPage('zh-CN')
    const unconnectedRoot = mustQuery<HTMLElement>(host, '[data-payment-request-detail-workbench]')
    expect(unconnectedRoot.getAttribute('data-workbench-state')).toBe('unconnected')
    expect(unconnectedRoot.textContent ?? '').toContain('未接入')
    expect(unconnectedRoot.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 3) 详情接口返回 501 但已有 GET /api/payment-requests/[requestId]/status 返回 200 时：展示真实状态并显式提示详情/写接口未接入
    const statusOnlyFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/status')) {
        return jsonResponse(
          {
            paymentRequest: {
              id: SAMPLE_REQUEST_ID,
              milestoneSequence: 2,
              milestoneKind: 'BALANCE',
              method: 'BANK_TRANSFER',
              status: 'PENDING',
              currency: 'CNY',
              amountMinor: '880000',
              livemode: null,
              expiresAt: '2026-12-30T12:00:00.000Z',
              statusChangedAt: '2026-12-16T12:00:00.000Z',
            },
          },
          200,
        )
      }
      return jsonResponse({ error: 'not_implemented' }, 501)
    })
    vi.stubGlobal('fetch', statusOnlyFetch)

    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      autoFetch: true,
      pollingEnabled: false,
    })
    expect(mustQuery(host, '[data-payment-request-detail-workbench]').getAttribute('data-workbench-state')).toBe('ready')
    expect(mustQuery(host, '[data-api-degraded="detail-unconnected"]')).not.toBeNull()
    expect(mustQuery(host, '[data-pr-amount]').textContent ?? '').toContain('¥8,800.00')

    // 4) 完整已连接 D26 详情视图（里程碑、到期日、E3-03 链接属性、状态时间线、事件日志）
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      pollingEnabled: false,
      initialSnapshot: BASE_CONNECTED_SNAPSHOT,
    })
    expect(mustQuery(host, '[data-pr-amount]').textContent ?? '').toContain('US$1,250.00')
    expect(mustQuery(host, '[data-pr-milestone]').textContent ?? '').toContain('30% Order Deposit')
    expect(mustQuery(host, '[data-pr-expires-at]').textContent ?? '').toContain('2026-12-28')
    expect(mustQuery(host, '[data-pr-link-attributes]').textContent ?? '').toContain('pay.brightexport.example')
    expect(mustQuery(host, '[data-pr-link-attributes]').textContent ?? '').toContain('INV-20260318-DEP1')
    expect(host.querySelectorAll('[data-pr-timeline] [data-timeline-step]').length).toBe(4)
    expect(host.querySelectorAll('[data-pr-event-log] [data-pr-event-item]').length).toBe(3)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('④ 6 × 4 = 24 个操作态完整变体矩阵（data-pr-action × data-pr-state）：全部 24 种组合逐一真实交互断言且回执含脱敏短编号', async () => {
    const observedMatrix = new Set<string>()
    let pendingCopyDeferred = createDeferred<void>()
    let copyShouldFail = true
    const copyTextMock = vi.fn(() => {
      pendingCopyDeferred = createDeferred<void>()
      return pendingCopyDeferred.promise
    })

    let pendingFetchDeferred = createDeferred<Response>()
    const failingOnceActions = new Set<string>(['share', 'remind', 'edit', 'offline', 'cancel'])

    const fetchSpy = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => {
      pendingFetchDeferred = createDeferred<Response>()
      return pendingFetchDeferred.promise
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'FINANCE',
      pollingEnabled: false,
      initialSnapshot: BASE_CONNECTED_SNAPSHOT,
      verifyTotpCode: (code) => code === '246810',
      copyText: copyTextMock,
    })

    const model = await loadDetailModule<PaymentRequestDetailModelModule>('payment-request-detail-model.ts')
    const expectedShortRef = model.toShortEntityRef(SAMPLE_REQUEST_ID, 'PRQ')

    const actionsOrder: readonly PaymentRequestAction[] = ['copy', 'share', 'remind', 'edit', 'offline', 'cancel']

    for (const action of actionsOrder) {
      // Step A: 点击触发按钮进入 confirm 态
      await act(async () => {
        mustQuery<HTMLButtonElement>(host, `[data-pr-action-trigger="${action}"]`).click()
      })
      await flushUi()

      const dialog = mustQuery<HTMLDialogElement>(host, `dialog[data-pr-action="${action}"]`)
      expect(dialog.getAttribute('data-pr-state')).toBe('confirm')
      observedMatrix.add(`${action}:confirm`)

      // 为需要表单输入、二次确认或 OX01 TOTP 的动作填入合法值
      await act(async () => {
        if (action === 'edit') {
          setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-edit-field="amount"]'), '1380.00')
          setCheckboxValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-double-confirm="edit"]'), true)
          setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-ox01-input="edit"]'), '246810')
        } else if (action === 'offline') {
          setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-offline-field="bankReference"]'), 'SWIFT-20261216-9981')
          setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-offline-field="receivedAmount"]'), '1380.00')
          setControlValue(mustQuery<HTMLTextAreaElement>(dialog, '[data-pr-offline-field="note"]'), 'Verified HSBC incoming wire voucher')
          setCheckboxValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-double-confirm="offline"]'), true)
        } else if (action === 'cancel') {
          setControlValue(mustQuery<HTMLTextAreaElement>(dialog, '[data-pr-cancel-field="reason"]'), 'Superseded by revised proforma invoice')
          setCheckboxValue(mustQuery<HTMLInputElement>(dialog, '[data-pr-double-confirm="cancel"]'), true)
          setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-ox01-input="cancel"]'), '246810')
        }
      })
      await flushUi()

      // Step B: 提交进入 loading 态（Promise 挂起中）
      await act(async () => {
        mustQuery<HTMLButtonElement>(dialog, `[data-pr-confirm-submit="${action}"]`).click()
      })
      await flushUi()

      expect(dialog.getAttribute('data-pr-state')).toBe('loading')
      observedMatrix.add(`${action}:loading`)

      // Step C: 首次故意失败进入 error 态（断言失败可重试）
      await act(async () => {
        if (action === 'copy' && copyShouldFail) {
          copyShouldFail = false
          pendingCopyDeferred.reject(new Error('Clipboard write denied'))
        } else if (failingOnceActions.has(action)) {
          failingOnceActions.delete(action)
          pendingFetchDeferred.resolve(jsonResponse({ error: 'external_unavailable' }, 503))
        }
      })
      await flushUi()

      expect(dialog.getAttribute('data-pr-state')).toBe('error')
      observedMatrix.add(`${action}:error`)

      const retryBtn = mustQuery<HTMLButtonElement>(dialog, `[data-pr-retry="${action}"]`)

      // Step D: 点击重试再次经过 loading → 成功进入 receipt 回执态
      await act(async () => {
        retryBtn.click()
      })
      await flushUi()
      expect(dialog.getAttribute('data-pr-state')).toBe('loading')

      await act(async () => {
        if (action === 'copy') {
          pendingCopyDeferred.resolve()
        } else {
          pendingFetchDeferred.resolve(
            jsonResponse(
              {
                receiptId: `77777777-8888-4999-8aaa-bbbbccccdd0${actionsOrder.indexOf(action)}`,
                paymentRequest: {
                  id: SAMPLE_REQUEST_ID,
                  status: action === 'cancel' ? 'CANCELLED' : 'PENDING',
                  amountMinor: action === 'edit' || action === 'offline' ? '138000' : '125000',
                  paidMinor: action === 'offline' ? '138000' : '0',
                },
              },
              200,
            ),
          )
        }
      })
      await flushUi()

      expect(dialog.getAttribute('data-pr-state')).toBe('receipt')
      observedMatrix.add(`${action}:receipt`)

      const receiptEl = mustQuery<HTMLElement>(dialog, `[data-pr-receipt="${action}"]`)
      expect(receiptEl.textContent ?? '').toContain(expectedShortRef)
      expect(receiptEl.textContent ?? '').not.toMatch(RAW_UUID_RE)

      // 关闭当前动作弹窗后继续下一个动作
      await act(async () => {
        dialog.close()
      })
      await flushUi()
    }

    expect(observedMatrix.size).toBe(24)
    for (const action of actionsOrder) {
      for (const st of ['confirm', 'loading', 'receipt', 'error'] as const) {
        expect(observedMatrix.has(`${action}:${st}`), `缺失矩阵状态组合 ${action}:${st}`).toBe(true)
      }
    }
  })

  it('⑤ 角色权限门禁：非财务角色（sales / viewer）禁止标记线下收款并说明原因（0 请求），viewer 只读角色禁用全部写动作', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({}, 200))
    vi.stubGlobal('fetch', fetchSpy)

    // 1) SALES 业务角色：可执行常规催付/复制，但“标记线下收款（offline）”按钮禁用且展示财务权限说明
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'SALES',
      pollingEnabled: false,
      initialSnapshot: {
        ...BASE_CONNECTED_SNAPSHOT,
        viewerRole: 'SALES',
      },
    })

    const offlineBtnSales = mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="offline"]')
    expect(offlineBtnSales.disabled).toBe(true)
    const offlineReason = mustQuery<HTMLElement>(host, '[data-pr-permission-reason="offline"]')
    expect((offlineReason.textContent ?? '').trim().length).toBeGreaterThan(0)

    await act(async () => {
      offlineBtnSales.click()
    })
    await flushUi()
    expect(host.querySelector('dialog[data-pr-action="offline"][open]')).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) VIEWER 只读角色：share / remind / edit / offline / cancel 全部禁用并给出只读权限原因
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'VIEWER',
      pollingEnabled: false,
      initialSnapshot: {
        ...BASE_CONNECTED_SNAPSHOT,
        viewerRole: 'VIEWER',
      },
    })

    for (const writeAction of ['share', 'remind', 'edit', 'offline', 'cancel'] as const) {
      const btn = mustQuery<HTMLButtonElement>(host, `[data-pr-action-trigger="${writeAction}"]`)
      expect(btn.disabled, `VIEWER 角色下 ${writeAction} 必须禁用`).toBe(true)
    }
    expect(mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="copy"]').disabled).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  it('⑥ 高危动作（cancel 取消与 edit 编辑）必须二次确认 + OX01 6 位 TOTP 二次验证，校验失败展示错误且 0 写请求发出', async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      return jsonResponse(
        {
          receiptId: '88888888-2222-4333-8444-555555555599',
          stepUpHeader: (init?.headers as Record<string, string> | undefined)?.['X-Step-Up-Code'] ?? '',
          paymentRequest: {
            id: SAMPLE_REQUEST_ID,
            status: 'CANCELLED',
            amountMinor: '150000',
          },
        },
        200,
      )
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'OWNER',
      pollingEnabled: false,
      initialSnapshot: BASE_CONNECTED_SNAPSHOT,
      verifyTotpCode: (code) => code === '654321',
    })

    // 1) 测试 edit 编辑门禁：未勾二次确认、非法 TOTP（12ab56）、错误 TOTP（000000）均 0 请求发出
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="edit"]').click()
    })
    await flushUi()

    const editDlg = mustQuery<HTMLDialogElement>(host, 'dialog[data-pr-action="edit"]')
    const editAmount = mustQuery<HTMLInputElement>(editDlg, '[data-pr-edit-field="amount"]')
    const editConfirmBox = mustQuery<HTMLInputElement>(editDlg, '[data-pr-double-confirm="edit"]')
    const editTotp = mustQuery<HTMLInputElement>(editDlg, '[data-ox01-input="edit"]')
    const editSubmit = mustQuery<HTMLButtonElement>(editDlg, '[data-pr-confirm-submit="edit"]')

    // 1a) 未勾二次确认 + 空 TOTP -> 拦截，0 请求
    await act(async () => {
      setControlValue(editAmount, '1500.00')
      editSubmit.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 1b) 勾选二次确认 + 非 6 位数字 TOTP -> 展示 OX01 错误且 aria-invalid="true"，0 请求
    await act(async () => {
      setCheckboxValue(editConfirmBox, true)
      setControlValue(editTotp, '12ab')
      editSubmit.click()
    })
    await flushUi()
    expect(editTotp.getAttribute('aria-invalid')).toBe('true')
    expect((mustQuery(editDlg, '[data-ox01-error="edit"]').textContent ?? '').trim().length).toBeGreaterThan(0)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 1c) 6 位数字但 TOTP 校验不通过（000000 !== 654321）-> 展示 OX01 校验失败错误，仍 0 请求
    await act(async () => {
      setControlValue(editTotp, '000000')
      editSubmit.click()
    })
    await flushUi()
    expect(editTotp.getAttribute('aria-invalid')).toBe('true')
    expect((mustQuery(editDlg, '[data-ox01-error="edit"]').textContent ?? '').trim().length).toBeGreaterThan(0)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 1d) 输入正确 6 位 TOTP（654321）-> 发出 PATCH 请求并携带 X-Step-Up-Code
    await act(async () => {
      setControlValue(editTotp, '654321')
      editSubmit.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [patchUrl, patchInit] = fetchSpy.mock.calls[0] as [RequestInfo | URL, RequestInit]
    expect(String(patchUrl)).toBe(`/api/payment-requests/${SAMPLE_REQUEST_ID}`)
    expect(patchInit.method).toBe('PATCH')
    expect((patchInit.headers as Record<string, string>)['X-Step-Up-Code']).toBe('654321')
    expect(editDlg.getAttribute('data-pr-state')).toBe('receipt')

    await act(async () => {
      editDlg.close()
    })
    await flushUi()

    // 2) 测试 cancel 取消门禁：未勾二次确认或错误 TOTP 均 0 新增写请求
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="cancel"]').click()
    })
    await flushUi()

    const cancelDlg = mustQuery<HTMLDialogElement>(host, 'dialog[data-pr-action="cancel"]')
    const cancelReason = mustQuery<HTMLTextAreaElement>(cancelDlg, '[data-pr-cancel-field="reason"]')
    const cancelConfirmBox = mustQuery<HTMLInputElement>(cancelDlg, '[data-pr-double-confirm="cancel"]')
    const cancelTotp = mustQuery<HTMLInputElement>(cancelDlg, '[data-ox01-input="cancel"]')
    const cancelSubmit = mustQuery<HTMLButtonElement>(cancelDlg, '[data-pr-confirm-submit="cancel"]')

    await act(async () => {
      setControlValue(cancelReason, 'Buyer switched to consolidated L/C')
      setCheckboxValue(cancelConfirmBox, true)
      setControlValue(cancelTotp, '999999')
      cancelSubmit.click()
    })
    await flushUi()
    expect(cancelTotp.getAttribute('aria-invalid')).toBe('true')
    expect((mustQuery(cancelDlg, '[data-ox01-error="cancel"]').textContent ?? '').trim().length).toBeGreaterThan(0)
    expect(fetchSpy).toHaveBeenCalledTimes(1) // 仍为之前的 1 次，0 新增请求！

    // 输入正确 TOTP（654321）后放行 POST /cancel
    await act(async () => {
      setControlValue(cancelTotp, '654321')
      cancelSubmit.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const [cancelUrl, cancelInit] = fetchSpy.mock.calls[1] as [RequestInfo | URL, RequestInit]
    expect(String(cancelUrl)).toBe(`/api/payment-requests/${SAMPLE_REQUEST_ID}/cancel`)
    expect(cancelInit.method).toBe('POST')
    expect((cancelInit.headers as Record<string, string>)['X-Step-Up-Code']).toBe('654321')
    expect(cancelDlg.getAttribute('data-pr-state')).toBe('receipt')
  })

  it('⑦ RD26 收款通道受限横幅（B-007）禁用 share/remind 并指引 /settings/payments；B-008 无发信凭据时 remind 诚实提示“发信通道未连接”', async () => {
    // 1) B-007 无可用支付通道 -> 渲染 RD26 横幅 + /settings/payments 链接，且禁用 share 与 remind
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'ADMIN',
      pollingEnabled: false,
      initialSnapshot: {
        ...BASE_CONNECTED_SNAPSHOT,
        b007Connected: false,
        b007RestrictionReason: '当前租户尚未激活任何在线 PSP 收款渠道',
      },
    })

    const rd26Banner = mustQuery<HTMLElement>(host, '[data-rd26-banner]')
    expect(rd26Banner.textContent ?? '').toContain('当前租户尚未激活任何在线 PSP 收款渠道')
    const settingsLink = mustQuery<HTMLAnchorElement>(rd26Banner, 'a[href="/settings/payments"]')
    expect(settingsLink.getAttribute('href')).toBe('/settings/payments')
    expect(mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="share"]').disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="remind"]').disabled).toBe(true)

    // 2) B-007 已连接但 B-008 发信通道未连接 -> share 可用，remind 禁用且诚实显示“发信通道未连接”
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      viewerRole: 'ADMIN',
      pollingEnabled: false,
      initialSnapshot: {
        ...BASE_CONNECTED_SNAPSHOT,
        b007Connected: true,
        b008Connected: false,
      },
    })

    expect(host.querySelector('[data-rd26-banner]')).toBeNull()
    expect(mustQuery(host, '[data-b008-notice]').textContent ?? '').toContain('发信通道未连接')
    expect(mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="share"]').disabled).toBe(false)
    const remindBtn = mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="remind"]')
    expect(remindBtn.disabled).toBe(true)
    expect(remindBtn.textContent ?? '').toContain('发信通道未连接')
  })

  it('⑧ 状态轮询在 document.hidden === true（页面不可见）时自动暂停，页面恢复可见时立即恢复轮询并更新状态时间线', async () => {
    vi.useFakeTimers()
    let isHidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => isHidden,
    })

    let pollCount = 0
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/status')) {
        pollCount += 1
        return jsonResponse(
          {
            paymentRequest: {
              id: SAMPLE_REQUEST_ID,
              milestoneSequence: 1,
              milestoneKind: 'DEPOSIT',
              method: 'PSP',
              status: pollCount >= 2 ? 'SUCCEEDED' : 'PENDING',
              currency: 'USD',
              amountMinor: '125000',
              livemode: true,
              expiresAt: '2026-12-28T16:00:00.000Z',
              statusChangedAt: '2026-12-16T18:00:00.000Z',
            },
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'zh-CN',
      pollingEnabled: true,
      pollIntervalMs: 5000,
      initialSnapshot: BASE_CONNECTED_SNAPSHOT,
    })

    const workbenchEl = mustQuery<HTMLElement>(host, '[data-payment-request-detail-workbench]')
    expect(workbenchEl.getAttribute('data-polling-state')).toBe('active')

    // 页面可见时经过 1 个周期 -> 触发第 1 次 /status 轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(pollCount).toBe(1)

    // 切换为页面不可见 document.hidden = true -> 自动暂停轮询，经过 3 个周期仍 0 次新请求！
    await act(async () => {
      isHidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(workbenchEl.getAttribute('data-polling-state')).toBe('paused')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    expect(pollCount).toBe(1)

    // 页面恢复可见 document.hidden = false -> 立即恢复轮询并同步最新 SUCCEEDED -> PAID 时间线
    await act(async () => {
      isHidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(workbenchEl.getAttribute('data-polling-state')).toBe('active')
    expect(pollCount).toBe(2)
    expect(host.querySelector('[data-timeline-step="PAID"][data-timeline-status="completed"]')).not.toBeNull()
  })

  it('⑨ 原生 <dialog> Escape 关闭与焦点归还、390px 移动底部弹层双形态适配、英文（en）零中文残留/零 UUID 泄漏与 min-h-11 触控目标', async () => {
    await mountWorkbench({
      requestId: SAMPLE_REQUEST_ID,
      locale: 'en',
      viewerRole: 'FINANCE',
      pollingEnabled: false,
      viewportMode: 'mobile',
      initialSnapshot: BASE_CONNECTED_SNAPSHOT,
      verifyTotpCode: (code) => code === '123456',
    })

    // 英文界面：USD 代码格式、零中文字符残留、零 36 位原始 UUID
    expect(mustQuery(host, '[data-pr-amount]').textContent ?? '').toContain('USD 1,250.00')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 触发弹窗验证 390px 移动底部弹层形态、Escape 关闭与焦点归还
    const shareTrigger = mustQuery<HTMLButtonElement>(host, '[data-pr-action-trigger="share"]')
    shareTrigger.focus()
    expect(document.activeElement).toBe(shareTrigger)

    await act(async () => {
      shareTrigger.click()
    })
    await flushUi()

    const shareDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-pr-action="share"]')
    expect(shareDialog.open).toBe(true)
    expect(shareDialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(shareDialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(shareDialog.className).toContain('safe-area-inset-bottom')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 全部交互控件均满足 min-h-11（>=44px）
    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('data-pr-action-trigger') ?? ''}`).toContain('min-h-11')
    }

    // 模拟 Escape 触发 cancel + close，验证焦点回退至触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = shareDialog.dispatchEvent(cancelEv)
      if (notPrevented && shareDialog.open) {
        shareDialog.close()
      }
    })
    await flushUi()

    expect(shareDialog.open).toBe(false)
    expect(document.activeElement).toBe(shareTrigger)
  })
})
