// I6-04：离线补录合成凭证。只调用记录和查询接口，不创建备份、不执行恢复。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const first = '16ad0000-0000-4000-8000-000000000001'
const second = '16ad0000-0000-4000-8000-000000000002'
const review = { staffId: first, reason: '核对两季度恢复演练记录' }
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await t.db.asPlatform({ staffId: first, reason: '准备合成演练人员' }, async (tx) => {
    await tx.query(
      `INSERT INTO user_account(id,email,display_name,email_verified_at)
       VALUES ($1,'one@drill.example','Operator One',now()),($2,'two@drill.example','Operator Two',now())`,
      [first, second],
    )
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS'), ($2,'OPERATIONS')", [first, second])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

function service() {
  return createSecurityAndObservabilityService({ db: createEntryDb(t.appDriver, 'ops') })
}

// 独立核对摘要没有返回的恢复点、起止时间和执行人；审计按目标逐一对应，不只统计条数。
async function receipts() {
  return t.db.asPlatform(review, async (tx) => {
    const records = await tx.query(
      `SELECT id, recovery_point, started_at, finished_at, performed_by
       FROM drill_record WHERE kind='BACKUP_RESTORE' ORDER BY finished_at DESC`,
    )
    const events = await tx.query(
      `SELECT id, target_id, target_type, actor_type, staff_id, access_reason, metadata
       FROM audit_log WHERE action='i6.drill.backup_restore' ORDER BY id`,
    )
    return { records: records.rows, events: events.rows }
  })
}

it('补录按结束时间排序；同一快照复测通过后仍保留失败及每笔独立审计', async () => {
  const writer = service()
  const snapshot = '2025-06-29T00:00:00+08:00'
  // 先倒序补两次快照及上一季 PITR，最后补入另一人同期的长任务。
  // 按录入时间、开始时间或恢复点排序都会得到错误顺序。
  async function record(
    staffId: string,
    reason: string,
    type: 'PITR' | 'SNAPSHOT',
    point: string,
    start: string,
    finish: string,
    durationSeconds: number,
    failure?: string,
  ) {
    const dataVerified = failure === undefined
    const outcome = dataVerified ? 'PASSED' : 'FAILED'
    const input = {
      backupType: type,
      recoveryPoint: new Date(point),
      startedAt: new Date(start),
      finishedAt: new Date(finish),
      outcome,
      dataVerified,
      findings: failure,
    } as const
    const { id, durationSeconds: reported } = await writer.recordBackupRestoreDrill({ staffId, reason }, input)
    expect(reported).toBe(durationSeconds)
    return {
      summary: { id, kind: 'BACKUP_RESTORE', breachIncidentId: null, backupType: type, outcome, dataVerified, durationSeconds, findings: failure ?? null },
      record: { id, recovery_point: new Date(point), started_at: new Date(start), finished_at: new Date(finish), performed_by: staffId },
      event: {
        target_id: id,
        target_type: 'drill_record',
        actor_type: 'STAFF',
        staff_id: staffId,
        access_reason: reason,
        metadata: { backupType: type, outcome, durationSeconds },
      },
    }
  }

  const retry = await record(first, '二季度快照复测', 'SNAPSHOT', snapshot, '2025-06-30T23:50:07+08:00', '2025-06-30T23:59:59+08:00', 592)
  const failed = await record(
    first,
    '二季度快照初测',
    'SNAPSHOT',
    snapshot,
    '2025-06-30T23:45:00+08:00',
    '2025-06-30T23:49:13+08:00',
    253,
    '样本计数不符，核对清单后复测',
  )
  const prior = await record(second, '一季度跨日记录', 'PITR', '2025-03-29T20:00:00Z', '2025-03-29T23:59:17Z', '2025-03-30T00:09:48Z', 631)
  const parallel = await record(second, '二季度时间点复核', 'PITR', '2025-06-28T08:00:00Z', '2025-06-30T23:40:00+08:00', '2025-06-30T23:55:30+08:00', 930)
  const ordered = [retry, parallel, failed, prior]
  const expected = ordered.map(({ summary }) => summary)
  expect(new Set(expected.map(({ id }) => id)).size).toBe(4)

  const before = await receipts()
  expect(before.records).toEqual(ordered.map(({ record }) => record))
  expect(before.events).toHaveLength(4)
  for (const { event } of ordered) {
    const matches = before.events.filter((row) => row.target_id === event.target_id)
    expect(matches).toEqual([{ id: expect.any(String), ...event }])
  }

  const reader = service()
  expect(await reader.listDrillRecords(review, 'BACKUP_RESTORE')).toEqual(expected)
  expect(await reader.listDrillRecords(review, 'BACKUP_RESTORE')).toEqual(expected)
  expect(await receipts()).toEqual(before)
}, 30_000)
