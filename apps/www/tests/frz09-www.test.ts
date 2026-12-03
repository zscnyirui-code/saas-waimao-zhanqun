// FRZ-09 验收：平台官网 apps/www 能启动（健康检查）并支持中英文切换。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

beforeEach(() => {
  jar.reset()
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('FRZ-09 www 健康检查 GET /api/health', () => {
  it('FRZ-09 返回 200 与 { ok: true, app: "www" }，不带多余字段', async () => {
    const { GET } = await import('../src/app/api/health/route.ts')
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/)
    expect(await res.json()).toEqual({ ok: true, app: 'www' })
  })

  it('FRZ-09 响应不可缓存（cache-control 含 no-store）', async () => {
    const { GET } = await import('../src/app/api/health/route.ts')
    const res = await GET()
    expect(res.headers.get('cache-control') ?? '').toMatch(/no-store/)
  })

  it('FRZ-09 不依赖数据库：没有任何数据库环境变量、在生产档位下也返回 200', async () => {
    vi.stubEnv('DATABASE_URL', undefined)
    vi.stubEnv('APP_PROFILE', 'production')
    vi.resetModules()
    const { GET } = await import('../src/app/api/health/route.ts')
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, app: 'www' })
  })
})

describe('FRZ-09 www 中英文切换', () => {
  it('FRZ-09 www 的语言 Cookie 名为 www_locale（不与后台的 locale、运营台的 ops_locale 共用）', async () => {
    const { LOCALE_COOKIE } = await import('../src/i18n/request.ts')
    expect(LOCALE_COOKIE).toBe('www_locale')
  })

  it.each(['zh-CN', 'en'])('FRZ-09 选择 %s：写入 www_locale Cookie（httpOnly、lax、path=/），不写其他 Cookie', async (locale) => {
    const { setLocale } = await import('../src/app/actions.ts')
    const fd = new FormData()
    fd.set('locale', locale)
    await setLocale(fd)
    expect(jar.writes).toHaveLength(1)
    expect(jar.writes[0]).toMatchObject({ name: 'www_locale', value: locale, options: { httpOnly: true, sameSite: 'lax', path: '/' } })
    expect(jar.values.has('locale')).toBe(false)
  })

  it.each(['fr', 'vi', '', 'zh', 'EN', '<script>'])('FRZ-09 非法或未开放的语言 %j 不写 Cookie', async (locale) => {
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
