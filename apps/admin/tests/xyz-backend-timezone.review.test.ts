import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { myNotificationsAction } from '../src/app/settings/actions'
import { getMyNotificationPrefs } from '../src/server/settings'

const doubles = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: doubles.db }))
vi.mock('@/server/session', () => ({ requireSession: doubles.session }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
it('editing only the member time zone should preserve inherited tenant digest', async () => {
  const db = await createTestDb()
  const tenantId = randomUUID(),
    userId = randomUUID()
  try {
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,time_zone) VALUES ($1,$2,'Synthetic','合成','VN','lighting','1.0','Asia/Singapore')",
        [tenantId, 't-' + tenantId.slice(0, 8)],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Test')", [userId, userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
      await tx.query("INSERT INTO notification_pref(tenant_id,user_id,event_type,digest,channels) VALUES ($1,NULL,'*',true,ARRAY['EMAIL'])", [tenantId])
    })
    const sess = { tenantId, userId }
    doubles.db.mockResolvedValue(db.db)
    doubles.session.mockResolvedValue(sess)
    const read = () => getMyNotificationPrefs(db.db, sess)
    const shown = await read()
    expect(shown.defaults.digest).toBe(true)
    const fd = new FormData()
    for (const c of shown.defaults.channels) fd.set('def:' + c, 'on')
    if (shown.defaults.digest) fd.set('def:digest', 'on')
    for (const e of shown.events) {
      for (const c of e.channels ?? shown.defaults.channels) fd.set('ev:' + e.eventType + ':' + c, 'on')
      if (e.digest ?? shown.defaults.digest) fd.set('ev:' + e.eventType + ':digest', 'on')
    }
    fd.set('quietStart', shown.defaults.quiet?.start ?? '')
    fd.set('quietEnd', shown.defaults.quiet?.end ?? '')
    fd.set('timeZone', 'Asia/Tokyo')
    const res = await myNotificationsAction({}, fd)
    expect(res.ok).toBe(true)
    const after = await read()
    expect(after.timeZone).toBe('Asia/Tokyo')
    expect(after.defaults.digest).toBe(true)
    // The save must not merely copy true: future tenant changes still apply.
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const raw = await tx.query('SELECT id FROM notification_pref WHERE tenant_id=$1 AND user_id=$2', [tenantId, userId])
      expect(raw.rows).toHaveLength(0)
      await tx.query("UPDATE notification_pref SET digest=false WHERE tenant_id=$1 AND user_id IS NULL AND event_type='*'", [tenantId])
    })
    expect((await read()).defaults.digest).toBe(false)
    // A deliberate personal override still works, and false remains explicit even when the tenant later enables digest.
    fd.set('def:digest', 'on')
    const changed = await myNotificationsAction({}, fd)
    expect(changed.ok).toBe(true)
    expect((await read()).defaults.digest).toBe(true)
    fd.delete('def:digest')
    expect((await myNotificationsAction({}, fd)).ok).toBe(true)
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE notification_pref SET digest=true WHERE tenant_id=$1 AND user_id IS NULL AND event_type='*'", [tenantId])
    })
    expect((await read()).defaults.digest).toBe(false)
  } finally {
    await db.close()
  }
}, 90000)
