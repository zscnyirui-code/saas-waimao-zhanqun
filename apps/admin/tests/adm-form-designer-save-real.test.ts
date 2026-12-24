// Page item #26 /editor/form-designer: the save persists through real migrations on the `admin` database entry,
// reaches the editor preview, respects roles and leaves other tenants alone.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET, PUT } from '@/app/api/merchant/sites/[siteId]/inquiry-form-fields/route'
import { previewAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import {
  buildInquiryFieldsSavePayload,
  createDefaultInquiryDesignerFields,
  normalizeInquiryFieldsLoadResponse,
} from '@/app/editor/form-designer/form-designer-model'
import { toPuckData } from '@/editor/puck-data'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'

describe('inquiry form designer', () => {
  let tdb: TestDb
  const siteId = randomUUID()
  const who = {} as Record<'owner' | 'sales' | 'other', { tenantId: string; userId: string }>
  const context = { params: Promise.resolve({ siteId }) }
  const load = async () => {
    const res = await GET(new Request(`${ORIGIN}/api/x?locale=en`), context)
    return normalizeInquiryFieldsLoadResponse(res.status, await res.json())
  }
  const save = (body: unknown) =>
    PUT(new Request(`${ORIGIN}/api/x`, { method: 'PUT', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }), context)

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, role] of [
        ['owner', 'OWNER'],
        ['other', 'OWNER'],
        ['sales', 'SALES'],
      ] as const) {
        const tenantId = name === 'sales' ? who.owner.tenantId : randomUUID()
        const userId = randomUUID()
        if (name !== 'sales')
          await tx.query(
            `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
             VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
            [tenantId, `t-${name}`],
          )
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${name}@neutral-host.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
        who[name] = { tenantId, userId }
      }
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteId, who.owner.tenantId])
    })
    browser.session = who.owner
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('saved fields survive a reload and reach the preview; SALES and another tenant cannot save', async () => {
    const fields = createDefaultInquiryDesignerFields().map((field) => {
      if (field.key === 'company') return { ...field, labels: { ...field.labels, en: 'Your company 77', 'zh-TW': '貴公司' } }
      if (field.key === 'country') return { ...field, visibility: 'hidden' as const }
      if (field.key === 'name') return { ...field, visibility: 'hidden' as const }
      return field
    })
    const body = buildInquiryFieldsSavePayload(fields, null)
    expect((await save(body)).status).toBe(200)

    const reloaded = await load()
    const byKey = new Map(reloaded.fields.map((f) => [f.key, f]))
    expect(byKey.get('company')?.labels).toMatchObject({ en: 'Your company 77', 'zh-TW': '貴公司' })
    expect([byKey.get('country')?.visibility, byKey.get('name')?.visibility]).toEqual(['hidden', 'required'])

    const page = demoHomePage('en')
    page.content.push({
      type: 'InquiryForm',
      props: {
        id: 'form-under-test',
        _v: 1,
        title: 'Ask us',
        intro: '',
        submitLabel: 'Send',
        consentText: 'I agree',
        successMessage: 'Thanks',
        extraFields: ['company', 'country'],
      },
    })
    const preview = await previewAction(toPuckData(page), 'en')
    expect(preview).toMatchObject({ ok: true })
    const html = preview.ok ? preview.html : ''
    expect(html).toContain('Your company 77')
    expect(html).not.toContain('form-under-test-country')

    // The published site, not only the preview, carries the saved form.
    const db = await browser.getDb()
    const assembled = await assembleMerchantSiteSpecFromDb({ db, session: who.owner, siteId, activeLocale: 'en', activeHomePage: page })
    let published: Record<string, { content: string | Uint8Array }> = {}
    await compileAndCutoverStorefrontRelease({
      target: {
        siteEngine: {
          validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_tenant, label) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input) => {
            published = input.files
            return { storagePrefix: 'releases/r1/' }
          },
        },
      },
      repos: {} as never,
      session: who.owner,
      releaseId: randomUUID(),
      assembled,
      confirmedFacts: new Map(),
    })
    const home = Object.entries(published).find(([, f]) => String(f.content).includes('form-under-test'))
    expect(String(home?.[1].content)).toContain('Your company 77')
    expect(String(home?.[1].content)).not.toContain('form-under-test-country')

    const stale = await save({ ...body, baseUpdatedAt: '2000-01-01T00:00:00.000000Z' })
    expect(stale.status).toBe(409)
    browser.session = who.sales
    expect((await save(body)).status).toBe(403)
    browser.session = who.other
    expect((await save(body)).status).toBe(404)
    browser.session = who.owner
  })
})
