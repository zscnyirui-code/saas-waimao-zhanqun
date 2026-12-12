import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const entry = '@platform/db-repositories/notification-read-state'
const fixture = (n: number) => 'a6010000-0000-4000-8000-' + String(n).padStart(12, '0')
const first = fixture(1)
const second = fixture(2)
const recipient = fixture(3)
const owner = fixture(4)
const record = fixture(5)
const secondRecord = fixture(6)
const ownerRecord = fixture(7)
const departed = fixture(8)
const pastRecord = fixture(9)
const member = { tenantId: first, userId: recipient }

describe('A6-01 · full-schema first-read receipts through the pg driver', () => {
  let t: TestDb
  const repository = async () => (await import(entry)).createNotificationReadState(t.db)
  const snapshot = (tenantId: string, userId: string, notificationId: string) =>
    t.db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ read_at: string | null; updated_at: string }>(
        'SELECT read_at::text, updated_at::text FROM notification WHERE id = $1::uuid',
        [notificationId],
      )
      expect(rows).toHaveLength(1)
      return rows[0]
    })

  beforeAll(async () => {
    t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${first}','a6-receipt-a','Receipt A','甲','CN','lighting','1.0'),
        ('${second}','a6-receipt-b','Receipt B','乙','CN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${recipient}','reader@example.test','Reader'), ('${owner}','owner@example.test','Owner'),
        ('${departed}','past@example.test','Past');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${first}','${recipient}','VIEWER'), ('${second}','${recipient}','VIEWER'),
        ('${first}','${owner}','OWNER'), ('${second}','${owner}','OWNER'), ('${first}','${departed}','EDITOR');
      INSERT INTO notification (id,tenant_id,user_id,template_key,event_type,payload,dedupe_key) VALUES
        ('${record}','${first}','${recipient}','security.alert','security.alert','{}','same-event'),
        ('${secondRecord}','${second}','${recipient}','security.alert','security.alert','{}','same-event'),
        ('${ownerRecord}','${first}','${owner}','security.alert','security.alert','{}','same-event'),
        ('${pastRecord}','${first}','${departed}','security.alert','security.alert','{}','same-event');
      UPDATE membership SET status='SUSPENDED', suspended_at=now() WHERE tenant_id='${first}' AND user_id='${departed}';
      RESET ROLE;`)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('does not touch the row on a replay, even after reopening the repository', async () => {
    const args = { ...member, notificationId: record }
    const result = await (await repository()).markReadForMember(args)
    const stored = await snapshot(first, recipient, record)
    expect(stored?.read_at).toBeTruthy()
    expect(result).toEqual({ id: record, readAt: new Date(stored?.read_at ?? '').toISOString() })
    expect(await (await repository()).markReadForMember(args)).toEqual(result)
    // Compare the DB timestamps as text so a sub-millisecond rewrite cannot be hidden by JS Date.
    expect(await snapshot(first, recipient, record)).toEqual(stored)
  })

  it('keeps the same active account in a different tenant isolated, as well as a peer in the current tenant', async () => {
    const repo = await repository()
    for (const notificationId of [secondRecord, ownerRecord, fixture(99)]) {
      expect(await repo.markReadForMember({ ...member, notificationId })).toBeNull()
    }
    expect((await snapshot(second, recipient, secondRecord))?.read_at).toBeNull()
    expect((await snapshot(first, owner, ownerRecord))?.read_at).toBeNull()
  })

  it('rejects a former active recipient rather than treating a membership failure as a missing notice', async () => {
    const repo = await repository()
    await expect(repo.markReadForMember({ tenantId: first, userId: departed, notificationId: pastRecord })).rejects.toThrow(/ACTIVE/)
  })
})
