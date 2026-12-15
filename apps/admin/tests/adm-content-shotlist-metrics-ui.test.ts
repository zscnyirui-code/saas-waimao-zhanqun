// @vitest-environment happy-dom
// ADM-CONTENT-SHOTLIST-METRICS-UI（UI-DK-14 + UI-DX-16..21 / P1）独立验收测试（J2-03 TDD 测试先行锁测）：
// 1. /marketing/shot-list 路由级真实 requireSession() 会话守卫、AppShell 壳层、loading.tsx 与 error.tsx 安全边界；
// 2. 内容计划拍摄清单（UI-DK-14）：GET /api/merchant/content-plans/[planId]/shot-list（?after=<uuid> 游标分页、零多余查询参数）、状态筛选、场景指导与画幅规格展示；
// 3. 拍摄项忽略闭环（UI-DK-14）：POST /api/merchant/content-plans/[planId]/shot-list/[itemId]/dismiss（零请求体、零查询串、乐观更新、503 失败回滚与 F2-09 权威回读恢复）；
// 4. 社媒帖子指标历史时间线（UI-DX-16..21）：GET /api/merchant/social-posts/[postId]/metric-history（64 位 BigInt 精确增量、显式 0 与 null 区分、缺报日不补零、LinkedIn/Facebook/YouTube 未配置 role="note" 诚实降级）；
// 5. Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）、zh-CN/en 双语键 100% 对称且英文零中文残留、DOM 可见文本与属性零原始 UUID 泄漏。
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
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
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
const routeDir = join(here, '../src/app/marketing/shot-list')
const fetcher = vi.fn<typeof fetch>()

const PLAN_ID = '11111111-2222-4333-8444-555555555501'
const POST_ID = 'a7000000-1111-4222-8333-444444444409'
const SHOT_OPEN_1 = 'f2000004-0000-4000-8000-000000000001'
const SHOT_OPEN_2 = 'f2000004-0000-4000-8000-000000000002'
const SHOT_FULFILLED = 'f2000004-0000-4000-8000-000000000003'
const SHOT_PAGE2 = 'f2000004-0000-4000-8000-000000000004'
const EMBEDDED_LEAK_UUID = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

