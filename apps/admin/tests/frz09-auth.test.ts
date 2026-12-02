// FRZ-09 验收：后台本机档位邮箱验证码登录的服务端逻辑（src/server/auth.ts）。
// 只在 APP_PROFILE 未设或为 local 时可用；其他档位必须失败即关闭，不能把内置实现冒充真实身份服务。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type AuthModule = typeof import('../src/server/auth.ts')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let seq = 0
/** 每个用例用不同的邮箱，避免实现里如有跨模块的全局单例时互相干扰 */
const uniqueEmail = (label: string) => `frz09-${label}-${Date.now()}-${++seq}@example.com`

async function loadAuth(profile?: string): Promise<AuthModule> {
  vi.resetModules()
  vi.stubEnv('APP_PROFILE', profile)
  return import('../src/server/auth.ts')
}

/** 本机档位下走完整流程，返回会话 */
async function loginAs(auth: AuthModule, email: string) {
  const challenge = await auth.startEmailLogin(email)
  expect(challenge.devCode).toMatch(/^\d{6}$/)
  const session = await auth.completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  expect(session).not.toBeNull()
  if (!session) throw new Error('登录失败')
  return session
}

/** 给一个 6 位数字验证码换一个不同的 6 位数字 */
const wrongCodeFor = (code: string) => String((Number(code) + 1) % 1000000).padStart(6, '0')

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('FRZ-09 常量', () => {
  it('FRZ-09 会话 Cookie 名、验证 Cookie 名、空闲 14 天有效期与本机租户号符合约定', async () => {
    const auth = await loadAuth()
    expect(auth.SESSION_COOKIE).toBe('admin_session')
    expect(auth.CHALLENGE_COOKIE).toBe('admin_login_challenge')
    expect(auth.SESSION_TTL_SEC).toBe(14 * 24 * 60 * 60)
    expect(auth.LOCAL_DEV_TENANT_ID).toMatch(UUID_RE)
  })
})

describe('FRZ-09 档位闸门 isLoginAvailable', () => {
  it('FRZ-09 APP_PROFILE 未设或为 local 时可登录', async () => {
    let auth = await loadAuth(undefined)
    expect(auth.isLoginAvailable()).toBe(true)
    auth = await loadAuth('local')
    expect(auth.isLoginAvailable()).toBe(true)
  })

  it.each(['staging', 'production', 'prod', 'test'])('FRZ-09 APP_PROFILE=%j 时不可登录（失败即关闭）', async (profile) => {
    const auth = await loadAuth(profile)
    expect(auth.isLoginAvailable()).toBe(false)
  })

  it('FRZ-09 运行中档位改为 production 后立即不可登录（按调用时的环境判断，不在加载时缓存为可用）', async () => {
    const auth = await loadAuth('local')
    expect(auth.isLoginAvailable()).toBe(true)
    vi.stubEnv('APP_PROFILE', 'production')
    expect(auth.isLoginAvailable()).toBe(false)
  })
})

