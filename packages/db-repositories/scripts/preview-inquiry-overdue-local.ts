// 本机手工预览：APP_PROFILE=local DATABASE_URL=<本机 worker 登录串> node packages/db-repositories/scripts/preview-inquiry-overdue-local.ts <tenantId>
import { AppError } from '@platform/core'
import { connectFromEnv, DB_ENTRIES } from '@platform/db'
import { assertUuidInput } from '../src/helpers.ts'
import { previewOverdueFirstResponses } from '../src/inquiry-first-response-preview.ts'

async function main(): Promise<void> {
  const [arg, ...extra] = process.argv.slice(2)
  if (!arg || extra.length) throw new AppError('invalid_input', '用法：preview-inquiry-overdue-local.ts <tenantId>')
  const tenantId = assertUuidInput(arg, 'tenantId')
  if (process.env.APP_PROFILE !== 'local') throw new AppError('forbidden', '仅允许 APP_PROFILE=local')
  const url = URL.parse(process.env.DATABASE_URL ?? '')
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username !== DB_ENTRIES.worker.login ||
    !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
    /[?#]/.test(url.href)
  ) {
    throw new AppError('invalid_input', 'DATABASE_URL 须指定本机回环 IP、明确库名与 app_login_worker；不接受连接参数')
  }
  const db = await connectFromEnv({ entry: 'worker', env: { ...process.env, DATABASE_URL: url.href } })
  try {
    console.log(JSON.stringify(await previewOverdueFirstResponses(db, { tenantId })))
  } finally {
    await db.close()
  }
}

main().catch((error: unknown) => {
  // 驱动异常可能含连接信息，不把原文写进终端或日志。
  console.error(error instanceof AppError ? error.message : '未取得超时询盘数，请核对本机 worker 连接与数据库状态。')
  process.exitCode = 1
})
