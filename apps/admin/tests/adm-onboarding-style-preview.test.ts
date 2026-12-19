// @vitest-environment happy-dom
// ADM-ONBOARDING-STYLE-PREVIEW（UI-AU-17a / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/style-preview 会话守卫（未登录重定向 /login 零 fetch）、AppShell 壳层、loading.tsx 与 'use client' error.tsx（含 36 位 UUID digest 拦截）；
// 2. 前后步骤衔接导航：完整提供返回 /onboarding/fact-review、返回 /onboarding 与继续前往 /onboarding/preflight 入口，并支持查询参数初始化方案与视口；
// 3. w7 / Style A/B/C 三套风格实时切换：A（工业专业 boxed/overlay/centered）、B（现代展厅 split/side-by-side/compact）、C（简约目录 full-bleed/image-top/columns），关联 @platform/renderer/builtin-themes 内置行业主题并展示已确认商户事实（自动脱敏 UUID）；
// 4. 1440px 桌面 / 390px 手机双视口预览切换：390px 模式采用 max-w-[390px] + min-w-0 + overflow-x-clip 单栏无横向溢出，零 100vw；
// 5. Watermark 未付费/生成前水印预览态与水印开关：默认叠加画布预览水印与未上线/未解锁商业导出诚实提示（商业导出按钮严格 disabled）；关闭示例水印开关仅隐藏画布网格水印以便核对排版，严禁伪造已上线或已解锁商业导出；
// 6. w8 / L05 生成预览与诚实降级态（B-005）：POST /api/onboarding/generate 在 404/501/503 或 aiRewritten=false 时诚实降级为内置行业模板骨架预览（明确标注未经 AI 改写），403/500/网络异常渲染 role="alert" 绝不伪造成功，200 权威 AI 回执切入 ai_ready 并脱敏短编号；
// 7. 原生 <dialog> 放大预览弹层：showModal() / close() 焦点归位，严禁冗余 role="dialog" 与 aria-modal，支持弹层内切换方案与视口；
// 8. 双语 zh-CN/en 100% 键集对齐（en 零中文字符与全角标点、双语零内部代号泄漏）、全交互控件 min-h-11（>=44px）、Tokens v2 零硬编码色值、全 DOM 零 36 位 UUID 泄漏。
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
const routeDir = join(adminAppDir, 'onboarding/style-preview')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SESSION_UUID = '10112233-4455-4666-8777-8899aabbccdd'
const SITE_UUID = '20223344-5566-4777-8888-99aabbccddee'
const FACT_CONFIRMED_1_UUID = '30334455-6677-4888-9999-aabbccddeeff'
const FACT_CONFIRMED_2_UUID = '40445566-7788-4999-8aaa-bbccddeeff00'
const FACT_PENDING_UUID = '50556677-8899-4aaa-9bbb-ccddeeff0011'
const EMBEDDED_ASSET_UUID = '60667788-99aa-4bbb-8ccc-ddeeff001122'
const GENERATED_DRAFT_UUID = '70778899-aabb-4ccc-9ddd-eeff00112233'

interface StylePreviewPageProps {
  readonly searchParams?: Promise<{ scheme?: string; theme?: string; viewport?: string }>
}

