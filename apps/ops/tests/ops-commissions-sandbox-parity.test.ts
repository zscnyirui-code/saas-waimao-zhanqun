// I8-01 on OPS /commissions: sandbox test charges carry no real money, so staff must see and record the same share
// the agency sees on its own statement (a2_agency_statement, migration 1186).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { verifyOpsPlatformStaffInDb } from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { listAgencyShares, recordAgencyShareReview } from '../src/server/ops-commissions'

vi.mock('@/server/db', () => ({ getOpsDb: vi.fn(), hasConfiguredOpsDatabase: () => true }))

const TENANT_A = 'a6000000-0000-4000-8000-000000000001' // real and sandbox charges
const TENANT_B = 'a6000000-0000-4000-8000-000000000002' // sandbox charges only
const LINK_A = 'b6000000-0000-4000-8000-000000000001'
const LINK_B = 'b6000000-0000-4000-8000-000000000002'
const OWNER_A = 'c6000000-0000-4000-8000-000000000001'
const OWNER_B = 'c6000000-0000-4000-8000-000000000002'
const AGENT_A = 'c6000000-0000-4000-8000-000000000003'
const AGENT_B = 'c6000000-0000-4000-8000-000000000004'
const ADMIN = 'e6000000-0000-4000-8000-000000000001'
const REVIEWER = 'e6000000-0000-4000-8000-000000000002'
const SANDBOX_LIST = '5a4d0000-0000-4000-8000-000000000001'
const SANDBOX_ITEM = '5a4d0000-0000-4000-8000-000000000002'

const month = new Date().toISOString().slice(0, 7)
const from = `${month}-01T00:00:00.000Z`
const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString()

let fx: TestDb
let ops: ReturnType<typeof createEntryDb>
let admin: ReturnType<typeof createEntryDb>

const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  fx.admin.transaction(async (q) => {
    await q.query('SET LOCAL ROLE app_platform')
    return (await q.query<T>(text, params)).rows
  })
const insertId = async (text: string, params: unknown[] = []): Promise<string> => (await sql<{ id: string }>(text, params))[0]!.id

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations() })
  ops = createEntryDb(fx.appDriver, 'ops')
  admin = createEntryDb(fx.appDriver, 'admin')
  for (const [id, email] of [
    [OWNER_A, 'owner-a@example.test'],
    [OWNER_B, 'owner-b@example.test'],
    [AGENT_A, 'agent-a@example.test'],
    [AGENT_B, 'agent-b@example.test'],
    [ADMIN, 'admin@example.test'],
    [REVIEWER, 'reviewer@example.test'],
  ])
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, email])
  await sql(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN, REVIEWER])

  const list = await insertId('INSERT INTO price_list (version, effective_from) VALUES (99, now()) RETURNING id')
  const item = await insertId(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
     VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post_parity', 'COUNT', 'AGGREGATOR_POST', 4000, 5200) RETURNING id`,
    [list],
  )
  await sql("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $1 WHERE id = $2", [ADMIN, list])

  for (const [tenant, slug, owner, agent, link, bps] of [
    [TENANT_A, 'parity-a', OWNER_A, AGENT_A, LINK_A, 1500],
    [TENANT_B, 'parity-b', OWNER_B, AGENT_B, LINK_B, 1000],
  ] as const) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, owner])
    const member = await insertId("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'EDITOR', 'ACTIVE') RETURNING id", [tenant, agent])
    await sql(
      `INSERT INTO partner_agency_link (id, tenant_id, agency_name, agency_contact_email, revenue_share_bps, status, agency_user_id, membership_id, accepted_at)
       VALUES ($1, $2, 'Agency', $3, $4, 'ACTIVE', $5, $6, $7)`,
      [link, tenant, `agent-${slug.slice(-1)}@example.test`, bps, agent, member, from],
    )
    await sql("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [tenant, owner])

    // Sandbox top-up, confirmed through the shipped function, then one sandbox test charge of USD 1.30
    await sql(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id, created_by)
       VALUES ($1, 'USD', 'ONLINE', 1000, 'sandbox', $2, $3)`,
      [tenant, `sbx-${slug}`, owner],
    )
    await admin.asTenant({ tenantId: tenant, userId: owner, actor: 'MEMBER' }, (tx) => tx.query('SELECT * FROM a5_confirm_sandbox_topup($1)', [`sbx-${slug}`]))
    await admin.asTenant({ tenantId: tenant, userId: owner, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
         VALUES ($1, 'USD', 'parity-sandbox', 'THIRD_PARTY', 'sandbox.test_charge', $2, $3, 1, 1000000, 3000, 1300000, 1300000)`,
        [tenant, SANDBOX_LIST, SANDBOX_ITEM],
      ),
    )
  }

  // Client A also has a paid balance and one real charge of 5200 micros
  const paid = await insertId(
    `INSERT INTO topup (tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES ($1, 'USD', 'MANUAL', 1000, 'slip.pdf', $2) RETURNING id`,
    [TENANT_A, OWNER_A],
  )
  await sql("UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-PARITY', credited_by = $1 WHERE id = $2", [ADMIN, paid])
  await admin.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
       VALUES ($1, 'USD', 'parity-real', 'THIRD_PARTY', 'social.post', $2, $3, 1, 4000, 3000, 5200, 5200)`,
      [TENANT_A, list, item],
    ),
  )
}, 120_000)

afterAll(async () => {
  await fx?.close()
})

const agencyStatement = (userId: string) =>
  admin.asAuth({ userId }, async (tx) =>
    (
      await tx.query<{ currency: string; basis_micros: string | number; share_micros: string | number }>('SELECT * FROM a2_agency_statement($1, $2)', [
        from,
        to,
      ])
    ).rows.map((r) => ({ currency: r.currency, basisMicros: String(r.basis_micros), shareMicros: String(r.share_micros) })),
  )
const amounts = async (linkId: string) => (await listAgencyShares(ops, ADMIN, month)).find((r) => r.linkId === linkId)?.amounts
const staff = (id: string) => verifyOpsPlatformStaffInDb(ops, { staffId: id })

describe('OPS agency share uses real charges only', () => {
  it('counts the real charge and leaves the sandbox charge out, exactly as the agency statement does', async () => {
    const expected = [{ currency: 'USD', basisMicros: '5200', shareMicros: '780' }]
    expect(await agencyStatement(AGENT_A)).toEqual(expected)
    expect(await amounts(LINK_A)).toEqual(expected)
  })

  it('shows no charges for a client that only has sandbox charges', async () => {
    expect(await agencyStatement(AGENT_B)).toEqual([])
    expect(await amounts(LINK_B)).toEqual([])
  })

  it('the recorded review keeps the real figures, once, on the right client; a reviewer is refused', async () => {
    const input = { linkId: LINK_A, month, note: 'Figures checked with the agency' }
    await expect(recordAgencyShareReview(ops, await staff(REVIEWER), input)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await recordAgencyShareReview(ops, await staff(ADMIN), input)).toBe('saved')
    expect(await recordAgencyShareReview(ops, await staff(ADMIN), input)).toBe('already')
    const audit = await sql<{ tenant_id: string; amounts: unknown }>(
      `SELECT tenant_id, metadata -> 'amounts' AS amounts FROM audit_log WHERE action = 'agency_commission.review'`,
    )
    expect(audit).toEqual([{ tenant_id: TENANT_A, amounts: [{ currency: 'USD', basisMicros: '5200', shareMicros: '780' }] }])
  })
})
