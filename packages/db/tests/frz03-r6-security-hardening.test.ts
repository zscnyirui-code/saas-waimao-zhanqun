// FRZ-03 跨模型安全审查（r6）两项防御加固的独立验收测试（J2-03）：
//   1. 重复 ?host= 查询参数绕过 APP_PROFILE=local 本机限制防护（scram.ts + migrate.ts）；
//   2. assertAppIdentity 运行期 row_security / session_replication_role 与 default_transaction_deferrable 预设兜底校验（connect.ts）。
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { assertAppIdentity, DB_ENTRIES, type DbEntry } from '../src/connect.ts'
import { pgliteDriver, pgliteTypeOptions } from '../src/driver.ts'
import { migrateUp } from '../src/migrations.ts'
import { LOGIN_PASSWORD_ENV, localProfileTargetProblem } from '../src/scram.ts'
import { loadTestMigrations } from '../src/testing.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

// ---------------------------------------------------------------- 1. 重复 ?host= 查询参数绕过 APP_PROFILE=local 防护

const calls = vi.hoisted(() => ({ order: [] as string[], sql: [] as string[] }))

async function runMigrateUp(env: Record<string, string>, opts: { json?: boolean } = {}): Promise<{ out: string; exitCode: unknown; thrown: unknown }> {
  calls.order.length = 0
  calls.sql.length = 0
  const savedEnv = { ...process.env }
  const savedArgv = process.argv
  const savedExit = process.exitCode
  for (const k of ['APP_PROFILE', 'PLATFORM_DB_ONLY_RANGE', 'DATABASE_OWNER_URL', 'DATABASE_URL', ...Object.values(LOGIN_PASSWORD_ENV)]) delete process.env[k]
  Object.assign(process.env, { DATABASE_OWNER_URL: 'postgres://app_owner@127.0.0.1:1/never', ...env })
  process.argv = [savedArgv[0] as string, join(HERE, '..', 'scripts', 'migrate.ts'), 'up', ...(opts.json === false ? [] : ['--json'])]
  let out = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk)
    return true
  })
  let thrown: unknown = null
  let exitCode: unknown
  vi.resetModules()
  vi.doMock('../src/driver.ts', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/driver.ts')>()
    const record = (sql: string): void => {
      calls.order.push(`sql:${sql}`)
      calls.sql.push(sql)
    }
    const fake = {
      kind: 'pg' as const,
      async query(text: string) {
        record(text)
        if (/session_user/.test(text)) return { rows: [{ login: 'app_owner', can_create: true, super: false }], rowCount: 1 }
        return { rows: [], rowCount: 0 }
      },
      async exec(sql: string) {
        record(sql)
      },
      async transaction<T>(fn: (q: unknown) => Promise<T>) {
        return fn(fake)
      },
      async withSessionLock<T>(_key: number, fn: () => Promise<T>) {
        return fn()
      },
      async close() {},
    }
    return { ...real, createPgPool: () => ({ end: async () => {}, on: () => {} }), pgDriver: () => fake }
  })
  vi.doMock('../src/migrations.ts', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/migrations.ts')>()
    return {
      ...real,
      async migrateUp() {
        calls.order.push('migrateUp')
        return { applied: ['0001_init.sql'], latest: '0001_init.sql' }
      },
      async migrationStatus() {
        return { applied: [], pending: [], modified: [], missing: [], latest: null }
      },
    }
  })
  try {
    await import('../scripts/migrate.ts')
  } catch (e) {
    thrown = e
  } finally {
    vi.doUnmock('../src/driver.ts')
    vi.doUnmock('../src/migrations.ts')
    vi.resetModules()
    spy.mockRestore()
    exitCode = process.exitCode
    process.exitCode = savedExit
    process.argv = savedArgv
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k]
    Object.assign(process.env, savedEnv)
  }
  return { out, exitCode, thrown }
}

