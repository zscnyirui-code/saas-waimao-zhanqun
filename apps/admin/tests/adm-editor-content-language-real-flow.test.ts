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
import { createHomeDraft } from '../src/server/pages'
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

async function merchant() {
  const challenge = await startEmailLogin('content-language@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  jar.set(SESSION_COOKIE, signed?.token ?? '')
  const session = await currentSession()
  if (!session) throw new Error('no session')
  const { tenantId, userId } = session
  const siteId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'content-language', 'Language Ltd', '语言厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId],
    )
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Owner')`, [userId, `${userId}@example.test`])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await tx.query(`INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'])`, [siteId, tenantId])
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
