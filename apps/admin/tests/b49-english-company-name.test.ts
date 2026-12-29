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
import { showsChineseNameAbroad } from '@/server/company-names'
import { saveBrandProfile } from '@/server/company-profile-settings'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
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
    // shown in the English field too, so that it is seen where it lives
    expect(await read(other)).toEqual(['Single Name Ltd.', 'Single Name Ltd.'])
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

  const workspace = async (slug: string, legalName: string, legalNames?: Record<string, string>) => {
    const [t] = await sql(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      [slug, legalName],
    )
    const [u] = await sql(`INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id`, [`owner@${slug}.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [t?.id, u?.id])
    if (legalNames) await sql('INSERT INTO company_profile (tenant_id, legal_names) VALUES ($1, $2::jsonb)', [t?.id, JSON.stringify(legalNames)])
    return { tenantId: String(t?.id), userId: String(u?.id) }
  }
  const brandPage = (who: typeof owner, legalName: string) =>
    saveBrandProfile(db, who, {
      locale: 'en',
      profile: {
        legalName,
        displayName: '',
        companyStory: '',
        contactPhone: '',
        contactEmail: '',
        factoryAddress: '',
        primaryColor: '#1d4ed8',
        onPrimaryColor: '#ffffff',
        fonts: { heading: 'system-ui', body: 'system-ui' } as never,
      },
      visibility: {},
      expectedStoryRevision: null,
    })

  it.each([
    ['en only', { en: EN }],
    ['both keys', { 'zh-CN': EN, en: EN }],
    ['the Chinese key only', { 'zh-CN': EN }],
  ])(
    'keeps an English-only name (%s) when the Chinese one is typed over it on either page',
    async (_label, names) => {
      const slug = Object.keys(names).join('-').toLowerCase()
      for (const [i, typed] of [undefined, EN].entries()) {
        const who = await workspace(`kept-${slug}-${i}`, BRAND, names)
        await save(who, { companyName: CN, ...(typed ? { companyNameEn: typed } : {}) })
        expect(await stored(who)).toEqual({ 'zh-CN': CN, en: EN })
      }
      const who = await workspace(`brand-${slug}`, BRAND, names)
      await brandPage(who, CN)
      expect(await stored(who)).toEqual({ 'zh-CN': CN, en: EN })
    },
    60_000,
  )

  it('renames a company that has one English name, and drops it only when the field was emptied', async () => {
    const who = await workspace('rename-english', BRAND, { 'zh-CN': EN, en: EN })
    // the field still holds the old name it showed
    ctx.session = who
    const res = await save(who, { companyName: 'Renamed Ltd.', companyNameEn: EN })
    expect(await stored(who)).toEqual({ 'zh-CN': 'Renamed Ltd.', en: 'Renamed Ltd.' })
    // the form takes what is stored now, so the next save does not bring the old name back
    expect(((await res.json()) as { profile: { companyNameEn: string } }).profile.companyNameEn).toBe('Renamed Ltd.')
    await save(who, { companyName: CN, companyNameEn: '' })
    expect(await stored(who)).toEqual({ 'zh-CN': CN, en: CN })
  }, 60_000)

  it('brings the generated English draft up to date, keeps typed headings, and clears the pre-publish warning', async () => {
    const who = await workspace('drafts', CN)
    await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [who.tenantId])
    await generateOnboardingDraft(db, who, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
    const headlines = async () =>
      Object.fromEntries(
        (
          await sql<{ route: string; h: string }>(
            `SELECT p.route, b->'props'->>'headline' AS h FROM page p, jsonb_array_elements(p.draft_data->'locales'->'en'->'content') b
              WHERE p.tenant_id = $1 AND b->>'type' = 'Hero'`,
            [who.tenantId],
          )
        ).map((r) => [r.route, r.h]),
      )
    const warns = () => db.asTenant({ ...who, actor: 'MEMBER', readOnly: true }, showsChineseNameAbroad)
    await sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,headline}', to_jsonb($2::text)), draft_version = draft_version + 1
        WHERE tenant_id = $1 AND route = '/company'`,
      [who.tenantId, `Why ${CN} builds its own drivers`],
    )
    expect((await headlines())['/']).toBe(CN)
    expect(await warns()).toBe(true)
    await save(who, { companyName: CN, companyNameEn: EN })
    expect(await headlines()).toMatchObject({ '/': EN, '/company': `Why ${CN} builds its own drivers` })
    expect(await warns()).toBe(false)
  }, 120_000)

  it('names the field in the pre-publish warning', async () => {
    const [{ default: enText }, { default: zhText }] = await Promise.all([
      import('@/app/onboarding/preflight/messages.en.json'),
      import('@/app/onboarding/preflight/messages.zh-CN.json'),
    ])
    expect(enText.checklist.chineseName).toContain('English company name (as registered for export)')
    expect(zhText.checklist.chineseName).toContain('英文公司名（与外贸登记一致）')
  })
})
