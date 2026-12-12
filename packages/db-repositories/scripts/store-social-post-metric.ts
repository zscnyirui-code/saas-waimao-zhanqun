// A trusted ingestion worker supplies one already-received observation on stdin; no collection, tenant sweep or scheduled work.
import { AppError } from '@platform/core'
import { connectFromEnv } from '@platform/db'
import { type SocialPostMetricSnapshot, storeSocialPostMetricSnapshot } from '../src/social-post-metric-snapshot.ts'

async function readOne(): Promise<SocialPostMetricSnapshot> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > 2048) throw new AppError('invalid_input', 'Invalid record')
    chunks.push(bytes)
  }
  try {
    const record = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const keys = ['clicks', 'day', 'engagements', 'fetchedAt', 'postId', 'reach', 'tenantId']
    if (record && typeof record === 'object' && !Array.isArray(record) && Object.keys(record).sort().join(',') === keys.join(',')) return record
  } catch {
    // Never print the supplied payload or driver details.
  }
  throw new AppError('invalid_input', 'Invalid record')
}
try {
  const data = await readOne()
  const db = await connectFromEnv({ entry: 'worker' })
  try {
    console.log(JSON.stringify(await storeSocialPostMetricSnapshot(db, data)))
  } finally {
    await db.close()
  }
} catch (error) {
  process.stderr.write(`${error instanceof AppError ? error.code : 'snapshot_not_confirmed'}\n`)
  process.exitCode = 1
}
