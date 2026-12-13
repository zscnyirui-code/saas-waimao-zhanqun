// A6-01/02/06/14. Two devices, one member and one read receipt.
// SQL fixtures stand in for the dispatcher and the provider. No browser, endpoints or real push subscriptions.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createNotificationDeliveryReader } from '@platform/db-repositories/notification-delivery-reader'
import { createNotificationReadState } from '@platform/db-repositories/notification-read-state'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as preferences } from '../src/app/api/notifications/preferences/effective/route'
import { GET as devices } from '../src/app/api/notifications/push-devices/route'
import { GET as inbox } from '../src/app/api/notifications/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => 'a6010000-0000-4000-8000-' + String(n).padStart(12, '0')
const member = { tenantId: id(1), userId: id(2) }
const notice = { ...member, notificationId: id(3) }
const createdAt = '2026-12-01T08:00:00.000Z'
const base = 'https://admin.example.test/api/notifications'

async function seed(fixture: TestDb) {
  const { tenantId, userId } = member
  await fixture.db.asSystem({ workflowKey: 'a6.fixture', runId: 'dual-push' }, async (tx) => {
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ($1,'dual-push','Fixture','示例','SG','lighting','1.0','ACTIVE')`,
      [tenantId],
    )
    await tx.query(
      `INSERT INTO user_account(id,email,display_name,time_zone)
      VALUES ($1,'reader@example.test','Reader','Asia/Singapore')`,
      [userId],
    )
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    await tx.query(
      `INSERT INTO push_subscription(id,tenant_id,user_id,device_label,endpoint_hash,subscription_enc)
      VALUES ($3,$1,$2,'Desktop',sha256('fixture-desktop'::bytea),'a'::bytea),
             ($4,$1,$2,'Tablet',sha256('fixture-tablet'::bytea),'b'::bytea)`,
      [tenantId, userId, id(4), id(5)],
    )
    await tx.query(
      `INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest)
      VALUES ($1,$2,'site.published',ARRAY['WEB_PUSH'],false)`,
      [tenantId, userId],
    )
  })
}

async function ok(response: Response): Promise<unknown> {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

it('keeps the publication unread after the first device acknowledges it and read after the second catches up', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('In-process fixture only'))
  try {
    await seed(fixture)
    const db = createEntryDb(fixture.appDriver, 'admin')
    currentSession.mockResolvedValue(member)
    getDb.mockResolvedValue(db)
    expect(await ok(await preferences(new Request(base + '/preferences/effective?eventType=site.published')))).toEqual({
      preference: { channels: ['WEB_PUSH'], digest: false, quietStartMinute: null, quietEndMinute: null, timeZone: 'Asia/Singapore' },
    })
    const list = (await ok(await devices(new Request(base + '/push-devices')))) as { items: { id: string }[] }
    expect(list).toEqual({
      items: [
        { id: id(4), label: 'Desktop', status: 'ACTIVE' },
        { id: id(5), label: 'Tablet', status: 'ACTIVE' },
      ],
      nextCursor: null,
    })
    expect(await ok(await inbox())).toEqual({ items: [] })
    const worker = { tenantId: member.tenantId, userId: null, actor: 'SYSTEM' } as const
    await fixture.db.asTenant(worker, async (tx) => {
      await tx.query(
        `INSERT INTO notification(id,tenant_id,user_id,channel,event_type,template_key,payload,dedupe_key,created_at)
       VALUES ($1,$2,$3,'IN_APP','site.published','site.published','{}','publication:1',$4)`,
        [notice.notificationId, member.tenantId, member.userId, createdAt],
      )
      for (const [index, device] of list.items.entries()) {
        await tx.query(
          `INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,push_subscription_id,idempotency_key)
          VALUES ($1,$2,$3,'WEB_PUSH',$4,$5)`,
          [id(6 + index), member.tenantId, notice.notificationId, device.id, 'publication:1:' + device.id],
        )
      }
    })

    const queued = (deliveryId: string) => ({
      id: deliveryId,
      channel: 'WEB_PUSH',
      status: 'QUEUED',
      attempts: 0,
      fallbackOfId: null,
      sentAt: null,
      deliveredAt: null,
      failedAt: null,
    })
    const desktop = queued(id(6))
    const tablet = queued(id(7))
    const firstTime = '2026-12-01T08:00:01.000Z'
    const secondTime = '2026-12-01T08:00:05.000Z'
    const sent = { ...desktop, status: 'SENT', attempts: 1, sentAt: firstTime }
    const arrived = { ...sent, status: 'DELIVERED', deliveredAt: '2026-12-01T08:00:02.000Z' }
    const late = { ...tablet, status: 'SENT', attempts: 1, sentAt: secondTime }
    const both = { ...late, status: 'DELIVERED', deliveredAt: '2026-12-01T08:00:08.000Z' }
    async function record(row: typeof sent | typeof arrived) {
      await fixture.db.asTenant(worker, async (tx) => {
        const result = await tx.query(
          `UPDATE notification_delivery SET status=$1,attempts=1,sent_at=$2,delivered_at=$3
            WHERE tenant_id=$4 AND notification_id=$5 AND id=$6 RETURNING id`,
          [row.status, row.sentAt, row.deliveredAt, member.tenantId, notice.notificationId, row.id],
        )
        expect(result.rows).toEqual([{ id: row.id }])
      })
    }
    async function check(first: typeof desktop | typeof sent | typeof arrived, second: typeof tablet | typeof late | typeof both, readAt: string | null) {
      const deliveries = await createNotificationDeliveryReader(db).listForMember(notice)
      expect(deliveries).toStrictEqual([first, second])
      const summary = await db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) =>
        tx.query('SELECT status, sent_at FROM notification WHERE tenant_id=$1 AND user_id=$2 AND id=$3', [
          member.tenantId,
          member.userId,
          notice.notificationId,
        ]),
      )
      // The desktop is the first to send and the first to deliver; the slower tablet cannot downgrade it.
      expect(summary.rows).toEqual([{ status: first.status, sent_at: first.sentAt === null ? null : new Date(firstTime) }])
      expect(await ok(await inbox())).toEqual({ items: [{ id: notice.notificationId, eventType: 'site.published', createdAt, readAt }] })
      expect(await hasUnreadInAppNotification(db, member)).toBe(readAt === null)
    }
    await check(desktop, tablet, null)
    await record(sent)
    await check(sent, tablet, null)
    await record(arrived)
    await check(arrived, tablet, null)
    const mark = () => createNotificationReadState(db).markReadForMember(notice)
    const receipt = await mark()
    if (!receipt) throw new Error('Missing first read receipt')
    expect(receipt.id).toBe(notice.notificationId)
    expect(new Date(receipt.readAt).toISOString()).toBe(receipt.readAt)
    await check(arrived, tablet, receipt.readAt)
    await record(late)
    await check(arrived, late, receipt.readAt)
    await record(both)
    await check(arrived, both, receipt.readAt)
    expect(await mark()).toEqual(receipt)
    expect(network).not.toHaveBeenCalled()
  } finally {
    network.mockRestore()
    await fixture.close()
  }
}, 120_000)
