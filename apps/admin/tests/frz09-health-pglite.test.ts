// FRZ-09 健康检查（不 mock 数据库）：用 @platform/db/testing 的进程内 PGlite（已跑完全量迁移），让 route 的 GET 真的跑一个事务。
// B-017（所有者 2026-12-03 批准）：成功响应体收窄为恰好 { ok: true, db: 'ok' }，不再带 login / role / roles / profile；
// 连接身份改由 route 在服务端校验（current_user 不是预期入口角色或探针无行时 503），本文件用真实库补一条“身份不对就 503”的用例。
//
// 局限（如实写明）：
//   1. @platform/db 的主入口不导出 createDb，测试工具只给出 entry 为 'all' 的 Db（四个角色全开）。这里把它包成“商户后台入口”：
//      roles 取 DB_ENTRIES.admin.roles（app_user + app_auth），asAuth 与 asTenant 原样转给真实 Db（asTenant 不带 actor 时由真实代码报“actor 必填”），
//      asPublic / asPlatform / asSystem 按真实 admin 入口的行为拒绝。所以“入口开放哪些角色”这一层是模拟的，事务、角色切换和 RLS 是真实的。
//   2. 响应体不再带 login。原来“登录角色不是库所有者或超级用户”的安全意图改为在夹具里直接用同一条 asAuth 路径跑
//      SELECT session_user 取登录名再查 pg_roles 断言；夹具的登录角色是 app_login（不是线上的 app_login_admin），不断言具体登录名。
//   3. 只在 PGlite（TEST_DB=pglite 默认）上跑过；未在真实 PostgreSQL 上验证。
import { DB_ENTRIES, type Db, type DbRole } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/health/route'

const mockGetDb = vi.hoisted(() => vi.fn())

vi.mock('@/server/db', () => ({ getDb: mockGetDb }))

let t: TestDb

const reject = (role: DbRole) => async (): Promise<never> => {
  throw new Error(`这个进程没有开放数据库角色 ${role}`)
}

/** 按入口包一层：只开放 roles 里的角色；开放的角色原样转给真实 Db */
function entryDb(real: Db, roles: readonly DbRole[]): Db & { calls: string[] } {
  const calls: string[] = []
  const track = <K extends 'asTenant' | 'asPublic' | 'asPlatform' | 'asAuth' | 'asSystem'>(name: K, role: DbRole) =>
    ((ctx: unknown, fn: unknown) => {
      calls.push(name)
      if (!roles.includes(role)) return reject(role)()
      return (real[name] as (c: unknown, f: unknown) => Promise<unknown>)(ctx, fn)
    }) as Db[K]
  return {
    calls,
    roles: Object.freeze([...roles]),
    asTenant: track('asTenant', 'app_user'),
    asPublic: track('asPublic', 'app_public'),
    asPlatform: track('asPlatform', 'app_platform'),
    asAuth: track('asAuth', 'app_auth'),
    asSystem: ((..._args: unknown[]) => {
      calls.push('asSystem')
      return Promise.reject(new Error('这个入口不允许系统员工账号（asSystem）'))
    }) as Db['asSystem'],
    close: async () => {},
  }
}

async function roleFlags(name: string): Promise<{ rolsuper: boolean; rolbypassrls: boolean; owner: boolean }> {
  const r = await t.admin.query<{ rolsuper: boolean; rolbypassrls: boolean; owner: boolean }>(
    `SELECT r.rolsuper, r.rolbypassrls, (r.rolname = (SELECT pg_get_userbyid(d.datdba) FROM pg_database d WHERE d.datname = current_database())) AS owner
       FROM pg_roles r WHERE r.rolname = $1`,
    [name],
  )
  const row = r.rows[0]
  if (!row) throw new Error(`角色不存在：${name}`)
  return row
}

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

beforeEach(() => {
  mockGetDb.mockReset()
  vi.unstubAllEnvs()
})

describe('GET /api/health（真实 PGlite，全量迁移）', () => {
  it('FRZ-09 商户后台入口在真实库上返回 200，响应体恰为 { ok, db }；夹具里的连接身份是 app_auth，登录角色不是库所有者或超级用户', async () => {
    const db = entryDb(t.db, DB_ENTRIES.admin.roles)
    mockGetDb.mockResolvedValue(db)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await GET()
    const body = (await response.json()) as Record<string, unknown>

    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, db: 'ok' })
    for (const key of ['login', 'role', 'roles', 'profile']) expect(body).not.toHaveProperty(key)
    expect(db.calls).toEqual(['asAuth'])

    // 响应体不再带身份：在夹具里沿同一条 asAuth({}) 路径直接探身份，保留“不是库所有者或超级用户”的安全断言
    const probed = await t.db.asAuth({}, (tx) =>
      tx.query<{ login: string; role: string }>('SELECT session_user::text AS login, current_user::text AS role'),
    )
    const identity = probed.rows[0]
    expect(identity?.role).toBe('app_auth')
    const login = String(identity?.login)
    expect(login).not.toBe('app_owner')
    expect(login).not.toBe('postgres')
    for (const name of [login, 'app_auth']) {
      const flags = await roleFlags(name)
      expect(flags, name).toEqual({ rolsuper: false, rolbypassrls: false, owner: false })
    }
  })

  it('FRZ-09 回归：商户后台入口里不带 actor 的 asTenant 在真实库上会报错，健康检查不能再依赖它', async () => {
    await expect(t.db.asTenant({ tenantId: '00000000-0000-4000-8000-000000000000' }, (tx) => tx.query('SELECT 1'))).rejects.toThrow(/actor 必填/)
  })

  it('FRZ-09 买家端入口（只有 app_public）在真实库上返回 200，响应体恰为 { ok, db }，库里的 app_public 不是所有者或超级用户', async () => {
    const db = entryDb(t.db, DB_ENTRIES.edge.roles)
    mockGetDb.mockResolvedValue(db)

    const response = await GET()
    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, db: 'ok' })
    for (const key of ['login', 'role', 'roles', 'profile']) expect(body).not.toHaveProperty(key)
    expect(db.calls).toEqual(['asPublic'])
    expect(await roleFlags('app_public')).toEqual({ rolsuper: false, rolbypassrls: false, owner: false })
  })

  it('FRZ-09 只开放 app_user 的入口在真实库上返回 503，不碰任何事务入口', async () => {
    const db = entryDb(t.db, ['app_user'])
    mockGetDb.mockResolvedValue(db)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await GET()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, db: 'down' })
    expect(db.calls).toEqual([])
  })

  it('FIX-FRZ-09-HEALTH 入口的 asAuth 实际以库所有者身份执行（身份配错）时在真实库上 fail closed：503，身份只进服务端日志', async () => {
    const db = entryDb(t.db, DB_ENTRIES.admin.roles)
    // 模拟配置错误：asAuth 没切到 app_auth，事务以库所有者身份跑
    db.asAuth = ((_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
      db.calls.push('asAuth')
      return t.admin.transaction((tx) => fn(tx))
    }) as Db['asAuth']
    mockGetDb.mockResolvedValue(db)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    const owner = (await t.admin.query<{ role: string }>('SELECT current_user::text AS role')).rows[0]?.role
    expect(owner).toBeTruthy()
    expect(owner).not.toBe('app_auth')

    const response = await GET()
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(JSON.parse(text)).toEqual({ ok: false, db: 'down' })
    expect(text).not.toContain(String(owner))
    expect(db.calls).toEqual(['asAuth'])
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })
})
