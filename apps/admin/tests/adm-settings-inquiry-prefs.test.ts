// @vitest-environment happy-dom
// A6-04：在真实设置页与 #588 更新日志同根挂载；只复现 #270 只读输出。
// 测试只在本地模拟用户上下文和两个 GET 的时序；不读取或修改任何真实偏好。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SettingsPage from '@/app/settings/page'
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

const session = { tenantId: 'fixture-team', userId: 'fixture-member' }
const log = '/api/changelog'
const endpoint = '/api/notifications/preferences/effective?eventType='
const received = endpoint + 'inquiry.received',
  unattended = endpoint + 'inquiry.unattended'
const none = { channels: null, digest: null, quietStartMinute: null, quietEndMinute: null, timeZone: null }
const night = { channels: [], digest: false, quietStartMinute: 1327, quietEndMinute: 419, timeZone: 'Asia/Kathmandu' }
const day = { channels: ['EMAIL'], digest: true, quietStartMinute: 0, quietEndMinute: 1439, timeZone: 'Asia/Tokyo' }
const logPage = (lang: EnabledAdminLocale) => Response.json({ locale: lang, items: [] })
const response = (preference: unknown) => Response.json({ preference })
const failure = (status: number) =>
  Response.json(
    { code: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'external_unavailable', detail: 'private-error-detail' },
    { status },
  )