interface StylePreviewPageModule {
  readonly default: (props?: StylePreviewPageProps) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface StylePreviewLoadingModule {
  readonly default: () => Promise<ReactElement>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface StylePreviewErrorModule {
  readonly default: ComponentType<RouteErrorBoundaryProps>
}

interface StylePreviewModelModule {
  readonly STYLE_SCHEME_KEYS: readonly ['A', 'B', 'C']
  readonly STYLE_PREVIEW_PAGE_KEYS: readonly ['home', 'products', 'company', 'certificates', 'faq', 'contact']
  readonly redactUuidText: (input: string | null | undefined) => string
  readonly toShortRef: (rawId: string | null | undefined, prefix: string) => string
  readonly normalizeStyleScheme: (raw: string | null | undefined) => 'A' | 'B' | 'C'
  readonly schemeToThemeSlug: (scheme: 'A' | 'B' | 'C') => 'technical' | 'architectural' | 'catalog'
  readonly normalizePreviewViewport: (raw: string | null | undefined) => 'desktop' | 'mobile'
  readonly resolveStyleSchemeProfiles: (industryCode: string | null | undefined) => ReadonlyArray<{
    readonly scheme: 'A' | 'B' | 'C'
    readonly themeSlug: 'technical' | 'architectural' | 'catalog'
    readonly builtinThemeId: string
    readonly containerPx: number
    readonly layout: {
      readonly header: 'split' | 'centered' | 'classic'
      readonly hero: 'boxed' | 'split' | 'full-bleed'
      readonly productCard: 'overlay' | 'side-by-side' | 'image-top'
      readonly footer: 'centered' | 'compact' | 'columns'
    }
  }>
  readonly evaluateWatermarkState: (input: {
    readonly hasLiveRelease: boolean
    readonly firstFundCompleted: boolean
    readonly watermarkOverlayToggle: boolean
    readonly confirmedFactsCount: number | null
  }) => {
    readonly isCommercialUnlocked: boolean
    readonly mandatoryPrepublishNotice: boolean
    readonly showCanvasWatermarkOverlay: boolean
    readonly usesSamplePlaceholders: boolean
  }
  readonly classifyGenerateDraftResponse: (
    status: number,
    rawBody: unknown,
  ) =>
    | {
        readonly outcome: 'ai_ready'
        readonly draftRef: string
        readonly aiRewritten: true
        readonly pages: readonly string[]
      }
    | {
        readonly outcome: 'template_fallback'
        readonly draftRef: string
        readonly aiRewritten: false
        readonly pages: readonly string[]
      }
    | {
        readonly outcome: 'error'
        readonly errorKind: 'unauthorized' | 'forbidden' | 'validation_failed' | 'server_failed'
      }
}

async function loadStylePreviewModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(routeDir, fileName))) as T
}

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-style-preview@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/style-preview')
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

async function mountStylePreviewPage(locale: EnabledAdminLocale = 'zh-CN', search?: { scheme?: string; theme?: string; viewport?: string }) {
  jar.set('locale', locale)
  const { default: OnboardingStylePreviewPage } = await loadStylePreviewModule<StylePreviewPageModule>('page.tsx')
  const element = await OnboardingStylePreviewPage(search ? { searchParams: Promise.resolve(search) } : undefined)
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

function buildMarketsPayload(industryCode = 'lighting') {
  return {
    session: {
      id: SESSION_UUID,
      status: 'IN_PROGRESS' as const,
      currentStep: 'STYLE',
      completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'FACTS'],
      industryCode,
      businessType: 'oem',
      targetMarkets: ['DE', 'US'],
      siteLocales: ['en', 'de'],
      defaultLocale: 'en',
    },
  }
}

function buildFactsPayload() {
  return {
    utcToday: '2026-12-16',
    counts: { pending: 1, confirmed: 2, expired: 0, rejected: 0 },
    items: [
      {
        id: FACT_CONFIRMED_1_UUID,
        subjectType: 'PRODUCT',
        subjectId: EMBEDDED_ASSET_UUID,
        subjectLabel: `IP66 Linear High Bay 150W ${EMBEDDED_ASSET_UUID}`,
        attributeKey: 'luminous_efficacy',
        valueDisplay: '170 lm/W',
        riskLevel: 'MEDIUM',
        status: 'CONFIRMED',
        effectiveStatus: 'confirmed' as const,
        effectiveExpired: false,
        validUntil: null,
        updatedAtIso: '2026-12-16T08:00:00.000Z',
      },
      {
        id: FACT_CONFIRMED_2_UUID,
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: 'Export Compliance',
        attributeKey: 'iso_certification',
        valueDisplay: `ISO 9001:2015 (${EMBEDDED_ASSET_UUID})`,
        riskLevel: 'HIGH',
        status: 'CONFIRMED',
        effectiveStatus: 'confirmed' as const,
        effectiveExpired: false,
        validUntil: '2028-12-31',
        updatedAtIso: '2026-12-16T08:05:00.000Z',
      },
      {
        id: FACT_PENDING_UUID,
        subjectType: 'PRODUCT',
        subjectId: EMBEDDED_ASSET_UUID,
        subjectLabel: 'Pending Floodlight',
        attributeKey: 'moq_pieces',
        valueDisplay: '200 pcs',
        riskLevel: 'LOW',
        status: 'DRAFT',
        effectiveStatus: 'pending' as const,
        effectiveExpired: false,
        validUntil: null,
        updatedAtIso: '2026-12-16T08:10:00.000Z',
      },
    ],
  }
}

