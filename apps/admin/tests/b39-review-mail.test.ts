// Batch 39 review: a notification mail survives a temporary provider failure and a killed job, is never sent twice, and a
// permanent refusal stays failed. Real migrations and the real sweep; only the provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { sendDueNotificationMails } from '../src/server/notification-sweep.ts'

describe('batch 39 notification mail delivery', () => {
  let tdb: TestDb
  let tenant = ''
  let user = ''
  let answer: () => Promise<Response> = async () => Response.json({ id: 'x' })
  const keys: string[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const sweep = () => sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
  const queue = async (name: string, extra = '', values: unknown[] = []) => {
    const id = await one(
      `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
       VALUES ($1::uuid, $2::uuid, 'quote.accepted', '{}'::jsonb, 'DELIVERED', $3, 'quote.accepted')`,
      [tenant, user, name],
    )
    return one(
      `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, not_before${extra ? ', provider, attempts, updated_at' : ''})
       VALUES ($1::uuid, $2::uuid, 'EMAIL', $2::text || ':EMAIL', now()${extra})`,
      [tenant, id, ...values],
    )
  }
  const row = async (id: string) =>
    (
      await sql<{ status: string; attempts: number; provider: string | null; later: boolean }>(
        'SELECT status, attempts, provider, not_before > now() AS later FROM notification_delivery WHERE id = $1::uuid',
        [id],
      )
    )[0]
  const due = (id: string) => sql('UPDATE notification_delivery SET not_before = now() WHERE id = $1::uuid', [id])

  beforeAll(async () => {
    tdb = await createTestDb()
    tenant = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('mailco', 'm', 'm', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [],
    )
    user = await one("INSERT INTO user_account (email, display_name) VALUES ('m@x.test', 'm')", [])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenant, user])
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      keys.push(init.headers['Idempotency-Key'] ?? '')
      return answer()
    })
  }, 120_000)

  beforeEach(async () => {
    keys.length = 0
    answer = async () => Response.json({ id: `m${keys.length}-${Math.random()}` })
    await sql("UPDATE notification_delivery SET status = 'SKIPPED', skip_reason = 'NO_BINDING' WHERE status = 'QUEUED'")
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each([
    ['429', async () => Response.json({ message: 'slow down' }, { status: 429 })],
    ['503', async () => Response.json({}, { status: 503 })],
    ['no network', async () => Promise.reject(new Error('down'))],
  ])('tries again later, with the same key, after %s', async (name, failing) => {
    const id = await queue(`temp-${name}`)
    answer = failing
    await sweep()
    expect(await row(id)).toMatchObject({ status: 'QUEUED', attempts: 1, provider: null, later: true })
    await sweep()
    expect(keys).toHaveLength(1)
    await due(id)
    answer = async () => Response.json({ id: `ok-${name}` })
    await sweep()
    expect(await row(id)).toMatchObject({ status: 'SENT', attempts: 2, provider: 'resend' })
    expect(keys).toEqual([keys[0], keys[0]])
  })

  it('gives up after a few temporary failures, and at once on a refusal', async () => {
    const temporary = await queue('always-down')
    answer = async () => Response.json({}, { status: 500 })
    for (let i = 0; i < 6; i += 1) {
      await due(temporary).catch(() => undefined)
      await sweep()
    }
    expect(await row(temporary)).toMatchObject({ status: 'FAILED', attempts: 4 })
    const refused = await queue('bad-address')
    answer = async () => Response.json({ message: 'invalid to' }, { status: 422 })
    await sweep()
    expect(await row(refused)).toMatchObject({ status: 'FAILED', attempts: 1 })
  })

  it('claims a mail only when it is about to send it, and takes over a claim left by a killed job', async () => {
    const first = await queue('one')
    const second = await queue('two')
    const claimedAtFirstSend: number[] = []
    answer = async () => {
      if (keys.length === 1)
        claimedAtFirstSend.push(
          (await sql('SELECT 1 FROM notification_delivery WHERE id = ANY($1::uuid[]) AND provider IS NOT NULL', [[first, second]])).length,
        )
      return Response.json({ id: `claim-${keys.length}-${Math.random()}` })
    }
    await sweep()
    expect(claimedAtFirstSend).toEqual([1])
    keys.length = 0
    const stale = await queue('stale', ', $3, 1, now()', ['resend_sweep'])
    const running = await queue('running', ', $3, 1, now()', ['resend_sweep'])
    // the table stamps updated_at itself, so the claim times are written with its trigger off
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE notification_delivery DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE notification_delivery SET updated_at = now() - interval '11 minutes' WHERE id = '${stale}'`)
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE notification_delivery ENABLE TRIGGER USER')
    })
    await sweep()
    expect(keys).toHaveLength(1)
    expect(await row(stale)).toMatchObject({ status: 'SENT', attempts: 2 })
    expect(await row(running)).toMatchObject({ status: 'QUEUED', attempts: 1 })
  })
})
