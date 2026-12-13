// A6-01: an in-app redelivery must not undo the recipient's read receipt.
// The GET is the real admin handler. Reads are acknowledged via the repository, not HTTP.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { createNotificationReadState } from '@platform/db-repositories/notification-read-state'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/notifications/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Member = { tenantId: string; userId: string }
type Item = { id: string; createdAt: string; readAt: string | null }

async function seedMembers(fixture: TestDb) {
  const a = randomUUID()
  const b = randomUUID()
  const user = randomUUID()
  const peer = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
       VALUES ($1,'notice-replay-a','Merchant A','示例甲','MY','lighting','1.0'),
              ($2,'notice-replay-b','Merchant B','示例乙','MY','lighting','1.0')`,
      [a, b],
    )
    await tx.query(
      `INSERT INTO user_account (id,email,display_name)
       VALUES ($1,'reader@example.test','Reader'),($2,'peer@example.test','Peer')`,
      [user, peer],
    )
    await tx.query(
      `INSERT INTO membership (tenant_id,user_id,role)
       VALUES ($1,$3,'OWNER'),($1,$4,'VIEWER'),($2,$3,'OWNER')`,
      [a, b, user, peer],
    )
  })
  return {
    reader: { tenantId: a, userId: user },
    colleague: { tenantId: a, userId: peer },
    otherWorkspace: { tenantId: b, userId: user },
  }
}

async function inbox(member: Member) {
  currentSession.mockResolvedValue(member)
  const response = await GET()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const { items } = (await response.json()) as { items: Item[] }
  return items
}

it('preserves first read on replay, keeps other recipients unread and lights the indicator only for a new notice', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const { db } = fixture
    getDb.mockResolvedValue(db)
    const { reader, colleague, otherWorkspace } = await seedMembers(fixture)
    const enqueue = (member: Member, dedupeKey: string) =>
      createExtendedPgRepositories(db).enqueueNotificationInDb({
        ...member,
        channel: 'IN_APP',
        templateKey: 'site.published',
        payload: { version: dedupeKey },
        dedupeKey,
      })

    expect(await inbox(reader)).toEqual([])
    expect(await hasUnreadInAppNotification(db, reader)).toBe(false)
    const key = 'site:version:1'
    const first = await enqueue(reader, key)
    const peer = await enqueue(colleague, key)
    const other = await enqueue(otherWorkspace, key)
    expect(new Set([first.notificationId, peer.notificationId, other.notificationId]).size).toBe(3)
    const original = await inbox(reader)
    expect(original).toMatchObject([{ id: first.notificationId, createdAt: expect.any(String), readAt: null }])
    expect(await hasUnreadInAppNotification(db, reader)).toBe(true)

    const markRead = () => createNotificationReadState(db).markReadForMember({ ...reader, notificationId: first.notificationId })
    const receipt = await markRead()
    if (!receipt) throw new Error('Missing read receipt for the recipient')
    expect(receipt.id).toBe(first.notificationId)
    expect(new Date(receipt.readAt).toISOString()).toBe(receipt.readAt)
    const read = { ...original[0], readAt: receipt.readAt }
    expect(await inbox(reader)).toEqual([read])
    expect(await hasUnreadInAppNotification(db, reader)).toBe(false)

    expect(await enqueue(reader, key)).toEqual({ notificationId: first.notificationId, deduplicated: true })
    expect(await inbox(reader)).toEqual([read])
    expect(await hasUnreadInAppNotification(db, reader)).toBe(false)
    expect(await markRead()).toEqual(receipt)

    const next = await enqueue(reader, 'site:version:2')
    expect(next.deduplicated).toBe(false)
    expect(next.notificationId).not.toBe(first.notificationId)
    const updated = await inbox(reader)
    expect(updated).toHaveLength(2)
    expect(updated).toContainEqual(read)
    expect(updated).toContainEqual(expect.objectContaining({ id: next.notificationId, readAt: null }))
    expect(await hasUnreadInAppNotification(db, reader)).toBe(true)
    for (const [recipient, notice] of [
      [colleague, peer],
      [otherWorkspace, other],
    ] as const) {
      expect(await inbox(recipient)).toMatchObject([{ id: notice.notificationId, readAt: null }])
      expect(await hasUnreadInAppNotification(db, recipient)).toBe(true)
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
