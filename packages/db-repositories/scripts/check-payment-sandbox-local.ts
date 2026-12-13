// 本机只读检查：APP_PROFILE=local DATABASE_URL=<本机 worker 登录串> node packages/db-repositories/scripts/check-payment-sandbox-local.ts <tenantId> <connectionId>
import { AppError } from '@platform/core'
import { connectFromEnv, DB_ENTRIES } from '@platform/db'
import { assertUuidInput } from '../src/helpers.ts'
import { readRecordedSandboxSuccess } from '../src/payment-sandbox-evidence.ts'

function localWorkerUrl(raw: string): string {
  // 按原文限定单一显式回环地址及单层库名，不让 URL 归一化移除路径段、查询串或片段。
  const explicitLoopback = /^postgres(?:ql)?:\/\/app_login_worker(?::[^@/?#\s\\]*)?@(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/[a-zA-Z0-9_-]+$/
  const url = URL.parse(raw)
  if (!explicitLoopback.test(raw) || !url || url.username !== DB_ENTRIES.worker.login) throw new AppError('invalid_input', '本机 worker 连接格式错误')
  return url.href
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length !== 2) throw new AppError('invalid_input', '需要租户和连接编号')
  const tenantId = assertUuidInput(args[0], 'tenantId')
  const connectionId = assertUuidInput(args[1], 'connectionId')
  if (process.env.APP_PROFILE !== 'local') throw new AppError('forbidden', '仅允许本机检查')
  // pg 也会从进程环境读取连接选项；不接受绕开显式 URL 的设置。
  if (Object.keys(process.env).some((key) => /^PG[A-Z_]/i.test(key)) || (process.env.DB_ENTRY && process.env.DB_ENTRY !== 'worker')) {
    throw new AppError('invalid_input', '不接受额外的连接设置')
  }
  const url = localWorkerUrl(process.env.DATABASE_URL ?? '')
  const db = await connectFromEnv({ entry: 'worker', env: { APP_PROFILE: 'local', DATABASE_URL: url } })
  let result: { hasRecordedSandboxSuccess: boolean }
  try {
    result = await readRecordedSandboxSuccess(db, { tenantId, connectionId })
  } finally {
    await db.close()
  }
  console.log(JSON.stringify(result))
}

main().catch((error: unknown) => {
  // 错误消息可能包含账号、连接串或驱动堆栈；只打印固定文案。
  if (error instanceof AppError && error.code === 'not_found') console.error('未找到支付连接。')
  else if (error instanceof AppError && error.code === 'invalid_input') console.error('请检查两个 UUID 及本机 worker 数据库配置。')
  else if (error instanceof AppError && error.code === 'forbidden') console.error('仅允许 APP_PROFILE=local。')
  else console.error('未能读取本机沙箱记录，请检查本机数据库状态。')
  process.exitCode = 1
})
