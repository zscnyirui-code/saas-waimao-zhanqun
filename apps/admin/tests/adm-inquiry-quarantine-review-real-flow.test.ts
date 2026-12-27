// D-53: an inquiry that a member quarantines is held for review. It is not filed as spam and never deleted as spam,
// until a member confirms that it is spam. Real route handlers against the migrated database.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Json = Record<string, unknown>
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as readEvents } from '@/app/api/merchant/inquiries/[inquiryId]/events/route'
import { POST as release } from '@/app/api/merchant/inquiries/[inquiryId]/release/route'
import { PATCH as patchInquiry, GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { POST as spam } from '@/app/api/merchant/inquiries/[inquiryId]/spam/route'
import { GET as listInquiries } from '@/app/api/merchant/inquiries/route'
import { normalizeInquiryStudioItem, resolveInquiryStudioState } from '@/app/inquiries/studio/inquiry-studio-model'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

const sql = <T extends Json>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const [tenant] = await sql<{ id: string }>(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ('hold', 'hold', 'hold', 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
  )
  const [user] = await sql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ('owner@hold.test', 'Owner') RETURNING id`)
  ctx.session = { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [ctx.session.tenantId, ctx.session.userId])
}, 180_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

async function inquiry(): Promise<string> {
  const id = randomUUID()
  await sql(
    `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, status)
     VALUES ($1, $2, 'MANUAL', 'Anna Weber', $3, 'Need 500 LED panels', 'IN_PROGRESS')`,
    [id, ctx.session?.tenantId, `buyer-${id.slice(0, 8)}@lumen-trade.example`],
  )
  return id
}

const send = async (fn: unknown, method: string, inquiryId: string, body: unknown): Promise<number> => {
  const res = await (fn as (r: Request, c: object) => Promise<Response>)(
    new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryId}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ inquiryId }) },
  )
  return res.status
}
const patch = (id: string, status: string) => send(patchInquiry, 'PATCH', id, { status })

async function list(query = '') {
  const res = await listInquiries(new Request(`${ORIGIN}/api/merchant/inquiries${query}`))
  return (await res.json()) as { items: { id: string; status: string }[]; statusCounts: Record<string, number>; matched: number }
}
const statusInList = async (id: string, query = '') => (await list(query)).items.find((item) => item.id === id)?.status
const deletedOn = async (id: string) => (await sql<{ d: string }>('SELECT pii_purge_after::text AS d FROM inquiry WHERE id = $1', [id]))[0]?.d ?? ''

it('keeps a quarantined inquiry out of spam and keeps its normal deletion date, also after a reload', async () => {
  const id = await inquiry()
  const normal = await deletedOn(id)
  expect(normal > day(300)).toBe(true)
  const spamBefore = (await list()).statusCounts.SPAM

  expect(await patch(id, 'quarantine')).toBe(200)

  expect(await deletedOn(id)).toBe(normal)
  expect(await statusInList(id)).toBe('QUARANTINED')
  expect((await list()).statusCounts.SPAM).toBe(spamBefore)
  expect(await statusInList(id, '?status=spam')).toBeUndefined()
  expect(await statusInList(id, '?status=processing')).toBe('QUARANTINED')

  const res = await readInquiry(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ inquiryId: id }) })
  const detail = (await res.json()) as { inquiry: Json }
  expect(detail.inquiry.status).toBe('QUARANTINED')
  const item = normalizeInquiryStudioItem({ ...detail.inquiry, isMine: true } as never)
  expect(resolveInquiryStudioState({ inquiry: item, actorRole: 'owner' })).toBe('quarantine')

  const events = (await (await readEvents(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ inquiryId: id }) })).json()) as {
    events: { summary: string | null }[]
  }
  expect(events.events.map((e) => e.summary)).toContain('IN_PROGRESS > QUARANTINED')
})

it('sends nothing to the buyer while it is held, and goes back to the inbox on release', async () => {
  const id = await inquiry()
  const normal = await deletedOn(id)
  await patch(id, 'quarantine')
  // the stored state is the one every mail trigger refuses
  expect((await sql('SELECT status FROM inquiry WHERE id = $1', [id]))[0]?.status).toBe('SPAM')
  expect(await send(release, 'POST', id, { sourceBox: 'quarantine', targetBox: 'inbox' })).toBe(200)
  expect(await statusInList(id)).toBe('NEW')
  expect((await deletedOn(id)) >= normal).toBe(true)
})

it.each([
  ['the studio or the phone', (id: string) => patch(id, 'SPAM')],
  ['the quarantine box', (id: string) => send(spam, 'POST', id, { sourceBox: 'quarantine', confirmSpam: true, addToSuppression: false })],
  ['the spam dialog', (id: string) => send(spam, 'POST', id, { mode: 'ARCHIVE_ONLY', reasonCode: 'PHISHING_SCAM', blockTarget: null, note: '' })],
])('becomes spam, deleted after 30 days, once a member confirms it in %s', async (_where, confirm) => {
  const id = await inquiry()
  await patch(id, 'quarantine')
  expect(await confirm(id)).toBe(200)
  expect(await statusInList(id)).toBe('SPAM')
  expect(await deletedOn(id)).toBe(day(30))
})

it('still files an inquiry marked as spam directly as spam, and can take it back for review', async () => {
  const id = await inquiry()
  await patch(id, 'spam')
  expect(await statusInList(id)).toBe('SPAM')
  expect(await deletedOn(id)).toBe(day(30))
  expect(await patch(id, 'quarantine')).toBe(200)
  expect(await statusInList(id)).toBe('QUARANTINED')
  expect((await deletedOn(id)) > day(300)).toBe(true)
})
