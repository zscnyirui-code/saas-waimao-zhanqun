// 对真实 PostgreSQL 执行迁移。用库所有者（app_owner）的连接串：DATABASE_OWNER_URL。
//   node packages/db/scripts/migrate.ts status [--json]
//   node packages/db/scripts/migrate.ts up [--json]
// 沙盒里连不了本机端口：由开发服务栈（tools/dev/stack.mjs）在启动时调用，或对这条命令单独申请脱离沙盒。
// 这个脚本永远应用全部迁移：只验证某一段编号是测试的事（PLATFORM_DB_ONLY_RANGE），带着那个变量来会被拒绝。
import { createPgPool, pgDriver } from '../src/driver.ts'
import { migrateUp, migrationStatus } from '../src/migrations.ts'
import { alterRolePasswordSql } from '../src/scram.ts'

const cmd = process.argv[2] ?? 'status'
const json = process.argv.includes('--json')
const url = process.env.DATABASE_OWNER_URL

/** 各登录角色的口令从这些环境变量来；没设的不动 */
const LOGIN_PASSWORD_ENV: Record<string, string> = {
  app_login: 'PG_APP_PASSWORD',
  app_login_edge: 'PG_EDGE_PASSWORD',
  app_login_admin: 'PG_ADMIN_PASSWORD',
  app_login_ops: 'PG_OPS_PASSWORD',
  app_login_worker: 'PG_WORKER_PASSWORD',
}

function out(obj: unknown, text: string) {
  process.stdout.write(json ? `${JSON.stringify(obj)}\n` : `${text}\n`)
}

async function main(): Promise<number> {
  if (process.env.PLATFORM_DB_ONLY_RANGE) {
    out({ ok: false, error: 'PLATFORM_DB_ONLY_RANGE is set' }, '环境里设着 PLATFORM_DB_ONLY_RANGE：那是测试用的，对真实库只应用一部分迁移会把库卡死。去掉它再运行。')
    return 2
  }
  if (!url) {
    out({ ok: false, error: 'missing DATABASE_OWNER_URL' }, '缺少 DATABASE_OWNER_URL（库所有者的连接串）。应用用的 DATABASE_URL 是另一个身份，不能拿来跑迁移。')
    return 2
  }
  const pool = createPgPool({ connectionString: url, max: 3, connectionTimeoutMillis: 10_000 })
  const driver = pgDriver(pool)
  try {
    const who = await driver.query<{ login: string; can_create: boolean; super: boolean }>(
      "SELECT session_user::text AS login, has_schema_privilege(session_user, 'public', 'CREATE') AS can_create, (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) AS super",
    )
    const me = who.rows[0]
    if (!me?.can_create) {
      out({ ok: false, error: 'not the owner' }, `连接身份 ${me?.login ?? '?'} 不能在 public 里建表：迁移要用库所有者的连接串（DATABASE_OWNER_URL）。`)
      return 2
    }
    if (me.super) {
      out({ ok: false, error: 'superuser' }, `连接身份 ${me.login} 是超级用户：迁移要以不带超级权限的库所有者执行，这样“所有者也受行级安全约束”才是真的。`)
      return 2
    }
    if (cmd === 'status') {
      const s = await migrationStatus(driver)
      out(
        { ok: s.modified.length === 0 && s.missing.length === 0, ...s },
        [
          `已应用 ${s.applied.length} 个，最新：${s.latest ?? '（无）'}`,
          `待应用 ${s.pending.length} 个${s.pending.length ? `：${s.pending.join('、')}` : ''}`,
          s.modified.length ? `⚠ 已应用但被修改：${s.modified.join('、')}` : '',
          s.missing.length ? `⚠ 库里有、仓库里没有：${s.missing.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      return s.modified.length || s.missing.length ? 5 : 0
    }
    if (cmd === 'up') {
      const r = await migrateUp(driver, {
        onApply: (name, ms) => {
          if (!json) process.stdout.write(`已应用 ${name}（${ms} 毫秒）\n`)
        },
      })
      // 登录角色的口令不进迁移文件，由这里按环境变量设置；发给服务器的是摘要，不是明文。
      // app_login 能切到全部三个行级安全角色，只给本机开发和测试用：不是本机环境（APP_PROFILE 不是 local）时
      // 不给它设口令，并且禁止它登录——线上每类进程只用自己的登录角色。
      const local = (process.env.APP_PROFILE ?? 'local') === 'local'
      const set: string[] = []
      for (const [role, envName] of Object.entries(LOGIN_PASSWORD_ENV)) {
        const pw = process.env[envName]
        if (!pw) continue
        if (role === 'app_login' && !local) throw new Error(`APP_PROFILE=${process.env.APP_PROFILE} 时不能给 app_login 设口令（它只给本机开发和测试用）；请去掉 ${envName}`)
        await driver.exec(alterRolePasswordSql(role, pw))
        set.push(role)
      }
      if (!local) await driver.exec('ALTER ROLE app_login NOLOGIN')
      out(
        { ok: true, ...r, passwords_set: set, app_login_disabled: !local },
        r.applied.length ? `完成：本次应用 ${r.applied.length} 个，最新 ${r.latest}` : `没有待应用的迁移，最新 ${r.latest ?? '（无）'}`,
      )
      return 0
    }
    out({ ok: false, error: `unknown command ${cmd}` }, `未知命令：${cmd}（可用：status、up）`)
    return 2
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    out({ ok: false, error: msg }, `失败：${msg}`)
    return 1
  } finally {
    await driver.close().catch(() => {})
  }
}

process.exitCode = await main()
