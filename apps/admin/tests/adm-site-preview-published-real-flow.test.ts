// /site/share-preview: the "published" link shows what visitors see now, not settings saved since the last publish.
// Real theme, publish and preview-link handlers on the in-process database.
import { mkdtemp, rm } from 'node:fs/promises'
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
import { POST as createLink } from '@/app/api/merchant/sites/[siteId]/preview-links/route'
import { GET as view } from '@/app/api/preview/[token]/[[...path]]/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle } from '@/server/site-style'

const ORIGIN = 'https://admin.neutral-host.test'

describe('published preview link', () => {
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

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'site-style-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    vi.stubEnv('SESSION_SECRET', 'preview-test-secret-preview-test-secret')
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

  async function linkFor(who: { tenantId: string; userId: string }, targetScope: 'draft' | 'published') {
    as(who)
    const res = await createLink(
      new Request(`${ORIGIN}/api/merchant/sites/current/preview-links`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ targetScope, durationHours: 24 }),
      }),
      { params: Promise.resolve({ siteId: 'current' }) },
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { link: { url: string } }).link.url
  }

  /** The signed-out visitor: the page plus every stylesheet it references. */
  async function visit(url: string): Promise<string> {
    mocks.session.mockResolvedValue(null)
    const token = new URL(url).pathname.split('/')[3] ?? ''
    const get = async (target: string) => {
      const file = new URL(target, ORIGIN).pathname.split('/').slice(4).filter(Boolean)
      const res = await view(new Request(new URL(target, ORIGIN)), { params: Promise.resolve({ token, path: file }) })
      expect([target, res.status]).toEqual([target, 200])
      return res.text()
    }
    const html = await get(url)
    let out = html
    for (const [, href] of html.matchAll(/href="(\/[^"]+\.css)"/g)) out += await get(String(href))
    return out
  }

  it('keeps unpublished colours out of the published link and shows them on the draft link', async () => {
    as(a)
    expect(await publishReleaseAction(a.home, 'en', { siteId: a.siteId, pageId: a.pageId, expectedDraftVersion: 1 })).toMatchObject({ ok: true })
    expect(await save(a, { primary: '#7a1f5c' })).toBe('?saved=1')

    // releases published before #2091 recorded a folder that does not exist (live releases are immutable, so past the guard)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE site_release DISABLE TRIGGER USER')
      await tx.query("UPDATE site_release SET storage_prefix = 'releases/elsewhere/' WHERE tenant_id = $1", [a.tenantId])
      await tx.query('ALTER TABLE site_release ENABLE TRIGGER USER')
    })
    const published = await visit(await linkFor(a, 'published'))
    expect(published).toContain('Published headline')
    expect(published).toContain('data-preview-watermark')
    expect(published).not.toContain('#7a1f5c')
    expect(await visit(await linkFor(a, 'draft'))).toContain('#7a1f5c')

    // after the next publish the published link shows the new colour
    as(a)
    expect(await publishReleaseAction(a.home, 'en', { siteId: a.siteId, pageId: a.pageId, expectedDraftVersion: 1 })).toMatchObject({ ok: true })
    expect(await visit(await linkFor(a, 'published'))).toContain('#7a1f5c')

    // the other workspace's published link never shows this one
    as(b)
    expect(await publishReleaseAction(b.home, 'en', { siteId: b.siteId, pageId: b.pageId, expectedDraftVersion: 1 })).toMatchObject({ ok: true })
    const other = await visit(await linkFor(b, 'published'))
    expect(other).toContain('globex')
    expect(other).not.toContain('acme')
    expect(other).not.toContain('#7a1f5c')
  }, 180_000)
})
