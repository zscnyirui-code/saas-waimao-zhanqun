// FRZ-09 健康检查契约（mock 数据库）：
//   - 入口开放 app_auth 时走 asAuth({}, fn)（不带 userId、不带 lookup），否则开放 app_public 时走 asPublic({ tenantId: 合法 UUID }, fn)；
//   - 两者都没有时 503；任何情况下都不调用 asTenant / asPlatform / asSystem（商户后台入口没有不依赖在册成员的租户会话）；
//   - 成功时 200 { ok, db, login, role, roles, profile }；失败时 503 { ok: false, db: 'down' }，不带内部错误。
import type { DbRole } from '@platform/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/health/route'

const mockGetDb = vi.hoisted(() => vi.fn())

vi.mock('@/server/db', () => ({ getDb: mockGetDb }))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function mockProbe(roles: readonly DbRole[], identity: { login: string; role: DbRole }) {
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [identity], rowCount: 1 }))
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

beforeEach(() => {
  mockGetDb.mockReset()
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('GET /api/health', () => {
  it('FRZ-09 商户后台入口（app_user + app_auth）走 asAuth 检查连接身份，返回实际身份与运行档位', async () => {
    vi.stubEnv('APP_PROFILE', 'staging')
    const roles = ['app_user', 'app_auth'] as const
    const identity = { login: 'app_login_admin', role: 'app_auth' } as const
    const probe = mockProbe(roles, identity)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, db: 'ok', ...identity, roles, profile: 'staging' })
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
    const roles = ['app_user', 'app_public', 'app_platform', 'app_auth'] as const
    const probe = mockProbe(roles, { login: 'app_login', role: 'app_auth' })

    const response = await GET()

    expect(response.status).toBe(200)
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expect(probe.asPublic).not.toHaveBeenCalled()
    expect(probe.asTenant).not.toHaveBeenCalled()
  })

  it('FRZ-09 只开放 app_public（买家端入口）时走 asPublic，租户编号是合法 UUID；未配置档位时返回 local', async () => {
    const roles = ['app_public'] as const
    const identity = { login: 'app_login_edge', role: 'app_public' } as const
    const probe = mockProbe(roles, identity)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, db: 'ok', ...identity, roles, profile: 'local' })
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
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user'], { login: 'app_login_worker', role: 'app_user' })

    const response = await GET()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, db: 'down' })
    expect(probe.asTenant).not.toHaveBeenCalled()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
    expect(probe.asAuth).not.toHaveBeenCalled()
    expect(probe.asPublic).not.toHaveBeenCalled()
    expect(probe.query).not.toHaveBeenCalled()
  })

  it('FRZ-09 运营台入口（app_platform + app_auth）也走 asAuth，不调用 asPlatform', async () => {
    const roles = ['app_platform', 'app_auth'] as const
    const probe = mockProbe(roles, { login: 'app_login_ops', role: 'app_auth' })

    const response = await GET()

    expect(response.status).toBe(200)
    expect(probe.asAuth).toHaveBeenCalledOnce()
    expect(probe.asPlatform).not.toHaveBeenCalled()
    expect(probe.asSystem).not.toHaveBeenCalled()
  })

  it('FRZ-09 获取数据库连接失败时返回 503，响应不包含内部错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockGetDb.mockRejectedValue(new Error('内部连接诊断信息'))

    const response = await GET()

    expect(response.status).toBe(503)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ ok: false, db: 'down' })
    expect(text).not.toContain('内部连接诊断信息')
  })

  it('FRZ-09 事务内查询失败时返回 503，响应不包含内部错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const probe = mockProbe(['app_user', 'app_auth'], { login: 'app_login_admin', role: 'app_auth' })
    probe.query.mockRejectedValueOnce(new Error('内部查询诊断信息'))

    const response = await GET()

    expect(response.status).toBe(503)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ ok: false, db: 'down' })
    expect(text).not.toContain('内部查询诊断信息')
    expect(probe.query).toHaveBeenCalledOnce()
    expect(probe.asTenant).not.toHaveBeenCalled()
  })
})
