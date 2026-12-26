// C5-01 / C5-09: a site set up with three languages keeps the third one when the merchant uses the "Second language"
// form, which only shows one of them. Real migrations, real server action.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { setLanguageAction } from '../src/app/site/languages/actions'
import { loadSiteTranslation } from '../src/server/site-translation'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('redirect'), { url })
  },
}))

let tdb: TestDb

async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}
const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

async function trilingualSite(slug: string, role = 'OWNER', locales = ['en', 'zh-CN', 'zh-TW']) {
  const tenantId = await id(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'Lumen Export Co Ltd', '流明出口', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${slug}@example.test`, 'Member'])
  await sql('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [tenantId, userId, role, 'ACTIVE'])
  await sql('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, $3::text[])', [tenantId, locales[0], locales])
  return { tenantId, userId }
}
const localesOf = async (tenantId: string) => (await sql<{ locales: string[] }>('SELECT locales FROM site WHERE tenant_id = $1', [tenantId]))[0]?.locales

/** Press "Apply" with this choice in the form; returns the address the merchant lands on. */
async function apply(session: { tenantId: string; userId: string }, locale: string): Promise<string> {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  form.set('locale', locale)
  return setLanguageAction(form).then(
    () => '',
    (e: { url?: string }) => decodeURIComponent(e.url ?? String(e)),
  )
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('second language form on a three-language site', () => {
  it('changes nothing when Apply is pressed on the language already shown, however often', async () => {
    const owner = await trilingualSite('three-same')
    const shown = (await loadSiteTranslation(await mocks.getDb(), owner))?.secondLocale
    expect(shown).toBe('zh-CN')
    for (let i = 0; i < 2; i++) {
      expect(await apply(owner, String(shown))).toContain('done=language')
      expect(await localesOf(owner.tenantId)).toEqual(['en', 'zh-CN', 'zh-TW'])
    }
  })

  it('replaces only the language shown in the form', async () => {
    const owner = await trilingualSite('three-swap')
    const other = await trilingualSite('three-other')
    expect(await apply(owner, 'ar')).toContain('done=language')
    expect(await localesOf(owner.tenantId)).toEqual(['en', 'ar', 'zh-TW'])
    expect(await localesOf(other.tenantId)).toEqual(['en', 'zh-CN', 'zh-TW'])
  })

  it.each([
    { slug: 'three-pick-tw', locales: ['en', 'zh-CN', 'zh-TW'], shown: 'zh-CN' },
    { slug: 'three-pick-ar', locales: ['en', 'ar', 'zh-TW'], shown: 'ar' },
    { slug: 'three-pick-zh', locales: ['zh-CN', 'en', 'zh-TW'], shown: 'en' },
  ])('choosing zh-TW, already on the site ($locales), shows it and drops no language', async ({ slug, locales, shown }) => {
    const owner = await trilingualSite(slug, 'OWNER', locales)
    const other = await trilingualSite(`${slug}-other`, 'OWNER', locales)
    const form = async () => loadSiteTranslation(await mocks.getDb(), owner)
    expect((await form())?.secondLocale).toBe(shown)
    for (let i = 0; i < 2; i++) {
      expect(await apply(owner, 'zh-TW')).toContain('done=language')
      expect([...((await localesOf(owner.tenantId)) ?? [])].sort()).toEqual([...locales].sort())
      expect(await form()).toMatchObject({ defaultLocale: locales[0], secondLocale: 'zh-TW' })
    }
    expect(await localesOf(other.tenantId)).toEqual(locales)
  })

  it('a new language chosen after that still replaces the shown one', async () => {
    const owner = await trilingualSite('three-then-new')
    await apply(owner, 'zh-TW')
    expect(await apply(owner, 'ar')).toContain('done=language')
    expect([...((await localesOf(owner.tenantId)) ?? [])].sort()).toEqual(['ar', 'en', 'zh-CN'])
    expect((await loadSiteTranslation(await mocks.getDb(), owner))?.secondLocale).toBe('ar')
  })

  it('refuses a member who may not edit pages', async () => {
    const viewer = await trilingualSite('three-viewer', 'VIEWER')
    expect(await apply(viewer, 'ar')).toContain('error=')
    expect(await localesOf(viewer.tenantId)).toEqual(['en', 'zh-CN', 'zh-TW'])
  })
})
