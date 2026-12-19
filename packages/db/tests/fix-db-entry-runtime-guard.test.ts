// Wave 4 P0-4 FIX-DB-ENTRY 独立验收测试：
// 1. connectFromEnv 在运行时严格校验 opts 与 opts.entry（Object.hasOwn(DB_ENTRIES, entry)），缺失、空白、大小写错误、
//    未知值、数组或 Object.prototype 属性键（toString / constructor / __proto__）在建连接池与发 SQL 前立即失败关闭；
// 2. 非本机档位（APP_PROFILE !== 'local'，含未设、空串、production、staging、LOCAL）严禁使用全角色入口 all；
// 3. createEntryDb 与 assertAppIdentity 对非法/缺失 entry 同样失败关闭，绝不退化为 createDb 的缺省 all；
// 4. 合法最小权限入口（edge / admin / ops / worker，以及 APP_PROFILE=local 下的 all）按 DB_ENTRIES 精确开放角色与会话守卫；
// 5. @platform/db 包主入口不暴露 createDb / createEntryDb 建库快捷绕过导出。

import { describe, expect, it, vi } from 'vitest'
import type { Driver, Queryable, QueryResult } from '../src/driver.ts'

const FAKE_URL = 'postgres://fix-db-entry-runtime-guard.invalid/app'

const poolSeam = vi.hoisted(() => ({
  createCalls: 0,
  queryCalls: 0,
  target: null as Driver | null,
}))

vi.mock('../src/driver.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/driver.ts')>()
  const FAKE_POOL = Symbol('fix-db-entry-runtime-guard-pool')
  return {
    ...orig,
    createPgPool(config: { connectionString?: string; application_name?: string }) {
      if (config?.connectionString !== FAKE_URL) return orig.createPgPool(config as never)
      poolSeam.createCalls++
      const entry = String(config.application_name ?? '').replace(/^platform-/, '') as keyof typeof import('../src/entries.ts').DB_ENTRIES
      return {
        [FAKE_POOL]: true,
        async query() {
          poolSeam.queryCalls++
          const { DB_ENTRIES } = await import('../src/entries.ts')
          const spec = Object.hasOwn(DB_ENTRIES, entry) ? DB_ENTRIES[entry] : undefined
          return {
            rows: [
              {
                login: spec?.login ?? 'unknown',
                super: false,
                bypassrls: false,
                replication: false,
                inherit: false,
                createrole: false,
                createdb: false,
                owns_tables: 0,
                owns_other: 0,
                direct_grants: 0,
                member_of: [...(spec?.roles ?? [])].sort(),
                inherited: null,
                not_settable: null,
                admin_of: null,
                param_grants: null,
                create_schemas: null,
                create_db: false,
                other_deps: null,
                presets: null,
                lc_messages: 'C',
                row_security: 'on',
                session_replication_role: 'origin',
              },
            ],
          }
        },
        async end() {},
      }
    },
    pgDriver(pool: unknown, opts?: unknown) {
      if (!(pool && typeof pool === 'object' && FAKE_POOL in pool)) return orig.pgDriver(pool as never, opts as never)
      if (!poolSeam.target) throw new Error('test did not configure poolSeam.target')
      return poolSeam.target
    },
  }
})

const dbMainExports = await import('../src/index.ts')
const { assertAppIdentity, connectFromEnv, createEntryDb, DB_ENTRIES } = await import('../src/connect.ts')

const TENANT_ID = 'fdbe1000-0000-4000-8000-000000000001'
const USER_ID = 'fdbe1000-1111-4000-8000-000000000002'
const STAFF_ID = 'fdbe1000-2222-4000-8000-000000000003'

function createSpyDriver(): Driver & { calls: string[] } {
  const calls: string[] = []
  const rejectCall = (tag: string) => {
    calls.push(tag)
    return Promise.reject(new Error(`spyDriver reached: ${tag}`))
  }
  return {
    kind: 'pg',
    calls,
    query: <R>(text: string): Promise<QueryResult<R>> => rejectCall(`query:${text}`) as Promise<QueryResult<R>>,
    exec: (sql: string) => rejectCall(`exec:${sql}`) as Promise<void>,
    execInTransaction: (sql: string) => rejectCall(`execInTx:${sql}`) as Promise<void>,
    transaction: <T>(_fn: (q: Queryable) => Promise<T>) => rejectCall('transaction') as Promise<T>,
    withSessionLock: <T>() => rejectCall('withSessionLock') as Promise<T>,
    close: async () => {},
  }
}

