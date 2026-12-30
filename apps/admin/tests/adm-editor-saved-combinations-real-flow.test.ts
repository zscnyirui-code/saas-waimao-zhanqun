// Saved combinations of blocks: stored with the site, so a second page, another member and a published version all see
// what they should, and nobody else's site can be read or written. Real database and Server Actions.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishReleaseAction } from '../src/app/editor/actions'
import { deleteCombinationAction, listCombinationsAction, saveCombinationAction } from '../src/app/editor/saved-combinations-action'
import { completeEmailLogin, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { createHomeDraft } from '../src/server/pages'
import { currentSession } from '../src/server/session'
import { loadSiteTheme, saveThemeOverrides } from '../src/server/site-theme'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const FORM = {
  type: 'InquiryForm',
  props: { id: 'inq-1', title: 'Ask us', extraFields: ['company'], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' },
}
const HERO = { type: 'Hero', props: { id: 'hero-1', headline: 'Lamps made to order', align: 'start', media: { kind: 'none' } } }
const HOME = { root: { props: { title: 'Home' } }, content: [HERO, FORM] } as unknown as PageData

let fixture: TestDb
let db: Db
let session: { tenantId: string; userId: string }
let siteId: string
let pageId: string
let otherSiteId: string

const platform = <T>(work: (query: (sql: string, params?: unknown[]) => Promise<{ rows: T[] }>) => Promise<{ rows: T[] }>) =>
  fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return work((sql, params) => tx.query<T & Record<string, unknown>>(sql, params) as Promise<{ rows: T[] }>)
  })
const settings = async () =>
  (await platform<{ settings: Record<string, unknown> | null }>((q) => q('SELECT settings FROM site WHERE id = $1', [siteId]))).rows[0]?.settings
const setRole = (role: string) =>
  platform((q) => q('UPDATE membership SET role = $1 WHERE tenant_id = $2 AND user_id = $3', [role, session.tenantId, session.userId]))
const list = async () => {
  const result = await listCombinationsAction(siteId)
  if (!result.ok) throw new Error(result.reason)
  return result.combinations
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  const challenge = await startEmailLogin('combinations@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  jar.set(SESSION_COOKIE, signed?.token ?? '')
  const current = await currentSession()
  if (!current) throw new Error('no session')
  session = { tenantId: current.tenantId, userId: current.userId }
  siteId = randomUUID()
  otherSiteId = randomUUID()
  const otherTenant = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug, site] of [
      [session.tenantId, 'combinations', siteId],
      [otherTenant, 'combinations-other', otherSiteId],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Lamp Ltd', '灯具厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await tx.query(`INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [site, tenant])
    }
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'combinations@example.test', 'Owner')`, [session.userId])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [session.tenantId, session.userId])
  })
  pageId = (await createHomeDraft(db, session, siteId, 'en', HOME)).pageId
}, 120_000)
beforeEach(async () => {
  await setRole('OWNER')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await fixture?.close()
})

it('saves blocks on a site that has no settings yet, without changing the theme it is shown in', async () => {
  const shown = (await import('../src/server/site-template-switch')).storedTheme(null, 'lighting').themeId
  expect(await settings()).toBeNull()
  expect(await list()).toEqual([])
  expect(await saveCombinationAction(siteId, { name: '  Intro and form ', blocks: [HERO, FORM] })).toMatchObject({ ok: true })
  expect(await list()).toEqual([{ id: expect.any(String), name: 'Intro and form', blocks: [HERO, FORM] }])
  expect(await settings()).toMatchObject({ theme: { id: shown }, locales: ['en'] })
  expect(await loadSiteTheme(db, session, siteId)).toMatchObject({ ok: true, themeId: shown })
})

it('keeps them through a publish, and shows visitors nothing of them', async () => {
  const saved = await list()
  const published = await publishReleaseAction(HOME, 'en', { siteId, pageId, expectedDraftVersion: 1 })
  expect(published).toMatchObject({ ok: true })
  expect(await list()).toEqual(saved)
  const spec = await platform<{ pages: string }>((q) =>
    q(
      `SELECT v.spec -> 'pages' AS pages FROM site s JOIN site_release r ON r.id = s.current_release_id JOIN site_spec_version v ON v.id = r.spec_version_id WHERE s.id = $1`,
      [siteId],
    ),
  )
  expect(JSON.stringify(spec.rows[0]?.pages)).toContain('Lamps made to order')
  expect(JSON.stringify(spec.rows[0]?.pages)).not.toContain('Intro and form')
})

it('refuses blocks a page could not hold, and says when there is no room', async () => {
  const before = await list()
  expect(await saveCombinationAction(siteId, { name: 'Broken', blocks: [{ type: 'Hero', props: { id: 'x' } }] })).toEqual({ ok: false, reason: 'invalid' })
  expect(await saveCombinationAction(siteId, { name: '   ', blocks: [HERO] })).toEqual({ ok: false, reason: 'invalid' })
  expect(await saveCombinationAction(siteId, { name: 'Nothing', blocks: [] })).toEqual({ ok: false, reason: 'invalid' })
  for (let n = before.length; n < 30; n += 1) expect(await saveCombinationAction(siteId, { name: `No. ${n}`, blocks: [HERO] })).toMatchObject({ ok: true })
  expect(await saveCombinationAction(siteId, { name: 'One too many', blocks: [HERO] })).toEqual({ ok: false, reason: 'full' })
  expect(await list()).toHaveLength(30)
  for (const extra of (await list()).slice(before.length)) await deleteCombinationAction(siteId, extra.id)
  expect(await list()).toEqual(before)
})

it('lets a role that only looks at pages read the list but not change it, and reaches no other site', async () => {
  const [first] = await list()
  await setRole('VIEWER')
  expect(await saveCombinationAction(siteId, { name: 'Mine', blocks: [HERO] })).toEqual({ ok: false, reason: 'forbidden' })
  expect(await deleteCombinationAction(siteId, first?.id)).toEqual({ ok: false, reason: 'forbidden' })
  expect(await list()).toEqual([first])
  await setRole('FINANCE')
  expect(await listCombinationsAction(siteId)).toEqual({ ok: false, reason: 'forbidden' })
  await setRole('OWNER')
  for (const result of [
    await listCombinationsAction(otherSiteId),
    await saveCombinationAction(otherSiteId, { name: 'Mine', blocks: [HERO] }),
    await listCombinationsAction('not a site'),
  ])
    expect(result.ok).toBe(false)
})

it('deletes one and leaves the rest', async () => {
  await saveCombinationAction(siteId, { name: 'Only the form', blocks: [FORM] })
  const [intro, form] = await list()
  expect(await deleteCombinationAction(siteId, intro?.id)).toMatchObject({ ok: true, combinations: [form] })
  expect(await list()).toEqual([form])
})

it('hands over the stamp the theme is saved with next, and an older one is still refused', async () => {
  const read = await loadSiteTheme(db, session, siteId)
  if (!read.ok) throw new Error('no theme')
  const saved = await saveCombinationAction(siteId, { name: 'Another', blocks: [HERO] })
  if (!saved.ok || !saved.revision) throw new Error('not saved')
  expect(saved.revision.from).toBe(read.updatedAt)
  const overrides = { color: { primary: '#145339' } }
  expect(await saveThemeOverrides(db, session, { siteId, overrides, baseUpdatedAt: read.updatedAt })).toMatchObject({ ok: false, conflict: true })
  expect(await saveThemeOverrides(db, session, { siteId, overrides, baseUpdatedAt: saved.revision.to })).toMatchObject({ ok: true })
  expect((await list()).map((item) => item.name)).toContain('Another')
})
