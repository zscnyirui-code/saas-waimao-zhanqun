// B2-09: a renewed certificate is announced again at 30 and 7 days; a notice sent under the old key is not repeated.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

describe('certificate expiry notices across a renewal', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let ws: Workspace
  beforeAll(async () => {
    env = await openFactEvidenceDb()
    ws = await env.workspace('renew')
  }, 180_000)
  afterAll(async () => {
    await env?.tdb.close()
  })

  const certificate = async (number: string, days: number) =>
    (
      await env.sql<{ id: string }>(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
         VALUES ($1, 'CE', $2, 'Renew Co', true, 'AS_HOLDER', $3, $4, $5) RETURNING id`,
        [ws.OWNER.tenantId, number, day(days), await env.file(ws, `${number}.pdf`), ws.OWNER.userId],
      )
    )[0]?.id as string
  const scan = () =>
    createEntryDb(env.tdb.appDriver, 'all').asSystem({ workflowKey: 'a6.notification_sweep', runId: 'sweep' }, (tx) => tx.query('SELECT a6_scan()'))
  const notices = async (id: string) =>
    (
      await env.sql<{ dedupe_key: string }>(
        `SELECT dedupe_key FROM notification WHERE tenant_id = $1 AND user_id = $2 AND payload ->> 'certificate_id' = $3 ORDER BY dedupe_key`,
        [ws.OWNER.tenantId, ws.OWNER.userId, id],
      )
    ).map((r) => r.dedupe_key)
  const endsIn = (id: string, days: number) => env.sql('UPDATE certificate SET valid_until = $2 WHERE id = $1', [id, day(days)])

  it('announces each expiry date once', async () => {
    const id = await certificate('CE-RENEW-1', 20)
    await scan()
    await scan()
    expect(await notices(id)).toEqual([`certificate.expiring:${id}:${day(20)}:30`])
    await endsIn(id, 25)
    await scan()
    expect(await notices(id)).toEqual([`certificate.expiring:${id}:${day(20)}:30`, `certificate.expiring:${id}:${day(25)}:30`])
    await endsIn(id, 5)
    await scan()
    expect(await notices(id)).toContain(`certificate.expiring:${id}:${day(5)}:7`)
  })

  it('does not repeat a notice already sent under the key without a date', async () => {
    const id = await certificate('CE-RENEW-2', 18)
    // as the job of before wrote it two days ago
    await env.sql(
      `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type, created_at)
       VALUES ($1, $2, 'certificate.expiring', jsonb_build_object('certificate_id', $3::text, 'days_left', 20), 'DELIVERED', $4, 'certificate.expiring', now() - interval '2 days')`,
      [ws.OWNER.tenantId, ws.OWNER.userId, id, `certificate.expiring:${id}:30`],
    )
    await scan()
    expect(await notices(id)).toEqual([`certificate.expiring:${id}:30`])
    await endsIn(id, 28)
    await scan()
    expect(await notices(id)).toContain(`certificate.expiring:${id}:${day(28)}:30`)
  })
})
