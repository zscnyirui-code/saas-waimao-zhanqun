// #115 /settings/verification: the owner appeals a rejected case once. Real route handlers, migrations and `admin`
// database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as appeal } from '@/app/api/merchant/kyb/appeals/route'
import { GET as status } from '@/app/api/merchant/kyb/status/route'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a4150000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, OUTSIDER, CASE] = [uid(1), uid(2), uid(11), uid(12), uid(13), uid(21)]

describe('#115 KYB appeal', () => {
  let tdb: TestDb
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const send = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await appeal(
      new Request(`${ORIGIN}/api/merchant/kyb/appeals`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ appealReason: 'The certificate is current.', evidenceSummary: 'Registry extract', truthfulnessConfirmed: true }),
      }),
    )
    return res.status
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [OUTSIDER, B, 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
    // A case that was submitted and then rejected by the platform
    await platform('INSERT INTO kyb_case (id, tenant_id) VALUES ($1, $2)', [CASE, A])
    await platform(
      `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, $2, 'REGISTRATION_CERT', 'private/reg.pdf', 'application/pdf', 3, $3)`,
      [A, CASE, 'a'.repeat(64)],
    )
    await platform(
      `INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
       VALUES ($1, $2, 'Controller', true, 'MY', 'MY')`,
      [A, CASE],
    )
    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
       VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_1')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
    // the first submission is the owner's own write (R-063 and the document checks apply)
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `UPDATE kyb_case SET status = 'IN_REVIEW', registration_country = 'MY', registration_no = 'R1', legal_name = 'Acme',
           legal_representative = 'Lee', registered_address = 'Street 1' WHERE id = $1`,
        [CASE],
      ),
    )
    await platform("UPDATE kyb_case SET status = 'REJECTED', decision_reason = 'unreadable' WHERE id = $1", [CASE])
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('puts the case back into review exactly once, for the owner only', async () => {
    expect(await send(ADMIN)).toBe(403)
    expect(await send(OUTSIDER, B)).toBe(409)
    expect(await send(OWNER)).toBe(201)
    const read = await status(new Request(`${ORIGIN}/api/merchant/kyb/status`))
    expect(await read.json()).toMatchObject({ case: { status: 'IN_REVIEW', appealUsed: true } })
    expect(await send(OWNER)).toBe(409)
    expect(await platform('SELECT tenant_id, category, opened_by FROM ticket')).toEqual([{ tenant_id: A, category: 'KYB', opened_by: OWNER }])
  })
})
