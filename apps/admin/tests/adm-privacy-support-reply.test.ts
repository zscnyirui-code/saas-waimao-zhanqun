// #107 /settings/privacy-dsar: the reply platform support writes when closing a member's own request is shown back to
// that member, and to nobody else. Real route handlers, migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveDsarDetailFromHttp } from '@/app/settings/privacy-dsar/privacy-dsar-model'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as detail } from '@/app/api/privacy/requests/[requestId]/route'
import { POST as create, GET as list } from '@/app/api/privacy/requests/route'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1080000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, OWNER, SALES, STAFF] = [uid(1), uid(11), uid(12), uid(21)]
const REPLY = `We could not carry out the erasure.\n\nNo data has been deleted by closing this request. ${'Kept by law. '.repeat(60)}`.trim()

describe('#107 support reply on a closed request', () => {
  let tdb: TestDb
  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [A],
      )
      for (const id of [OWNER, SALES, STAFF]) await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      for (const [id, role] of [
        [OWNER, 'OWNER'],
        [SALES, 'SALES'],
      ]) {
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [A, id, role])
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('returns the whole reply to the member who filed it only', async () => {
    ctx.session = { tenantId: A, userId: OWNER }
    const made = await create(
      new Request(`${ORIGIN}/api/privacy/requests`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'lookup', note: 'please' }),
      }),
    )
    const id = ((await made.json()) as { request: { id: string } }).request.id
    // 和运营台办结时一样：员工回复加工单办结
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'STAFF', $3, $4)`, [A, id, STAFF, REPLY])
      await tx.query(`UPDATE ticket SET status = 'RESOLVED' WHERE id = $1`, [id])
    })
    const read = () => detail(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ requestId: id }) })
    const shown = resolveDsarDetailFromHttp(200, await (await read()).json())
    expect(shown.record?.supportReplies).toEqual([REPLY])
    expect(((await (await list()).json()) as { requests: { supportReplies: string[] }[] }).requests[0]?.supportReplies).toEqual([REPLY])

    ctx.session = { tenantId: A, userId: SALES }
    expect((await read()).status).toBe(404)
    expect(JSON.stringify(await (await list()).json())).not.toContain('erasure')
  })
})
