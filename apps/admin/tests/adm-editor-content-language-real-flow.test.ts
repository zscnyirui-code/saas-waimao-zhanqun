// Console language and website content language are different things. A merchant with a Chinese console opens the
// editor without ?locale and publishes: the English (default) home page is what goes on "/", also for a site that was
// already published from the Chinese console, and the buttons that send the console language publish English too.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishReleaseAction } from '../src/app/editor/actions'
import { completeEmailLogin, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { loadContentLanguage } from '../src/server/editor-content-language'
import { createMerchantQuoteDraft, createQuoteDraftSchema } from '../src/server/merchant-quotes-payments'
import { createHomeDraft } from '../src/server/pages'
import { readQuoteFromInquiryHref } from '../src/server/quote-from-inquiry'
import { currentSession } from '../src/server/session'
import { triggerExplicitSitePublish } from '../src/server/site-releases'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN' }))

let fixture: TestDb
let db: Db

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fixture?.close()
})

const home = (title: string): PageData => ({
  root: { props: { title } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'inq-1', title: `${title} form`, extraFields: ['company'], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' },
    },
  ],
})

async function merchant(slug = 'content-language', defaultLocale: 'en' | 'zh-CN' = 'en') {
  const challenge = await startEmailLogin(`${slug}@example.test`)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  jar.set(SESSION_COOKIE, signed?.token ?? '')
  const current = await currentSession()
  if (!current) throw new Error('no session')
  // every local login lands in the same tenant id: the later sites get their own
  const tenantId = slug === 'content-language' ? current.tenantId : randomUUID()
  const session = { tenantId, userId: current.userId }
  const { userId } = session
  const siteId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Language Ltd', '语言厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Owner')`, [userId, `${userId}@example.test`])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await tx.query(`INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, ARRAY['en', 'zh-CN'])`, [siteId, tenantId, defaultLocale])
  })
  const { pageId } = await createHomeDraft(db, session, siteId, 'zh-CN', home('中文首页'))
  return { session, siteId, pageId }
}

async function liveHome(siteId: string): Promise<Record<string, unknown>> {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ spec: { pages: { route: string; locale: string; document: PageData }[] } }>(
      'SELECT v.spec FROM site s JOIN site_release r ON r.id = s.current_release_id JOIN site_spec_version v ON v.id = r.spec_version_id WHERE s.id = $1',
      [siteId],
    )
    return Object.fromEntries((res.rows[0]?.spec.pages ?? []).filter((p) => p.route === '/').map((p) => [p.locale, p.document.root.props?.title]))
  })
}

it('the site default language stays on /, and a site published from the Chinese console is repaired', async () => {
  const { session, siteId, pageId } = await merchant()

  // only Chinese content: the publish button that sends the console language refuses
  expect(await loadContentLanguage(db, session)).toEqual({ defaultLocale: 'en', enabled: ['en', 'zh-CN'], defaultDraft: false, defaultLive: false })
  await expect(triggerExplicitSitePublish(db, session, 'zh-CN')).rejects.toThrow('网站默认语言')
  expect(await liveHome(siteId)).toEqual({})

  // the affected state: English draft exists, but the merchant published from the Chinese editor
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2`, [
      JSON.stringify({ schemaVersion: 1, locales: { en: home('English home'), 'zh-CN': home('中文首页') } }),
      pageId,
    ])
  })
  expect(await publishReleaseAction(home('中文首页'), 'zh-CN')).toMatchObject({ ok: true })
  expect(await loadContentLanguage(db, session)).toMatchObject({ defaultDraft: true, defaultLive: false })

  // the same button now publishes the default language although the console sends zh-CN
  expect(await triggerExplicitSitePublish(db, session, 'zh-CN')).toMatchObject({ ok: true })
  expect((await liveHome(siteId)).en).toBe('English home')
  expect(await loadContentLanguage(db, session)).toMatchObject({ defaultLive: true })

  // publishing the Chinese version afterwards leaves / in English
  expect(await publishReleaseAction(home('中文首页'), 'zh-CN')).toMatchObject({ ok: true })
  expect(await liveHome(siteId)).toEqual({ en: 'English home', 'zh-CN': '中文首页' })
}, 120_000)

it('a Chinese-default site publishes its Chinese home page on /', async () => {
  const { session, siteId } = await merchant('content-zh', 'zh-CN')
  expect(await triggerExplicitSitePublish(db, session, 'en')).toMatchObject({ ok: true })
  expect(await liveHome(siteId)).toEqual({ 'zh-CN': '中文首页' })
  expect(await loadContentLanguage(db, session)).toMatchObject({ defaultLocale: 'zh-CN', defaultLive: true })
}, 120_000)

it('Create quote: filled from the inquiry, stored with it, refused to a viewer and to another tenant', async () => {
  const { session, siteId } = await merchant('quote-owner')
  const inquiryId = randomUUID()
  const viewer = { tenantId: session.tenantId, userId: randomUUID() }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Viewer')`, [viewer.userId, `${viewer.userId}@example.test`])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [viewer.tenantId, viewer.userId])
    await tx.query(
      `INSERT INTO inquiry(id, tenant_id, site_id, channel, message, buyer_name, buyer_company, buyer_email)
       VALUES ($1, $2, $3, 'WEB_FORM', 'Please quote 500 lamps', 'Test Buyer', 'Example GmbH', 'buyer@example.test')`,
      [inquiryId, session.tenantId, siteId],
    )
    await tx.query(`INSERT INTO inquiry_item(tenant_id, inquiry_id, product_name, quantity, unit) VALUES ($1, $2, 'High bay 150W', 500, 'pcs')`, [
      session.tenantId,
      inquiryId,
    ])
  })

  const href = await readQuoteFromInquiryHref(db, session, inquiryId)
  expect(Object.fromEntries(new URL(href ?? '', 'http://admin.test').searchParams)).toEqual({
    fromInquiry: inquiryId,
    new: '1',
    buyer: 'Test Buyer',
    company: 'Example GmbH',
    line: 'High bay 150W',
    qty: '500',
  })
  expect(await readQuoteFromInquiryHref(db, viewer, inquiryId)).toBeNull()

  const input = createQuoteDraftSchema.parse({ inquiryId, currency: 'USD', lines: [{ description: 'High bay 150W', quantity: '500', unit: 'pcs' }] })
  await expect(createMerchantQuoteDraft(db, viewer, input)).rejects.toMatchObject({ code: 'forbidden' })
  const quote = await createMerchantQuoteDraft(db, session, input)
  const stored = await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query('SELECT tenant_id, inquiry_id FROM quote WHERE id = $1', [quote.id])).rows[0]
  })
  expect(stored).toEqual({ tenant_id: session.tenantId, inquiry_id: inquiryId })

  const other = await merchant('quote-other')
  await expect(readQuoteFromInquiryHref(db, other.session, inquiryId)).rejects.toMatchObject({ code: 'not_found' })
  await expect(createMerchantQuoteDraft(db, other.session, input)).rejects.toMatchObject({ code: 'not_found' })
}, 120_000)
