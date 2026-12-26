// /wallet/budget-invoice lists the invoice requests the workspace has sent, after any reload.
// Real route handler, page and migrations on PGlite; only the session and locale are chosen by the test.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('@/app/wallet/budget-invoice/wallet-budget-invoice-workbench', () => ({ WalletBudgetInvoiceWorkbench: () => null }))

import { POST as requestInvoice } from '@/app/api/wallet/invoices/route'
import Page from '@/app/wallet/budget-invoice/page'

const ORIGIN = 'https://admin.zhanqun.test'
const uid = (n: number) => `a51a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const FINANCE = { tenantId: uid(1), userId: uid(12) }
const EDITOR = { tenantId: uid(1), userId: uid(13) }
const B = { tenantId: uid(2), userId: uid(21) }

describe('the budget and invoice page shows the stored invoice requests', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'inv-a', 'Inv A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'inv-b', 'Inv B', '乙', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@inv.test', 'A'), ('${FINANCE.userId}', 'f@inv.test', 'F'),
        ('${EDITOR.userId}', 'e@inv.test', 'E'), ('${B.userId}', 'b@inv.test', 'B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${FINANCE.userId}', 'FINANCE', 'ACTIVE'),
        ('${A.tenantId}', '${EDITOR.userId}', 'EDITOR', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      COMMIT;
    `)
    getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 180_000)

  afterAll(async () => {
    await tdb.close()
  })

  const render = async (session: typeof A) => {
    currentSession.mockResolvedValue(session)
    return renderToStaticMarkup(await Page())
  }

  it('lists number, scope and status to the owner and finance of the same workspace only', async () => {
    expect(await render(A)).toContain('No invoice request has been sent yet')

    currentSession.mockResolvedValue(FINANCE)
    const res = await requestInvoice(
      new Request(`${ORIGIN}/api/wallet/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ taxId: 'C25845632000', invoiceTitle: 'Inv A', amountRangeNote: 'December 2026, USD 300.00' }),
      }),
    )
    const { registrationNo } = (await res.json()) as { registrationNo: string }

    for (const session of [A, FINANCE]) {
      const html = await render(session)
      expect(html).toContain(registrationNo)
      expect(html).toContain('December 2026, USD 300.00')
      expect(html).toContain('data-own-request-status="OPEN"')
    }
    expect(await render(B)).not.toContain(registrationNo)
    const editor = await render(EDITOR)
    expect(editor).not.toContain(registrationNo)
    expect(editor).not.toContain('data-section="own-requests"')
  })

  it('shows the status staff last set on the next reload', async () => {
    // the write Ops resolve makes on the ticket
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      UPDATE ticket SET status = 'RESOLVED' WHERE tenant_id = '${A.tenantId}' AND context->>'requestKind' = 'WALLET_INVOICE_APPLICATION';
      COMMIT;
    `)
    const html = await render(A)
    expect(html).toContain('data-own-request-status="RESOLVED"')
    expect(html).not.toContain('data-own-request-status="OPEN"')
  })
})