describe('FRZ-09 startEmailLogin', () => {
  it('FRZ-09 本机档位返回 challengeId 与 6 位数字的开发验证码', async () => {
    const auth = await loadAuth()
    const res = await auth.startEmailLogin(uniqueEmail('start'))
    expect(typeof res.challengeId).toBe('string')
    expect(res.challengeId.length).toBeGreaterThan(0)
    expect(res.devCode).toMatch(/^\d{6}$/)
  })

  it('FRZ-09 两次申请得到不同的 challengeId', async () => {
    const auth = await loadAuth()
    const email = uniqueEmail('twice')
    const a = await auth.startEmailLogin(email)
    const b = await auth.startEmailLogin(email)
    expect(a.challengeId).not.toBe(b.challengeId)
  })

  it.each(['', '   ', 'not-an-email', 'a@', '@b.com', 'a b@c.com'])('FRZ-09 非法邮箱 %j 抛 AppError(invalid_input)', async (email) => {
    const auth = await loadAuth()
    await expect(auth.startEmailLogin(email)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
  })

  it.each(['staging', 'production'])('FRZ-09 %s 档位申请验证码抛 AppError，绝不返回 challenge 或验证码', async (profile) => {
    const auth = await loadAuth(profile)
    let result: unknown
    let error: unknown
    try {
      result = await auth.startEmailLogin(uniqueEmail('prod'))
    } catch (e) {
      error = e
    }
    expect(result).toBeUndefined()
    expect(error).toMatchObject({ name: 'AppError' })
  })
})

describe('FRZ-09 completeEmailLogin', () => {
  it('FRZ-09 验证码正确时建会话：token 非空、租户为本机租户、邮箱规范化为小写', async () => {
    const auth = await loadAuth()
    const raw = `  ${uniqueEmail('Mixed').toUpperCase()}  `
    const challenge = await auth.startEmailLogin(raw)
    const session = await auth.completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
    expect(session).not.toBeNull()
    expect(typeof session?.token).toBe('string')
    expect(session?.token.length).toBeGreaterThan(0)
    expect(session?.tenantId).toBe(auth.LOCAL_DEV_TENANT_ID)
    expect(session?.email).toBe(raw.trim().toLowerCase())
    expect(typeof session?.userId).toBe('string')
    expect(session?.userId.length).toBeGreaterThan(0)
  })

  it('FRZ-09 验证码错误返回 null，不建会话', async () => {
    const auth = await loadAuth()
    const challenge = await auth.startEmailLogin(uniqueEmail('wrong'))
    const session = await auth.completeEmailLogin(challenge.challengeId, wrongCodeFor(challenge.devCode ?? '000000'))
    expect(session).toBeNull()
  })

  it('FRZ-09 challenge 不存在时返回 null', async () => {
    const auth = await loadAuth()
    expect(await auth.completeEmailLogin('00000000-0000-4000-8000-000000000000', '123456')).toBeNull()
    expect(await auth.completeEmailLogin('', '123456')).toBeNull()
  })

  it('FRZ-09 验证码不可重放：同一 challenge 第二次、第三次使用都返回 null，只生效一次', async () => {
    const auth = await loadAuth()
    const challenge = await auth.startEmailLogin(uniqueEmail('replay'))
    const code = challenge.devCode ?? ''
    const first = await auth.completeEmailLogin(challenge.challengeId, code)
    expect(first).not.toBeNull()
    expect(await auth.completeEmailLogin(challenge.challengeId, code)).toBeNull()
    expect(await auth.completeEmailLogin(challenge.challengeId, code)).toBeNull()
  })

  it('FRZ-09 并发提交同一验证码只有一次成功', async () => {
    const auth = await loadAuth()
    const challenge = await auth.startEmailLogin(uniqueEmail('concurrent'))
    const code = challenge.devCode ?? ''
    const results = await Promise.all([1, 2, 3, 4].map(() => auth.completeEmailLogin(challenge.challengeId, code)))
    expect(results.filter((r) => r !== null)).toHaveLength(1)
  })

  it('FRZ-09 一个 challenge 的验证码不能用在另一个 challenge 上', async () => {
    const auth = await loadAuth()
    const a = await auth.startEmailLogin(uniqueEmail('a'))
    const b = await auth.startEmailLogin(uniqueEmail('b'))
    if (a.devCode === b.devCode) return // 两个随机码恰好相同时无从区分，跳过
    expect(await auth.completeEmailLogin(b.challengeId, a.devCode ?? '')).toBeNull()
  })

  it('FRZ-09 本机档位发出的 challenge，切到 production 后再提交会抛 AppError，不建会话', async () => {
    const auth = await loadAuth('local')
    const challenge = await auth.startEmailLogin(uniqueEmail('switch'))
    vi.stubEnv('APP_PROFILE', 'production')
    await expect(auth.completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')).rejects.toMatchObject({ name: 'AppError' })
  })

  it('FRZ-09 production 档位直接调用 completeEmailLogin 抛 AppError', async () => {
    const auth = await loadAuth('production')
    await expect(auth.completeEmailLogin('00000000-0000-4000-8000-000000000000', '123456')).rejects.toMatchObject({ name: 'AppError' })
  })
})

describe('FRZ-09 用户身份', () => {
  it('FRZ-09 不同邮箱得到不同 userId', async () => {
    const auth = await loadAuth()
    const a = await loginAs(auth, uniqueEmail('alice'))
    const b = await loginAs(auth, uniqueEmail('bob'))
    expect(a.userId).not.toBe(b.userId)
    expect(a.token).not.toBe(b.token)
  })

  it('FRZ-09 同一邮箱大小写、首尾空格不同仍得到相同 userId', async () => {
    const auth = await loadAuth()
    const email = uniqueEmail('same')
    const a = await loginAs(auth, email)
    const b = await loginAs(auth, `  ${email.toUpperCase()} `)
    expect(b.userId).toBe(a.userId)
    expect(b.email).toBe(a.email)
  })
})

describe('FRZ-09 readSession 与 endSession', () => {
  it('FRZ-09 有效 token 读回本人的租户与用户', async () => {
    const auth = await loadAuth()
    const s = await loginAs(auth, uniqueEmail('read'))
    expect(await auth.readSession(s.token)).toMatchObject({ tenantId: auth.LOCAL_DEV_TENANT_ID, userId: s.userId })
  })

  it('FRZ-09 两个用户的 token 各自只读回自己的身份，不串号', async () => {
    const auth = await loadAuth()
    const a = await loginAs(auth, uniqueEmail('ua'))
    const b = await loginAs(auth, uniqueEmail('ub'))
    expect((await auth.readSession(a.token))?.userId).toBe(a.userId)
    expect((await auth.readSession(b.token))?.userId).toBe(b.userId)
  })

  it.each([undefined, null, '', '   ', 'garbage', '00000000-0000-4000-8000-000000000000', 'a'.repeat(64)])(
    'FRZ-09 空或乱写的 token %j 返回 null',
    async (token) => {
      const auth = await loadAuth()
      expect(await auth.readSession(token as string | undefined | null)).toBeNull()
    },
  )

  it('FRZ-09 篡改过的 token（追加字符、截短、改大小写）返回 null', async () => {
    const auth = await loadAuth()
    const s = await loginAs(auth, uniqueEmail('tamper'))
    expect(await auth.readSession(`${s.token}x`)).toBeNull()
    expect(await auth.readSession(s.token.slice(0, -1))).toBeNull()
    const flipped = s.token === s.token.toUpperCase() ? s.token.toLowerCase() : s.token.toUpperCase()
    if (flipped !== s.token) expect(await auth.readSession(flipped)).toBeNull()
  })

  it('FRZ-09 登出后同一 token 失效（服务端吊销，不只是删 Cookie）', async () => {
    const auth = await loadAuth()
    const s = await loginAs(auth, uniqueEmail('logout'))
    expect(await auth.readSession(s.token)).not.toBeNull()
    await auth.endSession(s.token)
    expect(await auth.readSession(s.token)).toBeNull()
  })

  it('FRZ-09 一个用户登出不影响另一个用户、也不影响同一用户的另一个会话', async () => {
    const auth = await loadAuth()
    const email = uniqueEmail('multi')
    const a1 = await loginAs(auth, email)
    const a2 = await loginAs(auth, email)
    const b = await loginAs(auth, uniqueEmail('other'))
    await auth.endSession(a1.token)
    expect(await auth.readSession(a1.token)).toBeNull()
    expect(await auth.readSession(a2.token)).toMatchObject({ userId: a2.userId })
    expect(await auth.readSession(b.token)).toMatchObject({ userId: b.userId })
  })

  it('FRZ-09 重复登出、登出空或乱写的 token 不抛错', async () => {
    const auth = await loadAuth()
    const s = await loginAs(auth, uniqueEmail('twice-out'))
    await auth.endSession(s.token)
    await expect(auth.endSession(s.token)).resolves.toBeUndefined()
    await expect(auth.endSession(undefined)).resolves.toBeUndefined()
    await expect(auth.endSession(null)).resolves.toBeUndefined()
    await expect(auth.endSession('garbage')).resolves.toBeUndefined()
  })

  it('FRZ-09 本机档位签发的 token，切到 production 后 readSession 一律返回 null', async () => {
    const auth = await loadAuth('local')
    const s = await loginAs(auth, uniqueEmail('prod-read'))
    vi.stubEnv('APP_PROFILE', 'production')
    expect(await auth.readSession(s.token)).toBeNull()
    vi.stubEnv('APP_PROFILE', 'staging')
    expect(await auth.readSession(s.token)).toBeNull()
  })

  it('FRZ-09 会话空闲超过 14 天后失效', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'))
      const auth = await loadAuth()
      const s = await loginAs(auth, uniqueEmail('ttl'))
      vi.setSystemTime(new Date(Date.parse('2026-12-01T00:00:00.000Z') + (auth.SESSION_TTL_SEC + 60) * 1000))
      expect(await auth.readSession(s.token)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
