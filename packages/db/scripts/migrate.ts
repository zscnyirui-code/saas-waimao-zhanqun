// 对真实 PostgreSQL 执行迁移。用库所有者（app_owner）的连接串：DATABASE_URL。
//   node packages/db/scripts/migrate.ts status [--json]
//   node packages/db/scripts/migrate.ts up [--json]
// 沙盒里连不了本机端口：由开发服务栈（tools/dev/stack.mjs）在启动时调用，或对这条命令单独申请脱离沙盒。
import pg from 'pg'
import { pgDriver } from '../src/driver.ts'
import { migrateUp, migrationStatus } from '../src/migrations.ts'

const cmd = process.argv[2] ?? 'status'
const json = process.argv.includes('--json')
const url = process.env.DATABASE_URL

function out(obj: unknown, text: string) {
  process.stdout.write(json ? `${JSON.stringify(obj)}\n` : `${text}\n`)
}

async function main(): Promise<number> {
  if (!url) {
    out({ ok: false, error: 'missing DATABASE_URL' }, '缺少 DATABASE_URL（库所有者的连接串）')
    return 2
  }
  const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 10_000 })
  const driver = pgDriver(pool)
  try {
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
      // 应用登录角色的密码不进迁移文件，由这里按环境变量设置
      const appPw = process.env.PG_APP_PASSWORD
      if (appPw) {
        await driver.exec(`ALTER ROLE app_login PASSWORD '${appPw.replace(/'/g, "''")}'`)
      }
      out({ ok: true, ...r }, r.applied.length ? `完成：本次应用 ${r.applied.length} 个，最新 ${r.latest}` : `没有待应用的迁移，最新 ${r.latest ?? '（无）'}`)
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
