// @vitest-environment happy-dom
// ADM-ONBOARDING-FACT-SWIPE（UI-AU-15 / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/fact-review 会话守卫（未登录重定向 /login 零 fetch）、AppShell 挂载、loading.tsx（RouteSkeleton）与 'use client' error.tsx（RouteError）；
// 2. w4 免费版面解析结果预览（layout-parse-preview-card.tsx）：展示免费额度页数、候选事实数、待确认数、需补证数、缺实拍图数；加载/报错/未接入时严禁伪造 0 或虚构已解析页数；
// 3. w6 逐条卡片确认工作台（fact-swipe-review-deck.tsx）：按钮点击、指针/触控左右滑动手势（阈值 >=72px）与键盘 ArrowRight/ArrowLeft 1:1 等价，调用 POST /api/merchant/facts/[factId]/confirm，仅在服务端 2xx 权威确认后待确认计数减 1，4xx/5xx/网络失败保留原计数并渲染 role="alert"；
// 4. Access/evidence 证据不足硬门禁：同时阻断「确认事实」按钮、右滑手势与 ArrowRight 快捷键（零 confirm 请求），并展示补传证据说明与 /facts 入口；
// 5. Access/missing 缺实拍图引导：商品/工厂条目缺真实拍摄照片时展示拍摄与上传实拍素材引导（/assets 与 /content），绝不使用图库或 AI 生成假图顶替；
// 6. 全 DOM（textContent 与 innerHTML）零 36 位 UUID 泄漏、zh-CN/en 100% 键集对称与英文零中文残留、Tokens v2 零硬编码色值、纯模型无 'use client'、全交互控件 min-h-11（>=44px）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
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
const routeDir = join(adminAppDir, 'onboarding/fact-review')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const PRODUCT_UUID = '2b91c0d4-51a2-4e89-912c-84f2a109c3b2'
const FACTORY_UUID = '4d994bc3-8140-4137-b815-80927b9ae401'
const EMBEDDED_DOC_UUID = '91e4c0a1-77b2-45cd-9ef0-6543210fedcb'
const FACT_OK_1_UUID = '6b32c63d-acce-449c-88d5-35e46db40303'
const FACT_EVIDENCE_BLOCK_UUID = '8f14e45f-ceea-467a-a8f7-13c24b92e101'
const FACT_MISSING_PHOTO_UUID = '7c23d54e-bddf-458b-99e6-24d35ca3f202'
const FACT_ALREADY_CONFIRMED_UUID = '5a41b72c-9bbd-43ad-97c4-46f57ec51404'

interface FactReviewPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadFactReviewModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(routeDir, fileName))) as T
}

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-fact-swipe@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/fact-review')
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

