// ADMIN:/site/releases (#122, #123): publish and rollback from the console change the files buyers are served.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { POST as postRollback } from '@/app/api/releases/[releaseId]/rollback/route'
import { POST as postRelease } from '@/app/api/releases/route'
import { POST as postSiteRollback } from '@/app/api/site/releases/[releaseId]/rollback/route'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
const OLD_TITLE = 'First Version'
const OLD_DESCRIPTION = 'First description'

interface Shop {
  readonly tenantId: string
  readonly userId: string
  readonly siteId: string
  readonly slug: string
  readonly homeId: string
  readonly factId: string
}
const pageBody = (factId: string, title = OLD_TITLE): PageData => ({
  root: { props: { title, description: OLD_DESCRIPTION } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Factory direct valves', subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    { type: 'FactoryStats', props: { id: 'stats-1', _v: 1, title: 'Factory Scale', items: [{ label: 'Team', value: { $fact: factId } }] } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send RFQ',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

describe('console publish and rollback reach the public site', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (shop: Shop) => mocks.session.mockResolvedValue({ tenantId: shop.tenantId, userId: shop.userId })

  async function openShop(slug: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'], 'DRAFT')", [
      tenantId,
    ])
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      `${slug}.sites.neutral-host.test`,
      tenantId,
      siteId,
    ])
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId,
      userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 210 },
    })
    const factId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId: draft.id })).confirmed.id
    const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', pageBody(factId))
    return { slug, tenantId, userId, siteId, homeId: pageId, factId }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'release-console-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-release-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  const post = (route: string, payload: unknown) =>
    new Request(`${ORIGIN}${route}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const publish = () => postRelease(post('/api/releases', { locale: 'en' }))
  const rollback = (releaseId: string) => postRollback(post(`/api/releases/${releaseId}/rollback`, {}), { params: Promise.resolve({ releaseId }) })
  const released = async (res: Response) => {
    expect(res.status).toBe(200)
    return ((await res.json()) as { release: { id: string; status: string } }).release
  }
  const liveId = async (shop: Shop) =>
    (await sql<{ id: string }>('SELECT current_release_id::text AS id FROM site WHERE tenant_id = $1::uuid', [shop.tenantId]))[0]?.id
  /** The <title> a buyer gets: through the edge route file, as the storefront server reads it. */
  async function served(shop: Shop): Promise<string> {
    const route = JSON.parse(await readFile(path.join(staticRoot, 'routes', `${shop.slug}.sites.neutral-host.test.json`), 'utf8')) as {
      storagePrefix: string
    }
    const html = await readFile(path.join(staticRoot, 'objects', route.storagePrefix, 'index.html'), 'utf8')
    return /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''
  }
  async function servedRedirects(shop: Shop): Promise<unknown> {
    const route = JSON.parse(await readFile(path.join(staticRoot, 'routes', `${shop.slug}.sites.neutral-host.test.json`), 'utf8')) as {
      releaseId: string
    }
    const manifest = await readFile(path.join(staticRoot, 'releases', shop.tenantId, `${route.releaseId}.manifest.json`), 'utf8').catch(() => '{}')
    return (JSON.parse(manifest) as { redirectMap?: unknown }).redirectMap
  }
  const retitle = (shop: Shop, title: string) =>
    sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,root,props,title}', to_jsonb($2::text)), draft_version = draft_version + 1 WHERE id = $1::uuid`,
      [shop.homeId, title],
    )

  it('publish and rollback change what buyers are served; other workspaces and sales members cannot', async () => {
    const b = await openShop('rel-other')
    signIn(b)
    const bRelease = await released(await publish())

    const a = await openShop('rel-shop')
    signIn(a)
    await sql(
      "INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source, created_by) VALUES ($1::uuid, $2::uuid, '/old-catalog', '/', 'MANUAL', $3::uuid)",
      [a.tenantId, a.siteId, a.userId],
    )
    const v1 = await released(await publish())
    // the storefront server reads redirects from the release manifest
    expect(await servedRedirects(a)).toEqual({ '/old-catalog': '/' })
    expect(await served(a)).toContain('First Version')

    await retitle(a, 'Second Version')
    const v2 = await released(await publish())
    expect(await served(a)).toContain('Second Version')

    const back = await released(await rollback(v1.id))
    expect(back.status).toBe('LIVE')
    expect(await liveId(a)).toBe(back.id)
    expect(await served(a)).toContain('First Version')

    // another workspace cannot roll this one back, and was not touched
    signIn(b)
    expect((await rollback(v2.id)).status).toBe(404)
    expect(await liveId(b)).toBe(bRelease.id)
    expect(await served(b)).toContain('First Version')

    const sales = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', ['sales@rel-shop.test', 'Sales'])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'SALES', 'ACTIVE')", [a.tenantId, sales])
    mocks.session.mockResolvedValue({ tenantId: a.tenantId, userId: sales })
    expect((await publish()).status).toBe(403)
    expect((await rollback(v2.id)).status).toBe(403)
    expect(await liveId(a)).toBe(back.id)
    expect(await served(a)).toContain('First Version')

    // the storefront cannot be written: nothing is recorded as live
    signIn(a)
    await retitle(a, 'Never Served')
    const blocked = `${staticRoot}-blocked`
    await writeFile(blocked, 'not a directory')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', blocked)
    resetDefaultStorefrontPublishBundle()
    expect((await publish()).ok).toBe(false)
    expect((await rollback(v2.id)).ok).toBe(false)
    expect(await liveId(a)).toBe(back.id)
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()
    await rm(blocked, { force: true })
    expect(await served(a)).toContain('First Version')
  }, 180_000)

  const releases = async (shop: Shop) =>
    (await sql<{ n: number }>('SELECT count(*)::int AS n FROM site_release WHERE tenant_id = $1::uuid', [shop.tenantId]))[0]?.n

  it('without a storefront to write to, neither publish nor rollback records a live release', async () => {
    const c = await openShop('rel-no-target')
    signIn(c)
    const v1 = await released(await publish())
    await retitle(c, 'Second Version')
    const v2 = await released(await publish())
    const before = await releases(c)
    vi.stubEnv('STOREFRONT_PUBLISH_TARGET_DISABLED', '1')
    resetDefaultStorefrontPublishBundle()
    try {
      expect((await publish()).ok).toBe(false)
      expect((await rollback(v1.id)).ok).toBe(false)
    } finally {
      vi.stubEnv('STOREFRONT_PUBLISH_TARGET_DISABLED', '')
      resetDefaultStorefrontPublishBundle()
    }
    expect(await liveId(c)).toBe(v2.id)
    expect(await releases(c)).toBe(before)
  }, 180_000)

  it('a commit that fails after the route switched puts the public site back', async () => {
    const d = await openShop('rel-commit')
    signIn(d)
    const v1 = await released(await publish())
    await retitle(d, 'Second Version')
    const v2 = await released(await publish())
    await retitle(d, 'Never Committed')
    await tdb.admin.transaction(async (tx) => {
      await tx.query("CREATE FUNCTION test_refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'commit refused'; END $$")
      await tx.query(
        'CREATE CONSTRAINT TRIGGER test_refuse_commit AFTER UPDATE ON site DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_refuse_commit()',
      )
    })
    try {
      expect((await publish()).ok).toBe(false)
      expect(await served(d)).toContain('Second Version')
      expect((await rollback(v1.id)).ok).toBe(false)
      expect(await served(d)).toContain('Second Version')
      expect(await liveId(d)).toBe(v2.id)
    } finally {
      await tdb.admin.transaction(async (tx) => {
        await tx.query('DROP TRIGGER test_refuse_commit ON site')
        await tx.query('DROP FUNCTION test_refuse_commit()')
      })
    }
  }, 180_000)

  it('a console release records where its files are, so the site rollback endpoint works on it', async () => {
    const e = await openShop('rel-prefix')
    signIn(e)
    const v1 = await released(await publish())
    await retitle(e, 'Second Version')
    await released(await publish())
    const stored = await sql<{ storage_prefix: string }>('SELECT storage_prefix FROM site_release WHERE id = $1::uuid', [v1.id])
    expect(stored[0]?.storage_prefix).toBe(`releases/${e.tenantId}/${v1.id}/`)
    const siteRollback = () => postSiteRollback(post(`/api/site/releases/${v1.id}/rollback`, {}), { params: Promise.resolve({ releaseId: v1.id }) })
    const sales = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', ['sales@rel-prefix.test', 'Sales'])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'SALES', 'ACTIVE')", [e.tenantId, sales])
    mocks.session.mockResolvedValue({ tenantId: e.tenantId, userId: sales })
    expect((await siteRollback()).status).toBe(403)
    const other = await openShop('rel-prefix-other')
    signIn(other)
    expect((await siteRollback()).status).toBe(404)
    signIn(e)
    expect((await siteRollback()).status).toBe(200)
    expect(await served(e)).toContain('First Version')
  }, 180_000)
})
