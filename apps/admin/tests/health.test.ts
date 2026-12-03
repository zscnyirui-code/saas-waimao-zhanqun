// FRZ-09 健康检查契约（mock 数据库；B-017 所有者 2026-12-03 批准改为最小响应体）：
//   - 入口开放 app_auth 时走 asAuth({}, fn)（不带 userId、不带 lookup），否则开放 app_public 时走 asPublic({ tenantId: 合法 UUID }, fn)；
//   - 两者都没有时 503；任何情况下都不调用 asTenant / asPlatform / asSystem（商户后台入口没有不依赖在册成员的租户会话）；
//   - 服务端仍用 SELECT session_user / current_user 探连接身份；current_user 不是预期入口角色（有 app_auth 时为 app_auth，否则 app_public）
//     或探针没有返回行时按失败处理（fail closed），503 并 console.error；
//   - 成功时 200 且响应体恰为 { ok: true, db: 'ok' }，不带 login / role / roles / profile；失败时 503 { ok: false, db: 'down' }，
//     登录名、角色、内部错误只进服务端日志。
import type { DbRole } from '@platform/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/health/route'

const mockGetDb = vi.hoisted(() => vi.fn())

vi.mock('@/server/db', () => ({ getDb: mockGetDb }))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LEAKY_KEYS = ['login', 'role', 'roles', 'profile'] as const

type Identity = { login: string; role: string }

function mockProbe(roles: readonly DbRole[], identity: Identity | null) {
  const rows = identity ? [identity] : []
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows, rowCount: rows.length }))
  const transaction = (_context: unknown, run: (tx: { query: typeof query }) => unknown) => run({ query })
  const asAuth = vi.fn(transaction)
  const asPublic = vi.fn(transaction)
  const asTenant = vi.fn(async () => {
    throw new Error('actor 必填：MEMBER / SYSTEM / BUYER')
  })
  const asPlatform = vi.fn(async () => {
    throw new Error('这个进程没有开放数据库角色 app_platform')
  })
  const asSystem = vi.fn(async () => {
    throw new Error('这个入口不允许系统员工账号（asSystem）')
  })
  mockGetDb.mockResolvedValue({ roles, asAuth, asPublic, asTenant, asPlatform, asSystem, close: vi.fn() })
  return { query, asAuth, asPublic, asTenant, asPlatform, asSystem }
}

function expectIdentityQuery(query: ReturnType<typeof mockProbe>['query']) {
  expect(query).toHaveBeenCalledOnce()
  const [statement] = query.mock.calls[0] ?? []
  expect(statement).toMatch(/^\s*select\b/i)
  expect(statement).toMatch(/\bsession_user\b/i)
  expect(statement).toMatch(/\bcurrent_user\b/i)
}

async function expectMinimalOk(response: Response) {
  expect(response.status).toBe(200)
  const body = (await response.json()) as Record<string, unknown>
  expect(body).toEqual({ ok: true, db: 'ok' })
  for (const key of LEAKY_KEYS) expect(body).not.toHaveProperty(key)
  expect(Object.keys(body).sort()).toEqual(['db', 'ok'])
}

async function expectDownWithoutLeak(response: Response, secrets: readonly string[]) {
  expect(response.status).toBe(503)
  const text = await response.text()
  expect(JSON.parse(text)).toEqual({ ok: false, db: 'down' })
  for (const s of secrets) expect(text).not.toContain(s)
}

