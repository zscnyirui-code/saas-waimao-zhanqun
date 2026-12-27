// #23 /customers: the Revenue column sums the customer's confirmed orders ("Confirmed orders" on the customer card) and the
// Tag column shows the groups saved for the contact. The contact timeline names amounts in the currency's own decimals.
// Real server functions, migrations and `admin` database entry; only the signed-in session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { GET as readContact } from '@/app/api/crm/contacts/[contactId]/route'
import { POST as createOrder } from '@/app/api/merchant/orders/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'
import { saveContactGroups } from '@/server/contact-groups'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string; tenantSlug: string }

describe('#23 customer revenue and tags', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let a: Member
  let b: Member
  let viewer: Member
  const contacts: Record<string, string> = {}

  const platform = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const id = async (sql: string, params: unknown[]) => ((await platform<{ id: string }>(sql, params))[0] as { id: string }).id
  const member = async (tenantId: string, tenantSlug: string, role: string): Promise<Member> => {
    const userId = await id('INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id', [
      `${role.toLowerCase()}@${tenantSlug}.test`,
    ])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId, tenantSlug }
  }
  const workspace = (slug: string) =>
    id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
  const contact = async (who: Member, name: string) => {
    contacts[name] = await id('INSERT INTO contact (tenant_id, name, email, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [
      who.tenantId,
      name,
      `${name.toLowerCase()}@${who.tenantSlug}.buyer.test`,
      who.userId,
    ])
  }

  /** A quote sent from the customer's inquiry, as the quote pages do; optionally accepted by the buyer and made an order. */
  async function sale(who: Member, name: string, currency: string, unitPriceMinor: string, outcome: 'sent' | 'accepted' | 'ordered') {
    const inquiryId = await id(
      `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key)
       VALUES ($1, $2, 'EMAIL', $3, 'x@buyer.test', 'Need panels', $4) RETURNING id`,
      [who.tenantId, contacts[name], name, `idem-revenue-${crypto.randomUUID()}`],
    )
    const quote = await createMerchantQuoteDraft(db, who, { currency, inquiryId, lines: [{ description: 'Panel', quantity: '10', unitPriceMinor }] })
    const { buyerViewToken } = await approveAndSendMerchantQuote(db, who, quote.id)
    if (outcome === 'sent') return ''
    await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: who.tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [buyerViewToken])
      await tx.query("UPDATE quote SET status = 'ACCEPTED' WHERE id = $1::uuid", [quote.id])
    })
    if (outcome === 'accepted') return ''
    browser.session = who
    const res = await createOrder(
      new Request(`${ORIGIN}/api/merchant/orders`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ quoteId: quote.id }),
      }),
    )
    expect(res.status).toBe(200)
    return ((await res.json()) as { id: string }).id
  }
  const row = async (who: Member, name: string) => (await loadCustomerRows(who))?.rows.find((r) => r.id === contacts[name])

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    const acme = await workspace('acme')
    a = await member(acme, 'acme', 'OWNER')
    viewer = await member(acme, 'acme', 'VIEWER')
    b = await member(await workspace('other'), 'other', 'OWNER')
    for (const name of ['Clara', 'Kenji', 'Noor']) await contact(a, name)
    await contact(b, 'Outsider')

    await sale(a, 'Clara', 'USD', '100000', 'ordered')
    await sale(a, 'Clara', 'USD', '25050', 'ordered')
    const cancelled = await sale(a, 'Clara', 'USD', '777700', 'ordered')
    await platform("UPDATE order_lite SET status = 'CANCELLED', cancel_reason = 'Buyer withdrew' WHERE id = $1", [cancelled])
    await sale(a, 'Kenji', 'JPY', '125000', 'ordered')
    await sale(a, 'Noor', 'USD', '50000', 'sent')
    await sale(b, 'Outsider', 'USD', '990000', 'ordered')
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('sums confirmed orders and leaves out cancelled ones', async () => {
    const clara = await row(a, 'Clara')
    // 10 x 1,000.00 + 10 x 250.50
    expect(clara?.revenueDisplay).toMatch(/^USD 12,?505\.00$/)
    expect(clara?.revenueAmount).toBeGreaterThan(0)
  })

  it('shows an amount without decimals in a currency that has none', async () => {
    expect((await row(a, 'Kenji'))?.revenueDisplay).toMatch(/^JPY 1,?250,?000$/)
  })

  it('shows no revenue for a quote that was only sent, or to a member who may not see quotes', async () => {
    expect((await row(a, 'Noor'))?.revenueDisplay).toBe('—')
    const seen = await row(viewer, 'Clara')
    expect(seen?.contact).toBe('Clara')
    expect(seen?.revenueDisplay).toBe('—')
  })

  it("never mixes in another workspace's orders", async () => {
    expect((await loadCustomerRows(b))?.rows.map((r) => [r.contact, r.revenueDisplay])).toEqual([['Outsider', expect.stringMatching(/^USD 99,?000\.00$/)]])
    expect(await row(b, 'Clara')).toBeUndefined()
  })

  it('shows the saved category, level and tags in the Tag column', async () => {
    expect((await row(a, 'Kenji'))?.tag).toBe('—')
    await saveContactGroups(db, a, contacts.Kenji ?? '', { category: 'LED panels', level: 'A', tags: ['Canton Fair'] })
    const tag = (await row(a, 'Kenji'))?.tag ?? ''
    for (const part of [/LED panels/, /\bA\b/, /Canton Fair/]) expect(tag).toMatch(part)
    // The stored prefixes are not for people.
    expect(tag).not.toMatch(/category:|level:/)
    expect((await row(a, 'Noor'))?.tag).toBe('—')
    expect((await row(b, 'Outsider'))?.tag).toBe('—')
  })

  it('names timeline amounts in the decimals of their currency', async () => {
    browser.session = a
    const read = async (name: string) => {
      const contactId = contacts[name] ?? ''
      const res = await readContact(new Request(`${ORIGIN}/api/crm/contacts/${contactId}`), { params: Promise.resolve({ contactId }) })
      return ((await res.json()) as { quotes: { amountDisplay: string }[] }).quotes.map((q) => q.amountDisplay)
    }
    expect(await read('Noor')).toEqual([expect.stringMatching(/^USD 5,?000\.00$/)])
    expect(await read('Kenji')).toEqual([expect.stringMatching(/^JPY 1,?250,?000$/)])
  })
})
