// @vitest-environment happy-dom
// ADM-SUPPORT-TICKET-SUBMIT（A7-02）：
// 验证商户工作台（/settings 帮助与支持区）接入 #956 同源 POST /api/support/tickets：
//   1) 默认折叠不破坏 /settings 初始零表单与单一 /api/changelog 请求契约；展开后仅开放 GENERAL/SITE、主题与首条正文，固定默认 NORMAL 优先级；
//   2) 新建成功（201）与同操作显式重试幂等回执（200）仅在包含合法 UUID 工单号与合法状态时展示已提交回执，库内仅落 1 张工单；
//   3) 超时/断网、无效 2xx 回执、401 未登录与 403 VIEWER 无权限均不报成功且完整保留输入；修改任意输入后按新操作生成新幂等键。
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

const TENANT_A = 'a7010000-0000-4000-8000-000000000001'
const OWNER_A = 'a7010000-0000-4000-8000-000000000010'
const VIEWER_A = 'a7010000-0000-4000-8000-000000000011'

// HappyDOM 的浏览器端 Request 构造器会剥离 WHATWG 禁设头 Origin；此处模拟浏览器网络层向同源服务端路由附带 Origin 头，其余头原样透传。
function buildSameOriginServerRequest(url: URL, rawBody: string, init?: RequestInit): Request {
  const baseHeaders = new Headers(init?.headers)
  const contentType = baseHeaders.get('content-type')
  const req = new Request(url.href, {
    method: init?.method ?? 'POST',
    headers: contentType ? { 'content-type': contentType } : undefined,
    body: rawBody,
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

describe('ADM-SUPPORT-TICKET-SUBMIT — 商户后台普通工单同源提交、幂等重试与可信回执', () => {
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
         VALUES ($1::uuid, 'ticket-ui-alpha', 'Ticket UI Alpha Ltd', '工单界面测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner@ticket-ui.test', 'Ticket Owner'),
           ($2::uuid, 'viewer@ticket-ui.test', 'Ticket Viewer')`,
        [OWNER_A, VIEWER_A],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($4::uuid, $2::uuid, $5::uuid, 'VIEWER', 'ACTIVE')`,
        [randomUUID(), TENANT_A, OWNER_A, randomUUID(), VIEWER_A],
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

  async function submitAndFlush(button: HTMLButtonElement) {
    await act(async () => {
      button.click()
    })
    if (!vi.isFakeTimers()) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
    }
  }

  async function mountSettings(
    locale: EnabledAdminLocale,
    ticketResponder: (req: Request, bodyJson: Record<string, unknown>) => Promise<Response>,
  ): Promise<HTMLElement> {
    activeLocale = locale
    network.mockImplementation(async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input)
      const url = new URL(rawUrl, window.location.origin)
      if (url.pathname === '/api/changelog') {
        return Response.json({ locale, items: [] })
      }
      if (url.pathname === '/api/support/tickets') {
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
        const req = buildSameOriginServerRequest(url, rawBody, init)
        return ticketResponder(req, parsed)
      }
      throw new Error(`Unexpected request in test: ${url.pathname}`)
    })

    const shellElement = await SettingsPage()
    const children = await AppShell(shellElement.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], children }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing main#main landmark')
    return main
  }

  function findToggleButton(container: HTMLElement, pattern: RegExp): HTMLButtonElement {
    const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((el) => pattern.test(el.textContent ?? ''))
    if (!btn) throw new Error(`Button matching ${pattern} not found`)
    return btn
  }

  function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (!setter) throw new Error('Missing native value setter')
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  async function countPersistedTickets(subject: string): Promise<{ count: number; ids: string[]; priorities: string[] }> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ id: string; priority: string }>(
        'SELECT id, priority FROM ticket WHERE tenant_id = $1::uuid AND subject = $2 ORDER BY created_at ASC',
        [TENANT_A, subject],
      )
      return {
        count: res.rows.length,
        ids: res.rows.map((r) => r.id),
        priorities: res.rows.map((r) => r.priority),
      }
    })
  }

  it('1. zh-CN（390px）：默认折叠无表单与额外请求；展开后校验必填、提交新建 201 回执落库，且仅发送 GENERAL/SITE + NORMAL 默认优先级', async () => {
    setViewport(390)
    const payloads: Record<string, unknown>[] = []
    const main = await mountSettings('zh-CN', async (req, bodyJson) => {
      payloads.push(bodyJson)
      return createSupportTicketPost(req)
    })

    // 折叠态：零 form/input/textarea，且仅请求过 1 次 /api/changelog
    expect(main.querySelector('form,input,textarea,select')).toBeNull()
    expect(network).toHaveBeenCalledTimes(1)

    const toggleBtn = findToggleButton(main, /提交支持工单/)
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      toggleBtn.click()
    })
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')

    const form = main.querySelector<HTMLFormElement>('form[action="/api/support/tickets"]')
    expect(form).not.toBeNull()
    if (!form) throw new Error('Expected support ticket form')

    // 仅允许 GENERAL 与 SITE 两种分类单选；无优先级选择器、无附件上传控件
    const categoryRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="radio"][name="category"]'))
    expect(categoryRadios.map((r) => r.value)).toEqual(['GENERAL', 'SITE'])
    expect(form.querySelector('input[type="file"], [name="priority"]')).toBeNull()

    const subjectInput = form.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!subjectInput || !bodyTextarea || !submitBtn) throw new Error('Missing support ticket controls')

    // 初始 aria-invalid 必须显式为 "false"
    expect(subjectInput.getAttribute('aria-invalid')).toBe('false')
    expect(bodyTextarea.getAttribute('aria-invalid')).toBe('false')

    // 空提交拦截：不发请求，设置 aria-invalid="true" 并聚焦首个非法控件
    await act(async () => {
      submitBtn.click()
    })
    expect(payloads).toHaveLength(0)
    expect(subjectInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(subjectInput)

    // 选择 SITE 分类，填写主题与正文并提交
    const siteRadio = categoryRadios.find((r) => r.value === 'SITE')
    if (!siteRadio) throw new Error('Missing SITE radio')
    await act(async () => {
      siteRadio.click()
      setInputValue(subjectInput, '自定义域名证书签发咨询')
      setInputValue(bodyTextarea, 'DNS TXT 已配置完成，请协助确认站点证书状态。')
    })
    expect(subjectInput.getAttribute('aria-invalid')).toBe('false')
    expect(bodyTextarea.getAttribute('aria-invalid')).toBe('false')

    await submitAndFlush(submitBtn)

    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toMatchObject({
      category: 'SITE',
      priority: 'NORMAL',
      subject: '自定义域名证书签发咨询',
      body: 'DNS TXT 已配置完成，请协助确认站点证书状态。',
    })
    expect(typeof payloads[0]?.idempotencyKey).toBe('string')
    expect(Object.keys(payloads[0] ?? {}).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])

    const receiptBox = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receiptBox).not.toBeNull()
    const persisted = await countPersistedTickets('自定义域名证书签发咨询')
    expect(persisted.count).toBe(1)
    expect(persisted.priorities).toEqual(['NORMAL'])
    expect(receiptBox?.textContent).toContain(persisted.ids[0] ?? '')
    expect(receiptBox?.getAttribute('data-ticket-status')).toBe('OPEN')
  })

  it('2. 断网/超时后保留输入且不报成功；同一操作显式重试复用同一 idempotencyKey 拿 200 幂等回执；修改输入后按新操作生成新键', async () => {
    const keys: string[] = []
    let attempt = 0

    const main = await mountSettings('zh-CN', async (req, bodyJson) => {
      attempt += 1
      keys.push(String(bodyJson.idempotencyKey ?? ''))
      if (attempt === 1) {
        // 模拟服务端已落库但回包途中网络断开
        await createSupportTicketPost(req)
        throw new TypeError('Failed to fetch')
      }
      return createSupportTicketPost(req)
    })

    await act(async () => {
      findToggleButton(main, /提交支持工单/).click()
    })
    const form = main.querySelector<HTMLFormElement>('form[action="/api/support/tickets"]')
    const subjectInput = form?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!form || !subjectInput || !bodyTextarea || !submitBtn) throw new Error('Missing controls')

    await act(async () => {
      setInputValue(subjectInput, '幂等重试工单主题')
      setInputValue(bodyTextarea, '首次提交后模拟断网，直接重试应命中同一张工单。')
    })

    // 第一次提交：服务端落库但前端断网 -> 不显示已提交回执，且输入原样保留
    await submitAndFlush(submitBtn)
    expect(main.querySelector('[data-ticket-receipt]')).toBeNull()
    expect(subjectInput.value).toBe('幂等重试工单主题')
    expect(bodyTextarea.value).toBe('首次提交后模拟断网，直接重试应命中同一张工单。')
    expect(main.querySelector('[role="alert"]')?.textContent).toBeTruthy()

    // 未修改输入直接显式重试：必须复用完全相同的 idempotencyKey，#956 返回 200 且库内仍只有 1 张工单
    await submitAndFlush(submitBtn)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])

    const receipt1 = main.querySelector<HTMLElement>('[data-ticket-receipt]')
    expect(receipt1).not.toBeNull()
    const persisted1 = await countPersistedTickets('幂等重试工单主题')
    expect(persisted1.count).toBe(1)
    expect(receipt1?.textContent).toContain(persisted1.ids[0] ?? '')

    // 点击新建另一张工单，先触发一次失败，再修改输入后提交：必须更换新的 idempotencyKey
    const resetBtn = findToggleButton(main, /新建|再提/)
    await act(async () => {
      resetBtn.click()
    })

    let failOnce = true
    network.mockImplementation(async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input)
      const url = new URL(rawUrl, window.location.origin)
      const rawBody = typeof init?.body === 'string' ? init.body : ''
      const parsed = JSON.parse(rawBody) as Record<string, unknown>
      keys.push(String(parsed.idempotencyKey ?? ''))
      if (failOnce) {
        failOnce = false
        return Response.json({ code: 'external_unavailable' }, { status: 503 })
      }
      return createSupportTicketPost(buildSameOriginServerRequest(url, rawBody, init))
    })

    const subjectInput2 = main.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea2 = main.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const submitBtn2 = main.querySelector<HTMLButtonElement>('form[action="/api/support/tickets"] button[type="submit"]')
    if (!subjectInput2 || !bodyTextarea2 || !submitBtn2) throw new Error('Missing controls after reset')

    await act(async () => {
      setInputValue(subjectInput2, '修改前草稿主题')
      setInputValue(bodyTextarea2, '第一次 503 失败后将修改主题。')
    })
    await submitAndFlush(submitBtn2)
    expect(main.querySelector('[data-ticket-receipt]')).toBeNull()

    // 修改主题后重新提交：按新操作处理，生成全新 idempotencyKey
    await act(async () => {
      setInputValue(subjectInput2, '修改后新操作工单主题')
    })
    await submitAndFlush(submitBtn2)
    expect(keys).toHaveLength(4)
    expect(keys[3]).not.toBe(keys[2])
    expect(keys[3]).not.toBe(keys[0])
    expect(main.querySelector('[data-ticket-receipt]')).not.toBeNull()
    expect((await countPersistedTickets('修改后新操作工单主题')).count).toBe(1)
  })

  it('3. en（1440px）：超时、缺字段/非法状态 2xx 回执、401 未登录与 403 VIEWER 无权限均不报成功且保留输入，无中文泄漏', async () => {
    setViewport(1440, 900)
    let mode: 'bad-empty' | 'bad-id' | 'bad-status' | 'viewer-403' | 'unauth-401' | 'timeout' = 'bad-empty'

    const main = await mountSettings('en', async (req) => {
      if (mode === 'bad-empty') return Response.json({}, { status: 201 })
      if (mode === 'bad-id') return Response.json({ id: 'ticket-123', status: 'OPEN' }, { status: 201 })
      if (mode === 'bad-status') return Response.json({ id: randomUUID(), status: 'SENT' }, { status: 200 })
      if (mode === 'timeout') {
        return new Promise<Response>((_resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        })
      }
      return createSupportTicketPost(req)
    })

    await act(async () => {
      findToggleButton(main, /Submit support ticket/i).click()
    })
    const form = main.querySelector<HTMLFormElement>('form[action="/api/support/tickets"]')
    const subjectInput = form?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!form || !subjectInput || !bodyTextarea || !submitBtn) throw new Error('Missing English support ticket controls')
    expect(form.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      setInputValue(subjectInput, 'English workspace inquiry question')
      setInputValue(bodyTextarea, 'Checking receipt verification when response payload is malformed.')
    })

    for (const nextMode of ['bad-empty', 'bad-id', 'bad-status'] as const) {
      mode = nextMode
      await submitAndFlush(submitBtn)
      expect(main.querySelector('[data-ticket-receipt]'), nextMode).toBeNull()
      expect(subjectInput.value).toBe('English workspace inquiry question')
      expect(bodyTextarea.value).toBe('Checking receipt verification when response payload is malformed.')
    }

    // 30s 请求超时：不报成功且保留输入
    vi.useFakeTimers()
    mode = 'timeout'
    await submitAndFlush(submitBtn)
    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    vi.useRealTimers()
    expect(main.querySelector('[data-ticket-receipt]')).toBeNull()
    expect(subjectInput.value).toBe('English workspace inquiry question')

    // 真实 #956 路由下 VIEWER 角色（403）与会话失效（401）均不报成功且保留输入
    sessionRef.current = { tenantId: TENANT_A, userId: VIEWER_A }
    mode = 'viewer-403'
    await submitAndFlush(submitBtn)
    expect(main.querySelector('[data-ticket-receipt]')).toBeNull()
    expect(subjectInput.value).toBe('English workspace inquiry question')

    sessionRef.current = null
    mode = 'unauth-401'
    await submitAndFlush(submitBtn)
    expect(main.querySelector('[data-ticket-receipt]')).toBeNull()
    expect(subjectInput.value).toBe('English workspace inquiry question')
    expect(form.querySelector('a[href="/login"]')).not.toBeNull()
    expect(form.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