const INVALID_ENTRIES: readonly unknown[] = [
  undefined,
  null,
  '',
  ' ',
  'ADMIN',
  'EDGE',
  ' admin ',
  'unknown',
  'superuser',
  'toString',
  'constructor',
  'valueOf',
  '__proto__',
  123,
  {},
  ['admin'],
]

describe('FIX-DB-ENTRY Wave 4 P0-4：connectFromEnv / createEntryDb / assertAppIdentity 入口参数失败关闭守卫', () => {
  it('包主入口 @platform/db 只暴露 connectFromEnv，不新增 createDb 或 createEntryDb 导出', () => {
    expect(typeof dbMainExports.connectFromEnv).toBe('function')
    expect('createDb' in dbMainExports).toBe(false)
    expect('createEntryDb' in dbMainExports).toBe(false)
  })

  it('connectFromEnv 在 opts 缺失、非普通对象或为数组时，建池前立即拒绝（非空指针 TypeError）', async () => {
    poolSeam.createCalls = 0
    poolSeam.queryCalls = 0

    for (const badOpts of [undefined, null, 'admin', 42, true, ['admin']]) {
      let caught: unknown
      try {
        await connectFromEnv(badOpts as never)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect(caught).not.toBeInstanceOf(TypeError)
      expect((caught as Error).message).toMatch(/entry/)
    }

    expect(poolSeam.createCalls).toBe(0)
    expect(poolSeam.queryCalls).toBe(0)
  })

  it('connectFromEnv 在 opts.entry 缺失、非法或为 Object.prototype 属性键时（即便 APP_PROFILE=local 且有 DATABASE_URL）也在建池前拒绝', async () => {
    poolSeam.createCalls = 0
    poolSeam.queryCalls = 0

    for (const profile of ['production', 'staging', 'local']) {
      for (const badEntry of INVALID_ENTRIES) {
        let caught: unknown
        try {
          await connectFromEnv({
            entry: badEntry as never,
            env: {
              APP_PROFILE: profile,
              DATABASE_URL: FAKE_URL,
            },
          })
        } catch (err) {
          caught = err
        }
        expect(caught).toBeInstanceOf(Error)
        expect(caught).not.toBeInstanceOf(TypeError)
        expect((caught as Error).message).toMatch(/entry/)
      }
    }

    expect(poolSeam.createCalls).toBe(0)
    expect(poolSeam.queryCalls).toBe(0)
  })

  it('connectFromEnv 在非 local 档位（未设、空串、production、staging、test、LOCAL）请求 all 入口时在建池前失败关闭', async () => {
    poolSeam.createCalls = 0
    poolSeam.queryCalls = 0

    for (const nonLocalProfile of [undefined, '', 'production', 'staging', 'test', 'LOCAL', ' local ']) {
      const env: NodeJS.ProcessEnv = { DATABASE_URL: FAKE_URL }
      if (nonLocalProfile !== undefined) {
        env.APP_PROFILE = nonLocalProfile
      }
      await expect(connectFromEnv({ entry: 'all', env })).rejects.toThrow(/APP_PROFILE=local/)
    }

    expect(poolSeam.createCalls).toBe(0)
    expect(poolSeam.queryCalls).toBe(0)
  })

  it('createEntryDb 对缺失、非法或 Object.prototype 属性键 entry 同步失败关闭，绝不退化为 all 角色', () => {
    for (const badEntry of INVALID_ENTRIES) {
      const spy = createSpyDriver()
      let caught: unknown
      try {
        createEntryDb(spy, badEntry as never)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect(caught).not.toBeInstanceOf(TypeError)
      expect((caught as Error).message).toMatch(/entry/)
      expect(spy.calls).toEqual([])
    }
  })

  it('assertAppIdentity 对缺失、非法或 Object.prototype 属性键 entry 在发任何 SQL 查询前失败关闭', async () => {
    let queryCount = 0
    const pool = {
      async query() {
        queryCount++
        return { rows: [] }
      },
    }

    for (const badEntry of INVALID_ENTRIES) {
      let caught: unknown
      try {
        await assertAppIdentity(pool, badEntry as never)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      expect(caught).not.toBeInstanceOf(TypeError)
      expect((caught as Error).message).toMatch(/entry/)
    }

    expect(queryCount).toBe(0)
  })

  it('非 local 进程使用 edge / admin / ops / worker 各自严格受限于最小权限角色边界；仅 APP_PROFILE=local 允许 all', async () => {
    const noop = async () => 'ok'

    // 1. edge: 仅 app_public
    const edgeSpy = createSpyDriver()
    poolSeam.target = edgeSpy
    const edgeDb = await connectFromEnv({
      entry: 'edge',
      env: { APP_PROFILE: 'production', DATABASE_URL: FAKE_URL },
    })
    expect([...edgeDb.roles]).toEqual(['app_public'])
    await expect(edgeDb.asTenant({ tenantId: TENANT_ID, userId: USER_ID, actor: 'MEMBER' }, noop)).rejects.toThrow(/app_user/)
    await expect(edgeDb.asTenant({ tenantId: TENANT_ID, actor: 'SYSTEM' }, noop)).rejects.toThrow(/程序会话/)
    await expect(edgeDb.asAuth({ lookup: { email: 'merchant@example.com' } }, noop)).rejects.toThrow(/app_auth/)
    await expect(edgeDb.asPlatform({ staffId: STAFF_ID, reason: '越权测试理由' }, noop)).rejects.toThrow(/app_platform/)
    await expect(edgeDb.asSystem({ workflowKey: 'edge.probe', runId: 'run-1', tenantId: TENANT_ID }, noop)).rejects.toThrow(/asSystem/)
    expect(edgeSpy.calls).toEqual([])
    await expect(edgeDb.asPublic({ tenantId: TENANT_ID }, noop)).rejects.toThrow(/spyDriver reached: transaction/)
    expect(edgeSpy.calls).toEqual(['transaction'])

    // 2. admin: 仅 app_user (MEMBER) + app_auth
    const adminSpy = createSpyDriver()
    poolSeam.target = adminSpy
    const adminDb = await connectFromEnv({
      entry: 'admin',
      env: { APP_PROFILE: 'production', DATABASE_URL: FAKE_URL },
    })
    expect([...adminDb.roles].sort()).toEqual([...DB_ENTRIES.admin.roles].sort())
    await expect(adminDb.asPublic({ tenantId: TENANT_ID }, noop)).rejects.toThrow(/app_public/)
    await expect(adminDb.asPlatform({ staffId: STAFF_ID, reason: '越权测试理由' }, noop)).rejects.toThrow(/app_platform/)
    await expect(adminDb.asTenant({ tenantId: TENANT_ID, actor: 'SYSTEM' }, noop)).rejects.toThrow(/程序会话/)
    await expect(adminDb.asTenant({ tenantId: TENANT_ID, actor: 'BUYER' }, noop)).rejects.toThrow(/程序会话/)
    await expect(adminDb.asSystem({ workflowKey: 'admin.probe', runId: 'run-1', tenantId: TENANT_ID }, noop)).rejects.toThrow(/asSystem/)
    expect(adminSpy.calls).toEqual([])

    // 3. ops: 仅 app_platform + app_auth
    const opsSpy = createSpyDriver()
    poolSeam.target = opsSpy
    const opsDb = await connectFromEnv({
      entry: 'ops',
      env: { APP_PROFILE: 'production', DATABASE_URL: FAKE_URL },
    })
    expect([...opsDb.roles].sort()).toEqual([...DB_ENTRIES.ops.roles].sort())
    await expect(opsDb.asPublic({ tenantId: TENANT_ID }, noop)).rejects.toThrow(/app_public/)
    await expect(opsDb.asTenant({ tenantId: TENANT_ID, userId: USER_ID, actor: 'MEMBER' }, noop)).rejects.toThrow(/app_user/)
    await expect(opsDb.asTenant({ tenantId: TENANT_ID, actor: 'SYSTEM' }, noop)).rejects.toThrow(/程序会话/)
    await expect(opsDb.asSystem({ workflowKey: 'ops.probe', runId: 'run-1', tenantId: TENANT_ID }, noop)).rejects.toThrow(/asSystem/)
    expect(opsSpy.calls).toEqual([])

    // 4. worker: 仅 app_user + app_platform（不含 app_public、app_auth）
    const workerSpy = createSpyDriver()
    poolSeam.target = workerSpy
    const workerDb = await connectFromEnv({
      entry: 'worker',
      env: { APP_PROFILE: 'production', DATABASE_URL: FAKE_URL },
    })
    expect([...workerDb.roles].sort()).toEqual([...DB_ENTRIES.worker.roles].sort())
    await expect(workerDb.asPublic({ tenantId: TENANT_ID }, noop)).rejects.toThrow(/app_public/)
    await expect(workerDb.asAuth({ lookup: { email: 'worker@example.com' } }, noop)).rejects.toThrow(/app_auth/)
    expect(workerSpy.calls).toEqual([])

    // 5. local + all: 允许开放全部四个角色
    const localAllSpy = createSpyDriver()
    poolSeam.target = localAllSpy
    const localAllDb = await connectFromEnv({
      entry: 'all',
      env: { APP_PROFILE: 'local', DATABASE_URL: FAKE_URL },
    })
    expect([...localAllDb.roles].sort()).toEqual([...DB_ENTRIES.all.roles].sort())
  })
})
