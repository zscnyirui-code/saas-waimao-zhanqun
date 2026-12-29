// @vitest-environment node
// "Create quote" claims with "only if free": a list read earlier must not take an inquiry from a colleague, and spam or
// held inquiries are not claimed. The deliberate assignment keeps working. Real migrations and `admin` entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

import { POST as assign } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'

const ORIGIN = 'https://admin.neutral-host.test'
const tenantId = randomUUID()
const [owner, sales] = [randomUUID(), randomUUID()]
let tdb: TestDb

const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'b43-c', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId],
  )
  await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@b43.test', 'Owner'), ($2, 's@b43.test', 'Ben Lim')`, [owner, sales])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($1, $3, 'SALES', 'ACTIVE')`, [
    tenantId,
    owner,
    sales,
  ])
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

const inquiry = async (assignee: string | null, status = 'NEW', held = false) => {
  const id = randomUUID()
  await sql(`INSERT INTO inquiry (id, tenant_id, channel, message, assignee_id, status, held_for_review) VALUES ($1, $2, 'WEB_FORM', 'm', $3, $4, $5)`, [
    id,
    tenantId,
    assignee,
    status,
    held,
  ])
  return id
}

const claim = async (id: string, body: Record<string, unknown>) => {
  who.session = { tenantId, userId: owner }
  const res = await assign(
    new Request(`${ORIGIN}/api/merchant/inquiries/${id}/assign`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ inquiryId: id }) },
  )
  return { status: res.status, body: (await res.json()) as { code?: string; reason?: string } }
}

const holder = async (id: string) => (await sql<{ assignee_id: string | null }>('SELECT assignee_id FROM inquiry WHERE id = $1', [id]))[0]?.assignee_id

describe('claim only if free', () => {
  it('takes a free inquiry, and again when it is already one’s own', async () => {
    const id = await inquiry(null)
    expect((await claim(id, { onlyIfFree: true })).status).toBe(200)
    expect((await claim(id, { onlyIfFree: true })).status).toBe(200)
    expect(await holder(id)).toBe(owner)
  })

  it('leaves a colleague’s inquiry with the colleague, while a deliberate assignment still moves it', async () => {
    const id = await inquiry(sales, 'IN_PROGRESS')
    expect(await claim(id, { onlyIfFree: true })).toMatchObject({ status: 409, body: { code: 'conflict', reason: 'assigned_elsewhere' } })
    expect(await holder(id)).toBe(sales)
    expect((await claim(id, {})).status).toBe(200)
    expect(await holder(id)).toBe(owner)
  })

  it.each([
    ['spam', false],
    ['held for review', true],
  ])('refuses to claim for a quote an inquiry that is %s, while a plain claim leaves it where it is', async (_name, held) => {
    const id = await inquiry(null, 'SPAM', held)
    expect(await claim(id, { onlyIfFree: true, forQuote: true })).toMatchObject({ status: 409, body: { code: 'conflict', reason: 'not_claimable' } })
    expect(await holder(id)).toBeNull()
    expect((await claim(id, { onlyIfFree: true })).status).toBe(200)
    expect(await sql('SELECT status, held_for_review, assignee_id FROM inquiry WHERE id = $1', [id])).toEqual([
      { status: 'SPAM', held_for_review: held, assignee_id: owner },
    ])
  })
})
