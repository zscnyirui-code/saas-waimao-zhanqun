// @vitest-environment happy-dom
// ADM-FACT-PENDING-SYNC · B3-01，真实 /facts 页面、外壳及双语客户端。
// 隔离登录上下文与网络；#222 的查询、双重读权限和跨租户保障由 b3-pending-sync-pages.test.ts 在数据库验收。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const endpoint = '/api/company/pending-sync-pages'
const cursor = '50000000-0000-4000-8000-000000000050'
const row = {
  pageId: '50000000-0000-4000-8000-000000000051',
  siteId: '66000000-0000-4000-8000-000000000001',
  route: '/catalog/brass-and-glass',
  draftVersion: 27,
}
const network = vi.fn<typeof fetch>()
const batch = (pages: (typeof row)[], nextCursor: string | null = null) => Response.json({ pages, nextCursor })
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-server-context' }, { status })

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  requireSession.mockReset().mockResolvedValue({ tenantId: 'synthetic-tenant', userId: 'synthetic-user' })
  network.mockReset().mockRejectedValue(new Error('unexpected request'))
  vi.stubGlobal('fetch', network)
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

async function mount(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  // 开发前 /facts 由现有通配页承接。新增实体页面后必须实际走实体入口。
  const file = join(dirname(fileURLToPath(import.meta.url)), '../src/app/facts/page.tsx')
  const path = existsSync(file) ? '../src/app/facts/page.tsx' : '../src/app/[...section]/page.tsx'
  const { default: page } = await import(path)
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await page({ params: Promise.resolve({ section: ['facts'] }) })
  expect(requireSession).toHaveBeenCalled()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/facts')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing merchant main landmark')
  return main
}
function expectRead(index: number, suffix = '') {
  const call = network.mock.calls[index]
  if (!call) throw new Error(`Missing GET ${endpoint}${suffix}`)
  const [input, init] = call
  const req = input instanceof Request ? input : null
  const url = new URL(req?.url ?? String(input), location.href)
  expect(url.href).toBe(new URL(endpoint + suffix, location.href).href)
  expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
  expect(init?.body ?? req?.body ?? null).toBeNull()
  expect(init?.credentials ?? req?.credentials).not.toBe('omit')
}
function button(main: Element, text: RegExp) {
  const b = Array.from(main.querySelectorAll('button')).find((el) => text.test(el.textContent ?? ''))
  if (!b) throw new Error(`Missing button: ${text}`)
  expect(b.disabled).toBe(false)
  expect(b.tabIndex).toBeGreaterThanOrEqual(0)
  return b
}
function expectReadOnly(main: Element) {
  expect(main.textContent).not.toMatch(/private-server-context|synthetic-tenant|synthetic-user|unknown-field-canary/)
  for (const id of [cursor, row.pageId, row.siteId]) expect(main.textContent).not.toContain(id)
  expect(main.querySelector('form, input, textarea, select, [contenteditable=true]')).toBeNull()
  for (const action of main.querySelectorAll('button, a, [role=button]')) {
    expect(`${action.textContent} ${action.getAttribute('aria-label') ?? ''}`).not.toMatch(/发布|重绑|立即同步|publish|rebind|sync now/i)
  }
}

