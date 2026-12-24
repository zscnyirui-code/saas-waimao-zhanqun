import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: () => mocks.session() }))
vi.mock('@/server/db', () => ({ getDb: () => mocks.db() }))

import { GET as getFirstFund } from '@/app/api/wallet/first-fund/route'
import { POST as postTransfer } from '@/app/api/wallet/transfers/route'
import { normalizePersistedTransferReceipt } from '@/app/wallet/transfer/wallet-governance-model'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'
import { buildManualTransferReceipt } from '@/server/manual-transfer-receipt'

const STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://admin.residential-agent.com'

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('required synthetic fixture missing')
  return value
}

describe('Track 2 #138 authoritative pending transfer receipt', () => {
  let tdb: TestDb
  let tenants: { tenantId: string; userId: string }[]

  beforeAll(async () => {
    tdb = await createTestDb()
    tenants = await tdb.db.asPlatform({ staffId: STAFF, reason: 'isolated transfer receipt fixtures' }, async (tx) => {
      const pack = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      if (!pack) throw new Error('seeded industry pack required')
      const result = []
      for (const slug of ['t2-receipt-a', 't2-receipt-b']) {
        const tenantId = (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1,$1,$1,'SG',$2,$3,'ACTIVE') RETURNING id::text AS id",
            [slug, pack.pack_code, pack.version],
          )
        ).rows[0]?.id
        const userId = (
          await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1,$2) RETURNING id::text AS id', [
            slug + '@example.test',
            slug,
          ])
        ).rows[0]?.id
        if (!tenantId || !userId) throw new Error('fixture creation failed')
        await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [tenantId, userId])
        result.push({ tenantId, userId })
      }
      return result
    })
    mocks.db.mockResolvedValue(tdb.db)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('POST 201 and replay 200 preserve TRF/date/1543 pending/zero available; reload matches DB with honest absent attachment and B sees none', async () => {
    const a = present(tenants[0])
    const b = present(tenants[1])
    mocks.session.mockResolvedValue(a)
    const body = {
      currency: 'USD',
      amountMinor: '1543',
      remittanceRef: 'T2-RECEIPT-1543',
      payerAccountName: 'QA Payer',
      slipFileName: 'not-uploaded.pdf',
      slipFileSize: 1024,
      slipMimeType: 'application/pdf',
    }
    const req = () =>
      new Request(ORIGIN + '/api/wallet/transfers', {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const first = await postTransfer(req())
    expect(first.status).toBe(201)
    const p = await first.json()
    const replay = await postTransfer(req())
    expect(replay.status).toBe(200)
    const r = await replay.json()
    expect(r.transfer).toEqual(p.transfer)
    expect(p.transfer).toMatchObject({
      amountMinor: '1543',
      currency: 'USD',
      payerAccountName: 'QA Payer',
      attachmentState: 'NOT_STORED',
      status: 'PENDING_REVIEW',
    })
    expect(p.transfer.transferId).toMatch(/^TRF-[A-F0-9]{8}$/)
    expect(p.wallet).toMatchObject({ pendingReviewMinor: '1543', availableBalanceMinor: '0' })
    expect(r.wallet).toEqual(p.wallet)

    const dbRows = await tdb.db.asTenant(
      { ...a, actor: 'MEMBER', readOnly: true },
      async (tx) =>
        (
          await tx.query<{ id: string; currency: string; amount_minor: string; note: string | null; created_at: Date; slip_storage_key: string | null }>(
            "SELECT id::text, currency, amount_minor::text, note, created_at, slip_storage_key FROM topup WHERE tenant_id=$1::uuid AND method='MANUAL'",
            [a.tenantId],
          )
        ).rows,
    )
    expect(dbRows).toHaveLength(1)
    expect(dbRows[0]?.slip_storage_key).toBeNull()
    const fromDb = buildManualTransferReceipt(present(dbRows[0]))
    expect(fromDb).toEqual(p.transfer)
    const ui = normalizePersistedTransferReceipt(fromDb)
    expect(ui).not.toBeNull()
    expect(ui?.fileName).toBe('')
    expect(ui?.fileSize).toBe(0)
    expect(ui?.fileType).toBe('')
    const html = renderToStaticMarkup(
      h(WalletGovernancePanel, { locale: 'en', walletCurrency: 'USD', liveApiEnabled: true, initialSlipRecords: [present(ui)] }),
    )
    expect(html).toContain(p.transfer.transferId)
    expect(html).toContain(p.transfer.submittedAt)
    expect(html).toContain('USD 15.43')
    expect(html).toContain('Not stored')
    expect(html).not.toContain('not-uploaded.pdf')
    expect(html).not.toContain('transfer-slip.pdf')
    const latest = await (await getFirstFund()).json()
    expect(latest.latestTransfer).toMatchObject({
      transferId: p.transfer.transferId,
      submittedAt: p.transfer.submittedAt,
      amountMinor: '1543',
      payerAccountName: 'QA Payer',
    })
    mocks.session.mockResolvedValue(b)
    const bView = await (await getFirstFund()).json()
    expect(bView.latestTransfer).toBeNull()
    expect(bView.pendingReviewMinor).toBe('0')
  })

  it('does not invent receipt or attachment from incomplete success payload', () => {
    expect(normalizePersistedTransferReceipt({ transferId: 'TRF-12345678' })).toBeNull()
    const legacy = buildManualTransferReceipt({
      id: '12345678-0000-4000-8000-000000001234',
      currency: 'USD',
      amount_minor: '1543',
      note: 'LEGACY | arbitrary note, not a verified payer',
      created_at: '2026-12-24T00:00:00.000Z',
      slip_storage_key: null,
    })
    expect(legacy.payerAccountName).toBeNull()
    expect(legacy.attachmentState).toBe('NOT_STORED')
  })
})
