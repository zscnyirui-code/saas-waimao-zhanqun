// @vitest-environment happy-dom
// ADM-ONBOARDING-FIRST-FUND（UI-AU-16 / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/first-fund 会话守卫（requireSession 未登录重定向 /login 零 fetch）、AppShell 壳层、?currency= URL 初始化、loading.tsx 与 'use client' error.tsx；
// 2. 费用预估区间与当前可用余额（w5 / L10）：全程 BigInt 整数最小货币单位（minor units，零浮点误差）核算并展示建站首轮预估消耗区间（低值～高值）与当前权威可用余额；
// 3. 首充币种选择与永久锁定（A5-05 FF01 pick / locked，完整覆盖 @platform/core WALLET_CURRENCIES：USD / CNY / MYR / SGD / VND）：首次选择展示永久锁定提示与原生 <dialog> 二次确认，已锁定（currencyLocked: true）后币种选择器处于不可修改只读锁定态；
// 4. B-007 诚实通道裁剪与对公转账待核对（Access/waitfund / pu / lu / 证据不足 / 权威入账）：在线支付网关未接通时仅开放对公银行转账 + 人工财务核对，隐藏在线卡付与扫码快捷入口；缺少流水号或金额不合法进入 evidence_insufficient 并阻止提交；pending_review 待核对态绝不虚增当前可用余额，仅收到服务端权威 credited 确认后才展示首次入账回执并更新可用余额；
// 5. 向导衔接与工程护栏：提供返回 /onboarding/fact-review 与继续前往 /onboarding/style-preview 入口、单卡故障隔离、零原始 36 位 UUID 泄漏、zh-CN/en 100% 双语键集对称（en 零中文字符与全角标点）、Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WALLET_CURRENCIES } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '@/server/auth'

const jar = vi.hoisted(() => new Map<string, string>())
const routerPush = vi.hoisted(() => vi.fn())

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => negotiateAdminLocale(jar.get('locale'), null),
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = negotiateAdminLocale(jar.get('locale'), null)
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))

const here = dirname(fileURLToPath(import.meta.url))
const adminAppDir = join(here, '../src/app')
const routeDir = join(adminAppDir, 'onboarding/first-fund')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SESSION_UUID = '4d994bc3-8140-4137-b815-80927b9ae401'
const FACT_1_UUID = '8f14e45f-ceea-467a-a8f7-13c24b92e101'
const FACT_2_UUID = '7c23d54e-bddf-458b-99e6-24d35ca3f202'
const RECEIPT_RAW_UUID = '91e4c0a1-77b2-45cd-9ef0-6543210fedcb'
const MEMO_EMBEDDED_UUID = '2b91c0d4-51a2-4e89-912c-84f2a109c3b2'

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-first-fund@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/first-fund')
  fetcher.mockReset().mockRejectedValue(new Error('unexpected fetch'))
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  jar.clear()
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await endSession(sessionToken)
  vi.unstubAllEnvs()
})

