// ADMIN:/site/pages/live (#120): the list shows the addresses of the release that is live, and says so when there is none.
// Real migrations, the `admin` entry role, the real publish handler and a real static storefront root.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET as getPages } from '@/app/api/merchant/pages/route'
import { POST as postRelease } from '@/app/api/releases/route'
import { normalizePagesWorkspacePayload } from '@/app/site/pages/live/site-pages-live-model'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#120 live page addresses', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  const shops: Record<string, { tenantId: string; userId: string; homeId: string }> = {}

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const inventory = async (slug: string) => {
    mocks.session.mockResolvedValue(shops[slug])
    return normalizePagesWorkspacePayload(await (await getPages()).json(), 'en')
  }

  beforeAll(async () => {
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'live-pages-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('DATABASE_URL', 'fixture-database-connected')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    for (const slug of ['acme', 'other']) {
      const tenantId = await insert(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
      const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT')", [tenantId])
      await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
        `${slug}.sites.neutral-host.test`,
        tenantId,
        siteId,
      ])
      const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', { root: { props: { title: 'Home' } }, content: [] })
      shops[slug] = { tenantId, userId, homeId: pageId }
    }
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    await rm(staticRoot, { recursive: true, force: true })
  })

  it('reports nothing live before publishing, then the published addresses for that workspace only', async () => {
    const before = await inventory('acme')
    expect(before.livePages).toEqual([])
    expect(before.overview.liveVersion).toEqual({ state: 'connected', value: 'unpublished' })
    expect(before.pages.map((p) => p.publishStatus)).toEqual(['draft'])

    const shop = shops.acme
    if (!shop) throw new Error('seed')
    const current = await loadTemplateSnapshot(db, shop)
    await saveSiteTemplate(db, shop, current.siteId, {
      themeId: 'appliance-minimal',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
      baseUpdatedAt: current.updatedAt,
    })

    const res = await postRelease(
      new Request(`${ORIGIN}/api/releases`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' }),
    )
    expect(res.status).toBe(200)

    const after = await inventory('acme')
    expect(after.overview.liveVersion).toEqual({ state: 'connected', value: 1 })
    expect(after.pages.map((p) => p.publishStatus)).toEqual(['published'])
    expect(after.livePages?.map((p) => p.url)).toContain('https://acme.sites.neutral-host.test/')
    expect(after.livePages?.map((p) => p.path)).toEqual(expect.arrayContaining(['/', '/privacy', '/terms']))
    // the releases console publish writes the public files, so those addresses have something to serve
    const files = (await readdir(staticRoot, { recursive: true })).map((f) => f.split(path.sep).join('/'))
    const home = files.find((f) => /releases\/[^/]+\/[^/]+\/index\.html$/.test(f))
    expect(await readFile(path.join(staticRoot, String(home)), 'utf8')).toContain('<html')
    // ...styled with the template chosen on /site/templates
    const styles = await Promise.all(files.filter((f) => f.endsWith('.css')).map((f) => readFile(path.join(staticRoot, f), 'utf8')))
    expect(styles.join('').toLowerCase()).toContain(String(getBuiltinThemeById('appliance-minimal')?.tokens.color.primary).toLowerCase())

    const other = await inventory('other')
    expect(other.livePages).toEqual([])
    expect(other.pages.map((p) => p.publishStatus)).toEqual(['draft'])
  })
})
