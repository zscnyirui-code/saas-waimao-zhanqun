// A6-01/03/07: the inbox stores only a caller-supplied notifiable kind, independently of its template.
import { type EventType, NOTIFIABLE_EVENTS } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'
import { createNotificationReadState } from '../src/notification-read-state.ts'

const tenantId = 'a6030000-0000-4000-8000-000000000001'
const reader = 'a6030000-0000-4000-8000-000000000002'
const peer = 'a6030000-0000-4000-8000-000000000003'
const member = { tenantId, userId: reader }

async function seed(t: TestDb) {
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${tenantId}','notice-kind','Merchant','商户','MY','lighting','1.0');
    INSERT INTO user_account (id,email,display_name)
      VALUES ('${reader}','reader@example.test','Reader'), ('${peer}','peer@example.test','Peer');
    INSERT INTO membership (tenant_id,user_id,role)
      VALUES ('${tenantId}','${reader}','OWNER'), ('${tenantId}','${peer}','VIEWER');
    RESET ROLE;
  `)
}

const notice = (dedupeKey: string, eventType?: EventType) => ({
  ...member,
  channel: 'IN_APP' as const,
  templateKey: 'site.published',
  payload: { label: 'synthetic', eventType: 'inquiry.received' },
  dedupeKey,
  ...(eventType === undefined ? {} : { eventType }),
})

describe('A6 inbox event kind after migration 0154', () => {
  let t: TestDb
  beforeAll(async () => {
    // The package test command otherwise limits migrations to the original 0001–0006 schema.
    t = await createTestDb({ files: loadMigrations(), cache: false })
    await seed(t)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  }, 30_000)

  const enqueue = (input: ReturnType<typeof notice>) => createExtendedPgRepositories(t.db).enqueueNotificationInDb(input)
  const stored = (dedupeKey: string, userId = reader) =>
    t.db.asTenant(
      { tenantId, userId, actor: 'MEMBER', readOnly: true },
      async (tx) =>
        (
          await tx.query<{ id: string; event_type: string | null; read_at: string | null; payload: unknown; version: string }>(
            `SELECT id, event_type, template_key, payload, channel, status, read_at::text, updated_at::text, xmin::text AS version
           FROM notification WHERE tenant_id = $1 AND user_id = $2 AND dedupe_key = $3`,
            [tenantId, userId, dedupeKey],
          )
        ).rows,
    )

  it.each(['site.published', 'site.publish_failed', 'security.alert'] as const)(
    'persists explicit %s without adding it to the payload or response',
    async (kind) => {
      expect(NOTIFIABLE_EVENTS).toContain(kind)
      const input = notice('typed:' + kind, kind)
      const result = await enqueue(input)
      expect(result).toEqual({ notificationId: expect.any(String), deduplicated: false })
      expect(await stored(input.dedupeKey)).toMatchObject([
        {
          id: result.notificationId,
          event_type: kind,
          template_key: 'site.published',
          channel: 'IN_APP',
          status: 'DELIVERED',
          read_at: null,
        },
      ])
      expect((await stored(input.dedupeKey))[0]?.payload).toEqual({ label: 'synthetic', eventType: 'inquiry.received' })
    },
  )

  it('keeps the first event, payload, read time and row version on a conflicting replay; the key is per recipient', async () => {
    const key = 'replay:one'
    const first = await enqueue(notice(key, 'site.publish_failed'))
    const mark = () => createNotificationReadState(t.db).markReadForMember({ ...member, notificationId: first.notificationId })
    const receipt = await mark()
    expect(receipt).toMatchObject({ id: first.notificationId, readAt: expect.any(String) })
    const read = await stored(key)
    const changed = { ...notice(key, 'site.published'), payload: { label: 'changed', eventType: 'site.published' } }
    const second = await enqueue({ ...changed, userId: peer })
    expect(second.notificationId).not.toBe(first.notificationId)
    expect(second.deduplicated).toBe(false)
    expect(await enqueue(changed)).toEqual({ notificationId: first.notificationId, deduplicated: true })
    expect(await stored(key)).toEqual(read)
    expect(await mark()).toEqual(receipt)
    expect(read).toMatchObject([{ id: first.notificationId, event_type: 'site.publish_failed', read_at: expect.any(String), payload: { label: 'synthetic' } }])
    expect(await stored(key, peer)).toMatchObject([{ id: second.notificationId, event_type: 'site.published', read_at: null }])
  })

  it('does not infer a kind from the template or payload, or backfill an untyped digest on replay', async () => {
    const key = 'daily:summary'
    const first = await enqueue(notice(key))
    const digest = await stored(key)
    expect(digest).toMatchObject([{ id: first.notificationId, event_type: null }])
    expect(await enqueue(notice(key, 'site.publish_failed'))).toEqual({ notificationId: first.notificationId, deduplicated: true })
    expect(await stored(key)).toEqual(digest)
  })

  it.each(['site.qa_completed', 'site.unknown_event'])('rejects non-notifiable or unknown %s before inserting', async (kind) => {
    const key = 'invalid:' + kind
    expect(NOTIFIABLE_EVENTS).not.toContain(kind)
    await expect(enqueue(notice(key, kind as EventType))).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
    expect(await stored(key)).toEqual([])
  })

  it('does not enable external channels on the inbox table', async () => {
    const input = { ...notice('invalid:channel', 'site.published'), channel: 'EMAIL' as const }
    await expect(createExtendedPgRepositories(t.db).enqueueNotificationInDb(input)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await stored(input.dedupeKey)).toEqual([])
  })
})

it('preserves 0001–0006 writes and deduplication with and without an explicit event kind', async () => {
  const t = await createTestDb({ files: loadMigrations(undefined, { range: '0001-0006' }), cache: false })
  try {
    await seed(t)
    const repo = createExtendedPgRepositories(t.db)
    for (const input of [notice('legacy:typed', 'site.publish_failed'), notice('legacy:untyped')]) {
      const first = await repo.enqueueNotificationInDb(input)
      expect(first.deduplicated).toBe(false)
      expect(await repo.enqueueNotificationInDb(input)).toEqual({ notificationId: first.notificationId, deduplicated: true })
      const { rows } = await t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query('SELECT id, status, payload FROM notification WHERE dedupe_key = $1', [input.dedupeKey]),
      )
      expect(rows).toEqual([{ id: first.notificationId, status: 'QUEUED', payload: { label: 'synthetic', eventType: 'inquiry.received' } }])
    }
  } finally {
    await t.close()
  }
}, 120_000)
