// @vitest-environment happy-dom
// D43 / B3-04：真实设置页、登录守卫、原更新日志与 StrictMode 同树，只用 #176 的合成只读回包。
// 尺寸、服务端判定与派生记录是独立信息；没有图片、对象访问、上传或发布操作。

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

const endpoint = '/api/company/logo-preflight'
const assetId = 'b3040000-9000-4000-8000-000000000017'
const raster = { assetId, width: 300, height: 200, resolution: 'MEETS_MINIMUM', recordedVariants: { light: true, dark: false, favicon: true } }
const below = { ...raster, width: 299, height: 500, resolution: 'BELOW_MINIMUM', recordedVariants: { light: false, dark: true, favicon: false } }
const logoResult = (logo: unknown) => Response.json({ logo })
const failure = (status: number) =>
  Response.json(
    { code: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'external_unavailable', detail: 'private-error-detail' },
    { status },
  )
const labels = {
  'zh-CN': {
    toggle: /^品牌标志预检$/,
    retry: /^重试$/,
    width: /宽度/,
    height: /高度/,
    resolution: /像素判定|分辨率|像素要求/,
    light: /浅色/,
    dark: /深色/,
    favicon: /网站图标|站点图标/,
    yes: /^有记录$|^已记录$/,
    no: /^无记录$|^未记录$/,
    none: /未记录|未知|暂无/,
    empty: /未选|尚未选择|暂无品牌标志/,
    meets: /^(已)?(达到|满足)最低/,
    below: /低于最低|未达到最低/,
    unknown: /未知|无法判定/,
    na: /不适用/,
    loading: /加载|读取/,
    login: /登录/,
    forbidden: /权限|无权/,
    error: /暂时|无法|不可用|失败/,
  },
  en: {
    toggle: /^Logo preflight$/i,
    retry: /^Retry$/i,
    width: /width/i,
    height: /height/i,
    resolution: /resolution|pixel requirement/i,
    light: /light/i,
    dark: /dark/i,
    favicon: /favicon|site icon/i,
    yes: /^recorded$/i,
    no: /^not recorded$|^no record$/i,
    none: /unknown|not recorded|unavailable/i,
    empty: /no (brand )?logo (is )?selected/i,
    meets: /meets (the )?minimum/i,
    below: /below (the )?minimum/i,
    unknown: /unknown/i,
    na: /not applicable/i,
    loading: /loading|reading/i,
    login: /sign in|log in/i,
    forbidden: /permission|access denied/i,
    error: /temporarily|unavailable|unable|failed|cannot/i,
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
    expect([log, endpoint].map((path) => new URL(path, location.href).href)).toContain(url.href)
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function render(lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  network.mockResolvedValueOnce(Response.json({ locale, items: [] }))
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
function pending() {
  let finish!: (r: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}

function safe(main: Element) {
  expect(main.innerHTML).not.toContain(assetId)
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-error-detail|private-object|cdn\.example\.test|assetId|storageKey/i)
  expect(main.querySelector('form,select,textarea,input,img,video,source,picture,[download],iframe,object,embed,canvas')).toBeNull()
  for (const a of main.querySelectorAll('a')) expect(a.getAttribute('href')).toBe('/login')
  expect(main.textContent).not.toMatch(/已通过发布验收|已验证文件|已验证清晰度|ready to publish now|upload file|账单|费用|billing|payment/i)
}
function cleared(main: Element) {
  safe(main)
  expect(main.querySelector('dl dd')).toBeNull()
  expect(main.textContent).not.toMatch(/873|459|533|299|500|337|784/)
}
function controlState(main: Element, open: boolean) {
  const t = labels[locale]
  const el = control(main, t.toggle)
  expect(el.getAttribute('aria-expanded')).toBe(String(open))
  const id = el.getAttribute('aria-controls')
  if (id && open) expect(document.getElementById(id)).not.toBeNull()
}
function value(main: Element, label: RegExp) {
  const key = Array.from(main.querySelectorAll('dl dt')).find((el) => label.test(el.textContent ?? ''))
  const field = key?.nextElementSibling
  expect(field?.tagName).toBe('DD')
  return field?.textContent?.trim() ?? ''
}
function feedback(main: Element) {
  return Array.from(main.querySelectorAll('[role=status],[role=alert],[aria-live]'), (el) => el.textContent).join(' ')
}
function results(main: Element, width: number | null, height: number | null, grade: RegExp, variants: typeof raster.recordedVariants) {
  safe(main)
  const t = labels[locale]
  expect(main.querySelectorAll('dl dd')).toHaveLength(6)
  expect(value(main, t.width)).toMatch(width === null ? t.none : new RegExp('^' + width + '(?:\\s*(?:px|像素))?$', 'i'))
  expect(value(main, t.height)).toMatch(height === null ? t.none : new RegExp('^' + height + '(?:\\s*(?:px|像素))?$', 'i'))
  expect(value(main, t.resolution)).toMatch(grade)
  expect(value(main, t.light)).toMatch(variants.light ? t.yes : t.no)
  expect(value(main, t.dark)).toMatch(variants.dark ? t.yes : t.no)
  expect(value(main, t.favicon)).toMatch(variants.favicon ? t.yes : t.no)
}
async function show(main: Element, logo: unknown) {
  controlState(main, false)
  network.mockResolvedValueOnce(logoResult(logo))
  await click(main, labels[locale].toggle)
  controlState(main, true)
}
it('无会话时沿用服务端登录跳转，两个 GET 均不触发', async () => {
  readSession.mockResolvedValueOnce(null)
  await expect(render()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  calls()
})
it.each([
  ['zh-CN', 320],
  ['en', 1440],
] as const)('%s / %i：首屏仅日志，键盘可达按钮按需加载；最低像素与三项记录独立，收起撤下并重新读取', async (lang, width) => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 800 })
  const main = await render(lang)
  const t = labels[lang]
  calls(log)
  controlState(main, false)
  cleared(main)
  const finish = pending()
  await click(main, t.toggle)
  controlState(main, true)
  calls(log, endpoint)
  expect(feedback(main)).toMatch(t.loading)
  cleared(main)
  await finish(logoResult(raster))
  results(main, 300, 200, t.meets, raster.recordedVariants)
  await click(main, t.toggle)
  cleared(main)
  calls(log, endpoint)
  await show(main, below)
  results(main, 299, 500, t.below, below.recordedVariants)
  calls(log, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：标志未选不等于尺寸未知，不虚构派生记录', async (lang) => {
  const main = await render(lang)
  await show(main, null)
  cleared(main)
  expect(main.textContent).toMatch(labels[lang].empty)
  expect(main.querySelector('[role=alert]')).toBeNull()
  calls(log, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：宽高分别可能缺失，保留另一端原值；两端都未知也能读取三项记录', async (lang) => {
  const main = await render(lang)
  const t = labels[lang]
  for (const [width, height] of [
    [null, 533],
    [873, null],
    [null, null],
  ] as const) {
    const recordedVariants = { light: true, dark: false, favicon: false }
    await show(main, { ...raster, width, height, resolution: 'UNKNOWN', recordedVariants })
    results(main, width, height, t.unknown, recordedVariants)
    await click(main, t.toggle)
    cleared(main)
  }
  calls(log, endpoint, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：服务端判定不适用，即使记录了小尺寸也不改成未达标', async (lang) => {
  const main = await render(lang)
  const recordedVariants = { light: false, dark: false, favicon: true }
  await show(main, { ...raster, width: 99, height: 32, resolution: 'NOT_APPLICABLE', recordedVariants })
  results(main, 99, 32, labels[lang].na, recordedVariants)
  calls(log, endpoint)
})

it.each(['zh-CN', 'en'] as const)('%s：关闭时晚包不能回填，后来打开读取的请求优先，不复用上一次结果', async (lang) => {
  const t = labels[lang]
  const main = await render(lang)
  const old = pending()
  await click(main, t.toggle)
  await click(main, t.toggle)
  controlState(main, false)
  cleared(main)
  await show(main, below)
  await old(logoResult(raster))
  results(main, 299, 500, t.below, below.recordedVariants)
  calls(log, endpoint, endpoint)
})
it.each([
  ['zh-CN', 401],
  ['zh-CN', 403],
  ['en', 401],
  ['en', 403],
] as const)('%s %i：旧视图或迟到数据不能覆盖失权结果，只有未登录提供回登录入口', async (lang, status) => {
  const t = labels[lang]
  const main = await render(lang)
  await show(main, below)
  results(main, 299, 500, t.below, below.recordedVariants)
  await click(main, t.toggle)
  const old = pending()
  await click(main, t.toggle)
  cleared(main)
  await click(main, t.toggle)
  network.mockResolvedValueOnce(failure(status))
  await click(main, t.toggle)
  await old(logoResult(below))
  cleared(main)
  expect(feedback(main)).toMatch(status === 401 ? t.login : t.forbidden)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
  calls(log, endpoint, endpoint, endpoint)
})
it.each(['zh-CN', 'en'] as const)('%s：读取失败只在明确重试后再查询，连按不产生并发重复请求', async (lang) => {
  const t = labels[lang]
  const main = await render(lang)
  network.mockResolvedValueOnce(failure(503))
  await click(main, t.toggle)
  cleared(main)
  expect(feedback(main)).toMatch(t.error)
  expect(main.textContent).not.toMatch(t.empty)
  calls(log, endpoint)
  const finish = pending()
  await click(main, t.retry, true)
  expect(feedback(main)).toMatch(t.loading)
  calls(log, endpoint, endpoint)
  await finish(logoResult(raster))
  results(main, 300, 200, t.meets, raster.recordedVariants)
  calls(log, endpoint, endpoint)
})
it.each([
  ['网络断开', null],
  ['无 logo', {}],
  ['非素材标识', { logo: { ...raster, assetId: 'private-object' } }],
  ['非整数宽度', { logo: { ...raster, width: 300.5 } }],
  ['非数字高度', { logo: { ...raster, height: '200' } }],
  ['缺少尺寸', { logo: { ...raster, width: undefined } }],
  ['未知等级', { logo: { ...raster, resolution: 'APPROVED' } }],
  ['缺少网站图标记录', { logo: { ...raster, recordedVariants: { light: true, dark: false } } }],
  ['记录并非布尔值', { logo: { ...raster, recordedVariants: { light: true, dark: 'false', favicon: true } } }],
  ['额外对象地址', { logo: { ...raster, url: 'https://cdn.example.test/private-object' } }],
] as const)('%s：不拼凑半条结果或假装未选，不显示诊断详情，不自动重发', async (_, data) => {
  const main = await render()
  const t = labels[locale]
  if (data === null) network.mockRejectedValueOnce(new Error('private-error-detail'))
  else network.mockResolvedValueOnce(Response.json(data))
  await click(main, t.toggle)
  cleared(main)
  expect(feedback(main)).toMatch(t.error)
  expect(main.textContent).not.toMatch(t.empty)
  calls(log, endpoint)
})
it.each(['成员', '企业', '语言'])('同一路由切换%s立即撤下数据并复位；旧请求晚到不重开，不隐式查询标志', async (kind) => {
  const main = await render()
  await show(main, below)
  results(main, 299, 500, labels[locale].below, below.recordedVariants)
  if (kind === '成员') readSession.mockResolvedValue({ ...session, userId: 'fixture-member-2' })
  if (kind === '企业') readSession.mockResolvedValue({ ...session, tenantId: 'fixture-team-2' })
  const next = await render(kind === '语言' ? 'en' : 'zh-CN')
  cleared(next)
  controlState(next, false)
  calls(log, endpoint, log)
  const old = pending()
  await click(next, labels[locale].toggle)
  readSession.mockResolvedValue(session)
  const back = await render()
  await old(logoResult(below))
  cleared(back)
  controlState(back, false)
  calls(log, endpoint, log, endpoint, log)
})