async function mountFactReviewPage(locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  const { default: OnboardingFactReviewPage } = await loadFactReviewModule<FactReviewPageModule>('page.tsx')
  const element = await OnboardingFactReviewPage()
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function buildSampleFacts() {
  const factOk = {
    id: FACT_OK_1_UUID,
    subjectType: 'PRODUCT',
    subjectId: PRODUCT_UUID,
    subjectLabel: `IP66 Linear High Bay 150W ${PRODUCT_UUID}`,
    attributeKey: 'moq_pieces',
    valueDisplay: '100 pcs',
    riskLevel: 'MEDIUM',
    status: 'DRAFT',
    effectiveStatus: 'pending' as 'pending' | 'confirmed',
    effectiveExpired: false,
    validUntil: null,
    updatedAtIso: '2026-12-16T09:00:00.000Z',
    confidence: 0.94,
    evidenceStatus: 'verified' as const,
    evidenceSourceFile: `Catalog_2026_${EMBEDDED_DOC_UUID}.pdf`,
    evidencePage: 4,
    evidenceRegion: 'P4-Table2-Row3',
    evidenceSnippet: `Standard export MOQ: 100 pcs per model (ref ${EMBEDDED_DOC_UUID})`,
    photoStatus: 'present' as const,
  }
  const factEvidenceBlock = {
    id: FACT_EVIDENCE_BLOCK_UUID,
    subjectType: 'COMPANY',
    subjectId: null,
    subjectLabel: null,
    attributeKey: 'ce_certificate_no',
    valueDisplay: `CE-LVD-2026-8841 (${EMBEDDED_DOC_UUID})`,
    riskLevel: 'HIGH',
    status: 'DRAFT',
    effectiveStatus: 'pending' as 'pending' | 'confirmed',
    effectiveExpired: false,
    validUntil: '2028-06-30',
    updatedAtIso: '2026-12-16T09:10:00.000Z',
    evidenceStatus: 'insufficient' as const,
    evidenceSourceFile: null,
    evidencePage: null,
    evidenceRegion: null,
    evidenceSnippet: null,
    photoStatus: 'not_applicable' as const,
  }
  const factMissingPhoto = {
    id: FACT_MISSING_PHOTO_UUID,
    subjectType: 'FACTORY',
    subjectId: FACTORY_UUID,
    subjectLabel: `Shenzhen SMT Workshop ${FACTORY_UUID}`,
    attributeKey: 'annual_capacity_units',
    valueDisplay: '1,200,000 pcs/year',
    riskLevel: 'LOW',
    status: 'DRAFT',
    effectiveStatus: 'pending' as 'pending' | 'confirmed',
    effectiveExpired: false,
    validUntil: null,
    updatedAtIso: '2026-12-16T09:20:00.000Z',
    confidence: 0.89,
    evidenceStatus: 'verified' as const,
    evidenceSourceFile: 'Factory_Audit_Overview.pdf',
    evidencePage: 2,
    evidenceRegion: 'P2-SectionB',
    evidenceSnippet: 'Verified annual output capacity: 1,200,000 pcs/year across 4 SMT lines.',
    photoStatus: 'missing' as const,
  }
  const factAlreadyConfirmed = {
    id: FACT_ALREADY_CONFIRMED_UUID,
    subjectType: 'PRODUCT',
    subjectId: PRODUCT_UUID,
    subjectLabel: 'IP66 Linear High Bay 150W',
    attributeKey: 'housing_material',
    valueDisplay: 'Die-cast Aluminum',
    riskLevel: 'LOW',
    status: 'CONFIRMED',
    effectiveStatus: 'confirmed' as 'pending' | 'confirmed',
    effectiveExpired: false,
    validUntil: null,
    updatedAtIso: '2026-12-16T08:30:00.000Z',
  }
  return [factOk, factEvidenceBlock, factMissingPhoto, factAlreadyConfirmed] as const
}

type SampleFactItem = ReturnType<typeof buildSampleFacts>[number]

function buildSnapshot(
  items: readonly SampleFactItem[] = buildSampleFacts(),
  layoutParse?: {
    freeQuotaPages?: number
    parsedPagesUsed?: number
    documentsCount?: number
    status?: 'connected' | 'unconnected' | 'empty'
  } | null,
) {
  const counts = { pending: 0, confirmed: 0, expired: 0, rejected: 0 }
  for (const item of items) {
    if (item.effectiveStatus === 'pending') counts.pending += 1
    else if (item.effectiveStatus === 'confirmed') counts.confirmed += 1
  }
  return {
    utcToday: '2026-12-16',
    counts,
    items,
    ...(layoutParse !== undefined ? { layoutParse } : {}),
  }
}

function dispatchTouchSwipe(target: HTMLElement, startX: number, endX: number, startY = 180, endY = 184) {
  target.dispatchEvent(
    new TouchEvent('touchstart', {
      bubbles: true,
      cancelable: true,
      touches: [{ clientX: startX, clientY: startY } as Touch],
    }),
  )
  target.dispatchEvent(
    new TouchEvent('touchmove', {
      bubbles: true,
      cancelable: true,
      touches: [{ clientX: endX, clientY: endY } as Touch],
    }),
  )
  target.dispatchEvent(
    new TouchEvent('touchend', {
      bubbles: true,
      cancelable: true,
      changedTouches: [{ clientX: endX, clientY: endY } as Touch],
    }),
  )
}

function dispatchPointerSwipe(target: HTMLElement, startX: number, endX: number, startY = 180, endY = 184) {
  target.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      clientX: startX,
      clientY: startY,
    }),
  )
  target.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      clientX: endX,
      clientY: endY,
    }),
  )
  target.dispatchEvent(
    new PointerEvent('pointerup', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      clientX: endX,
      clientY: endY,
    }),
  )
}

