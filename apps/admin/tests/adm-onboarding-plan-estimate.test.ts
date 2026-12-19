// @vitest-environment happy-dom
// ADM-ONBOARDING-PLAN-ESTIMATE（UI-DK-22a / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/plan-estimate 会话守卫（requireSession 未登录重定向 /login 零 fetch）、AppShell 壳层、?theme= URL 初始化、loading.tsx 与 'use client' error.tsx；
// 2. 向导汇总条（UI-DK-22a #1）：直连 POST /api/onboarding/session、GET /api/onboarding/markets 与 GET /api/merchant/industry-packs（cache: 'no-store'），展示已确认行业包、目标市场、站点语言、所选主题摘要与返回 /onboarding 链接；
// 3. 站点规划与标准费率费用预估（UI-DK-22a #2 + B-005 诚实降级）：渲染 6 类规划站点页面清单（home/products/company/certificates/faq/contact）、预计 Token 与标准价区间、显式 B-005「按标准价估算 / Estimated at standard schedule rates」徽标及 /wallet 与 /wallet/transfer 充值链接；
// 4. 强制故障隔离铁律：预估/行业包接口失败（503 / 网络异常）仅在该卡片内显示出错与重试按钮，当高风险候选事实已清零时绝不阻断商户点击「进入下一步 / Proceed to Editor」继续向导；
// 5. RD42 候选事实按风险分级复核（UI-DK-22a #3）：直连 GET /api/merchant/facts 与 POST /api/merchant/facts/[factId]/confirm（application/json + {} 请求体），按 HIGH 与 STANDARD 分组；高风险事实 100% 处理完之前严格禁用下一步按钮（含 409 缺证据冲突与事实接口 503 失败关闭守卫）；
// 6. 零原始 36 位 UUID 泄漏（DOM textContent 与 innerHTML 全面扫描）、zh-CN/en 100% 双语键集对齐（en 零中文字符与全角标点）、Tokens v2 零硬编码色值、RSC 纯模型无 'use client'、全交互控件 min-h-11（>=44px）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
const routeDir = join(adminAppDir, 'onboarding/plan-estimate')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SESSION_UUID = '4d994bc3-8140-4137-b815-80927b9ae401'
const PRODUCT_UUID = '2b91c0d4-51a2-4e89-912c-84f2a109c3b2'
const EMBEDDED_DOC_UUID = '91e4c0a1-77b2-45cd-9ef0-6543210fedcb'
const FACT_HIGH_1_UUID = '8f14e45f-ceea-467a-a8f7-13c24b92e101'
const FACT_HIGH_2_UUID = '7c23d54e-bddf-458b-99e6-24d35ca3f202'
const FACT_STD_MED_UUID = '6b32c63d-acce-449c-88d5-35e46db40303'
const FACT_STD_LOW_UUID = '5a41b72c-9bbd-43ad-97c4-46f57ec51404'

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-plan-estimate@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/plan-estimate')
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

