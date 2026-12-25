// C3-12: the text a buyer sees after submitting ("提交后提示") is the merchant's own. Saving the field list in
// /editor/form-designer must not replace it. Real migrations, real PUT route, real compiler preview.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' }, locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))

import { PUT } from '@/app/api/merchant/sites/[siteId]/inquiry-form-fields/route'
import { previewAction } from '@/app/editor/actions'
import { buildInquiryFieldsSavePayload, createDefaultInquiryDesignerFields } from '@/app/editor/form-designer/form-designer-model'
import { toPuckData } from '@/editor/puck-data'

const ORIGIN = 'https://admin.neutral-host.test'
const pageWith = (successMessage: string): PageData => ({
  root: { props: { title: 'Valves' } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form-1', _v: 1, title: 'Ask us', intro: '', submitLabel: 'Send', consentText: 'I agree', successMessage, extraFields: ['company'] },
    },
  ],
})

describe('the thank-you text of the inquiry form', () => {
  let tdb: TestDb
  const who = {} as Record<'a' | 'b', { tenantId: string; userId: string; siteId: string }>

  const saveFields = async (site: 'a' | 'b', companyLabel: string) => {
    mocks.session = { tenantId: who[site].tenantId, userId: who[site].userId }
    const fields = createDefaultInquiryDesignerFields().map((f) => (f.key === 'company' ? { ...f, labels: { ...f.labels, en: companyLabel } } : f))
    return PUT(
      new Request(`${ORIGIN}/api/x`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(buildInquiryFieldsSavePayload(fields, null)),
      }),
      { params: Promise.resolve({ siteId: who[site].siteId }) },
    )
  }
  async function buyerPage(message: string, locale: 'en' | 'zh-CN' = 'en') {
    const preview = await previewAction(toPuckData(pageWith(message)), locale)
    if (!preview.ok) throw new Error(preview.message)
    return { html: preview.html, thanks: /data-success-message="([^"]*)"/.exec(preview.html)?.[1] }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const key of ['a', 'b'] as const) {
        const [tenantId, userId, siteId] = [randomUUID(), randomUUID(), randomUUID()]
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [tenantId, `thanks-${key}`],
        )
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${key}@neutral-host.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])", [siteId, tenantId])
        who[key] = { tenantId, userId, siteId }
      }
    })
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('stays the merchant text after the field list is saved, also when saved again', async () => {
    mocks.session = who.a
    expect((await buyerPage('Our Hamburg desk calls you today.')).thanks).toBe('Our Hamburg desk calls you today.')

    for (const label of ['Buyer firm', 'Buyer company']) {
      expect((await saveFields('a', label)).status).toBe(200)
      const page = await buyerPage('Our Hamburg desk calls you today.')
      expect(page.html, 'the saved field label is live, so the settings were read').toContain(label)
      expect(page.thanks).toBe('Our Hamburg desk calls you today.')
    }
    // A later edit of the text in the editor also reaches the buyer, in either language.
    expect((await buyerPage('We answer by Friday.')).thanks).toBe('We answer by Friday.')
    expect((await buyerPage('周五前答复您。', 'zh-CN')).thanks).toBe('周五前答复您。')
  })

  it('a text already stored in the site settings still wins for that site only', async () => {
    expect((await saveFields('b', 'Firm B')).status).toBe(200)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE site SET settings = jsonb_set(settings, '{inquiryForm,postSubmitMessageEn}', '"Stored by B"') WHERE id = $1`, [who.b.siteId])
    })
    expect((await saveFields('b', 'Firm B2')).status).toBe(200)
    expect((await buyerPage('Block text')).thanks).toBe('Stored by B')
    mocks.session = who.a
    expect((await buyerPage('Block text')).thanks).not.toBe('Stored by B')
  })
})
