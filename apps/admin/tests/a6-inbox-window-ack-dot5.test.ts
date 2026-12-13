// A6-01/03: the inbox has a 50-item window; the unread dot is for the whole inbox.
// The GET runs in-process. Acknowledgements use the member repository, not an HTTP mutation.
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { createNotificationReadState } from '@platform/db-repositories/notification-read-state'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/notifications/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { requireSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))

const email = 'inbox-reader@example.test'
let sessionKey: string | undefined
async function open() {
  await endSession(sessionKey)
  const challenge = await startEmailLogin(email)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Missing local member fixture')
  sessionKey = signed.token
  cookie.mockImplementation((name: string) => (name === SESSION_COOKIE ? { value: signed.token } : undefined))
  return requireSession()
}
afterEach(async () => {
  await endSession(sessionKey)
  sessionKey = undefined
  cookie.mockReset()
  getDb.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

type Item = { id: string; eventType: string | null; createdAt: string; readAt: string | null }
const readInbox: (request: Request) => Promise<Response> = GET
async function inbox(): Promise<Item[]> {
  const origin = 'https://merchant.example.test'
  const response = await readInbox(new Request(origin + '/api/notifications', { headers: { origin } }))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return (await response.json()).items
}

it('换会话后补确认已滑出窗口的旧消息才熄灭未读点；重复确认不误读后来消息', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Local in-app inbox only')
  })
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(t.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const member = await open()
    const { tenantId, userId } = member
    // Backdate only the initial fixture. The member obtains its ID from GET, never from seed SQL.
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,'inbox-window','Example','示例','VN','lighting','1.0')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Reader')", [userId, email])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'VIEWER','ACTIVE')", [tenantId, userId])
      await tx.query(
        `INSERT INTO notification(tenant_id,user_id,channel,template_key,payload,status,dedupe_key,event_type,created_at)
         VALUES ($1,$2,'IN_APP','site.published','{}','DELIVERED','publish:0','site.published',now() - interval '1 day')`,
        [tenantId, userId],
      )
    })
    const notifications = createExtendedPgRepositories(db)
    async function publishNotice(version: number) {
      const result = await notifications.enqueueNotificationInDb({
        ...member,
        channel: 'IN_APP',
        templateKey: 'site.published',
        payload: { version },
        dedupeKey: 'publish:' + version,
      })
      expect(result.deduplicated).toBe(false)
      return result.notificationId
    }
    const [old] = await inbox()
    if (!old) throw new Error('Missing initial inbox item')
    expect(old).toMatchObject({ eventType: 'site.published', readAt: null })
    const arrivals = new Set<string>()
    for (let version = 1; version <= 49; version++) arrivals.add(await publishNotice(version))
    const full = await inbox()
    expect(full).toHaveLength(50)
    expect(full.at(-1)).toStrictEqual(old)
    arrivals.add(await publishNotice(50))

    const returning = await open()
    expect(returning).toStrictEqual(member)
    const unread = () => hasUnreadInAppNotification(db, returning)
    const receipts = createNotificationReadState(db)
    async function acknowledge(item: Item) {
      const receipt = await receipts.markReadForMember({ ...returning, notificationId: item.id })
      if (!receipt) throw new Error('Missing read receipt')
      expect(receipt.id).toBe(item.id)
      expect(new Date(receipt.readAt).toISOString()).toBe(receipt.readAt)
      return receipt
    }

    const visible = await inbox()
    expect(visible).toHaveLength(50)
    expect(new Set(visible.map((item) => item.id))).toStrictEqual(arrivals)
    expect(visible.every((item) => item.readAt === null && item.id !== old.id)).toBe(true)
    const confirmed: Item[] = []
    for (const item of visible) confirmed.push({ ...item, ...(await acknowledge(item)) })
    expect(await inbox()).toStrictEqual(confirmed)
    expect(await unread()).toBe(true)
    const delayed = await acknowledge(old)
    expect(await unread()).toBe(false)
    expect(await inbox()).toStrictEqual(confirmed)

    const lastId = await publishNotice(51)
    const [latest, ...retained] = await inbox()
    if (!latest) throw new Error('New arrival not visible')
    expect(latest).toMatchObject({ id: lastId, readAt: null })
    expect(retained).toStrictEqual(confirmed.slice(0, 49))
    expect(await unread()).toBe(true)
    expect(await acknowledge(old)).toStrictEqual(delayed)
    expect(await inbox()).toStrictEqual([latest, ...retained])
    expect(await unread()).toBe(true)
    const final = await acknowledge(latest)
    expect(await unread()).toBe(false)
    expect(await inbox()).toStrictEqual([{ ...latest, ...final }, ...retained])
    expect(network).not.toHaveBeenCalled()
  } finally {
    await t.close()
  }
}, 120_000)