async function renderWithIntl(children: ReactNode, locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mountFirstFundPage(locale: EnabledAdminLocale = 'zh-CN', searchParams: { currency?: string } = {}) {
  jar.set('locale', locale)
  const { default: OnboardingFirstFundPage } = await import('@/app/onboarding/first-fund/page')
  const element = (await OnboardingFirstFundPage({
    searchParams: Promise.resolve(searchParams),
  })) as ReactElement<Parameters<typeof AppShell>[0]>
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/onboarding')
  const shellTree = await AppShell(element.props)
  await renderWithIntl(shellTree, locale)
  await flushUi()
  const main = container.querySelector<HTMLElement>('main#main')
  if (!main) throw new Error('Expected main#main inside AppShell')
  return main
}

function get<T extends Element>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function buildFactsResponse() {
  return {
    utcToday: '2026-12-16',
    counts: { pending: 1, confirmed: 5, expired: 0, rejected: 0 },
    items: [
      {
        id: FACT_1_UUID,
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: 'iso_certificate',
        valueDisplay: 'ISO9001:2015',
        riskLevel: 'HIGH',
        status: 'CONFIRMED',
        effectiveStatus: 'confirmed',
        effectiveExpired: false,
        validUntil: '2028-12-31',
        updatedAtIso: '2026-12-16T08:00:00.000Z',
      },
      {
        id: FACT_2_UUID,
        subjectType: 'PRODUCT',
        subjectId: null,
        subjectLabel: 'Industrial LED High Bay',
        attributeKey: 'moq_pieces',
        valueDisplay: '100 pcs',
        riskLevel: 'LOW',
        status: 'DRAFT',
        effectiveStatus: 'pending',
        effectiveExpired: false,
        validUntil: null,
        updatedAtIso: '2026-12-16T08:10:00.000Z',
      },
    ],
  }
}

describe('ADM-ONBOARDING-FIRST-FUND · 1. 路由级会话守卫、AppShell 挂载、loading.tsx 与 error.tsx', () => {
  it('未登录访问 /onboarding/first-fund 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: OnboardingFirstFundPage } = await import('@/app/onboarding/first-fund/page')
    await expect(OnboardingFirstFundPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)('%s · loading.tsx 渲染 aria-busy 骨架屏、motion-reduce:animate-none 且不重复渲染 <main>', async (locale) => {
    jar.set('locale', locale)
    const { default: OnboardingFirstFundLoading } = await import('@/app/onboarding/first-fund/loading')
    const loadingNode = await OnboardingFirstFundLoading()
    await renderWithIntl(loadingNode, locale)

    const region = get<HTMLElement>('[data-route-state="loading"]')
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('main')).toBeNull()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') {
      expect(container.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · error.tsx 声明 use client、渲染 role="alert"、>=44px 重试调用 reset() 且绝不泄漏错误堆栈或连接串', async (locale) => {
    const errorSrc = readFileSync(join(routeDir, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const { default: OnboardingFirstFundError } = await import('@/app/onboarding/first-fund/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://db_admin:super_secret@pg.internal:5432/waimao'), {
      digest: 'ONB_FUND_503',
      stack: 'Error: secret-frame\n    at /srv/admin/onboarding/first-fund.ts:27:5',
    })

    await renderWithIntl(h(OnboardingFirstFundError, { error: leakyError, reset }), locale)

    expect(get<HTMLElement>('[data-route-state="error"]')).toBeTruthy()
    expect(get<HTMLElement>('[role="alert"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()

    const text = container.textContent ?? ''
    expect(text).not.toContain('postgres://')
    expect(text).not.toContain('super_secret')
    expect(text).not.toContain('secret-frame')
    expect(text).toContain('ONB_FUND_503')
    if (locale === 'en') {
      expect(text).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backFactReview = get<HTMLAnchorElement>('a[data-route-action="back-fact-review"]')
    expect(backFactReview.getAttribute('href')).toBe('/onboarding/fact-review')
    expect(backFactReview.className).toContain('min-h-11')

    const backOnboarding = get<HTMLAnchorElement>('a[data-route-action="back-onboarding"]')
    expect(backOnboarding.getAttribute('href')).toBe('/onboarding')
    expect(backOnboarding.className).toContain('min-h-11')
  })
})

describe('ADM-ONBOARDING-FIRST-FUND · 2. BigInt 费用预估区间、当前可用余额、向导前后衔接与零 UUID 泄漏（w5 / L10）', () => {
  it.each([
    { locale: 'zh-CN' as const, queryCurrency: 'CNY', expectedCurrency: 'CNY' },
    { locale: 'en' as const, queryCurrency: 'USD', expectedCurrency: 'USD' },
  ])('%o · 直连 no-store 接口展示 BigInt 整数分位预估区间与权威可用余额、向导衔接链接且零 UUID 泄漏', async ({ locale, queryCurrency, expectedCurrency }) => {
    const seenRequests: Array<{ method: string; pathname: string; cache: RequestCache | undefined }> = []

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
      const cache = init?.cache ?? req?.cache
      seenRequests.push({ method, pathname: url.pathname, cache })

      if (url.pathname === '/api/onboarding/session') {
        expect(method).toBe('POST')
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'FACTS'],
          },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        expect(method).toBe('GET')
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS'],
            industryCode: 'lighting',
            businessType: 'oem',
            targetMarkets: ['DE', 'US'],
            siteLocales: ['en', 'de', 'es'],
            defaultLocale: 'en',
          },
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        expect(method).toBe('GET')
        return Response.json(buildFactsResponse())
      }
      if (url.pathname === '/api/wallet/first-fund') {
        expect(method).toBe('GET')
        return Response.json({
          currency: null,
          currencyLocked: false,
          availableBalanceMinor: '0',
          pendingReviewMinor: '0',
          onlineGatewayConnected: false,
          beneficiaryAccount: {
            accountName: 'TradeSite Platform Settlement MY Sdn. Bhd.',
            bankName: 'HSBC Bank Malaysia Berhad',
            accountNumberMasked: '**** **** 4829',
            memoCode: `WS-${MEMO_EMBEDDED_UUID}`,
          },
          latestTransfer: null,
        })
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const main = await mountFirstFundPage(locale, { currency: queryCurrency })

    expect(seenRequests.length).toBeGreaterThanOrEqual(4)
    for (const call of seenRequests) {
      expect(call.cache).toBe('no-store')
    }

    const estimateCard = get<HTMLElement>('[data-first-fund-card="estimate-balance"]', main)
    expect(estimateCard.getAttribute('data-estimate-state')).toBe('ready')

    const rangeNode = get<HTMLElement>('[data-estimate-range-minor]', estimateCard)
    const lowMinor = BigInt(rangeNode.getAttribute('data-low-minor') ?? '0')
    const highMinor = BigInt(rangeNode.getAttribute('data-high-minor') ?? '0')
    expect(lowMinor > 0n).toBe(true)
    expect(highMinor > lowMinor).toBe(true)

    const balanceNode = get<HTMLElement>('[data-available-balance-minor]', estimateCard)
    expect(balanceNode.getAttribute('data-minor')).toBe('0')

    const currencyCard = get<HTMLElement>('[data-first-fund-card="currency-lock"]', main)
    expect(currencyCard.getAttribute('data-active-currency')).toBe(expectedCurrency)
    expect(currencyCard.getAttribute('data-currency-lock-state')).toBe('pick')

    // 向导前后衔接入口：返回 /onboarding/fact-review 与前往 /onboarding/style-preview
    const backFactLinks = Array.from(main.querySelectorAll<HTMLAnchorElement>('a[data-wizard-nav="back-fact-review"]'))
    const nextStyleLinks = Array.from(main.querySelectorAll<HTMLAnchorElement>('a[data-wizard-nav="continue-style-preview"]'))
    expect(backFactLinks.length).toBeGreaterThanOrEqual(1)
    expect(nextStyleLinks.length).toBeGreaterThanOrEqual(1)
    expect(backFactLinks[0]?.getAttribute('href')).toBe('/onboarding/fact-review')
    expect(nextStyleLinks[0]?.getAttribute('href')).toBe('/onboarding/style-preview')

    // 零原始 36 位 UUID 泄漏
    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    // 英文态零中文或全角标点，且全部交互控件满足 min-h-11（>=44px）
    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
    for (const interactive of Array.from(main.querySelectorAll<HTMLElement>('button, a, select, input:not([type="checkbox"]):not([type="radio"])'))) {
      expect(interactive.className, `控件缺少 min-h-11: ${interactive.outerHTML}`).toContain('min-h-11')
    }
  })
})

describe('ADM-ONBOARDING-FIRST-FUND · 3. 首充币种选择与永久锁定（A5-05 FF01 pick / locked）', () => {
  function mockBaseOnboardingRoutes(walletPayload: Record<string, unknown>) {
    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: { id: SESSION_UUID, status: 'IN_PROGRESS', currentStep: 'ESTIMATE_TOPUP', completedSteps: ['INDUSTRY', 'MARKETS'] },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS'],
            targetMarkets: ['US'],
            siteLocales: ['en'],
            defaultLocale: 'en',
          },
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        return Response.json(buildFactsResponse())
      }
      if (url.pathname === '/api/wallet/first-fund') {
        return Response.json(walletPayload)
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })
  }

  it('未锁定时支持切换 WALLET_CURRENCIES 并展示永久锁定提示；原生 <dialog> 取消不锁定，确认后进入不可修改只读锁定态', async () => {
    mockBaseOnboardingRoutes({
      currency: null,
      currencyLocked: false,
      availableBalanceMinor: '0',
      pendingReviewMinor: '0',
      onlineGatewayConnected: false,
      beneficiaryAccount: null,
      latestTransfer: null,
    })

    const main = await mountFirstFundPage('zh-CN')
    const currencyCard = get<HTMLElement>('[data-first-fund-card="currency-lock"]', main)
    expect(currencyCard.getAttribute('data-currency-lock-state')).toBe('pick')
    expect(get<HTMLElement>('[data-currency-lock-warning]', currencyCard)).toBeTruthy()

    // 覆盖 @platform/core 支持的全部结算币种选项，且严禁用 <ul>/<ol> 包裹 radio（MWG: accessibility）
    for (const code of WALLET_CURRENCIES) {
      const radio = get<HTMLInputElement>(`input[type="radio"][data-currency-option="${code}"]`, currencyCard)
      expect(radio.disabled).toBe(false)
      expect(radio.closest('ul, ol')).toBeNull()
    }

    // 切换至 USD
    const usdRadio = get<HTMLInputElement>('input[type="radio"][data-currency-option="USD"]', currencyCard)
    await act(async () => usdRadio.click())
    expect(currencyCard.getAttribute('data-active-currency')).toBe('USD')

    // 打开锁定二次确认 <dialog> -> 点击取消，仍保持可修改 pick 态
    const openLockBtn = get<HTMLButtonElement>('button[data-currency-action="open-lock-confirm"]', currencyCard)
    await act(async () => openLockBtn.click())
    await flushUi()

    const dialogEl = get<HTMLDialogElement>('dialog[open]', container)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    const cancelBtn = get<HTMLButtonElement>('button[data-action="cancel"]', dialogEl)
    await act(async () => cancelBtn.click())
    await flushUi()

    expect(currencyCard.getAttribute('data-currency-lock-state')).toBe('pick')
    expect(usdRadio.disabled).toBe(false)

    // 再次打开并点击确认锁定 -> 立即进入不可修改只读锁定态
    await act(async () => openLockBtn.click())
    await flushUi()
    const confirmDialogEl = get<HTMLDialogElement>('dialog[open]', container)
    const confirmBtn = get<HTMLButtonElement>('button[data-action="confirm"]', confirmDialogEl)
    await act(async () => confirmBtn.click())
    await flushUi()

    expect(currencyCard.getAttribute('data-currency-lock-state')).toBe('locked')
    expect(currencyCard.getAttribute('data-active-currency')).toBe('USD')
    expect(currencyCard.querySelector('button[data-currency-action="open-lock-confirm"]')).toBeNull()
    for (const code of WALLET_CURRENCIES) {
      const radio = get<HTMLInputElement>(`input[type="radio"][data-currency-option="${code}"]`, currencyCard)
      expect(radio.disabled).toBe(true)
    }
  })

  it('服务端返回 currencyLocked: true 时，币种选择器直接处于只读锁定态且忽略 ?currency= 覆盖', async () => {
    mockBaseOnboardingRoutes({
      currency: 'CNY',
      currencyLocked: true,
      availableBalanceMinor: '35000',
      pendingReviewMinor: '0',
      onlineGatewayConnected: false,
      beneficiaryAccount: null,
      latestTransfer: null,
    })

    const main = await mountFirstFundPage('en', { currency: 'USD' })
    const currencyCard = get<HTMLElement>('[data-first-fund-card="currency-lock"]', main)
    expect(currencyCard.getAttribute('data-currency-lock-state')).toBe('locked')
    expect(currencyCard.getAttribute('data-active-currency')).toBe('CNY')
    expect(currencyCard.querySelector('button[data-currency-action="open-lock-confirm"]')).toBeNull()

    for (const code of WALLET_CURRENCIES) {
      const radio = get<HTMLInputElement>(`input[type="radio"][data-currency-option="${code}"]`, currencyCard)
      expect(radio.disabled).toBe(true)
    }

    const balanceNode = get<HTMLElement>('[data-available-balance-minor]', main)
    expect(balanceNode.getAttribute('data-minor')).toBe('35000')
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })
})

describe('ADM-ONBOARDING-FIRST-FUND · 4. B-007 诚实通道裁剪、证据不足拦截、待核对零虚增余额与权威 credited 回执', () => {
  it('B-007 未接通时隐藏在线卡付/扫码入口；缺流水号或非法金额进入 evidence_insufficient；pending_review 不虚增余额，仅权威 credited 后更新余额并展示首次入账回执', async () => {
    let walletSnapshotState: 'initial' | 'pending_review' | 'credited' = 'initial'
    const transferPostPayloads: Array<Record<string, unknown>> = []

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: { id: SESSION_UUID, status: 'IN_PROGRESS', currentStep: 'ESTIMATE_TOPUP', completedSteps: ['INDUSTRY', 'MARKETS'] },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS'],
            targetMarkets: ['US'],
            siteLocales: ['en', 'de'],
            defaultLocale: 'en',
          },
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        return Response.json(buildFactsResponse())
      }
      if (url.pathname === '/api/wallet/first-fund' && method === 'GET') {
        if (walletSnapshotState === 'initial') {
          return Response.json({
            currency: null,
            currencyLocked: false,
            availableBalanceMinor: '0',
            pendingReviewMinor: '0',
            onlineGatewayConnected: false,
            beneficiaryAccount: {
              accountName: 'TradeSite Platform Settlement MY Sdn. Bhd.',
              bankName: 'HSBC Bank Malaysia Berhad',
              accountNumberMasked: '**** **** 4829',
              memoCode: 'ONB-8821',
            },
            latestTransfer: null,
          })
        }
        if (walletSnapshotState === 'pending_review') {
          return Response.json({
            currency: 'USD',
            currencyLocked: true,
            availableBalanceMinor: '0',
            pendingReviewMinor: '12000',
            onlineGatewayConnected: false,
            beneficiaryAccount: {
              accountName: 'TradeSite Platform Settlement MY Sdn. Bhd.',
              bankName: 'HSBC Bank Malaysia Berhad',
              accountNumberMasked: '**** **** 4829',
              memoCode: 'ONB-8821',
            },
            latestTransfer: {
              receiptId: RECEIPT_RAW_UUID,
              status: 'pending_review',
              currency: 'USD',
              amountMinor: '12000',
              remittanceRef: 'HSBC-20261216-8801',
              payerAccountName: 'Ningbo Horizon Optoelectronics Co., Ltd.',
              submittedAtIso: '2026-12-16T10:15:00.000Z',
              creditedAtIso: null,
            },
          })
        }
        return Response.json({
          currency: 'USD',
          currencyLocked: true,
          availableBalanceMinor: '12000',
          pendingReviewMinor: '0',
          onlineGatewayConnected: false,
          beneficiaryAccount: {
            accountName: 'TradeSite Platform Settlement MY Sdn. Bhd.',
            bankName: 'HSBC Bank Malaysia Berhad',
            accountNumberMasked: '**** **** 4829',
            memoCode: 'ONB-8821',
          },
          latestTransfer: {
            receiptId: RECEIPT_RAW_UUID,
            status: 'credited',
            currency: 'USD',
            amountMinor: '12000',
            remittanceRef: 'HSBC-20261216-8801',
            payerAccountName: 'Ningbo Horizon Optoelectronics Co., Ltd.',
            submittedAtIso: '2026-12-16T10:15:00.000Z',
            creditedAtIso: '2026-12-16T11:30:00.000Z',
          },
        })
      }
      if (url.pathname === '/api/wallet/transfers' && method === 'POST') {
        expect(init?.cache ?? req?.cache).toBe('no-store')
        const parsedBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
        transferPostPayloads.push(parsedBody)
        walletSnapshotState = 'pending_review'
        return Response.json(
          {
            transfer: {
              receiptId: RECEIPT_RAW_UUID,
              status: 'pending_review',
              currency: 'USD',
              amountMinor: '12000',
              remittanceRef: 'HSBC-20261216-8801',
              payerAccountName: 'Ningbo Horizon Optoelectronics Co., Ltd.',
              submittedAtIso: '2026-12-16T10:15:00.000Z',
              creditedAtIso: null,
            },
            wallet: {
              currency: 'USD',
              currencyLocked: true,
              availableBalanceMinor: '0',
              pendingReviewMinor: '12000',
            },
          },
          { status: 201 },
        )
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const main = await mountFirstFundPage('zh-CN', { currency: 'USD' })
    const transferCard = get<HTMLElement>('[data-first-fund-card="bank-transfer"]', main)

    // 1. B-007 诚实通道裁剪：仅开放对公转账 + 人工核对，绝不渲染在线卡付或扫码快捷充值按钮
    expect(get<HTMLElement>('[data-b007-channel-notice="bank-transfer-only"]', transferCard)).toBeTruthy()
    expect(main.querySelector('[data-pay-channel="online-card"]')).toBeNull()
    expect(main.querySelector('[data-pay-channel="instant-qr"]')).toBeNull()

    const amountInput = get<HTMLInputElement>('input[data-transfer-input="amount"]', transferCard)
    const payerInput = get<HTMLInputElement>('input[data-transfer-input="payer-name"]', transferCard)
    const refInput = get<HTMLInputElement>('input[data-transfer-input="remittance-ref"]', transferCard)
    const fileInput = get<HTMLInputElement>('input[data-transfer-input="slip-file"]', transferCard)
    const lockAckCheckbox = get<HTMLInputElement>('input[data-currency-lock-ack]', transferCard)
    const submitBtn = get<HTMLButtonElement>('button[data-transfer-action="submit"]', transferCard)

    // 2. 缺少关键转账流水号 + 金额不合法（低于最低首充门槛 / 0）-> 进入证据不足态并阻止提交
    await act(async () => {
      setInputValue(amountInput, '0')
      setInputValue(payerInput, 'Ningbo Horizon Optoelectronics Co., Ltd.')
      setInputValue(refInput, '')
      selectFileOnInput(fileInput, new File(['%PDF-1.7 bank slip'], 'hsbc-slip.pdf', { type: 'application/pdf' }))
      lockAckCheckbox.click()
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(transferCard.getAttribute('data-transfer-state')).toBe('evidence_insufficient')
    expect(get<HTMLElement>('[data-transfer-alert="evidence-insufficient"][role="alert"]', transferCard)).toBeTruthy()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(refInput.getAttribute('aria-invalid')).toBe('true')
    expect(transferPostPayloads).toHaveLength(0)
    expect(get<HTMLElement>('[data-available-balance-minor]', main).getAttribute('data-minor')).toBe('0')

    // 3. 补齐合法金额（$120.00 -> 12000 minor units）与银行流水号提交 -> 进入 pending_review（waitfund），锁定币种，绝不虚增可用余额！
    await act(async () => {
      setInputValue(amountInput, '120.00')
      setInputValue(refInput, 'HSBC-20261216-8801')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(transferPostPayloads).toHaveLength(1)
    expect(transferPostPayloads[0]).toMatchObject({
      currency: 'USD',
      amountMinor: '12000',
      remittanceRef: 'HSBC-20261216-8801',
      payerAccountName: 'Ningbo Horizon Optoelectronics Co., Ltd.',
      lockCurrency: true,
    })

    expect(transferCard.getAttribute('data-transfer-state')).toBe('pending_review')
    expect(get<HTMLElement>('[data-transfer-receipt="pending-review"]', transferCard)).toBeTruthy()
    expect(get<HTMLElement>('[data-first-fund-card="currency-lock"]', main).getAttribute('data-currency-lock-state')).toBe('locked')

    // 核心铁律断言：待人工核对态下可用余额严格保持 0，待入账金额单独展示为 12000！
    expect(get<HTMLElement>('[data-available-balance-minor]', main).getAttribute('data-minor')).toBe('0')
    expect(get<HTMLElement>('[data-pending-review-amount]', main).getAttribute('data-minor')).toBe('12000')
    expect(main.querySelector('[data-first-fund-receipt="credited"]')).toBeNull()

    // 4. 财务后台完成核销后，刷新收到服务端权威 credited 确认 -> 展示首次入账回执并更新可用余额为 12000
    walletSnapshotState = 'credited'
    const refreshBtn = get<HTMLButtonElement>('button[data-transfer-action="refresh-status"]', transferCard)
    expect(refreshBtn.className).toContain('min-h-11')
    await act(async () => refreshBtn.click())
    await flushUi()

    expect(transferCard.getAttribute('data-transfer-state')).toBe('credited')
    const creditedReceipt = get<HTMLElement>('[data-first-fund-receipt="credited"]', transferCard)
    expect(creditedReceipt.getAttribute('role')).toBe('status')
    expect(get<HTMLElement>('[data-available-balance-minor]', main).getAttribute('data-minor')).toBe('12000')
    expect(main.querySelector('[data-pending-review-amount]')).toBeNull()
    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-ONBOARDING-FIRST-FUND · 5. 单卡故障隔离、纯 RSC BigInt 模型、双语键集对称与 Tokens v2 护栏', () => {
  it('预估数据源 GET /api/merchant/facts 503 失败时仅预估卡报错并提供单卡重试，绝不阻断对公水单区与向导跳转链接', async () => {
    let factsHealthy = false

    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: { id: SESSION_UUID, status: 'IN_PROGRESS', currentStep: 'ESTIMATE_TOPUP', completedSteps: ['INDUSTRY'] },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        return Response.json({ session: null })
      }
      if (url.pathname === '/api/merchant/facts') {
        if (!factsHealthy) return Response.json({ code: 'external_unavailable' }, { status: 503 })
        return Response.json(buildFactsResponse())
      }
      if (url.pathname === '/api/wallet/first-fund') {
        return Response.json({
          currency: 'CNY',
          currencyLocked: false,
          availableBalanceMinor: '0',
          pendingReviewMinor: '0',
          onlineGatewayConnected: false,
          beneficiaryAccount: null,
          latestTransfer: null,
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const main = await mountFirstFundPage('en')
    const estimateCard = get<HTMLElement>('[data-first-fund-card="estimate-balance"]', main)
    expect(estimateCard.getAttribute('data-estimate-state')).toBe('error')
    expect(estimateCard.querySelector('[role="alert"]')).toBeTruthy()

    // 对公转账面板与向导前后衔接入口依然可用
    expect(get<HTMLElement>('[data-first-fund-card="bank-transfer"]', main)).toBeTruthy()
    expect(get<HTMLAnchorElement>('a[data-wizard-nav="back-fact-review"]', main).getAttribute('href')).toBe('/onboarding/fact-review')
    expect(get<HTMLAnchorElement>('a[data-wizard-nav="continue-style-preview"]', main).getAttribute('href')).toBe('/onboarding/style-preview')

    // 单卡重试恢复
    factsHealthy = true
    const retryBtn = get<HTMLButtonElement>('button[data-estimate-action="retry"]', estimateCard)
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    await flushUi()

    expect(estimateCard.getAttribute('data-estimate-state')).toBe('ready')
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })

  it('first-fund-model.ts 为无 use client 的纯 RSC 模型，全程 BigInt 整数分位零浮点误差、待核对零虚增余额与 UUID 脱敏', async () => {
    const modelPath = join(routeDir, 'first-fund-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const model = await import('@/app/onboarding/first-fund/first-fund-model')
    expect(model.redactUuidText(`Memo ${SESSION_UUID} receipt ${RECEIPT_RAW_UUID}`)).not.toMatch(RAW_UUID_RE)

    // IEEE-754 经典陷阱（19.99 * 100 在浮点中为 1998.9999999999998）与 0 小数位 VND 校验
    const cnyParsed = model.parseMajorInputToMinorBigInt('199.99', 'CNY')
    expect(cnyParsed).toEqual({ ok: true, minor: 19999n })

    const usdParsed = model.parseMajorInputToMinorBigInt('19.99', 'USD')
    expect(usdParsed).toEqual({ ok: true, minor: 1999n })

    const vndParsed = model.parseMajorInputToMinorBigInt('350000', 'VND')
    expect(vndParsed).toEqual({ ok: true, minor: 350000n })

    expect(model.parseMajorInputToMinorBigInt('350000.5', 'VND').ok).toBe(false)
    expect(model.parseMajorInputToMinorBigInt('19.999', 'USD').ok).toBe(false)
    expect(model.parseMajorInputToMinorBigInt('0', 'CNY')).toMatchObject({ ok: false, code: 'NON_POSITIVE' })
    expect(model.parseMajorInputToMinorBigInt('-50', 'CNY').ok).toBe(false)
    expect(model.parseMajorInputToMinorBigInt('1e5', 'USD').ok).toBe(false)
    expect(model.parseMajorInputToMinorBigInt('2.00', 'USD')).toMatchObject({ ok: false, code: 'BELOW_MINIMUM' })

    // BigInt 预估区间随站点语种规模单调递增
    const est1 = model.computeFirstBuildEstimateBigInt({ localeCount: 1, confirmedFactCount: 5, pendingFactCount: 2, currency: 'CNY' })
    const est4 = model.computeFirstBuildEstimateBigInt({ localeCount: 4, confirmedFactCount: 5, pendingFactCount: 2, currency: 'CNY' })
    expect(typeof est1.lowMinor).toBe('bigint')
    expect(typeof est1.highMinor).toBe('bigint')
    expect(est1.highMinor > est1.lowMinor).toBe(true)
    expect(est4.highMinor > est1.highMinor).toBe(true)

    // 待人工核对绝不虚增当前可用余额
    const afterPending = model.applyPendingTransferToWallet(
      { availableBalanceMinor: 5000n, pendingReviewMinor: 0n, currency: 'CNY', currencyLocked: false },
      80000n,
      'CNY',
    )
    expect(afterPending.availableBalanceMinor).toBe(5000n)
    expect(afterPending.pendingReviewMinor).toBe(80000n)
    expect(afterPending.currencyLocked).toBe(true)

    // B-007 通道裁剪
    const pruned = model.pruneTopupChannels({ onlineGatewayConnected: false })
    expect(pruned.bankTransferEnabled).toBe(true)
    expect(pruned.onlineCardVisible).toBe(false)
    expect(pruned.instantQrVisible).toBe(false)
  })

  it('messages.zh-CN.json 与 messages.en.json 100% 键集对齐、en 零中文与全角标点、源码零硬编码 hex/rgb/hsl', () => {
    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文或全角字符: ${k}`).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部代号: ${k}`).not.toMatch(/\b(?:UI-AU-16|UI-OV-06a|B-007|FF01|A5-05|A5-06|L10|w5)\b|模拟|原型演示/i)
    }

    const codeFiles = readdirSync(routeDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(7)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(routeDir, file), 'utf8'))
      expect(code, `${file} 含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 含任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })
})
