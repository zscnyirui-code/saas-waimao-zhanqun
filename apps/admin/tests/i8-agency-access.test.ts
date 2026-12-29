// I8-01 / I8-04: agency access exists only with the merchant's grant and ends when revoked. Real migrations, the real
// `admin` database entry, real handlers, pages and session reads.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createMerchantSessionInDb, readMerchantSessionInDb } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn(), token: { value: '' } }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Wallet' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: mocks.token.value }) }), headers: async () => new Headers() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import AgencyPage from '@/app/agency/page'
import { POST as agencyPost } from '@/app/api/agency/route'
import { GET as statementGet } from '@/app/api/agency/statement/route'
import { GET as aiBudgets } from '@/app/api/merchant/ai/budgets/route'
import { POST as partnersPost } from '@/app/api/r4/partners/route'
import { POST as sandboxCharge } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirmTopup } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { GET as walletSummary } from '@/app/api/wallet/summary/route'
import { POST as createTopup, GET as listTopups } from '@/app/api/wallet/topups/route'
import { POST as usageCharge } from '@/app/api/wallet/usage/charge/route'
import PartnersPage from '@/app/partners/page'
import WalletLayout from '@/app/wallet/layout'

const ORIGIN = 'https://admin.neutral-host.test'

type Who = { tenantId: string; userId: string; email: string }

