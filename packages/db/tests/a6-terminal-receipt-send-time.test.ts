import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const tenant = '11111111-0000-4000-8000-000000000001'
const user = '22222222-0000-4000-8000-000000000002'
const ctx = { tenantId: tenant, userId: null, actor: 'SYSTEM' } as const
let t: TestDb

describe('A6-06: receipts retain the first recorded channel send', () => {
  beforeAll(async () => {
    t = await createTestDb({ files: loadMigrations(), cache: true })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenant}','a6-send-time','Receipt Test','测试','MY','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES ('${user}','receipt@example.test','A');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenant}','${user}','OWNER');
      RESET ROLE;`)
  }, 60_000)
  afterAll(async () => {
    if (t) await t.close()
  })

  const receipts = ['DELIVERED', 'FAILED'] as const
  for (const receipt of receipts) {
    it.each(['status only', 'different timestamp', 'null timestamp'] as const)(
      'preserves both channel and notification timestamps for ' + receipt + ' (%s)',
      async (payload) => {
        const row = await t.db.asTenant(ctx, async (tx) => {
          const key = receipt + ':' + payload
          const inserted = await tx.query<{ id: string }>(
            `
          INSERT INTO notification (tenant_id,user_id,template_key,payload,dedupe_key)
          VALUES ($1,$2,'site.published','{}',$3) RETURNING id`,
            [tenant, user, key],
          )
          const id = inserted.rows[0]?.id
          await tx.query(
            `INSERT INTO notification_delivery (tenant_id,notification_id,channel,idempotency_key)
          VALUES ($1,$2,'EMAIL',$3)`,
            [tenant, id, key],
          )
          const sent = await tx.query<{ first: string }>(
            `
          UPDATE notification_delivery SET status='SENT', sent_at=clock_timestamp()-interval '30 seconds'
          WHERE tenant_id=$1 AND notification_id=$2 RETURNING sent_at::text AS first`,
            [tenant, id],
          )
          const timeField = payload === 'different timestamp' ? ", sent_at=sent_at+interval '1 second'" : payload === 'null timestamp' ? ', sent_at=NULL' : ''
          await tx.query(
            `UPDATE notification_delivery SET status=$3::text, error_code=$4::text${timeField}
          WHERE tenant_id=$1 AND notification_id=$2`,
            [tenant, id, receipt, receipt === 'FAILED' ? 'REJECTED' : null],
          )
          const result = await tx.query<{ channel_status: string; notification_status: string; channel_first: boolean; notification_first: boolean }>(
            `
          SELECT d.status AS channel_status, n.status AS notification_status,
                 d.sent_at IS NOT DISTINCT FROM $3::timestamptz AS channel_first,
                 n.sent_at IS NOT DISTINCT FROM $3::timestamptz AS notification_first
          FROM notification_delivery d JOIN notification n ON n.tenant_id=d.tenant_id AND n.id=d.notification_id
          WHERE d.tenant_id=$1 AND d.notification_id=$2`,
            [tenant, id, sent.rows[0]?.first],
          )
          return result.rows[0]
        })
        expect(row).toEqual({ channel_status: receipt, notification_status: receipt, channel_first: true, notification_first: true })
      },
    )
  }
})