let sessionToken: string
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('shotlist-metrics@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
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

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing native HTMLInputElement value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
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

describe('ADM-CONTENT-SHOTLIST-METRICS-UI · 1. 路由级会话守卫、AppShell 挂载与加载/出错边界', () => {
  it('未登录访问 /marketing/shot-list 由真实 requireSession() 重定向至 /login，零 fetch 请求', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: MarketingShotListPage } = await import('@/app/marketing/shot-list/page')
    await expect(MarketingShotListPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已登录访问 /marketing/shot-list 挂载 AppShell、单一 h1、返回 /marketing 入口，并安全解析 URL 初始参数', async () => {
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      if (url.pathname === `/api/merchant/content-plans/${PLAN_ID}/shot-list`) {
        return Response.json({ items: [], nextCursor: null })
      }
      if (url.pathname === `/api/merchant/social-posts/${POST_ID}/metric-history`) {
        return Response.json({ snapshots: [] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { default: MarketingShotListPage } = await import('@/app/marketing/shot-list/page')
    const element = (await MarketingShotListPage({
      searchParams: Promise.resolve({ planId: PLAN_ID, postId: POST_ID, status: 'OPEN' }),
    })) as ReactElement<Parameters<typeof AppShell>[0]>
    expect(element.type).toBe(AppShell)
    expect(element.props.current).toBe('/marketing/shot-list')

    const shellTree = await AppShell(element.props)
    await renderWithIntl(shellTree, 'zh-CN')

    const main = get('main#main')
    expect(main.querySelectorAll('h1').length).toBe(1)
    const backLink = get<HTMLAnchorElement>('a[href="/marketing"]', main)
    expect(backLink.className).toContain('min-h-11')
    expect(get('[data-shot-filter="OPEN"]', main).getAttribute('aria-pressed')).toBe('true')
    expect(main.textContent).not.toMatch(RAW_UUID_GLOBAL_RE)
  })

  it('loading.tsx 与 error.tsx 具备无障碍语义、不重复渲染 main、不泄漏内部堆栈且支持 reset 重试', async () => {
    const { default: MarketingShotListLoading } = await import('@/app/marketing/shot-list/loading')
    await renderWithIntl(h(MarketingShotListLoading), 'zh-CN')
    const loadingRegion = get('[data-route-state="loading"]')
    expect(loadingRegion.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('progress')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')

    const { default: MarketingShotListError } = await import('@/app/marketing/shot-list/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('postgres://secret:pw@db.internal/shot_list_item'), {
      digest: 'ERR_SHOTLIST_9',
    })
    await renderWithIntl(h(MarketingShotListError, { error: leakyError, reset }), 'en')

    const alert = get('[role="alert"]')
    expect(alert.textContent).not.toContain('postgres://')
    expect(alert.textContent).not.toContain('shot_list_item')
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.querySelector('main')).toBeNull()

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-CONTENT-SHOTLIST-METRICS-UI · 2. 内容计划拍摄清单（UI-DK-14）查询、筛选与 ?after 游标分页', () => {
  it('校验非法计划 UUID 时零请求并播报错误；合法加载支持 ?after=<uuid> 游标翻页与本地状态筛选且零多余查询串', async () => {
    const requestedUrls: string[] = []
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      requestedUrls.push(`${url.pathname}${url.search}`)

      if (url.pathname === `/api/merchant/content-plans/${PLAN_ID}/shot-list` && url.search === '') {
        return Response.json({
          items: [
            {
              id: SHOT_OPEN_1,
              description: '户外防水铝灯座多角度微距特写',
              guidance: `在自然侧光下拍摄密封圈细节（源记录 ${EMBEDDED_LEAK_UUID}）`,
              aspectRatio: '16:9',
              status: 'OPEN',
              createdAt: '2026-12-10T08:00:00.000Z',
              resolvedAt: null,
            },
            {
              id: SHOT_FULFILLED,
              description: '装配产线整箱打包实拍',
              guidance: '横屏拍清防潮包装与栈板标识',
              aspectRatio: null,
              status: 'FULFILLED',
              createdAt: '2026-12-11T09:30:00.000Z',
              resolvedAt: '2026-12-12T14:20:00.000Z',
            },
          ],
          nextCursor: SHOT_FULFILLED,
        })
      }

      if (url.pathname === `/api/merchant/content-plans/${PLAN_ID}/shot-list` && url.search === `?after=${SHOT_FULFILLED}`) {
        return Response.json({
          items: [
            {
              id: SHOT_PAGE2,
              description: '展厅冷暖色温对比短视频首帧',
              guidance: '竖屏固定机位切换 3000K 与 5000K',
              aspectRatio: '9:16',
              status: 'DISMISSED',
              createdAt: '2026-12-12T10:00:00.000Z',
              resolvedAt: '2026-12-13T11:00:00.000Z',
            },
          ],
          nextCursor: null,
        })
      }

      throw new Error(`Unexpected URL: ${url.href}`)
    })

    const { ShotListMetricsWorkbench } = await import('@/app/marketing/shot-list/shot-list-metrics-workbench')
    await renderWithIntl(h(ShotListMetricsWorkbench, { locale: 'zh-CN' }), 'zh-CN')

    const planInput = get<HTMLInputElement>('[data-shot-plan-input]')
    const planForm = get<HTMLFormElement>('[data-shot-plan-form]')

    // 非法输入：零 fetch，设 aria-invalid="true" 并展示 role="alert"，且不回显非法值或 UUID
    await act(async () => {
      setInputValue(planInput, 'not-a-valid-uuid')
      planForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(planInput.getAttribute('aria-invalid')).toBe('true')
    const inputErr = get('[data-shot-plan-input-error]')
    expect(inputErr.getAttribute('role')).toBe('alert')
    expect(inputErr.textContent).not.toContain('not-a-valid-uuid')

    // 输入合法计划 UUID：拉取第一页、清空输入框、渲染脱敏短编号与拍摄指导/画幅规格
    await act(async () => {
      setInputValue(planInput, PLAN_ID)
      planForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(planInput.value).toBe('')
    expect(planInput.getAttribute('aria-invalid')).toBe('false')
    expect(get('[data-active-plan-ref]').textContent).toMatch(/^PLAN-[0-9A-F]{8}$/)
    expect(container.querySelectorAll('[data-shot-item]').length).toBe(2)
    expect(container.textContent).toContain('户外防水铝灯座多角度微距特写')
    expect(container.textContent).toContain('16:9')
    expect(container.textContent).not.toMatch(RAW_UUID_GLOBAL_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_GLOBAL_RE)

    // 点击加载更多：严格携带 ?after=<uuid> 唯一查询参数追加第二页并隐藏按钮
    const loadMoreBtn = get<HTMLButtonElement>('[data-shot-load-more]')
    expect(loadMoreBtn.className).toContain('min-h-11')
    await act(async () => {
      loadMoreBtn.click()
    })

    expect(container.querySelectorAll('[data-shot-item]').length).toBe(3)
    expect(container.querySelector('[data-shot-load-more]')).toBeNull()
    expect(container.textContent).toContain('9:16')

    // 切换状态筛选（OPEN / FULFILLED / DISMISSED / ALL）纯客户端过滤，绝不向后端发送非法 ?status 查询参数
    const openFilter = get<HTMLButtonElement>('[data-shot-filter="OPEN"]')
    await act(async () => {
      openFilter.click()
    })
    expect(openFilter.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelectorAll('[data-shot-item]').length).toBe(1)

    const dismissedFilter = get<HTMLButtonElement>('[data-shot-filter="DISMISSED"]')
    await act(async () => {
      dismissedFilter.click()
    })
    expect(container.querySelectorAll('[data-shot-item]').length).toBe(1)
    expect(container.textContent).toContain('展厅冷暖色温对比短视频首帧')

    expect(requestedUrls).toEqual([
      `/api/merchant/content-plans/${PLAN_ID}/shot-list`,
      `/api/merchant/content-plans/${PLAN_ID}/shot-list?after=${SHOT_FULFILLED}`,
    ])
  })
})

describe('ADM-CONTENT-SHOTLIST-METRICS-UI · 3. 拍摄项忽略动作（POST .../dismiss）契约与乐观/回读恢复', () => {
  it('严格发送零请求体零查询串 POST，仅 OPEN 项可忽略；503 故障时自动回滚并经 GET 权威回读恢复真实状态', async () => {
    let serverShot1Status: 'OPEN' | 'DISMISSED' = 'OPEN'
    let serverShot2Status: 'OPEN' | 'DISMISSED' = 'OPEN'
    let dismissMode: 'ok' | 'rollback_503' | 'committed_503' = 'rollback_503'

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
      expect(init?.cache ?? req?.cache).toBe('no-store')

      if (method === 'GET' && url.pathname === `/api/merchant/content-plans/${PLAN_ID}/shot-list`) {
        expect(url.search).toBe('')
        return Response.json({
          items: [
            {
              id: SHOT_OPEN_1,
              description: '灯座近景实拍',
              guidance: '突出螺纹接口工艺',
              aspectRatio: '1:1',
              status: serverShot1Status,
              createdAt: '2026-12-10T08:00:00.000Z',
              resolvedAt: serverShot1Status === 'DISMISSED' ? '2026-12-15T10:00:00.000Z' : null,
            },
            {
              id: SHOT_OPEN_2,
              description: '灯罩侧面光斑',
              guidance: '暗室开灯实拍光束角',
              aspectRatio: '4:5',
              status: serverShot2Status,
              createdAt: '2026-12-10T09:00:00.000Z',
              resolvedAt: serverShot2Status === 'DISMISSED' ? '2026-12-15T10:05:00.000Z' : null,
            },
            {
              id: SHOT_FULFILLED,
              description: '已完成包装图',
              guidance: '外箱唛头清晰',
              aspectRatio: '16:9',
              status: 'FULFILLED',
              createdAt: '2026-12-09T08:00:00.000Z',
              resolvedAt: '2026-12-11T08:00:00.000Z',
            },
          ],
          nextCursor: null,
        })
      }

      if (method === 'POST' && url.pathname.startsWith(`/api/merchant/content-plans/${PLAN_ID}/shot-list/`)) {
        // 严格验证 dismiss/route.ts 零查询串、零请求体契约（任何非空 body 都会被 hasPayload 拒为 400 invalid_input）
        expect(url.search).toBe('')
        expect(init?.body).toBeUndefined()

        if (url.pathname.endsWith(`/${SHOT_OPEN_1}/dismiss`)) {
          if (dismissMode === 'rollback_503') {
            return Response.json({ error: 'external_unavailable' }, { status: 503 })
          }
          serverShot1Status = 'DISMISSED'
          return Response.json({
            item: {
              id: SHOT_OPEN_1,
              description: '灯座近景实拍',
              guidance: '突出螺纹接口工艺',
              aspectRatio: '1:1',
              status: 'DISMISSED',
              createdAt: '2026-12-10T08:00:00.000Z',
              resolvedAt: '2026-12-15T10:00:00.000Z',
            },
          })
        }

        if (url.pathname.endsWith(`/${SHOT_OPEN_2}/dismiss`)) {
          if (dismissMode === 'committed_503') {
            // 模拟 F2-09：事务实际已提交落库为 DISMISSED，但响应断连返回 503
            serverShot2Status = 'DISMISSED'
            return Response.json({ error: 'external_unavailable' }, { status: 503 })
          }
        }
      }

      throw new Error(`Unexpected request: ${method} ${url.href}`)
    })

    const { ShotListMetricsWorkbench } = await import('@/app/marketing/shot-list/shot-list-metrics-workbench')
    await renderWithIntl(h(ShotListMetricsWorkbench, { locale: 'zh-CN', initialPlanId: PLAN_ID }), 'zh-CN')

    // 初始 2 条 OPEN + 1 条 FULFILLED，仅 OPEN 渲染忽略按钮
    expect(container.querySelectorAll('[data-shot-dismiss]').length).toBe(2)

    // 场景 A：事务未提交即 503 -> 乐观状态回滚 + GET 权威回读确认仍为 OPEN，保留忽略按钮并提示 role="alert"
    const firstDismissBtn = container.querySelectorAll<HTMLButtonElement>('[data-shot-dismiss]')[0]
    if (!firstDismissBtn) throw new Error('Expected first dismiss button')
    expect(firstDismissBtn.className).toContain('min-h-11')
    await act(async () => {
      firstDismissBtn.click()
    })
    expect(get('[data-shot-dismiss-error]').getAttribute('role')).toBe('alert')
    expect(container.querySelectorAll('[data-shot-dismiss]').length).toBe(2)

    // 场景 B：正常重试第一条成功 -> 确认切换为 DISMISSED，仅剩第二条 OPEN 有忽略按钮
    dismissMode = 'ok'
    const retryFirstBtn = container.querySelectorAll<HTMLButtonElement>('[data-shot-dismiss]')[0]
    if (!retryFirstBtn) throw new Error('Expected retry dismiss button')
    await act(async () => {
      retryFirstBtn.click()
    })
    expect(container.querySelector('[data-shot-dismiss-error]')).toBeNull()
    expect(get('[data-shot-dismiss-feedback]').getAttribute('role')).toBe('status')
    expect(container.querySelectorAll('[data-shot-dismiss]').length).toBe(1)

    // 场景 C（F2-09）：第二条 POST 返回 503 但库内已提交 DISMISSED -> 自动 GET 回读对齐为已忽略，不残留错误待办
    dismissMode = 'committed_503'
    const secondDismissBtn = get<HTMLButtonElement>('[data-shot-dismiss]')
    await act(async () => {
      secondDismissBtn.click()
    })
    expect(container.querySelectorAll('[data-shot-dismiss]').length).toBe(0)
    expect(container.querySelectorAll('[data-shot-status="DISMISSED"]').length).toBe(2)
  })
})

describe('ADM-CONTENT-SHOTLIST-METRICS-UI · 4. 社媒帖子指标时间线（UI-DX-16..21）与 B-008 诚实降级', () => {
  it('展示 LinkedIn/Facebook/YouTube 未配置 role="note" 诚实降级，按时间线精确计算 64 位 BigInt 增量且缺报日不补零', async () => {
    let failMetricOnce = true
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')

      if (url.pathname === `/api/merchant/social-posts/${POST_ID}/metric-history`) {
        if (failMetricOnce) {
          failMetricOnce = false
          return Response.json({ error: 'external_unavailable' }, { status: 503 })
        }
        // 模拟服务端 DESC 返回 3 条快照（含 > MAX_SAFE_INTEGER 大整数、显式 '0'、null 未上报、跨日间隔 2026-12-03 缺报、以及后期更正下调）
        return Response.json({
          snapshots: [
            {
              asOfDate: '2026-12-04',
              reach: '9007199254740998',
              clicks: '18',
              engagements: '0',
            },
            {
              asOfDate: '2026-12-02',
              reach: '9007199254740993',
              clicks: '20',
              engagements: '0',
            },
            {
              asOfDate: '2026-12-01',
              reach: '9007199254740991',
              clicks: null,
              engagements: null,
            },
          ],
        })
      }

      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { ShotListMetricsWorkbench } = await import('@/app/marketing/shot-list/shot-list-metrics-workbench')
    await renderWithIntl(h(ShotListMetricsWorkbench, { locale: 'en' }), 'en')

    // B-008 诚实降级说明：role="note"（非报错 alert），明确点名 LinkedIn、Facebook、YouTube，含 /marketing/accounts 链接
    const note = get<HTMLElement>('[data-social-oauth-degradation="unconfigured"]')
    expect(note.getAttribute('role')).toBe('note')
    expect(note.textContent).toContain('LinkedIn')
    expect(note.textContent).toContain('Facebook')
    expect(note.textContent).toContain('YouTube')
    const accountsLink = get<HTMLAnchorElement>('a[href="/marketing/accounts"]', note)
    expect(accountsLink.className).toContain('min-h-11')

    // 非法 postId 校验拦截：零 fetch
    const postInput = get<HTMLInputElement>('[data-metric-post-input]')
    const postForm = get<HTMLFormElement>('[data-metric-post-form]')
    await act(async () => {
      setInputValue(postInput, 'bad-post-id')
      postForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetcher).not.toHaveBeenCalled()
    expect(postInput.getAttribute('aria-invalid')).toBe('true')

    // 首次合法提交遇到 503：仅指标面板报错可重试，拍摄清单面板保持独立可用（idle 态）
    await act(async () => {
      setInputValue(postInput, POST_ID)
      postForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postInput.value).toBe('')
    expect(get('[data-metric-state="error"]').getAttribute('role')).toBe('alert')
    expect(get('[data-shot-state="idle"]')).toBeTruthy()

    // 点击重试恢复成功：默认按时间正序（2026-12-01 -> 2026-12-02 -> 2026-12-04），绝不补造 2026-12-03
    const retryBtn = get<HTMLButtonElement>('[data-metric-retry]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })

    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>('[data-metric-row]'))
    expect(rows.length).toBe(3)
    expect(rows.map((r) => r.getAttribute('data-as-of-date'))).toEqual(['2026-12-01', '2026-12-02', '2026-12-04'])
    expect(container.textContent).not.toContain('2026-12-03')

    // 2026-12-01 基线：reach 精确保留 64 位整数，clicks / engagements 为 null 显示 '—'
    expect(get('[data-metric-cell="reach"]', rows[0]).textContent).toContain('9007199254740991')
    expect(get('[data-metric-cell="clicks"]', rows[0]).textContent).toContain('—')

    // 2026-12-02：reach 增量 +2（9007199254740993 - 9007199254740991），clicks 前一日为 null 因此增量为 '—'（绝不当成 +20）
    expect(get('[data-metric-cell="reach"]', rows[1]).textContent).toContain('9007199254740993')
    expect(get('[data-metric-delta="reach"]', rows[1]).textContent).toContain('+2')
    expect(get('[data-metric-delta="clicks"]', rows[1]).textContent).toBe('—')
    expect(get('[data-metric-cell="engagements"]', rows[1]).textContent).toContain('0')

    // 2026-12-04：跨 2 天间隔标识、reach 增量 +5、clicks 更正下调 -2、engagements 持平 0
    expect(rows[2]?.querySelector('[data-metric-gap-days="2"]')).toBeTruthy()
    expect(get('[data-metric-delta="reach"]', rows[2]).textContent).toContain('+5')
    expect(get('[data-metric-delta="clicks"]', rows[2]).textContent).toContain('-2')
    expect(get('[data-metric-delta="engagements"]', rows[2]).textContent).toBe('0')

    // 支持切换倒序查看（最新在前），同时保持每行基于真实前序快照的增量不变
    const descBtn = get<HTMLButtonElement>('[data-metric-order="desc"]')
    await act(async () => {
      descBtn.click()
    })
    const reversedRows = Array.from(container.querySelectorAll<HTMLTableRowElement>('[data-metric-row]'))
    expect(reversedRows.map((r) => r.getAttribute('data-as-of-date'))).toEqual(['2026-12-04', '2026-12-02', '2026-12-01'])
    expect(get('[data-metric-delta="reach"]', reversedRows[0]).textContent).toContain('+5')

    // 当 oauthChannelsConfigured 为 true 时，隐藏未配置降级横幅
    await renderWithIntl(h(ShotListMetricsWorkbench, { locale: 'en', oauthChannelsConfigured: true }), 'en')
    expect(container.querySelector('[data-social-oauth-degradation="unconfigured"]')).toBeNull()
  })
})

describe('ADM-CONTENT-SHOTLIST-METRICS-UI · 5. 双语对称、Tokens v2、min-h-11 触控高度与零原始 UUID 泄漏守卫', () => {
  it('路由源码遵循 RSC 纯模型隔离与 Tokens v2 零硬编码色值，双语字典 100% 键集对齐且英文零中文、全 DOM 零 UUID 泄漏', async () => {
    expect(existsSync(routeDir)).toBe(true)
    const files = readdirSync(routeDir)
    expect(files).toEqual(
      expect.arrayContaining([
        'page.tsx',
        'loading.tsx',
        'error.tsx',
        'shot-list-metrics-model.ts',
        'shot-list-checklist-section.tsx',
        'post-metric-history-section.tsx',
        'shot-list-metrics-workbench.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    // 纯 RSC 模型不含 'use client'；全目录源码零硬编码 hex / rgb / hsl / 任意 px 字号
    const modelSrc = readFileSync(join(routeDir, 'shot-list-metrics-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const file of files) {
      if (!/\.(ts|tsx|json)$/.test(file)) continue
      const raw = readFileSync(join(routeDir, file), 'utf8')
      const code = file.endsWith('.json') ? raw : stripComments(raw)
      expect(code, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    // 双语 JSON 100% 对称、英文零中文残留、零内部研发代号
    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} 不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部研发编号：${k}`).not.toMatch(
        /\b(?:UI-DK-14|UI-DX-16|UI-DX-17|UI-DX-18|UI-DX-19|UI-DX-20|UI-DX-21|B-008|B-007|F2-09|G3-01|R3)\b|模拟|不展示写死假数/i,
      )
    }

    // 双语渲染下所有交互控件均具备 min-h-11，英文零中文，且可见文本与 HTML 均零 36 位原始 UUID
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === `/api/merchant/content-plans/${PLAN_ID}/shot-list`) {
        return Response.json({
          items: [
            {
              id: SHOT_OPEN_1,
              description: `Factory CNC spindle closeup (${EMBEDDED_LEAK_UUID})`,
              guidance: `Shoot 45-degree angle for plan ${PLAN_ID}`,
              aspectRatio: '16:9',
              status: 'OPEN',
              createdAt: '2026-12-14T08:00:00.000Z',
              resolvedAt: null,
            },
          ],
          nextCursor: SHOT_OPEN_2,
        })
      }
      if (url.pathname === `/api/merchant/social-posts/${POST_ID}/metric-history`) {
        return Response.json({
          snapshots: [{ asOfDate: '2026-12-14', reach: '1250', clicks: '48', engagements: '19' }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { ShotListMetricsWorkbench } = await import('@/app/marketing/shot-list/shot-list-metrics-workbench')
    for (const locale of ['zh-CN', 'en'] as const) {
      await renderWithIntl(h(ShotListMetricsWorkbench, { locale, initialPlanId: PLAN_ID, initialPostId: POST_ID }), locale)

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, input, select, a[href]'))
      expect(controls.length).toBeGreaterThan(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 ${ctrl.tagName} 缺少 min-h-11`).toContain('min-h-11')
      }

      if (locale === 'en') {
        expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
      expect(container.textContent).not.toMatch(RAW_UUID_GLOBAL_RE)
      expect(container.innerHTML).not.toMatch(RAW_UUID_GLOBAL_RE)
    }
  })
})
