// FU-FRZ-09-A 独立验收测试（J2-03，由非实现方的测试作者编写，实现者不得修改）。
// 规格：docs/engineering/fu-frz-09-a-spec.md 第 B 节——后台会话表记录到期时间、新建会话前回收到期条目、
// 上限 MAX_ADMIN_SESSIONS 超出时淘汰最早建立的会话；登出即失效、只存令牌摘要、非本机档位一律 null 的语义保持不变。
// 状态挂在 globalThis.__adminLocalAuth 上，每个用例前后清掉，用例之间互不影响。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type AuthModule = typeof import('../src/server/auth.ts')

/** 规格写定的上限值；循环用它，避免导出缺失时循环 0 次掩盖真实原因 */
const SPEC_CAP = 10000
const BASE_TIME = Date.parse('2026-12-03T00:00:00.000Z')

const globalForAuth = globalThis as unknown as { __adminLocalAuth?: { sessions: Map<string, unknown> } }

function resetAuthState(): void {
  delete globalForAuth.__adminLocalAuth
}

async function loadAuth(profile?: string): Promise<AuthModule> {
  vi.resetModules()
  vi.stubEnv('APP_PROFILE', profile)
  return import('../src/server/auth.ts')
}

let seq = 0
const uniqueEmail = (label: string): string => `fu-frz09a-${label}-${++seq}@example.com`

async function loginAs(auth: AuthModule, email: string): Promise<string> {
  const challenge = await auth.startEmailLogin(email)
  expect(challenge.devCode).toMatch(/^\d{6}$/)
  const session = await auth.completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!session) throw new Error(`登录失败：${email}`)
  return session.token
}

function sessionTableSize(): number {
  const st = globalForAuth.__adminLocalAuth
  if (!st) throw new Error('会话状态未初始化')
  return st.sessions.size
}

beforeEach(() => {
  resetAuthState()
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  resetAuthState()
})

describe('FU-FRZ-09-A B2 会话表上限常量', () => {
  it('FU-FRZ-09-A 导出 MAX_ADMIN_SESSIONS = 10000', async () => {
    const auth = await loadAuth()
    expect((auth as unknown as { MAX_ADMIN_SESSIONS?: number }).MAX_ADMIN_SESSIONS).toBe(SPEC_CAP)
  })
})

describe('FU-FRZ-09-A B2 超过上限淘汰最早建立的会话', () => {
  it('FU-FRZ-09-A 建立 MAX+1 个会话后，最早的令牌 readSession 返回 null；第 2 个与最新的仍有效；表大小不超过上限', { timeout: 300_000 }, async () => {
    const auth = await loadAuth()
    const tokens: string[] = []
    for (let i = 0; i < SPEC_CAP + 1; i += 1) {
      tokens.push(await loginAs(auth, `cap-${i}@example.com`))
    }
    expect(sessionTableSize()).toBeLessThanOrEqual(SPEC_CAP)
    expect(await auth.readSession(tokens[0])).toBeNull()
    // 被淘汰后再次读取也一直是 null
    expect(await auth.readSession(tokens[0])).toBeNull()
    expect(await auth.readSession(tokens[1])).toEqual({ tenantId: auth.LOCAL_DEV_TENANT_ID, userId: expect.any(String) })
    expect(await auth.readSession(tokens[SPEC_CAP])).toEqual({ tenantId: auth.LOCAL_DEV_TENANT_ID, userId: expect.any(String) })
  })

  it('FU-FRZ-09-A 恰好 MAX 个会话时不淘汰任何一个（上限是 10000 而不是更小）', { timeout: 300_000 }, async () => {
    const auth = await loadAuth()
    const tokens: string[] = []
    for (let i = 0; i < SPEC_CAP; i += 1) {
      tokens.push(await loginAs(auth, `full-${i}@example.com`))
    }
    expect(await auth.readSession(tokens[0])).not.toBeNull()
    expect(sessionTableSize()).toBe(SPEC_CAP)
  })
})

