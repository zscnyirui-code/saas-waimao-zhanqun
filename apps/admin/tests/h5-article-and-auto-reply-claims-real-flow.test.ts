// H5-04 / H5-05 on the two marketing paths that put text in front of buyers:
//   1) an article that claims to kill bacteria, or runs competitors down, cannot pass the fact review without a confirmed fact;
//   2) an automatic social reply carrying such a claim, an unconfirmed figure or certificate, a superlative, or a link to a foreign
//      site, is held for a person instead of approved.
// Real route handlers, real migrations, `admin` database entry.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'
import { bindSiteCustomDomainInDb, verifySiteCustomDomainDnsInDb } from '../../../packages/db-repositories/src/site-domain-rollback.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as brands } from '@/app/api/brands/route'
import { POST as interactions } from '@/app/api/r3/interactions/route'
import { POST as marketing } from '@/app/api/r3/marketing/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const SITE_HOST = 'shop.maple-appliances.test'
const ROOT = 'merchants.test-root.com'
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

describe('unsupported claims in articles and automatic social replies', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let workerDb: ReturnType<typeof createEntryDb>
  let seq = 0

  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  // Connects a merchant domain the way the product does: the member binds it, the system checks DNS and certificate.
  async function bindDomain(s: AdminSession, hostname: string): Promise<string> {
    return (await bindSiteCustomDomainInDb(db, { ...s, hostname, systemDb: workerDb })).domain.id
  }
  async function checkDomain(s: AdminSession, domainId: string, certificateStatus: 'ACTIVE' | 'ISSUING') {
    const out = await verifySiteCustomDomainDnsInDb(db, {
      ...s,
      domainId,
      systemDb: workerDb,
      staticRootDir: '',
      resolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [expected.txtRecordValue],
        cnameRecords: [expected.cnameTarget],
        certificateStatus,
      }),
    })
    return out.verificationState
  }

  async function workspace(host?: string): Promise<AdminSession> {
    const slug = `h5-claims-${++seq}`
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      [slug],
    )
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`o@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
    // custom domains need approved enterprise verification (T1)
    await sql(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1, 'APPROVED', 'MY', $2, 'Factory', 'Rep', 'Addr', now(), now(), now())`,
      [tenantId, `REG-${slug}`],
    )
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1", [tenantId])
    if (host) {
      const s = { tenantId, userId }
      expect(await checkDomain(s, await bindDomain(s, host), 'ACTIVE')).toBe('ACTIVE')
    }
    return { tenantId, userId }
  }

  async function confirmedFact(s: AdminSession, attributeKey: string, value: unknown): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId: s.tenantId,
      userId: s.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    const confirmed = (await repos.confirmFactInDb({ tenantId: s.tenantId, actor: { type: 'USER', id: s.userId }, factId: draft.id })).confirmed.id
    if (attributeKey.includes('cert')) await checked(s, confirmed)
    return confirmed
  }

  /** B2-09: a certification backs a claim only once a staff member has checked its file. */
  async function checked(s: AdminSession, factId: string): Promise<void> {
    const file = await one(
      `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, scan_status)
       VALUES ($1, 'PDF', 'certificate.pdf', 'application/pdf', 12, $2, $3, $4, 'CLEAN') RETURNING id`,
      [s.tenantId, factId.replaceAll('-', '').padEnd(64, '0'), `intake/${factId}.pdf`, s.userId],
    )
    await sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'TEST_REPORT', $3, 'PASSED', '{}', now(), $4)`,
      [s.tenantId, factId, file, s.userId],
    )
  }

  async function post(route: typeof marketing, s: AdminSession, fields: Record<string, string>) {
    mocks.session.mockResolvedValue(s)
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await route(new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
    const text = await res.text()
    return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : {}) as { code?: string; claims?: string[] } }
  }

  async function article(s: AdminSession, bodyMarkdown: string): Promise<string> {
    const title = `Selection guide ${++seq}`
    expect((await post(marketing, s, { action: 'create_article', title, summary: 'Plain guidance for project buyers.', bodyMarkdown })).status).toBeLessThan(
      400,
    )
    return one('SELECT id::text AS id FROM content_hub_article WHERE tenant_id = $1 AND title = $2', [s.tenantId, title])
  }
  const pageOf = async (articleId: string) =>
    (await sql<{ page: string | null }>('SELECT site_page_id::text AS page FROM content_hub_article WHERE id = $1::uuid', [articleId]))[0]?.page ?? null

  async function autoReply(s: AdminSession, replyTemplate: string, times = 1) {
    expect((await post(interactions, s, { action: 'update_autoreply_grant', standingGrantActive: 'true' })).status).toBe(200)
    const rule = { action: 'create_rule', ruleName: 'Hygiene', keywordPattern: 'hygiene', actionKind: 'AUTO_REPLY_FAQ', faqCategory: 'GENERAL_FAQ' }
    expect((await post(interactions, s, { ...rule, replyTemplate })).status).toBe(200)
    for (let i = 0; i < times; i++) {
      const sent = await post(interactions, s, {
        action: 'create_interaction',
        platform: 'FACEBOOK',
        interactionKind: 'COMMENT',
        senderDisplayName: 'Buyer',
        bodyText: 'Tell me about hygiene please',
      })
      expect(sent.status).toBe(200)
    }
    return sql<{ status: string; auto_replied: boolean; approved: boolean; draft: string }>(
      `SELECT status, auto_replied, approved_at IS NOT NULL AS approved, ai_reply_draft AS draft
         FROM social_interaction WHERE tenant_id = $1 ORDER BY received_at, id`,
      [s.tenantId],
    )
  }

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT)
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    workerDb = createEntryDb(tdb.appDriver, 'worker')
  }, 180_000)
  beforeEach(() => {
    mocks.getDb.mockResolvedValue(db)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe('articles', () => {
    it.each([
      ['Our coated housing kills bacteria on contact.', /kills bacteria/i],
      ['The lamp sterilizes meeting rooms overnight.', /steriliz/i],
      ['本产品具有除菌功效。', /除菌/],
      ['Our drivers are better than other brands.', /better than other brands/i],
      ['Compared to other brands, our nitrile gloves resist oil.', /other brands/i],
      ["We are the world's best manufacturer of lamps.", /best/i],
      ['我们是全球第一的灯具制造商。', /全球第一/],
      ['Our coated housing **kills** bacteria on contact.', /kills/i],
      ['Our lamp kills 99.9% of all bacteria.', /kills/i],
      ['Read https://example.org/a，本产品具有除菌功效。', /除菌/],
    ])('refuses the review of “%s” each time and makes no page', async (body, phrase) => {
      const s = await workspace()
      const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 180 })
      const articleId = await article(s, body)
      for (let attempt = 0; attempt < 2; attempt++) {
        const out = await post(marketing, s, { action: 'review_article_facts', articleId, factIds: staff })
        expect({ status: out.status, code: out.body.code }).toEqual({ status: 409, code: 'unsupported_claims' })
        expect((out.body.claims ?? []).join('\n')).toMatch(phrase)
      }
      expect(await pageOf(articleId)).toBeNull()
    })

    it('accepts the claim once this workspace has confirmed it', async () => {
      const s = await workspace()
      const proof = await confirmedFact(s, 'hygiene_test_result', { t: 'text', text: 'Laboratory report: the enamel tray eliminates germs within minutes' })
      const articleId = await article(s, 'Hospital kitchens asked us about trays. The enamel tray eliminates germs, as the attached laboratory report shows.')
      const out = await post(marketing, s, { action: 'review_article_facts', articleId, factIds: proof })
      expect({ status: out.status, code: out.body.code }).toEqual({ status: 303, code: undefined })
      expect(await pageOf(articleId)).not.toBeNull()
    })

    it('does not count a fact confirmed by another workspace', async () => {
      const neighbour = await workspace()
      const theirProof = await confirmedFact(neighbour, 'hygiene_test_result', { t: 'text', text: 'Laboratory report: the bamboo lid eliminates germs' })
      const s = await workspace()
      const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 75 })
      const articleId = await article(s, 'Restaurants reuse containers daily. The bamboo lid eliminates germs between two servings.')
      const review = (factIds: string) => post(marketing, s, { action: 'review_article_facts', articleId, factIds })
      expect((await review(theirProof)).body.code).toBe('fact_not_confirmed')
      expect((await review(staff)).body.code).toBe('unsupported_claims')
      expect(await pageOf(articleId)).toBeNull()
    })

    it.each([
      'Compare luminous efficacy, keep the housing easy to clean and check the drawings.',
      'Compared to latex gloves, nitrile gloves resist oil and common solvents.',
      'Remove mold release agent before painting the housing.',
      'Trays may be sterilized in an autoclave by the buyer.',
    ])('accepts ordinary wording: “%s”', async (body) => {
      const s = await workspace()
      const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 180 })
      const articleId = await article(s, body)
      const out = await post(marketing, s, { action: 'review_article_facts', articleId, factIds: staff })
      expect({ status: out.status, claims: out.body.claims }).toEqual({ status: 303, claims: undefined })
      expect(await pageOf(articleId)).not.toBeNull()
    })
  })

  describe('automatic social replies', () => {
    const HELD = { status: 'DRAFTED', auto_replied: false, approved: false }
    const SENT = { status: 'APPROVED', auto_replied: true, approved: true }

    it.each([
      ['an efficacy claim', 'Yes, our housings kill bacteria on contact.'],
      ['an efficacy claim in Chinese', '您好，我们的产品具有除菌功效。'],
      ['a competitor run down', 'Our housings are better than other brands.'],
      ['a link to a foreign site', 'Please read https://unrelated-shop.example/hygiene for details.'],
    ])('holds %s for a person, for every buyer who asks', async (_name, template) => {
      const s = await workspace(`own-${seq + 1}.${SITE_HOST}`)
      const rows = await autoReply(s, template, 2)
      expect(rows).toEqual([
        { ...HELD, draft: template },
        { ...HELD, draft: template },
      ])
    })

    it('still answers ordinary questions, and links to the merchant’s own site', async () => {
      const plain = await workspace()
      const hours = 'Our export team works Monday to Friday, 09:00 to 18:00.'
      expect(await autoReply(plain, hours)).toEqual([{ ...SENT, draft: hours }])

      const linked = await workspace(SITE_HOST)
      const own = `Please read https://${SITE_HOST}/faq for details.`
      expect(await autoReply(linked, own)).toEqual([{ ...SENT, draft: own }])
    })

    it('treats another workspace’s site address as a foreign link', async () => {
      const owner = await workspace(`second.${SITE_HOST}`)
      const own = `Please read https://second.${SITE_HOST}/faq for details.`
      expect(await autoReply(owner, own)).toEqual([{ ...SENT, draft: own }])
      const neighbour = await workspace()
      expect(await autoReply(neighbour, own)).toEqual([{ ...HELD, draft: own }])
    })

    it('does not take a neighbour’s address, a lookalike host or a domain that is not active yet for the own site', async () => {
      const reply = (host: string) => `Please read https://${host}/faq for details.`
      const slugOf = async (s: AdminSession) => String((await sql<{ slug: string }>('SELECT slug FROM tenant WHERE id = $1', [s.tenantId]))[0]?.slug)
      const neighbourHost = `neighbour.${SITE_HOST}`
      const neighbour = await workspace(neighbourHost)

      const foreign: ((ownDomain: string, ownSlug: string) => string)[] = [
        () => neighbourHost,
        () => `merchant-${neighbour.tenantId.slice(0, 8)}.${ROOT}`,
        () => ROOT,
        (ownDomain) => `${ownDomain}.unrelated-shop.example`,
        (ownDomain) => `my${ownDomain}`,
        (ownDomain) => `${ownDomain}@unrelated-shop.example`,
        (_ownDomain, ownSlug) => `${ownSlug}.${ROOT}.unrelated-shop.example`,
        (_ownDomain, ownSlug) => `my-${ownSlug}.${ROOT}`,
      ]
      const neighbourSlug = await slugOf(neighbour)
      foreign.push(() => `${neighbourSlug}.${ROOT}`)
      for (const hostFor of foreign) {
        const ownDomain = `look-${seq + 1}.${SITE_HOST}`
        const s = await workspace(ownDomain)
        const text = reply(hostFor(ownDomain, await slugOf(s)))
        expect(await autoReply(s, text), text).toEqual([{ ...HELD, draft: text }])
      }

      // the platform address of the published site is the merchant's own
      const s = await workspace()
      const platform = reply(`${await slugOf(s)}.${ROOT}`)
      expect(await autoReply(s, platform)).toEqual([{ ...SENT, draft: platform }])

      // the same domain, at each step of being connected
      const pendingHost = `pending.${SITE_HOST}`
      const pending = await workspace()
      const domainId = await bindDomain(pending, pendingHost)
      const text = reply(pendingHost)
      expect(await autoReply(pending, text)).toEqual([{ ...HELD, draft: text }])
      expect(await checkDomain(pending, domainId, 'ISSUING')).toBe('VERIFYING')
      expect((await autoReply(pending, text)).at(-1)).toEqual({ ...HELD, draft: text })
      expect(await checkDomain(pending, domainId, 'ACTIVE')).toBe('ACTIVE')
      expect((await autoReply(pending, text)).at(-1)).toEqual({ ...SENT, draft: text })
    })

    it('answers with a claim this workspace has confirmed', async () => {
      const claim = 'Yes, our housings kill bacteria on contact.'
      const backed = await workspace()
      await confirmedFact(backed, 'hygiene_test_result', { t: 'text', text: 'Laboratory report: our housings kill bacteria on contact' })
      expect(await autoReply(backed, claim)).toEqual([{ ...SENT, draft: claim }])
    })

    it('does not count a neighbour’s confirmed fact for a claim', async () => {
      const claim = 'Yes, our housings kill bacteria on contact.'
      const backed = await workspace()
      await confirmedFact(backed, 'hygiene_test_result', { t: 'text', text: 'Laboratory report: our housings kill bacteria on contact' })
      const neighbour = await workspace()
      expect(await autoReply(neighbour, claim)).toEqual([{ ...HELD, draft: claim }])
    })

    it.each([
      ['certificates and figures', 'All lamps are UL Listed and CE certified, 50000 hours life, 5 years warranty.'],
      ['a certificate alone', 'All lamps are UL Listed.'],
      ['a lamp life alone', 'The lamp life is 50000 hours.'],
      ['a warranty alone', 'Every lamp has 5 years warranty.'],
      ['a superlative', "We are the world's best manufacturer."],
      ['a certificate in Chinese', '您好，所有灯具均通过UL认证。'],
      ['a warranty in Chinese', '您好，所有灯具质保5年。'],
      ['a superlative in Chinese', '我们是全球第一的灯具制造商。'],
      ['a share of germs killed', 'Our lamp kills 99.9% of all bacteria.'],
      ['an emphasised efficacy claim', 'Our coating **kills** bacteria.'],
    ])('holds %s that nothing confirmed supports, for every buyer who asks', async (_name, template) => {
      const s = await workspace()
      await confirmedFact(s, 'main_market', { t: 'text', text: 'Hotels in Malaysia' })
      expect(await autoReply(s, template, 2)).toEqual([
        { ...HELD, draft: template },
        { ...HELD, draft: template },
      ])
    })

    const UL = 'All lamps are UL Listed.'
    const LIFE = 'The lamp life is 50000 hours.'
    const ulFact = { t: 'text', text: 'UL Listed' }
    const lifeFact = { t: 'number', n: 50000, unit: 'hours' }

    it.each([
      ['certificate', 'safety_certificate', ulFact, UL],
      ['figure', 'lamp_life', lifeFact, LIFE],
      ['certificate in Chinese', 'safety_certificate', { t: 'text', text: '通过UL认证' }, '您好，所有灯具均通过UL认证。'],
      ['warranty in Chinese', 'warranty', { t: 'text', text: '质保5年' }, '您好，所有灯具质保5年。'],
    ])('answers with a %s this workspace has confirmed, and holds the same words for a neighbour', async (_name, key, value, text) => {
      const s = await workspace()
      await confirmedFact(s, key, value)
      expect(await autoReply(s, text)).toEqual([{ ...SENT, draft: text }])
      const neighbour = await workspace()
      expect(await autoReply(neighbour, text)).toEqual([{ ...HELD, draft: text }])
    })

    it('holds a reply that says more than the confirmed fact', async () => {
      const cases: [string, unknown, string][] = [
        ['safety_certificate', ulFact, 'All lamps are UL Listed and CE certified.'],
        ['lamp_life', { t: 'number', n: 25000, unit: 'hours' }, LIFE],
        // “5000 hours” is part of the text “25000 hours”, but it is another figure
        ['lamp_life', { t: 'number', n: 25000, unit: 'hours' }, 'The lamp life is 5000 hours.'],
      ]
      for (const [key, value, text] of cases) {
        const s = await workspace()
        await confirmedFact(s, key, value)
        expect(await autoReply(s, text), text).toEqual([{ ...HELD, draft: text }])
      }
    })

    it('does not count a fact that has expired or was never confirmed', async () => {
      const expired = await workspace()
      const factId = await confirmedFact(expired, 'safety_certificate', ulFact)
      await sql("UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date WHERE id = $1::uuid", [factId])
      expect(await autoReply(expired, UL)).toEqual([{ ...HELD, draft: UL }])

      const draft = await workspace()
      await sql(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status)
         VALUES ($1, 'COMPANY', 'safety_certificate', $2::jsonb, 'OWNER_INPUT', 'DRAFT')`,
        [draft.tenantId, JSON.stringify(ulFact)],
      )
      expect(await autoReply(draft, UL)).toEqual([{ ...HELD, draft: UL }])
    })

    it.each([
      'Thank you for your message. We will get back to you soon.',
      '感谢您的留言，我们会尽快回复。',
      'We are open Monday to Friday, 09:00 to 18:00.',
      'Samples leave our warehouse in 3 working days.',
      '您好，我们会在3个工作日内回复。',
      'Please call +60 3-5555 0142 and ask for the export desk.',
      'Your order number SO-2026-1187 is with the export desk.',
      'Please write to sales@maple-export.example for a quote.',
      'Sizes are in catalog.pdf, v2.0, e.g. page two. Sold by ABC Co.Ltd in Penang.',
    ])('still answers with ordinary wording: “%s”', async (text) => {
      expect(await autoReply(await workspace(), text)).toEqual([{ ...SENT, draft: text }])
    })

    it.each<[string, (own: string) => string]>([
      ['a claim that touches the own link', (own) => `详情见https://${own}/faq，我们的产品具有除菌功效。`],
      ['a foreign link after the own link and a full-width comma', (own) => `详情见https://${own}/faq，或https://unrelated-shop.example/x`],
      ['a foreign link after the own link and an ASCII comma', (own) => `See https://${own}/faq,https://unrelated-shop.example/x`],
      ['a www. link', () => 'See www.unrelated-shop.example/hygiene for details.'],
      ['a link that is only host and path', () => 'See evil-shop.com/x for details.'],
      ['a scheme-relative link', () => 'See //unrelated-shop.example/x for details.'],
    ])('holds %s', async (_name, templateFor) => {
      const own = `text-${seq + 1}.${SITE_HOST}`
      const s = await workspace(own)
      const text = templateFor(own)
      expect(await autoReply(s, text)).toEqual([{ ...HELD, draft: text }])
    })

    it.each<[string, (own: string) => string]>([
      ['followed by Chinese text', (own) => `请访问https://${own}，了解更多`],
      ['without a scheme', (own) => `Please see ${own}/faq for details.`],
    ])('answers with an own link %s', async (_name, templateFor) => {
      const own = `text-${seq + 1}.${SITE_HOST}`
      const s = await workspace(own)
      const text = templateFor(own)
      expect(await autoReply(s, text)).toEqual([{ ...SENT, draft: text }])
    })

    it('takes the merchant’s own fallback platform address for the own site', async () => {
      const s = await workspace()
      const text = `Please read https://merchant-${s.tenantId.slice(0, 8)}.${ROOT}/faq for details.`
      expect(await autoReply(s, text)).toEqual([{ ...SENT, draft: text }])
    })

    // Brand sites are saved, published and taken offline through the brand page's own route, after a real main-site publish.
    describe('links to brand sites', () => {
      let root: string
      beforeAll(async () => {
        root = await mkdtemp(path.join(tmpdir(), 'h5-brand-links-'))
        vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
        resetDefaultStorefrontPublishBundle()
      })
      afterAll(async () => {
        vi.stubEnv('STOREFRONT_STATIC_ROOT', undefined)
        resetDefaultStorefrontPublishBundle()
        await rm(root, { recursive: true, force: true })
      })

      const linkTo = (slug: string) => `Please read https://${slug}.${ROOT}/faq for details.`

      async function brandAction(s: AdminSession, fields: Record<string, string | Blob>): Promise<string> {
        mocks.session.mockResolvedValue(s)
        const form = new FormData()
        for (const [k, v] of Object.entries(fields)) form.set(k, v)
        const res = await brands(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
        return new URL(res.headers.get('location') ?? ORIGIN).search
      }

      async function publishMainSite(s: AdminSession) {
        const doc = {
          root: { props: { title: 'Home' } },
          content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Welcome', align: 'start', media: { kind: 'none' } } }],
        }
        const siteId = await one('SELECT id::text AS id FROM site WHERE tenant_id = $1', [s.tenantId])
        const pageId = await one(
          `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
           VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id::text AS id`,
          [s.tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: doc } })],
        )
        mocks.session.mockResolvedValue(s)
        const out = await publishReleaseAction(doc, 'en', { siteId, pageId, expectedDraftVersion: 1 })
        expect(out, JSON.stringify(out)).toMatchObject({ ok: true })
      }

      async function savedBrand(s: AdminSession, slug: string): Promise<string> {
        const logoFile = new File([PNG], 'logo.png', { type: 'image/png' })
        expect(await brandAction(s, { action: 'save', brandName: `Brand ${slug}`, tone: 'TECHNICAL', siteSlug: slug, logoFile })).toBe('?done=saved')
        return one('SELECT id::text AS id FROM tenant_brand_profile WHERE tenant_id = $1 AND site_slug = $2', [s.tenantId, slug])
      }

      async function publishedBrand(s: AdminSession, slug: string): Promise<string> {
        await publishMainSite(s)
        const brandId = await savedBrand(s, slug)
        expect(await brandAction(s, { action: 'publish', brandId })).toBe('?done=published')
        return brandId
      }

      it('answers with a link to the merchant’s own published brand site', async () => {
        const s = await workspace()
        await publishedBrand(s, 'northlight')
        expect(await autoReply(s, linkTo('northlight'))).toEqual([{ ...SENT, draft: linkTo('northlight') }])
      }, 60_000)

      it('holds a link to an own brand site that was never published or was taken offline', async () => {
        const draft = await workspace()
        await savedBrand(draft, 'draftbeam')
        expect(await autoReply(draft, linkTo('draftbeam'))).toEqual([{ ...HELD, draft: linkTo('draftbeam') }])

        const offline = await workspace()
        const brandId = await publishedBrand(offline, 'pastbeam')
        expect(await brandAction(offline, { action: 'unpublish', brandId })).toBe('?done=unpublished')
        expect(await autoReply(offline, linkTo('pastbeam'))).toEqual([{ ...HELD, draft: linkTo('pastbeam') }])
      }, 60_000)

      it('holds a link to another workspace’s published brand site', async () => {
        await publishedBrand(await workspace(), 'rivalbeam')
        const s = await workspace()
        expect(await autoReply(s, linkTo('rivalbeam'))).toEqual([{ ...HELD, draft: linkTo('rivalbeam') }])
      }, 60_000)
    })
  })
})
