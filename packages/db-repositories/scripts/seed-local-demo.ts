// P1-1 本机演示租户种子 CLI：
//   node packages/db-repositories/scripts/seed-local-demo.ts [--json]
// 仅在 APP_PROFILE 未设、local 或 test 时写入演示租户、OWNER/ADMIN 成员、3 个产品与 2 条询盘（全部 ON CONFLICT DO NOTHING）。
// 需要带 app_platform 权限的连接（如 DB_ENTRY=worker 或 DB_ENTRY=all）和 DATABASE_URL。

import { connectFromEnv } from '@platform/db'
import { isLocalDemoSeedAllowed, seedLocalDemoTenant } from '../src/local-demo-seed.ts'

const json = process.argv.includes('--json')

function out(obj: unknown, text: string) {
  process.stdout.write(json ? `${JSON.stringify(obj)}\n` : `${text}\n`)
}

async function main(): Promise<number> {
  if (!isLocalDemoSeedAllowed(process.env.APP_PROFILE)) {
    const profile = process.env.APP_PROFILE ?? ''
    out({ ok: true, seeded: false, skippedReason: 'profile_not_allowed', appProfile: profile }, `已跳过本机演示种子：当前 APP_PROFILE=${profile}`)
    return 0
  }

  if (!process.env.DATABASE_URL) {
    out({ ok: false, error: 'missing DATABASE_URL' }, '缺少 DATABASE_URL：请提供本机数据库连接串（DB_ENTRY=worker 或 all）。')
    return 2
  }

  const entry = process.env.DB_ENTRY === 'all' ? 'all' : 'worker'
  const db = await connectFromEnv({ entry, env: process.env })
  try {
    const res = await seedLocalDemoTenant(db)
    out(
      { ok: true, ...res },
      res.seeded
        ? `本机演示种子完成：租户 ${res.tenantId}，成员 ${res.members.length} 个，新增产品 ${res.productsInserted} 个，新增询盘 ${res.inquiriesInserted} 条`
        : `已跳过本机演示种子：${res.skippedReason ?? 'unknown'}`,
    )
    return 0
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    out({ ok: false, error: msg }, `本机演示种子失败：${msg}`)
    return 1
  } finally {
    await db.close().catch(() => {})
  }
}

process.exitCode = await main()
