// @vitest-environment happy-dom
// ADM-SUPPORT-TICKET-PROGRESS（A7-02）：
// 独立验收测试：仅在 #1088 有效回执内，商户主动刷新时按原编号调用 #971 同源 GET /api/support/tickets/[ticketId]/status，
// 展示状态、首次响应期限与实际首次响应：
//   1) 默认折叠、展开与刚拿到 POST 201 回执时均不自动发 GET；点击手动刷新按原 UUID 发一次同源 GET，不重发 POST；
//   2) 中英文真实 PGlite + 真实 GET 路由联验：更新状态、显示非空 <time dateTime="..."> 期限与实际首响；
//      空值（null）明确显示空态文案、不推算时间且不渲染 <time>；英文界面无中文泄漏；
//   3) 暂时失败（503/断网/30s 正文读取超时/非法 200 负载/401/403/404）均保留原回执且不重发 POST，允许重试恢复；
//   4) 切换新建另一张工单后，旧单未决 GET 响应被中止且即使迟到也绝不串写到新单回执。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getSupportTicketStatus } from '../src/app/api/support/tickets/[ticketId]/status/route'
import { POST as createSupportTicketPost } from '../src/app/api/support/tickets/route'
import SettingsPage from '../src/app/settings/page'
import { AppShell } from '../src/components/app-shell'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDb: vi.fn(),
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => false,
}))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('NEXT_REDIRECT;/login')
    return sessionRef.current
  },
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const TENANT_A = 'a7030000-0000-4000-8000-000000000001'
const OWNER_A = 'a7030000-0000-4000-8000-000000000010'

function buildSameOriginServerRequest(url: URL, rawBody: string | undefined, init?: RequestInit): Request {
  const baseHeaders = new Headers(init?.headers)
  const contentType = baseHeaders.get('content-type')
  const method = init?.method ?? 'GET'
  const req = new Request(url.href, {
    method,
    headers: contentType ? { 'content-type': contentType } : undefined,
    body: method === 'GET' ? undefined : rawBody,
    signal: init?.signal ?? undefined,
  })
  Object.defineProperty(req, 'headers', {
    value: {
      get: (name: string) => {
        const lower = name.toLowerCase()
        if (lower === 'origin') return url.origin
        if (lower === 'content-type') return contentType
        return baseHeaders.get(name)
      },
    },
  })
  return req
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return {
    promise,
    send: (value: T) => act(async () => resolve(value)),
    fail: (reason = new Error('deferred-failure')) => act(async () => reject(reason)),
  }
}

