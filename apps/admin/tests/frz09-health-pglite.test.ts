// FRZ-09 健康检查（不 mock 数据库）：用 @platform/db/testing 的进程内 PGlite（已跑完全量迁移），让 route 的 GET 真的跑一个事务。
//
// 局限（如实写明）：
//   1. @platform/db 的主入口不导出 createDb，测试工具只给出 entry 为 'all' 的 Db（四个角色全开）。这里把它包成“商户后台入口”：
//      roles 取 DB_ENTRIES.admin.roles（app_user + app_auth），asAuth 与 asTenant 原样转给真实 Db（asTenant 不带 actor 时由真实代码报“actor 必填”），
//      asPublic / asPlatform / asSystem 按真实 admin 入口的行为拒绝。所以“入口开放哪些角色”这一层是模拟的，事务、角色切换和 RLS 是真实的。
//   2. 夹具的登录角色是 app_login（不是线上的 app_login_admin），所以只断言 login 不是库所有者或超级用户，不断言具体登录名。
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
  it('FRZ-09 商户后台入口在真实库上返回 200，切到 app_auth，不是库所有者或超级用户', async () => {
    const db = entryDb(t.db, DB_ENTRIES.admin.roles)
    mockGetDb.mockResolvedValue(db)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await GET()
    const body = (await response.json()) as Record<string, unknown>

    errors.mockRestore()
    expect(body).toMatchObject({ ok: true, db: 'ok', role: 'app_auth', roles: ['app_user', 'app_auth'], profile: 'local' })
    expect(response.status).toBe(200)
    expect(db.calls).toEqual(['asAuth'])

    const login = String(body.login)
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

  it('FRZ-09 买家端入口（只有 app_public）在真实库上返回 200，切到 app_public', async () => {
    const db = entryDb(t.db, DB_ENTRIES.edge.roles)
    mockGetDb.mockResolvedValue(db)

    const response = await GET()
    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: true, db: 'ok', role: 'app_public', roles: ['app_public'] })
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
})
