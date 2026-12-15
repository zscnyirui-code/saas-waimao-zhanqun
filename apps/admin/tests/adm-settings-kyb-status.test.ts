// @vitest-environment happy-dom
// D19：真实设置入口；合成授权会话和隔离的 HTTP 回包，绝不请求或提交验证材料。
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

const endpoint = '/api/merchant/kyb/status'
const session = { tenantId: 'synthetic-team', userId: 'synthetic-owner' }
const pending: Array<{ finish: (r: Response) => void }> = []
let root: Root
let host: HTMLDivElement
function urlOf(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input), location.href).href
}
beforeEach(() => {
  locale = 'zh-CN'
  pending.length = 0
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockImplementation(async (input) => {
    const url = urlOf(input)
    if (url === new URL('/api/changelog', location.href).href) return Response.json({ locale, items: [] })
    if (url !== new URL(endpoint, location.href).href) throw Error('Unexpected request')
    return new Promise<Response>((finish) => pending.push({ finish }))
  })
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
    expect([new URL('/api/changelog', location.href).href, new URL(endpoint, location.href).href]).toContain(urlOf(input))
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
})
async function render(lang: EnabledAdminLocale) {
  locale = lang
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
}

function primary() {
  const main = host.querySelector<HTMLElement>('main#main')
  if (!main) throw Error('Missing settings content')
  return main
}
function current() {
  return Array.from(primary().querySelectorAll('[data-slot="stepper-item"][aria-current="step"]')).map((el) => el.textContent)
}
async function press(match: RegExp) {
  const btn = Array.from(primary().querySelectorAll('button')).find((el) => match.test(el.textContent?.trim() ?? ''))
  if (!btn) throw Error('No button matching ' + match)
  expect(btn.disabled).toBe(false)
  expect(btn.tabIndex).toBeGreaterThanOrEqual(0)
  await act(async () => btn.click())
}
async function enter() {
  await press(/^(企业验证|Verification)$/)
  expect(primary().querySelectorAll('[data-slot="stepper-item"]')).toHaveLength(4)
  expect(primary().textContent).toContain('T1')
  expect(primary().textContent).toContain('T2')
}
function read(count: number) {
  expect(pending).toHaveLength(count)
  const request = pending[count - 1]
  if (!request) throw Error('Missing D19 request')
  return request
}
async function finish(count: number, body: unknown, status = 200) {
  const request = read(count)
  await act(async () => request.finish(Response.json(body, { status })))
}
const info = (status: string) => ({ case: { status, reviewRound: 3, appealUsed: false, nextReviewAt: null } })

