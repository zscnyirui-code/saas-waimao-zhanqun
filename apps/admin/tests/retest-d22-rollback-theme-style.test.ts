// Retest D-22: Rollback must restore merchant theme/style state (site.settings.theme + brand.logo_asset_id)
// across BOTH POST /api/site/releases/[releaseId]/rollback and POST /api/releases/[releaseId]/rollback,
// including when v1 had default initial theme, custom style A + logo, or legacy spec without theme.

import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({
  session: vi.fn<() => Promise<{ tenantId: string; userId: string }>>(),
  getDb: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/session', () => ({
  currentSession: mocks.session,
  requireSession: mocks.session,
}))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as postStyleRoute } from '@/app/api/merchant/site/theme/route'
import { POST as rollbackReleasesRoute } from '@/app/api/releases/[releaseId]/rollback/route'
import { POST as publishReleasesRoute } from '@/app/api/releases/route'
import { POST as rollbackSiteReleasesRoute } from '@/app/api/site/releases/[releaseId]/rollback/route'
import { configureSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle } from '@/server/site-style'
import { loadSiteTheme } from '@/server/site-theme'

const ORIGIN = 'https://admin.neutral-host.test'
const ROOT_DOMAIN = 'sites.neutral-host.test'

const PNG_LOGO_A = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const PNG_LOGO_B = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8AARAwMjDAGACXBAf9S8L2AAAAAAElFTkSuQmCC', 'base64'),
)
const SHA_LOGO_A = createHash('sha256').update(PNG_LOGO_A).digest('hex')
const SHA_LOGO_B = createHash('sha256').update(PNG_LOGO_B).digest('hex')

interface WorkspaceFixture {
  readonly tenantId: string
  readonly userId: string
  readonly siteId: string
  readonly pageId: string
  readonly slug: string
  readonly hostname: string
}

