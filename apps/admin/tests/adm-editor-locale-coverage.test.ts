// @vitest-environment happy-dom
// C5-09 / C5-05 · 真实 /editor 入口、守卫、AppShell、EditorClient 简易模式与保存按钮。
// 隔离会话存储、草稿读写、网络和无关面板。真实数据库权限和保存后的状态变化另见
// c5-page-locale-coverage.test.ts、c5-editor-locale-coverage-dot5.test.ts；此处不写入、不执行翻译。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { coreRegistry } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import { AppShell } from '@/components/app-shell'

const { readSession, loadHomeDraft, save, preview, publish } = vi.hoisted(() => ({
  readSession: vi.fn(),
  loadHomeDraft: vi.fn(),
  save: vi.fn(),
  preview: vi.fn(),
  publish: vi.fn(),
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/server/db', () => ({ getDb: async () => ({}) }))
vi.mock('@/server/pages', () => ({ loadHomeDraft }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/create-home', () => ({ CreateHome: () => null }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const merchant = { tenantId: 'fixture-tenant', userId: 'fixture-member' }
const first = 'c5000003-0000-4000-8000-000000000001'
const second = 'c5000003-0000-4000-8000-000000000002'
const siteId = 'c5000002-0000-4000-8000-000000000001'

function home(pageId = first) {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing fixture block')
  return {
    status: 'ok',
    pageId,
    siteId,
    route: '/',
    draftVersion: 31,
    page: { root: { props: { title: 'Fixture' } }, content: [{ type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'form' } }] },
    factBindings: [],
    factValues: {},
  }
}
// 同 #196：是否启用、对象草稿、登记状态相互不推出；两种中文不可折叠成一种。
const en = { locale: 'en', enabled: true, hasDraft: true, status: null, sourceLocale: null }
const cn = { locale: 'zh-CN', enabled: false, hasDraft: true, status: 'STALE', sourceLocale: 'zh-TW' }
const tw = { locale: 'zh-TW', enabled: true, hasDraft: false, status: 'MANUAL_LOCKED', sourceLocale: 'en' }
const snapshot = (locales: unknown[] = [en, cn, tw]) => Response.json({ locales })
const fresh = () => snapshot([en, { ...cn, status: 'UP_TO_DATE', sourceLocale: 'vi' }, { ...tw, hasDraft: true, status: 'STALE', sourceLocale: 'zh-CN' }])
const failure = (status: number, error: string) => Response.json({ error, details: 'private-context-canary' }, { status })
const fetcher = vi.fn<typeof fetch>()
const openName = /语言与翻译状态|language and translation status/i
const refresh = /^刷新$|^refresh$/i
const base = first + '/locale-coverage'
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  save.mockReset()
  preview.mockReset()
  publish.mockReset()
  readSession.mockReset().mockResolvedValue(merchant)
  loadHomeDraft.mockReset().mockResolvedValue(home())
  fetcher.mockReset().mockRejectedValue(new Error('unexpected request'))
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await EditorPage()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/editor')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing editor main')
  return main
}
function reads(...paths: string[]) {
  expect(fetcher).toHaveBeenCalledTimes(paths.length)
  fetcher.mock.calls.forEach(([input, init], i) => {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL('/api/merchant/pages/' + paths[i], location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  })
}

function button(main: Element, pattern: RegExp) {
  const trigger = Array.from(main.querySelectorAll('button')).find((el) => pattern.test(el.textContent ?? ''))
  if (!trigger) throw new Error('Missing button: ' + pattern)
  expect(trigger.disabled).toBe(false)
  expect(trigger.tabIndex).toBeGreaterThanOrEqual(0)
  return trigger
}
async function click(main: Element, pattern: RegExp) {
  const trigger = button(main, pattern)
  trigger.focus()
  expect(document.activeElement).toBe(trigger)
  await act(async () => trigger.click())
}

function region(main: Element) {
  const panel = button(main, openName).closest('section')
  if (!panel) throw new Error('Missing language section')
  return panel
}
function rows(main: Element) {
  return Array.from(region(main).querySelectorAll('ul > li'))
}
function matrix(main: Element) {
  return rows(main).map((row) => Array.from(row.querySelectorAll('dd'), (dd) => dd.textContent?.trim()))
}
async function open(lang: EnabledAdminLocale = 'zh-CN') {
  const main = await render(lang)
  expect(main.textContent).toContain(MESSAGES[lang].editor.mobileMode)
  const name = lang === 'en' ? /language and translation status/i : /语言与翻译状态/
  expect(button(main, name).getAttribute('aria-expanded')).toBe('false')
  reads()
  await click(main, name)
  expect(button(main, name).getAttribute('aria-expanded')).toBe('true')
  reads(base)
  return main
}
function collapsed(main: Element) {
  expect(button(main, openName).getAttribute('aria-expanded')).toBe('false')
  expect(rows(main)).toHaveLength(0)
  expect(region(main).textContent).not.toMatch(/人工锁定|manually locked|zh-TW|zh-CN/i)
}
function safe(main: Element) {
  const panel = region(main)
  for (const value of [first, second, siteId, merchant.userId, merchant.tenantId, 'private-context-canary']) expect(panel.innerHTML).not.toContain(value)
  expect(panel.querySelector('form,input,select,textarea,[download]')).toBeNull()
  for (const control of panel.querySelectorAll('button,a,[role=button]')) {
    expect(control.textContent).toMatch(/语言与翻译状态|language and translation status|刷新|refresh|重试|try again|登录|sign in/i)
  }
  expect(panel.textContent).not.toMatch(/已发布|质量合格|已通过质检|already published|quality passed/i)
  expect(preview).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
}
function delayed() {
  let finish!: (response: Response) => void
  fetcher.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

it('真实守卫先确认登录，未登录不加载草稿或语言状态', async () => {
  readSession.mockResolvedValue(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(loadHomeDraft).not.toHaveBeenCalled()
  reads()
})
it.each(['no_site', 'no_page', 'no_locale', 'offline'])('%s：不出现语言状态入口，不请求语言状态', async (mode) => {
  if (mode === 'offline') loadHomeDraft.mockRejectedValueOnce(new Error('offline'))
  else loadHomeDraft.mockResolvedValueOnce(mode === 'no_locale' ? { ...home(), page: null } : { status: mode, siteId })
  const main = await render()
  expect(main.textContent).not.toMatch(openName)
  reads()
})

it.each(['zh-CN', 'en'] as const)('%s：主动展开才读，按原顺序分列展示语言、启用、草稿、状态和来源', async (lang) => {
  fetcher.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(fresh())
  const main = await open(lang)
  expect(loadHomeDraft).toHaveBeenCalledWith(expect.anything(), merchant, lang)
  const chinese = lang === 'zh-CN'
  const names = chinese ? ['英语', '简体中文', '繁体中文'] : ['English', 'Simplified Chinese', 'Traditional Chinese']
  expect(rows(main)).toHaveLength(3)
  for (const [i, row] of rows(main).entries()) {
    expect(row.querySelector('h3')?.textContent).toContain(names[i])
    expect(row.textContent).toContain(['en', 'zh-CN', 'zh-TW'][i])
    expect(row.querySelectorAll('dt')).toHaveLength(4)
  }
  expect(matrix(main)).toEqual(
    chinese
      ? [
          ['已启用', '有草稿', '未登记', '未登记'],
          ['未启用', '有草稿', '已过期', 'zh-TW'],
          ['已启用', '无草稿', '人工锁定', 'en'],
        ]
      : [
          ['Enabled', 'Draft present', 'Not recorded', 'Not recorded'],
          ['Disabled', 'Draft present', 'Stale', 'zh-TW'],
          ['Enabled', 'No draft', 'Manually locked', 'en'],
        ],
  )
  safe(main)
  await click(region(main), refresh)
  reads(base, base)
  expect(matrix(main)[1]?.slice(2)).toEqual([chinese ? '最新' : 'Up to date', 'vi'])
  expect(matrix(main)[2]?.slice(2)).toEqual([chinese ? '已过期' : 'Stale', 'zh-CN'])
  expect(save).not.toHaveBeenCalled()
  safe(main)
  await click(main, openName)
  collapsed(main)
  reads(base, base)
})

it('简易模式真实保存按钮成功后旧快照失效；重新展开只展示服务端新状态', async () => {
  fetcher.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(fresh())
  save.mockResolvedValueOnce({ ok: true, draftVersion: 32 })
  const main = await open()
  expect(rows(main)).toHaveLength(3)
  await click(main, /^保存草稿$/)
  expect(save).toHaveBeenCalledExactlyOnceWith(first, 'zh-CN', 31, home().page)
  expect(main.textContent).toContain('已保存（第 32 版）')
  collapsed(main)
  reads(base)
  await click(main, openName)
  reads(base, base)
  expect(matrix(main)[1]?.slice(2)).toEqual(['最新', 'vi'])
  safe(main)
})
it('保存前的在途响应不能覆盖保存后重新获取的结果', async () => {
  const finish = delayed()
  fetcher.mockResolvedValueOnce(fresh())
  save.mockResolvedValueOnce({ ok: true, draftVersion: 32 })
  const main = await open('en')
  await click(main, /^save draft$/i)
  collapsed(main)
  await click(main, openName)
  await finish(snapshot())
  expect(matrix(main)[1]?.slice(2)).toEqual(['Up to date', 'vi'])
  reads(base, base)
})
it.each(['page', 'user', 'tenant', 'locale'])('上下文 %s 改变清空快照，折叠前发出的请求晚到不能写回', async (change) => {
  fetcher.mockResolvedValueOnce(snapshot())
  const finish = delayed()
  fetcher.mockResolvedValueOnce(fresh())
  const previous = await open()
  expect(rows(previous)).toHaveLength(3)
  if (change === 'page') loadHomeDraft.mockResolvedValueOnce(home(second))
  if (change === 'user') readSession.mockResolvedValueOnce({ ...merchant, userId: 'another-member' })
  if (change === 'tenant') readSession.mockResolvedValueOnce({ ...merchant, tenantId: 'another-tenant' })
  const main = await render(change === 'locale' ? 'en' : 'zh-CN')
  collapsed(main)
  reads(base)
  await click(main, openName)
  await click(main, openName)
  collapsed(main)
  await click(main, openName)
  const path = change === 'page' ? second + '/locale-coverage' : base
  reads(base, path, path)
  await finish(snapshot())
  expect(matrix(main)[1]?.[3]).toBe('vi')
})
it('旧页待返回时切换到新页，旧响应不得覆盖新读数', async () => {
  const finish = delayed()
  fetcher.mockResolvedValueOnce(fresh())
  await open()
  loadHomeDraft.mockResolvedValueOnce(home(second))
  const main = await render()
  collapsed(main)
  await click(main, openName)
  await finish(snapshot())
  expect(matrix(main)[1]?.slice(2)).toEqual(['最新', 'vi'])
  reads(base, second + '/locale-coverage')
})
it.each([
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /无权|权限/],
  [404, 'not_found', /不存在|未找到/],
] as const)('%i：刷新先清空旧结果，再单独提示登录、权限或缺页', async (status, code, message) => {
  fetcher.mockResolvedValueOnce(snapshot())
  const finish = delayed()
  const main = await open()
  expect(rows(main)).toHaveLength(3)
  await click(region(main), refresh)
  expect(rows(main)).toHaveLength(0)
  await finish(failure(status, code))
  expect(rows(main)).toHaveLength(0)
  expect(region(main).textContent).toMatch(message)
  expect(Boolean(region(main).querySelector('a[href="/login"]'))).toBe(status === 401)
  safe(main)
  reads(base, base)
})
it('503 不回显内部信息，原入口只重试一次 GET', async () => {
  fetcher.mockResolvedValueOnce(failure(503, 'external_unavailable')).mockResolvedValueOnce(snapshot())
  const main = await open('en')
  expect(rows(main)).toHaveLength(0)
  safe(main)
  await click(region(main), /try again/i)
  reads(base, base)
  expect(rows(main)).toHaveLength(3)
})
it.each([
  ['缺行', [en, cn]],
  ['重复', [en, cn, cn]],
  ['非布尔', [en, { ...cn, enabled: 'false' }, tw]],
  ['未知状态', [en, cn, { ...tw, status: 'private-context-canary' }]],
  ['未知来源', [en, cn, { ...tw, sourceLocale: 'private-context-canary' }]],
] as const)('%s 不当成完整结果，不猜测或显示原始错误', async (_, input) => {
  fetcher.mockResolvedValueOnce(snapshot([...input]))
  const main = await open()
  expect(rows(main)).toHaveLength(0)
  button(region(main), /重试/)
  safe(main)
  reads(base)
})
