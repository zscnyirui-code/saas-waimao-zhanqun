// Page item #53 /marketing/posts: write, edit and withdraw drafts; nothing is ever marked as posted. Real route handlers,
// migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const stubs = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: stubs.getDb }))
vi.mock('@/server/session', () => ({ currentSession: stubs.session }))

import { PUT } from '@/app/api/merchant/social-post-drafts/[draftId]/route'
import { GET, POST } from '@/app/api/merchant/social-post-drafts/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#53 post drafts', () => {
  let tdb: TestDb
  let id = ''
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => stubs.session.mockResolvedValue(who[name])
  const request = (body: unknown) =>
    new Request(`${ORIGIN}/api/merchant/social-post-drafts`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const change = (draftId: string, body: unknown) => PUT(request(body), { params: Promise.resolve({ draftId }) })
  const read = async () => (await GET()).json()
  const draft = { platform: 'LINKEDIN', body: 'New line of lamps', plannedAt: null }

  beforeAll(async () => {
    tdb = await createTestDb()
    stubs.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@acme.test`])
        const row = await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@acme.test`, role],
        )
        who[name as string] = row.rows[0] as { tenantId: string; userId: string }
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('is written, edited and withdrawn, and reads back with counts', async () => {
    as('owner')
    expect(await read()).toEqual({ drafts: [], counts: { DRAFT: 0, WITHDRAWN: 0 } })
    const created = await POST(request(draft))
    expect(created.status).toBe(201)
    id = (await created.json()).id
    const edited = { platform: 'X', body: 'Edited text', plannedAt: '2027-01-05T09:30:00.000Z' }
    expect((await change(id, edited)).status).toBe(200)
    expect(await read()).toEqual({ drafts: [{ id, status: 'DRAFT', ...edited }], counts: { DRAFT: 1, WITHDRAWN: 0 } })
    expect((await change(id, { status: 'WITHDRAWN' })).status).toBe(200)
    expect((await change(id, edited)).status).toBe(404)
    expect((await read()).counts).toEqual({ DRAFT: 0, WITHDRAWN: 1 })
  })

  it('refuses bad input, the wrong role and another workspace', async () => {
    as('owner')
    expect((await POST(request({ ...draft, body: '  ' }))).status).toBe(400)
    const mine = (await (await POST(request(draft))).json()).id
    as('sales')
    expect((await GET()).status).toBe(403)
    expect((await POST(request(draft))).status).toBe(403)
    expect((await change(mine, { status: 'WITHDRAWN' })).status).toBe(403)
    as('other')
    expect((await read()).drafts).toEqual([])
    expect((await change(mine, { status: 'WITHDRAWN' })).status).toBe(404)
    as('owner')
    expect((await read()).counts).toEqual({ DRAFT: 1, WITHDRAWN: 1 })
  })
})
