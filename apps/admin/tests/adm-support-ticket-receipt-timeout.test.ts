// @vitest-environment happy-dom
// A7-02：实际设置页，用离线合成响应分别控制响应头、回执正文和时钟。
// 故意让等待中的 json() 不随 abort 自动完成，验证 UI 的到期和操作归属，而非网络库行为。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SettingsPage from '@/app/settings/page'
import en from '@/app/settings/support-ticket.en.json'
import zh from '@/app/settings/support-ticket.zh-CN.json'
import { AppShell } from '@/components/app-shell'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const network = vi.fn<typeof fetch>()

const endpoint = '/api/support/tickets'
const rawSubject = '  Sample question  '
const rawBody = '  Synthetic question\nLine two  '
const id = 'a7010000-0000-4000-8000-000000000017'
const receipt = { id, status: 'OPEN' }
const ticket = '[data-ticket-receipt]'
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue({ tenantId: 'fixture-tenant', userId: 'fixture-member' })
  network.mockReset().mockRejectedValue(Error('Unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const [i, [input, init]] of network.mock.calls.entries()) {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href)
    expect(path.href).toBe(new URL(i === 0 ? '/api/changelog' : endpoint, location.href).href)
    if (i > 0) expect(init).toMatchObject({ method: 'POST', mode: 'same-origin', cache: 'no-store', redirect: 'error' })
  }
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, send: (value: T) => act(async () => resolve(value)), fail: () => act(async () => reject(Error('fixture-late-body'))) }
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
function write(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw Error('Missing input setter')
  set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
function payload(index: number) {
  const body = network.mock.calls[index]?.[1]?.body
  if (typeof body !== 'string') throw Error('Expected synthetic JSON submission')
  return JSON.parse(body) as Record<string, unknown>
}
function signal(index: number) {
  const s = network.mock.calls[index]?.[1]?.signal
  if (!s) throw Error('Missing cancellation signal')
  return s
}
async function mount(lang: EnabledAdminLocale) {
  locale = lang
  network.mockResolvedValueOnce(Response.json({ locale, items: [] }))
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
  const toggle = host.querySelector<HTMLButtonElement>('main #support-ticket-heading button')
  if (!toggle) throw Error('Missing support ticket entry')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => toggle.click())
  const form = host.querySelector<HTMLFormElement>('main form[action="/api/support/tickets"]')
  const subject = form?.querySelector<HTMLInputElement>('input[name="subject"]')
  const body = form?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
  const site = form?.querySelector<HTMLInputElement>('input[value="SITE"]')
  if (!form || !subject || !body || !submit || !site) throw Error('Missing ticket controls')
  await act(async () => {
    site.click()
    write(subject, rawSubject)
    write(body, rawBody)
  })
  expect(network).toHaveBeenCalledTimes(1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const click = () => act(async () => submit.click())
  return { toggle, form, subject, body, submit, site, click }
}
type Form = Awaited<ReturnType<typeof mount>>
function draft(ui: Form) {
  expect(ui.site.checked).toBe(true)
  expect(ui.subject.value).toBe(rawSubject)
  expect(ui.body.value).toBe(rawBody)
  expect(host.querySelector(ticket)).toBeNull()
}
function stalled() {
  const headers = deferred<Response>()
  const body = deferred<unknown>()
  network.mockReturnValueOnce(headers.promise)
  async function deliver(status: 200 | 201) {
    const response = Response.json(receipt, { status })
    const json = vi.spyOn(response, 'json').mockImplementation(() => body.promise)
    await headers.send(response)
    expect(json).toHaveBeenCalledTimes(1)
  }
  return { deliver, body }
}
for (const lang of ['zh-CN', 'en'] as const) {
  const t = lang === 'en' ? en : zh
  function waiting(ui: Form) {
    expect(ui.submit.disabled).toBe(true)
    expect(ui.submit.textContent).toBe(t.submitting)
    expect(ui.form.querySelector('[role=alert]')).toBeNull()
    expect(host.querySelector(ticket)).toBeNull()
  }
  function timeout(ui: Form) {
    draft(ui)
    expect(ui.form.querySelector('[role=alert]')?.textContent).toBe(t.unavailable)
    expect(ui.submit.disabled).toBe(false)
    expect(ui.submit.textContent).toBe(t.retry)
    expect(signal(1).aborted).toBe(true)
  }
  function success(status: 'OPEN' | 'WAITING_CUSTOMER', replayed: boolean) {
    const el = host.querySelector(ticket)
    expect(el?.getAttribute('data-ticket-status')).toBe(status)
    expect(el?.textContent).toContain(id)
    expect(el?.textContent).toContain(t.receiptTitle)
    expect(el?.textContent?.includes(t.receiptDedup)).toBe(replayed)
  }
  for (const status of [201, 200] as const) {
    it(lang + ' · ' + status + ' 响应头不重置 30 秒期限；显式重试沿用原键，丢弃过期正文', async () => {
      const ui = await mount(lang)
      const first = stalled()
      await ui.click()
      expect(payload(1)).toStrictEqual({
        category: 'SITE',
        priority: 'NORMAL',
        subject: rawSubject.trim(),
        body: rawBody.trim(),
        idempotencyKey: expect.stringMatching(/\S/),
      })
      await advance(26_000)
      await first.deliver(status)
      await advance(3999)
      waiting(ui)
      expect(signal(1).aborted).toBe(false)
      await advance(1)
      timeout(ui)
      await advance(60_000)
      expect(network).toHaveBeenCalledTimes(2)
      const second = stalled()
      await ui.click()
      expect(payload(2)).toStrictEqual(payload(1))
      await second.deliver(200)
      if (status === 201) await first.body.send(receipt)
      else await first.body.fail()
      waiting(ui)
      expect(signal(2).aborted).toBe(false)
      await second.body.send({ id, status: 'WAITING_CUSTOMER' })
      await advance(60_000)
      success('WAITING_CUSTOMER', true)
      expect(network).toHaveBeenCalledTimes(3)
    })
    it(lang + ' · ' + status + ' 期限内有效回执按原语义确认且不会被旧计时器撤销', async () => {
      const ui = await mount(lang)
      const attempt = stalled()
      await ui.click()
      await attempt.deliver(status)
      await advance(29_999)
      waiting(ui)
      await attempt.body.send(receipt)
      success('OPEN', status === 200)
      await advance(30_000)
      success('OPEN', status === 200)
      expect(network).toHaveBeenCalledTimes(2)
    })
  }
  it(lang + ' · 到期后主动编辑才产生新键，旧成功不能覆盖新回执', async () => {
    const ui = await mount(lang)
    const first = stalled()
    await ui.click()
    await first.deliver(201)
    await advance(30_000)
    timeout(ui)
    await act(async () => write(ui.subject, 'Updated sample'))
    expect(network).toHaveBeenCalledTimes(2)
    const newId = 'a7010000-0000-4000-8000-000000000019'
    network.mockResolvedValueOnce(Response.json({ id: newId, status: 'OPEN' }, { status: 201 }))
    await ui.click()
    expect(payload(2).idempotencyKey).toMatch(/\S/)
    expect(payload(2).idempotencyKey).not.toEqual(payload(1).idempotencyKey)
    expect(payload(2).subject).toBe('Updated sample')
    await first.body.send(receipt)
    expect(host.querySelector(ticket)?.textContent).toContain(newId)
    expect(host.querySelector(ticket)?.textContent).not.toContain(id)
    expect(network).toHaveBeenCalledTimes(3)
  })
  it(lang + ' · 折叠卸载时终止正文等待，新表单不接受旧回执', async () => {
    const ui = await mount(lang)
    const old = stalled()
    await ui.click()
    await old.deliver(201)
    await act(async () => ui.toggle.click())
    expect(signal(1).aborted).toBe(true)
    await act(async () => ui.toggle.click())
    await old.body.send(receipt)
    await advance(30_000)
    expect(host.querySelector(ticket)).toBeNull()
    expect(host.querySelector<HTMLInputElement>('main input[name="subject"]')?.value).toBe('')
    expect(host.querySelector('main form [role=alert]')).toBeNull()
    expect(network).toHaveBeenCalledTimes(2)
  })
  for (const [status, message] of [
    [401, t.login],
    [403, t.forbidden],
    [409, t.conflict],
    [400, t.rejected],
    [503, t.unavailable],
  ] as const) {
    it(lang + ' · ' + status + ' 保留原有提示与输入，不能被延时回调改写', async () => {
      const ui = await mount(lang)
      network.mockResolvedValueOnce(Response.json({ error: 'fixture-error' }, { status }))
      await ui.click()
      await advance(60_000)
      draft(ui)
      expect(ui.form.querySelector('[role=alert]')?.textContent).toBe(message)
      expect(network).toHaveBeenCalledTimes(2)
    })
  }
}