async function mountPlanEstimatePage(locale: EnabledAdminLocale = 'zh-CN', searchParams: { theme?: string } = {}) {
  jar.set('locale', locale)
  const { default: OnboardingPlanEstimatePage } = await import('@/app/onboarding/plan-estimate/page')
  const element = (await OnboardingPlanEstimatePage({
    searchParams: Promise.resolve(searchParams),
  })) as ReactElement<Parameters<typeof AppShell>[0]>
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/onboarding')
  const shellTree = await AppShell(element.props)
  await renderWithIntl(shellTree, locale)
  const main = container.querySelector<HTMLElement>('main#main')
  if (!main) throw new Error('Expected main#main inside AppShell')
  return main
}

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function buildSampleFacts() {
  return [
    {
      id: FACT_HIGH_1_UUID,
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'ce_certificate_no',
      valueDisplay: `CE-LVD-2026-8841 (doc ${EMBEDDED_DOC_UUID})`,
      riskLevel: 'HIGH',
      status: 'DRAFT',
      effectiveStatus: 'pending' as 'pending' | 'confirmed',
      effectiveExpired: false,
      validUntil: '2028-06-30',
      updatedAtIso: '2026-12-15T10:00:00.000Z',
    },
    {
      id: FACT_HIGH_2_UUID,
      subjectType: 'FACTORY',
      subjectId: PRODUCT_UUID,
      subjectLabel: `Shenzhen Workshop ${PRODUCT_UUID}`,
      attributeKey: 'annual_capacity_units',
      valueDisplay: '1,200,000 pcs/year',
      riskLevel: 'HIGH',
      status: 'DRAFT',
      effectiveStatus: 'pending' as 'pending' | 'confirmed',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2026-12-15T09:30:00.000Z',
    },
    {
      id: FACT_STD_MED_UUID,
      subjectType: 'PRODUCT',
      subjectId: PRODUCT_UUID,
      subjectLabel: 'IP66 Linear High Bay 150W',
      attributeKey: 'moq_pieces',
      valueDisplay: '100 pcs',
      riskLevel: 'MEDIUM',
      status: 'DRAFT',
      effectiveStatus: 'pending' as 'pending' | 'confirmed',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2026-12-15T09:00:00.000Z',
    },
    {
      id: FACT_STD_LOW_UUID,
      subjectType: 'PRODUCT',
      subjectId: PRODUCT_UUID,
      subjectLabel: 'IP66 Linear High Bay 150W',
      attributeKey: 'housing_color',
      valueDisplay: 'Matte Black',
      riskLevel: 'LOW',
      status: 'DRAFT',
      effectiveStatus: 'pending' as 'pending' | 'confirmed',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2026-12-15T08:45:00.000Z',
    },
  ]
}

function buildFactsSnapshot(items: ReturnType<typeof buildSampleFacts>) {
  const counts = { pending: 0, confirmed: 0, expired: 0, rejected: 0 }
  for (const item of items) {
    if (item.effectiveStatus === 'pending') counts.pending += 1
    else if (item.effectiveStatus === 'confirmed') counts.confirmed += 1
  }
  return {
    utcToday: '2026-12-15',
    counts,
    items,
  }
}