function buildReleasesPayload(hasLive = false) {
  return {
    site: {
      id: SITE_UUID,
      defaultLocale: 'en',
      locales: ['en', 'de'],
      currentReleaseId: hasLive ? GENERATED_DRAFT_UUID : null,
      draftPageCount: 2,
    },
    releases: hasLive
      ? [
          {
            id: GENERATED_DRAFT_UUID,
            version: 1,
            status: 'LIVE',
            qaStatus: 'PASSED',
            blockingCount: 0,
            warningCount: 0,
            rollbackOfId: null,
            rollbackOfVersion: null,
            publishedAt: '2026-12-16T07:50:00.000Z',
            createdAt: '2026-12-16T07:45:00.000Z',
          },
        ]
      : [],
  }
}

function mockStandardContextFetch(options?: { industryCode?: string; hasLiveRelease?: boolean; onGenerate?: (body: unknown) => Response | Promise<Response> }) {
  fetcher.mockImplementation(async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(rawUrl, 'http://localhost:3100')
    const method = (init?.method ?? 'GET').toUpperCase()

    if (method === 'GET' && url.pathname === '/api/onboarding/markets') {
      return Response.json(buildMarketsPayload(options?.industryCode ?? 'lighting'))
    }
    if (method === 'GET' && url.pathname === '/api/merchant/facts') {
      return Response.json(buildFactsPayload())
    }
    if (method === 'GET' && url.pathname === '/api/releases') {
      return Response.json(buildReleasesPayload(options?.hasLiveRelease ?? false))
    }
    if (method === 'POST' && url.pathname === '/api/onboarding/generate') {
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (options?.onGenerate) {
        return await options.onGenerate(parsedBody)
      }
      return Response.json({ code: 'not_implemented' }, { status: 501 })
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`)
  })
}

describe('ADM-ONBOARDING-STYLE-PREVIEW · 1. 会话守卫、路由骨架/错误边界与步骤衔接入口', () => {
  it('未登录访问 /onboarding/style-preview 由会话守卫重定向至 /login，零 fetch 请求', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: OnboardingStylePreviewPage } = await loadStylePreviewModule<StylePreviewPageModule>('page.tsx')
    await expect(OnboardingStylePreviewPage()).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('loading.tsx 与 error.tsx 满足无障碍规范、拦截 36 位 UUID digest，且全部恢复/返回控件满足 min-h-11', async () => {
    const { default: Loading } = await loadStylePreviewModule<StylePreviewLoadingModule>('loading.tsx')
    const loadingEl = await Loading()
    await renderWithIntl(loadingEl, 'zh-CN')
    const loadingSection = get<HTMLElement>('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(loadingSection.querySelector('progress')).toBeTruthy()

    const errorFile = join(routeDir, 'error.tsx')
    expect(readFileSync(errorFile, 'utf8')).toMatch(/^['"]use client['"]/)
    const { default: ErrorBoundary } = await loadStylePreviewModule<StylePreviewErrorModule>('error.tsx')

    // 1) 传入安全短参考码时正常展示，点击重试调用 reset
    const resetSpy = vi.fn()
    const safeErr = Object.assign(new Error('preview render failed'), { digest: 'ERR_STYLE_2026' })
    await renderWithIntl(h(ErrorBoundary, { error: safeErr, reset: resetSpy }), 'en')
    const errorSection = get<HTMLElement>('[data-route-state="error"]')
    expect(errorSection.querySelector('[role="alert"]')).toBeTruthy()
    expect(errorSection.textContent ?? '').toContain('ERR_STYLE_2026')
    expect(errorSection.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]', errorSection)
    const backFactLink = get<HTMLAnchorElement>('a[data-route-action="back-fact-review"]', errorSection)
    const backWizardLink = get<HTMLAnchorElement>('a[data-route-action="back-onboarding"]', errorSection)
    expect(backFactLink.getAttribute('href')).toBe('/onboarding/fact-review')
    expect(backWizardLink.getAttribute('href')).toBe('/onboarding')
    for (const ctrl of [retryBtn, backFactLink, backWizardLink]) {
      expect(ctrl.className).toContain('min-h-11')
    }
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 2) 若 digest 为 36 位 UUID，必须彻底拦截不输出至 DOM
    const uuidErr = Object.assign(new Error('internal failure'), { digest: SESSION_UUID })
    await renderWithIntl(h(ErrorBoundary, { error: uuidErr, reset: resetSpy }), 'zh-CN')
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('页头与页脚提供返回 /onboarding/fact-review、返回 /onboarding 与继续前往 /onboarding/preflight 衔接入口，并支持查询参数初始化方案与视口', async () => {
    mockStandardContextFetch()
    const main = await mountStylePreviewPage('zh-CN', { scheme: 'B', viewport: 'mobile' })

    const headerBackFact = get<HTMLAnchorElement>('a[data-style-nav="back-fact-review"]', main)
    const headerBackWizard = get<HTMLAnchorElement>('a[data-style-nav="back-wizard"]', main)
    const headerContinuePreflight = get<HTMLAnchorElement>('a[data-style-nav="continue-preflight"]', main)
    expect(headerBackFact.getAttribute('href')).toBe('/onboarding/fact-review')
    expect(headerBackWizard.getAttribute('href')).toBe('/onboarding')
    expect(headerContinuePreflight.getAttribute('href')).toBe('/onboarding/preflight')

    const footer = get<HTMLElement>('[data-style-footer-nav]', main)
    const footerFact = get<HTMLAnchorElement>('a[data-style-footer-link="fact-review"]', footer)
    const footerEstimate = get<HTMLAnchorElement>('a[data-style-footer-link="plan-estimate"]', footer)
    const footerPreflight = get<HTMLAnchorElement>('a[data-style-footer-link="preflight"]', footer)
    expect(footerFact.getAttribute('href')).toBe('/onboarding/fact-review')
    expect(footerEstimate.getAttribute('href')).toBe('/onboarding/plan-estimate?theme=architectural')
    expect(footerPreflight.getAttribute('href')).toBe('/onboarding/preflight')

    const stage = get<HTMLElement>('[data-style-card="layout-stage"]', main)
    expect(stage.getAttribute('data-active-scheme')).toBe('B')
    expect(stage.getAttribute('data-active-viewport')).toBe('mobile')
  })
})

describe('ADM-ONBOARDING-STYLE-PREVIEW · 2. w7 三套风格方案（A/B/C）与双视口（1440px/390px）实时切换', () => {
  it('支持在方案 A（工业专业）/ B（现代展厅）/ C（简约目录）间实时切换，同步内置行业主题、版式结构与已确认事实预览', async () => {
    mockStandardContextFetch({ industryCode: 'lighting' })
    const main = await mountStylePreviewPage('zh-CN')

    const selectorCard = get<HTMLElement>('[data-style-card="scheme-selector"]', main)
    const stage = get<HTMLElement>('[data-style-card="layout-stage"]', main)
    const btnA = get<HTMLButtonElement>('button[data-style-scheme-option="A"]', selectorCard)
    const btnB = get<HTMLButtonElement>('button[data-style-scheme-option="B"]', selectorCard)
    const btnC = get<HTMLButtonElement>('button[data-style-scheme-option="C"]', selectorCard)

    // 默认方案 A：工业专业（lighting-industrial：boxed 首屏 + overlay 规格卡 + centered 底栏）
    expect(btnA.getAttribute('aria-pressed')).toBe('true')
    expect(btnB.getAttribute('aria-pressed')).toBe('false')
    expect(btnC.getAttribute('aria-pressed')).toBe('false')
    expect(stage.getAttribute('data-active-scheme')).toBe('A')
    expect(stage.getAttribute('data-active-builtin-theme')).toBe('lighting-industrial')
    expect(stage.querySelector('[data-stage-hero="boxed"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-cards="overlay"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-footer="centered"]')).toBeTruthy()

    // 已确认商户事实真实注入画布且完全抹除 36 位 UUID
    expect(get<HTMLElement>('[data-stage-confirmed-count]', stage).textContent?.trim()).toBe('2')
    const factsBox = get<HTMLElement>('[data-stage-confirmed-facts]', stage)
    expect(factsBox.textContent ?? '').toContain('170 lm/W')
    expect(factsBox.textContent ?? '').toContain('ISO 9001:2015')
    expect(factsBox.innerHTML).not.toMatch(RAW_UUID_RE)

    // 切换至方案 B：现代展厅（lighting-architectural：split 首屏 + side-by-side 展厅卡 + compact 底栏）
    await act(async () => btnB.click())
    expect(btnA.getAttribute('aria-pressed')).toBe('false')
    expect(btnB.getAttribute('aria-pressed')).toBe('true')
    expect(stage.getAttribute('data-active-scheme')).toBe('B')
    expect(stage.getAttribute('data-active-builtin-theme')).toBe('lighting-architectural')
    expect(stage.querySelector('[data-stage-hero="split"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-cards="side-by-side"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-footer="compact"]')).toBeTruthy()
    expect(get<HTMLElement>('[data-style-live-region]', main).getAttribute('role')).toBe('status')

    // 切换至方案 C：简约目录（lighting-studio：full-bleed 首屏 + image-top 目录卡 + columns 底栏）
    await act(async () => btnC.click())
    expect(btnB.getAttribute('aria-pressed')).toBe('false')
    expect(btnC.getAttribute('aria-pressed')).toBe('true')
    expect(stage.getAttribute('data-active-scheme')).toBe('C')
    expect(stage.getAttribute('data-active-builtin-theme')).toBe('lighting-studio')
    expect(stage.querySelector('[data-stage-hero="full-bleed"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-cards="image-top"]')).toBeTruthy()
    expect(stage.querySelector('[data-stage-footer="columns"]')).toBeTruthy()
  })

  it('桌面（1440px）与手机（390px）双视口预览切换精准更新 aria-pressed，390px 容器具备防横向溢出护栏且零 100vw', async () => {
    mockStandardContextFetch()
    const main = await mountStylePreviewPage('en')

    const desktopBtn = get<HTMLButtonElement>('button[data-viewport-option="desktop"]', main)
    const mobileBtn = get<HTMLButtonElement>('button[data-viewport-option="mobile"]', main)
    const stage = get<HTMLElement>('[data-style-card="layout-stage"]', main)

    expect(desktopBtn.getAttribute('aria-pressed')).toBe('true')
    expect(mobileBtn.getAttribute('aria-pressed')).toBe('false')
    expect(stage.getAttribute('data-active-viewport')).toBe('desktop')

    await act(async () => mobileBtn.click())
    expect(desktopBtn.getAttribute('aria-pressed')).toBe('false')
    expect(mobileBtn.getAttribute('aria-pressed')).toBe('true')
    expect(stage.getAttribute('data-active-viewport')).toBe('mobile')

    const canvas = get<HTMLElement>('[data-style-stage-canvas]', stage)
    expect(canvas.className).toContain('max-w-[390px]')
    expect(canvas.className).toContain('min-w-0')
    expect(canvas.className).toContain('overflow-x-clip')
    expect(main.innerHTML).not.toContain('100vw')
  })
})

describe('ADM-ONBOARDING-STYLE-PREVIEW · 3. Watermark 未付费/生成前水印预览态与上下文失败诚实降级', () => {
  it('未完成首充/未发布上线时展示预览水印叠加层与诚实状态横幅（商业导出严格 disabled）；关闭示例水印开关绝不伪造已上线或解锁导出', async () => {
    mockStandardContextFetch({ hasLiveRelease: false })
    const main = await mountStylePreviewPage('zh-CN')

    const stage = get<HTMLElement>('[data-style-card="layout-stage"]', main)
    expect(stage.getAttribute('data-commercial-status')).toBe('preview_only')
    expect(stage.getAttribute('data-watermark-active')).toBe('true')

    // 默认可见画布预览水印层 + 未付费/未上线诚实状态横幅 + 锁定商业导出按钮
    expect(stage.querySelector('[data-style-watermark-overlay]')).toBeTruthy()
    const honestyBanner = get<HTMLElement>('[data-watermark-honesty-banner]', stage)
    const exportBtn = get<HTMLButtonElement>('button[data-style-action="commercial-export"]', honestyBanner)
    const estimateLink = get<HTMLAnchorElement>('a[data-watermark-link="plan-estimate"]', honestyBanner)
    expect(exportBtn.disabled).toBe(true)
    expect(estimateLink.getAttribute('href')).toContain('/onboarding/plan-estimate')

    // 关闭行业示例水印开关：画布网格水印层隐藏便于核对版式，但未上线诚实状态与商业导出锁定严格保持
    const watermarkCheckbox = get<HTMLInputElement>('input[data-style-toggle="watermark"]', main)
    expect(watermarkCheckbox.checked).toBe(true)
    await act(async () => watermarkCheckbox.click())
    expect(watermarkCheckbox.checked).toBe(false)
    expect(stage.getAttribute('data-watermark-active')).toBe('false')
    expect(stage.querySelector('[data-style-watermark-overlay]')).toBeNull()
    expect(stage.getAttribute('data-commercial-status')).toBe('preview_only')
    expect(get<HTMLElement>('[data-watermark-honesty-banner]', stage)).toBeTruthy()
    expect(get<HTMLButtonElement>('button[data-style-action="commercial-export"]', stage).disabled).toBe(true)
  })

  it('上下文接口 503 时渲染 role="alert" 与重试按钮，已确认事实数诚实显示 —（绝不伪造 0），重试成功后恢复真实计数', async () => {
    let shouldFailFacts = true
    fetcher.mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(rawUrl, 'http://localhost:3100')
      if (url.pathname === '/api/onboarding/markets') return Response.json(buildMarketsPayload('lighting'))
      if (url.pathname === '/api/releases') return Response.json(buildReleasesPayload(false))
      if (url.pathname === '/api/merchant/facts') {
        if (shouldFailFacts) return Response.json({ code: 'external_unavailable' }, { status: 503 })
        return Response.json(buildFactsPayload())
      }
      throw new Error(`Unexpected URL ${url.pathname}`)
    })

    const main = await mountStylePreviewPage('zh-CN')
    const workbench = get<HTMLElement>('[data-onboarding-style-preview-root]', main)
    expect(workbench.getAttribute('data-context-phase')).toBe('error')

    const errAlert = get<HTMLElement>('[data-style-context-error]', main)
    expect(errAlert.getAttribute('role')).toBe('alert')
    expect(get<HTMLElement>('[data-stage-confirmed-count]', main).textContent?.trim()).toBe('—')

    shouldFailFacts = false
    const retryBtn = get<HTMLButtonElement>('button[data-style-action="retry-context"]', errAlert)
    await act(async () => retryBtn.click())

    expect(workbench.getAttribute('data-context-phase')).toBe('ready')
    expect(main.querySelector('[data-style-context-error]')).toBeNull()
    expect(get<HTMLElement>('[data-stage-confirmed-count]', main).textContent?.trim()).toBe('2')
  })
})

describe('ADM-ONBOARDING-STYLE-PREVIEW · 4. w8 / L05 生成预览、AI 受限诚实降级与原生 <dialog> 放大弹层', () => {
  it('AI 生成受限（POST /api/onboarding/generate 返回 503/501）时诚实降级为内置行业模板骨架预览，明确标注未经 AI 改写', async () => {
    let capturedBody: unknown = null
    mockStandardContextFetch({
      industryCode: 'small_appliance',
      onGenerate: (body) => {
        capturedBody = body
        return Response.json({ code: 'external_unavailable' }, { status: 503 })
      },
    })

    const main = await mountStylePreviewPage('zh-CN')
    const btnC = get<HTMLButtonElement>('button[data-style-scheme-option="C"]', main)
    await act(async () => btnC.click())

    const genPanel = get<HTMLElement>('[data-style-card="draft-generation"]', main)
    expect(genPanel.getAttribute('data-generation-state')).toBe('idle')

    const genBtn = get<HTMLButtonElement>('button[data-style-action="generate-draft"]', genPanel)
    await act(async () => genBtn.click())

    expect(capturedBody).toEqual({
      scheme: 'C',
      theme: 'catalog',
      builtinThemeId: 'appliance-minimal',
      locale: 'zh-CN',
    })
    expect(genPanel.getAttribute('data-generation-state')).toBe('template_fallback')
    const fallbackReceipt = get<HTMLElement>('[data-generation-receipt="template_fallback"]', genPanel)
    expect(fallbackReceipt.getAttribute('role')).toBe('status')
    expect(get<HTMLElement>('[data-ai-rewrite-status="not_rewritten"]', genPanel)).toBeTruthy()
    expect(genPanel.querySelector('[data-generation-receipt="ai_ready"]')).toBeNull()

    for (const pageKey of ['home', 'products', 'company', 'certificates', 'faq', 'contact']) {
      expect(genPanel.querySelector(`[data-generated-page="${pageKey}"]`)).toBeTruthy()
    }
    expect(genPanel.querySelector('a[href="/onboarding/preflight"]')).toBeTruthy()
  })

  it('POST /api/onboarding/generate 返回 500 时渲染 role="alert" 绝不伪造已生成；返回 200 权威 AI 回执时切入 ai_ready 并脱敏 UUID', async () => {
    let attempt = 0
    mockStandardContextFetch({
      onGenerate: () => {
        attempt += 1
        if (attempt === 1) {
          return Response.json({ code: 'internal_error' }, { status: 500 })
        }
        return Response.json({
          mode: 'ai_generated',
          aiRewritten: true,
          draftId: GENERATED_DRAFT_UUID,
          pages: ['home', 'products', 'company', 'certificates', 'faq', 'contact'],
        })
      },
    })

    const main = await mountStylePreviewPage('en')
    const genPanel = get<HTMLElement>('[data-style-card="draft-generation"]', main)
    const genBtn = get<HTMLButtonElement>('button[data-style-action="generate-draft"]', genPanel)

    // 第 1 次：500 服务端报错 -> 渲染 role="alert"，不进入 ai_ready 或 template_fallback
    await act(async () => genBtn.click())
    expect(genPanel.getAttribute('data-generation-state')).toBe('error')
    expect(get<HTMLElement>('[data-generate-error="server_failed"]', genPanel).getAttribute('role')).toBe('alert')
    expect(genPanel.querySelector('[data-generation-receipt]')).toBeNull()

    // 第 2 次：200 权威 AI 回执 -> 进入 ai_ready，展示脱敏短编号且零原始 UUID
    await act(async () => genBtn.click())
    expect(genPanel.getAttribute('data-generation-state')).toBe('ai_ready')
    expect(get<HTMLElement>('[data-generation-receipt="ai_ready"]', genPanel).getAttribute('role')).toBe('status')
    expect(get<HTMLElement>('[data-ai-rewrite-status="ai_rewritten"]', genPanel)).toBeTruthy()
    const shortRefText = get<HTMLElement>('[data-draft-short-ref]', genPanel).textContent?.trim() ?? ''
    expect(shortRefText.startsWith('DRF-')).toBe(true)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('原生 <dialog> 放大版式预览弹层：showModal 打开、无冗余 role/aria-modal、支持弹层内切换方案与视口、关闭归焦触发按钮', async () => {
    mockStandardContextFetch()
    const main = await mountStylePreviewPage('zh-CN')

    const openZoomBtn = get<HTMLButtonElement>('button[data-style-action="open-zoom"]', main)
    const dialog = get<HTMLDialogElement>('dialog[data-style-zoom-dialog]', main)

    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    const labelledBy = dialog.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(dialog.querySelector(`#${labelledBy}`)?.textContent?.trim().length).toBeGreaterThan(0)

    const showModalSpy = vi.spyOn(dialog, 'showModal')
    openZoomBtn.focus()
    await act(async () => openZoomBtn.click())
    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)

    // 在放大弹层内切换至方案 B + 390px 手机视口，外部主画布同步更新
    const zoomSchemeB = get<HTMLButtonElement>('button[data-zoom-scheme-option="B"]', dialog)
    const zoomViewportMobile = get<HTMLButtonElement>('button[data-zoom-viewport-option="mobile"]', dialog)
    await act(async () => zoomSchemeB.click())
    await act(async () => zoomViewportMobile.click())

    const stage = get<HTMLElement>('[data-style-card="layout-stage"]', main)
    expect(stage.getAttribute('data-active-scheme')).toBe('B')
    expect(stage.getAttribute('data-active-viewport')).toBe('mobile')

    // 点击弹层关闭按钮调用 dialog.close() 并归焦触发按钮
    const closeBtn = get<HTMLButtonElement>('button[data-zoom-action="close"]', dialog)
    expect(closeBtn.className).toContain('min-h-11')
    await act(async () => closeBtn.click())
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(openZoomBtn)
  })
})

