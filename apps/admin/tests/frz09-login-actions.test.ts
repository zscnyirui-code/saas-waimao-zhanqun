// FRZ-09 验收：后台登录页的 Server Actions（app/login/actions.ts）与会话守卫（server/session.ts）。
// next/headers 用内存 Cookie 罐替身，next/navigation 的 redirect 按 Next 真实行为抛出。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type CookieOptions = Record<string, unknown>
interface CookieWrite {
  name: string
  value: string
  options: CookieOptions
}

const jar = vi.hoisted(() => {
  const values = new Map<string, string>()
  const writes: CookieWrite[] = []
  const deletes: string[] = []
  const isExpiring = (value: string, options: CookieOptions) => {
    if (value === '') return true
    if (typeof options.maxAge === 'number' && options.maxAge <= 0) return true
    const exp = options.expires
    if (exp instanceof Date && exp.getTime() <= Date.now()) return true
    if (typeof exp === 'number' && exp <= Date.now()) return true
    return false
  }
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
      let name: string
      let value: string
      let options: CookieOptions
      if (typeof a === 'string') {
        name = a
        value = b ?? ''
        options = { ...(c ?? {}) }
      } else {
        const { name: n, value: v, ...rest } = a
        name = n
        value = v
        options = rest
      }
      writes.push({ name, value, options })
      if (isExpiring(value, options)) values.delete(name)
      else values.set(name, value)
      return store
    },
    delete(a: string | { name: string }) {
      const name = typeof a === 'string' ? a : a.name
      deletes.push(name)
      values.delete(name)
      return store
    },
  }
  const reset = () => {
    values.clear()
    writes.length = 0
    deletes.length = 0
  }
  /** 这个 Cookie 被写过“有效值”的记录（排除删除式的写入） */
  const liveWrites = (name: string) => writes.filter((w) => w.name === name && !isExpiring(w.value, w.options))
  /** 这个 Cookie 被删除过（delete 或写入过期值） */
  const wasCleared = (name: string) => deletes.includes(name) || writes.some((w) => w.name === name && isExpiring(w.value, w.options))
  return { values, writes, deletes, store, reset, liveWrites, wasCleared }
})

const nav = vi.hoisted(() => {
  class RedirectSignal extends Error {
    readonly url: string
    readonly digest: string
    constructor(url: string) {
      super(`NEXT_REDIRECT ${url}`)
      this.url = url
      this.digest = `NEXT_REDIRECT;replace;${url};307;`
    }
  }
  const redirect = vi.fn((url: string) => {
    throw new RedirectSignal(url)
  })
  return { RedirectSignal, redirect }
})

vi.mock('next/headers', () => ({
  cookies: async () => jar.store,
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ redirect: nav.redirect, permanentRedirect: nav.redirect }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), refresh: vi.fn(), updateTag: vi.fn() }))

type AuthModule = typeof import('../src/server/auth.ts')
type ActionsModule = typeof import('../src/app/login/actions.ts')
type SessionModule = typeof import('../src/server/session.ts')
type StateModule = typeof import('../src/app/login/state.ts')

let auth: AuthModule
let actions: ActionsModule
let session: SessionModule
let state: StateModule

let seq = 0
const uniqueEmail = (label: string) => `frz09-act-${label}-${Date.now()}-${++seq}@example.com`
const wrongCodeFor = (code: string) => String((Number(code) + 1) % 1000000).padStart(6, '0')

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

async function load(profile?: string) {
  vi.resetModules()
  vi.stubEnv('APP_PROFILE', profile)
  auth = await import('../src/server/auth.ts')
  actions = await import('../src/app/login/actions.ts')
  session = await import('../src/server/session.ts')
  state = await import('../src/app/login/state.ts')
}

/** 断言 promise 以 redirect(url) 结束 */
async function expectRedirect(promise: Promise<unknown>, url: string) {
  let caught: unknown
  try {
    await promise
  } catch (e) {
    caught = e
  }
  expect(caught, `应当 redirect('${url}')`).toBeInstanceOf(nav.RedirectSignal)
  expect((caught as InstanceType<typeof nav.RedirectSignal>).url).toBe(url)
}

/** 走完整登录：requestCode → verifyCode，返回会话 token */
async function signInThroughActions(email: string): Promise<string> {
  const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email }))
  expect(step.step).toBe('code')
  await expectRedirect(actions.verifyCode(step, form({ code: step.devCode ?? '' })), '/')
  const token = jar.values.get(auth.SESSION_COOKIE)
  expect(token, '登录成功后应写入会话 Cookie').toBeTruthy()
  return token ?? ''
}

