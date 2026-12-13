// @vitest-environment happy-dom
// B6-07 / D09：真实两处桌面工作台 → 原 D53，M11 原路保留。只检查导航，不触发创建。
// 真实链接解析后把参数传给同一服务器页；网络仅允许 #198 原有预览的离线应答。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import MobileProductsPage from '@/app/mobile/products/page'
import ProductsCatalogPage from '@/app/products/catalog/page'
import NewCustomAttributePage from '@/app/products/custom-attributes/new/page'
import ProductsPage from '@/app/products/page'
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

// 保留 Next Link 的真实锚点与 href 生成，只观测其预取设置；普通原生链接无需标记。
vi.mock('next/link', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/link')>()
  return {
    ...original,
    default: (props: ComponentProps<typeof original.default>) => {
      const observed = { ...props, 'data-observed-prefetch': props.prefetch === false ? 'off' : 'default' }
      return h(original.default, observed)
    },
  }
})
const products = '/products'
const catalog = '/products/catalog'
const mobile = '/mobile/products'
const create = '/products/custom-attributes/new'
const packPath = '/api/merchant/industry-pack/upgrade-preview'
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue({ tenantId: 'fixture-tenant', userId: 'fixture-user' })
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
  vi.unstubAllGlobals()
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    expect(new URL(req?.url ?? String(input), location.href).href).toBe(new URL(packPath, location.href).href)
    expect(init?.method ?? req?.method ?? 'GET').toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
  }
})
type Route = typeof products | typeof catalog | typeof mobile | typeof create
type Query = Record<string, string | string[]>
async function view(path: Route, query: Query = {}) {
  const params = { searchParams: Promise.resolve(query) }
  const page: ReactElement<Parameters<typeof AppShell>[0]> =
    path === products
      ? await ProductsPage()
      : path === catalog
        ? await ProductsCatalogPage(params)
        : path === mobile
          ? await MobileProductsPage(params)
          : await Reflect.apply(NewCustomAttributePage, undefined, [params])
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path === create ? create : products)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing product route')
  return main
}
function focusable(link: HTMLAnchorElement, noPrefetch: boolean) {
  expect(link.tabIndex).toBeGreaterThanOrEqual(0)
  expect(link.closest('[hidden],[inert],[aria-hidden=true]')).toBeNull()
  expect(link.getAttribute('aria-disabled')).not.toBe('true')
  if (noPrefetch) expect(link.getAttribute('data-observed-prefetch')).not.toBe('default')
  link.focus()
  expect(document.activeElement).toBe(link)
}
function attributesLabel() {
  return locale === 'en' ? /(?:add|new|create) (?:a )?custom attribute/i : /(?:新增|新建|创建|添加)自定义属性/
}
async function destination(query: Query, backTo: string) {
  const main = await view(create, query)
  expect(main.querySelector('h1')?.textContent).toMatch(attributesLabel())
  const links = Array.from(main.querySelectorAll('a'))
  expect(links.map((link) => link.getAttribute('href'))).toEqual([backTo])
  const back = links[0]
  if (!back) throw Error('Missing return navigation')
  expect(back.textContent).toMatch(locale === 'en' ? /back|return/i : /返回/)
  focusable(back, backTo !== mobile)
  expect(main.querySelector<HTMLInputElement>('#key')?.value).toBe('')
  expect(main.querySelector<HTMLSelectElement>('#riskLevel')?.value).toBe('MEDIUM')
  const confirm = Array.from(main.querySelectorAll('button')).find((b) => /确认创建|confirm creation/i.test(b.textContent ?? ''))
  expect(confirm?.disabled).toBe(true)
}
async function desktop(path: typeof products | typeof catalog, state?: string) {
  if (path === products) network.mockResolvedValueOnce(Response.json({ pinned: null, candidates: [], hasMore: false }))
  const main = await view(path, state ? { state } : {})
  const workbench = main.querySelector('[data-catalog-page="products-workbench"]')
  expect(workbench?.getAttribute('data-catalog-state')).toBe(state ?? 'empty')
  const header = workbench?.querySelector('header')
  expect(header?.querySelector('h1')).not.toBeNull()
  expect(header?.textContent).toMatch(locale === 'en' ? /batch import/i : /批量导入/)
  expect(header?.textContent).toMatch(locale === 'en' ? /new product/i : /新建产品/)
  expect(Boolean(main.querySelector('[data-pack-preview-section]'))).toBe(path === products)
  expect(network).toHaveBeenCalledTimes(path === products ? 1 : 0)
  const entries = Array.from(main.querySelectorAll('a')).filter((a) => a.pathname === create)
  expect(entries, 'One desktop entry to the existing custom attribute page').toHaveLength(1)
  const link = entries[0]
  if (!link) throw Error('Missing custom attribute link')
  expect(header?.contains(link)).toBe(true)
  expect(link.textContent).toMatch(attributesLabel())
  focusable(link, true)
  expect(link.origin).toBe(location.origin)
  expect(link.hash).toBe('')
  const params = Array.from(new URL(link.href).searchParams.entries())
  expect(params).toHaveLength(1)
  const pair = params[0]
  if (!pair) throw Error('Missing source marker')
  const [key, value] = pair
  expect(value).toMatch(/^[a-zA-Z0-9_-]+$/)
  return { key, value }
}
it.each([products, catalog, create] as const)('%s：未登录不挂载工作台或新建页', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(view(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
for (const lang of ['zh-CN', 'en'] as const) {
  it.each([products, catalog] as const)(lang + ' %s：跟随导航，固定返回来源、无附加请求', async (path) => {
    locale = lang
    const { key, value } = await desktop(path)
    await destination({ [key]: value }, path)
    expect(network).toHaveBeenCalledTimes(path === products ? 1 : 0)
  })
  it.each(['loading', 'error'])(lang + '：目录 %s 状态仍可进入，返回不携带展示参数', async (state) => {
    locale = lang
    const { key, value } = await desktop(catalog, state)
    await destination({ [key]: value }, catalog)
    expect(network).not.toHaveBeenCalled()
  })
  it(lang + '：重名或非枚举来源不透传，不复用上一次来源', async () => {
    locale = lang
    const { key, value } = await desktop(catalog)
    await destination({ [key]: value }, catalog)
    for (const other of [[value, value], 'unknown-section', products, '']) await destination({ [key]: other }, mobile)
    expect(network).not.toHaveBeenCalled()
  })
  it(lang + '：原 M11 入口不传参，新建页默认返回产品移动版', async () => {
    locale = lang
    const main = await view(mobile)
    const entry = main.querySelector<HTMLAnchorElement>('a[href="' + create + '"]')
    if (!entry) throw Error('Missing original M11 link')
    expect(entry.textContent).toMatch(attributesLabel())
    focusable(entry, false)
    await destination({}, mobile)
    expect(network).not.toHaveBeenCalled()
  })
}
