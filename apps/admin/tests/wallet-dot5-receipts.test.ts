import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { GET as getAutoTopup } from '@/app/api/wallet/auto-topup/route'
import { GET as getFirstFund } from '@/app/api/wallet/first-fund/route'
import { POST as postTransfer } from '@/app/api/wallet/transfers/route'
import { normalizeOverrunHoldsResponse, resolveOverrunDecisionReceipt } from '@/app/wallet/budget-overrun/wallet-budget-overrun-model'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

describe('Dot5 #1850 & #1858 Track 2 wallet receipts, idempotency, credited_at window, and overrun terminal locks (real PGlite)', () => {
  let tdb: TestDb
  let tenantA = ''
  let tenantB = ''
  let ownerA = ''
  let ownerB = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed wallet dot5 test' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      let pack = pv?.pack_code ?? 'lighting'
      let ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      } else {
        pack = pv.pack_code
        ver = pv.version
      }

      const ta =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('wallet-dot5-a', 'Wallet Dot5 A', '钱包测试A', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''
      const tb =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('wallet-dot5-b', 'Wallet Dot5 B', '钱包测试B', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const ua =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('wallet-dot5-a@example.com', 'Wallet Owner A') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''
      const ub =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('wallet-dot5-b@example.com', 'Wallet Owner B') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''

      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [ta, ua])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tb, ub])

      // Open wallet for Tenant B and credit a current-month auto-topup via PENDING -> CREDITED transition
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, 'USD', $2::uuid)", [tb, ub])
      const tbTopup =
        (
          await tx.query<{ id: string }>(
            `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, is_auto, provider, provider_payment_id)
             VALUES ($1::uuid, 'USD', 'ONLINE', 'PENDING', 9999, true, 'stripe', 'pi_tb_auto_1')
             RETURNING id::text AS id`,
            [tb],
          )
        ).rows[0]?.id ?? ''
      await tx.query("UPDATE topup SET status = 'CREDITED' WHERE id = $1::uuid", [tbTopup])

      return { ta, tb, ua, ub }
    })

    tenantA = seeded.ta
    tenantB = seeded.tb
    ownerA = seeded.ua
    ownerB = seeded.ub
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetDb.mockResolvedValue(tdb.db)
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: ownerA })
  })

  it('#1858: POST /api/wallet/transfers is transactionally idempotent, avoids synthetic slip_storage_key, and GET /api/wallet/first-fund preserves exact remittanceRef and terminal states', async () => {
    const body = JSON.stringify({
      currency: 'USD',
      amountMinor: 1500,
      remittanceRef: 'FIXTURE-REF-123',
      payerAccountName: 'Nordic Buyer Trading AB',
      slipFileName: 'wire-receipt.pdf',
      slipFileSize: 0,
      slipMimeType: 'application/pdf',
    })

    const req1 = new Request('https://admin.residential-agent.com/api/wallet/transfers', {
      method: 'POST',
      headers: {
        origin: 'https://admin.residential-agent.com',
        'content-type': 'application/json',
      },
      body,
    })
    const res1 = await postTransfer(req1)
    expect(res1.status).toBe(201)
    const json1 = await res1.json()
    expect(json1.deduplicated).toBe(false)
    expect(json1.transfer.remittanceRef).toBe('FIXTURE-REF-123')
    expect(json1.wallet.pendingReviewMinor).toBe('1500')

    // Replay exact same synthetic transfer intent -> idempotent (200, same transferId, still 1 row, pending 1500, zero ledger credit)
    const req2 = new Request('https://admin.residential-agent.com/api/wallet/transfers', {
      method: 'POST',
      headers: {
        origin: 'https://admin.residential-agent.com',
        'content-type': 'application/json',
      },
      body,
    })
    const res2 = await postTransfer(req2)
    expect(res2.status).toBe(200)
    const json2 = await res2.json()
    expect(json2.deduplicated).toBe(true)
    expect(json2.transfer.transferId).toBe(json1.transfer.transferId)
    expect(json2.wallet.pendingReviewMinor).toBe('1500')
    expect(json2.wallet.availableBalanceMinor).toBe('0')

    // Inspect DB directly: exactly 1 topup row, slip_storage_key IS NULL, bank_reference IS NULL
    const dbRows = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'verify transfer row' }, async (tx) => {
      return (
        await tx.query<{ id: string; slip_storage_key: string | null; bank_reference: string | null }>(
          "SELECT id::text AS id, slip_storage_key, bank_reference FROM topup WHERE tenant_id = $1::uuid AND method = 'MANUAL'",
          [tenantA],
        )
      ).rows
    })
    expect(dbRows).toHaveLength(1)
    expect(dbRows[0]?.slip_storage_key).toBeNull()
    expect(dbRows[0]?.bank_reference).toBeNull()
    const topupId = dbRows[0]?.id ?? ''

    // Fresh-session GET /api/wallet/first-fund returns exact FIXTURE-REF-123 (without "| Payer Name")
    const ff1 = await (await getFirstFund()).json()
    expect(ff1.latestTransfer.remittanceRef).toBe('FIXTURE-REF-123')
    expect(ff1.latestTransfer.status).toBe('PENDING_REVIEW')
    expect(ff1.pendingReviewMinor).toBe('1500')

    // Terminal status FAILED must NOT collapse into PENDING_REVIEW
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'set topup FAILED' }, async (tx) => {
      await tx.query("UPDATE topup SET status = 'FAILED' WHERE id = $1::uuid", [topupId])
    })
    const ffFailed = await (await getFirstFund()).json()
    expect(ffFailed.latestTransfer.status).toBe('FAILED')
    expect(ffFailed.pendingReviewMinor).toBe('0')

    // Also verify CANCELLED and EXPIRED on newly created topups
    for (const terminalStatus of ['CANCELLED', 'EXPIRED'] as const) {
      const nextId = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: `seed ${terminalStatus}` }, async (tx) => {
        const ins = await tx.query<{ id: string }>(
          `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, note, created_by)
               VALUES ($1::uuid, 'USD', 'MANUAL', 'PENDING', 600, 'REF-TERM-999 | Payer', $2::uuid)
               RETURNING id::text AS id`,
          [tenantA, ownerA],
        )
        const id = ins.rows[0]?.id ?? ''
        await tx.query('UPDATE topup SET status = $2 WHERE id = $1::uuid', [id, terminalStatus])
        return id
      })
      expect(nextId).toBeTruthy()
      const ffTerm = await (await getFirstFund()).json()
      expect(ffTerm.latestTransfer.status).toBe(terminalStatus)
      expect(ffTerm.latestTransfer.remittanceRef).toBe('REF-TERM-999')
    }
  })

  it('#1850: GET /api/wallet/auto-topup sums current-month auto-topups by credited_at (including prior-month-created / current-month-credited 4321) and excludes PENDING & other tenants', async () => {
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed auto topup credited_at window' }, async (tx) => {
      // Prior-month created, current-month credited -> MUST be included (4321)
      const autoId =
        (
          await tx.query<{ id: string }>(
            `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, is_auto, provider, provider_payment_id, created_at)
             VALUES (
               $1::uuid, 'USD', 'ONLINE', 'PENDING', 4321, true, 'stripe', 'pi_ta_auto_1',
               (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '2 days'
             )
             RETURNING id::text AS id`,
            [tenantA],
          )
        ).rows[0]?.id ?? ''
      await tx.query("UPDATE topup SET status = 'CREDITED' WHERE id = $1::uuid", [autoId])

      // Current-month PENDING auto-topup -> MUST be excluded
      await tx.query(
        `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, is_auto, provider, provider_payment_id, created_at)
         VALUES ($1::uuid, 'USD', 'ONLINE', 'PENDING', 7777, true, 'stripe', 'pi_ta_auto_pending', now())`,
        [tenantA],
      )
    })

    const res = await getAutoTopup(new Request('https://admin.residential-agent.com/api/wallet/auto-topup'))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.monthlyUsedCents).toBe(4321)

    // Tenant B still only sees its own 9999
    mockCurrentSession.mockResolvedValue({ tenantId: tenantB, userId: ownerB })
    const resB = await getAutoTopup(new Request('https://admin.residential-agent.com/api/wallet/auto-topup'))
    expect(resB.status).toBe(200)
    expect((await resB.json()).monthlyUsedCents).toBe(9999)
  })

  it('#1858: resolveOverrunDecisionReceipt prefers authoritative server releasedHoldCents (125 over estimated 250), and normalizes SETTLED & UNKNOWN states cleanly', () => {
    const holds = normalizeOverrunHoldsResponse({
      items: [
        {
          holdId: 'hold-stop-1',
          taskName: 'Catalog Batch Translation',
          taskRef: 'TSK-101',
          currency: 'USD',
          originalEstimateCents: 400,
          actualSpentCents: 150,
          requestedNewCapCents: 600,
          status: 'paused_overrun',
        },
        {
          holdId: 'hold-settled-1',
          taskName: 'Settled Job',
          taskRef: 'TSK-102',
          currency: 'USD',
          originalEstimateCents: 300,
          actualSpentCents: 280,
          requestedNewCapCents: 450,
          status: 'SETTLED',
        },
        {
          holdId: 'hold-unknown-1',
          taskName: 'Unknown Status Job',
          taskRef: 'TSK-103',
          currency: 'USD',
          originalEstimateCents: 300,
          actualSpentCents: null,
          requestedNewCapCents: 450,
          status: 'MYSTERY_STATE',
        },
      ],
    })

    expect(holds[0]?.status).toBe('paused_overrun')
    expect(holds[1]?.status).toBe('settled')
    expect(holds[2]?.status).toBe('unknown')

    const stopTarget = holds[0]
    if (!stopTarget) throw new Error('missing stopTarget')
    const receipt = resolveOverrunDecisionReceipt(stopTarget, 'stop', {
      receiptRef: 'RCP-SRV-125',
      releasedHoldCents: 125,
    })
    expect(receipt.releasedHoldCents).toBe(125n)
  })
})
