// @vitest-environment happy-dom
// A3-02 / L09：仅在合成向导内验证明确发起和续读，所有请求均以内存回执代替。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/onboarding/messages/en.json'
import zh from '@/app/onboarding/messages/zh-CN.json'
import OnboardingPage from '@/app/onboarding/page'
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
const endpoint = '/api/onboarding/session'
const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-error-detail' }, { status })
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockRejectedValue(new Error('Unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()

  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: lang === 'zh-CN' ? 320 : 1440, height: 820 })
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await OnboardingPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/onboarding')
  const children = await AppShell(element.props)
  await act(async () =>
    root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))),
  )
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
function pending() {
  let finish!: (r: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

const receiptId = '4d994bc3-8140-4137-b815-80927b9ae401'
// migration 0120: persisted checkpoints differ from the six local form steps.
const steps = [
  ['INDUSTRY', /行业/, /industry/i],
  ['MARKETS', /市场/, /markets?/i],
  ['MATERIALS', /资料|材料|素材/, /materials?|import/i],
  ['LAYOUT_PARSE', /版面|布局|解析/, /layout|pars/i],
  ['ESTIMATE_TOPUP', /预估|估算|充值|费用/, /estimat|top.up|credit/i],
  ['FACTS', /事实/, /facts?/i],
  ['STYLE', /风格|样式|主题/, /style|theme/i],
  ['PREVIEW', /预览/, /preview/i],
  ['NOTIFICATIONS', /通知/, /notif/i],
  ['PUBLISH', /发布/, /publish|launch/i],
  ['FOLLOW_UP', /后续|跟进/, /follow.up|next tasks/i],
] as const
function receipt(i: number, done = false) {
  return Response.json({
    session: {
      id: receiptId,
      status: done ? 'COMPLETED' : 'IN_PROGRESS',
      currentStep: steps[i]?.[0],
      completedSteps: steps.slice(0, done ? steps.length : i).map((s) => s[0]),
    },
  })
}
function industry() {
  const area = host.querySelector('[data-onboarding-step=industry]')
  if (!area) throw Error('L09 not visible')
  return area
}
function button(area: Element, pattern: string | RegExp) {
  const b = Array.from(area.querySelectorAll('button')).find((el) =>
    typeof pattern === 'string' ? el.textContent?.trim() === pattern : pattern.test(el.textContent ?? ''),
  )
  if (!b) throw Error('Missing action: ' + pattern)
  expect(b.type).toBe('button')
  expect(b.disabled).toBe(false)
  return b
}
function live(kind: 'status' | 'alert') {
  return Array.from(industry().querySelectorAll(kind === 'status' ? '[role=status],[aria-live=polite]' : '[role=alert],[aria-live=assertive]'))
    .map((el) => el.textContent)
    .join(' ')
}
async function click(el: HTMLButtonElement) {
  await act(async () => el.click())
}
function readOnlyReceipt() {
  const area = industry()
  expect(area.innerHTML).not.toContain(receiptId)
  expect(area.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|invalid-checkpoint|Unexpected request/)
  expect(host.querySelector('[data-onboarding-step=upload]')).toBeNull()
}
function requests(n: number) {
  expect(network).toHaveBeenCalledTimes(n)
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    expect(new URL(req?.url ?? String(input), location.href).href).toBe(new URL(endpoint, location.href).href)
    expect((init?.method ?? req?.method)?.toUpperCase()).toBe('POST')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    const headers = new Headers(init?.headers ?? req?.headers)
    expect(headers.has('authorization')).toBe(false)
    expect(JSON.stringify(Array.from(headers.entries()))).not.toMatch(/fixture-team|fixture-member/)
  }
  readOnlyReceipt()
}
it('original server guard redirects without starting a session', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
for (const lang of ['zh-CN', 'en'] as const) {
  const english = lang === 'en'
  const t = english ? en : zh
  const startLabel = english ? /start.*(?:resume|continue)|resume.*start/i : /(?:开始|开启|启动).*(?:继续|恢复|续做)|继续.*开始/
  const processing = english ? /in progress|ongoing|incomplete|underway/i : /进行中|未完成|正在进行/
  const complete = english ? /completed|is complete|finished/i : /已完成|开通完成/
  const problem = english
    ? /unavailable|unable|could not|couldn.t|failed|unknown|not confirmed|cannot|try again/i
    : /无法|暂时|失败|不可用|未能|不确定|未确认|重试/
  const start = () => button(industry(), startLabel)
  it(lang + ' · mount, browse the directory, choose locally, next and previous never start or advance the server session', async () => {
    const main = await render(lang)
    requests(0)
    network.mockResolvedValueOnce(Response.json({ packs: [], nextCursor: null }))
    await click(button(industry(), t.l09.directory.label))
    await click(button(industry(), t.l09.industries.appliances))
    await click(button(main, t.actions.next))
    expect(main.querySelector('[data-onboarding-step=upload]')).not.toBeNull()
    await click(button(main, t.actions.prev))
    expect(button(industry(), t.l09.industries.appliances).getAttribute('aria-pressed')).toBe('true')
    expect(network).toHaveBeenCalledTimes(1)
    const [input, init] = network.mock.calls[0] ?? []
    expect(init?.method ?? (input instanceof Request ? input.method : 'GET')).toBe('GET')
    expect(new URL(input instanceof Request ? input.url : String(input), location.href).pathname).toBe('/api/merchant/industry-packs')
  })
  it(lang + ' · visible first-use notice; one keyboard activation and a repeat while pending generate exactly one empty POST', async () => {
    await render(lang)
    const entry = start()
    expect(industry().textContent).toMatch(english ? /first|initial|no (?:saved |existing )?progress/i : /首次|第一次|初次|尚无进度/)
    expect(industry().textContent).toMatch(english ? /creat|record|sav/i : /创建|建立|记录|保存/)
    focus(entry)
    requests(0)
    const finish = pending()
    await act(async () => {
      // happy-dom does not synthesize the default click for a native button.
      if (entry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) entry.click()
      entry.click()
    })
    requests(1)
    expect(industry().textContent).toMatch(english ? /loading|starting|checking|resuming|reading|working|please wait/i : /正在|加载中|读取中|请稍候|处理中/)
    await finish(receipt(0))
    expect(live('status')).toMatch(processing)
    expect(live('status')).toMatch(steps[0][english ? 2 : 1])
    requests(1)
  })
  it.each(steps.map(([step, zhName, enName], index) => ({ step, index, title: english ? enName : zhName })))(
    lang + ' · $step is a server checkpoint, never a local step jump',
    async ({ index, title }) => {
      await render(lang)
      await click(button(industry(), t.l09.industries.appliances))
      requests(0)
      network.mockResolvedValueOnce(receipt(index))
      await click(start())
      requests(1)
      expect(live('status')).toMatch(processing)
      expect(live('status')).toMatch(title)
      expect(button(industry(), t.l09.industries.appliances).getAttribute('aria-pressed')).toBe('true')
    },
  )
  it(lang + ' · a completed receipt never resets or auto-advances', async () => {
    await render(lang)
    network.mockResolvedValueOnce(receipt(10, true))
    await click(start())
    requests(1)
    expect(live('status')).toMatch(complete)
    expect(live('status')).not.toMatch(processing)
  })
  it.each([
    [400, 'invalid_input', english ? /invalid|rejected|request/i : /无效|请求|格式/],
    [401, 'unauthenticated', english ? /sign in|log in|expired/i : /登录|失效/],
    [403, 'forbidden', english ? /permission|not allowed|denied|access/i : /权限|无权/],
    [503, 'external_unavailable', problem],
  ] as const)(lang + ' · %i is not a progress receipt or an implicit retry', async (status, code, message) => {
    await render(lang)
    network.mockResolvedValueOnce(failure(status, code))
    await click(start())
    requests(1)
    expect(live('alert')).toMatch(message)
    expect(live('status')).not.toMatch(processing)
    expect(live('status')).not.toMatch(complete)
  })
  it(lang + ' · uncertain outcome requires a second explicit action', async () => {
    await render(lang)
    network.mockRejectedValueOnce(new Error('private-error-detail'))
    await click(start())
    expect(live('alert')).toMatch(problem)
    requests(1)
    network.mockResolvedValueOnce(receipt(1))
    await click(button(industry(), english ? /retry|try again|start.*(?:resume|continue)|resume.*start/i : /重试|重新|再试|开始.*继续/))
    requests(2)
    expect(live('status')).toMatch(steps[1][english ? 2 : 1])
    expect(live('alert')).toBe('')
  })
  it(lang + ' · an unknown step is not interpreted as a new industry session', async () => {
    await render(lang)
    network.mockResolvedValueOnce(Response.json({ session: { id: receiptId, currentStep: 'invalid-checkpoint', status: 'IN_PROGRESS', completedSteps: [] } }))
    await click(start())
    requests(1)
    expect(live('alert')).toMatch(problem)
    expect(live('status')).not.toMatch(processing)
  })
  it(lang + ' · a fresh server view ignores an earlier pending receipt, without resubmitting on render', async () => {
    await render(lang)
    const finish = pending()
    await click(start())
    requests(1)
    readSession.mockResolvedValue({ tenantId: 'fixture-team-B', userId: 'fixture-member-B' })
    await render(lang)
    requests(1)
    network.mockResolvedValueOnce(receipt(1))
    await click(start())
    expect(live('status')).toMatch(steps[1][english ? 2 : 1])
    await finish(receipt(10, true))
    expect(live('status')).toMatch(steps[1][english ? 2 : 1])
    expect(live('status')).not.toMatch(complete)
    requests(2)
  })
  it(lang + ' · locale change removes the old progress, leaving the user in control', async () => {
    await render(lang)
    network.mockResolvedValueOnce(receipt(10, true))
    await click(start())
    expect(live('status')).toMatch(complete)
    await render(english ? 'zh-CN' : 'en')
    expect(live('status')).not.toMatch(/已完成|完成|completed|finished|in progress/i)
    requests(1)
  })
}