beforeEach(() => {
  mockGetDb.mockReset()
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('GET /api/health', () => {
  it('FRZ-09 商户后台入口（app_user + app_auth）走 asAuth 检查连接身份，响应体只有 { ok, db }', async () => {
    vi.stubEnv('APP_PROFILE', 'staging')
    const probe = mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' })

    const response = await GET()

    await expectMinimalOk(response)
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expect(probe.asPublic).not.toHaveBeenCalled()
    expect(probe.asTenant).not.toHaveBeenCalled()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
    expectIdentityQuery(probe.query)
  })

  it('FRZ-09 asAuth 的上下文是空对象：不带 userId，也不带 lookup', async () => {
    const probe = mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' })

    await GET()

    expect(probe.asAuth).toHaveBeenCalledOnce()
    const [ctx, fn] = probe.asAuth.mock.calls[0] ?? []
    expect(ctx).toEqual({})
    expect(ctx).not.toHaveProperty('userId')
    expect(ctx).not.toHaveProperty('lookup')
    expect(typeof fn).toBe('function')
  })

  it('FRZ-09 同时开放 app_auth 与 app_public 时优先走 asAuth', async () => {
    const probe = mockProbe(['app_user', 'app_public', 'app_platform', 'app_auth'], { login: 'app_login', role: 'app_auth' })

    const response = await GET()

    await expectMinimalOk(response)
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expect(probe.asPublic).not.toHaveBeenCalled()
    expect(probe.asTenant).not.toHaveBeenCalled()
  })

  it('FRZ-09 只开放 app_public（买家端入口）时走 asPublic，租户编号是合法 UUID，响应体只有 { ok, db }', async () => {
    const probe = mockProbe(['app_public'], { login: 'app_login_edge', role: 'app_public' })

    const response = await GET()

    await expectMinimalOk(response)
    expect(probe.asPublic).toHaveBeenCalledOnce()
    const [ctx] = probe.asPublic.mock.calls[0] ?? []
    expect(ctx).toEqual({ tenantId: expect.stringMatching(UUID) })
    expect(probe.asAuth).not.toHaveBeenCalled()
    expect(probe.asTenant).not.toHaveBeenCalled()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
    expectIdentityQuery(probe.query)
  })

  it('FRZ-09 只开放 app_user 时返回 503，且不调用 asTenant 等任何事务入口', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user'], { login: 'app_login_worker', role: 'app_user' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['app_login_worker'])
    expect(errors).toHaveBeenCalled()
    expect(probe.asTenant).not.toHaveBeenCalled()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
    expect(probe.asAuth).not.toHaveBeenCalled()
    expect(probe.asPublic).not.toHaveBeenCalled()
    expect(probe.query).not.toHaveBeenCalled()
  })

  it('FRZ-09 运营台入口（app_platform + app_auth）也走 asAuth，不调用 asPlatform', async () => {
    const probe = mockProbe(['app_platform', 'app_auth'], { login: 'app_login_ops', role: 'app_auth' })

    const response = await GET()

    await expectMinimalOk(response)
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
  })

  it('FRZ-09 获取数据库连接失败时返回 503，响应不包含内部错误', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockGetDb.mockRejectedValue(new Error('内部连接诊断信息'))

    const response = await GET()

    await expectDownWithoutLeak(response, ['内部连接诊断信息'])
    expect(errors).toHaveBeenCalled()
  })

  it('FRZ-09 事务内查询失败时返回 503，响应不包含内部错误', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' })
    probe.query.mockRejectedValueOnce(new Error('内部查询诊断信息'))

    const response = await GET()

    await expectDownWithoutLeak(response, ['内部查询诊断信息'])
    expect(errors).toHaveBeenCalled()
    expect(probe.query).toHaveBeenCalledOnce()
    expect(probe.asTenant).not.toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 成功响应不随 APP_PROFILE、登录名、角色列表变化：不同入口与档位下响应体完全相同', async () => {
    const bodies: string[] = []
    for (const [profile, roles, identity] of [
      ['production', ['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' }],
      ['local', ['app_platform', 'app_auth'], { login: 'app_login_ops', role: 'app_auth' }],
      [undefined, ['app_public'], { login: 'app_login_edge', role: 'app_public' }],
    ] as const) {
      vi.stubEnv('APP_PROFILE', profile)
      mockProbe(roles, identity)
      const response = await GET()
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).not.toContain(identity.login)
      expect(text).not.toMatch(/app_(user|auth|public|platform|login)/)
      if (profile) expect(text).not.toContain(profile)
      bodies.push(text)
    }
    expect(new Set(bodies.map((b) => JSON.stringify(JSON.parse(b)))).size).toBe(1)
    expect(JSON.parse(bodies[0] ?? 'null')).toEqual({ ok: true, db: 'ok' })
  })

  it('FIX-FRZ-09-HEALTH 开放 app_auth 的入口探到的 current_user 不是 app_auth（如库所有者）时 fail closed：503 且只在日志里给出身份', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user', 'app_auth'], { login: 'app_owner', role: 'app_owner' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['app_owner', 'app_auth', 'login', 'role'])
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expectIdentityQuery(probe.query)
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 开放 app_auth 的入口探到的 current_user 是 app_user（错角色）时 503', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_user' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['app_login_admin', 'app_user'])
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 同时开放 app_auth 与 app_public 时，预期角色是 app_auth：探到 app_public 也算错，503', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockProbe(['app_public', 'app_auth'], { login: 'app_login', role: 'app_public' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['app_login', 'app_public'])
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 只开放 app_public 的入口探到的 current_user 不是 app_public（如 postgres 超级用户）时 503', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_public'], { login: 'postgres', role: 'postgres' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['postgres', 'app_public'])
    expect(probe.asPublic).toHaveBeenCalledOnce()
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 只开放 app_public 的入口探到 app_auth（不是预期入口角色）时 503', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockProbe(['app_public'], { login: 'app_login_edge', role: 'app_auth' })

    const response = await GET()

    await expectDownWithoutLeak(response, ['app_login_edge', 'app_auth'])
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 探针没有返回行时 fail closed：503 { ok: false, db: down } 并写服务端日志（asAuth 路径）', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user', 'app_auth'], null)

    const response = await GET()

    await expectDownWithoutLeak(response, [])
    expectIdentityQuery(probe.query)
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 探针没有返回行时 fail closed（asPublic 路径）', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_public'], null)

    const response = await GET()

    await expectDownWithoutLeak(response, [])
    expect(probe.asPublic).toHaveBeenCalledOnce()
    expect(errors).toHaveBeenCalled()
  })

  it('FIX-FRZ-09-HEALTH 身份正确时不写错误日志', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' })

    const response = await GET()

    expect(response.status).toBe(200)
    expect(errors).not.toHaveBeenCalled()
  })
})