describe('ADM-SUPPORT-TICKET-PROGRESS — 回执内手动刷新本人普通工单处理进展', () => {
  let fixture: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root
  const network = vi.fn<typeof fetch>()

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'ticket-progress-alpha', 'Ticket Progress Alpha Ltd', '工单进展测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, 'owner@ticket-progress.test', 'Progress Owner')`,
        [OWNER_A],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE')`,
        [randomUUID(), TENANT_A, OWNER_A],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    activeLocale = 'zh-CN'
    sessionRef.current = { tenantId: TENANT_A, userId: OWNER_A }
    network.mockReset()
    vi.stubGlobal('fetch', network)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function setViewport(width: number, height = 844) {
    const win = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    win.happyDOM.setViewport({ width, height })
  }

  function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (!setter) throw new Error('Missing native value setter')
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  async function flushMicrotasks() {
    if (!vi.isFakeTimers()) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
    } else {
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
    }
  }

  function findButton(container: HTMLElement, pattern: RegExp): HTMLButtonElement {
    const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((el) => pattern.test(el.textContent ?? ''))
    if (!btn) throw new Error(`Button matching ${pattern} not found in: ${container.textContent ?? ''}`)
    return btn
  }

  async function updateTicketInDb(ticketId: string, patch: { status: string; firstResponseDueAt: string | null; firstRespondedAt: string | null }) {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `UPDATE ticket
         SET status = $2::text,
             first_response_due_at = $3::timestamptz,
             first_responded_at = $4::timestamptz
         WHERE id = $1::uuid`,
        [ticketId, patch.status, patch.firstResponseDueAt, patch.firstRespondedAt],
      )
    })
  }

  async function mountSettings(
    locale: EnabledAdminLocale,
    handlers?: {
      onStatus?: (ticketId: string, req: Request, init?: RequestInit) => Promise<Response>
    },
  ) {
    activeLocale = locale
    const postCalls: URL[] = []
    const statusCalls: Array<{ ticketId: string; url: URL; init?: RequestInit }> = []

    network.mockImplementation(async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input)
      const url = new URL(rawUrl, window.location.origin)
      if (url.pathname === '/api/changelog') {
        return Response.json({ locale, items: [] })
      }
      if (url.pathname === '/api/support/tickets') {
        postCalls.push(url)
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const req = buildSameOriginServerRequest(url, rawBody, init)
        return createSupportTicketPost(req)
      }
      const match = /^\/api\/support\/tickets\/([^/]+)\/status$/.exec(url.pathname)
      if (match?.[1]) {
        const ticketId = match[1]
        statusCalls.push({ ticketId, url, init })
        const req = buildSameOriginServerRequest(url, undefined, init)
        if (handlers?.onStatus) {
          return handlers.onStatus(ticketId, req, init)
        }
        return getSupportTicketStatus(req, { params: Promise.resolve({ ticketId }) })
      }
      throw new Error(`Unexpected request in ADM-SUPPORT-TICKET-PROGRESS test: ${url.pathname}${url.search}`)
    })

    const shellElement = await SettingsPage()
    const children = await AppShell(shellElement.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], children }))
    })
    await flushMicrotasks()

    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing main#main landmark')

    return { main, postCalls, statusCalls }
  }

  async function submitNewTicket(main: HTMLElement, locale: EnabledAdminLocale, subjectText: string, bodyText: string) {
    const toggle = main.querySelector<HTMLButtonElement>('#support-ticket-heading button')
    if (!toggle) throw new Error('Missing support ticket toggle button')
    if (toggle.getAttribute('aria-expanded') !== 'true') {
      await act(async () => toggle.click())
    }
    const form = main.querySelector<HTMLFormElement>('form[action="/api/support/tickets"]')
    const subjectInput = form?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!form || !subjectInput || !bodyTextarea || !submitBtn) {
      throw new Error(`Missing form controls (${locale})`)
    }
    await act(async () => {
      setInputValue(subjectInput, subjectText)
      setInputValue(bodyTextarea, bodyText)
    })
    await act(async () => submitBtn.click())
    await flushMicrotasks()

    const receiptBox = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    if (!receiptBox) throw new Error('Expected ticket receipt after submit')
    const uuidMatch = /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i.exec(receiptBox.textContent ?? '')
    if (!uuidMatch?.[0]) throw new Error('Missing UUID ticket id in receipt')
    return { receiptBox, ticketId: uuidMatch[0] }
  }

  it('1. zh-CN（390px）：首屏与提交回执不自动查状态；手动刷新按原号查真实路由并正确区分双空值、仅期限与完整首响，不重发 POST', async () => {
    setViewport(390)
    const { main, postCalls, statusCalls } = await mountSettings('zh-CN')

    // 首屏仅 1 次 /api/changelog，零状态查询
    expect(network).toHaveBeenCalledTimes(1)
    expect(statusCalls).toHaveLength(0)

    const { ticketId } = await submitNewTicket(main, 'zh-CN', '手动刷新进展测试主题', '提交后将按原工单编号主动刷新处理进展。')
    expect(postCalls).toHaveLength(1)
    expect(statusCalls).toHaveLength(0)

    // 先把库里两项时间都清为 NULL，验证空值绝不推算时间
    await updateTicketInDb(ticketId, {
      status: 'OPEN',
      firstResponseDueAt: null,
      firstRespondedAt: null,
    })

    const refreshBtn = findButton(main, /刷新处理进展/)
    await act(async () => refreshBtn.click())
    await flushMicrotasks()

    expect(postCalls).toHaveLength(1)
    expect(statusCalls).toHaveLength(1)
    expect(statusCalls[0]?.ticketId).toBe(ticketId)
    expect(statusCalls[0]?.url.search).toBe('')
    expect(statusCalls[0]?.init).toMatchObject({
      method: 'GET',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    })

    const receiptAfterNull = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptAfterNull?.getAttribute('data-ticket-status')).toBe('OPEN')
    // 两个时间都为 null：不得渲染任何 <time> 标签，必须显示明确空态文案
    expect(receiptAfterNull?.querySelectorAll('time').length).toBe(0)
    expect(receiptAfterNull?.textContent).toContain('暂未分配')
    expect(receiptAfterNull?.textContent).toContain('暂未收到')

    // 仅设置首次响应期限，实际首次响应仍为 null
    const dueIso = '2026-03-04T09:30:00.000Z'
    await updateTicketInDb(ticketId, {
      status: 'OPEN',
      firstResponseDueAt: dueIso,
      firstRespondedAt: null,
    })

    await act(async () => findButton(main, /刷新处理进展/).click())
    await flushMicrotasks()

    expect(postCalls).toHaveLength(1)
    expect(statusCalls).toHaveLength(2)
    const receiptDueOnly = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    const timesDueOnly = Array.from(receiptDueOnly?.querySelectorAll('time') ?? [])
    expect(timesDueOnly).toHaveLength(1)
    expect(timesDueOnly[0]?.getAttribute('dateTime')).toBe(dueIso)
    expect(receiptDueOnly?.textContent).toContain('暂未收到')

    // 状态推进至 WAITING_CUSTOMER 且写入实际首次响应时间
    const respondedIso = '2026-03-03T10:15:00.000Z'
    await updateTicketInDb(ticketId, {
      status: 'WAITING_CUSTOMER',
      firstResponseDueAt: dueIso,
      firstRespondedAt: respondedIso,
    })

    await act(async () => findButton(main, /刷新处理进展/).click())
    await flushMicrotasks()

    expect(postCalls).toHaveLength(1)
    expect(statusCalls).toHaveLength(3)
    const receiptUpdated = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptUpdated?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')
    expect(receiptUpdated?.textContent).toContain(ticketId)
    expect(receiptUpdated?.textContent).toContain('WAITING_CUSTOMER')
    const timesBoth = Array.from(receiptUpdated?.querySelectorAll('time') ?? [])
    expect(timesBoth.map((el) => el.getAttribute('dateTime'))).toEqual([dueIso, respondedIso])
  })

  it('2. en（1440px）：暂时失败（503/断网/非法 200/401/403/404）保留原回执且不重发 POST，重试成功后更新进展且无中文泄漏', async () => {
    setViewport(1440, 900)
    type Mode = 'real' | 'http-503' | 'network-err' | 'bad-json' | 'http-401' | 'http-403' | 'http-404'
    let mode: Mode = 'http-503'

    const { main, postCalls, statusCalls } = await mountSettings('en', {
      onStatus: async (ticketId, req) => {
        if (mode === 'http-503') return Response.json({ code: 'external_unavailable' }, { status: 503 })
        if (mode === 'network-err') throw new TypeError('Failed to fetch')
        if (mode === 'bad-json') return Response.json({ status: 'OPEN', firstResponseDueAt: 'not-a-date', firstRespondedAt: null }, { status: 200 })
        if (mode === 'http-401') return Response.json({ code: 'unauthenticated' }, { status: 401 })
        if (mode === 'http-403') return Response.json({ code: 'forbidden' }, { status: 403 })
        if (mode === 'http-404') return Response.json({ code: 'not_found' }, { status: 404 })
        return getSupportTicketStatus(req, { params: Promise.resolve({ ticketId }) })
      },
    })

    const { ticketId } = await submitNewTicket(main, 'en', 'English progress refresh test', 'Verify manual status refresh resilience.')
    expect(postCalls).toHaveLength(1)

    const modes: Mode[] = ['http-503', 'network-err', 'bad-json', 'http-403', 'http-404', 'http-401']
    for (const nextMode of modes) {
      mode = nextMode
      const btn = findButton(main, /Refresh progress|Retry progress refresh/i)
      await act(async () => btn.click())
      await flushMicrotasks()

      const receiptEl = main.querySelector<HTMLElement>('[data-ticket-receipt]')
      expect(receiptEl, nextMode).not.toBeNull()
      expect(receiptEl?.textContent, nextMode).toContain(ticketId)
      expect(receiptEl?.getAttribute('data-ticket-status'), nextMode).toBe('OPEN')
      expect(receiptEl?.textContent, nextMode).not.toMatch(/[\u4e00-\u9fff]/)
      expect(main.querySelector('[role="alert"]')?.textContent, nextMode).toBeTruthy()
      if (nextMode === 'http-401') {
        expect(receiptEl?.querySelector('a[href="/login"]')).not.toBeNull()
      }
    }

    expect(postCalls).toHaveLength(1)
    expect(statusCalls).toHaveLength(modes.length)

    // 服务端恢复后手动重试：原回执刷新成功，错误提示消失
    const dueIso = '2026-03-05T14:00:00.000Z'
    const respondedIso = '2026-03-05T11:20:00.000Z'
    await updateTicketInDb(ticketId, {
      status: 'RESOLVED',
      firstResponseDueAt: dueIso,
      firstRespondedAt: respondedIso,
    })
    mode = 'real'

    await act(async () => findButton(main, /Refresh progress|Retry progress refresh/i).click())
    await flushMicrotasks()

    expect(postCalls).toHaveLength(1)
    const receiptOk = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptOk?.getAttribute('data-ticket-status')).toBe('RESOLVED')
    expect(receiptOk?.textContent).toContain(ticketId)
    expect(receiptOk?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(receiptOk?.querySelector('[role="alert"]')).toBeNull()
    const times = Array.from(receiptOk?.querySelectorAll('time') ?? [])
    expect(times.map((el) => el.getAttribute('dateTime'))).toEqual([dueIso, respondedIso])
  })

  it('3. 切单隔离与 30 秒正文超时：旧工单未决 GET 响应被中止且迟到绝不串写到新单回执，超时可重试', async () => {
    const firstPending = deferred<Response>()
    const stalledBodyRef: { current: ReturnType<typeof deferred<unknown>> | null } = { current: null }
    const signalsByTicket = new Map<string, AbortSignal>()
    let interceptMode: 'hang-first' | 'stalled-body' | 'real' = 'hang-first'

    const { main, postCalls, statusCalls } = await mountSettings('zh-CN', {
      onStatus: async (ticketId, req, init) => {
        if (init?.signal) signalsByTicket.set(ticketId, init.signal)
        if (interceptMode === 'hang-first') {
          return firstPending.promise
        }
        if (interceptMode === 'stalled-body') {
          const pending = deferred<unknown>()
          stalledBodyRef.current = pending
          const res = Response.json({ status: 'OPEN', firstResponseDueAt: null, firstRespondedAt: null }, { status: 200 })
          vi.spyOn(res, 'json').mockImplementation(() => pending.promise)
          return res
        }
        return getSupportTicketStatus(req, { params: Promise.resolve({ ticketId }) })
      },
    })

    // 提交第一张工单 A 并触发刷新（处于挂起中）
    const { ticketId: ticketA } = await submitNewTicket(main, 'zh-CN', '工单甲切单测试', '第一张工单正文')
    await act(async () => findButton(main, /刷新处理进展/).click())
    expect(statusCalls).toHaveLength(1)
    expect(statusCalls[0]?.ticketId).toBe(ticketA)
    expect(signalsByTicket.get(ticketA)?.aborted).toBe(false)

    // 切换到新建另一张工单：必须立刻中止旧单 GET 请求
    await act(async () => findButton(main, /新建另一张工单/).click())
    expect(signalsByTicket.get(ticketA)?.aborted).toBe(true)

    // 提交第二张工单 B
    const { ticketId: ticketB } = await submitNewTicket(main, 'zh-CN', '工单乙切单测试', '第二张工单正文')
    expect(ticketB).not.toBe(ticketA)
    expect(postCalls).toHaveLength(2)

    // 模拟第一张工单 A 的旧响应在切到工单 B 后迟到返回 CLOSED：绝不能串写到工单 B！
    await firstPending.send(
      Response.json(
        {
          status: 'CLOSED',
          firstResponseDueAt: '2026-03-01T08:00:00.000Z',
          firstRespondedAt: '2026-03-01T09:00:00.000Z',
        },
        { status: 200 },
      ),
    )
    await flushMicrotasks()

    const receiptB = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptB?.textContent).toContain(ticketB)
    expect(receiptB?.textContent).not.toContain(ticketA)
    expect(receiptB?.getAttribute('data-ticket-status')).toBe('OPEN')
    expect(receiptB?.querySelectorAll('time').length).toBe(0)

    // 验证工单 B 正文读取超时（30 秒）：超时后保留原回执、中止信号、允许显式重试成功
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    interceptMode = 'stalled-body'
    await act(async () => findButton(main, /刷新处理进展/).click())
    expect(statusCalls).toHaveLength(2)
    expect(statusCalls[1]?.ticketId).toBe(ticketB)
    expect(signalsByTicket.get(ticketB)?.aborted).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(signalsByTicket.get(ticketB)?.aborted).toBe(true)
    expect(main.querySelector('[data-ticket-receipt]')?.textContent).toContain(ticketB)
    expect(main.querySelector('[role="alert"]')?.textContent).toBeTruthy()

    // 旧超时正文随后返回，绝不能误更新状态
    if (!stalledBodyRef.current) throw new Error('Expected stalledBodyRef.current to be captured')
    await stalledBodyRef.current.send({
      status: 'CLOSED',
      firstResponseDueAt: '2026-03-02T08:00:00.000Z',
      firstRespondedAt: '2026-03-02T09:00:00.000Z',
    })
    expect(main.querySelector('[data-ticket-receipt]')?.getAttribute('data-ticket-status')).toBe('OPEN')

    // 重试并读取真实 DB 状态
    vi.useRealTimers()
    const dueB = '2026-03-06T12:00:00.000Z'
    await updateTicketInDb(ticketB, {
      status: 'WAITING_CUSTOMER',
      firstResponseDueAt: dueB,
      firstRespondedAt: null,
    })
    interceptMode = 'real'

    await act(async () => findButton(main, /重试刷新进展|刷新处理进展/).click())
    await flushMicrotasks()

    const receiptBAfterRetry = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptBAfterRetry?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')
    expect(receiptBAfterRetry?.textContent).toContain(ticketB)
    expect(receiptBAfterRetry?.querySelectorAll('time').length).toBe(1)
    expect(receiptBAfterRetry?.querySelector('time')?.getAttribute('dateTime')).toBe(dueB)
    expect(postCalls).toHaveLength(2)
  })
})
