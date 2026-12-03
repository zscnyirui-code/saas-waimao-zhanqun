// FRZ-09 验收：后台信息架构（共用规范 5.4）、中英文切换（setLocale）、三个应用的语言 Cookie 互不重名。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_NAV, MOBILE_NAV, type NavItem } from '../src/components/nav.ts'

type CookieOptions = Record<string, unknown>

const jar = vi.hoisted(() => {
  const values = new Map<string, string>()
  const writes: { name: string; value: string; options: CookieOptions }[] = []
  const store = {
    get(name: string) {
      const value = values.get(name)
      return value === undefined ? undefined : { name, value }
    },
    getAll() {
      return [...values.entries()].map(([name, value]) => ({ name, value }))
    },
    has(name: string) {
      return values.has(name)
    },
    set(a: string | ({ name: string; value: string } & CookieOptions), b?: string, c?: CookieOptions) {
      if (typeof a === 'string') {
        writes.push({ name: a, value: b ?? '', options: { ...(c ?? {}) } })
        values.set(a, b ?? '')
      } else {
        const { name, value, ...rest } = a
        writes.push({ name, value, options: rest })
        values.set(name, value)
      }
      return store
    },
    delete(a: string | { name: string }) {
      values.delete(typeof a === 'string' ? a : a.name)
      return store
    },
  }
  const reset = () => {
    values.clear()
    writes.length = 0
  }
  return { values, writes, store, reset }
})

vi.mock('next/headers', () => ({ cookies: async () => jar.store, headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), refresh: vi.fn(), updateTag: vi.fn() }))
vi.mock('next-intl/server', () => ({ getRequestConfig: (fn: unknown) => fn }))

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')

const flatten = (items: readonly NavItem[]): NavItem[] => items.flatMap((i) => [i, ...(i.children ?? [])])

