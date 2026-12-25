// Page item #126 /site/theme: colours, fonts and logo are stored, and the next publish puts them on the public site.
// Real route handler, editor publish action, static artifacts and migrations on the `admin` database entry.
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

import { POST } from '@/app/api/merchant/site/theme/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle } from '@/server/site-style'

const ORIGIN = 'https://admin.neutral-host.test'
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

describe('site style on /site/theme', () => {
  let tdb: TestDb
  let root: string
  let a: Awaited<ReturnType<typeof workspace>>
  let b: Awaited<ReturnType<typeof workspace>>

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const member = async (tenantId: string, email: string, role: string) => {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(slug: string) {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const owner = await member(tenantId, `owner@${slug}.test`, 'OWNER')
    const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
    }
    const pageId = await one(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    return { ...owner, siteId, pageId, home }
  }

  const as = (who: { tenantId: string; userId: string }) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
  const style = async (who: { tenantId: string; userId: string }) => loadSiteStyle(await mocks.getDb(), who)
  async function save(who: { tenantId: string; userId: string }, fields: Record<string, string | Blob>): Promise<string> {
    as(who)
    const current = await style(who)
    const form = new FormData()
    const base = {
      primary: current?.primary ?? '',
      accent: current?.accent ?? '',
      headingFont: current?.headingFont ?? '',
      bodyFont: current?.bodyFont ?? '',
      baseUpdatedAt: current?.updatedAt ?? '',
    }
    for (const [k, v] of Object.entries({ ...base, ...fields })) form.set(k, v)
    const res = await POST(new Request(`${ORIGIN}/api/merchant/site/theme`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }

  async function publishedFiles(dir = root): Promise<string> {
    let out = ''
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) out += await publishedFiles(file)
      else out += `\n@@${file}\n${/\.(html|css)$/.test(file) ? await readFile(file, 'utf8') : ''}`
    }
    return out
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'site-style-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('acme')
    b = await workspace('globex')
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    await rm(root, { recursive: true, force: true })
  })

  it('stores colours, fonts and logo, and publishing puts them on the public site', async () => {
    const before = await style(b)
    const changes = {
      primary: '#7a1f5c',
      accent: '#0b5d3b',
      headingFont: 'manrope',
      bodyFont: 'noto-serif',
      logoFile: new File([PNG], 'logo.png', { type: 'image/png' }),
    }
    expect(await save(a, changes)).toBe('?saved=1')
    const stored = await style(a)
    expect(stored).toMatchObject({ primary: '#7a1f5c', accent: '#0b5d3b', headingFont: 'manrope', bodyFont: 'noto-serif' })
    expect(stored?.logoAssetId).toBeTruthy()
    // the other workspace keeps its own style
    expect(await style(b)).toEqual(before)

    as(a)
    const out = await publishReleaseAction(a.home, 'en', { siteId: a.siteId, pageId: a.pageId, expectedDraftVersion: 1 })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true, artifactMode: 'static_root' })
    const site = await publishedFiles()
    expect(site).toContain('#7a1f5c')
    expect(site).toContain('#0b5d3b')
    expect(site).toMatch(/Manrope/i)
    expect(site).toMatch(/Noto Serif/i)
    expect(site).toMatch(/<img[^>]+\/assets\/brand\/logo\.[a-f0-9]{64}\.png[^>]+data-brand-logo="true"|data-brand-logo="true"[^>]+\/assets\/brand\/logo\./)
    expect(site).toMatch(/@@\S+\/assets\/brand\/logo\.[a-f0-9]{64}\.png/)

    expect(await save(a, { removeLogo: 'on' })).toBe('?saved=1')
    expect((await style(a))?.logoAssetId).toBeNull()
  })

  it('refuses a role without page editing and a stale form', async () => {
    const sales = await member(a.tenantId, 'sales@acme.test', 'SALES')
    expect(await save(sales, { primary: '#111111' })).toBe('?error=forbidden')
    expect(await save(a, { primary: '#111111', baseUpdatedAt: '2000-01-01T00:00:00.000000Z' })).toBe('?error=conflict')
    expect((await style(a))?.primary).toBe('#7a1f5c')
  })
})
