// The QA activation of the payment sandbox for a freshly signed-up synthetic workspace (status ONBOARDING) and its SALES
// member, as apps/admin/scripts/qa-synthetic-tenants.mjs creates them. The sandbox variables exist only in this process.
import { isValidElement, type ReactNode } from 'react'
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
vi.mock('next-intl/server', async (actual) => ({
  ...(await actual<typeof import('next-intl/server')>()),
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))

import { POST as charge } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirm } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { GET as summary } from '@/app/api/wallet/summary/route'
import { POST as createTopup } from '@/app/api/wallet/topups/route'
import WalletPage from '@/app/wallet/page'
import { SandboxChargeButton } from '@/app/wallet/sandbox-charge-button'
import { SandboxWeeklyReportButton } from '@/app/wallet/sandbox-weekly-report-button'

const ORIGIN = 'https://admin.example.com'
const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const OWNER = { tenantId: id(1), userId: id(3) }
const SALES = { tenantId: id(1), userId: id(5) }

let tdb: TestDb
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Which of the page's controls the signed-in person is given, read from the page's element tree */
async function controls(who: typeof OWNER) {
  state.session = who
  const found = { notice: false, charge: false, report: false, topup: false }
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!isValidElement<Record<string, unknown>>(node)) return
    if (node.props['data-notice'] === 'payment-sandbox') found.notice = true
    if (node.type === SandboxChargeButton) found.charge = true
    if (node.type === SandboxWeeklyReportButton) found.report = true
    if (node.props.sandboxTopup === true) found.topup = true
    walk(node.props.children as ReactNode)
  }
  walk(await WalletPage())
  return found
}

describe('payment sandbox activation for a synthetic QA workspace', () => {
  beforeAll(async () => {
    process.env.PAYMENT_SANDBOX_ENABLED = '1'
    process.env.PAYMENT_SANDBOX_WORKSPACES = 'qa-synthetic-a'
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'a synthetic workspace for a test' }, async (tx) => {
      for (const [n, u] of [OWNER.userId, SALES.userId].entries())
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [u, `qa${n}@example.com`])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, 'qa-synthetic-a', 'QA', 'QA', 'SG', pack_code, version, 'ONBOARDING' FROM pack_version LIMIT 1`,
        [OWNER.tenantId],
      )
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [OWNER.tenantId, OWNER.userId])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [SALES.tenantId, SALES.userId])
    })
  })
  afterAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    await tdb.close()
  })

  it('takes a new workspace from no wallet through a confirmed test top-up and a test charge', async () => {
    state.session = OWNER
    const created = await createTopup(post('/api/wallet/topups', { method: 'online_qr', currency: 'USD', amountMinor: '1000' }))
    expect(created.status).toBe(201)
    const { confirmUrl } = (await created.json()) as { confirmUrl: string }
    expect((await confirm(post(confirmUrl, {}), { params: Promise.resolve({ paymentId: confirmUrl.split('/').at(-2) ?? '' }) })).status).toBe(200)
    expect((await charge(post('/api/wallet/sandbox-charges', { requestId: '11111111-1111-4111-8111-111111111111' }))).status).toBe(201)
    expect(await (await summary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).toMatchObject({ availableMicros: '8700000', paymentSandbox: true })
  })

  it('gives each role only the sandbox controls the server accepts from it', async () => {
    expect(await controls(OWNER)).toEqual({ notice: true, charge: true, report: true, topup: true })
    // Spec 00 "钱包、充值与预算": sales gets no wallet page at all; admin reads it without any control
    await expect(controls(SALES)).rejects.toMatchObject({ code: 'forbidden' })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET role = 'ADMIN' WHERE user_id = $1", [SALES.userId])
    })
    expect(await controls(SALES)).toEqual({ notice: true, charge: false, report: false, topup: false })
  })
})
