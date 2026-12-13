// A6-01–04: revoking a device is not opting out of a channel or reading a notice.
// Only the session and DB acquisition are fixtures. No browser subscription or provider is involved.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as readPreference } from '../src/app/api/notifications/preferences/effective/route'
import { DELETE as revoke } from '../src/app/api/notifications/push-devices/[deviceId]/route'
import { GET as listDevices } from '../src/app/api/notifications/push-devices/route'
import { GET as inbox } from '../src/app/api/notifications/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://admin.example.test'
const base = origin + '/api/notifications'
const member = { tenantId: 'a6010000-0000-4000-8000-000000000001', userId: 'a6010000-0000-4000-8000-000000000002' }
const devices = ['a6010000-0000-4000-8000-000000000003', 'a6010000-0000-4000-8000-000000000004']
const notice = 'a6010000-0000-4000-8000-000000000005'
const createdAt = '2026-12-01T08:00:00.000Z'

async function seed(fixture: TestDb) {
  const { tenantId, userId } = member
  await fixture.db.asSystem({ workflowKey: 'a6.fixture', runId: 'devices' }, async (tx) => {
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ($1,'pref-device','Fixture','示例','SG','lighting','1.0','ACTIVE')`,
      [tenantId],
    )
    await tx.query(
      `INSERT INTO user_account(id,email,display_name,time_zone)
      VALUES ($1,'member@example.test','Member','Asia/Singapore')`,
      [userId],
    )
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')`, [tenantId, userId])
    await tx.query(
      `INSERT INTO push_subscription(id,tenant_id,user_id,device_label,endpoint_hash,subscription_enc)
      VALUES ($3,$1,$2,'Browser',sha256('fixture-a'::bytea),'a'::bytea),
             ($4,$1,$2,'Browser',sha256('fixture-b'::bytea),'b'::bytea)`,
      [tenantId, userId, ...devices],
    )
    await tx.query(
      `INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest)
      VALUES ($1,NULL,'*',ARRAY['EMAIL'],true),($1,$2,'site.published',ARRAY['WEB_PUSH','EMAIL'],false)`,
      [tenantId, userId],
    )
    await tx.query(
      `INSERT INTO notification(id,tenant_id,user_id,channel,template_key,payload,status,dedupe_key,event_type,created_at)
      VALUES ($1,$2,$3,'IN_APP','site.published','{}','DELIVERED','fixture:publish:1','site.published',$4)`,
      [notice, tenantId, userId, createdAt],
    )
  })
}

async function read(response: Response): Promise<unknown> {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

async function refresh(fixture: TestDb, revoked?: string) {
  const db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  currentSession.mockResolvedValue({ ...member })
  const list = (await read(await listDevices(new Request(base + '/push-devices')))) as { items: { id: string }[] }
  expect(list).toEqual({ items: devices.map((id) => ({ id, label: 'Browser', status: id === revoked ? 'REVOKED' : 'ACTIVE' })), nextCursor: null })
  expect(await read(await readPreference(new Request(base + '/preferences/effective?eventType=site.published')))).toEqual({
    preference: { channels: ['WEB_PUSH', 'EMAIL'], digest: false, quietStartMinute: null, quietEndMinute: null, timeZone: 'Asia/Singapore' },
  })
  expect(await read(await inbox())).toEqual({ items: [{ id: notice, eventType: 'site.published', createdAt, readAt: null }] })
  expect(await hasUnreadInAppNotification(db, member)).toBe(true)
  await db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const audit = await tx.query(
      `SELECT actor_id, actor_type, target_type, target_id FROM audit_log
      WHERE tenant_id=$1 AND action='push_subscription.revoke'`,
      [member.tenantId],
    )
    expect(audit.rows).toEqual(revoked ? [{ actor_id: member.userId, actor_type: 'USER', target_type: 'push_subscription', target_id: revoked }] : [])
    const deliveries = await tx.query('SELECT 1 FROM notification_delivery WHERE tenant_id=$1', [member.tenantId])
    expect(deliveries.rows).toEqual([])
  })
  return list.items
}

it.each([
  { engine: 'pglite', index: 1 },
  { engine: 'bridge', index: 0 },
] as const)(
  'preserves publication preferences and unread state across device $index removal and retry ($engine)',
  async ({ engine, index }) => {
    const fixture = await createTestDb({ engine, files: loadMigrations(), cache: false })
    const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in device settings'))
    try {
      await seed(fixture)
      const selected = (await refresh(fixture))[index]
      if (!selected) throw new Error('Expected the selected device in the member list')
      const deviceId = selected.id
      for (let attempt = 0; attempt < 2; attempt++) {
        const request = new Request(base + '/push-devices/' + deviceId, { method: 'DELETE', headers: { origin } })
        const response = await revoke(request, { params: Promise.resolve({ deviceId }) })
        expect(response.status).toBe(204)
        expect(await response.text()).toBe('')
        await refresh(fixture, deviceId)
      }
      expect(outbound).not.toHaveBeenCalled()
    } finally {
      outbound.mockRestore()
      await fixture.close()
    }
  },
  120_000,
)
