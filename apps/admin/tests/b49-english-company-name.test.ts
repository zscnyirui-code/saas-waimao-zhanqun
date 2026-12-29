// Batch 49: the English company name of the export registration has its own field. It sits beside the Chinese legal
// name without either replacing the other, and quotes, mails, the receipt and the website read it as before.

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, queueInquiryReceiptInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET, PUT } from '@/app/api/company/profile/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { CompanyProfileCard } from '@/app/settings/profile-brand/company-profile-card'
import en from '@/app/settings/profile-brand/messages.en.json'
import zh from '@/app/settings/profile-brand/messages.zh-CN.json'
import { createInitialCompanyProfileDraft, type ProfileBrandMessages, validateCompanyProfileDraft } from '@/app/settings/profile-brand/profile-brand-model'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { chineseNameAbroad, sellerNameInTx } from '@/server/buyer-seller-name'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { companyNames, readCompanyNames } from '@/server/published-company-names'

const ORIGIN = 'https://admin.neutral-host.test'
const BRAND = '永鑫照明 Yongxin Lighting'
const CN = '宁波永鑫照明科技有限公司'
const EN = 'Ningbo Yongxin Lighting Technology Co., Ltd.'

describe('batch 49: the English company name', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const owner = { tenantId: '', userId: '' }
  const other = { tenantId: '', userId: '' }
  const sales = { tenantId: '', userId: '' }
  const sql = <T = Record<string, string>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const request = (method: string, url: string, body: unknown) =>
    new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const save = async (who: typeof owner, names: { companyName: string; companyNameEn?: string }) => {
    ctx.session = who
    return PUT(request('PUT', '/api/company/profile', { ...names, registeredAddress: '1 Port Road' }))
  }
  const read = async (who: typeof owner) => {
    ctx.session = who
    const { profile } = (await (await GET()).json()) as { profile: { companyName: string; companyNameEn: string } }
    return [profile.companyName, profile.companyNameEn]
  }
  const stored = async (who: typeof owner) =>
    (await sql<{ n: Record<string, string> }>('SELECT legal_names AS n FROM company_profile WHERE tenant_id = $1', [who.tenantId]))[0]?.n

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-english-name-secret-0123456789')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    for (const [who, slug] of [
      [owner, 'yongxin'],
      [other, 'other'],
    ] as const) {
      const [t] = await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
        [slug, BRAND],
      )
      const [u] = await sql(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id::text AS id`, [
        `owner@${slug}.test`,
      ])
      who.tenantId = String(t?.id)
      who.userId = String(u?.id)
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [who.tenantId, who.userId])
    }
    const [u] = await sql(`INSERT INTO user_account (email, display_name) VALUES ('sales@yongxin.test', 'Sales') RETURNING id::text AS id`)
    Object.assign(sales, { tenantId: owner.tenantId, userId: String(u?.id) })
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [sales.tenantId, sales.userId])
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('has its own field in both languages, sent only once it holds something or was cleared', () => {
    const card = (copy: unknown) =>
      renderToStaticMarkup(
        h(CompanyProfileCard, {
          copy: copy as ProfileBrandMessages,
          draft: createInitialCompanyProfileDraft({ companyName: CN }),
          onDraftChange: () => {},
          onForbiddenDetected: () => {},
          onAnnounce: () => {},
        }),
      )
    expect(card(en)).toContain('English company name (as registered for export)')
    expect(card(zh)).toContain('英文公司名（与外贸登记一致）')
    expect(card(zh)).toContain('id="company-name-en"')
    const payload = (companyNameEn?: string) => {
      const draft = createInitialCompanyProfileDraft({ companyName: CN, registeredAddress: '1 Port Road' })
      const result = validateCompanyProfileDraft(companyNameEn === undefined ? draft : { ...draft, companyNameEn })
      return result.ok ? result.payload : result.fieldErrors
    }
    expect(payload()).not.toHaveProperty('companyNameEn')
    expect(payload(` ${EN} `)).toMatchObject({ companyNameEn: EN })
    expect(payload('')).toMatchObject({ companyNameEn: '' })
    expect(payload('x'.repeat(161))).toHaveProperty('companyNameEn')
    const notice = renderToStaticMarkup(h(SellerNameNotice, { locale: 'en', name: CN }))
    expect(notice).toContain('href="/settings/profile-brand#company-name-en"')
    expect(notice).not.toContain('Display name')
  })

  it('is stored beside the Chinese legal name, and neither replaces the other', async () => {
    expect((await save(owner, { companyName: CN })).status).toBe(200)
    expect(await read(owner)).toEqual([CN, ''])
    expect((await save(owner, { companyName: CN, companyNameEn: EN })).status).toBe(200)
    expect(await read(owner)).toEqual([CN, EN])
    expect(await stored(owner)).toEqual({ 'zh-CN': CN, en: EN })
    // a save that does not carry the field leaves it alone
    expect((await save(owner, { companyName: `${CN}二` })).status).toBe(200)
    expect(await stored(owner)).toEqual({ 'zh-CN': `${CN}二`, en: EN })
    // emptied: back to the single name
    await save(owner, { companyName: CN, companyNameEn: '' })
    expect(await stored(owner)).toEqual({ 'zh-CN': CN, en: CN })
    await save(owner, { companyName: CN, companyNameEn: EN })
    const [audit] = await sql<{ metadata: { fields: string[] } }>(
      "SELECT metadata FROM audit_log WHERE tenant_id = $1 AND action = 'brand.company_identity.set' ORDER BY created_at DESC LIMIT 1",
      [owner.tenantId],
    )
    expect(audit?.metadata.fields).toContain('companyNameEn')
  }, 60_000)

  it('keeps an existing single name where it is', async () => {
    await sql(`INSERT INTO company_profile (tenant_id, legal_names) VALUES ($1, '{"en":"Single Name Ltd."}')`, [other.tenantId])
    expect(await read(other)).toEqual(['Single Name Ltd.', ''])
    await save(other, { companyName: 'Single Name Ltd.', companyNameEn: 'Single Export Ltd.' })
    expect(await stored(other)).toEqual({ 'zh-CN': 'Single Name Ltd.', en: 'Single Export Ltd.' })
  }, 60_000)

  it('needs the same right as the legal name and stays in its workspace', async () => {
    const before = await stored(other)
    expect((await save(sales, { companyName: CN, companyNameEn: 'Changed by sales' })).status).toBe(403)
    expect(await stored(owner)).toEqual({ 'zh-CN': CN, en: EN })
    expect((await save(owner, { companyName: CN, companyNameEn: 'x'.repeat(161) })).status).toBe(400)
    expect(await stored(other)).toEqual(before)
  }, 60_000)

  it('is what a quote, the mails, the receipt and the website then say', async () => {
    const seen = await db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => ({
      mail: await sellerNameInTx(tx, 'en'),
      warning: await chineseNameAbroad(tx),
      site: companyNames(await readCompanyNames(tx, owner.tenantId), 'en'),
    }))
    expect(seen.mail).toEqual({ name: EN, documentName: `${EN} (${CN})` })
    expect(seen.warning).toBeUndefined()
    expect([seen.site.brand, seen.site.legal]).toEqual([EN, EN])

    ctx.session = owner
    const quoteId = (await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [{ description: 'Lamp', quantity: '10', unitPriceMinor: '100' }] })).id
    const res = await sendQuote(request('POST', `/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    const token = String(((await res.json()) as { buyerViewToken: string }).buyerViewToken)
    const edge = createEntryDb(tdb.appDriver, 'edge')
    expect((await readPublicQuoteByTokenInDb(edge, { tenantId: owner.tenantId }, token)).sellerLegalName).toBe(`${EN} (${CN})`)

    await acceptPublicInquiryInDb(
      edge,
      { tenantId: owner.tenantId },
      {
        idempotencyKey: 'key-english-company-name-0001',
        message: 'Price please',
        consent: { explicit: true },
        buyerName: 'Anna',
        buyerEmail: 'anna@buyer.test',
      },
    )
    const receipt = await queueInquiryReceiptInDb(edge, owner.tenantId, {
      idempotencyKey: 'key-english-company-name-0001',
      fromEmail: 'no-reply@mail.test',
      subject: 'S {{company}}',
      body: 'B {{company}}',
      chinese: false,
      provider: null,
    })
    expect(receipt?.from_name).toBe(EN)
  }, 90_000)
})
