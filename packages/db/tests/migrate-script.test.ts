// 迁移脚本与本机工具的口令档位（FRZ-03 第四轮审查 L5、L16）。
//   - scripts/migrate.ts：把驱动与迁移器换成记录调用的假实现，真的跑一遍脚本，看它在什么时候失败、发了哪些 SQL；
//   - tools/dev/with-db-env.mjs、tools/dev/db-reset.mjs：把脚本原样拷进临时目录，配上假的口令文件、假的 psql、假的迁移脚本，
//     只看它们传给下一步的环境里 APP_PROFILE 是什么（不连任何数据库，也不碰项目里的 .data 与工程状态）。
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOGIN_PASSWORD_ENV } from '../src/scram.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')

// ---------------------------------------------------------------- scripts/migrate.ts

const calls = vi.hoisted(() => ({ order: [] as string[], sql: [] as string[] }))

vi.mock('../src/driver.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/driver.ts')>()
  const record = (sql: string): void => {
    calls.order.push(`sql:${sql}`)
    calls.sql.push(sql)
  }
  const fake = {
    kind: 'pg' as const,
    async query(text: string) {
      record(text)
      // 连接身份检查：库所有者、能在 public 里建表、不是超级用户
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

vi.mock('../src/migrations.ts', async (importOriginal) => {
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

const PASSWORDS = { PG_APP_PASSWORD: 'p0-明文口令', PG_EDGE_PASSWORD: 'p1-明文口令', PG_ADMIN_PASSWORD: 'p2-明文口令', PG_OPS_PASSWORD: 'p3-明文口令', PG_WORKER_PASSWORD: 'p4-明文口令' }

/** 以给定环境真的执行一遍 `migrate.ts up --json`（json: false 时不带 --json，看给人读的输出）；返回输出、退出码，以及脚本没接住的异常 */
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
  try {
    await import('../scripts/migrate.ts')
  } catch (e) {
    thrown = e
  } finally {
    spy.mockRestore()
    exitCode = process.exitCode
    process.exitCode = savedExit
    process.argv = savedArgv
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k]
    Object.assign(process.env, savedEnv)
  }
  return { out, exitCode, thrown }
}

describe('L5 L16 scripts/migrate.ts 的口令档位', () => {
  it('L16 先算口令计划、先失败后动库：APP_PROFILE 没设却给了 PG_APP_PASSWORD 时，一个迁移都不应用，也不改任何角色', async () => {
    const r = await runMigrateUp({ ...PASSWORDS })
    expect(calls.order).not.toContain('migrateUp')
    expect(calls.sql.filter((s) => /ALTER\s+ROLE/i.test(s))).toEqual([])
    // 失败要说清原因：要么脚本以非 0 退出并输出原因，要么直接抛出
    const reason = `${r.out}\n${r.thrown instanceof Error ? r.thrown.message : String(r.thrown ?? '')}`
    expect(reason).toMatch(/APP_PROFILE/)
    if (r.thrown === null) expect(r.exitCode).not.toBe(0)
  })

  it('L5 L16 本机档位：app_login 用 ALTER ROLE app_login LOGIN PASSWORD 恢复登录（以前跑成 NOLOGIN 的也能恢复），其余登录角色照常设口令；明文不进 SQL', async () => {
    const r = await runMigrateUp({ ...PASSWORDS, APP_PROFILE: 'local' })
    expect(r.thrown).toBeNull()
    expect(calls.order).toContain('migrateUp')
    const alters = calls.sql.filter((s) => /ALTER\s+ROLE/i.test(s))
    expect(alters.some((s) => /^ALTER ROLE app_login (WITH )?LOGIN PASSWORD 'SCRAM-SHA-256\$/.test(s)), alters.join('\n')).toBe(true)
    for (const role of ['app_login_edge', 'app_login_admin', 'app_login_ops', 'app_login_worker']) {
      expect(alters.some((s) => new RegExp(`^ALTER ROLE ${role} .*PASSWORD 'SCRAM-SHA-256\\$`).test(s)), role).toBe(true)
    }
    expect(alters.filter((s) => /NOLOGIN/i.test(s))).toEqual([])
    for (const pw of Object.values(PASSWORDS)) expect(calls.sql.join('\n')).not.toContain(pw)
    expect(r.exitCode ?? 0).toBe(0)
  })

  it('L16 非本机档位：迁移照常应用，app_login 被禁止登录，其余登录角色照常设口令（对照）', async () => {
    const { PG_APP_PASSWORD: _drop, ...rest } = PASSWORDS
    const r = await runMigrateUp({ ...rest, APP_PROFILE: 'production' })
    expect(r.thrown).toBeNull()
    expect(calls.order).toContain('migrateUp')
    expect(calls.sql).toContain('ALTER ROLE app_login NOLOGIN')
    expect(calls.sql.some((s) => /^ALTER ROLE app_login_edge .*PASSWORD 'SCRAM-SHA-256\$/.test(s))).toBe(true)
    expect(r.exitCode ?? 0).toBe(0)
  })
})

// 第六轮决定 6（第五轮 L2）：本机档位会把 app_login 从 NOLOGIN 改回 LOGIN；误把 APP_PROFILE=local 带到别的库上，
// 就会重新打开能切到三个角色的全功能登录角色。所以本机档位只认本机的连接目标，否则在连库之前报错退出。
describe('L2 scripts/migrate.ts：本机档位只能用于本机数据库', () => {
  const REMOTE = ['postgres://app_owner@db.example.com:5432/platform', 'postgres://app_owner@10.1.2.3:5432/platform']
  const LOCAL = [
    'postgres://app_owner@127.0.0.1:54329/platform',
    'postgres://app_owner@localhost:54329/platform',
    'postgres://app_owner@[::1]:54329/platform',
    // Unix 套接字路径的两种写法（libpq 与 node-postgres 都认）：主机写成 %2F 编码的路径，或用 host 参数给出路径
    'postgres://app_owner@%2Fvar%2Frun%2Fpostgresql/platform',
    'postgresql:///platform?host=/var/run/postgresql',
  ]
  /** 失败要说清原因：要么脚本以非 0 退出并输出原因，要么直接抛出。看的是给人读的输出（不带 --json，--json 时 error 字段怎么写决定没规定） */
  const failedWith = (r: { out: string; exitCode: unknown; thrown: unknown }, pattern: RegExp): void => {
    const reason = `${r.out}\n${r.thrown instanceof Error ? r.thrown.message : String(r.thrown ?? '')}`
    expect(reason).toMatch(pattern)
    if (r.thrown === null) expect(r.exitCode).not.toBe(0)
  }

  for (const url of REMOTE) {
    it(`L2 APP_PROFILE=local 却连 ${new URL(url).hostname}：在连库之前报错退出（“本机档位只能用于本机数据库”），一个迁移都不应用、哪个角色都不改、一条 SQL 都不发`, async () => {
      const r = await runMigrateUp({ ...PASSWORDS, APP_PROFILE: 'local', DATABASE_OWNER_URL: url }, { json: false })
      failedWith(r, /本机档位只能用于本机数据库/)
      expect(calls.order).not.toContain('migrateUp')
      expect(calls.sql).toEqual([])
    })
  }

  it('L2 APP_PROFILE=local 连非本机的库，即使没给任何登录角色的口令也一样拒绝（不只在设口令时才查）', async () => {
    const r = await runMigrateUp({ APP_PROFILE: 'local', DATABASE_OWNER_URL: REMOTE[0] as string }, { json: false })
    failedWith(r, /本机档位只能用于本机数据库/)
    expect(calls.order).not.toContain('migrateUp')
    expect(calls.sql).toEqual([])
  })

  for (const url of LOCAL) {
    it(`L2 APP_PROFILE=local 连本机（${url}）：照常迁移并恢复 app_login 的登录`, async () => {
      const r = await runMigrateUp({ ...PASSWORDS, APP_PROFILE: 'local', DATABASE_OWNER_URL: url })
      expect(r.thrown).toBeNull()
      expect(r.out).not.toMatch(/本机档位只能用于本机数据库/)
      expect(calls.order).toContain('migrateUp')
      expect(calls.sql.some((s) => /^ALTER ROLE app_login (WITH )?LOGIN PASSWORD 'SCRAM-SHA-256\$/.test(s))).toBe(true)
      expect(r.exitCode ?? 0).toBe(0)
    })
  }

  it('L2 非本机档位连远程库照常迁移（对照：限制只针对本机档位）', async () => {
    const { PG_APP_PASSWORD: _drop, ...rest } = PASSWORDS
    const r = await runMigrateUp({ ...rest, APP_PROFILE: 'production', DATABASE_OWNER_URL: REMOTE[0] as string })
    expect(r.thrown).toBeNull()
    expect(calls.order).toContain('migrateUp')
    expect(calls.sql).toContain('ALTER ROLE app_login NOLOGIN')
    expect(r.exitCode ?? 0).toBe(0)
  })
})

// ---------------------------------------------------------------- tools/dev 下的两个本机工具

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** 临时目录里摆出与项目相同的相对布局：tools/dev/<脚本>、.data/secrets.json（假口令） */
function sandboxWith(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'dbtool-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'tools', 'dev'), { recursive: true })
  copyFileSync(join(ROOT, 'tools', 'dev', script), join(dir, 'tools', 'dev', script))
  mkdirSync(join(dir, '.data'), { recursive: true })
  const fake = (name: string): string => `fake-${name}-0000`
  writeFileSync(
    join(dir, '.data', 'secrets.json'),
    JSON.stringify({
      pg_superuser_password: fake('su'),
      pg_owner_password: fake('owner'),
      pg_app_password: fake('app'),
      pg_edge_password: fake('edge'),
      pg_admin_password: fake('admin'),
      pg_ops_password: fake('ops'),
      pg_worker_password: fake('worker'),
      session_secret: fake('session'),
      field_encryption_key: fake('fek'),
    }),
  )
  return dir
}

/** 传给子进程的环境：不带 APP_PROFILE，也不带测试自己的编号段变量 */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  for (const k of ['APP_PROFILE', 'PLATFORM_DB_ONLY_RANGE', 'TEST_DB', 'DATABASE_URL', 'DATABASE_OWNER_URL']) delete env[k]
  return env
}

describe('L5 本机工具显式传 APP_PROFILE=local', () => {
  it('L5 tools/dev/with-db-env.mjs：注入给命令的环境里 APP_PROFILE=local（调用者没设也一样）', () => {
    const dir = sandboxWith('with-db-env.mjs')
    const r = spawnSync(process.execPath, [join(dir, 'tools', 'dev', 'with-db-env.mjs'), '--', process.execPath, '-e', 'process.stdout.write(String(process.env.APP_PROFILE))'], {
      cwd: dir,
      env: cleanEnv(),
      encoding: 'utf8',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toBe('local')
  })

  // 第六轮决定 12（第五轮 L10）：调用者设了非 local 的 APP_PROFILE 时，with-db-env 退出码为 2、拒绝运行
  it('L10 tools/dev/with-db-env.mjs：调用者设了非 local 的 APP_PROFILE（production、staging）时退出码为 2，被包装的命令没有执行', () => {
    for (const profile of ['production', 'staging']) {
      const dir = sandboxWith('with-db-env.mjs')
      const marker = join(dir, 'ran.txt')
      const r = spawnSync(
        process.execPath,
        [join(dir, 'tools', 'dev', 'with-db-env.mjs'), '--', process.execPath, '-e', "require('node:fs').writeFileSync(process.argv[1], 'ran'); process.stdout.write('ran')", marker],
        { cwd: dir, env: { ...cleanEnv(), APP_PROFILE: profile }, encoding: 'utf8' },
      )
      expect(r.status, `${profile}：${r.stderr}`).toBe(2)
      expect(r.stdout, profile).toBe('')
      expect(existsSync(marker), profile).toBe(false)
    }
  })

  it('L10 tools/dev/with-db-env.mjs：调用者显式设 APP_PROFILE=local 时照常运行（对照）', () => {
    const dir = sandboxWith('with-db-env.mjs')
    const r = spawnSync(process.execPath, [join(dir, 'tools', 'dev', 'with-db-env.mjs'), '--', process.execPath, '-e', 'process.stdout.write(String(process.env.APP_PROFILE))'], {
      cwd: dir,
      env: { ...cleanEnv(), APP_PROFILE: 'local' },
      encoding: 'utf8',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toBe('local')
  })

  it('L5 tools/dev/db-reset.mjs：交给迁移脚本的环境里 APP_PROFILE=local（调用者没设也一样）', () => {
    const dir = sandboxWith('db-reset.mjs')
    const port = '54999'
    // 端口上“确实是本项目的库”：postmaster.pid 第 1 行是一个活着的进程号，第 4 行是端口
    mkdirSync(join(dir, '.data', 'pg'), { recursive: true })
    writeFileSync(join(dir, '.data', 'pg', 'postmaster.pid'), `${process.pid}\n${join(dir, '.data', 'pg')}\n0\n${port}\n`)
    // 假的 psql：吞掉输入，回答 0
    mkdirSync(join(dir, '.tools', 'pg', 'bin'), { recursive: true })
    writeFileSync(join(dir, '.tools', 'pg', 'bin', 'psql'), '#!/bin/sh\ncat > /dev/null\necho 0\n')
    chmodSync(join(dir, '.tools', 'pg', 'bin', 'psql'), 0o755)
    // 假的迁移脚本：把收到的 APP_PROFILE 写进探针文件，然后报告成功
    const probe = join(dir, 'profile.txt')
    mkdirSync(join(dir, 'packages', 'db', 'scripts'), { recursive: true })
    writeFileSync(
      join(dir, 'packages', 'db', 'scripts', 'migrate.ts'),
      "const fs = require('node:fs')\nfs.writeFileSync(process.env.DB_TOOL_PROBE_OUT, String(process.env.APP_PROFILE))\nprocess.stdout.write(JSON.stringify({ ok: true, applied: [], latest: null }) + '\\n')\n",
    )
    const r = spawnSync(process.execPath, [join(dir, 'tools', 'dev', 'db-reset.mjs'), '--yes-drop-local-dev-db'], {
      cwd: dir,
      env: cleanEnv({ PGPORT: port, PGDATABASE: 'platform', DB_TOOL_PROBE_OUT: probe }),
      encoding: 'utf8',
    })
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0)
    expect(readFileSync(probe, 'utf8')).toBe('local')
  })
})