describe('ADM-ONBOARDING-PLAN-ESTIMATE · 1. 路由级会话守卫、AppShell 挂载、loading.tsx 与 error.tsx', () => {
  it('未登录访问 /onboarding/plan-estimate 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: OnboardingPlanEstimatePage } = await import('@/app/onboarding/plan-estimate/page')
    await expect(OnboardingPlanEstimatePage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)('%s · loading.tsx 渲染 aria-busy 骨架屏、motion-reduce:animate-none 且不重复渲染 <main>', async (locale) => {
    jar.set('locale', locale)
    const { default: OnboardingPlanEstimateLoading } = await import('@/app/onboarding/plan-estimate/loading')
    const loadingNode = await OnboardingPlanEstimateLoading()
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

    const { default: OnboardingPlanEstimateError } = await import('@/app/onboarding/plan-estimate/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://db_admin:super_secret@pg.internal:5432/waimao'), {
      digest: 'ONB_EST_503',
      stack: 'Error: secret-frame\n    at /srv/admin/onboarding/secret.ts:19:3',
    })

    await renderWithIntl(h(OnboardingPlanEstimateError, { error: leakyError, reset }), locale)

    expect(get<HTMLElement>('[data-route-state="error"]')).toBeTruthy()
    expect(get<HTMLElement>('[role="alert"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()

    const text = container.textContent ?? ''
    expect(text).not.toContain('postgres://')
    expect(text).not.toContain('super_secret')
    expect(text).not.toContain('secret-frame')
    expect(text).toContain('ONB_EST_503')
    if (locale === 'en') {
      expect(text).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backOnboarding = get<HTMLAnchorElement>('a[data-route-action="back-onboarding"]')
    expect(backOnboarding.getAttribute('href')).toBe('/onboarding')
    expect(backOnboarding.className).toContain('min-h-11')
  })
})

describe('ADM-ONBOARDING-PLAN-ESTIMATE · 2. 向导汇总条、站点规划 B-005 标准价预估、/wallet 充值入口与零 UUID 泄漏', () => {
  it.each(['zh-CN', 'en'] as const)('%s · 直连真接口渲染汇总条、6 类规划页面、B-005 标准价徽标、钱包入口且 DOM 零 36 位 UUID', async (locale) => {
    const seenRequests: Array<{ method: string; pathname: string; search: string; cache: RequestCache | undefined }> = []
    const facts = buildSampleFacts()

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
      const cache = init?.cache ?? req?.cache
      seenRequests.push({ method, pathname: url.pathname, search: url.search, cache })

      if (url.pathname === '/api/onboarding/session') {
        expect(method).toBe('POST')
        expect(url.search).toBe('')
        expect(init?.body ?? null).toBeNull()
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE'],
          },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        expect(method).toBe('GET')
        expect(url.search).toBe('')
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE'],
            industryCode: 'lighting',
            industryPackVersion: '1.2.0',
            businessType: 'oem',
            targetMarkets: ['DE', 'US'],
            siteLocales: ['en', 'zh-CN'],
            defaultLocale: 'en',
          },
        })
      }
      if (url.pathname === '/api/merchant/industry-packs') {
        expect(method).toBe('GET')
        return Response.json({
          packs: [
            { code: 'appliances', names: { en: 'Kitchen & Home Appliances', 'zh-CN': '厨房与生活小家电' } },
            { code: 'lighting', names: { en: 'Commercial & Industrial Lighting', 'zh-CN': '商业与工业照明' } },
          ],
          nextCursor: null,
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        expect(method).toBe('GET')
        return Response.json(buildFactsSnapshot(facts))
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const main = await mountPlanEstimatePage(locale, { theme: 'architectural' })

    // 核对全部请求均显式开启 cache: 'no-store'
    expect(seenRequests.length).toBeGreaterThanOrEqual(4)
    for (const call of seenRequests) {
      expect(call.cache).toBe('no-store')
    }
    expect(seenRequests.some((r) => r.pathname === '/api/onboarding/session' && r.method === 'POST')).toBe(true)
    expect(seenRequests.some((r) => r.pathname === '/api/merchant/industry-packs' && r.method === 'GET')).toBe(true)
    expect(seenRequests.some((r) => r.pathname === '/api/merchant/facts' && r.method === 'GET')).toBe(true)

    // 1. 向导汇总条（UI-DK-22a #1）
    const summaryCard = get<HTMLElement>('[data-plan-estimate-card="summary"]', main)
    const summaryText = summaryCard.textContent ?? ''
    expect(summaryText).toContain(locale === 'en' ? 'Commercial & Industrial Lighting' : '商业与工业照明')
    expect(summaryText).toContain('DE')
    expect(summaryText).toContain('US')
    expect(summaryText).toContain('en')
    expect(summaryText).toContain('zh-CN')
    expect(summaryCard.querySelector('a[href="/onboarding"]')).toBeTruthy()

    const archThemeBtn = get<HTMLButtonElement>('button[data-theme-choice="architectural"]', summaryCard)
    expect(archThemeBtn.getAttribute('aria-pressed')).toBe('true')
    const catalogThemeBtn = get<HTMLButtonElement>('button[data-theme-choice="catalog"]', summaryCard)
    await act(async () => catalogThemeBtn.click())
    expect(catalogThemeBtn.getAttribute('aria-pressed')).toBe('true')

    // 2. 站点规划与标准价费用预估（UI-DK-22a #2 + B-005）
    const estimatorCard = get<HTMLElement>('[data-plan-estimate-card="estimator"]', main)
    expect(estimatorCard.getAttribute('data-estimator-state')).toBe('ready')
    for (const pageKey of ['home', 'products', 'company', 'certificates', 'faq', 'contact'] as const) {
      expect(estimatorCard.querySelector(`[data-planned-page="${pageKey}"]`), `缺少规划页面 ${pageKey}`).toBeTruthy()
    }

    const b005Badge = get<HTMLElement>('[data-b005-badge="standard-schedule-rates"]', estimatorCard)
    expect(b005Badge.textContent ?? '').toContain(locale === 'en' ? 'Estimated at standard schedule rates' : '按标准价估算')
    expect(estimatorCard.querySelector('a[href="/wallet"]')).toBeTruthy()
    expect(estimatorCard.querySelector('a[href="/wallet/transfer"]')).toBeTruthy()

    // 3. 零原始 36 位 UUID 泄漏（含 session.id、fact.id、subjectId 与嵌入 valueDisplay 的 UUID）
    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    // 4. 英文态零中文字符或全角标点，且全部交互控件满足 min-h-11
    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
    for (const interactive of Array.from(main.querySelectorAll<HTMLElement>('button, a, select'))) {
      expect(interactive.className, `控件缺少 min-h-11: ${interactive.outerHTML}`).toContain('min-h-11')
    }
  })
})

describe('ADM-ONBOARDING-PLAN-ESTIMATE · 3. RD42 高风险候选事实门禁与 POST /api/merchant/facts/[factId]/confirm 账本写入', () => {
  it('按 HIGH / STANDARD 风险分组；确认常规事实或遇到 409 冲突仍禁用下一步，直至 100% 高风险事实确认后解锁并跳转 /editor', async () => {
    const facts = buildSampleFacts()
    let allowSecondHighConfirm = false
    const confirmedCalls: Array<{ factId: string; bodyText: string; contentType: string | null }> = []

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'FACTS',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP'],
          },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'FACTS',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP'],
            industryCode: 'lighting',
            industryPackVersion: '1.2.0',
            businessType: 'oem',
            targetMarkets: ['DE'],
            siteLocales: ['en'],
            defaultLocale: 'en',
          },
        })
      }
      if (url.pathname === '/api/merchant/industry-packs') {
        return Response.json({
          packs: [{ code: 'lighting', names: { en: 'Commercial & Industrial Lighting', 'zh-CN': '商业与工业照明' } }],
          nextCursor: null,
        })
      }
      if (url.pathname === '/api/merchant/facts' && method === 'GET') {
        return Response.json(buildFactsSnapshot(facts))
      }

      const confirmMatch = url.pathname.match(/^\/api\/merchant\/facts\/([^/]+)\/confirm$/)
      if (confirmMatch && method === 'POST') {
        const factId = decodeURIComponent(confirmMatch[1] ?? '')
        expect(url.search).toBe('')
        expect(init?.cache ?? req?.cache).toBe('no-store')
        const headers = new Headers(init?.headers ?? req?.headers)
        const bodyText = typeof init?.body === 'string' ? init.body : ''
        confirmedCalls.push({ factId, bodyText, contentType: headers.get('content-type') })

        if (factId === FACT_HIGH_2_UUID && !allowSecondHighConfirm) {
          return Response.json({ code: 'conflict', error: 'conflict', detail: 'private-db-trigger-msg' }, { status: 409 })
        }

        const target = facts.find((f) => f.id === factId)
        if (!target) return Response.json({ code: 'not_found' }, { status: 404 })
        const updated = { ...target, status: 'CONFIRMED', effectiveStatus: 'confirmed' as const }
        return Response.json({ fact: updated })
      }

      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const main = await mountPlanEstimatePage('zh-CN')
    const proceedBtn = get<HTMLButtonElement>('button[data-plan-estimate-action="proceed"]', main)
    const highGroup = get<HTMLElement>('[data-fact-risk-group="HIGH"]', main)
    const stdGroup = get<HTMLElement>('[data-fact-risk-group="STANDARD"]', main)

    // 初始：2 条 HIGH 待处理 + 2 条 STANDARD 待处理，下一步严格禁用
    expect(highGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(2)
    expect(stdGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(2)
    expect(proceedBtn.disabled).toBe(true)

    // 先确认 1 条 STANDARD 事实：请求契约匹配 confirm/route.ts，但 HIGH 未清零前下一步依然禁用
    const firstStdBtn = get<HTMLButtonElement>('button[data-fact-confirm-btn]', stdGroup)
    await act(async () => firstStdBtn.click())
    expect(confirmedCalls.at(-1)).toEqual({
      factId: FACT_STD_MED_UUID,
      bodyText: '{}',
      contentType: 'application/json',
    })
    expect(stdGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(1)
    expect(proceedBtn.disabled).toBe(true)

    // 确认第 1 条 HIGH 事实：仍剩 1 条 HIGH，下一步继续禁用
    const firstHighBtn = get<HTMLButtonElement>('button[data-fact-confirm-btn]', highGroup)
    await act(async () => firstHighBtn.click())
    expect(confirmedCalls.at(-1)?.factId).toBe(FACT_HIGH_1_UUID)
    expect(highGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(1)
    expect(proceedBtn.disabled).toBe(true)

    // 确认第 2 条 HIGH 事实时首次返回 409（缺少核验证据）：显示冲突告警与 /facts 入口，不泄露内部 detail，保持禁用
    const secondHighBtn = get<HTMLButtonElement>('button[data-fact-confirm-btn]', highGroup)
    await act(async () => secondHighBtn.click())
    const conflictAlert = get<HTMLElement>('[data-fact-confirm-error="conflict"]', main)
    expect(conflictAlert.getAttribute('role')).toBe('alert')
    expect(conflictAlert.textContent ?? '').not.toContain('private-db-trigger-msg')
    expect(main.querySelector('a[href="/facts"]')).toBeTruthy()
    expect(proceedBtn.disabled).toBe(true)

    // 补齐证据后重试确认第 2 条 HIGH 事实成功：HIGH 待处理归零（即使仍有 1 条 STANDARD 未确认），下一步立即解锁！
    allowSecondHighConfirm = true
    const retryHighBtn = get<HTMLButtonElement>('button[data-fact-confirm-btn]', highGroup)
    await act(async () => retryHighBtn.click())

    expect(highGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(0)
    expect(stdGroup.querySelectorAll('button[data-fact-confirm-btn]').length).toBe(1)
    expect(proceedBtn.disabled).toBe(false)

    await act(async () => proceedBtn.click())
    expect(routerPush).toHaveBeenCalledWith('/editor')
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-ONBOARDING-PLAN-ESTIMATE · 4. 强制故障隔离：预估接口失败绝不阻断继续向导，事实接口失败保持失败关闭', () => {
  it('预估/行业包接口 503 失败时仅预估卡片报错并提供单卡重试；当高风险事实已清零时商户可直接进入下一步', async () => {
    let packsHealthy = false
    const clearHighRiskFacts = buildSampleFacts().map((item) =>
      item.riskLevel === 'HIGH' ? { ...item, status: 'CONFIRMED', effectiveStatus: 'confirmed' as const } : item,
    )

    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)

      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'ESTIMATE_TOPUP',
            completedSteps: ['INDUSTRY', 'MARKETS'],
          },
        })
      }
      if (url.pathname === '/api/onboarding/markets') {
        return Response.json({ session: null })
      }
      if (url.pathname === '/api/merchant/industry-packs') {
        if (!packsHealthy) {
          return Response.json({ code: 'external_unavailable' }, { status: 503 })
        }
        return Response.json({
          packs: [{ code: 'lighting', names: { en: 'Commercial & Industrial Lighting', 'zh-CN': '商业与工业照明' } }],
          nextCursor: null,
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        return Response.json(buildFactsSnapshot(clearHighRiskFacts))
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const main = await mountPlanEstimatePage('en')
    const estimatorCard = get<HTMLElement>('[data-plan-estimate-card="estimator"]', main)
    const proceedBtn = get<HTMLButtonElement>('button[data-plan-estimate-action="proceed"]', main)

    // 预估卡独立报错并提供重试按钮
    expect(estimatorCard.getAttribute('data-estimator-state')).toBe('error')
    expect(estimatorCard.querySelector('[role="alert"]')).toBeTruthy()
    const retryEstimatorBtn = get<HTMLButtonElement>('button[data-estimator-action="retry"]', estimatorCard)
    expect(retryEstimatorBtn.className).toContain('min-h-11')

    // 强制故障隔离验收：高风险事实已清零，即便预估卡失败也不阻断继续向导！
    expect(proceedBtn.disabled).toBe(false)
    await act(async () => proceedBtn.click())
    expect(routerPush).toHaveBeenCalledWith('/editor')

    // 点击预估卡单卡重试，恢复就绪并展示 B-005 标准价估算徽标
    packsHealthy = true
    await act(async () => retryEstimatorBtn.click())
    expect(estimatorCard.getAttribute('data-estimator-state')).toBe('ready')
    expect(get<HTMLElement>('[data-b005-badge="standard-schedule-rates"]', estimatorCard).textContent ?? '').toContain('Estimated at standard schedule rates')
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })

  it('事实账本接口 GET /api/merchant/facts 503 失败时失败关闭（禁用下一步），单卡重试成功后解锁', async () => {
    let factsHealthy = false
    const zeroHighFacts = buildSampleFacts().filter((item) => item.riskLevel !== 'HIGH')

    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      if (url.pathname === '/api/onboarding/session') {
        return Response.json({
          session: { id: SESSION_UUID, status: 'IN_PROGRESS', currentStep: 'FACTS', completedSteps: ['INDUSTRY'] },
        })
      }
      if (url.pathname === '/api/onboarding/markets') return Response.json({ session: null })
      if (url.pathname === '/api/merchant/industry-packs') {
        return Response.json({
          packs: [{ code: 'lighting', names: { en: 'Commercial & Industrial Lighting', 'zh-CN': '商业与工业照明' } }],
          nextCursor: null,
        })
      }
      if (url.pathname === '/api/merchant/facts') {
        if (!factsHealthy) return Response.json({ code: 'external_unavailable' }, { status: 503 })
        return Response.json(buildFactsSnapshot(zeroHighFacts))
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const main = await mountPlanEstimatePage('zh-CN')
    const factsCard = get<HTMLElement>('[data-plan-estimate-card="facts"]', main)
    const proceedBtn = get<HTMLButtonElement>('button[data-plan-estimate-action="proceed"]', main)

    expect(factsCard.getAttribute('data-facts-state')).toBe('error')
    expect(proceedBtn.disabled).toBe(true)

    factsHealthy = true
    const retryFactsBtn = get<HTMLButtonElement>('button[data-facts-action="retry"]', factsCard)
    await act(async () => retryFactsBtn.click())

    expect(factsCard.getAttribute('data-facts-state')).toBe('ready')
    expect(proceedBtn.disabled).toBe(false)
  })
})

describe('ADM-ONBOARDING-PLAN-ESTIMATE · 5. 纯领域模型、双语键集对称、Tokens v2 零硬编码色值护栏', () => {
  it('plan-estimate-model.ts 为无 use client 的纯 RSC 模型，正确计算标准费率区间、风险分层与 UUID 脱敏', async () => {
    const modelPath = join(routeDir, 'plan-estimate-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const model = await import('@/app/onboarding/plan-estimate/plan-estimate-model')
    expect(model.redactUuidText(`Ref ${SESSION_UUID} ok`)).not.toMatch(RAW_UUID_RE)

    const est1 = model.computeStandardRateEstimate({ localeCount: 1, confirmedFactCount: 4, pendingFactCount: 2 })
    const est3 = model.computeStandardRateEstimate({ localeCount: 3, confirmedFactCount: 4, pendingFactCount: 2 })
    expect(est1.pages.map((p: { key: string }) => p.key)).toEqual(['home', 'products', 'company', 'certificates', 'faq', 'contact'])
    expect(est3.totalMaxTokens).toBeGreaterThan(est1.totalMaxTokens)
    expect(est3.maxUsdCents).toBeGreaterThan(est1.maxUsdCents)

    const grouped = model.groupCandidateFactsByRisk(buildSampleFacts())
    expect(grouped.pendingHighRiskCount).toBe(2)
    expect(grouped.pendingStandardRiskCount).toBe(2)
    expect(JSON.stringify(grouped.pendingHighRisk.map((x: { displayRef: string; valueDisplay: string }) => [x.displayRef, x.valueDisplay]))).not.toMatch(
      RAW_UUID_RE,
    )

    expect(model.canProceedPastFactGate({ factsPhase: 'loading', pendingHighRiskCount: 0 })).toBe(false)
    expect(model.canProceedPastFactGate({ factsPhase: 'error', pendingHighRiskCount: 0 })).toBe(false)
    expect(model.canProceedPastFactGate({ factsPhase: 'ready', pendingHighRiskCount: 1 })).toBe(false)
    expect(model.canProceedPastFactGate({ factsPhase: 'ready', pendingHighRiskCount: 0 })).toBe(true)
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
      expect(v, `禁止泄露内部代号: ${k}`).not.toMatch(/\b(?:UI-DK-22a|B-005|RD42|L09|L10|L12|R3)\b|模拟|原型演示/i)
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