describe('ADM-ONBOARDING-FACT-SWIPE · 1. 会话守卫、AppShell 壳层与加载/出错边界', () => {
  it('未登录访问 /onboarding/fact-review 由会话守卫重定向至 /login，绝不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: OnboardingFactReviewPage } = await loadFactReviewModule<FactReviewPageModule>('page.tsx')
    await expect(OnboardingFactReviewPage()).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)('%s · loading.tsx 使用 RouteSkeleton 渲染 aria-busy 骨架屏、支持 reduced-motion 且无重复 <main>', async (locale) => {
    const { default: FactReviewLoading } = await loadFactReviewModule<{ default: ComponentType }>('loading.tsx')
    await renderWithIntl(h(FactReviewLoading), locale)

    const region = get<HTMLElement>('[data-route-state="loading"]')
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('main')).toBeNull()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') {
      expect(container.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · error.tsx 声明 use client、渲染 role="alert" 与 >=44px 重试按钮且绝不泄露内部凭据或堆栈', async (locale) => {
    const errorPath = join(routeDir, 'error.tsx')
    expect(existsSync(errorPath)).toBe(true)
    const errorSrc = readFileSync(errorPath, 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const { default: FactReviewError } = await loadFactReviewModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://admin:top_secret@db.internal:5432/prod'), {
      digest: 'FACT_SWIPE_503',
      stack: 'Error: internal-frame\n    at /srv/admin/fact-review/secret.ts:12:5',
    })

    await renderWithIntl(h(FactReviewError, { error: leakyError, reset }), locale)

    expect(get<HTMLElement>('[data-route-state="error"]')).toBeTruthy()
    expect(get<HTMLElement>('[role="alert"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()

    const fullText = container.textContent ?? ''
    expect(fullText).not.toContain('postgres://')
    expect(fullText).not.toContain('top_secret')
    expect(fullText).not.toContain('internal-frame')
    if (locale === 'en') {
      expect(fullText).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-ONBOARDING-FACT-SWIPE · 2. w4 免费版面解析结果预览与加载/失败/未接入/空态诚实呈现', () => {
  it('加载中与 API 503/403 失败时均不伪造 0 条目，失败后点击重试可恢复至真实就绪数据', async () => {
    let resolveInitialLoad!: (res: Response) => void
    fetcher.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInitialLoad = resolve
        }),
    )

    const main = await mountFactReviewPage('zh-CN')
    const previewCard = get<HTMLElement>('[data-fact-review-card="layout-parse-preview"]', main)
    expect(previewCard.getAttribute('data-parse-preview-state')).toBe('loading')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', previewCard).textContent).toContain('—')

    // 第一次返回 403 权限/异常：展示 role="alert" 与 —，绝不伪造 0
    await act(async () => {
      resolveInitialLoad(jsonResponse({ error: 'forbidden' }, 403))
    })
    expect(previewCard.getAttribute('data-parse-preview-state')).toBe('error')
    expect(get<HTMLElement>('[data-parse-metric="extracted-facts"]', previewCard).textContent).toContain('—')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', previewCard).textContent).toContain('—')
    expect(main.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0)

    // 点击重试返回真实账本与免费版面解析额度（已解析 6 / 20 页）
    fetcher.mockResolvedValueOnce(
      jsonResponse(
        buildSnapshot(buildSampleFacts(), {
          freeQuotaPages: 20,
          parsedPagesUsed: 6,
          documentsCount: 2,
          status: 'connected',
        }),
      ),
    )

    const retryBtn = get<HTMLButtonElement>('button[data-parse-preview-action="retry"]', previewCard)
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())

    expect(previewCard.getAttribute('data-parse-preview-state')).toBe('ready')
    expect(get<HTMLElement>('[data-parse-metric="free-pages"]', previewCard).textContent).toContain('6 / 20')
    expect(get<HTMLElement>('[data-parse-metric="extracted-facts"]', previewCard).textContent).toContain('4')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', previewCard).textContent).toContain('3')
    expect(get<HTMLElement>('[data-parse-metric="evidence-required"]', previewCard).textContent).toContain('1')
    expect(get<HTMLElement>('[data-parse-metric="missing-photo"]', previewCard).textContent).toContain('1')
  })

  it('当 GET /api/merchant/facts 未附带版面页数遥测时诚实展示 — / 20（绝不虚构已解析页数），空账本展示清晰空态', async () => {
    fetcher.mockResolvedValueOnce(jsonResponse(buildSnapshot([])))
    const main = await mountFactReviewPage('en')

    const previewCard = get<HTMLElement>('[data-fact-review-card="layout-parse-preview"]', main)
    expect(previewCard.getAttribute('data-parse-preview-state')).toBe('ready')
    expect(get<HTMLElement>('[data-parse-metric="free-pages"]', previewCard).textContent).toContain('— / 20')
    expect(get<HTMLElement>('[data-deck-state="empty"]', main)).toBeTruthy()
    expect(main.querySelector('a[href="/onboarding"]')).toBeTruthy()
    expect(main.querySelector('a[href="/onboarding/plan-estimate"]')).toBeTruthy()
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })
})