const labels = {
  'zh-CN': {
    toggle: /^询盘通知偏好$/,
    received: /^新询盘$/,
    unattended: /^询盘(超时)?未处理$|^未处理询盘$/,
    digest: /每日摘要/,
    quiet: /免打扰/,
    zone: /时区/,
    off: /已关闭|^关闭$/,
    on: /已开启|^开启$/,
    unset: /未设置|未配置/,
    overnight: /跨夜|次日/,
  },
  en: {
    toggle: /^Inquiry notification preferences$/i,
    received: /^New inquiry$/i,
    unattended: /^Unattended inquiry$/i,
    digest: /daily digest/i,
    quiet: /quiet hours/i,
    zone: /time ?zone/i,
    off: /^off$|disabled/i,
    on: /^on$|enabled/i,
    unset: /not set|not configured/i,
    overnight: /overnight|next day/i,
  },
}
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
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect([log, received, unattended].map((path) => new URL(path, location.href).href)).toContain(url.href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN', logResult = logPage(lang)) {
  locale = lang
  network.mockResolvedValueOnce(logResult)
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () =>
    root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))),
  )
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function calls(...expected: string[]) {
  expect(
    network.mock.calls.map(([input]) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      return url.pathname + url.search
    }),
  ).toEqual(expected)
}
function control(main: Element, label: RegExp) {
  const el = Array.from(main.querySelectorAll('button')).find((b) => label.test(b.textContent?.trim() ?? ''))
  if (!el) throw Error('Missing button ' + label)
  return el
}
async function click(main: Element, label: RegExp, twice = false) {
  const el = control(main, label)
  expect(el.disabled).toBe(false)
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
  await act(async () => {
    el.click()
    if (twice) el.click()
  })
}
async function expand(main: Element) {
  const t = labels[locale]
  expect(control(main, t.toggle).getAttribute('aria-expanded')).toBe('false')
  expect(main.textContent).not.toMatch(/新询盘|未处理询盘|New inquiry|Unattended inquiry/i)
  await click(main, t.toggle)
  expect(control(main, t.toggle).getAttribute('aria-expanded')).toBe('true')
  expect(control(main, t.received)).toBeTruthy()
  expect(control(main, t.unattended)).toBeTruthy()
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|other-private|WEB_PUSH|TELEGRAM|EMAIL|WHATSAPP|WECHAT|ZALO/i)
  expect(main.textContent).not.toMatch(/渠道|设备|绑定|账单|收费|发送|channel|device|billing|delivery|payment/i)
  expect(main.querySelector('form,input,select,textarea,[download],iframe,img')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(a.getAttribute('href')).toBe('/login')
}
function clear(main: Element) {
  safe(main)
  expect(main.querySelector('dd')).toBeNull()
  expect(main.textContent).not.toMatch(/Kathmandu|Tokyo|22:07|06:59|00:00|23:59/)
}
function value(main: Element, label: RegExp) {
  safe(main)
  const term = Array.from(main.querySelectorAll('dl dt')).find((el) => label.test(el.textContent ?? ''))
  const data = term?.nextElementSibling
  expect(data?.tagName).toBe('DD')
  return data?.textContent?.trim() ?? ''
}
function overnight(main: Element) {
  const t = labels[locale]
  expect(value(main, t.digest)).toMatch(t.off)
  expect(value(main, t.quiet)).toMatch(/22:07.*06:59/s)
  expect(value(main, t.quiet)).toMatch(t.overnight)
  expect(value(main, t.zone)).toBe(night.timeZone)
  expect(main.querySelectorAll('dl dd')).toHaveLength(3)
}
function feedback(main: Element) {
  return Array.from(main.querySelectorAll('[role=status],[role=alert],[aria-live]'), (el) => el.textContent).join(' ')
}
async function shown() {
  const main = await render()
  await expand(main)
  network.mockResolvedValueOnce(response(night))
  await click(main, labels[locale].received)
  overnight(main)
  return main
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

it('原登录守卫仍在，缺少会话不读日志也不读偏好', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  calls()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s 宽 %i：展开不预读，明确选择事件才查一次；false、跨夜分钟与原时区不转换，折叠清空', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const main = await render(lang)
  const t = labels[lang]
  calls(log)
  await expand(main)
  calls(log)
  clear(main)
  const finish = pending()
  await click(main, t.received, true)
  calls(log, received)
  expect(feedback(main)).toMatch(/读取|加载|loading/i)
  await finish(response(night))
  overnight(main)
  await click(main, t.toggle)
  clear(main)
  await expand(main)
  clear(main)
  calls(log, received)
})
it.each(['zh-CN', 'en'] as const)('%s：本人摘要开启，零分钟不是缺省；边界 23:59，日内时段不标跨夜，绝不展示其他返回字段', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await expand(main)
  network.mockResolvedValueOnce(response(day))
  await click(main, t.unattended)
  calls(log, unattended)
  expect(value(main, t.digest)).toMatch(t.on)
  expect(value(main, t.quiet)).toMatch(/00:00.*23:59/s)
  expect(value(main, t.quiet)).not.toMatch(t.overnight)
  expect(value(main, t.zone)).toBe(day.timeZone)
})
it.each(['zh-CN', 'en'] as const)('%s：三个 null 均保留未设置，不猜当前时区、时段或摘要开关', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  await expand(main)
  network.mockResolvedValueOnce(response(none))
  await click(main, t.received)
  for (const key of [t.digest, t.quiet, t.zone]) expect(value(main, key)).toMatch(t.unset)
  expect(main.textContent).not.toMatch(/Honolulu|UTC|GMT|\d{2}:\d{2}/)
  calls(log, received)
})
it('时区未设不改变原始时段，免打扰结束为午夜也保留精确分钟', async () => {
  const main = await render()
  const t = labels[locale]
  await expand(main)
  network.mockResolvedValueOnce(response({ ...none, quietStartMinute: 1439, quietEndMinute: 0 }))
  await click(main, t.unattended)
  expect(value(main, t.zone)).toMatch(t.unset)
  expect(value(main, t.quiet)).toMatch(/23:59.*00:00/s)
  expect(value(main, t.quiet)).toMatch(t.overnight)
  calls(log, unattended)
})
it('切换事件后只接受当前结果，后到的旧成功回包不覆盖；折叠也使在途回包失效', async () => {
  const main = await render()
  await expand(main)
  const t = labels[locale]
  const finish = pending()
  await click(main, t.received)
  network.mockResolvedValueOnce(response({ ...night, digest: true }))
  await click(main, t.unattended)
  expect(value(main, t.digest)).toMatch(t.on)
  await finish(response(night))
  expect(value(main, t.digest)).toMatch(t.on)
  const last = pending()
  await click(main, t.received)
  clear(main)
  await click(main, t.toggle)
  await last(response(night))
  await expand(main)
  clear(main)
  calls(log, received, unattended, received)
})
it.each([401, 403, 503])('偏好读 %i：切换事件先清屏，只在 401 提供登录，不自动重发', async (status) => {
  const main = await shown()
  const finish = pending()
  await click(main, labels[locale].unattended)
  clear(main)
  await finish(failure(status))
  clear(main)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : status === 403 ? /无权|权限/ : /暂时|失败|不可用|无法/)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  calls(log, received, unattended)
})
it.each([
  ['请求中断', null],
  ['缺少 preference', {}],
  ['摘要类型不合法', { preference: { ...night, digest: 'false' } }],
  ['仅单端有值', { preference: { ...night, quietEndMinute: null } }],
  ['同一起止', { preference: { ...night, quietEndMinute: 1327 } }],
  ['非法负分钟', { preference: { ...night, quietStartMinute: -1 } }],
  ['分数分钟', { preference: { ...night, quietStartMinute: 1.5 } }],
  ['超出当天', { preference: { ...night, quietEndMinute: 1440 } }],
  ['时区不是文本', { preference: { ...night, timeZone: 480 } }],
  ['未知输出', { preference: { ...night, other: 'other-private' } }],
] as const)('%s：清空旧值，明确错误而不是未配置', async (_, data) => {
  const main = await shown()
  if (data === null) network.mockRejectedValueOnce(new Error('private-error-detail'))
  else network.mockResolvedValueOnce(Response.json(data))
  await click(main, labels[locale].unattended)
  clear(main)
  expect(feedback(main)).toMatch(/失败|无法|暂时|不可用|格式|无效/)
  calls(log, received, unattended)
})
it.each(['成员', '企业', '语言'])('同一路由切换%s：之前的结果立即撤下，只自动取日志，旧请求晚到不可见', async (kind) => {
  await shown()
  if (kind === '成员') readSession.mockResolvedValue({ ...session, userId: 'fixture-member-2' })
  if (kind === '企业') readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-2' })
  const next = await render(kind === '语言' ? 'en' : 'zh-CN')
  clear(next)
  await expand(next)
  calls(log, received, log)
  const finish = pending()
  await click(next, labels[locale].unattended)
  readSession.mockResolvedValue(session)
  const back = await render()
  await finish(response(day))
  clear(back)
  await expand(back)
  clear(back)
  calls(log, received, log, unattended, log)
})
it.each([401, 403])('同页日志首次失败后手动重试返回 %i，清除已经展示的个人偏好，不隐式再查', async (status) => {
  const main = await render('zh-CN', failure(503))
  await expand(main)
  network.mockResolvedValueOnce(response(night))
  await click(main, labels[locale].received)
  overnight(main)
  network.mockResolvedValueOnce(failure(status))
  await click(main, /^重试$/)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /无权|权限/)
  clear(main)
  calls(log, received, log)
})
it.each([401, 403])('日志刷新 %i 后，未完成的旧偏好请求即使成功也不能再填回个人信息', async (status) => {
  const main = await render()
  await expand(main)
  const finish = pending()
  await click(main, labels[locale].received)
  network.mockResolvedValueOnce(failure(status))
  await click(main, /^刷新$/)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /无权|权限/)
  await finish(response(night))
  clear(main)
  calls(log, received, log)
})

it.each([401, 403])('当前事件已返回 %i 时，上个事件的延迟成功不能复原结果', async (status) => {
  const main = await render()
  await expand(main)
  const finish = pending()
  await click(main, labels[locale].received)
  network.mockResolvedValueOnce(failure(status))
  await click(main, labels[locale].unattended)
  await finish(response(night))
  clear(main)
  expect(feedback(main)).toMatch(status === 401 ? /登录/ : /无权|权限/)
  calls(log, received, unattended)
})
it('没有免打扰时段仍按原值显示本人时区，不能因 null 抹去其他字段', async () => {
  const main = await render()
  await expand(main)
  network.mockResolvedValueOnce(response({ ...none, timeZone: 'Asia/Kathmandu' }))
  const t = labels[locale]
  await click(main, t.received)
  expect(value(main, t.zone)).toBe('Asia/Kathmandu')
  expect(value(main, t.quiet)).toMatch(t.unset)
  expect(value(main, t.digest)).toMatch(t.unset)
  calls(log, received)
})
