// @vitest-environment happy-dom
// ADM-PROD-PACK-PREVIEW · B6-15。真实会话、页面、AppShell 和客户端，只隔离 Next 上下文与 HTTP。
// #198 的 product.manage/read 权限、直接后继与品类投影由 b6-pinned-pack-upgrade-preview.test.ts 走真实数据库验收。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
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

const endpoint = '/api/merchant/industry-pack/upgrade-preview'
const fetcher = vi.fn<typeof fetch>()
const data = (pinned: unknown, candidates: unknown[] = [], hasMore = false) => Response.json({ pinned, candidates, hasMore })
const fail = (status: number, code: string) => Response.json({ error: code, detail: 'private-context-canary' }, { status })
let session: string
let root: Root
let container: HTMLDivElement

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const challenge = await startEmailLogin('pack-preview@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('未建立本机测试会话')
  session = signed.token
})
beforeEach(() => {
  jar.set(SESSION_COOKIE, session)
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
  jar.clear()
  vi.unstubAllGlobals()
})
afterAll(async () => {
  await endSession(session)
  vi.unstubAllEnvs()
})

async function mount(locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  // 实体页面落地前走原有的 /products 通配入口，避免只测独立组件。
  const file = join(dirname(fileURLToPath(import.meta.url)), '../src/app/products/page.tsx')
  const path = existsSync(file) ? '../src/app/products/page.tsx' : '../src/app/[...section]/page.tsx'
  const { default: page } = await import(path)
  const element: ReactElement<Parameters<typeof AppShell>[0]> = await page({ params: Promise.resolve({ section: ['products'] }) })
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/products')
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = container.querySelector('main#main')
  if (!main) throw new Error('Missing merchant main landmark')
  return main
}
function reads(n = 1) {
  expect(fetcher).toHaveBeenCalledTimes(n)
  for (const [input, init] of fetcher.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL(endpoint, location.href).href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
}

const pinned = { packCode: 'b6_preview_fixture', version: '1.0', status: 'RETIRED', publishedAt: '2025-01-01T00:00:00.000Z' }
const tie = '2026-05-01T08:09:10.456Z'
function candidate(version: string, publishedAt: string, addedCategoryCount: string, removedCategoryCount: string) {
  return { version, publishedAt, addedCategoryCount, removedCategoryCount }
}
// #198 发布时刻相同时按版本文本降序，不按 semver。大于安全整数的计数字符串不能先转 Number。
const ten = [
  candidate('3.9', tie, '9007199254740993', '41'),
  candidate('3.10', tie, '0', '9007199254740995'),
  ...Array.from({ length: 8 }, (_, i) => candidate('4.' + (9 - i), '2026-04-0' + (9 - i) + 'T00:00:00.000Z', '0', '0')),
]
const unpinned = /尚未锁定|未锁定行业包|no .*version is pinned|not pinned/i
const noSuccessors = /暂无.*候选|没有.*后继|no (?:published )?direct successors|no candidates/i
const more = /还有更多|more (?:candidates|are available)/i
const again = /重试|重新加载|try again|reload|retry/i
function button(main: Element, pattern: RegExp) {
  const control = Array.from(main.querySelectorAll('button')).find((b) => pattern.test(b.textContent ?? ''))
  if (!control) throw new Error('Missing button: ' + pattern)
  expect(control.disabled).toBe(false)
  expect(control.tabIndex).toBeGreaterThanOrEqual(0)
  return control
}
function readOnly(main: Element) {
  const scope = main.querySelector('[data-pack-preview-section]') ?? main
  expect(scope.innerHTML).not.toMatch(/private-context-canary|private\.example\.test|hidden-tenant/)
  expect(scope.querySelector('form,input,textarea,select,[download],[contenteditable=true],iframe')).toBeNull()
  for (const link of scope.querySelectorAll('a')) expect(link.getAttribute('href')).toBe('/login')
  for (const control of scope.querySelectorAll('button,[role="button"]')) {
    expect(control.textContent).toMatch(/刷新|重新加载|重试|refresh|reload|retry|try again/i)
  }
}
describe('ADM-PROD-PACK-PREVIEW · 产品入口只读行业包预览', () => {
  it('未登录由 requireSession 送回登录页，浏览器不读取候选', async () => {
    jar.delete(SESSION_COOKIE)
    await expect(mount()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([
    ['zh-CN', true, /已退役|已停用/, /新增品类/, /移除品类/],
    ['en', false, /retired/i, /categories added/i, /categories removed/i],
  ] as const)('%s：锁定文本和时间原样保留，按服务端原序列出十项，hasMore=%s 不等于分页', async (locale, hasMore, status, added, removed) => {
    fetcher.mockResolvedValueOnce(data(pinned, ten, hasMore))
    const main = await mount(locale)
    reads()
    readOnly(main)
    expect(main.textContent).toContain(pinned.packCode)
    expect(main.textContent).toMatch(/1\.0(?![.\d])/)
    expect(main.textContent).toMatch(status)
    expect(main.textContent).not.toMatch(unpinned)
    expect(main.textContent).not.toMatch(noSuccessors)
    expect(more.test(main.textContent ?? '')).toBe(hasMore)
    expect(main.querySelector('time[datetime="' + pinned.publishedAt + '"]')).toBeTruthy()
    const rows = Array.from(main.querySelectorAll('li')).filter((row) => row.querySelector('time'))
    expect(rows).toHaveLength(10)
    ten.forEach(({ version, publishedAt, addedCategoryCount, removedCategoryCount }, i) => {
      const row = rows[i]
      if (!row) throw new Error('missing candidate')
      expect(row.textContent).toContain(version)
      const time = row.querySelector('time')
      expect(time?.getAttribute('datetime')).toBe(publishedAt)
      expect(time?.textContent).toMatch(/\d/)
      expect(row.textContent).toMatch(added)
      expect(row.textContent).toMatch(removed)
      const labels = Array.from(row.querySelectorAll('*'))
        .filter((e) => !e.children.length)
        .map((e) => e.textContent?.trim())
      expect(labels).toContain(addedCategoryCount)
      expect(labels).toContain(removedCategoryCount)
      if (addedCategoryCount === removedCategoryCount) expect(labels.filter((label) => label === addedCategoryCount).length).toBeGreaterThanOrEqual(2)
    })
  })
  it('加载未完成不报空；未锁定不猜默认行业、版本或候选', async () => {
    let finish!: (response: Response) => void
    fetcher.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    const main = await mount('en')
    reads()
    expect(main.textContent).toMatch(/loading/i)
    expect(main.textContent).not.toMatch(unpinned)
    expect(main.textContent).not.toMatch(noSuccessors)
    await act(async () => finish(data(null)))
    expect(main.textContent).toMatch(unpinned)
    expect(main.textContent).not.toMatch(/loading|lighting|1\.0/i)
    expect(main.textContent).not.toMatch(noSuccessors)
    expect(main.querySelector('time')).toBeNull()
    readOnly(main)
    reads()
  })
  it.each([
    ['zh-CN', 'DRAFT', null, /草稿/],
    ['en', 'PUBLISHED', pinned.publishedAt, /published/i],
  ] as const)('%s：已锁定 %s 但无后继，不等同于未锁定', async (locale, status, publishedAt, expected) => {
    fetcher.mockResolvedValueOnce(data({ ...pinned, status, publishedAt }))
    const main = await mount(locale)
    reads()
    expect(main.textContent).toContain(pinned.packCode)
    expect(main.textContent).toMatch(expected)
    expect(main.textContent).toMatch(noSuccessors)
    expect(main.textContent).not.toMatch(unpinned)
    expect(main.textContent).not.toMatch(more)
    if (publishedAt === null) expect(main.querySelector('time')).toBeNull()
    else expect(main.querySelector('time')?.getAttribute('datetime')).toBe(publishedAt)
    readOnly(main)
  })
  it.each([
    [401, 'unauthenticated', /登录/],
    [403, 'forbidden', /权限|无权/],
  ] as const)('%i：刷新即清空，失权不显示已加载的锁定或候选', async (status, code, message) => {
    let finish!: (response: Response) => void
    fetcher.mockResolvedValueOnce(data(pinned, ten, true)).mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    const main = await mount()
    reads()
    expect(main.textContent).toContain(pinned.packCode)
    const control = button(main, /刷新/)
    control.focus()
    expect(document.activeElement).toBe(control)
    await act(async () => control.click())
    expect(main.innerHTML).not.toContain(pinned.packCode)
    expect(main.innerHTML).not.toContain('9007199254740993')
    await act(async () => finish(fail(status, code)))
    reads(2)
    expect(main.textContent).toMatch(message)
    expect(main.innerHTML).not.toContain(pinned.packCode)
    expect(main.querySelector('time')).toBeNull()
    expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
    expect(main.textContent).not.toMatch(unpinned)
    expect(main.textContent).not.toMatch(noSuccessors)
    readOnly(main)
  })
  it('503 不回显内部错误；用户明确重试才发第二次同源 GET', async () => {
    fetcher.mockResolvedValueOnce(fail(503, 'external_unavailable')).mockResolvedValueOnce(data(pinned))
    const main = await mount('en')
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(unpinned)
    await act(async () => button(main, again).click())
    reads(2)
    expect(main.textContent).toContain(pinned.packCode)
    readOnly(main)
  })
  it.each([
    ['未知状态', { ...pinned, status: 'hidden-tenant' }, []],
    ['无锁却给出候选', null, ten],
    ['超过十项', pinned, [...ten, candidate('5.7', tie, '2', '2')]],
    ['错误日期', pinned, [candidate('2.2', 'not-a-date', '1', '0')]],
    ['非字符串计数', pinned, [{ ...ten[0], removedCategoryCount: 1 }]],
    ['负数计数', pinned, [candidate('2.2', tie, '-3', '0')]],
  ] as const)('%s：不当作有效差异，允许重试', async (_, pin, candidates) => {
    fetcher.mockResolvedValueOnce(data(pin, [...candidates]))
    const main = await mount()
    reads()
    readOnly(main)
    expect(main.textContent).not.toMatch(unpinned)
    expect(main.textContent).not.toMatch(noSuccessors)
    expect(main.querySelector('time')).toBeNull()
    button(main, again)
  })
  it('离开时结束在途读取，不重复查询', async () => {
    fetcher.mockReturnValueOnce(new Promise<Response>(() => {}))
    await mount()
    reads()
    const [input, init] = fetcher.mock.calls[0] ?? []
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    expect(signal?.aborted).toBe(false)
    await act(async () => root.render(null))
    expect(signal?.aborted).toBe(true)
    reads()
  })
})