describe('ADM-ONBOARDING-FACT-SWIPE · 3. w6 按钮 + 左右滑动手势 + 键盘等价操作与权威确认计数减 1', () => {
  it('每次滑动均有显式按钮与键盘替代；按钮确认与右滑手势仅在 2xx 确认回执后使待确认计数减 1，500 报错时保留计数并告警', async () => {
    const sample = buildSampleFacts()
    const [factOk, , factMissingPhoto] = sample
    fetcher.mockResolvedValueOnce(
      jsonResponse(
        buildSnapshot(sample, {
          freeQuotaPages: 20,
          parsedPagesUsed: 5,
          documentsCount: 2,
          status: 'connected',
        }),
      ),
    )

    const main = await mountFactReviewPage('zh-CN')
    const deck = get<HTMLElement>('[data-fact-review-card="swipe-deck"]', main)
    const preview = get<HTMLElement>('[data-fact-review-card="layout-parse-preview"]', main)

    // 初始 3 条待确认（FACT-01 可确认、FACT-02 缺证据、FACT-03 缺实拍图但事实本身有证据可确认），1 条已确认
    expect(deck.getAttribute('data-deck-pending-count')).toBe('3')
    expect(deck.getAttribute('data-deck-confirmed-count')).toBe('1')

    // 验证第 1 张卡完整渲染字段名、候选值与单位、来源页码区域与摘录，且每个手势方向都有显式 >=44px 按钮
    const firstCard = get<HTMLElement>('[data-fact-swipe-card="FACT-01"]', deck)
    expect(get<HTMLElement>('[data-fact-value]', firstCard).textContent).toBe('100')
    expect(get<HTMLElement>('[data-fact-unit]', firstCard).textContent).toBe('pcs')
    const evidenceBox = get<HTMLElement>('[data-fact-evidence-box]', firstCard)
    expect(evidenceBox.textContent).toContain('P4-Table2-Row3')
    expect(evidenceBox.textContent).toContain('100 pcs')

    const prevBtn = get<HTMLButtonElement>('button[data-deck-action="previous"]', deck)
    const skipBtn = get<HTMLButtonElement>('button[data-deck-action="skip"][data-swipe-equivalent="left"]', deck)
    const confirmBtn = get<HTMLButtonElement>('button[data-deck-action="confirm"][data-swipe-equivalent="right"]', deck)
    expect(prevBtn.className).toContain('min-h-11')
    expect(skipBtn.className).toContain('min-h-11')
    expect(confirmBtn.className).toContain('min-h-11')
    expect(confirmBtn.disabled).toBe(false)

    // 未达 72px 阈值的轻微拖动不触发任何请求或切卡
    await act(async () => {
      dispatchPointerSwipe(firstCard, 120, 168)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(get<HTMLElement>('[data-fact-swipe-card="FACT-01"]', deck)).toBeTruthy()

    // 模拟服务端 500 失败：不得乐观扣减待确认计数，且必须渲染 role="alert"
    fetcher.mockResolvedValueOnce(jsonResponse({ error: 'internal_error' }, 500))
    await act(async () => {
      confirmBtn.click()
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/merchant/facts/${FACT_OK_1_UUID}/confirm`)
    expect(deck.getAttribute('data-deck-pending-count')).toBe('3')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', preview).textContent).toContain('3')
    expect(get<HTMLElement>('[role="alert"][data-fact-confirm-error="failed"]', deck)).toBeTruthy()

    // 按钮点击确认成功（服务端返回 200 CONFIRMED JSON）：待确认计数精确减 1（3 -> 2），已确认升至 2
    const confirmedFact1 = {
      ...factOk,
      status: 'CONFIRMED',
      effectiveStatus: 'confirmed' as const,
    }
    let resolveConfirm1!: (res: Response) => void
    fetcher.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveConfirm1 = resolve
        }),
    )

    await act(async () => {
      confirmBtn.click()
    })
    // 请求在途期间严禁提前乐观减 1
    expect(deck.getAttribute('data-deck-pending-count')).toBe('3')

    await act(async () => {
      resolveConfirm1(jsonResponse({ fact: confirmedFact1 }, 200))
    })
    expect(deck.getAttribute('data-deck-pending-count')).toBe('2')
    expect(deck.getAttribute('data-deck-confirmed-count')).toBe('2')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', preview).textContent).toContain('2')

    // 当前自动切到 FACT-02（高风险缺证据卡）：左滑手势（deltaX <= -72px）标记待补料并跳到下一张 FACT-03，不调用 confirm
    const secondCard = get<HTMLElement>('[data-fact-swipe-card="FACT-02"]', deck)
    await act(async () => {
      dispatchTouchSwipe(secondCard, 240, 140)
    })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(deck.getAttribute('data-deck-flagged-count')).toBe('1')
    expect(deck.getAttribute('data-deck-pending-count')).toBe('2')

    // 当前位于 FACT-03：测试右滑手势（deltaX >= 72px）权威确认使计数再减 1（2 -> 1）
    const thirdCard = get<HTMLElement>('[data-fact-swipe-card="FACT-03"]', deck)
    const confirmedFact3 = {
      ...factMissingPhoto,
      status: 'CONFIRMED',
      effectiveStatus: 'confirmed' as const,
    }
    fetcher.mockResolvedValueOnce(jsonResponse({ fact: confirmedFact3 }, 200))

    await act(async () => {
      dispatchPointerSwipe(thirdCard, 100, 196)
    })
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(fetcher.mock.calls[3]?.[0]).toBe(`/api/merchant/facts/${FACT_MISSING_PHOTO_UUID}/confirm`)
    expect(deck.getAttribute('data-deck-pending-count')).toBe('1')
    expect(deck.getAttribute('data-deck-confirmed-count')).toBe('3')
    expect(get<HTMLElement>('[data-parse-metric="pending-confirmation"]', preview).textContent).toContain('1')
  })

  it('聚焦卡片支持 ArrowLeft（跳过标记）与 ArrowRight（确认事实）键盘快捷键操作', async () => {
    const [factOk, , factMissingPhoto] = buildSampleFacts()
    const sample = [factOk, factMissingPhoto] as const
    fetcher.mockResolvedValueOnce(jsonResponse(buildSnapshot(sample)))

    const main = await mountFactReviewPage('en')
    const deck = get<HTMLElement>('[data-fact-review-card="swipe-deck"]', main)
    const card1 = get<HTMLElement>('[data-fact-swipe-card="FACT-01"]', deck)
    card1.focus()

    // ArrowLeft 等价于左滑/跳过标记，切至第 2 张卡
    await act(async () => {
      card1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(deck.getAttribute('data-deck-flagged-count')).toBe('1')
    const card2 = get<HTMLElement>('[data-fact-swipe-card="FACT-02"]', deck)

    // ArrowRight 等价于右滑/确认事实
    fetcher.mockResolvedValueOnce(
      jsonResponse({
        fact: { ...factMissingPhoto, status: 'CONFIRMED', effectiveStatus: 'confirmed' },
      }),
    )
    card2.focus()
    await act(async () => {
      card2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/merchant/facts/${FACT_MISSING_PHOTO_UUID}/confirm`)
    expect(deck.getAttribute('data-deck-pending-count')).toBe('1')
  })
})

describe('ADM-ONBOARDING-FACT-SWIPE · 4. Access/evidence 证据不足阻断与 Access/missing 缺实拍图引导', () => {
  it('Access/evidence：证据不足时同时禁用确认按钮并拦截右滑手势与 ArrowRight，展示补传证据链接（/facts）', async () => {
    const [, factEvidenceBlock] = buildSampleFacts()
    fetcher.mockResolvedValueOnce(jsonResponse(buildSnapshot([factEvidenceBlock])))

    const main = await mountFactReviewPage('zh-CN')
    const deck = get<HTMLElement>('[data-fact-review-card="swipe-deck"]', main)
    const blockedCard = get<HTMLElement>('[data-fact-swipe-card="FACT-01"]', deck)

    expect(blockedCard.getAttribute('data-evidence-status')).toBe('insufficient')
    const guardBanner = get<HTMLElement>('[data-access-guard="insufficient-evidence"]', blockedCard)
    const uploadLink = get<HTMLAnchorElement>('a[data-evidence-upload-link="/facts"]', guardBanner)
    expect(uploadLink.getAttribute('href')).toBe('/facts')
    expect(uploadLink.className).toContain('min-h-11')

    // 确认按钮必须处于 disabled
    const confirmBtn = get<HTMLButtonElement>('button[data-deck-action="confirm"]', deck)
    expect(confirmBtn.disabled).toBe(true)
    await act(async () => confirmBtn.click())
    expect(fetcher).toHaveBeenCalledTimes(1)

    // 右滑手势 >= 72px 也必须被硬阻断，绝不发出 POST confirm 请求，并给出 role="alert" 提示
    await act(async () => {
      dispatchTouchSwipe(blockedCard, 80, 200)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(deck.getAttribute('data-deck-pending-count')).toBe('1')
    expect(get<HTMLElement>('[role="alert"][data-fact-confirm-error="evidence_blocked"]', deck)).toBeTruthy()

    // ArrowRight 键盘快捷键同样被硬阻断
    blockedCard.focus()
    await act(async () => {
      blockedCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('Access/missing：缺实拍图时渲染真实拍摄上传引导（/assets 与 /content），绝不渲染图库或 AI 占位 <img>', async () => {
    const [, , factMissingPhoto] = buildSampleFacts()
    fetcher.mockResolvedValueOnce(jsonResponse(buildSnapshot([factMissingPhoto])))

    const main = await mountFactReviewPage('en')
    const deck = get<HTMLElement>('[data-fact-review-card="swipe-deck"]', main)
    const card = get<HTMLElement>('[data-fact-swipe-card="FACT-01"]', deck)

    expect(card.getAttribute('data-photo-status')).toBe('missing')
    const missingBanner = get<HTMLElement>('[data-access-guard="missing-photo"]', card)
    const assetsLink = get<HTMLAnchorElement>('a[data-missing-photo-link="/assets"]', missingBanner)
    const contentLink = get<HTMLAnchorElement>('a[data-missing-photo-content-link="/content"]', missingBanner)
    expect(assetsLink.getAttribute('href')).toBe('/assets')
    expect(contentLink.getAttribute('href')).toBe('/content')
    expect(assetsLink.className).toContain('min-h-11')
    expect(contentLink.className).toContain('min-h-11')

    // 严禁使用任何图库或 AI 生成占位图
    expect(card.querySelectorAll('img').length).toBe(0)
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })
})

describe('ADM-ONBOARDING-FACT-SWIPE · 5. 双语对称、Tokens v2 零硬编码色值、min-h-11 触控目标与零 UUID 泄漏', () => {
  it.each(['zh-CN', 'en'] as const)('%s · 全 DOM（textContent 与 innerHTML）零 36 位 UUID 泄漏且全部交互按钮/链接满足 min-h-11', async (locale) => {
    fetcher.mockResolvedValueOnce(
      jsonResponse(
        buildSnapshot(buildSampleFacts(), {
          freeQuotaPages: 20,
          parsedPagesUsed: 6,
          documentsCount: 2,
          status: 'connected',
        }),
      ),
    )

    const main = await mountFactReviewPage(locale)
    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const controls = Array.from(main.querySelectorAll<HTMLElement>('button, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(5)
    for (const ctrl of controls) {
      expect(ctrl.className, `交互元素缺少 >=44px 触控尺寸: ${ctrl.outerHTML}`).toMatch(/\b(?:min-h-11|size-11)\b/)
    }
  })

  it('messages.{zh-CN,en}.json 100% 键集对齐、英文零中文、源码零硬编码 hex/rgb/hsl 且纯模型无 use client', () => {
    expect(existsSync(routeDir)).toBe(true)
    const zh = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en 空值: ${k}`).not.toBe('')
      expect(v, `en 残留中文或全角字符: ${k}`).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const modelSrc = readFileSync(join(routeDir, 'fact-swipe-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const entries = readdirSync(routeDir).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(entries.length).toBeGreaterThanOrEqual(7)
    for (const file of entries) {
      const code = stripComments(readFileSync(join(routeDir, file), 'utf8'))
      expect(code, `${file} 不得包含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 不得包含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }
  })
})
