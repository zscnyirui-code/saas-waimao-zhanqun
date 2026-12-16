// @vitest-environment happy-dom
// ADM-ONBOARDING-RESUME-IMPORT（UI-AU-14 / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/resume-import 会话守卫（未登录重定向 /login 零 fetch）、AppShell 壳层、loading.tsx 骨架与 'use client' error.tsx 脱敏恢复；
// 2. Access/resume 断点续办：调用 POST /api/onboarding/session（空请求体）读取当前保存的步骤与更新时间，一键恢复跳回对应步骤路由（/onboarding/fact-review、/onboarding/style-preview、/onboarding/preflight、/onboarding/plan-estimate），401/403/500/未知步骤安全容错且绝不伪造成功；
// 3. w3 四类资料导入源（本地文件、旧站 URL、阿里国际站/亚马逊链接、社媒导出包）与客户端幂等去重（同一文件名+字节大小、同一标准化 URL 重复提交不重复发请求、不重复建任务）；
// 4. 导入队列四态（queued / parsing / succeeded / failed）与 POST /api/parse-jobs/[id]/retry（空请求体）失败重试，后端未就绪（404/501/503）时诚实提示未入库，绝不伪造已成功；
// 5. RM33 导入范围选择 + RM34–RM41 与 SOURCEFAIL 全部 9 种来源异常/恢复态中英双语文案快照与安全恢复动作；
// 6. Access/langchoice 语种选择说明：内置行业示例语种（en / zh-CN / zh-TW）与行业示例之外支持语种（人工确认门禁 + 术语表兜底 + ar RTL 版式提示）；
// 7. 全 DOM 零 36 位原始 UUID 泄漏、zh-CN/en 100% 键集对齐（en 零中文字符与全角标点）、Tokens v2 零硬编码色值、纯模型无 'use client'、全交互控件 min-h-11（>=44px）及 390px 零 100vw 横向溢出隐患。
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
const routeDir = join(adminAppDir, 'onboarding/resume-import')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SESSION_UUID = '11223344-5566-4777-8899-aabbccddeeff'
const SOURCE_1_UUID = '22334455-6677-4888-99aa-bbccddeeff01'
const SOURCE_2_UUID = '33445566-7788-4999-8aaa-ccddeeff0012'
const SOURCE_3_UUID = '44556677-8899-4aaa-9bbb-ddeeff001123'
const SOURCE_4_UUID = '55667788-99aa-4bbb-8ccc-eeff00112234'
const PARSE_JOB_FAIL_UUID = '66778899-aabb-4ccc-9ddd-ff0011223345'
const PARSE_JOB_RETRY_UUID = '778899aa-bbcc-4ddd-8eee-001122334456'
const EMBEDDED_LEAK_UUID = '8899aabb-ccdd-4eee-9fff-112233445567'

interface ResumeImportPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface ResumeImportLoadingModule {
  readonly default: () => Promise<ReactElement>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface ResumeImportErrorModule {
  readonly default: ComponentType<RouteErrorBoundaryProps>
}

interface ResumeImportModelModule {
  readonly ONBOARDING_CHECKPOINTS: readonly string[]
  readonly SOURCE_ANOMALY_CODES: readonly string[]
  readonly RM_IMPORT_SCOPE_CODE: string
  readonly resolveCheckpointResumeTarget: (step: string) => string
  readonly normalizeImportSourceUrl: (raw: string) => string | null
  readonly buildFileDedupeKey: (fileName: string, fileSizeBytes: number) => string
  readonly buildUrlDedupeKey: (normalizedUrl: string) => string
  readonly classifySiteLocaleTier: (code: string) => 'industry_example_builtin' | 'extended_manual_glossary'
}

async function loadResumeImportModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(routeDir, fileName))) as T
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-resume-import@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/resume-import')
  const viewport = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM?.setViewport({ width: 390, height: 844 })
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

async function mountResumeImportPage(locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  expect(existsSync(join(routeDir, 'page.tsx'))).toBe(true)
  const { default: OnboardingResumeImportPage } = await loadResumeImportModule<ResumeImportPageModule>('page.tsx')
  const element = await OnboardingResumeImportPage()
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

function requestPathname(input: RequestInfo | URL): string {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'http://localhost').pathname
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
}