beforeEach(async () => {
  jar.reset()
  nav.redirect.mockClear()
  vi.stubEnv('NODE_ENV', 'test')
  await load(undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('FRZ-09 登录状态', () => {
  it('FRZ-09 INITIAL_LOGIN_STATE 为 { step: "email" }', () => {
    expect(state.INITIAL_LOGIN_STATE).toEqual({ step: 'email' })
  })
})

describe('FRZ-09 requestCode', () => {
  it('FRZ-09 合法邮箱：进入验证码步骤，回显邮箱与开发验证码，challengeId 写入 httpOnly Cookie', async () => {
    const email = uniqueEmail('req')
    const next = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email }))
    expect(next.step).toBe('code')
    expect(next.email).toBe(email)
    expect(next.devCode).toMatch(/^\d{6}$/)
    expect(next.error).toBeUndefined()

    const writes = jar.liveWrites(auth.CHALLENGE_COOKIE)
    expect(writes).toHaveLength(1)
    const [w] = writes
    expect(w?.value.length).toBeGreaterThan(0)
    expect(w?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' })
    // 发码这一步不能顺手建会话
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toEqual([])
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('FRZ-09 写进 Cookie 的 challengeId 能配合开发验证码在服务端完成登录（Cookie 里是真的 challenge）', async () => {
    const next = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('cid') }))
    const challengeId = jar.values.get(auth.CHALLENGE_COOKIE) ?? ''
    const s = await auth.completeEmailLogin(challengeId, next.devCode ?? '')
    expect(s).not.toBeNull()
  })

  it.each(['', 'not-an-email', 'a@'])('FRZ-09 非法邮箱 %j 返回 invalidEmail，不写任何 Cookie', async (email) => {
    const next = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email }))
    expect(next).toMatchObject({ step: 'email', error: 'invalidEmail' })
    expect(next.devCode).toBeUndefined()
    expect(jar.writes).toEqual([])
  })

  it('FRZ-09 表单缺 email 字段返回 invalidEmail', async () => {
    const next = await actions.requestCode(state.INITIAL_LOGIN_STATE, new FormData())
    expect(next).toMatchObject({ step: 'email', error: 'invalidEmail' })
    expect(jar.writes).toEqual([])
  })

  it.each(['staging', 'production'])('FRZ-09 %s 档位返回 unavailable，不返回验证码，也不写任何 Cookie', async (profile) => {
    await load(profile)
    const next = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('prod') }))
    expect(next).toMatchObject({ step: 'email', error: 'unavailable' })
    expect(next.devCode).toBeUndefined()
    expect(jar.writes).toEqual([])
    expect(jar.values.size).toBe(0)
  })
})

describe('FRZ-09 verifyCode', () => {
  it('FRZ-09 验证码正确：写会话 Cookie（httpOnly、lax、path=/、maxAge=14 天）、删验证 Cookie、跳到首页', async () => {
    const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('ok') }))
    await expectRedirect(actions.verifyCode(step, form({ code: step.devCode ?? '' })), '/')

    const writes = jar.liveWrites(auth.SESSION_COOKIE)
    expect(writes).toHaveLength(1)
    const [w] = writes
    expect(w?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: auth.SESSION_TTL_SEC })

    expect(jar.wasCleared(auth.CHALLENGE_COOKIE)).toBe(true)
    expect(jar.values.has(auth.CHALLENGE_COOKIE)).toBe(false)

    const s = await auth.readSession(w?.value)
    expect(s).toMatchObject({ tenantId: auth.LOCAL_DEV_TENANT_ID })
    expect(nav.redirect).toHaveBeenCalledExactlyOnceWith('/')
  })

  it('FRZ-09 NODE_ENV=production 时会话 Cookie 带 secure', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('secure') }))
    await expectRedirect(actions.verifyCode(step, form({ code: step.devCode ?? '' })), '/')
    const [w] = jar.liveWrites(auth.SESSION_COOKIE)
    expect(w?.options).toMatchObject({ secure: true, httpOnly: true })
  })

  it('FRZ-09 验证码错误：返回 invalidCode，不写会话 Cookie，不跳转', async () => {
    const email = uniqueEmail('bad')
    const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email }))
    const next = await actions.verifyCode(step, form({ code: wrongCodeFor(step.devCode ?? '000000') }))
    expect(next).toMatchObject({ step: 'code', error: 'invalidCode' })
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toEqual([])
    expect(jar.values.has(auth.SESSION_COOKIE)).toBe(false)
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('FRZ-09 没有验证 Cookie 时（直接提交验证码）返回 invalidCode', async () => {
    const next = await actions.verifyCode({ step: 'code' }, form({ code: '123456' }))
    expect(next).toMatchObject({ step: 'code', error: 'invalidCode' })
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toEqual([])
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('FRZ-09 验证 Cookie 是伪造的 challengeId 时返回 invalidCode', async () => {
    jar.values.set(auth.CHALLENGE_COOKIE, '00000000-0000-4000-8000-000000000000')
    const next = await actions.verifyCode({ step: 'code' }, form({ code: '123456' }))
    expect(next).toMatchObject({ step: 'code', error: 'invalidCode' })
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toEqual([])
  })

  it('FRZ-09 重放：同一 challenge 与验证码成功一次后，再提交多次都返回 invalidCode，只生效一次', async () => {
    const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('replay') }))
    const challengeId = jar.values.get(auth.CHALLENGE_COOKIE) ?? ''
    const code = step.devCode ?? ''
    await expectRedirect(actions.verifyCode(step, form({ code })), '/')
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toHaveLength(1)

    for (let i = 0; i < 3; i++) {
      // 攻击者把旧 challenge Cookie 放回去重放
      jar.values.set(auth.CHALLENGE_COOKIE, challengeId)
      jar.values.delete(auth.SESSION_COOKIE)
      const again = await actions.verifyCode(step, form({ code }))
      expect(again).toMatchObject({ step: 'code', error: 'invalidCode' })
    }
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toHaveLength(1)
    expect(nav.redirect).toHaveBeenCalledTimes(1)
  })

  it('FRZ-09 production 档位下即便带着本机签发的 challenge 也不能完成登录，不写会话 Cookie', async () => {
    const step = await actions.requestCode(state.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('switch') }))
    vi.stubEnv('APP_PROFILE', 'production')
    let result: unknown
    try {
      result = await actions.verifyCode(step, form({ code: step.devCode ?? '' }))
    } catch (e) {
      // 允许以错误结束，但不能是跳转到首页
      expect(e).not.toBeInstanceOf(nav.RedirectSignal)
    }
    if (result !== undefined) expect(result).toMatchObject({ error: expect.stringMatching(/^(unavailable|invalidCode)$/) })
    expect(jar.liveWrites(auth.SESSION_COOKIE)).toEqual([])
    expect(nav.redirect).not.toHaveBeenCalled()
  })
})

