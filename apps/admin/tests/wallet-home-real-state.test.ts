// /wallet and /wallet/topup against the real schema with the payment sandbox off: the figures on the page are the
// workspace's own, and the top-up page only offers submit buttons to roles the write routes accept.
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('@/server/api-http', async () => ({
  ...(await vi.importActual<typeof import('@/server/api-http')>('@/server/api-http')),
  hasConfiguredDatabaseUrl: () => true,
}))

import { GET as getSummary } from '@/app/api/wallet/summary/route'
import { parseWalletSummaryApiResponse } from '@/app/wallet/topup/wallet-topup-model'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { loadWalletOverview } from '@/server/wallet-overview'
import { publishTestPriceList } from './publish-test-price-list'

const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const A = { tenantId: id(1), userId: id(3) }
const B = { tenantId: id(2), userId: id(4) }
const SALES = { tenantId: A.tenantId, userId: id(5) }

let tdb: TestDb

const snapshotFor = async (who: typeof A) => {
  state.session = who
  return parseWalletSummaryApiResponse(await (await getSummary(new Request('https://admin.example.com/api/wallet/summary'))).json())
}

describe('wallet pages with real data and no payment provider', () => {
  beforeAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, u] of [A.userId, B.userId, SALES.userId].entries())
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [u, `w${n}@example.com`])
      for (const [t, slug] of [
        [A, 'wal-a'],
        [B, 'wal-b'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [t.tenantId, slug],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.tenantId, t.userId])
        await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [t.tenantId, t.userId])
      }
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [SALES.tenantId, SALES.userId])
      await tx.query(
        `INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at)
         VALUES ($1, 'INVOICE', 'BUILTIN', 'wal-a-1', 'INV-1', 'USD', 5000, now())`,
        [A.tenantId],
      )
    })
  })
  afterAll(async () => {
    await tdb.close()
  })

  it('offers no submit buttons to a role the write routes refuse', async () => {
    expect(await snapshotFor(A)).toMatchObject({ role: 'owner', canSubmitTopup: true, pspConnected: false })
    // Spec 00 "钱包、充值与预算": sales sees nothing; admin reads and changes nothing
    state.session = SALES
    expect((await getSummary(new Request('https://admin.example.com/api/wallet/summary'))).status).toBe(403)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET role = 'ADMIN' WHERE user_id = $1", [SALES.userId])
    })
    expect(await snapshotFor(SALES)).toMatchObject({ canSubmitTopup: false, pspConnected: false })
  })

  it('says on the top-up page when the balance holds sandbox test credit, also with the sandbox off', async () => {
    expect(await snapshotFor(B)).not.toHaveProperty('sandboxMinor')
    await tdb.db.asTenant({ ...B, actor: 'MEMBER' }, (tx) =>
      tx.query(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id, created_by) VALUES ($1, 'USD', 'ONLINE', 700, 'sandbox', 'sbx_hint', $2)",
        [B.tenantId, B.userId],
      ),
    )
    await tdb.db.asTenant({ ...B, actor: 'MEMBER' }, (tx) => tx.query("SELECT a5_confirm_sandbox_topup('sbx_hint')"))
    expect(await snapshotFor(B)).toMatchObject({ sandboxMinor: 700n })
    expect(await snapshotFor(A)).not.toHaveProperty('sandboxMinor')
  })

  it('shows the workspace own invoice count and links to its statements, not another workspace figures', async () => {
    const render = async (who: typeof A) => {
      const overview = await loadWalletOverview({ ...who } as never)
      const page = (tab: 'overview' | 'billing') =>
        renderToStaticMarkup(
          h(
            NextIntlClientProvider,
            { locale: 'en', messages: {}, timeZone: 'UTC', onError: () => {} },
            h(OpsWalletWorkbench, { locale: 'en', overview, defaultTab: tab }),
          ),
        )
      return { overview, home: page('overview'), billing: page('billing') }
    }
    const mine = await render(A)
    expect(mine.overview).toMatchObject({ invoiceCountThisMonth: 1, autoTopupEnabled: false, sandboxMicros: '0', monthUsage: [] })
    expect(mine.home).toContain('See Statements &amp; Invoices')
    expect(mine.billing).toContain('href="/wallet/billing"')
    expect(mine.billing).not.toContain('have not been loaded')
    const other = await render(B)
    expect(other.overview).toMatchObject({ invoiceCountThisMonth: 0 })
    expect(other.home).toContain('No downloadable invoices yet')
  })

  it('lists the published task prices with their pages and has no button that charges for them', async () => {
    const view = async () => {
      const overview = await loadWalletOverview({ ...A } as never)
      return {
        overview,
        html: renderToStaticMarkup(
          h(NextIntlClientProvider, { locale: 'en', messages: {}, timeZone: 'UTC', onError: () => {} }, h(OpsWalletWorkbench, { locale: 'en', overview })),
        ),
      }
    }
    const before = await view()
    expect(before.html).toContain('No published price yet')
    expect(before.html).not.toContain('data-action="execute-metered-task"')

    // Staff publish the price list; nothing is charged here
    await publishTestPriceList(tdb)
    const after = await view()
    // one price for every AI task, the one charging uses; no per-task figure for work no feature does
    expect(after.overview?.taskPrices?.[0]?.price).toMatchObject({ inputUsdMicrosPerMtok: 1_300_000, outputUsdMicrosPerMtok: 2_600_000 })
    expect(after.overview?.entries).toEqual([])
    expect(after.html).toContain('data-task-price="site.patch"')
    expect(after.html).not.toContain('data-task-price="inquiry.ai_reply_draft"')
  })

  it('shows a workspace without a wallet its zeros in the currency the top-up page uses', async () => {
    const C = { tenantId: id(6), userId: id(7) }
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'a workspace that never topped up' }, async (tx) => {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [C.userId, 'w-new@example.com'])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, 'wal-c', 'wal-c', 'wal-c', 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
        [C.tenantId],
      )
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [C.tenantId, C.userId])
    })
    expect(await loadWalletOverview({ ...C } as never)).toMatchObject({ currency: 'USD', availableMicros: '0', entries: [], monthUsage: [] })
    expect((await snapshotFor(C))?.balances?.currency).toBe('USD')
  })
})