describe('ADM-ONBOARDING-RESUME-IMPORT · 1. 路由会话守卫、AppShell 挂载、loading.tsx 与 error.tsx', () => {
  it('未登录访问 /onboarding/resume-import 由会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    expect(existsSync(join(routeDir, 'page.tsx'))).toBe(true)
    const { default: OnboardingResumeImportPage } = await loadResumeImportModule<ResumeImportPageModule>('page.tsx')
    await expect(OnboardingResumeImportPage()).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('loading.tsx 与 error.tsx 具备无障碍状态、脱敏错误边界与 min-h-11 恢复动作', async () => {
    expect(existsSync(join(routeDir, 'loading.tsx'))).toBe(true)
    expect(existsSync(join(routeDir, 'error.tsx'))).toBe(true)

    const errorRaw = readFileSync(join(routeDir, 'error.tsx'), 'utf8')
    expect(errorRaw.trimStart().startsWith("'use client'")).toBe(true)

    const { default: LoadingView } = await loadResumeImportModule<ResumeImportLoadingModule>('loading.tsx')
    const loadingEl = await LoadingView()
    await renderWithIntl(loadingEl, 'zh-CN')
    const loadingSection = get<HTMLElement>('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(loadingSection.querySelector('progress')).not.toBeNull()

    const resetSpy = vi.fn()
    const { default: ErrorBoundary } = await loadResumeImportModule<ResumeImportErrorModule>('error.tsx')
    const unsafeErr = Object.assign(new Error(`db stack leak ${EMBEDDED_LEAK_UUID}`), { digest: 'ERR_RESUME_14' })
    await renderWithIntl(h(ErrorBoundary, { error: unsafeErr, reset: resetSpy }), 'en')

    const errorSection = get<HTMLElement>('[data-route-state="error"]')
    expect(errorSection.querySelector('[role="alert"]')).not.toBeNull()
    expect(errorSection.textContent).toContain('ERR_RESUME_14')
    expect(errorSection.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(errorSection.textContent).not.toContain('db stack leak')
    expect(errorSection.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)

    const retryBtn = get<HTMLButtonElement>('[data-route-action="retry"]', errorSection)
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-ONBOARDING-RESUME-IMPORT · 2. Access/resume 断点续办读取、路由映射跳转与 401/403/500 容错', () => {
  it.each([
    ['FACTS', '/onboarding/fact-review', '2026-12-16T08:30:00.000Z', '2026-12-16 08:30 UTC'],
    ['STYLE', '/onboarding/style-preview', '2026-12-16T09:15:00.000Z', '2026-12-16 09:15 UTC'],
    ['PUBLISH', '/onboarding/preflight', '2026-12-16T10:05:00.000Z', '2026-12-16 10:05 UTC'],
    ['ESTIMATE_TOPUP', '/onboarding/plan-estimate', null, '—'],
  ] as const)('读取保存步骤 %s 后展示步骤进度与更新时间，点击一键恢复跳回 %s', async (savedStep, expectedHref, rawUpdatedAt, expectedTimestampFragment) => {
    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        expect(init?.body ?? null).toBeNull()
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: savedStep,
            completedSteps: ['INDUSTRY', 'MARKETS'],
            ...(rawUpdatedAt ? { updatedAt: rawUpdatedAt } : {}),
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({ code: 'not_found' }, 404)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('zh-CN')
    const resumePanel = get<HTMLElement>('[data-resume-panel]', main)
    expect(resumePanel.getAttribute('data-resume-phase')).toBe('ready')
    expect(get<HTMLElement>('[data-resume-current-step]', resumePanel).getAttribute('data-resume-current-step')).toBe(savedStep)
    expect(get<HTMLElement>('[data-resume-updated-at]', resumePanel).textContent).toContain(expectedTimestampFragment)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    const jumpBtn = get<HTMLButtonElement>('[data-resume-action="jump"]', resumePanel)
    expect(jumpBtn.getAttribute('data-resume-target')).toBe(expectedHref)
    expect(jumpBtn.className).toContain('min-h-11')
    await act(async () => jumpBtn.click())
    expect(routerPush).toHaveBeenCalledWith(expectedHref)
  })

  it('会话接口返回 401 / 500 / 未知步骤时渲染 role="alert" 且绝不伪造已保存进度，点击刷新可恢复', async () => {
    let sessionCallCount = 0
    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        sessionCallCount += 1
        if (sessionCallCount === 1) return jsonResponse({ code: 'unauthenticated' }, 401)
        if (sessionCallCount === 2) return jsonResponse({ code: 'external_unavailable', detail: EMBEDDED_LEAK_UUID }, 500)
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'PREVIEW',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS', 'STYLE'],
            updatedAtIso: '2026-12-16T11:00:00.000Z',
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({ sources: [] }, 200)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('zh-CN')
    const resumePanel = get<HTMLElement>('[data-resume-panel]', main)
    expect(resumePanel.getAttribute('data-resume-phase')).toBe('error')
    const alert1 = get<HTMLElement>('[data-resume-alert]', resumePanel)
    expect(alert1.getAttribute('role')).toBe('alert')
    expect(alert1.querySelector('a[href="/login"]')).not.toBeNull()
    expect(resumePanel.querySelector('[data-resume-action="jump"]')).toBeNull()
    expect(routerPush).not.toHaveBeenCalled()

    const refreshBtn = get<HTMLButtonElement>('[data-resume-action="refresh"]', resumePanel)
    await act(async () => refreshBtn.click())
    expect(resumePanel.getAttribute('data-resume-phase')).toBe('error')
    expect(get<HTMLElement>('[data-resume-alert]', resumePanel).getAttribute('role')).toBe('alert')
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    await act(async () => get<HTMLButtonElement>('[data-resume-action="refresh"]', resumePanel).click())
    expect(resumePanel.getAttribute('data-resume-phase')).toBe('ready')
    expect(get<HTMLElement>('[data-resume-current-step]', resumePanel).getAttribute('data-resume-current-step')).toBe('PREVIEW')
    const jumpBtn = get<HTMLButtonElement>('[data-resume-action="jump"]', resumePanel)
    expect(jumpBtn.getAttribute('data-resume-target')).toBe('/onboarding/style-preview')
  })
})

describe('ADM-ONBOARDING-RESUME-IMPORT · 3. w3 四类来源提交、客户端幂等去重、失败重试与后端未就绪诚实提示', () => {
  it('支持文件/旧站 URL/阿里亚马逊链接/社媒导出包四类来源，重复提交同一文件或同一标准化 URL 时客户端幂等去重（不重复发请求）', async () => {
    const submittedPayloads: Array<Record<string, unknown>> = []
    let seq = 0
    const createdIds = [SOURCE_1_UUID, SOURCE_2_UUID, SOURCE_3_UUID, SOURCE_4_UUID]
    const createdStatuses = ['queued', 'parsing', 'succeeded', 'failed'] as const

    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'MATERIALS',
            completedSteps: ['INDUSTRY', 'MARKETS'],
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({ sources: [] }, 200)
      }
      if (path === '/api/onboarding/sources' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        submittedPayloads.push(body)
        const idx = seq++
        return jsonResponse(
          {
            source: {
              id: createdIds[idx] ?? SOURCE_1_UUID,
              kind: body.kind,
              fileName: body.fileName ?? null,
              url: body.url ?? null,
              fileSizeBytes: body.fileSizeBytes ?? null,
              status: createdStatuses[idx] ?? 'queued',
              parseJobId: idx === 3 ? PARSE_JOB_FAIL_UUID : null,
              attempt: 1,
              anomalyCode: idx === 3 ? 'SOURCEFAIL' : null,
            },
          },
          201,
        )
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('zh-CN')
    const panel = get<HTMLElement>('[data-import-sources-panel]', main)
    expect(panel.querySelector('[data-source-queue-empty]')).not.toBeNull()

    // 1) 本地文件上传 + 重复同一文件去重
    const fileInput = get<HTMLInputElement>('[data-source-file-input="file"]', panel)
    const catalogPdf = new File([new Uint8Array(2048)], 'Industrial-Lighting-2026.pdf', { type: 'application/pdf' })
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [catalogPdf], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(submittedPayloads).toHaveLength(1)

    const duplicateCatalogPdf = new File([new Uint8Array(2048)], '  industrial-lighting-2026.PDF ', { type: 'application/pdf' })
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [duplicateCatalogPdf], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(submittedPayloads).toHaveLength(1)
    const dedupeNotice1 = get<HTMLElement>('[data-dedupe-notice]', panel)
    expect(dedupeNotice1.getAttribute('role')).toBe('status')

    // 2) 旧站 URL + 同一标准化 URL（大小写域名、默认端口、utm 参数、尾斜杠、#hash）幂等去重
    await act(async () => get<HTMLButtonElement>('[data-source-kind-tab="website_url"]', panel).click())
    const webInput = get<HTMLInputElement>('[data-source-url-input="website_url"]', panel)
    const webForm = get<HTMLFormElement>('[data-source-form="website_url"]', panel)

    // 先验证非法协议被客户端拦截且零请求
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(webInput, 'ftp://legacy-site.example.com/files')
      webInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      webForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(webInput.getAttribute('aria-invalid')).toBe('true')
    expect(submittedPayloads).toHaveLength(1)

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(webInput, 'https://Legacy-Site.example.com/catalog/')
      webInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      webForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(submittedPayloads).toHaveLength(2)
    expect(submittedPayloads[1]?.url).toBe('https://legacy-site.example.com/catalog')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(webInput, 'https://legacy-site.example.com:443/catalog?utm_source=ads&spm=a2700#top')
      webInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      webForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(submittedPayloads).toHaveLength(2)
    expect(get<HTMLElement>('[data-dedupe-notice]', panel).getAttribute('role')).toBe('status')

    // 3) 阿里国际站 / 亚马逊链接
    await act(async () => get<HTMLButtonElement>('[data-source-kind-tab="marketplace_link"]', panel).click())
    const marketInput = get<HTMLInputElement>('[data-source-url-input="marketplace_link"]', panel)
    const marketForm = get<HTMLFormElement>('[data-source-form="marketplace_link"]', panel)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(marketInput, 'https://sunshine-led.en.alibaba.com/productgrouplist-9001')
      marketInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      marketForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(submittedPayloads).toHaveLength(3)
    expect(submittedPayloads[2]?.platform).toBe('alibaba')

    // 4) 社媒导出包
    await act(async () => get<HTMLButtonElement>('[data-source-kind-tab="social_export"]', panel).click())
    const socialInput = get<HTMLInputElement>('[data-source-file-input="social_export"]', panel)
    const socialZip = new File([new Uint8Array(4096)], 'linkedin-company-archive.zip', { type: 'application/zip' })
    await act(async () => {
      Object.defineProperty(socialInput, 'files', { value: [socialZip], configurable: true })
      socialInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(submittedPayloads).toHaveLength(4)

    // 校验四条来源分别呈现 queued / parsing / succeeded / failed 四态，且零 UUID 泄漏
    const items = Array.from(panel.querySelectorAll<HTMLElement>('[data-source-item]'))
    expect(items).toHaveLength(4)
    expect(items.map((el) => el.getAttribute('data-source-status'))).toEqual(['queued', 'parsing', 'succeeded', 'failed'])
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('failed（sourcefail）来源支持 POST /api/parse-jobs/[id]/retry 空请求体重试；重试 503 或后端导入接口 404 未就绪时诚实提示未入库', async () => {
    let retryAttemptCount = 0
    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'MATERIALS',
            completedSteps: ['INDUSTRY', 'MARKETS'],
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({
          sources: [
            {
              id: SOURCE_1_UUID,
              kind: 'file',
              fileName: 'corrupted-scan.pdf',
              fileSizeBytes: 51200,
              status: 'failed',
              parseJobId: PARSE_JOB_FAIL_UUID,
              attempt: 1,
              anomalyCode: 'SOURCEFAIL',
            },
          ],
        })
      }
      if (path === `/api/parse-jobs/${PARSE_JOB_FAIL_UUID}/retry` && method === 'POST') {
        expect(init?.body ?? null).toBeNull()
        retryAttemptCount += 1
        if (retryAttemptCount === 1) {
          return jsonResponse({ code: 'external_unavailable' }, 503)
        }
        return jsonResponse({
          job: {
            id: PARSE_JOB_RETRY_UUID,
            attempt: 2,
            status: 'PENDING',
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'POST') {
        return jsonResponse({ code: 'not_found' }, 404)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('zh-CN')
    const panel = get<HTMLElement>('[data-import-sources-panel]', main)
    const failedItem = get<HTMLElement>('[data-source-item="SRC-01"]', panel)
    expect(failedItem.getAttribute('data-source-status')).toBe('failed')

    // 第一次点击重试：后端返回 503，保持 failed 并渲染 role="alert"
    const retryBtn = get<HTMLButtonElement>('[data-source-action="retry"]', failedItem)
    await act(async () => retryBtn.click())
    expect(failedItem.getAttribute('data-source-status')).toBe('failed')
    expect(get<HTMLElement>('[data-retry-alert]', panel).getAttribute('role')).toBe('alert')

    // 第二次点击重试：后端返回 200 PENDING，更新为 queued（attempt #2）并播报 status
    await act(async () => get<HTMLButtonElement>('[data-source-action="retry"]', failedItem).click())
    expect(failedItem.getAttribute('data-source-status')).toBe('queued')
    expect(failedItem.textContent).toContain('#2')

    // 再提交一条新文件：POST /api/onboarding/sources 返回 404（后端未就绪），必须标为 backend_unwired 诚实告知未入库
    const fileInput = get<HTMLInputElement>('[data-source-file-input="file"]', panel)
    const localSheet = new File([new Uint8Array(1024)], 'oem-spec-sheet.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [localSheet], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const unwiredItem = get<HTMLElement>('[data-source-item="SRC-02"]', panel)
    expect(unwiredItem.getAttribute('data-source-persistence')).toBe('backend_unwired')
    expect(unwiredItem.getAttribute('data-source-status')).toBe('queued')
    expect(panel.querySelector('[data-source-unwired-notice]')).not.toBeNull()
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-ONBOARDING-RESUME-IMPORT · 4. RM33–RM41 与 SOURCEFAIL 全部异常/恢复态双语文案快照及安全恢复动作', () => {
  const EXPECTED_ANOMALY_CODES = ['RM34', 'RM35', 'RM36', 'RM37', 'RM38', 'RM39', 'RM40', 'RM41', 'SOURCEFAIL'] as const

  for (const locale of ['zh-CN', 'en'] as const) {
    it(`${locale} · 完整渲染 RM33 导入范围与 RM34–RM41 + SOURCEFAIL 共 9 种来源异常/恢复态及对应安全恢复动作`, async () => {
      fetcher.mockImplementation(async (input, init) => {
        const path = requestPathname(input)
        const method = requestMethod(input, init)
        if (path === '/api/onboarding/session' && method === 'POST') {
          return jsonResponse({
            session: {
              id: SESSION_UUID,
              status: 'IN_PROGRESS',
              currentStep: 'MATERIALS',
              completedSteps: ['INDUSTRY', 'MARKETS'],
            },
          })
        }
        if (path === '/api/onboarding/sources' && method === 'GET') {
          return jsonResponse({
            sources: EXPECTED_ANOMALY_CODES.map((code, idx) => ({
              id: `00000000-1111-4222-8333-${String(idx + 1).padStart(12, '0')}`,
              kind: code === 'RM34' || code === 'RM35' ? 'website_url' : code === 'RM40' || code === 'RM41' ? 'social_export' : 'marketplace_link',
              url: `https://source-${idx + 1}.example.com/items`,
              status: code === 'RM35' || code === 'RM37' || code === 'RM39' || code === 'RM41' ? 'succeeded' : 'failed',
              parseJobId: code === 'SOURCEFAIL' ? PARSE_JOB_FAIL_UUID : null,
              attempt: 1,
              anomalyCode: code,
            })),
          })
        }
        throw new Error(`Unexpected request: ${method} ${path}`)
      })

      const main = await mountResumeImportPage(locale)
      const panel = get<HTMLElement>('[data-import-sources-panel]', main)

      // RM33 选择要导入的内容范围
      const rm33 = get<HTMLElement>('[data-rm-code="RM33"]', panel)
      expect(rm33.textContent?.trim().length).toBeGreaterThan(10)

      // 逐一校验队列中 9 种来源异常/恢复态卡片与安全恢复动作
      for (const code of EXPECTED_ANOMALY_CODES) {
        const anomalyCard = get<HTMLElement>(`[data-item-anomaly-card="${code}"]`, panel)
        const isRecovered = code === 'RM35' || code === 'RM37' || code === 'RM39' || code === 'RM41'
        expect(anomalyCard.getAttribute('role')).toBe(isRecovered ? 'status' : 'alert')
        expect(anomalyCard.textContent?.trim().length).toBeGreaterThan(16)

        const actionEl = get<HTMLElement>(`[data-anomaly-recovery-action="${code}"]`, anomalyCard)
        expect(actionEl.className).toContain('min-h-11')
        if (isRecovered) {
          expect(actionEl.getAttribute('href')).toBe('/onboarding/fact-review')
        }
      }

      // 触发 RM38（亚马逊不可访问 -> 切换至产品表文件上传）与 RM40（社媒只读连接不可用 -> 切换至社媒导出包上传）恢复动作
      await act(async () => get<HTMLElement>('[data-anomaly-recovery-action="RM38"]', panel).click())
      expect(get<HTMLButtonElement>('[data-source-kind-tab="file"]', panel).getAttribute('aria-pressed')).toBe('true')

      await act(async () => get<HTMLElement>('[data-anomaly-recovery-action="RM40"]', panel).click())
      expect(get<HTMLButtonElement>('[data-source-kind-tab="social_export"]', panel).getAttribute('aria-pressed')).toBe('true')

      if (locale === 'en') {
        expect(main.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)
      }
      expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
    })
  }
})

describe('ADM-ONBOARDING-RESUME-IMPORT · 5. Access/langchoice 语种选择说明与行业示例外语种兜底规则', () => {
  it('区分行业内置示例语种（en/zh-CN/zh-TW）与示例外扩展语种，勾选德语/阿拉伯语时激活人工确认与术语表兜底及 RTL 提示', async () => {
    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'MATERIALS',
            completedSteps: ['INDUSTRY', 'MARKETS'],
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({ sources: [] }, 200)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('zh-CN')
    const langPanel = get<HTMLElement>('[data-langchoice-panel]', main)
    const builtinGroup = get<HTMLElement>('[data-locale-tier="industry_example_builtin"]', langPanel)
    const extendedGroup = get<HTMLElement>('[data-locale-tier="extended_manual_glossary"]', langPanel)

    expect(builtinGroup.querySelector('input[type="checkbox"][value="en"]')).not.toBeNull()
    expect(builtinGroup.querySelector('input[type="checkbox"][value="zh-CN"]')).not.toBeNull()
    expect(builtinGroup.querySelector('input[type="checkbox"][value="zh-TW"]')).not.toBeNull()
    expect(extendedGroup.querySelector('input[type="checkbox"][value="de"]')).not.toBeNull()
    expect(extendedGroup.querySelector('input[type="checkbox"][value="ar"]')).not.toBeNull()

    // 常驻说明包含人工确认与术语表兜底规则
    const rulesBox = get<HTMLElement>('[data-langchoice-rules]', langPanel)
    expect(rulesBox.textContent).toMatch(/人工确认/)
    expect(rulesBox.textContent).toMatch(/术语表/)

    // 勾选行业示例之外语种（de + ar），触发动态提示与 RTL 镜像说明
    const deCheckbox = get<HTMLInputElement>('input[type="checkbox"][value="de"]', extendedGroup)
    const arCheckbox = get<HTMLInputElement>('input[type="checkbox"][value="ar"]', extendedGroup)
    await act(async () => deCheckbox.click())
    await act(async () => arCheckbox.click())

    const activePolicy = get<HTMLElement>('[data-langchoice-active-policy="manual-glossary"]', langPanel)
    expect(activePolicy.getAttribute('role')).toBe('status')
    expect(activePolicy.textContent).toContain('de')
    expect(activePolicy.textContent).toContain('ar')
    expect(langPanel.querySelector('[data-langchoice-rtl-notice]')).not.toBeNull()
  })
})

describe('ADM-ONBOARDING-RESUME-IMPORT · 6. 双语词典 100% 对齐、纯模型边界、Tokens v2 零硬编码与 44px 触控守卫', () => {
  it('messages.zh-CN.json 与 messages.en.json 键集 100% 一致，且英文词典零中文或全角标点残留', () => {
    expect(existsSync(join(routeDir, 'messages.zh-CN.json'))).toBe(true)
    expect(existsSync(join(routeDir, 'messages.en.json'))).toBe(true)

    const zhJson = JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enJson = JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhJson)
    const enFlat = flattenStrings(enJson)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en key ${key} must not be empty`).toBeGreaterThan(0)
      expect(val, `en key ${key} must not contain CJK or fullwidth chars`).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
  })

  it('resume-import-model.ts 为无 use client 纯逻辑模型，路由目录零硬编码色值/100vw，且全交互控件满足 min-h-11 与无列表包裹复选框', async () => {
    expect(existsSync(join(routeDir, 'resume-import-model.ts'))).toBe(true)
    const modelRaw = readFileSync(join(routeDir, 'resume-import-model.ts'), 'utf8')
    expect(modelRaw).not.toMatch(/['"]use client['"]/)

    const model = await loadResumeImportModule<ResumeImportModelModule>('resume-import-model.ts')
    expect(model.RM_IMPORT_SCOPE_CODE).toBe('RM33')
    expect(model.SOURCE_ANOMALY_CODES).toEqual(['RM34', 'RM35', 'RM36', 'RM37', 'RM38', 'RM39', 'RM40', 'RM41', 'SOURCEFAIL'])
    expect(model.resolveCheckpointResumeTarget('FACTS')).toBe('/onboarding/fact-review')
    expect(model.resolveCheckpointResumeTarget('STYLE')).toBe('/onboarding/style-preview')
    expect(model.resolveCheckpointResumeTarget('PUBLISH')).toBe('/onboarding/preflight')
    expect(model.normalizeImportSourceUrl('HTTPS://Example.COM:443/Catalog/?b=2&a=1&utm_medium=cpc#frag')).toBe('https://example.com/Catalog?a=1&b=2')
    expect(model.buildFileDedupeKey(' Catalog.PDF ', 1024)).toBe(model.buildFileDedupeKey('catalog.pdf', 1024))
    expect(model.classifySiteLocaleTier('en')).toBe('industry_example_builtin')
    expect(model.classifySiteLocaleTier('de')).toBe('extended_manual_glossary')

    const files = readdirSync(routeDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(files.length).toBeGreaterThanOrEqual(7)
    for (const file of files) {
      const code = stripComments(readFileSync(join(routeDir, file), 'utf8'))
      expect(code, `${file} must not contain hardcoded hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} must not contain raw rgb/hsl`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} must not contain raw Tailwind palette classes`).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|red|amber|yellow|emerald|green|blue|indigo|violet)-\d{2,3}\b/,
      )
      expect(code, `${file} must not use 100vw`).not.toMatch(/\b100vw\b/)
    }

    fetcher.mockImplementation(async (input, init) => {
      const path = requestPathname(input)
      const method = requestMethod(input, init)
      if (path === '/api/onboarding/session' && method === 'POST') {
        return jsonResponse({
          session: {
            id: SESSION_UUID,
            status: 'IN_PROGRESS',
            currentStep: 'FACTS',
            completedSteps: ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP'],
            updatedAt: '2026-12-16T08:30:00.000Z',
          },
        })
      }
      if (path === '/api/onboarding/sources' && method === 'GET') {
        return jsonResponse({ sources: [] }, 200)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const main = await mountResumeImportPage('en')
    const workbench = get<HTMLElement>('[data-onboarding-resume-import]', main)
    expect(main.textContent).not.toMatch(CJK_OR_FULLWIDTH_RE)

    // MWG accessibility: 严禁使用 ul/ol/li 包裹 checkbox 或 radio
    for (const input of Array.from(workbench.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]'))) {
      expect(input.closest('ul, ol, li')).toBeNull()
      const wrappingLabel = input.closest('label')
      expect(wrappingLabel?.className ?? '').toContain('min-h-11')
    }

    // 全交互按钮、独立行动链接、文本/URL 输入框均满足 min-h-11（>=44px）
    for (const control of Array.from(workbench.querySelectorAll<HTMLElement>('button, a[href], input:not([type="checkbox"]):not([type="file"])'))) {
      expect(control.className, `Interactive control <${control.tagName.toLowerCase()}> must have min-h-11`).toContain('min-h-11')
    }
  })
})