describe('FRZ-09 signOut', () => {
  it('FRZ-09 登出：服务端吊销会话、删除会话 Cookie、跳到 /login', async () => {
    const token = await signInThroughActions(uniqueEmail('out'))
    expect(await auth.readSession(token)).not.toBeNull()
    nav.redirect.mockClear()

    await expectRedirect(actions.signOut(), '/login')
    expect(jar.wasCleared(auth.SESSION_COOKIE)).toBe(true)
    expect(jar.values.has(auth.SESSION_COOKIE)).toBe(false)
    // 旧 token 被人留存下来也不能再用
    expect(await auth.readSession(token)).toBeNull()
  })

  it('FRZ-09 登出一个用户不影响另一个用户的会话', async () => {
    const tokenA = await signInThroughActions(uniqueEmail('a'))
    jar.reset()
    const tokenB = await signInThroughActions(uniqueEmail('b'))
    jar.values.set(auth.SESSION_COOKIE, tokenA)
    await expectRedirect(actions.signOut(), '/login')
    expect(await auth.readSession(tokenA)).toBeNull()
    expect(await auth.readSession(tokenB)).not.toBeNull()
  })

  it('FRZ-09 没有会话时登出也跳到 /login、不抛其他错', async () => {
    await expectRedirect(actions.signOut(), '/login')
  })
})

describe('FRZ-09 会话守卫 requireSession / currentSession', () => {
  it('FRZ-09 有效会话 Cookie：requireSession 返回租户与用户，不跳转', async () => {
    const token = await signInThroughActions(uniqueEmail('guard'))
    nav.redirect.mockClear()
    const expected = await auth.readSession(token)
    const s = await session.requireSession()
    expect(s).toMatchObject({ tenantId: auth.LOCAL_DEV_TENANT_ID, userId: expected?.userId })
    expect(await session.currentSession()).toMatchObject({ tenantId: auth.LOCAL_DEV_TENANT_ID, userId: expected?.userId })
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('FRZ-09 没有会话 Cookie：requireSession 跳到 /login，currentSession 返回 null 不跳转', async () => {
    await expectRedirect(session.requireSession(), '/login')
    nav.redirect.mockClear()
    expect(await session.currentSession()).toBeNull()
    expect(nav.redirect).not.toHaveBeenCalled()
  })

  it('FRZ-09 伪造的会话 Cookie：requireSession 跳到 /login', async () => {
    jar.values.set(auth.SESSION_COOKIE, 'forged-token')
    await expectRedirect(session.requireSession(), '/login')
    nav.redirect.mockClear()
    expect(await session.currentSession()).toBeNull()
  })

  it('FRZ-09 登出后留存的旧会话 Cookie 被放回去：requireSession 仍跳到 /login', async () => {
    const token = await signInThroughActions(uniqueEmail('stale'))
    await expectRedirect(actions.signOut(), '/login')
    jar.values.set(auth.SESSION_COOKIE, token)
    await expectRedirect(session.requireSession(), '/login')
  })

  it('FRZ-09 切到 production 档位后，本机签发的会话 Cookie 不再放行', async () => {
    await signInThroughActions(uniqueEmail('prod-guard'))
    vi.stubEnv('APP_PROFILE', 'production')
    await expectRedirect(session.requireSession(), '/login')
    expect(await session.currentSession()).toBeNull()
  })
})