beforeEach(() => {
  jar.reset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('FRZ-09 后台信息架构（共用规范 5.4）', () => {
  it('FRZ-09 桌面端左侧导航恰好 14 个一级入口，顺序与规范一致', () => {
    expect(DESKTOP_NAV.map((i) => i.key)).toEqual([
      'home',
      'inquiries',
      'liveChat',
      'customers',
      'quotes',
      'site',
      'products',
      'facts',
      'assets',
      'marketing',
      'automation',
      'analytics',
      'wallet',
      'settings',
    ])
  })

  it('FRZ-09 网站下有页面、主题、域名、发布记录；营销下有账号、计划、帖子、授权', () => {
    const site = DESKTOP_NAV.find((i) => i.key === 'site')
    const marketing = DESKTOP_NAV.find((i) => i.key === 'marketing')
    expect(site?.children?.map((c) => c.key)).toEqual(['sitePages', 'siteTheme', 'siteDomains', 'siteReleases'])
    expect(marketing?.children?.map((c) => c.key)).toEqual(['marketingAccounts', 'marketingPlans', 'marketingPosts', 'marketingGrants'])
    for (const parent of [site, marketing]) {
      for (const child of parent?.children ?? []) expect(child.href.startsWith(`${parent?.href}/`), `${child.key} 应位于 ${parent?.href} 之下`).toBe(true)
    }
  })

  it('FRZ-09 手机端底部恰好 5 个入口：首页、询盘、网站、营销、更多', () => {
    expect(MOBILE_NAV.map((i) => i.key)).toEqual(['home', 'inquiries', 'site', 'marketing', 'more'])
  })

  it('FRZ-09 首页入口指向 /', () => {
    expect(DESKTOP_NAV[0]?.href).toBe('/')
    expect(MOBILE_NAV[0]?.href).toBe('/')
  })

  it('FRZ-09 所有 href 以 / 开头、不是外链，且在各自导航里互不重复', () => {
    for (const list of [flatten(DESKTOP_NAV), flatten(MOBILE_NAV)]) {
      const hrefs = list.map((i) => i.href)
      for (const h of hrefs) {
        expect(h.startsWith('/'), h).toBe(true)
        expect(h.startsWith('//'), h).toBe(false)
      }
      expect(new Set(hrefs).size).toBe(hrefs.length)
      const keys = list.map((i) => i.key)
      expect(new Set(keys).size).toBe(keys.length)
    }
  })

  it('FRZ-09 手机端与桌面端同名入口指向同一地址', () => {
    const desktop = new Map(flatten(DESKTOP_NAV).map((i) => [i.key, i.href]))
    for (const m of MOBILE_NAV) if (desktop.has(m.key)) expect(m.href, m.key).toBe(desktop.get(m.key))
  })

  it('FRZ-09 所有导航 key（含子项）在中文和英文文案里都有非空文案，英文不含中文', () => {
    const keys = [...new Set([...flatten(DESKTOP_NAV), ...flatten(MOBILE_NAV)].map((i) => i.key))]
    for (const locale of ['zh-CN', 'en'] as const) {
      const navMessages = MESSAGES[locale].nav as Record<string, unknown>
      for (const key of keys) {
        const text = navMessages[key]
        expect(typeof text, `${locale} nav.${key}`).toBe('string')
        expect(String(text).trim(), `${locale} nav.${key}`).not.toBe('')
      }
    }
    const enNav = MESSAGES.en.nav as Record<string, string>
    for (const key of keys) expect(enNav[key], `en nav.${key}`).not.toMatch(/[㐀-鿿]/)
    const zhNav = MESSAGES['zh-CN'].nav as Record<string, string>
    for (const key of keys) expect(zhNav[key], `zh-CN nav.${key} 应与英文不同（已翻译）`).not.toBe(enNav[key])
  })
})

describe('FRZ-09 后台中英文切换 setLocale', () => {
  it('FRZ-09 后台语言 Cookie 名为 locale', async () => {
    const { LOCALE_COOKIE } = await import('../src/i18n/request.ts')
    expect(LOCALE_COOKIE).toBe('locale')
  })

  it.each(['zh-CN', 'en'])('FRZ-09 选择 %s：写入 locale Cookie（httpOnly、lax、path=/）', async (locale) => {
    const { setLocale } = await import('../src/app/actions.ts')
    const fd = new FormData()
    fd.set('locale', locale)
    await setLocale(fd)
    expect(jar.writes).toHaveLength(1)
    expect(jar.writes[0]).toMatchObject({ name: 'locale', value: locale, options: { httpOnly: true, sameSite: 'lax', path: '/' } })
  })

  it.each(['fr', 'vi', '', 'zh', 'EN', '<script>', 'zh-CN; path=/admin'])('FRZ-09 非法或未开放的语言 %j 不写 Cookie', async (locale) => {
    const { setLocale } = await import('../src/app/actions.ts')
    const fd = new FormData()
    fd.set('locale', locale)
    await setLocale(fd)
    expect(jar.writes).toEqual([])
  })

  it('FRZ-09 表单没有 locale 字段时不写 Cookie', async () => {
    const { setLocale } = await import('../src/app/actions.ts')
    await setLocale(new FormData())
    expect(jar.writes).toEqual([])
  })
})

describe('FRZ-09 三个 Next 应用的语言 Cookie 互不重名', () => {
  // 本机三个应用同在 localhost 不同端口时 Cookie 按主机名共用，名字必须不同。
  // 这里读源码里的常量（各应用自己的测试另外按模块导入断言具体值）。
  const readCookieName = (app: string) => {
    const src = readFileSync(resolve(repoRoot, 'apps', app, 'src/i18n/request.ts'), 'utf8')
    const m = src.match(/export\s+const\s+LOCALE_COOKIE\s*=\s*['"]([^'"]+)['"]/)
    expect(m, `apps/${app}/src/i18n/request.ts 应导出字面量 LOCALE_COOKIE`).not.toBeNull()
    return m?.[1] ?? ''
  }

  it('FRZ-09 admin=locale、www=www_locale、ops=ops_locale，三者两两不同', () => {
    const names = { admin: readCookieName('admin'), www: readCookieName('www'), ops: readCookieName('ops') }
    expect(names).toEqual({ admin: 'locale', www: 'www_locale', ops: 'ops_locale' })
    expect(new Set(Object.values(names)).size).toBe(3)
  })

  it('FRZ-09 后台会话 Cookie 与任何应用的语言 Cookie 不重名', async () => {
    vi.resetModules()
    const { SESSION_COOKIE, CHALLENGE_COOKIE } = await import('../src/server/auth.ts')
    const localeNames = ['admin', 'www', 'ops'].map(readCookieName)
    for (const n of localeNames) {
      expect(n).not.toBe(SESSION_COOKIE)
      expect(n).not.toBe(CHALLENGE_COOKIE)
    }
  })
})
