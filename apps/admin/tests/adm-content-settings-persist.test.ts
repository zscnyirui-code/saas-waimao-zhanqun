// Page items #13 /content/brand and #108 /settings/profile-brand: the writes the pages call persist through real
// migrations on the `admin` database entry, respect roles and leave other tenants alone.
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { POST as saveArchive } from '@/app/api/company/brand/fonts/route'
import { PATCH as saveBrand } from '@/app/api/company/profile/route'
import { POST as saveQuietHours } from '@/app/api/notifications/quiet-hours/route'
import { proxy } from '@/proxy'
import { loadCompanyProfileForms } from '@/server/company-profile-settings'

const ORIGIN = 'https://admin.neutral-host.test'

const profileBody = (revision: string | null | undefined) => ({
  locale: 'en',
  profile: {
    legalName: 'Acme Lighting Co',
    displayName: 'Acme',
    companyStory: 'We make lamps.',
    contactPhone: '+86 574-8899 7766',
    contactEmail: 'Export@neutral-host.test',
    factoryAddress: '1 Factory Lane',
    primaryColor: '#0b4f8a',
    onPrimaryColor: '#ffffff',
    fonts: { heading: 'manrope', body: 'inter' },
  },
  visibility: { contactPhone: 'private', contactEmail: 'public', factoryAddress: 'public' },
  expectedStoryRevision: revision,
})

describe('content pages persist what the merchant saves', () => {
  let tdb: TestDb
  let id: (text: string, params: unknown[]) => Promise<string>
  const who = {} as Record<'owner' | 'sales' | 'other', { tenantId: string; userId: string }>
  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const request = (method: string, body: unknown) =>
    new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const stored = async (member = who.owner) => loadCompanyProfileForms(await browser.getDb(), member)

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    id = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''
    for (const [name, slug, role] of [
      ['owner', 'acme', 'OWNER'],
      ['other', 'globex', 'OWNER'],
    ] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@neutral-host.test`])
      await sql('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [tenantId, userId, role, 'ACTIVE'])
      await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
      who[name] = { tenantId, userId }
    }
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', ['sales@neutral-host.test'])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [who.owner.tenantId, userId])
    who.sales = { tenantId: who.owner.tenantId, userId }
    browser.session = who.owner
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('brand profile: contacts, visibility, story draft, colors and fonts are stored; a confirmed story loses its confirmation', async () => {
    await sql(`UPDATE company_profile SET story = '{"en":"Old"}', story_confirmed_by = $2, story_confirmed_at = now() WHERE tenant_id = $1`, [
      who.owner.tenantId,
      who.owner.userId,
    ])
    const revision = (await sql<{ r: string }>('SELECT story_revision AS r FROM company_profile WHERE tenant_id = $1', [who.owner.tenantId]))[0]?.r
    const body = profileBody(revision)
    const response = await saveBrand(request('PATCH', body))
    expect([response.status, (await response.json()).status]).toEqual([200, 'brand_saved'])
    const view = await stored()
    expect(view?.brand).toMatchObject({
      displayName: 'Acme',
      contactPhone: '+8657488997766',
      contactEmail: 'export@neutral-host.test',
      factoryAddress: '1 Factory Lane',
      primaryColor: '#0b4f8a',
      headingFont: 'manrope',
    })
    expect(view?.visibility).toEqual({ contactPhone: 'private', contactEmail: 'public', factoryAddress: 'public' })
    expect(await sql(`SELECT story, story_confirmed_at FROM company_profile WHERE tenant_id = $1`, [who.owner.tenantId])).toEqual([
      { story: { en: 'We make lamps.' }, story_confirmed_at: null },
    ])
    expect((await saveBrand(request('PATCH', { ...body, profile: { ...body.profile, companyStory: 'Stale edit' } }))).status).toBe(409)
    expect((await saveBrand(request('PATCH', { ...body, profile: { ...body.profile, contactPhone: '12' } }))).status).toBe(400)
    // Typed story without a baseline is refused, never reported as saved; a renamed company replaces every copy.
    expect((await saveBrand(request('PATCH', { ...profileBody(null), profile: { ...body.profile, companyStory: 'Blind edit' } }))).status).toBe(409)
    await sql(`UPDATE company_profile SET legal_names = '{"zh-CN":"Old Co","en":"Old Co"}' WHERE tenant_id = $1`, [who.owner.tenantId])
    const renamed = { ...profileBody(null), profile: { ...body.profile, companyStory: '', legalName: 'New Co' } }
    expect((await saveBrand(request('PATCH', renamed))).status).toBe(200)
    expect(await sql(`SELECT legal_names, story FROM company_profile WHERE tenant_id = $1`, [who.owner.tenantId])).toEqual([
      { legal_names: { 'zh-CN': 'New Co', en: 'New Co' }, story: { en: 'We make lamps.' } },
    ])
    expect((await stored(who.other))?.brand.displayName).toBe('')
  })

  it('brand archive: colors, fonts and banned terms survive a reload; a font file upload is not claimed', async () => {
    const colors = { primaryColor: '#0b4f8a', onPrimaryColor: '#ffffff', backgroundColor: '#ffffff', textColor: '#111111' }
    const body = { colors, bannedTerms: ['cheapest', '最低价'], fonts: { heading: 'inter', body: 'system' }, uploadedFonts: [] }
    expect((await saveArchive(request('POST', body))).status).toBe(200)
    expect((await stored())?.archive).toMatchObject({ backgroundColor: '#ffffff', textColor: '#111111', bannedTerms: ['cheapest', '最低价'] })
    expect((await stored(who.other))?.archive.bannedTerms).toEqual([])
    expect((await saveArchive(request('POST', { action: 'upload_woff2', fileName: 'a.woff2' }))).status).toBe(501)
  })

  it('SALES cannot write either form', async () => {
    browser.session = who.sales
    const card = (await stored(who.owner))?.archive
    const colors = { primaryColor: '#111111', onPrimaryColor: '#ffffff', backgroundColor: '#ffffff', textColor: '#111111' }
    expect((await saveArchive(request('POST', { colors, bannedTerms: [], fonts: { heading: 'inter', body: 'inter' }, uploadedFonts: [] }))).status).toBe(403)
    expect((await saveBrand(request('PATCH', profileBody(null)))).status).toBe(403)
    browser.session = who.owner
    expect((await stored())?.archive).toEqual(card)
  })

  it('quiet hours save stores this member time zone only', async () => {
    const zone = async (userId: string) => (await sql<{ z: string }>('SELECT time_zone AS z FROM user_account WHERE id = $1', [userId]))[0]?.z
    expect((await saveQuietHours(request('POST', { startHour: 22, endHour: 7, timeZone: 'Asia/Tokyo' }))).status).toBe(200)
    expect(await zone(who.owner.userId)).toBe('Asia/Tokyo')
    expect(await zone(who.other.userId)).not.toBe('Asia/Tokyo')
  })

  it('PATCH /api/company/profile reaches the brand profile route', async () => {
    const patched = await proxy(new NextRequest(`${ORIGIN}/api/company/profile`, { method: 'PATCH' }))
    expect(patched.headers.get('x-middleware-rewrite')).toBeNull()
    expect(typeof saveBrand).toBe('function')
    const put = await proxy(new NextRequest(`${ORIGIN}/api/company/profile`, { method: 'PUT' }))
    expect(put.headers.get('x-middleware-rewrite')).toBeNull()
  })
})
