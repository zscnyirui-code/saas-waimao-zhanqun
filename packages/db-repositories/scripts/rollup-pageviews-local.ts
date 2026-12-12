// 本机手工入口：APP_PROFILE=local DATABASE_URL=<本机 worker 登录串> node packages/db-repositories/scripts/rollup-pageviews-local.ts <tenantId> <YYYY-MM-DD> <runId>
// 仅接受明确的回环 IP、库名与 worker 登录；不用所有者凭据，也不启用采集、定时或分区维护。
import { AppError } from '@platform/core'
import { connectFromEnv, DB_ENTRIES } from '@platform/db'
import { rollupStoredPageviewsForUtcDay } from '../src/analytics-rollup.ts'

async function main(): Promise<void> {
  const [tenantId, utcDay, runId, ...extra] = process.argv.slice(2)
  if (!tenantId || !utcDay || !runId || extra.length) throw new AppError('invalid_input', '用法：rollup-pageviews-local.ts <tenantId> <YYYY-MM-DD> <runId>')
  if (process.env.APP_PROFILE !== 'local') throw new AppError('forbidden', '仅允许 APP_PROFILE=local')
  const url = URL.parse(process.env.DATABASE_URL ?? '')
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username !== DB_ENTRIES.worker.login ||
    !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new AppError('invalid_input', 'DATABASE_URL 须指定本机回环 IP、明确库名与 app_login_worker；不接受连接参数')
  }
  const db = await connectFromEnv({ entry: 'worker', env: { ...process.env, DATABASE_URL: url.href } })
  try {
    console.log(JSON.stringify(await rollupStoredPageviewsForUtcDay(db, { tenantId, utcDay, runId })))
  } finally {
    await db.close()
  }
}

main().catch((error: unknown) => {
  // 驱动异常可能含连接信息，不能原样输出。
  console.error(error instanceof AppError ? error.message : '未取得已确认的汇总结果。请核对本机 worker 连接与数据库状态，再按相同租户、日期重试。')
  process.exitCode = 1
})
