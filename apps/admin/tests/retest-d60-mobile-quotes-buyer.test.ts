// @vitest-environment happy-dom

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const mocks = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => mocks.session,
  requireSession: async () => {
    if (!mocks.session) throw new Error('NEXT_REDIRECT;/login;')
    return mocks.session
  },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}))

import { POST as createMerchantQuote, GET as getMerchantQuotes } from '@/app/api/merchant/quotes/route'
import enCopy from '@/components/mobile/messages/approval-auth.en.json'
import { MobileApprovalWorkbench, parsePendingQuotes } from '@/components/mobile/mobile-approval-workbench'

const ORIGIN = 'https://admin.mobile-quotes-buyer.test'

describe('Mobile pending quote approvals — end-to-end buyer identity from real /api/merchant/quotes', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  let tenantId = ''
  let ownerId = ''
  let inquiryQuoteId = ''
  let contactQuoteId = ''
  let unlinkedQuoteId = ''

  async function mountWithIntl(node: ReactNode, locale: EnabledAdminLocale = 'en') {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
  }

  function postJson(path: string, body: unknown): Request {
    const req = new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    const headers = new Map([
      ['origin', ORIGIN],
      ['content-type', 'application/json'],
    ])
    Object.defineProperty(req, 'headers', {
      value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    })
    return req
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-mobile-quotes-buyer')
    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)

    tenantId = randomUUID()
    ownerId = randomUUID()
    const ownerMembershipId = randomUUID()
    const inquiryAId = randomUUID()
    const companyBId = randomUUID()
    const contactBId = randomUUID()

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'mobile-quote-buyers', 'Mobile Quote Buyers Industrial Ltd', '移动报价买家实测工厂', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, 'owner@mobile-quote-buyers.test', 'Owner Lin')`,
        [ownerId],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE')`,
        [ownerMembershipId, tenantId, ownerId],
      )

      // Buyer A: inquiry-linked buyer
      await tx.query(
        `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message, assignee_id)
         VALUES ($1::uuid, $2::uuid, 'WEB_FORM', 'Elena Rossi', 'elena@milano-luce.it', 'Milano Luce S.r.l.', 'Architectural Track Lights RFQ', 'Need quote for 300 pcs', $3::uuid)`,
        [inquiryAId, tenantId, ownerId],
      )

      // Buyer B: contact/company-linked buyer
      await tx.query(
        `INSERT INTO company (id, tenant_id, name, email_domain, country)
         VALUES ($1::uuid, $2::uuid, 'Nordic Luminaire GmbH', 'nordic-lum.de', 'DE')`,
        [companyBId, tenantId],
      )
      await tx.query(
        `INSERT INTO contact (id, tenant_id, company_id, name, email, country, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Clara Meyer', 'clara@nordic-lum.de', 'DE', $4::uuid)`,
        [contactBId, tenantId, companyBId, ownerId],
      )
    })

    mocks.session = { tenantId, userId: ownerId }

    const createQuoteA = await createMerchantQuote(
      postJson('/api/merchant/quotes', {
        kind: 'QUOTE',
        currency: 'EUR',
        inquiryId: inquiryAId,
        incoterm: 'CIF',
        incotermPlace: 'Genoa',
        paymentTerms: '30% T/T deposit',
        leadTime: '14 days',
        lines: [{ description: '35W Architectural Track Spotlight', quantity: '300', unit: 'pcs', unitPriceMinor: '1850' }],
      }),
    )
    expect(createQuoteA.status).toBe(201)
    inquiryQuoteId = ((await createQuoteA.json()) as { quote: { id: string } }).quote.id

    const createQuoteB = await createMerchantQuote(
      postJson('/api/merchant/quotes', {
        kind: 'PROFORMA',
        currency: 'USD',
        contactId: contactBId,
        incoterm: 'FOB',
        incotermPlace: 'Ningbo',
        paymentTerms: '50% T/T deposit, 50% before shipment',
        leadTime: '21 days',
        lines: [{ description: '150W Industrial Linear Highbay', quantity: '120', unit: 'pcs', unitPriceMinor: '4200' }],
      }),
    )
    expect(createQuoteB.status).toBe(201)
    contactQuoteId = ((await createQuoteB.json()) as { quote: { id: string } }).quote.id

    const createQuoteC = await createMerchantQuote(
      postJson('/api/merchant/quotes', {
        kind: 'SAMPLE',
        currency: 'USD',
        incoterm: 'EXW',
        incotermPlace: 'Shenzhen',
        lines: [{ description: 'Sample Kit 20W Panel', quantity: '2', unit: 'pcs', unitPriceMinor: '3500' }],
      }),
    )
    expect(createQuoteC.status).toBe(201)
    unlinkedQuoteId = ((await createQuoteC.json()) as { quote: { id: string } }).quote.id
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-mobile-quotes-buyer')
    mocks.getDb.mockResolvedValue(db)
    mocks.session = { tenantId, userId: ownerId }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('real GET /api/merchant/quotes emits buyerName, buyerCompany, buyerEmail, and customerName, and MobileApprovalWorkbench renders distinct buyer identities vs unlinked draft', async () => {
    const apiRes = await getMerchantQuotes(new Request(`${ORIGIN}/api/merchant/quotes`))
    expect(apiRes.status).toBe(200)
    const snapshot = (await apiRes.json()) as {
      quotes: Array<{
        id: string
        customerName?: string | null
        buyerName?: string | null
        buyerCompany?: string | null
        buyerEmail?: string | null
      }>
    }

    const rowA = snapshot.quotes.find((q) => q.id === inquiryQuoteId)
    const rowB = snapshot.quotes.find((q) => q.id === contactQuoteId)
    const rowC = snapshot.quotes.find((q) => q.id === unlinkedQuoteId)

    expect(rowA).toMatchObject({
      id: inquiryQuoteId,
      buyerName: 'Elena Rossi',
      buyerCompany: 'Milano Luce S.r.l.',
      buyerEmail: 'elena@milano-luce.it',
      customerName: 'Milano Luce S.r.l. · Elena Rossi',
    })
    expect(rowB).toMatchObject({
      id: contactQuoteId,
      buyerName: 'Clara Meyer',
      buyerCompany: 'Nordic Luminaire GmbH',
      buyerEmail: 'clara@nordic-lum.de',
      customerName: 'Nordic Luminaire GmbH · Clara Meyer',
    })
    expect(rowC).toMatchObject({
      id: unlinkedQuoteId,
      buyerName: null,
      buyerCompany: null,
      buyerEmail: null,
      customerName: null,
    })

    const fetchClient: typeof fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
      if (url.pathname === '/api/merchant/quotes') {
        return getMerchantQuotes(new Request(url.href))
      }
      if (url.pathname === '/api/merchant/facts') {
        return Response.json({ items: [] })
      }
      if (url.pathname === '/api/releases') {
        return Response.json({ site: null, releases: [] })
      }
      return Response.json({ code: 'not_found' }, { status: 404 })
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('unexpected global fetch when fetchClient is provided'))),
    )

    await mountWithIntl(
      h(MobileApprovalWorkbench, {
        locale: 'en',
        initialTab: 'quotes',
        autoLoad: true,
        fetchClient,
      }),
      'en',
    )

    const buyerBoxA = host.querySelector(`[data-quote-buyer="${inquiryQuoteId}"]`)
    const buyerBoxB = host.querySelector(`[data-quote-buyer="${contactQuoteId}"]`)
    const buyerBoxC = host.querySelector(`[data-quote-buyer="${unlinkedQuoteId}"]`)

    expect(buyerBoxA).not.toBeNull()
    expect(buyerBoxB).not.toBeNull()
    expect(buyerBoxC).not.toBeNull()

    const textA = buyerBoxA?.textContent ?? ''
    const textB = buyerBoxB?.textContent ?? ''
    const textC = buyerBoxC?.textContent ?? ''

    expect(textA).toContain('Elena Rossi')
    expect(textA).toContain('Milano Luce S.r.l.')
    expect(textA).toContain('elena@milano-luce.it')
    expect(textA).not.toContain(enCopy.quotes.buyerUnlinked)
    expect(textA).not.toContain('Unlinked inquiry buyer')

    expect(textB).toContain('Clara Meyer')
    expect(textB).toContain('Nordic Luminaire GmbH')
    expect(textB).toContain('clara@nordic-lum.de')
    expect(textB).not.toContain(enCopy.quotes.buyerUnlinked)
    expect(textB).not.toContain('Unlinked inquiry buyer')

    expect(textA).not.toBe(textB)
    expect(textC).toContain(enCopy.quotes.buyerUnlinked)
  })

  it('falls back to customerName and row.number when an endpoint payload omits separate buyerName/buyerCompany fields', async () => {
    const legacyQuoteId = '70000000-0000-4000-8000-000000000077'
    const emailOnlyQuoteId = '70000000-0000-4000-8000-000000000078'
    const legacyPayload = {
      quotes: [
        {
          id: legacyQuoteId,
          kind: 'QUOTE',
          status: 'DRAFT',
          number: 'QT-2026-0077',
          customerName: 'Milano Luce S.r.l. · Elena Rossi',
          currency: 'EUR',
          totalMinor: '185000',
          incoterm: 'CIF',
          incotermPlace: 'Genoa',
          paymentTerms: '30% T/T deposit',
          leadTime: '14 days',
          validUntilIso: null,
          lineCount: 1,
        },
        {
          id: emailOnlyQuoteId,
          kind: 'QUOTE',
          status: 'DRAFT',
          number: null,
          customerName: 'solo-buyer@trade.example',
          buyerEmail: 'solo-buyer@trade.example',
          currency: 'USD',
          totalMinor: '45000',
          lineCount: 1,
        },
      ],
    }

    const parsed = parsePendingQuotes(legacyPayload)
    expect(parsed).toMatchObject([
      {
        id: legacyQuoteId,
        number: 'QT-2026-0077',
        quoteNumber: 'QT-2026-0077',
        buyerName: 'Milano Luce S.r.l. · Elena Rossi',
        buyerCompany: null,
        buyerEmail: null,
      },
      {
        id: emailOnlyQuoteId,
        buyerName: 'solo-buyer@trade.example',
        buyerCompany: null,
        buyerEmail: null,
      },
    ])

    const fetchClient: typeof fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
      if (url.pathname === '/api/merchant/quotes') {
        return Response.json(legacyPayload)
      }
      if (url.pathname === '/api/merchant/facts') return Response.json({ items: [] })
      if (url.pathname === '/api/releases') return Response.json({ site: null, releases: [] })
      return Response.json({ code: 'not_found' }, { status: 404 })
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('unexpected global fetch when fetchClient is provided'))),
    )

    await mountWithIntl(
      h(MobileApprovalWorkbench, {
        locale: 'en',
        initialTab: 'quotes',
        autoLoad: true,
        fetchClient,
      }),
      'en',
    )

    const card = host.querySelector(`[data-quote-approval-card="${legacyQuoteId}"]`)
    const buyerBox = host.querySelector(`[data-quote-buyer="${legacyQuoteId}"]`)
    expect(card?.textContent ?? '').toContain('QT-2026-0077')
    expect(buyerBox?.textContent ?? '').toContain('Milano Luce S.r.l. · Elena Rossi')
    expect(buyerBox?.textContent ?? '').not.toContain(enCopy.quotes.buyerUnlinked)
    expect(buyerBox?.textContent ?? '').not.toContain('Unlinked inquiry buyer')
  })
})
