// /wallet/billing reads the stored tax profile back, /wallet/cost-cap shows the workspace's balance in its own currency.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))

import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import billingCopy from '@/app/wallet/billing/messages.en.json'
import { TaxProfileSampleSection } from '@/app/wallet/billing/tax-profile-sample-section'
import { computeMonthlySummary } from '@/app/wallet/billing/wallet-billing-model'
import { readCostCapBalance } from '@/app/wallet/cost-cap/cost-cap-balance-read'
import { WalletCostCapWorkbench } from '@/app/wallet/cost-cap/wallet-cost-cap-workbench'

const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const A = { tenantId: id(1), userId: id(3) }
const B = { tenantId: id(2), userId: id(4) }

let tdb: TestDb

describe('wallet pages read the workspace own records', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, t] of [A, B].entries()) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [t.userId, `p${n}@example.com`])
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [t.tenantId, `prof-${n}`],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.tenantId, t.userId])
      }
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A.tenantId, A.userId])
      await tx.query(
        `INSERT INTO invoice_profile (tenant_id, legal_name, tax_id, registered_address, billing_email)
         VALUES ($1, 'Alpha Trading', '91310000MA1K4BCD2X', '1 Alpha Road', 'bill@alpha.example')`,
        [A.tenantId],
      )
    })
  }, 180_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('returns the stored tax profile to its own workspace only', async () => {
    expect((await readBillingLedger(A as never)).taxProfile).toEqual({
      legalTitle: 'Alpha Trading',
      taxId: '91310000MA1K4BCD2X',
      billingEmail: 'bill@alpha.example',
      addressPhone: '1 Alpha Road',
    })
    expect((await readBillingLedger(B as never)).taxProfile).toBeNull()
  })

  it('offers only fields the server stores', () => {
    const html = renderToStaticMarkup(
      h(TaxProfileSampleSection, {
        locale: 'en',
        copy: billingCopy as never,
        selectedPeriod: '2026-12',
        ledgerConnected: true,
        currency: 'USD',
        summary: computeMonthlySummary('2026-12', [], [], []),
        usageItems: [],
        adjustments: [],
        serverProfile: true,
      }),
    )
    expect(html).not.toContain('name="bankAccountMasked"')
    expect(html).toContain(billingCopy.taxProfile.serverSaveBtn)
  })

  it('shows the balance of an open wallet in its currency', async () => {
    expect(await readCostCapBalance(A as never)).toEqual({ currency: 'USD', minor: 0n })
    expect(await readCostCapBalance(B as never)).toBeNull()
    const html = renderToStaticMarkup(h(WalletCostCapWorkbench, { locale: 'en', initialBalanceCents: 99870n, currency: 'USD' }))
    expect(html).toContain('USD 998.70')
  })
})