// 静态流程标签不是当前状态；提示须独立于四步标签，不能从个案状态猜证件齐不齐。
function visibleStatus() {
  const copy = primary().cloneNode(true) as HTMLElement
  for (const el of copy.querySelectorAll('[data-slot="stepper"],[data-slot="breadcrumb"]')) el.remove()
  return copy.textContent ?? ''
}
function neutralDocs() {
  const rows = Array.from(primary().querySelectorAll('[data-slot="data-row"]'))
  const labels = [/公司名称|Legal Company Name/, /营业执照|Business License/, /统一社会信用代码|Business Registration ID/, /法定代表人|Legal Representative ID/]
  for (const label of labels) {
    const row = rows.find((el) => label.test(el.textContent ?? ''))
    expect(row?.textContent).toBeTruthy()
    expect(row?.textContent).not.toMatch(
      /未提交|已提交|已通过|已拒绝|待提交|审核中|需补件|已验证|\b(?:submitted|approved|rejected|verified)\b|under review|action required/i,
    )
  }
  expect(visibleStatus()).not.toMatch(/当前尚未提交企业验证材料|No verification documents submitted yet/i)
}
const steps = [
  ['待提交', '审核中', '需补件', '通过'],
  ['Pending Submission', 'Under Review', 'Action Required', 'Verified'],
] as const
const accepted = [
  ['NOT_SUBMITTED', 0, /未提交|待提交/, /not submitted|pending submission|awaiting submission/i],
  ['IN_REVIEW', 1, /审核中|审核之中/, /under review|in review|being reviewed/i],
  ['NEEDS_INFO', 2, /需补件|补充(资料|材料|信息)/, /action required|more (information|info)|additional (information|documents)|needs info/i],
  ['APPROVED', 3, /已通过|验证通过|审核通过/, /approved|verified|verification passed/i],
] as const
for (const lang of ['zh-CN', 'en'] as const) {
  const en = lang === 'en'
  const titles = steps[en ? 1 : 0]
  const noCase = en
    ? /no (?:[a-z]+ ){0,3}(?:case|record)|no verification (?:yet|on file)/i
    : /暂无.{0,9}(?:记录|案件)|无.{0,8}(?:案件|记录)|尚未发起|尚未建立|尚无|未创建/
  const rejected = en ? /rejected|not approved/i : /已拒绝|被拒绝|已驳回|未通过/
  const failed = en
    ? /temporarily unavailable|could not (?:load|read)|unable to (?:load|read)|failed to (?:load|read)|try again/i
    : /暂时无法|暂不可用|读取失败|加载失败|暂无法/
  it(lang + '：D27 与其他分区不预读；原布局四步与 T1/T2 指引保留', async () => {
    await render(lang)
    await press(/^(成员与权限|Members & Roles)$/)
    expect(network).toHaveBeenCalledTimes(1)
    expect(urlOf(network.mock.calls[0]?.[0] ?? '')).toBe(new URL('/api/changelog', location.href).href)
    await enter()
    expect(Array.from(primary().querySelectorAll('[data-slot="stepper-item"]')).map((el, i) => el.textContent?.includes(titles[i] ?? '!'))).toEqual([
      true,
      true,
      true,
      true,
    ])
  })
  it(lang + '：首次进入仅一次无参 GET；等待期间不把未知当成待提交，再点当前项不重读', async () => {
    await render(lang)
    await enter()
    expect(current()).toHaveLength(0)
    expect(visibleStatus()).toMatch(en ? /loading|checking/i : /正在读取|正在查询|加载中|正在加载|读取中/)
    neutralDocs()
    await enter()
    read(1)
  })
  for (const [status, index, zhPattern, enPattern] of accepted) {
    it(lang + '：' + status + ' 使用真实当前步骤，不能推断每份证明文件的提交状态', async () => {
      await render(lang)
      await enter()
      await finish(1, info(status))
      expect(current()).toHaveLength(1)
      expect(current()[0]).toContain(titles[index])
      expect(visibleStatus()).toMatch(en ? enPattern : zhPattern)
      neutralDocs()
      if (status === 'APPROVED') {
        expect(visibleStatus()).not.toMatch(/待提交|重新提交|提交审核材料|保存草稿|pending submission|not submitted|submit documents|resubmit|save draft/i)
        expect(primary().querySelector('input[type="file"]')).toBeNull()
      }
    })
  }
  it(lang + '：case:null 明示无验证记录，不能代填成 NOT_SUBMITTED', async () => {
    await render(lang)
    await enter()
    await finish(1, { case: null })
    expect(current()).toHaveLength(0)
    expect(visibleStatus()).toMatch(noCase)
    expect(visibleStatus()).not.toMatch(/待提交|未提交|pending submission|not submitted/i)
    neutralDocs()
  })
  it(lang + '：REJECTED 明示拒绝，不误报待提交、补件或通过', async () => {
    await render(lang)
    await enter()
    await finish(1, info('REJECTED'))
    expect(visibleStatus()).toMatch(rejected)
    expect(current().join(' ')).not.toMatch(/待提交|需补件|通过|pending submission|action required|verified/i)
    neutralDocs()
  })
  const failures = [
    ['401', 401, { error: 'unauthenticated' }, en ? /sign in|log in|session (?:has )?expired/i : /登录|会话.{0,5}过期/],
    ['403', 403, { error: 'forbidden' }, en ? /permission|access denied|not authorized/i : /无权|权限/],
    ['503', 503, { error: 'external_unavailable' }, failed],
    ['unknown', 200, info('OTHER_FIXTURE'), failed],
    ['missing', 200, {}, failed],
  ] as const
  for (const [name, http, payload, message] of failures) {
    it(lang + '：' + name + ' 给安全说明，不猜测案件阶段，也不自动重读', async () => {
      await render(lang)
      await enter()
      await finish(1, payload, http)
      expect(current()).toHaveLength(0)
      expect(visibleStatus()).toMatch(message)
      expect(visibleStatus()).not.toMatch(/OTHER_FIXTURE|external_unavailable|unauthenticated|forbidden|待提交|pending submission/i)
      neutralDocs()
      read(1)
    })
  }
  it(lang + '：切出后重新进入只认新回包；不沿用上次状态或晚到结果', async () => {
    await render(lang)
    await enter()
    await finish(1, info('APPROVED'))
    expect(current()[0]).toContain(titles[3])
    await press(/^(通知|Notifications)$/)
    await enter()
    expect(current()).toHaveLength(0)
    const old = read(2)
    await press(/^(通知|Notifications)$/)
    await enter()
    await finish(3, info('IN_REVIEW'))
    expect(current()[0]).toContain(titles[1])
    await act(async () => old.finish(Response.json(info('APPROVED'))))
    expect(current()[0]).toContain(titles[1])
    read(3)
  })
  it(lang + '：同根换语言时先前的迟到结果不能串进新语种', async () => {
    await render(en ? 'zh-CN' : 'en')
    await enter()
    const old = read(1)
    await render(lang)
    if (!primary().querySelector('[data-slot="stepper"]')) await enter()
    expect(current()).toHaveLength(0)
    await finish(2, info('NEEDS_INFO'))
    await act(async () => old.finish(Response.json(info('APPROVED'))))
    expect(current()).toHaveLength(1)
    expect(current()[0]).toContain(titles[2])
    read(2)
  })
}
