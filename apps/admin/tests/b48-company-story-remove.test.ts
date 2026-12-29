// B3-07: the story section can be taken off again, a deleted company page restored, and each state says what is true.

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { publishReleaseAction } from '@/app/editor/publish-action'
import { addStoryToCompanyPage, readStoryPageState, removeStoryFromCompanyPage, restoreCompanyPage } from '@/server/company-story-page'
import { acquireEditLock, deleteSitePage, duplicateSitePage, releaseEditLock } from '@/server/editor-lifecycle'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'

const STORY = 'We began in a small workshop.\n\nToday our team builds lamps for distributors.'
const FIRST = 'We began in a small workshop.'

describe('the confirmed company story on the site', () => {
  let tdb: TestDb
  let root: string
  let who: { tenantId: string; userId: string }

  // the ledger takes a confirmation only from the signed-in member himself
  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      if (who) await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  const about = async () =>
    (
      await sql<{ id: string; v: number; draft: { locales: { en: { content: unknown[] } } } }>(
        "SELECT id, draft_version AS v, draft_data AS draft FROM page WHERE tenant_id = $1 AND page_type = 'ABOUT'",
        [who.tenantId],
      )
    )[0] as { id: string; v: number; draft: { locales: { en: { content: unknown[] } } } }

  async function files(dir = root): Promise<[string, string][]> {
    const out: [string, string][] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) out.push(...(await files(file)))
      else if (file.endsWith('.html')) out.push([file, await readFile(file, 'utf8')])
    }
    return out
  }
  const publish = async () => {
    await rm(root, { recursive: true, force: true })
    resetDefaultStorefrontPublishBundle()
    const page = await about()
    const site = await one('SELECT id FROM site WHERE tenant_id = $1', [who.tenantId])
    const out = await publishReleaseAction(page.draft.locales.en as never, 'en', { siteId: site, pageId: page.id, expectedDraftVersion: page.v })
    if (!out.ok) return { ok: false as const, out: JSON.stringify(out), en: '', zh: '' }
    const all = await files()
    const en = all.filter(([f]) => f.endsWith('/company/index.html') && !f.includes('/zh-CN/')).map(([, t]) => t)
    const zh = all.filter(([f]) => f.endsWith('/zh-CN/company/index.html')).map(([, t]) => t)
    return { ok: true as const, en: en[0] as string, zh: zh[0] as string, out: '' }
  }
  const story = (text: Record<string, string>, confirmed: boolean, visibility: Record<string, string> = {}) =>
    sql(
      `INSERT INTO company_profile (tenant_id, story, story_confirmed_by, story_confirmed_at, field_visibility)
       VALUES ($1, $2::jsonb, $3, CASE WHEN $3::uuid IS NULL THEN NULL ELSE clock_timestamp() END, $4::jsonb)
       ON CONFLICT (tenant_id) DO UPDATE SET story = EXCLUDED.story, story_confirmed_by = EXCLUDED.story_confirmed_by,
         story_confirmed_at = EXCLUDED.story_confirmed_at, field_visibility = EXCLUDED.field_visibility`,
      [who.tenantId, JSON.stringify(text), confirmed ? who.userId : null, JSON.stringify(visibility)],
    )

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'story-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    vi.stubEnv('ADMIN_SESSION_SECRET', 'test-only-not-a-secret')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('harbor', 'Harbor Lighting Co., Ltd.', '港湾照明', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await one("INSERT INTO user_account (email, display_name) VALUES ('owner@harbor.test', 'Owner') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN'])`, [tenantId])
    who = { tenantId, userId }
    mocks.session.mockResolvedValue(who)
    await generateOnboardingDraft(await mocks.getDb(), who, { builtinThemeId: 'lighting-studio' } as never)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    await rm(root, { recursive: true, force: true })
  }, 60_000)

  const state = async (locale = 'en') => (await readStoryPageState(await mocks.getDb(), who)).locales.find((l) => l.locale === locale)
  const input = async (locale: 'en' | 'zh-CN', extra: { replaceEdited?: boolean } = {}) => ({
    locale,
    expectedDraftVersion: (await about()).v,
    ...extra,
  })
  const add = async (locale: 'en' | 'zh-CN' = 'en', extra: { replaceEdited?: boolean } = {}) =>
    addStoryToCompanyPage(await mocks.getDb(), who, await input(locale, extra))
  const remove = async (locale: 'en' | 'zh-CN' = 'en', extra: { replaceEdited?: boolean } = {}) =>
    removeStoryFromCompanyPage(await mocks.getDb(), who, await input(locale, extra))
  type Doc = { content: { type: string; props: { id: string; content?: { blocks: { children: { text: string }[] }[] } } }[] }
  const doc = async (locale = 'en') => ((await about()).draft.locales as unknown as Record<string, Doc>)[locale] as Doc
  const ids = async (locale = 'en') => (await doc(locale)).content.map((b) => b.props.id)
  const write = async (change: (locales: Record<string, Doc>) => void) => {
    const page = await about()
    const draft = structuredClone(page.draft) as unknown as { locales: Record<string, Doc> }
    change(draft.locales)
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(draft), page.id])
  }
  const sectionOf = (d: Doc | undefined) => d?.content.find((b) => b.props.id.startsWith('company-story'))

  it('a claim added with the story blocks publishing, points to where it is removed, and removing it lets the site publish', async () => {
    const others = await ids()
    await story({ en: 'We are ISO 9001 certified and CE certified.' }, true)
    expect(await add()).toMatchObject({ ok: true })
    const refused = await publish()
    expect(refused.ok).toBe(false)
    expect(JSON.parse(refused.out).fixes).toContain('/content/company')
    await story({ en: 'We are ISO 9001 certified and CE certified.' }, false)
    expect(await state()).toMatchObject({ placement: 'older', edited: false })
    const version = (await about()).v
    expect(await remove()).toMatchObject({ ok: true })
    expect(await ids()).toEqual(others)
    expect((await about()).v).toBe(version + 1)
    expect(await sql("SELECT 1 FROM audit_log WHERE action = 'company_profile.story.remove_from_page'")).not.toEqual([])
    expect((await publish()).ok).toBe(true)
  })

  it('asks before removing a section that was edited, and only members who edit pages may remove', async () => {
    await story({ en: STORY }, true)
    await add()
    await write((l) => {
      const text = sectionOf(l.en)?.props.content?.blocks[0]?.children[0]
      if (text) text.text = 'My own wording.'
    })
    expect(await state()).toMatchObject({ placement: 'edited', edited: true })
    expect(await remove()).toMatchObject({ ok: false, code: 'edited' })
    expect(await sectionOf(await doc())).toBeDefined()
    const viewer = await one("INSERT INTO user_account (email, display_name) VALUES ('viewer@harbor.test', 'V') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [who.tenantId, viewer])
    await expect(removeStoryFromCompanyPage(await mocks.getDb(), { ...who, userId: viewer }, await input('en'))).rejects.toMatchObject({ code: 'forbidden' })
    expect(await remove('en', { replaceEdited: true })).toMatchObject({ ok: true })
    expect(await sectionOf(await doc())).toBeUndefined()
  })

  it('adding and removing mark the translations made from that page as out of date', async () => {
    const page = await about()
    const status = async () =>
      (await sql<{ status: string }>("SELECT status FROM translation_status WHERE page_id = $1 AND locale = 'zh-CN'", [page.id]))[0]?.status
    const fresh = () =>
      sql(
        `INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, source_version_id, status)
         SELECT $1, $2, 'zh-CN', 'en', id, 'UP_TO_DATE' FROM page_version WHERE page_id = $2 ORDER BY version DESC LIMIT 1
         ON CONFLICT (page_id, locale) DO UPDATE SET status = 'UP_TO_DATE'`,
        [who.tenantId, page.id],
      )
    await fresh()
    await add()
    expect(await status()).toBe('STALE')
    await fresh()
    await remove()
    expect(await status()).toBe('STALE')
  })

  it('a translated copy of the section is called that, not withdrawn', async () => {
    await story({ en: STORY }, true)
    await add()
    await write((l) => {
      const source = sectionOf(l.en)
      const zh = l['zh-CN']
      if (!source || !zh) throw new Error('no section')
      const copy = structuredClone(source)
      const text = copy.props.content?.blocks[0]?.children[0]
      if (text) text.text = '我们从一个小作坊起步。'
      zh.content.push(copy)
    })
    expect(await state('zh-CN')).toMatchObject({ placement: 'translated' })
    expect(await remove('zh-CN', { replaceEdited: true })).toMatchObject({ ok: true })
    expect(await sectionOf(await doc('zh-CN'))).toBeUndefined()
    expect(await sectionOf(await doc('en'))).toBeDefined()
  })

  it('says who is editing the page instead of failing', async () => {
    const colleague = await one("INSERT INTO user_account (email, display_name) VALUES ('kim@harbor.test', 'Kim') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')", [who.tenantId, colleague])
    const page = await about()
    const other = { ...who, userId: colleague }
    await acquireEditLock(await mocks.getDb(), other, page.id)
    expect(await remove()).toMatchObject({ ok: false, code: 'locked', holder: 'Kim' })
    await releaseEditLock(await mocks.getDb(), other, page.id)
  })

  it('a deleted company page is restored with its menu link, and takes the story again', async () => {
    const old = (await about()).id
    await deleteSitePage(await mocks.getDb(), who, { pageId: old })
    expect(await state()).toMatchObject({ placement: 'no_page' })
    expect(await restoreCompanyPage(await mocks.getDb(), who)).toMatchObject({ ok: true })
    const page = await about()
    expect(page.id).not.toBe(old)
    const [site] = await sql<{ settings: string }>('SELECT settings::text AS settings FROM site WHERE tenant_id = $1', [who.tenantId])
    expect(site?.settings).not.toContain(old)
    expect(site?.settings).toContain(page.id)
    expect(await add()).toMatchObject({ ok: true })
    const out = await publish()
    expect(out.ok, out.out).toBe(true)
    expect(out.en).toContain(FIRST)
    expect(await restoreCompanyPage(await mocks.getDb(), who)).toMatchObject({ ok: true, pageId: page.id })
  })
  // the edge answers redirects before pages: a rule left from the address would hide the new page
  it('a restored company page takes its address back from redirects, and says so in the audit log', async () => {
    const page = await about()
    await deleteSitePage(await mocks.getDb(), who, { pageId: page.id })
    const site = await one('SELECT id FROM site WHERE tenant_id = $1', [who.tenantId])
    for (const from of ['/company', '/en/company', '/zh-CN/company', '/old-company'])
      await sql("INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source, created_by) VALUES ($1, $2, $3, '/contact', 'MANUAL', $4)", [
        who.tenantId,
        site,
        from,
        who.userId,
      ])
    expect(await restoreCompanyPage(await mocks.getDb(), who)).toMatchObject({ ok: true })
    const left = await sql<{ from_path: string }>('SELECT from_path FROM redirect WHERE tenant_id = $1', [who.tenantId])
    expect(left.map((r) => r.from_path)).toEqual(['/old-company'])
    const audit = await sql<{ path: string }>("SELECT metadata ->> 'from' AS path FROM audit_log WHERE action = 'redirect.removed_for_page' ORDER BY 1")
    expect(audit.map((r) => r.path)).toEqual(['/company', '/en/company', '/zh-CN/company'])
  })

  it('an unbacked claim on a copy of the company page links to where the copy is edited', async () => {
    await story({ en: 'We are ISO 9001 certified.' }, true)
    await add()
    const company = await about()
    const copy = await duplicateSitePage(await mocks.getDb(), who, { sourcePageId: company.id, newRoute: '/company-copy' })
    await story({ en: STORY }, true)
    await add()
    const out = await publish()
    expect(out.ok).toBe(false)
    const fixes = JSON.parse(out.out).fixes as string[]
    expect(fixes).not.toContain('/content/company')
    expect(fixes.some((fix) => fix.startsWith(`/editor?pageId=${copy.pageId}`))).toBe(true)
  })
})
