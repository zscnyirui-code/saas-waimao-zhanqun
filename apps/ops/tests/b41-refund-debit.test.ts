// Batch 41: money taken for a refund is named a refund in Ops, not a reversal. Real migrations and the `ops` entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { parseWalletMeteringSnapshotPayload } from '../src/app/wallet-metering/wallet-metering-model'
import { readOpsWalletMeteringSnapshotPayload } from '../src/server/ops-wallet-metering-snapshot'

const staffId = randomUUID()
const tenant = randomUUID()
const request = randomUUID()
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b41-ops', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'fin@b41.test', 'fin')`, [staffId])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS')`, [staffId])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [tenant])
    await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staffId])
    await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 10000)`, [tenant])
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-41', credited_by = $1`, [staffId])
    await tx.query(`INSERT INTO refund_request (id, tenant_id, currency, requested_micros) VALUES ($1, $2, 'USD', 5000000)`, [request, tenant])
    await tx.query(
      `UPDATE refund_request SET status = 'APPROVED', route = 'SAME_NAME_BANK_ACCOUNT', approved_micros = 5000000, fee_minor = 0,
              payout_minor = 500, decided_by = $2, decided_at = now() WHERE id = $1`,
      [request, staffId],
    )
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

describe('Ops recent ledger', () => {
  it('calls a refund debit a refund and can still take it back', async () => {
    const payload = await readOpsWalletMeteringSnapshotPayload(createEntryDb(tdb.appDriver, 'ops') as never, {
      staff: { staffId, staffRole: 'FINANCE_OPS' } as never,
    })
    const debit = payload.ledgerEntries.find((e) => e.entryType !== 'MANUAL_CREDIT')
    expect(debit).toMatchObject({ entryType: 'REFUND_DEBIT', remainingReversibleMinor: '500' })
    const parsed = parseWalletMeteringSnapshotPayload(payload)
    expect(parsed.ok ? parsed.snapshot.ledgerEntries.map((e) => e.entryType) : []).toContain('REFUND_DEBIT')
  })
})
