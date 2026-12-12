// 人工/运维诊断入口。只接受一个租户 UUID，绝不枚举租户或递送通知。

import { connectFromEnv } from '@platform/db'
import { isValidUuid } from '../src/helpers.ts'
import { readAllChannelsFailedCount } from '../src/notification-failed-count.ts'

const [tenantId, ...extra] = process.argv.slice(2)
if (!tenantId || !isValidUuid(tenantId) || extra.length) {
  console.error('Usage: node packages/db-repositories/scripts/notification-failed-count.ts <tenant-uuid>')
  process.exitCode = 2
} else {
  try {
    const db = await connectFromEnv({ entry: 'worker' })
    try {
      console.log(JSON.stringify(await readAllChannelsFailedCount(db, tenantId)))
    } finally {
      await db.close()
    }
  } catch {
    console.error('无法读取该租户的失败通知数。请核对 worker 数据库入口和可用性。')
    process.exitCode = 1
  }
}