describe('FRZ-03 r6 重复 ?host= 查询参数绕过 APP_PROFILE=local 防护', () => {
  const REJECTED_CASES: readonly { url: string; hostHint: string }[] = [
    { url: 'postgres://app_owner@127.0.0.1:5432/platform?host=localhost&host=prod-db.example.com', hostHint: 'prod-db.example.com' },
    { url: 'postgres://app_owner@127.0.0.1:5432/platform?host=/tmp&host=10.0.0.8', hostHint: '10.0.0.8' },
    { url: 'postgres://app_owner@127.0.0.1:5432/platform?host=127.0.0.1&host=db.internal:5432', hostHint: 'db.internal' },
    { url: 'postgresql:///platform?host=localhost&host=prod-db.example.com', hostHint: 'prod-db.example.com' },
  ]

  const LOCAL_CONTROL_URLS: readonly string[] = [
    'postgres://app_owner@127.0.0.1:5432/platform?host=localhost&host=127.0.0.1',
    'postgres://app_owner@127.0.0.1:5432/platform?host=/var/run/postgresql',
    'postgres://app_owner@127.0.0.1:5432/platform?host=/tmp&host=[::1]&host=localhost',
    'postgresql:///platform?host=/var/run/postgresql&host=127.0.0.1',
  ]

  for (const { url, hostHint } of REJECTED_CASES) {
    it(`localProfileTargetProblem 拒绝重复 ?host= 绕过：${url}`, () => {
      const problem = localProfileTargetProblem(url, { APP_PROFILE: 'local' })
      expect(typeof problem).toBe('string')
      expect((problem ?? '').trim().length).toBeGreaterThan(0)
      expect(problem).toMatch(/本机档位只能用于本机数据库/)
      expect(problem).toContain(hostHint)
    })

    it(`scripts/migrate.ts 在连库之前拒绝重复 ?host= 绕过：${url}`, async () => {
      const r = await runMigrateUp({ APP_PROFILE: 'local', DATABASE_OWNER_URL: url }, { json: false })
      const reason = `${r.out}\n${r.thrown instanceof Error ? r.thrown.message : String(r.thrown ?? '')}`
      expect(reason).toMatch(/本机档位只能用于本机数据库/)
      expect(reason).toContain(hostHint)
      if (r.thrown === null) expect(r.exitCode).not.toBe(0)
      expect(calls.order).not.toContain('migrateUp')
      expect(calls.sql).toEqual([])
    })
  }

  for (const url of LOCAL_CONTROL_URLS) {
    it(`对照组：全部 ?host= 均为本机地址时放行：${url}`, () => {
      expect(localProfileTargetProblem(url, { APP_PROFILE: 'local' })).toBeNull()
    })
  }

  it('对照组：scripts/migrate.ts 在全部 ?host= 为本机地址时正常迁移', async () => {
    const r = await runMigrateUp({
      APP_PROFILE: 'local',
      DATABASE_OWNER_URL: 'postgres://app_owner@127.0.0.1:5432/platform?host=localhost&host=127.0.0.1',
    })
    expect(r.thrown).toBeNull()
    expect(calls.order).toContain('migrateUp')
    expect(r.exitCode ?? 0).toBe(0)
  })

  it('对照组：非 local 档位不受本机目标限制（APP_PROFILE=production）', () => {
    expect(
      localProfileTargetProblem('postgres://app_owner@127.0.0.1:5432/platform?host=localhost&host=prod-db.example.com', {
        APP_PROFILE: 'production',
      }),
    ).toBeNull()
  })
})

// ---------------------------------------------------------------- 2. assertAppIdentity 运行期与预设参数兜底校验

let pg: PGlite

const as = async (role: string): Promise<{ query: (sql: string) => Promise<{ rows: unknown[] }> }> => {
  await pg.exec(`SET SESSION AUTHORIZATION ${role}`)
  return { query: (sql: string) => pg.query(sql) }
}

const dbName = async (): Promise<string> => ((await pg.query<{ d: string }>('SELECT current_database() AS d')).rows[0] as { d: string }).d
const probeGrants = (entry: DbEntry): string => DB_ENTRIES[entry].roles.map((r) => `GRANT ${r} TO probe_login WITH SET TRUE, INHERIT FALSE;`).join(' ')
const keyListed = (msg: string, key: string): boolean => new RegExp(`(^|[^A-Za-z0-9_.])${key.replace(/\./g, '\\.')}([^A-Za-z0-9_]|$)`).test(msg)

async function probeOutcome(extra: string, opts: { after?: string; entry?: DbEntry } = {}): Promise<Error | null> {
  const entry = opts.entry ?? 'admin'
  try {
    await pg.exec(`SET SESSION AUTHORIZATION postgres; DROP ROLE IF EXISTS probe_login; CREATE ROLE probe_login LOGIN NOINHERIT; ${probeGrants(entry)} ${extra}`)
    try {
      await assertAppIdentity(await as('probe_login'), entry)
      return null
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e))
    }
  } finally {
    await pg.exec(`SET SESSION AUTHORIZATION postgres; ${opts.after ?? ''}`)
    await pg.exec('SET SESSION AUTHORIZATION postgres; REASSIGN OWNED BY probe_login TO app_owner; DROP OWNED BY probe_login; DROP ROLE IF EXISTS probe_login; SET SESSION AUTHORIZATION app_owner;')
  }
}

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector }, ...pgliteTypeOptions })
  await pg.waitReady
  await pg.exec('CREATE ROLE app_owner LOGIN CREATEROLE CREATEDB; CREATE EXTENSION IF NOT EXISTS vector; ALTER SCHEMA public OWNER TO app_owner; SET SESSION AUTHORIZATION app_owner;')
  await migrateUp(pgliteDriver(pg), { files: loadTestMigrations() })
})

