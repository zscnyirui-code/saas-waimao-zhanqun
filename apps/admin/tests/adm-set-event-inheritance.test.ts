import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { myNotificationsAction } from '../src/app/settings/actions'
import { getMyNotificationPrefs, saveMyNotificationPrefs } from '../src/server/settings'

const doubles = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: doubles.db }))
vi.mock('@/server/session', () => ({ requireSession: doubles.session }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

let db: Awaited<ReturnType<typeof createTestDb>>
beforeAll(async () => {
  db = await createTestDb()
}, 90000)
afterAll(async () => {
  await db.close()
})

const eventType = 'inquiry.received'
async function preferences(digest: boolean) {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,time_zone) VALUES ($1,$2,'Synthetic','合成','VN','lighting','1.0','UTC')",
      [tenantId, 'test-' + tenantId.slice(0, 8)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Test')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    await tx.query(
      "INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest) VALUES ($1,NULL,'*',ARRAY['EMAIL'],false), ($1,NULL,$2,ARRAY[]::text[],$3)",
      [tenantId, eventType, digest],
    )
  })
  doubles.session.mockResolvedValue(session)
  doubles.db.mockResolvedValue(db.db)
  const read = () => getMyNotificationPrefs(db.db, session)
  const stored = () =>
    db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query('SELECT channels, digest FROM notification_pref WHERE tenant_id=$1 AND user_id=$2 AND event_type=$3', [tenantId, userId, eventType])
      ).rows
    })
  const form = async () => {
    const p = await read()
    const fd = new FormData()
    for (const c of p.defaults.channels) fd.set('def:' + c, 'on')
    if (p.defaults.digest) fd.set('def:digest', 'on')
    for (const e of p.events) {
      for (const c of e.channels ?? p.defaults.channels) fd.set('ev:' + e.eventType + ':' + c, 'on')
      if (e.digest ?? p.defaults.digest) fd.set('ev:' + e.eventType + ':digest', 'on')
    }
    fd.set('timeZone', p.timeZone)
    return fd
  }
  return { session, read, stored, form }
}

it('editing only digest preserves tenant-event disabled channels and does not pin them', async () => {
  const { form, stored, read, session } = await preferences(false)
  const fd = await form()
  expect((await myNotificationsAction({}, fd)).ok).toBe(true)
  expect(await stored()).toEqual([])
  fd.set('ev:inquiry.received:digest', 'on')
  expect((await myNotificationsAction({}, fd)).ok).toBe(true)
  expect(await stored()).toEqual([{ channels: null, digest: true }])
  expect((await read()).events.find((e) => e.eventType === eventType)?.channels).toEqual([])
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE notification_pref SET channels=ARRAY['WEB_PUSH'] WHERE tenant_id=$1 AND event_type=$2 AND user_id IS NULL", [
      session.tenantId,
      eventType,
    ])
  })
  expect((await read()).events.find((e) => e.eventType === eventType)?.channels).toEqual(['WEB_PUSH'])
})
it('editing only channels preserves tenant-event digest; reverting channels rejoins that event, not the tenant wildcard', async () => {
  const { form, stored, read } = await preferences(true)
  const fd = await form()
  fd.set('ev:inquiry.received:WEB_PUSH', 'on')
  expect((await myNotificationsAction({}, fd)).ok).toBe(true)
  expect(await stored()).toEqual([{ channels: ['WEB_PUSH'], digest: null }])
  expect((await read()).events.find((e) => e.eventType === eventType)?.digest).toBe(true)
  fd.delete('ev:inquiry.received:WEB_PUSH')
  expect((await myNotificationsAction({}, fd)).ok).toBe(true)
  expect(await stored()).toEqual([])
})
it('personal wildcard outranks tenant event per field; a partial edit keeps a pre-existing explicit false', async () => {
  const { session, form, stored } = await preferences(true)
  await saveMyNotificationPrefs(db.db, session, { defaults: { channels: ['WEB_PUSH'] }, events: [{ eventType, digest: false, channels: null }] })
  const fd = await form()
  expect(fd.get('ev:inquiry.received:WEB_PUSH')).toBe('on')
  expect(fd.has('ev:inquiry.received:digest')).toBe(false)
  fd.delete('ev:inquiry.received:WEB_PUSH')
  expect((await myNotificationsAction({}, fd)).ok).toBe(true)
  expect(await stored()).toEqual([{ channels: [], digest: false }])
})