describe('FU-FRZ-09-A B1 会话到期与回收', () => {
  it('FU-FRZ-09-A 会话在 SESSION_TTL_SEC 内有效，超过后 readSession 返回 null', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_TIME))
    const auth = await loadAuth()
    const token = await loginAs(auth, uniqueEmail('ttl'))
    vi.setSystemTime(new Date(BASE_TIME + (auth.SESSION_TTL_SEC - 60) * 1000))
    expect(await auth.readSession(token)).not.toBeNull()
    vi.setSystemTime(new Date(BASE_TIME + (auth.SESSION_TTL_SEC + 60) * 1000))
    expect(await auth.readSession(token)).toBeNull()
  })

  it('FU-FRZ-09-A completeEmailLogin 新建会话前删掉已到期的条目：到期的会话不再占表', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_TIME))
    const auth = await loadAuth()
    const stale = [await loginAs(auth, uniqueEmail('stale')), await loginAs(auth, uniqueEmail('stale')), await loginAs(auth, uniqueEmail('stale'))]
    expect(sessionTableSize()).toBe(3)
    vi.setSystemTime(new Date(BASE_TIME + (auth.SESSION_TTL_SEC + 60) * 1000))
    // 注意：这里不先调用 readSession，避免读取时顺手删除掩盖“新建前回收”是否实现
    const fresh = await loginAs(auth, uniqueEmail('fresh'))
    expect(sessionTableSize()).toBe(1)
    for (const t of stale) expect(await auth.readSession(t)).toBeNull()
    expect(await auth.readSession(fresh)).not.toBeNull()
  })

  it('FU-FRZ-09-A 未到期的会话不会被回收', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_TIME))
    const auth = await loadAuth()
    const early = await loginAs(auth, uniqueEmail('early'))
    vi.setSystemTime(new Date(BASE_TIME + (auth.SESSION_TTL_SEC - 3600) * 1000))
    const later = await loginAs(auth, uniqueEmail('later'))
    expect(sessionTableSize()).toBe(2)
    expect(await auth.readSession(early)).not.toBeNull()
    expect(await auth.readSession(later)).not.toBeNull()
  })
})

describe('FU-FRZ-09-A B3 原有语义不变', () => {
  it('FU-FRZ-09-A 登出即失效：同一令牌之后 readSession 返回 null，且条目从表中移除；别人的会话不受影响', async () => {
    const auth = await loadAuth()
    const mine = await loginAs(auth, uniqueEmail('logout'))
    const other = await loginAs(auth, uniqueEmail('other'))
    expect(sessionTableSize()).toBe(2)
    await auth.endSession(mine)
    expect(await auth.readSession(mine)).toBeNull()
    expect(sessionTableSize()).toBe(1)
    expect(await auth.readSession(other)).not.toBeNull()
  })

  it('FU-FRZ-09-A 令牌只存摘要：会话表的键与值里都不含明文令牌，键是令牌的 SHA-256', async () => {
    const auth = await loadAuth()
    const token = await loginAs(auth, uniqueEmail('digest'))
    const st = globalForAuth.__adminLocalAuth
    if (!st) throw new Error('会话状态未初始化')
    const { createHash } = await import('node:crypto')
    const digest = createHash('sha256').update(token).digest('hex')
    expect([...st.sessions.keys()]).toEqual([digest])
    const dump = JSON.stringify([...st.sessions.entries()])
    expect(dump.includes(token)).toBe(false)
  })

  it('FU-FRZ-09-A 非本机档位 readSession 一律 null（本机签发的有效令牌也不认）', async () => {
    const auth = await loadAuth()
    const token = await loginAs(auth, uniqueEmail('profile'))
    expect(await auth.readSession(token)).not.toBeNull()
    for (const profile of ['staging', 'production']) {
      vi.stubEnv('APP_PROFILE', profile)
      expect(await auth.readSession(token)).toBeNull()
    }
    vi.stubEnv('APP_PROFILE', 'local')
    expect(await auth.readSession(token)).not.toBeNull()
  })

  it('FU-FRZ-09-A 同一验证码重放多次只生效一次：只建立一个会话', async () => {
    const auth = await loadAuth()
    const challenge = await auth.startEmailLogin(uniqueEmail('replay'))
    const results = []
    for (let i = 0; i < 4; i += 1) results.push(await auth.completeEmailLogin(challenge.challengeId, challenge.devCode ?? ''))
    expect(results.filter((r) => r !== null)).toHaveLength(1)
    expect(results[0]).not.toBeNull()
    expect(sessionTableSize()).toBe(1)
  })

  it('FU-FRZ-09-A 未知或空令牌 readSession 返回 null', async () => {
    const auth = await loadAuth()
    await loginAs(auth, uniqueEmail('unknown'))
    expect(await auth.readSession('not-a-real-token')).toBeNull()
    expect(await auth.readSession('')).toBeNull()
    expect(await auth.readSession(undefined)).toBeNull()
    expect(await auth.readSession(null)).toBeNull()
  })
})