describe('ADM-FACT-PENDING-SYNC · 只读草稿清单', () => {
  it('受登录守卫保护；会话失效时不发查询', async () => {
    requireSession.mockRejectedValueOnce(new Error('login required'))
    await expect(mount()).rejects.toThrow('login required')
    expect(network).not.toHaveBeenCalled()
  })
  it('加载未完成时有提示，不把等待当成空清单', async () => {
    let finish!: (response: Response) => void
    network.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    const main = await mount('en')
    expectRead(0)
    expect(main.textContent).toMatch(/loading|checking/i)
    expect(main.textContent).not.toMatch(/no (?:pending|pages|drafts)/i)
    await act(async () => finish(batch([])))
    expect(main.textContent).not.toMatch(/loading|checking/i)
    expect(main.textContent).toMatch(/no (?:pending|pages|drafts)|nothing to|all .*up to date/i)
    expect(network).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['zh-CN', /继续检查/, /草稿/, /暂无|没有.*待同步/],
    ['en', /Check more/i, /draft/i, /no (?:pending|pages|drafts)|nothing to|all .*up to date/i],
  ] as const)('%s：空扫描窗口按 after 继续，路径为纯文本，显示版本而不是内部 ID', async (lang, more, draft, empty) => {
    network.mockResolvedValueOnce(batch([], cursor)).mockResolvedValueOnce(batch([row]))
    const main = await mount(lang)
    expectRead(0)
    expect(network).toHaveBeenCalledTimes(1)
    expect(main.textContent).not.toMatch(empty)
    expectReadOnly(main)
    const next = button(main, more)
    next.focus()
    expect(document.activeElement).toBe(next)
    await act(async () => next.click())
    expectRead(1, `?after=${cursor}`)
    expect(network).toHaveBeenCalledTimes(2)
    expect(main.textContent).toContain(row.route)
    expect(main.textContent).toMatch(draft)
    expect(main.textContent).toContain('27')
    expect(main.textContent).not.toMatch(more)
    for (const a of main.querySelectorAll('a')) expect(a.textContent).not.toContain(row.route)
    expectReadOnly(main)
  })
  it('首批命中后尾批为空，保留前批草稿且不报告无结果', async () => {
    const first = { ...row, pageId: '50000000-0000-4000-8000-000000000001' }
    network.mockResolvedValueOnce(batch([first], cursor)).mockResolvedValueOnce(batch([]))
    const main = await mount()
    expect(main.textContent).toContain(row.route)
    await act(async () => button(main, /继续检查/).click())
    expectRead(1, `?after=${cursor}`)
    expect(main.textContent).toContain(row.route)
    expect(main.textContent).not.toMatch(/暂无|没有.*待同步|继续检查/)
    expect(network).toHaveBeenCalledTimes(2)
    expectReadOnly(main)
  })
  it.each([
    [401, 'unauthenticated', /登录/],
    [403, 'forbidden', /权限|无权/],
  ] as const)('%i 不能伪装成空结果或透传服务端详情', async (status, code, message) => {
    network.mockResolvedValueOnce(failure(status, code))
    const main = await mount()
    expectRead(0)
    expect(main.textContent).toMatch(message)
    expect(main.textContent).not.toMatch(/暂无|没有.*待同步|继续检查/)
    expectReadOnly(main)
    expect(network).toHaveBeenCalledTimes(1)
  })
  it('翻页失去权限时不再展示已加载的草稿或内部上下文', async () => {
    const first = { ...row, pageId: '50000000-0000-4000-8000-000000000001' }
    network.mockResolvedValueOnce(batch([first], cursor)).mockResolvedValueOnce(failure(403, 'forbidden'))
    const main = await mount('en')
    expect(main.textContent).toContain(row.route)
    await act(async () => button(main, /Check more/i).click())
    expectRead(1, `?after=${cursor}`)
    expect(main.textContent).toMatch(/permission|access|not allowed/i)
    expect(main.textContent).not.toContain(row.route)
    expectReadOnly(main)
    expect(network).toHaveBeenCalledTimes(2)
  })
  it('503 提供英文重试，点击才重新读取，不写入或展示服务端详情', async () => {
    network.mockResolvedValueOnce(failure(503, 'external_unavailable')).mockResolvedValueOnce(batch([row]))
    const main = await mount('en')
    expectReadOnly(main)
    expect(network).toHaveBeenCalledTimes(1)
    await act(async () => button(main, /Reload/i).click())
    expectRead(0)
    expectRead(1)
    expect(network).toHaveBeenCalledTimes(2)
    expect(main.textContent).toContain(row.route)
    expectReadOnly(main)
  })
  it('意外响应结构不当作成功，也不把内部内容渲染为页面', async () => {
    network.mockResolvedValueOnce(Response.json({ pages: { ...row, detail: 'unknown-field-canary' }, nextCursor: null }))
    const main = await mount()
    expectRead(0)
    expect(main.textContent).not.toContain(row.route)
    expect(main.textContent).not.toMatch(/暂无|没有.*待同步/)
    expectReadOnly(main)
    button(main, /重新加载/)
  })
})
