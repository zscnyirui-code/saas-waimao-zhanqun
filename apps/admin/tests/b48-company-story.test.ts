// B3-07: the story the merchant confirmed is on the company page of the site, in preview and publish alike.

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
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { createPreviewLink, openPreview } from '@/server/site-preview-links'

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
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true })
    const all = await files()
    const en = all.filter(([f]) => f.endsWith('/company/index.html') && !f.includes('/zh-CN/')).map(([, t]) => t)
    const zh = all.filter(([f]) => f.endsWith('/zh-CN/company/index.html')).map(([, t]) => t)
    expect(en.length).toBe(1)
    expect(zh.length).toBe(1)
    return { en: en[0] as string, zh: zh[0] as string, all }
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

  it('is not shown until confirmed, nor when kept private', async () => {
    await story({ en: STORY }, false)
    expect((await publish()).en).not.toContain(FIRST)
    await story({ en: STORY }, true, { companyStory: 'private' })
    expect((await publish()).en).not.toContain(FIRST)
  })

  it('appears on the company page in the languages that have it, in publish and preview', async () => {
    await story({ en: STORY }, true)
    const site = await publish()
    expect(site.en).toContain(`<p>${FIRST}</p>`)
    expect(site.en).toContain('<p>Today our team builds lamps for distributors.</p>')
    expect(site.zh).not.toContain(FIRST)
    expect(site.all.filter(([, t]) => t.includes(FIRST)).length).toBe(1)

    const siteId = await one('SELECT id FROM site WHERE tenant_id = $1', [who.tenantId])
    const link = await createPreviewLink(await mocks.getDb(), who, siteId, { scope: 'draft', hours: 24, note: null }, 'https://admin.neutral-host.test')
    const preview = await openPreview(await mocks.getDb(), link.url.split('/').filter(Boolean).at(-1) ?? '')
    expect(String((await preview?.file('company/index.html'))?.content)).toContain(FIRST)

    // the draft itself is not written
    expect(JSON.stringify((await about()).draft)).not.toContain(FIRST)
  })

  it('is not added again where the merchant already wrote it into the page', async () => {
    const page = await about()
    const draft = structuredClone(page.draft)
    draft.locales.en.content.push({
      type: 'RichText',
      props: { id: 'own-story', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: FIRST }] }] } },
    })
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(draft), page.id])
    expect((await publish()).en.split(FIRST).length).toBe(2)
  })
})