afterAll(async () => {
  await pg.close()
})

describe('FRZ-03 r6 assertAppIdentity 运行期安全参数与 default_transaction_deferrable 预设校验', () => {
  it('对照组：默认会话 row_security = on、session_replication_role = origin 且无非法预设时，基准身份通过', async () => {
    const r = (await pg.query<{ rs: string; srr: string }>("SELECT current_setting('row_security') AS rs, current_setting('session_replication_role') AS srr")).rows[0]
    expect(r).toEqual({ rs: 'on', srr: 'origin' })
    expect(await probeOutcome('')).toBeNull()
    await expect(assertAppIdentity(await as('app_login_edge'), 'edge')).resolves.toBeUndefined()
  })

  it('当前会话有效 row_security 不为 on（SET row_security = off）：assertAppIdentity 抛错拒绝启动并指明 row_security', async () => {
    const err = await probeOutcome('SET row_security = off;', { after: 'RESET row_security;' })
    expect(err).toBeInstanceOf(Error)
    const msg = (err as Error).message
    expect(msg).toContain('数据库连接身份 probe_login 不能用于 admin 进程')
    expect(msg).toMatch(/row_security/)
    expect(msg).not.toMatch(/预设参数/)
    // 清理后恢复基准通过
    expect(await probeOutcome('')).toBeNull()
  })

  it('真实登录角色 app_login_edge 在 row_security = off 会话上也拒绝启动，复位后恢复通过', async () => {
    await pg.exec('SET SESSION AUTHORIZATION postgres; SET row_security = off;')
    try {
      const err = await assertAppIdentity(await as('app_login_edge'), 'edge').then(
        () => null,
        (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
      )
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain('数据库连接身份 app_login_edge 不能用于 edge 进程')
      expect((err as Error).message).toMatch(/row_security/)
    } finally {
      await pg.exec('SET SESSION AUTHORIZATION postgres; RESET row_security; SET SESSION AUTHORIZATION app_owner;')
    }
    await expect(assertAppIdentity(await as('app_login_edge'), 'edge')).resolves.toBeUndefined()
  })

  for (const roleMode of ['replica', 'local'] as const) {
    it(`当前会话有效 session_replication_role 为 '${roleMode}'（不为 'origin'）：assertAppIdentity 抛错拒绝启动并指明 session_replication_role`, async () => {
      const err = await probeOutcome(`SET session_replication_role = '${roleMode}';`, { after: 'RESET session_replication_role;' })
      expect(err).toBeInstanceOf(Error)
      const msg = (err as Error).message
      expect(msg).toContain('数据库连接身份 probe_login 不能用于 admin 进程')
      expect(msg).toMatch(/session_replication_role/)
      expect(msg).not.toMatch(/预设参数/)
      expect(await probeOutcome('')).toBeNull()
    })
  }

  it('库级预设 ALTER DATABASE … SET default_transaction_deferrable = on：按 PRESET_FORBIDDEN 拒绝，清理后恢复基准通过', async () => {
    const db = await dbName()
    const err = await probeOutcome(`ALTER DATABASE "${db}" SET default_transaction_deferrable = on;`, {
      after: `ALTER DATABASE "${db}" RESET default_transaction_deferrable;`,
    })
    expect(err).toBeInstanceOf(Error)
    const msg = (err as Error).message
    expect(msg).toContain('数据库连接身份 probe_login 不能用于 admin 进程')
    expect(msg).toMatch(/预设参数/)
    expect(keyListed(msg, 'default_transaction_deferrable'), msg).toBe(true)
    expect(await probeOutcome('')).toBeNull()
  })

  it('全体角色预设 ALTER ROLE ALL SET default_transaction_deferrable = on：按 PRESET_FORBIDDEN 拒绝，清理后恢复基准通过', async () => {
    const err = await probeOutcome('ALTER ROLE ALL SET default_transaction_deferrable = on;', {
      after: 'ALTER ROLE ALL RESET default_transaction_deferrable;',
    })
    expect(err).toBeInstanceOf(Error)
    const msg = (err as Error).message
    expect(msg).toContain('数据库连接身份 probe_login 不能用于 admin 进程')
    expect(msg).toMatch(/预设参数/)
    expect(keyListed(msg, 'default_transaction_deferrable'), msg).toBe(true)
    expect(await probeOutcome('')).toBeNull()
  })
})