describe('ADM-ONBOARDING-STYLE-PREVIEW · 5. 双语零混排、全交互控件 min-h-11、纯领域模型与 Tokens v2 护栏', () => {
  it.each(['zh-CN', 'en'] as const)('%s · 全 DOM 零 36 位 UUID 泄漏、en 零中文字符，且全部交互按钮/链接/标签满足 min-h-11', async (locale) => {
    mockStandardContextFetch()
    const main = await mountStylePreviewPage(locale)

    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const controls = Array.from(main.querySelectorAll<HTMLElement>('button, a[href], label'))
    expect(controls.length).toBeGreaterThanOrEqual(12)
    for (const ctrl of controls) {
      expect(ctrl.className, `交互元素缺少 >=44px 触控尺寸: ${ctrl.outerHTML}`).toMatch(/\b(?:min-h-11|size-11)\b/)
    }
  })

  it('style-preview-model.ts 为纯 RSC 模型（无 use client），双语字典 100% 键集对齐且源码零硬编码 hex/rgb/hsl', async () => {
    const modelPath = join(routeDir, 'style-preview-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const model = await loadStylePreviewModule<StylePreviewModelModule>('style-preview-model.ts')
    expect(model.redactUuidText(`Draft ${GENERATED_DRAFT_UUID} ready`)).not.toMatch(RAW_UUID_RE)
    expect(model.toShortRef(GENERATED_DRAFT_UUID, 'DRF')).toMatch(/^DRF-[A-Z0-9]{6}$/)
    expect(model.normalizeStyleScheme('architectural')).toBe('B')
    expect(model.normalizeStyleScheme('C')).toBe('C')
    expect(model.normalizeStyleScheme('unknown')).toBe('A')
    expect(model.schemeToThemeSlug('B')).toBe('architectural')
    expect(model.normalizePreviewViewport('390')).toBe('mobile')
    expect(model.normalizePreviewViewport('desktop')).toBe('desktop')
    expect(model.resolveStyleSchemeProfiles('lighting').map((p) => p.builtinThemeId)).toEqual([
      'lighting-industrial',
      'lighting-architectural',
      'lighting-studio',
    ])
    expect(
      model.evaluateWatermarkState({
        hasLiveRelease: false,
        firstFundCompleted: false,
        watermarkOverlayToggle: false,
        confirmedFactsCount: 2,
      }),
    ).toEqual({
      isCommercialUnlocked: false,
      mandatoryPrepublishNotice: true,
      showCanvasWatermarkOverlay: false,
      usesSamplePlaceholders: false,
    })
    expect(model.classifyGenerateDraftResponse(503, { code: 'external_unavailable' }).outcome).toBe('template_fallback')
    expect(model.classifyGenerateDraftResponse(500, { code: 'internal_error' })).toEqual({
      outcome: 'error',
      errorKind: 'server_failed',
    })

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文或全角字符: ${k}`).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部代号或模拟字样: ${k}`).not.toMatch(
        /\b(?:UI-AU-17a|UI-AU-17|B-005|B-007|B-008|L05|L09|L10|L11|L12|w7|w8|w9|w10|qahold)\b|模拟|原型演示/i,
      )
    }

    const codeFiles = readdirSync(routeDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(8)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(routeDir, file), 'utf8'))
      expect(code, `${file} 含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 含任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })
})
