// OPS:/commissions：授权与扣费来自真实表，核对记录只落一次、进审计、只读角色被拒、不动任何钱。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { verifyOpsPlatformStaffInDb } from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { listAgencyShares, recordAgencyShareReview } from '../src/server/ops-commissions'

vi.mock('@/server/db', () => ({ getOpsDb: vi.fn(), hasConfiguredOpsDatabase: () => true }))

const TENANT_A = 'a5000000-0000-4000-8000-000000000001'
const TENANT_B = 'a5000000-0000-4000-8000-000000000002'
const LINK_A = 'b5000000-0000-4000-8000-000000000001'
const LINK_B = 'b5000000-0000-4000-8000-000000000002'
const AGENT = 'c5000000-0000-4000-8000-000000000001'
const MEMBER = 'c5000000-0000-4000-8000-000000000002'
const ADMIN = 'e5000000-0000-4000-8000-000000000001'
const REVIEWER = 'e5000000-0000-4000-8000-000000000002'

let fx: TestDb
let db: ReturnType<typeof createEntryDb>
const month = new Date().toISOString().slice(0, 7)

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fx.appDriver, 'ops')
  await fx.admin.transaction(async (q) => {
    await q.query('SET LOCAL ROLE app_platform')
    await q.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1,'agency-a','Alpha Pumps','Alpha Pumps','MY','lighting','1.0','ACTIVE'), ($2,'agency-b','Beta Valves','Beta Valves','MY','lighting','1.0','ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await q.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1,'agent@example.test','Agent'), ($2,'admin@example.test','Admin Staff'), ($3,'rev@example.test','Reader Staff')`,
      [AGENT, ADMIN, REVIEWER],
    )
    await q.query(`INSERT INTO staff_account (user_id, role) VALUES ($1,'PLATFORM_ADMIN'), ($2,'REVIEWER')`, [ADMIN, REVIEWER])
    await q.query(`INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1,$2,$3,'EDITOR','ACTIVE')`, [MEMBER, TENANT_A, AGENT])
    await q.query(
      `INSERT INTO partner_agency_link (id, tenant_id, agency_name, agency_contact_email, revenue_share_bps, status, agency_user_id, membership_id, accepted_at)
       VALUES ($1,$2,'North Agency','agent@example.test',1500,'ACTIVE',$3,$4, date_trunc('month', now()))`,
      [LINK_A, TENANT_A, AGENT, MEMBER],
    )
    await q.query(
      `INSERT INTO partner_agency_link (id, tenant_id, agency_name, agency_contact_email, revenue_share_bps) VALUES ($1,$2,'South Agency','south@example.test',1000)`,
      [LINK_B, TENANT_B],
    )
  })
  // 客户钱包里一笔真实的用量扣费（5200 微美元）
  const sql = (text: string, params: unknown[] = []) =>
    fx.admin.transaction(async (q) => {
      await q.query('SET LOCAL ROLE app_platform')
      return (await q.query<{ id: string }>(text, params)).rows[0]?.id
    })
  const list = await sql('INSERT INTO price_list (version, effective_from) VALUES (99, now()) RETURNING id')
  const item = await sql(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
     VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post_ops', 'COUNT', 'AGGREGATOR_POST', 4000, 5200) RETURNING id`,
    [list],
  )
  await sql("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $1 WHERE id = $2", [ADMIN, list])
  await sql("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [TENANT_A, AGENT])
  const topup = await sql(
    "INSERT INTO topup (tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES ($1, 'USD', 'MANUAL', 1000, 'slip.pdf', $2) RETURNING id",
    [TENANT_A, AGENT],
  )
  await sql("UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-OPS', credited_by = $1 WHERE id = $2", [ADMIN, topup])
  await createEntryDb(fx.appDriver, 'admin').asTenant({ tenantId: TENANT_A, userId: AGENT, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
       VALUES ($1, 'USD', 'ops-usage', 'THIRD_PARTY', 'social.post', $2, $3, 1, 4000, 3000, 5200, 5200)`,
      [TENANT_A, list, item],
    ),
  )
}, 120_000)

afterAll(async () => {
  await fx?.close()
})

const staff = (id: string) => verifyOpsPlatformStaffInDb(db, { staffId: id })

describe('agency revenue share ledger', () => {
  it('lists the stored authorizations; a QA session sees only its own tenants', async () => {
    const rows = await listAgencyShares(db, ADMIN, month)
    expect(rows.map((r) => [r.tenantName, r.status, r.shareBps])).toEqual([
      ['Alpha Pumps', 'ACTIVE', 1500],
      ['Beta Valves', 'PENDING', 1000],
    ])
    expect(rows[0]?.amounts).toEqual([{ currency: 'USD', basisMicros: '5200', shareMicros: '780' }])
    expect(rows[1]?.amounts).toEqual([])
    expect((await listAgencyShares(db, ADMIN, month, [TENANT_B])).map((r) => r.linkId)).toEqual([LINK_B])
  })

  it('stores one review per authorization and month, audited, and refuses a reviewer', async () => {
    const input = { linkId: LINK_A, month, note: 'Figures checked with the merchant' }
    await expect(recordAgencyShareReview(db, await staff(REVIEWER), input)).rejects.toMatchObject({ code: 'forbidden' })
    expect((await listAgencyShares(db, ADMIN, month))[0]?.review).toBeNull()

    expect(await recordAgencyShareReview(db, await staff(ADMIN), input)).toBe('saved')
    expect(await recordAgencyShareReview(db, await staff(ADMIN), input)).toBe('already')
    expect((await listAgencyShares(db, ADMIN, month))[0]?.review).toMatchObject({ by: 'Admin Staff', note: input.note })
    const audit = await fx.admin.transaction(async (q) => {
      await q.query('SET LOCAL ROLE app_platform')
      return q.query<{ tenant_id: string; staff_id: string }>(`SELECT tenant_id, staff_id FROM audit_log WHERE action = 'agency_commission.review'`)
    })
    expect(audit.rows).toEqual([{ tenant_id: TENANT_A, staff_id: ADMIN }])
    await expect(recordAgencyShareReview(db, await staff(ADMIN), { ...input, linkId: LINK_B })).rejects.toMatchObject({ code: 'conflict' })
  })
})