describe('I8 agency access', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let merchant: Who
  let other: Who
  let agency: Who
  let stranger: Who
  let token: string

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const workspace = async (slug: string, company: string, email: string): Promise<Who> => {
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug, company],
    )
    const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t!.id, u!.id])
    return { tenantId: t!.id, userId: u!.id, email }
  }
  const as = (who: Who) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
  const post = (handler: (r: Request) => Promise<Response>, path: string, fields: Record<string, string>) => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    return handler(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  }
  const partners = (fields: Record<string, string>) => post(partnersPost, '/api/r4/partners', fields)
  const agencyDo = async (fields: Record<string, string>) => (await post(agencyPost, '/api/agency', fields)).headers.get('location')
  const html = async (page: Promise<ReactNode>) => renderToStaticMarkup(createElement('div', null, await page))
  const agencySession = () => readMerchantSessionInDb(db, { token })
  const grant = async (scope: string, email = agency.email) => {
    as(merchant)
    expect(
      (await partners({ action: 'authorize_partner', agencyName: 'North Agency', agencyContactEmail: email, accessScope: scope, revenueSharePct: '10' }))
        .status,
    ).toBe(303)
    const [l] = await sql<{ id: string }>("SELECT id FROM partner_agency_link WHERE tenant_id = $1 AND status = 'PENDING'", [merchant.tenantId])
    return l!.id
  }
  const can = async (who: Who, tenantId: string, permission: string) =>
    db.asTenant({ tenantId, userId: who.userId, actor: 'MEMBER' }, async (tx) =>
      Boolean((await tx.query<{ ok: boolean }>('SELECT app_member_can($1::uuid, $2) AS ok', [tenantId, permission])).rows[0]?.ok),
    )
  const member = (tenantId: string, userId: string) =>
    sql<{ role: string }>('SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2', [tenantId, userId])

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    agency = await workspace('north-agency', 'North Agency Co', 'ops@agency.test')
    merchant = await workspace('acme', 'Acme Lighting', 'owner@acme.test')
    other = await workspace('bravo', 'Bravo Appliances', 'owner@bravo.test')
    stranger = await workspace('stranger', 'Stranger Co', 'someone@else.test')
    token = (await createMerchantSessionInDb(db, { userId: agency.userId, email: agency.email })).token
    mocks.token.value = token
  }, 90_000)
  beforeEach(() => {
    mocks.getDb.mockResolvedValue(db)
    // invitation mails are links to this address
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
  })
  afterAll(() => tdb.close())

  it('nothing is accessible before acceptance, and only the invited email can accept', async () => {
    const linkId = await grant('CONTENT_ONLY')
    expect(await member(merchant.tenantId, agency.userId)).toEqual([])

    as(stranger)
    expect(await html(AgencyPage({}))).not.toContain('Acme Lighting')
    expect(await agencyDo({ action: 'accept', id: linkId })).toContain('error=not_found')
    expect(await member(merchant.tenantId, stranger.userId)).toEqual([])

    as(agency)
    expect(await agencyDo({ action: 'open', id: merchant.tenantId })).toContain('error=no_access')
    expect((await agencySession())?.tenantId).toBe(agency.tenantId)
    const page = await html(AgencyPage({}))
    expect(page).toContain('Acme Lighting')
    expect(page).not.toContain('Bravo Appliances')

    expect(await agencyDo({ action: 'accept', id: linkId })).toBe(`${ORIGIN}/agency`)
    expect(await member(merchant.tenantId, agency.userId)).toEqual([{ role: 'EDITOR' }])
    expect(await member(other.tenantId, agency.userId)).toEqual([])
    expect(await agencyDo({ action: 'open', id: other.tenantId })).toContain('error=no_access')
    expect(await agencyDo({ action: 'open', id: merchant.tenantId })).toBe(`${ORIGIN}/`)
    expect((await agencySession())?.tenantId).toBe(merchant.tenantId)
    expect(await can(agency, merchant.tenantId, 'page.edit')).toBe(true)
    for (const p of ['site.publish', 'member.manage', 'wallet.manage', 'psp.manage']) expect(await can(agency, merchant.tenantId, p), p).toBe(false)

    // "No wallet" is true of the wallet APIs and pages too, not only of the permission function
    const get = (handler: (r: Request) => Promise<Response>, path: string) => handler(new Request(`${ORIGIN}${path}`))
    const walletPage = async () => renderToStaticMarkup(createElement('div', null, await WalletLayout({ children: 'WALLET-PAGE' })))
    mocks.session.mockResolvedValue({ tenantId: merchant.tenantId, userId: agency.userId })
    vi.stubEnv('DATABASE_URL', 'postgres://unused')
    expect((await get(walletSummary, '/api/wallet/summary')).status).toBe(403)
    expect((await get(listTopups, '/api/wallet/topups')).status).toBe(403)
    expect((await get(aiBudgets, '/api/merchant/ai/budgets')).status).toBe(403)
    expect(await walletPage()).toContain('data-wallet-no-access')
    expect(await walletPage()).not.toContain('WALLET-PAGE')
    as(merchant)
    expect((await get(walletSummary, '/api/wallet/summary')).status).toBe(200)
    expect(await walletPage()).toBe('<div>WALLET-PAGE</div>')
    expect((await get(aiBudgets, '/api/merchant/ai/budgets')).status).toBe(200)
    // The local demo workspace has no database row and no uuid ids: the layout must not query for it
    mocks.session.mockResolvedValue({ tenantId: 'demo-tenant', userId: 'demo-user' })
    expect(await walletPage()).toBe('<div>WALLET-PAGE</div>')
    vi.unstubAllEnvs()
  })

  it('the statement is the agreed share of the granted client’s real usage charges, and nobody else’s', async () => {
    const [staff] = await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('billing@platform.test', 'B') RETURNING id")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff!.id])
    const [list] = await sql<{ id: string }>('INSERT INTO price_list (version, effective_from) VALUES (99, now()) RETURNING id')
    const [item] = await sql<{ id: string }>(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post_i8', 'COUNT', 'AGGREGATOR_POST', 4000, 5200) RETURNING id`,
      [list!.id],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $1 WHERE id = $2", [staff!.id, list!.id])
    for (const who of [merchant, other]) {
      await sql("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [who.tenantId, who.userId])
      const [topup] = await sql<{ id: string }>(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES ($1, 'USD', 'MANUAL', 1000, 'slip.pdf', $2) RETURNING id",
        [who.tenantId, who.userId],
      )
      await sql("UPDATE topup SET status = 'CREDITED', bank_reference = $3, credited_by = $1 WHERE id = $2", [staff!.id, topup!.id, `REF-${who.tenantId}`])
      await db.asTenant({ tenantId: who.tenantId, userId: who.userId, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
           VALUES ($1, 'USD', 'i8-usage', 'THIRD_PARTY', 'social.post', $2, $3, 1, 4000, 3000, 5200, 5200)`,
          [who.tenantId, list!.id, item!.id],
        ),
      )
    }
    as(agency)
    const csv = await (await statementGet(new Request(`${ORIGIN}/api/agency/statement`))).text()
    expect(csv.trim().split('\r\n').slice(1)).toEqual([`${new Date().toISOString().slice(0, 7)},"Acme Lighting",USD,0.0052,10,0.00052`])
    expect(await html(AgencyPage({}))).toContain('USD 0.00052')
    as(stranger)
    expect(await (await statementGet(new Request(`${ORIGIN}/api/agency/statement`))).text()).not.toContain('Acme')
  })

  it('sandbox test charges earn the agency nothing; a real charge earns its share exactly once', async () => {
    const lines = async (who: Who) => {
      as(who)
      return (await (await statementGet(new Request(`${ORIGIN}/api/agency/statement`))).text()).trim().split('\r\n').slice(1)
    }
    const send = (handler: (r: Request) => Promise<Response>, path: string, body: unknown) =>
      handler(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const month = new Date().toISOString().slice(0, 7)
    const before = await lines(agency)

    vi.stubEnv('PAYMENT_SANDBOX_ENABLED', '1')
    vi.stubEnv('PAYMENT_SANDBOX_WORKSPACES', 'acme')
    try {
      as(merchant)
      const order = (await (await send(createTopup, '/api/wallet/topups', { method: 'online_qr', currency: 'USD', amountMinor: '1000' })).json()) as {
        confirmUrl: string
      }
      const paymentId = order.confirmUrl.split('/').at(-2) ?? ''
      expect((await send((r) => confirmTopup(r, { params: Promise.resolve({ paymentId }) }), order.confirmUrl, {})).status).toBe(200)
      expect((await send(sandboxCharge, '/api/wallet/sandbox-charges', { requestId: '00000000-0000-4000-8000-000000000018' })).status).toBe(201)
    } finally {
      vi.unstubAllEnvs()
    }
    expect(await lines(agency)).toEqual(before)

    vi.stubEnv('DATABASE_URL', 'postgres://unused')
    try {
      as(merchant)
      const real = { taskKey: 'social.aggregator_publish', idempotencyKey: 'i8-real-spend', units: 1 }
      expect((await send(usageCharge, '/api/wallet/usage/charge', real)).ok).toBe(true)
      expect((await send(usageCharge, '/api/wallet/usage/charge', real)).ok).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
    expect(await lines(agency)).toEqual([`${month},"Acme Lighting",USD,0.0104,10,0.00104`])
    expect(await lines(other)).toEqual([])
    expect(await lines(stranger)).toEqual([])
  })

  it('revoking removes the membership and ends the session opened on that workspace; normal members are untouched', async () => {
    as(merchant)
    const [link] = await sql<{ id: string }>("SELECT id FROM partner_agency_link WHERE tenant_id = $1 AND status = 'ACTIVE'", [merchant.tenantId])
    expect((await partners({ action: 'revoke_partner', linkId: link!.id })).status).toBe(303)
    expect(await member(merchant.tenantId, agency.userId)).toEqual([])
    expect(await agencySession()).toBeNull()
    expect(await member(merchant.tenantId, merchant.userId)).toEqual([{ role: 'OWNER' }])
    as(agency)
    expect(await html(AgencyPage({}))).not.toContain('Acme Lighting')
    token = (await createMerchantSessionInDb(db, { userId: agency.userId, email: agency.email })).token
    mocks.token.value = token
    expect(await agencyDo({ action: 'open', id: merchant.tenantId })).toContain('error=no_access')
  })

  it('operate scope adds publishing only; an existing member keeps their role through a grant', async () => {
    const linkId = await grant('OPERATE_NO_PAYOUT')
    as(agency)
    await agencyDo({ action: 'accept', id: linkId })
    expect(await can(agency, merchant.tenantId, 'site.publish')).toBe(true)
    expect(await can(agency, merchant.tenantId, 'member.manage')).toBe(false)

    const [u] = await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('sales@acme.test', 'S') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [merchant.tenantId, u!.id])
    const second = await grant('OPERATE_NO_PAYOUT', 'sales@acme.test')
    mocks.session.mockResolvedValue({ tenantId: merchant.tenantId, userId: u!.id })
    expect(await agencyDo({ action: 'accept', id: second })).toContain('error=already_member')
    as(merchant)
    await partners({ action: 'revoke_partner', linkId: second })
    expect(await member(merchant.tenantId, u!.id)).toEqual([{ role: 'SALES' }])
  })

  it('batch invitations are emailed; the client approves in one click and only then is there access', async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    const mail = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', mail)
    as(agency)
    expect(
      await agencyDo({
        action: 'invite_batch',
        agencyName: 'North Agency',
        accessScope: 'CONTENT_ONLY',
        revenueSharePct: '12.5',
        clients: 'Bravo, Inc, owner@bravo.test\nNew Client, boss@new.test',
      }),
    ).toBe(`${ORIGIN}/agency`)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    expect(mail.mock.calls.map((c) => JSON.parse(String(c[1].body)).to[0])).toEqual(['owner@bravo.test', 'boss@new.test'])
    expect(await member(other.tenantId, agency.userId)).toEqual([])

    as(merchant)
    const [invite] = await sql<{ id: string }>("SELECT id FROM agency_client_invite WHERE client_email = 'owner@bravo.test'")
    expect(await html(PartnersPage())).not.toContain('approve_invite')
    expect(await agencyDo({ action: 'approve_invite', id: invite!.id })).toContain('error=not_found')

    as(other)
    expect(await html(PartnersPage())).toContain('approve_invite')
    expect(await agencyDo({ action: 'approve_invite', id: invite!.id })).toBe(`${ORIGIN}/partners`)
    expect(await member(other.tenantId, agency.userId)).toEqual([{ role: 'EDITOR' }])

    as(agency)
    const page = await html(AgencyPage({}))
    expect(page).toContain('Bravo Appliances')
    expect(page).toContain('12.5%')
    expect(page).toContain('Approved')
    expect(page).toContain('Invitation sent')
    as(stranger)
    const theirs = await html(AgencyPage({}))
    expect(theirs).not.toContain('Bravo')
    expect(theirs).not.toContain('boss@new.test')
  })
})