describe('Retest D-22: release rollback restores merchant theme overrides, brand logo, and next-publish buyer CSS', () => {
  let tdb: TestDb
  let adminDb: Db
  let staticRoot: string

  const platformSql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function createWorkspace(slug: string): Promise<WorkspaceFixture> {
    const [tenant] = await platformSql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const tenantId = String(tenant?.id)
    const [user] = await platformSql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id`, [`owner@${slug}.test`])
    const userId = String(user?.id)
    await platformSql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
    const [site] = await platformSql<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [
      tenantId,
    ])
    const siteId = String(site?.id)
    const homeDoc = {
      root: { props: { title: `${slug} Home` } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'hero-1',
            _v: 1,
            headline: `${slug} Direct Export Lighting`,
            align: 'start',
            media: { kind: 'none' },
          },
        },
        {
          type: 'InquiryForm',
          props: {
            id: 'inq-1',
            _v: 1,
            title: 'Request Quotation',
            extraFields: ['company', 'country'],
            submitLabel: 'Send Inquiry',
            consentText: 'We process contact details solely to reply to your inquiry.',
            successMessage: 'Thank you. We will reply shortly.',
          },
        },
      ],
    }
    const [page] = await platformSql<{ id: string }>(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: homeDoc } })],
    )
    const pageId = String(page?.id)
    return {
      tenantId,
      userId,
      siteId,
      pageId,
      slug,
      hostname: `${slug}.${ROOT_DOMAIN}`,
    }
  }

  function actAs(ws: WorkspaceFixture) {
    mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
  }

  async function publishViaApi(ws: WorkspaceFixture): Promise<{ id: string; version: number }> {
    actAs(ws)
    const res = await publishReleasesRoute(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    const body = (await res.json()) as { ok?: boolean; release?: { id: string; version: number } }
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.ok).toBe(true)
    if (!body.release) throw new Error('missing release in publish response')
    return body.release
  }

  async function saveStyleViaApi(ws: WorkspaceFixture, fields: Record<string, string | Blob>): Promise<void> {
    actAs(ws)
    const current = await loadSiteStyle(adminDb, { tenantId: ws.tenantId, userId: ws.userId })
    if (!current) throw new Error('expected loadSiteStyle to return current style')
    const form = new FormData()
    const merged: Record<string, string | Blob> = {
      primary: current.primary,
      accent: current.accent,
      headingFont: current.headingFont,
      bodyFont: current.bodyFont,
      baseUpdatedAt: current.updatedAt,
      ...fields,
    }
    for (const [k, v] of Object.entries(merged)) {
      form.set(k, v)
    }
    const res = await postStyleRoute(
      new Request(`${ORIGIN}/api/merchant/site/theme`, {
        method: 'POST',
        headers: { origin: ORIGIN },
        body: form,
      }),
    )
    const search = new URL(res.headers.get('location') ?? ORIGIN).search
    expect(search).toBe('?saved=1')
  }

  async function rollbackViaSiteReleasesApi(ws: WorkspaceFixture, targetReleaseId: string): Promise<{ newReleaseId: string }> {
    actAs(ws)
    const res = await rollbackSiteReleasesRoute(
      new Request(`${ORIGIN}/api/site/releases/${targetReleaseId}/rollback`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Retest D-22 rollback to v1' }),
      }),
      { params: Promise.resolve({ releaseId: targetReleaseId }) },
    )
    const body = (await res.json()) as { ok?: boolean; newReleaseId?: string }
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.ok).toBe(true)
    return { newReleaseId: String(body.newReleaseId) }
  }

  async function rollbackViaReleasesApi(ws: WorkspaceFixture, targetReleaseId: string): Promise<{ newReleaseId: string }> {
    actAs(ws)
    const res = await rollbackReleasesRoute(
      new Request(`${ORIGIN}/api/releases/${targetReleaseId}/rollback`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ releaseId: targetReleaseId }) },
    )
    const body = (await res.json()) as { ok?: boolean; release?: { id: string } }
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.ok).toBe(true)
    return { newReleaseId: String(body.release?.id) }
  }

  async function readLiveBuyerHtmlAndCss(ws: WorkspaceFixture): Promise<{ html: string; css: string; releaseId: string }> {
    const routeFile = path.resolve(staticRoot, 'routes', `${encodeURIComponent(ws.hostname)}.json`)
    const pointer = JSON.parse(await readFile(routeFile, 'utf8')) as {
      tenantId: string
      releaseId: string
      storagePrefix: string
    }
    const cleanPrefix = pointer.storagePrefix.replace(/^\/+|\/+$/g, '')
    const indexFile = path.resolve(staticRoot, 'objects', ...cleanPrefix.split('/'), 'index.html')
    const html = await readFile(indexFile, 'utf8')
    const cssRel = /href="\/([^"]+\.css)"/.exec(html)?.[1]
    if (!cssRel) throw new Error(`No stylesheet link found in ${indexFile}`)
    const cssFile = path.resolve(staticRoot, 'objects', ...cleanPrefix.split('/'), ...cssRel.split('/'))
    const css = await readFile(cssFile, 'utf8')
    return { html, css, releaseId: pointer.releaseId }
  }

  beforeAll(async () => {
    staticRoot = await mkdtemp(path.join(tmpdir(), 'retest-d22-rb-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT_DOMAIN)
    configureSiteApiRuntimeDeps({
      staticRootDir: staticRoot,
      platformSiteRootDomain: ROOT_DOMAIN,
    })
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    adminDb = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(adminDb)
  }, 120_000)

  afterAll(async () => {
    configureSiteApiRuntimeDeps(null)
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    await rm(staticRoot, { recursive: true, force: true })
  })

  it('D-22 exact walk: publish v1 (default theme), style POST #c2185b + noto-serif + logo, publish v2, POST /api/site/releases/{v1}/rollback restores overrides={}, style, DB settings/brand, and next publish buyer CSS', async () => {
    const ws = await createWorkspace('d22-default-v1')
    const initialStyle = await loadSiteStyle(adminDb, ws)
    expect(initialStyle).not.toBeNull()
    if (!initialStyle) return
    expect(initialStyle.primary.toLowerCase()).not.toBe('#c2185b')
    expect(initialStyle.headingFont).not.toBe('noto-serif')
    expect(initialStyle.logoAssetId).toBeNull()

    // 1. Publish v1 with initial default theme (before any style POST)
    const v1 = await publishViaApi(ws)
    const v1Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v1Live.css.toLowerCase()).not.toContain('c2185b')

    // 2. Style POST primary/accent #c2185b, headingFont noto-serif, and logo B
    await saveStyleViaApi(ws, {
      primary: '#c2185b',
      accent: '#c2185b',
      headingFont: 'noto-serif',
      logoFile: new File([PNG_LOGO_B], 'logo-b.png', { type: 'image/png' }),
    })

    // 3. Publish v2 -> confirm buyer CSS contains #c2185b and theme snapshot overrides has #c2185b / noto-serif
    await publishViaApi(ws)
    const v2Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v2Live.css.toLowerCase()).toContain('#c2185b')
    expect(v2Live.css).toContain('Noto Serif')
    expect(v2Live.html).toContain(`logo.${SHA_LOGO_B}.png`)

    const themeAtV2 = await loadSiteTheme(adminDb, ws, ws.siteId, 'en')
    expect(themeAtV2).toMatchObject({
      ok: true,
      siteId: ws.siteId,
      themeId: 'lighting-studio',
      overrides: {
        color: { primary: '#c2185b', accent: '#c2185b' },
        font: { heading: 'noto-serif' },
      },
    })
    if (!themeAtV2.ok) return

    await new Promise((r) => setTimeout(r, 10))

    // 4. Roll back to v1 via POST /api/site/releases/{v1}/rollback -> returns 200
    await rollbackViaSiteReleasesApi(ws, v1.id)

    // Verify (1): loadSiteTheme returns ok: true with empty overrides {} (NOT #c2185b / noto-serif) and updated revision
    const themeAfterRb = await loadSiteTheme(adminDb, ws, ws.siteId, 'en')
    expect(themeAfterRb.ok).toBe(true)
    if (!themeAfterRb.ok) return
    expect(themeAfterRb.siteId).toBe(ws.siteId)
    expect(themeAfterRb.themeId).toBe('lighting-studio')
    expect(themeAfterRb.overrides).toEqual({})
    expect(themeAfterRb.updatedAt > themeAtV2.updatedAt).toBe(true)

    // Verify (2): loadSiteStyle returns v1's default primary/accent/headingFont and null logo
    const styleAfterRb = await loadSiteStyle(adminDb, ws)
    expect(styleAfterRb).toMatchObject({
      primary: initialStyle.primary,
      accent: initialStyle.accent,
      headingFont: initialStyle.headingFont,
      bodyFont: initialStyle.bodyFont,
      logoAssetId: null,
    })

    // Verify (3): site.settings and brand in DB are restored to v1's state
    const [dbSite] = await platformSql<{ settings: Record<string, unknown> }>(`SELECT settings FROM site WHERE id = $1::uuid`, [ws.siteId])
    expect(dbSite?.settings).toMatchObject({
      schemaVersion: 1,
      defaultLocale: 'en',
      locales: ['en'],
      theme: { id: 'lighting-studio' },
    })
    expect((dbSite?.settings?.theme as Record<string, unknown> | undefined)?.overrides).toBeUndefined()

    const [dbBrand] = await platformSql<{ logo_asset_id: string | null }>(`SELECT logo_asset_id FROM brand WHERE tenant_id = $1::uuid`, [ws.tenantId])
    expect(dbBrand?.logo_asset_id ?? null).toBeNull()

    // Verify (4): Next publish (v4) compiles buyer CSS WITHOUT c2185b and HTML WITHOUT v2's logo
    const v4 = await publishViaApi(ws)
    expect(v4.version).toBe(4)
    const v4Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v4Live.css.toLowerCase()).not.toContain('c2185b')
    expect(v4Live.html).not.toContain(`logo.${SHA_LOGO_B}.png`)
  }, 60_000)

  it('restores custom style A and logo A (preserving sibling site.settings keys) when rolling back from v2 (#c2185b + logo B) to v1 via POST /api/site/releases/{v1}/rollback', async () => {
    const ws = await createWorkspace('d22-custom-v1')

    // Save custom Style A + Logo A for v1
    await saveStyleViaApi(ws, {
      primary: '#1e3a8a',
      accent: '#0b5d3b',
      headingFont: 'manrope',
      logoFile: new File([PNG_LOGO_A], 'logo-a.png', { type: 'image/png' }),
    })
    const styleAtV1 = await loadSiteStyle(adminDb, ws)
    expect(styleAtV1?.logoAssetId).toBeTruthy()
    const logoAssetIdA = styleAtV1?.logoAssetId ?? null

    // Also store a sibling key on site.settings to verify rollback preserves non-theme settings
    await platformSql(`UPDATE site SET settings = settings || '{"inquiryFormDesigner":[{"key":"email"}]}'::jsonb WHERE id = $1::uuid`, [ws.siteId])

    const v1 = await publishViaApi(ws)
    const v1Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v1Live.css.toLowerCase()).toContain('#1e3a8a')
    expect(v1Live.html).toContain(`logo.${SHA_LOGO_A}.png`)

    // Save Style B (#c2185b + noto-serif + Logo B) and publish v2
    await saveStyleViaApi(ws, {
      primary: '#c2185b',
      accent: '#c2185b',
      headingFont: 'noto-serif',
      logoFile: new File([PNG_LOGO_B], 'logo-b.png', { type: 'image/png' }),
    })
    await publishViaApi(ws)
    const v2Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v2Live.css.toLowerCase()).toContain('#c2185b')
    expect(v2Live.html).toContain(`logo.${SHA_LOGO_B}.png`)

    // Roll back to v1 via POST /api/site/releases/{v1}/rollback
    await rollbackViaSiteReleasesApi(ws, v1.id)

    const themeAfterRb = await loadSiteTheme(adminDb, ws, ws.siteId, 'en')
    expect(themeAfterRb).toMatchObject({
      ok: true,
      siteId: ws.siteId,
      themeId: 'lighting-studio',
      overrides: {
        color: { primary: '#1e3a8a', accent: '#0b5d3b' },
        font: { heading: 'manrope' },
      },
    })

    const styleAfterRb = await loadSiteStyle(adminDb, ws)
    expect(styleAfterRb).toMatchObject({
      primary: '#1e3a8a',
      accent: '#0b5d3b',
      headingFont: 'manrope',
      logoAssetId: logoAssetIdA,
    })

    const [dbSite] = await platformSql<{ settings: Record<string, unknown> }>(`SELECT settings FROM site WHERE id = $1::uuid`, [ws.siteId])
    expect(dbSite?.settings?.inquiryFormDesigner).toEqual([{ key: 'email' }])

    // Next publish (v4) compiles buyer CSS with v1's #1e3a8a / Manrope / Logo A and WITHOUT c2185b / Logo B
    await publishViaApi(ws)
    const v4Live = await readLiveBuyerHtmlAndCss(ws)
    expect(v4Live.css.toLowerCase()).toContain('#1e3a8a')
    expect(v4Live.css.toLowerCase()).not.toContain('c2185b')
    expect(v4Live.html).toContain(`logo.${SHA_LOGO_A}.png`)
    expect(v4Live.html).not.toContain(`logo.${SHA_LOGO_B}.png`)
  }, 60_000)

  it('clears overrides while keeping valid builtin themeId on BOTH rollback endpoints when v1 had neither spec.theme nor settings_snapshot.theme', async () => {
    for (const [slug, endpoint] of [
      ['d22-legacy-site-rb', 'site-releases'],
      ['d22-legacy-rel-rb', 'releases'],
    ] as const) {
      const ws = await createWorkspace(slug)
      const initialStyle = await loadSiteStyle(adminDb, ws)
      if (!initialStyle) throw new Error('missing initial style')

      const v1 = await publishViaApi(ws)
      // Simulate a pre-theme v1 release where neither spec.theme nor settings_snapshot.theme was recorded
      await platformSql(
        `UPDATE site_spec_version
            SET spec = spec - 'theme'
          WHERE id = (SELECT spec_version_id FROM site_release WHERE id = $1::uuid)`,
        [v1.id],
      )
      await platformSql(`UPDATE site_release SET settings_snapshot = NULL WHERE id = $1::uuid AND status <> 'LIVE'`, [v1.id])

      await saveStyleViaApi(ws, {
        primary: '#c2185b',
        accent: '#c2185b',
        headingFont: 'noto-serif',
      })
      await publishViaApi(ws)
      // Now v1 is SUPERSEDED; ensure settings_snapshot on v1 has no theme either
      const [v1Row] = await platformSql<{ settings_snapshot: Record<string, unknown> | null }>(
        `SELECT settings_snapshot FROM site_release WHERE id = $1::uuid`,
        [v1.id],
      )
      expect(v1Row?.settings_snapshot?.theme).toBeUndefined()
      expect((await readLiveBuyerHtmlAndCss(ws)).css.toLowerCase()).toContain('#c2185b')

      const themeBefore = await loadSiteTheme(adminDb, ws, ws.siteId, 'en')
      expect(themeBefore.ok).toBe(true)
      if (!themeBefore.ok) return
      await new Promise((r) => setTimeout(r, 10))

      if (endpoint === 'site-releases') {
        await rollbackViaSiteReleasesApi(ws, v1.id)
      } else {
        await rollbackViaReleasesApi(ws, v1.id)
      }

      const rbLive = await readLiveBuyerHtmlAndCss(ws)
      expect(rbLive.css.toLowerCase()).not.toContain('c2185b')

      const themeAfter = await loadSiteTheme(adminDb, ws, ws.siteId, 'en')
      expect(themeAfter.ok).toBe(true)
      if (!themeAfter.ok) return
      expect(themeAfter.siteId).toBe(ws.siteId)
      expect(themeAfter.themeId).toBe('lighting-studio')
      expect(themeAfter.overrides).toEqual({})
      expect(themeAfter.updatedAt > themeBefore.updatedAt).toBe(true)

      const styleAfter = await loadSiteStyle(adminDb, ws)
      expect(styleAfter).toMatchObject({
        primary: initialStyle.primary,
        accent: initialStyle.accent,
        headingFont: initialStyle.headingFont,
      })

      await publishViaApi(ws)
      const nextLive = await readLiveBuyerHtmlAndCss(ws)
      expect(nextLive.css.toLowerCase()).not.toContain('c2185b')
    }
  }, 90_000)
})
