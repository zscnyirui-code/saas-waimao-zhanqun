// B1-03 / B3-09: a library picture the virus scan refused can not become a public logo: not chosen, not saved, not published,
// neither on a brand site nor on the main site. Real upload, scan step, brand route, publish code and PGlite; only the scanner is a FAKE.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST } from '@/app/api/brands/route'
import BrandsPage from '@/app/brands/page'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { storeUpload } from '@/server/asset-upload'
import { scanPendingUploads } from '@/server/file-scan'
import { assembleMerchantSiteSpecFromDb, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle, saveSiteStyle } from '@/server/site-style'

const ORIGIN = 'https://admin.neutral-host.test'
const ROOT = 'sites.neutral-host.test'
const T0 = Date.parse('2026-12-25T08:00:00Z')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const png = (label: string) =>
  new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16), Buffer.from(label, 'latin1')]))

type Workspace = { tenantId: string; userId: string; siteId: string; pageId: string }
const HOME = {
  root: { props: { title: 'Home' } },
  content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
}

describe('a refused library picture as logo', () => {
  let tdb: TestDb
  let root = ''
  let db: ReturnType<typeof createEntryDb>
  let acme: Workspace
  let bolt: Workspace
  let hours = 0

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const one = async (query: string, params: unknown[] = []) => String((await sql<{ id: string }>(query, params))[0]?.id)
  const as = (who: Workspace) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
  const assetId = (who: Workspace, body: Uint8Array) => one('SELECT id FROM asset WHERE tenant_id = $1 AND sha256 = $2', [who.tenantId, sha(body)])

  /** the real library upload; returns the asset id */
  const library = async (who: Workspace, body: Uint8Array) => {
    const meta = {
      fileName: `${sha(body).slice(0, 8)}.png`,
      mimeType: 'image/png',
      sizeBytes: body.byteLength,
      group: 'general',
      originKind: 'uploaded',
    } as const
    expect(await storeUpload(db, who as never, root, meta, body)).not.toBeNull()
    return assetId(who, body)
  }
  /** the real scan step over everything that waits; the fake scanner finds a virus in exactly these files of this workspace */
  const scan = async (who: Workspace, infected: readonly Uint8Array[], pass: readonly Uint8Array[] = []) => {
    hours += 2
    const bad = new Set(infected.map(sha))
    const good = new Set(pass.map(sha))
    await scanPendingUploads(createEntryDb(tdb.appDriver, 'worker'), {
      scanner: {
        scan: async (bytes) =>
          bad.has(sha(bytes))
            ? { status: 'infected', signature: 'Fake-Test-Signature' }
            : good.has(sha(bytes))
              ? { status: 'clean' }
              : { status: 'error', reason: 'timeout' },
      },
      storageRoot: root,
      now: new Date(T0 + hours * 3_600_000),
    })
    for (const [files, wanted] of [
      [infected, 'REJECTED'],
      [pass, 'CLEAN'],
    ] as const) {
      for (const body of files) {
        const rows = await sql('SELECT scan_status FROM source_file WHERE tenant_id = $1 AND sha256 = $2', [who.tenantId, sha(body)])
        expect(rows).toEqual([{ scan_status: wanted }])
      }
    }
  }

  const act = async (fields: Record<string, string | Blob>) => {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const res = await POST(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }
  const save = (fields: Record<string, string | Blob>) => act({ action: 'save', tone: 'TECHNICAL', ...fields })
  const brand = async (name: string) =>
    (
      await sql<{ id: string; logo_asset_id: string | null; published_at: unknown }>(
        'SELECT id, logo_asset_id, published_at FROM tenant_brand_profile WHERE brand_name = $1',
        [name],
      )
    )[0]
  /** the pictures the brand page offers as logo */
  const offered = async () => {
    const page = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
    return [...new Set([...page.matchAll(/\/api\/brands\/logo\/([0-9a-f-]{36})/g)].map((m) => m[1]))].sort()
  }

  /** hashes of every public logo file below the static root (the private uploads are under objects/assets and objects/brand-logos) */
  const publicLogos = () =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => /assets\/brand\/logo\.[0-9a-f]{64}\.png$/.test(name) && statSync(path.join(root, name)).isFile())
      .map((name) => /logo\.([0-9a-f]{64})\.png$/.exec(name)?.[1])

  /** the main site as the next publish would build it */
  const mainSiteLogo = async (who: Workspace) => {
    const site = await assembleMerchantSiteSpecFromDb({ db, session: who as never, siteId: who.siteId, activeLocale: 'en' })
    return {
      header: (site.siteSpec.settings.header.logo as { assetId: string } | null)?.assetId ?? null,
      files: Object.values(site.binaryFiles ?? {}).map((f) => sha(f.content as Uint8Array)),
    }
  }
  /** the logo field of /site/theme */
  const themeLogo = async (who: Workspace, body: Uint8Array) => {
    const style = await loadSiteStyle(db, who as never)
    if (!style) throw new Error('no site')
    const { primary, accent, headingFont, bodyFont, updatedAt } = style
    await saveSiteStyle(db, who as never, { primary, accent, headingFont, bodyFont, baseUpdatedAt: updatedAt } as never, { file: body, remove: false })
    return assetId(who, body)
  }
  const publishMain = async (who: Workspace) => {
    as(who)
    const [row] = await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1', [who.pageId])
    const out = await publishReleaseAction(HOME as never, 'en', { siteId: who.siteId, pageId: who.pageId, expectedDraftVersion: row?.draft_version })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true, artifactMode: 'static_root' })
  }

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'refused-logo-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT)
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    const workspace = async (slug: string): Promise<Workspace> => {
      const tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      const siteId = await one("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [tenantId])
      const pageId = await one(
        `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
         VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
        [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: HOME } })],
      )
      return { tenantId, userId, siteId, pageId }
    }
    acme = await workspace('acme-light')
    bolt = await workspace('bolt-light')
    await publishMain(acme)
  }, 120_000)

  beforeEach(async () => {
    await sql('DELETE FROM tenant_brand_profile')
    await sql('UPDATE brand SET logo_asset_id = NULL')
    as(acme)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true })
  })

  it('is not offered as a choice, while waiting, passed and never scanned pictures and those of another workspace are', async () => {
    const [refused, waiting, passed, unrecorded] = ['choice refused', 'choice waiting', 'choice passed', 'choice without record'].map(png) as [
      Uint8Array,
      Uint8Array,
      Uint8Array,
      Uint8Array,
    ]
    const ids = { refused: await library(acme, refused), waiting: await library(acme, waiting), passed: await library(acme, passed) }
    await scan(acme, [refused], [passed])
    // the same picture still waits in the other workspace
    const theirs = await library(bolt, refused)
    expect(await save({ brandName: 'Direct', logoFile: new File([Buffer.from(unrecorded)], 'logo.png', { type: 'image/png' }) })).toBe('?done=saved')

    expect(await offered()).toEqual([ids.waiting, ids.passed, await assetId(acme, unrecorded)].sort())
    as(bolt)
    expect(await offered()).toEqual([theirs])
  })

  it('can not be saved on a new or an existing brand; waiting, passed and own uploaded logos can', async () => {
    const [refused, waiting, passed] = ['save refused', 'save waiting', 'save passed'].map(png) as [Uint8Array, Uint8Array, Uint8Array]
    const ids = { refused: await library(acme, refused), waiting: await library(acme, waiting), passed: await library(acme, passed) }
    await scan(acme, [refused], [passed])
    const theirs = await library(bolt, refused)

    expect(await save({ brandName: 'Waiting', logoAssetId: ids.waiting })).toBe('?done=saved')
    expect(await save({ brandName: 'Passed', logoAssetId: ids.passed })).toBe('?done=saved')
    expect(await save({ brandName: 'Refused', logoAssetId: ids.refused })).toBe('?error=invalid_logo')
    expect(await brand('Refused')).toBeUndefined()
    const existing = await brand('Waiting')
    expect(await save({ brandId: String(existing?.id), brandName: 'Waiting', logoAssetId: ids.refused })).toBe('?error=invalid_logo')
    expect(await brand('Waiting')).toEqual(existing)

    // the refusal belongs to acme alone: bolt may use its own copy, and neither may use the other's picture
    expect(await save({ brandName: 'Foreign', logoAssetId: theirs })).toBe('?error=invalid_logo')
    as(bolt)
    expect(await save({ brandName: 'Bolt own', logoAssetId: theirs })).toBe('?done=saved')
    expect(await save({ brandName: 'Bolt foreign', logoAssetId: ids.passed })).toBe('?error=invalid_logo')
  })

  it('can not be published on a brand site when the refusal came after saving, however often it is tried', async () => {
    const [refused, waiting, unrecorded] = ['publish refused', 'publish waiting', 'publish without record'].map(png) as [Uint8Array, Uint8Array, Uint8Array]
    expect(await save({ brandName: 'Late', siteSlug: 'late-brand', logoAssetId: await library(acme, refused) })).toBe('?done=saved')
    expect(await save({ brandName: 'Waits', siteSlug: 'waits-brand', logoAssetId: await library(acme, waiting) })).toBe('?done=saved')
    const file = new File([Buffer.from(unrecorded)], 'logo.png', { type: 'image/png' })
    expect(await save({ brandName: 'Direct', siteSlug: 'direct-brand', logoFile: file })).toBe('?done=saved')
    await scan(acme, [refused])
    // the same bytes waiting in another workspace change nothing for acme
    await library(bolt, refused)

    for (const name of ['Waits', 'Direct']) {
      expect(await act({ action: 'publish', brandId: String((await brand(name))?.id) }), name).toBe('?done=published')
    }
    expect(publicLogos()).toEqual(expect.arrayContaining([sha(waiting), sha(unrecorded)]))

    for (let i = 0; i < 2; i += 1) {
      // either of the two messages about the logo that the page already has
      expect(await act({ action: 'publish', brandId: String((await brand('Late'))?.id) })).toMatch(/^\?error=(invalid_logo|logo_required)$/)
      expect((await brand('Late'))?.published_at).toBeNull()
      expect(publicLogos()).not.toContain(sha(refused))
    }
  }, 60_000)

  it('leaves the main site at its next publish, which still succeeds; a waiting logo and one without a record stay', async () => {
    const [logo, otherLogo] = ['main site logo', 'logo of bolt'].map(png) as [Uint8Array, Uint8Array]
    const id = await themeLogo(acme, logo)
    const boltId = await themeLogo(bolt, logo)
    expect(await mainSiteLogo(acme)).toEqual({ header: id, files: [sha(logo)] })
    // the same picture is added to the library too: from now on the logo has a file record, which waits
    expect(await library(acme, logo)).toBe(id)
    expect(await library(bolt, logo)).toBe(boltId)
    expect(await mainSiteLogo(acme)).toEqual({ header: id, files: [sha(logo)] })

    // refused in acme only: bolt's own record of the same bytes is put back to waiting
    await scan(acme, [logo])
    await sql("UPDATE source_file SET scan_status = 'PENDING', scan_reason = NULL WHERE tenant_id = $1", [bolt.tenantId])
    expect(await mainSiteLogo(acme)).toEqual({ header: null, files: [] })
    expect(await mainSiteLogo(bolt)).toEqual({ header: boltId, files: [sha(logo)] })
    await publishMain(acme)
    expect(publicLogos()).not.toContain(sha(logo))

    // a passed one is used as before
    const passedId = await themeLogo(bolt, otherLogo)
    await library(bolt, otherLogo)
    await scan(bolt, [], [otherLogo])
    expect(await mainSiteLogo(bolt)).toEqual({ header: passedId, files: [sha(otherLogo)] })
  }, 60_000)
})
