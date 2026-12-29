// B3-07: the confirmed company story goes into the company page draft as an ordinary text section the merchant adds.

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
import { addStoryToCompanyPage, readStoryPageState } from '@/server/company-story-page'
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
    if (!out.ok) return { ok: false as const, out: JSON.stringify(out) }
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
  const add = async (locale: 'en' | 'zh-CN' = 'en', extra: { replaceEdited?: boolean; expectedDraftVersion?: number } = {}) =>
    addStoryToCompanyPage(await mocks.getDb(), who, { locale, expectedDraftVersion: (await state(locale))?.draftVersion ?? 0, ...extra })
  const blocks = async () =>
    (await about()).draft.locales.en.content as { type: string; props: { id: string; content?: { blocks: { children: { text: string }[] }[] } } }[]
  const section = async () => (await blocks()).filter((b) => b.props.id.startsWith('company-story'))
  const texts = async () => (await section()).flatMap((b) => b.props.content?.blocks.map((p) => p.children.map((c) => c.text).join('')) ?? [])
  const rewrite = async (change: (list: Awaited<ReturnType<typeof blocks>>) => void) => {
    const page = await about()
    const draft = structuredClone(page.draft)
    change(draft.locales.en.content as never)
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(draft), page.id])
  }

  it('offers nothing and adds nothing until the story is confirmed and not private', async () => {
    await story({ en: STORY }, false)
    expect(await state()).toBeUndefined()
    expect(await add()).toMatchObject({ ok: false, code: 'not_confirmed' })
    await story({ en: STORY }, true, { companyStory: 'private' })
    expect(await add()).toMatchObject({ ok: false, code: 'not_confirmed' })
    expect(await section()).toEqual([])
  })

  it('publishing never adds the story by itself', async () => {
    await story({ en: STORY }, true)
    const site = await publish()
    expect(site.ok && site.en).not.toContain(FIRST)
  })

  it('writes the section into the draft of that language once, with an audit entry, and publishing shows it', async () => {
    await story({ en: STORY }, true)
    expect(await state()).toMatchObject({ placement: 'add' })
    expect(await state('zh-CN')).toBeUndefined()
    const before = (await about()).v
    expect(await add()).toMatchObject({ ok: true, pageId: (await about()).id })
    expect((await about()).v).toBe(before + 1)
    expect(await texts()).toEqual(STORY.split('\n\n'))
    expect(await state()).toMatchObject({ placement: 'current' })
    expect(await add()).toMatchObject({ ok: true })
    expect((await section()).length).toBe(1)
    expect(await sql("SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'company_profile.story.add_to_page'", [who.tenantId])).not.toEqual([])
    const site = await publish()
    expect(site.ok && site.en).toContain(`<p>${FIRST}</p>`)
    expect(site.ok && site.zh).not.toContain(FIRST)
  })

  it('updates the section for a changed story and keeps the page as it is when the story is withdrawn', async () => {
    await story({ en: 'A newer story.' }, true)
    expect(await state()).toMatchObject({ placement: 'update' })
    await story({ en: 'A newer story.' }, false)
    expect(await state()).toMatchObject({ placement: 'older' })
    expect(await texts()).toEqual(STORY.split('\n\n'))
    await story({ en: 'A newer story.' }, true)
    expect(await add()).toMatchObject({ ok: true })
    expect(await texts()).toEqual(['A newer story.'])
  })

  it('never overwrites a section the merchant edited without being told to', async () => {
    await rewrite((list) => {
      const own = list.find((b) => b.props.id.startsWith('company-story'))?.props.content?.blocks[0]?.children[0]
      if (own) own.text = 'My own wording.'
    })
    await story({ en: STORY }, true)
    expect(await state()).toMatchObject({ placement: 'edited' })
    expect(await add()).toMatchObject({ ok: false, code: 'edited' })
    expect(await texts()).toEqual(['My own wording.'])
    expect(await add('en', { replaceEdited: true })).toMatchObject({ ok: true })
    expect(await texts()).toEqual(STORY.split('\n\n'))
  })

  it('says which page rule the story breaks, or that the draft moved, and changes nothing', async () => {
    for (const [text, code] of [
      ['See <b>us</b>', 'tags'],
      ['Turned \u202e around', 'control_characters'],
      ['x'.repeat(4001), 'too_long'],
    ] as const) {
      await story({ en: text }, true)
      expect(await add()).toMatchObject({ ok: false, code })
    }
    await story({ en: 'Another story.' }, true)
    expect(await add('en', { expectedDraftVersion: 1 })).toMatchObject({ ok: false, code: 'conflict' })
    expect(await add('zh-CN')).toMatchObject({ ok: false, code: 'not_confirmed' })
    expect(await texts()).toEqual(STORY.split('\n\n'))
  })

  it('a certification claim without a certificate is refused at publish like any other text', async () => {
    await story({ en: 'We are ISO 9001 certified and CE certified.' }, true)
    expect(await add()).toMatchObject({ ok: true })
    const site = await publish()
    expect(site.ok, site.out).toBe(false)
    expect(site.out).toMatch(/ISO|certif/i)
  })

  it('is for members who may edit pages, of their own workspace only', async () => {
    await story({ en: STORY }, true)
    const owner = who
    const viewer = await one("INSERT INTO user_account (email, display_name) VALUES ('viewer@harbor.test', 'V') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [owner.tenantId, viewer])
    const before = await texts()
    const input = { locale: 'en' as const, expectedDraftVersion: (await about()).v }
    await expect(addStoryToCompanyPage(await mocks.getDb(), { tenantId: owner.tenantId, userId: viewer }, input)).rejects.toMatchObject({ code: 'forbidden' })

    const other = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('other', 'Other Co', 'Other Co', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const stranger = await one("INSERT INTO user_account (email, display_name) VALUES ('o@other.test', 'O') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [other, stranger])
    expect(await addStoryToCompanyPage(await mocks.getDb(), { tenantId: other, userId: stranger }, input)).toMatchObject({ ok: false })
    expect((await readStoryPageState(await mocks.getDb(), { tenantId: other, userId: stranger })).locales).toEqual([])
    expect(await texts()).toEqual(before)
  })

  it('says so when there is no company page', async () => {
    await sql('DELETE FROM page_version WHERE tenant_id = $1', [who.tenantId]).catch(() => {})
    await sql("UPDATE page SET page_type = 'CUSTOM', route = '/about-old' WHERE tenant_id = $1 AND page_type = 'ABOUT'", [who.tenantId])
    expect(await state()).toMatchObject({ placement: 'no_page' })
    expect(await addStoryToCompanyPage(await mocks.getDb(), who, { locale: 'en', expectedDraftVersion: 1 })).toMatchObject({ ok: false, code: 'no_page' })
  })
})
