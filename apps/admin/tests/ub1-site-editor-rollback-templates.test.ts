// Wave 1 Worker 1 Reproduction & Verification Suite:
// - D-71 (HIGH): editor Preview fails for merchant own home page because preview compiles demo site
// - D-72 (HIGH): hiding a block in simple mobile mode blocks preview and publish with unrecognized hidden key and cannot be undone except rollback
// - D-22 (HIGH): release rollback keeps new logo colour font, only page docs restored
// - D-67 (HIGH): Use this template adds no promised pages or blocks, only theme written

import { createHash } from 'node:crypto'
import { SYSTEM_STAFF_ID, type Tx } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type TestDbHandle = Awaited<ReturnType<typeof createTestDb>>

const { sessionRef, dbRef } = vi.hoisted(() => ({
  sessionRef: {
    current: {
      tenantId: '11111111-1111-4111-8111-111111111101',
      userId: '22222222-2222-4222-8222-222222222201',
    },
  },
  dbRef: { current: null as TestDbHandle | null },
}))

vi.mock('@/server/session', () => ({
  requireSession: async () => sessionRef.current,
}))

vi.mock('@/server/db', () => ({
  getDb: async () => {
    if (!dbRef.current) throw new Error('test db not initialized')
    return dbRef.current.db
  },
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
}))

import { previewAction, publishReleaseAction, saveDraftAction } from '../src/app/editor/actions.ts'
import { demoHomePage, requiredBlockIdsOf } from '../src/app/editor/demo-page.ts'
import { toggleHidden } from '../src/editor/mobile-simple.ts'
import { fromPuckData } from '../src/editor/puck-data.ts'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile.ts'
import { loadHomeDraft } from '../src/server/pages.ts'
import { rollbackSiteRelease, triggerExplicitSitePublish } from '../src/server/site-releases.ts'
import { loadTemplateSnapshot, saveSiteTemplate } from '../src/server/site-template-switch.ts'

// Valid minimal PNG images (different pixel payloads => distinct SHA-256 hashes)
const PNG_LOGO_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PNG_LOGO_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8AARAwMjDAGACXBAf9S8L2AAAAAAElFTkSuQmCC', 'base64')

function asPlatform<T>(handle: TestDbHandle, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return handle.db.asPlatform({ staffId: SYSTEM_STAFF_ID, reason: 'ub1-test-seed' }, fn)
}

function adminQuery<R extends Record<string, unknown> = Record<string, unknown>>(handle: TestDbHandle, sql: string, params?: readonly unknown[]) {
  return asPlatform(handle, (tx) => tx.query<R>(sql, params ? [...params] : undefined))
}

function buildBlock(type: string, id: string, extra: Record<string, unknown> = {}) {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`missing block def ${type}`)
  return {
    type,
    props: {
      ...(structuredClone(def.defaults) as Record<string, unknown>),
      ...extra,
      id,
      _v: def.version ?? 1,
    },
  }
}

async function readLiveStorefrontText(tenantId: string, hostname: string, relPath: string): Promise<string> {
  const bundle = getDefaultStorefrontPublishBundle()
  if (!bundle) throw new Error('default storefront bundle missing')
  const pointer = await bundle.edgeKv.resolveHost(hostname)
  if (!pointer) throw new Error(`no edge route for ${hostname}`)
  const obj = await bundle.storage.getObject({
    tenantId,
    path: `${pointer.storagePrefix.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}`,
  })
  if (!obj) throw new Error(`missing object ${relPath} under ${pointer.storagePrefix}`)
  return Buffer.from(obj.body).toString('utf8')
}

async function seedTenantWorkspace(
  handle: TestDbHandle,
  ids: {
    tenantId: string
    userId: string
    siteId: string
    slug: string
    legalName: string
  },
) {
  await asPlatform(handle, async (tx) => {
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country)
       VALUES ($1::uuid, $2, $3, $3, 'CN')`,
      [ids.tenantId, ids.slug, ids.legalName],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, preferred_locale, email_verified_at)
       VALUES ($1::uuid, $2, 'Owner User', 'en', now())`,
      [ids.userId, `owner-${ids.slug}@example.test`],
    )
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status)
       VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`,
      [ids.tenantId, ids.userId],
    )
    await tx.query(
      `INSERT INTO site (id, tenant_id, default_locale, locales, settings)
       VALUES (
         $1::uuid,
         $2::uuid,
         'en',
         ARRAY['en', 'zh-CN'],
         jsonb_build_object(
           'schemaVersion', 1,
           'defaultLocale', 'en',
           'locales', jsonb_build_array('en', 'zh-CN'),
           'theme', jsonb_build_object('id', 'lighting-studio')
         )
       )`,
      [ids.siteId, ids.tenantId],
    )
  })
}

describe('Wave 1 Worker 1 · Site Editor Preview, Mobile Hide, Release Rollback & Template Switch', () => {
  let handle: TestDbHandle

  beforeAll(async () => {
    handle = await createTestDb()
    dbRef.current = handle
  }, 60_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    dbRef.current = null
    await handle?.close()
  })

  beforeEach(() => {
    resetDefaultStorefrontPublishBundle()
  })

  it('D-71: previewAction compiles merchant own DB site (confirmed facts, custom page links, brand name & unsaved theme overrides) instead of demo site', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111171'
    const userId = '22222222-2222-4222-8222-222222222271'
    const siteId = '33333333-3333-4333-8333-333333333371'
    const homePageId = '44444444-4444-4444-8444-444444444471'
    const aboutPageId = '55555555-5555-4555-8555-555555555571'
    const factId = '66666666-6666-4666-8666-666666666671'
    sessionRef.current = { tenantId, userId }

    await seedTenantWorkspace(handle, {
      tenantId,
      userId,
      siteId,
      slug: 'apex-luminaire-d71',
      legalName: 'Apex Luminaire Manufacturing Ltd',
    })

    // Seed merchant confirmed fact + merchant custom page (/about-apex) + merchant HOME page
    await handle.db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at, risk_level)
         VALUES ($1::uuid, $2::uuid, 'COMPANY', 'factory_area_sqm', '{"t":"number","n":18500,"unit":"sqm"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', $3::uuid, now(), 'LOW')`,
        [factId, tenantId, userId],
      ),
    )

    const aboutDoc: PageData = {
      root: { props: { title: 'About Apex' } },
      content: [buildBlock('RichText', 'about-rt-1')],
    } as PageData
    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/about-apex', 'ABOUT', 'DRAFT', 1, $4::jsonb)`,
      [aboutPageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: aboutDoc, 'zh-CN': aboutDoc } })],
    )

    const merchantHome: PageData = {
      root: { props: { title: 'Apex Home' } },
      content: [
        buildBlock('Hero', 'hero-d71', {
          headline: 'Apex Custom Optical Solutions',
          primaryAction: { label: 'About Our Plant', link: { kind: 'page', pageId: aboutPageId } },
        }),
        buildBlock('FactoryStats', 'stats-d71', {
          items: [{ label: 'Plant Area', value: { $fact: factId } }],
        }),
        buildBlock('InquiryForm', 'inq-d71', { title: 'Request Apex Quote' }),
      ],
    } as PageData

    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/', 'HOME', 'DRAFT', 1, $4::jsonb)`,
      [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: merchantHome } })],
    )

    const preview = await previewAction(merchantHome, 'en', {
      color: { primary: '#1e3a8a' },
      font: { heading: 'noto-serif' },
    })

    expect(preview.ok, preview.ok ? '' : preview.message).toBe(true)
    if (!preview.ok) return
    expect(preview.html).toContain('Apex Luminaire Manufacturing Ltd')
    expect(preview.html).toContain('Apex Custom Optical Solutions')
    expect(preview.html).toContain('18,500 sqm')
    expect(preview.html).toContain('/about-apex')
    expect(preview.html).toContain('#1e3a8a')
  })

  it('D-72: hiding an optional block in simple mobile mode saves, previews & publishes (omitting hidden block), and un-hiding restores it without rollback', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111172'
    const userId = '22222222-2222-4222-8222-222222222272'
    const siteId = '33333333-3333-4333-8333-333333333372'
    const homePageId = '44444444-4444-4444-8444-444444444472'
    const slug = 'mobile-hide-d72'
    sessionRef.current = { tenantId, userId }

    await seedTenantWorkspace(handle, {
      tenantId,
      userId,
      siteId,
      slug,
      legalName: 'Harbor Light Co Ltd',
    })

    const initialHome: PageData = {
      root: { props: { title: 'Harbor Home' } },
      content: [
        buildBlock('Hero', 'hero-d72', { headline: 'Seasonal Promo Banner To Hide' }),
        buildBlock('CtaBanner', 'cta-d72', { headline: 'Always Visible Engineering Callout' }),
        buildBlock('InquiryForm', 'form-d72', { title: 'Harbor Direct Inquiry' }),
      ],
    } as PageData

    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/', 'HOME', 'DRAFT', 1, $4::jsonb)`,
      [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: initialHome } })],
    )
    await adminQuery(
      handle,
      `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
       VALUES ($1::uuid, $2::uuid, 1, $3::jsonb, 'USER', $4::uuid)`,
      [tenantId, homePageId, JSON.stringify({ schemaVersion: 1, locales: { en: initialHome } }), userId],
    )

    const reqIds = requiredBlockIdsOf(initialHome)
    // 1. Hide optional Hero block in SimpleMode
    const hiddenPage = toggleHidden(initialHome, 'hero-d72', reqIds)
    const savedHidden = await saveDraftAction(homePageId, 'en', 1, hiddenPage)
    expect(savedHidden).toEqual({ ok: true, draftVersion: 2 })

    // 2. Preview while block is hidden -> must succeed and omit hidden Hero block
    const previewHidden = await previewAction(hiddenPage, 'en')
    expect(previewHidden.ok, previewHidden.ok ? '' : previewHidden.message).toBe(true)
    if (previewHidden.ok) {
      expect(previewHidden.html).not.toContain('Seasonal Promo Banner To Hide')
      expect(previewHidden.html).toContain('Always Visible Engineering Callout')
      expect(previewHidden.html).toContain('Harbor Direct Inquiry')
    }

    // 3. Publish while block is hidden -> must succeed and omit hidden Hero block on live storefront
    const pubHidden = await publishReleaseAction(hiddenPage, 'en', {
      siteId,
      pageId: homePageId,
      expectedDraftVersion: 2,
    })
    expect(pubHidden.ok, pubHidden.ok ? '' : JSON.stringify(pubHidden)).toBe(true)
    if (!pubHidden.ok) return

    const hostname = `${slug}.sites.neutral-host.test`
    const liveHtmlV1 = await readLiveStorefrontText(tenantId, hostname, 'index.html')
    expect(liveHtmlV1).not.toContain('Seasonal Promo Banner To Hide')
    expect(liveHtmlV1).toContain('Always Visible Engineering Callout')

    // Draft in DB still retains the hidden block so merchant can un-hide it later
    const reloadedDraft = await loadHomeDraft(handle.db, sessionRef.current, 'en')
    expect(reloadedDraft.status).toBe('ok')
    if (reloadedDraft.status !== 'ok' || !reloadedDraft.page) return
    const reloadedHero = reloadedDraft.page.content.find((b) => (b.props as { id?: string }).id === 'hero-d72')
    expect((reloadedHero?.props as { hidden?: unknown } | undefined)?.hidden).toBe(true)

    // 4. Un-hide Hero block in SimpleMode -> no residual unrecognized `hidden` key; preview & publish restore Hero
    const unhiddenPage = toggleHidden(reloadedDraft.page, 'hero-d72', reqIds)
    const unhiddenHeroProps = unhiddenPage.content.find((b) => (b.props as { id?: string }).id === 'hero-d72')?.props as Record<string, unknown>
    expect(Object.hasOwn(unhiddenHeroProps, 'hidden')).toBe(false)

    const savedUnhidden = await saveDraftAction(homePageId, 'en', 2, unhiddenPage)
    expect(savedUnhidden).toEqual({ ok: true, draftVersion: 3 })

    const previewUnhidden = await previewAction(unhiddenPage, 'en')
    expect(previewUnhidden.ok, previewUnhidden.ok ? '' : previewUnhidden.message).toBe(true)
    if (previewUnhidden.ok) {
      expect(previewUnhidden.html).toContain('Seasonal Promo Banner To Hide')
    }

    const pubUnhidden = await publishReleaseAction(unhiddenPage, 'en', {
      siteId,
      pageId: homePageId,
      expectedDraftVersion: 3,
    })
    expect(pubUnhidden.ok, pubUnhidden.ok ? '' : JSON.stringify(pubUnhidden)).toBe(true)
    const liveHtmlV2 = await readLiveStorefrontText(tenantId, hostname, 'index.html')
    expect(liveHtmlV2).toContain('Seasonal Promo Banner To Hide')
  })

  it('D-22: release rollback restores the rolled-back release logo, theme colours, and fonts in both compiled live storefront and active workspace DB', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111122'
    const userId = '22222222-2222-4222-8222-222222222222'
    const siteId = '33333333-3333-4333-8333-333333333322'
    const homePageId = '44444444-4444-4444-8444-444444444422'
    const logoAssetA = '77777777-7777-4777-8777-777777777701'
    const logoAssetB = '77777777-7777-4777-8777-777777777702'
    const slug = 'rollback-brand-d22'
    sessionRef.current = { tenantId, userId }

    await seedTenantWorkspace(handle, {
      tenantId,
      userId,
      siteId,
      slug,
      legalName: 'zenith-optics-ltd',
    })

    const bundle = getDefaultStorefrontPublishBundle()
    if (!bundle) throw new Error('default storefront publish bundle unavailable')
    const shaA = createHash('sha256').update(PNG_LOGO_A).digest('hex')
    const shaB = createHash('sha256').update(PNG_LOGO_B).digest('hex')
    const keyA = 'brand-logos/logo-a.png'
    const keyB = 'brand-logos/logo-b.png'

    await bundle.storage.putObject({ tenantId, path: keyA, body: PNG_LOGO_A, contentType: 'image/png' })
    await bundle.storage.putObject({ tenantId, path: keyB, body: PNG_LOGO_B, contentType: 'image/png' })

    await adminQuery(
      handle,
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
       VALUES ($1::uuid, $2::uuid, 'IMAGE', 'UPLOADED', $3, 'image/png', $4, $5, 1, 1),
              ($6::uuid, $2::uuid, 'IMAGE', 'UPLOADED', $7, 'image/png', $8, $9, 2, 2)`,
      [logoAssetA, tenantId, keyA, PNG_LOGO_A.byteLength, shaA, logoAssetB, keyB, PNG_LOGO_B.byteLength, shaB],
    )

    // Configure V1: Logo A + lighting-studio + primary #1e3a8a + noto-serif heading font
    await adminQuery(
      handle,
      `INSERT INTO brand (tenant_id, logo_asset_id, design_tokens, tone)
       VALUES ($1::uuid, $2::uuid, '{"primaryColor":"#1e3a8a","fontHeading":"noto-serif"}'::jsonb, 'PREMIUM')`,
      [tenantId, logoAssetA],
    )
    await adminQuery(
      handle,
      `UPDATE site
          SET settings = jsonb_build_object(
            'schemaVersion', 1,
            'defaultLocale', 'en',
            'locales', jsonb_build_array('en', 'zh-CN'),
            'theme', jsonb_build_object(
              'id', 'lighting-studio',
              'overrides', jsonb_build_object(
                'color', jsonb_build_object('primary', '#1e3a8a', 'onPrimary', '#ffffff', 'accent', '#065f46', 'onAccent', '#ffffff'),
                'font', jsonb_build_object('heading', 'noto-serif', 'body', 'inter')
              )
            )
          )
        WHERE id = $1::uuid AND tenant_id = $2::uuid`,
      [siteId, tenantId],
    )

    const homeV1: PageData = {
      root: { props: { title: 'Zenith V1' } },
      content: [buildBlock('Hero', 'hero-v1', { headline: 'V1 Precision Optical Headline' }), buildBlock('InquiryForm', 'form-v1', { title: 'V1 Quote Form' })],
    } as PageData
    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/', 'HOME', 'DRAFT', 1, $4::jsonb)`,
      [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: homeV1 } })],
    )

    const pubV1 = await triggerExplicitSitePublish(handle.db, sessionRef.current, 'en')
    expect(pubV1.ok).toBe(true)
    if (!pubV1.ok) return

    const hostname = `${slug}.sites.neutral-host.test`
    const v1Html = await readLiveStorefrontText(tenantId, hostname, 'index.html')
    expect(v1Html).toContain(`logo.${shaA}.png`)
    expect(v1Html).toContain('V1 Precision Optical Headline')
    const v1CssHref = /href="\/([^"]+\.css)"/.exec(v1Html)?.[1]
    if (!v1CssHref) throw new Error('missing V1 stylesheet href')
    const v1Css = await readLiveStorefrontText(tenantId, hostname, v1CssHref)
    expect(v1Css.toLowerCase()).toContain('#1e3a8a')
    expect(v1Css).toContain('Noto Serif')

    // Configure V2: Logo B + machinery-midnight + primary #93c5fd + manrope heading & body font
    await adminQuery(
      handle,
      `UPDATE brand
          SET logo_asset_id = $2::uuid,
              design_tokens = '{"primaryColor":"#93c5fd","fontHeading":"manrope"}'::jsonb,
              tone = 'TECHNICAL'
        WHERE tenant_id = $1::uuid`,
      [tenantId, logoAssetB],
    )
    await adminQuery(
      handle,
      `UPDATE site
          SET settings = jsonb_build_object(
            'schemaVersion', 1,
            'defaultLocale', 'en',
            'locales', jsonb_build_array('en', 'zh-CN'),
            'theme', jsonb_build_object(
              'id', 'machinery-midnight',
              'overrides', jsonb_build_object(
                'color', jsonb_build_object('primary', '#93c5fd', 'onPrimary', '#0f172a', 'accent', '#fbbf24', 'onAccent', '#0f172a'),
                'font', jsonb_build_object('heading', 'manrope', 'body', 'manrope')
              )
            )
          )
        WHERE id = $1::uuid AND tenant_id = $2::uuid`,
      [siteId, tenantId],
    )
    const homeV2: PageData = {
      root: { props: { title: 'Zenith V2' } },
      content: [
        buildBlock('Hero', 'hero-v2', { headline: 'V2 Industrial Console Headline' }),
        buildBlock('InquiryForm', 'form-v2', { title: 'V2 Quote Form' }),
      ],
    } as PageData
    await adminQuery(handle, `UPDATE page SET draft_data = $1::jsonb, draft_version = 2 WHERE id = $2::uuid AND tenant_id = $3::uuid`, [
      JSON.stringify({ schemaVersion: 1, locales: { en: homeV2 } }),
      homePageId,
      tenantId,
    ])

    const pubV2 = await triggerExplicitSitePublish(handle.db, sessionRef.current, 'en')
    expect(pubV2.ok).toBe(true)
    if (!pubV2.ok) return

    const v2Html = await readLiveStorefrontText(tenantId, hostname, 'index.html')
    expect(v2Html).toContain(`logo.${shaB}.png`)
    expect(v2Html).toContain('V2 Industrial Console Headline')

    // Roll back to V1!
    const rolledBack = await rollbackSiteRelease(handle.db, sessionRef.current, pubV1.release.id)
    expect(rolledBack.ok).toBe(true)
    if (!rolledBack.ok) return

    // 1) Live compiled storefront must revert to V1's Logo A, V1's Colour A (#1e3a8a), V1's Font A (Noto Serif), and V1's page content
    const rbHtml = await readLiveStorefrontText(tenantId, hostname, 'index.html')
    expect(rbHtml).toContain('V1 Precision Optical Headline')
    expect(rbHtml).toContain(`logo.${shaA}.png`)
    expect(rbHtml).not.toContain(`logo.${shaB}.png`)

    const rbCssHref = /href="\/([^"]+\.css)"/.exec(rbHtml)?.[1]
    if (!rbCssHref) throw new Error('missing rollback stylesheet href')
    const rbCss = await readLiveStorefrontText(tenantId, hostname, rbCssHref)
    expect(rbCss.toLowerCase()).toContain('#1e3a8a')
    expect(rbCss.toLowerCase()).not.toContain('#93c5fd')
    expect(rbCss).toContain('Noto Serif')

    // 2) Active workspace DB theme & brand must also revert to V1's snapshot
    const snapAfterRollback = await loadTemplateSnapshot(handle.db, sessionRef.current)
    expect(snapAfterRollback.themeId).toBe('lighting-studio')
    expect(snapAfterRollback.overrides.color?.primary?.toLowerCase()).toBe('#1e3a8a')
    expect(snapAfterRollback.overrides.font?.heading).toBe('noto-serif')

    const brandAfterRollback = await adminQuery<{ logo_asset_id: string | null; tone: string | null; design_tokens: Record<string, unknown> }>(
      handle,
      `SELECT logo_asset_id, tone, design_tokens FROM brand WHERE tenant_id = $1::uuid`,
      [tenantId],
    )
    expect(brandAfterRollback.rows[0]?.logo_asset_id).toBe(logoAssetA)
    expect(brandAfterRollback.rows[0]?.tone).toBe('PREMIUM')
    expect(brandAfterRollback.rows[0]?.design_tokens).toMatchObject({ primaryColor: '#1e3a8a', fontHeading: 'noto-serif' })
  })

  it('D-67: Use this template (switch_template) materializes promised 8-page draft suite & rearranges HOME blocks while preserving required inquiry blocks & facts without auto-publishing', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111167'
    const userId = '22222222-2222-4222-8222-222222222267'
    const siteId = '33333333-3333-4333-8333-333333333367'
    const homePageId = '44444444-4444-4444-8444-444444444467'
    const factId = '66666666-6666-4666-8666-666666666667'
    const productId = '88888888-8888-4888-8888-888888888867'
    const slug = 'template-switch-d67'
    sessionRef.current = { tenantId, userId }

    await seedTenantWorkspace(handle, {
      tenantId,
      userId,
      siteId,
      slug,
      legalName: 'Titan Heavy Machinery Ltd',
    })

    await handle.db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at, risk_level)
         VALUES ($1::uuid, $2::uuid, 'COMPANY', 'annual_capacity', '{"t":"number","n":50000,"unit":"sets"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', $3::uuid, now(), 'LOW')`,
        [factId, tenantId, userId],
      ),
    )

    await adminQuery(
      handle,
      `INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status, price_display)
       VALUES ($1::uuid, $2::uuid, 'CNC-900', 'CNC-900', '五轴加工中心 CNC-900', 'cnc-900', 'ACTIVE', 'INQUIRY')`,
      [productId, tenantId],
    )

    // Initial site has ONLY a minimal 2-block HOME page (plus a confirmed fact binding) and 0 other pages
    const initialHome: PageData = {
      root: { props: { title: 'Titan Home' } },
      content: [
        buildBlock('Hero', 'merchant-hero-1', { headline: 'Titan 5-Axis CNC Machining Centers' }),
        buildBlock('FactoryStats', 'merchant-stats-1', {
          items: [{ label: 'Annual Output', value: { $fact: factId } }],
        }),
        buildBlock('InquiryForm', 'merchant-rfq-1', { title: 'Request Titan Engineering Quote' }),
      ],
    } as PageData

    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/', 'HOME', 'DRAFT', 1, $4::jsonb)`,
      [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: initialHome, 'zh-CN': initialHome } })],
    )
    await adminQuery(
      handle,
      `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
       VALUES ($1::uuid, $2::uuid, 1, $3::jsonb, 'USER', $4::uuid)`,
      [tenantId, homePageId, JSON.stringify({ schemaVersion: 1, locales: { en: initialHome, 'zh-CN': initialHome } }), userId],
    )

    // 0) switch_template with rearrangeBlocks: false updates theme only without adding extra pages
    const initialSnap = await loadTemplateSnapshot(handle.db, sessionRef.current)
    await saveSiteTemplate(handle.db, sessionRef.current, siteId, {
      themeId: 'appliance-minimal',
      mode: 'switch_template',
      inquiryAccentPreset: 'emerald',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
      baseUpdatedAt: initialSnap.updatedAt,
    })
    const beforeRearrangeCount = await adminQuery<{ n: number }>(
      handle,
      `SELECT count(*)::int AS n FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid`,
      [tenantId, siteId],
    )
    expect(beforeRearrangeCount.rows[0]?.n).toBe(1)

    const beforeSnap = await loadTemplateSnapshot(handle.db, sessionRef.current)
    const switchRes = await saveSiteTemplate(handle.db, sessionRef.current, siteId, {
      themeId: 'machinery-midnight',
      templateSlug: 'machinery-midnight',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
      baseUpdatedAt: beforeSnap.updatedAt,
    })
    expect(switchRes.ok).toBe(true)
    expect(switchRes.themeId).toBe('machinery-midnight')

    // 1) All 8 promised template suite routes must now exist in draft `page` rows
    const pagesRes = await adminQuery<{
      id: string
      route: string
      page_type: string
      status: string
      draft_version: number
      draft_data: { schemaVersion: number; locales: Record<string, PageData> }
    }>(
      handle,
      `SELECT id, route, page_type, status, draft_version, draft_data
         FROM page
        WHERE tenant_id = $1::uuid AND site_id = $2::uuid
        ORDER BY route ASC`,
      [tenantId, siteId],
    )

    const routes = pagesRes.rows.map((r) => r.route)
    expect(routes).toEqual(expect.arrayContaining(['/', '/certifications', '/contact', '/factory', '/oem', '/products', '/products/flagship', '/resources']))

    // 2) Every materialized page draft must pass fromPuckData in both en and zh-CN
    for (const pRow of pagesRes.rows) {
      expect(pRow.status).toBe('DRAFT')
      for (const loc of ['en', 'zh-CN']) {
        const doc = pRow.draft_data.locales[loc]
        expect(doc, `missing locale ${loc} on ${pRow.route}`).toBeTruthy()
        const parsed = fromPuckData(doc, FULL_BLOCK_REGISTRY)
        expect(parsed.ok, `${pRow.route} (${loc}): ${parsed.ok ? '' : parsed.issues.join('; ')}`).toBe(true)
      }
    }

    // 3) HOME must be rearranged with machinery template blocks while preserving merchant Hero, confirmed $fact, and required InquiryForm
    const homeRow = pagesRes.rows.find((r) => r.route === '/')
    if (!homeRow) throw new Error('missing HOME row after switch_template')
    expect(homeRow.draft_version).toBe(2)
    const homeEn = homeRow.draft_data.locales.en
    if (!homeEn) throw new Error('missing en locale on HOME row')
    const homeBlockTypes = homeEn.content.map((b) => b.type)
    expect(homeBlockTypes.length).toBeGreaterThan(6)
    expect(homeBlockTypes).toEqual(
      expect.arrayContaining(['Announcement', 'Hero', 'FactoryStats', 'ProductGrid', 'Testimonials', 'GlobalTrade', 'InquiryForm']),
    )
    expect(homeEn.content.find((b) => (b.props as { id?: string }).id === 'merchant-hero-1')?.props).toMatchObject({
      headline: 'Titan 5-Axis CNC Machining Centers',
    })
    expect(JSON.stringify(homeEn)).toContain(factId)
    expect(homeEn.content.find((b) => (b.props as { id?: string }).id === 'merchant-rfq-1')).toBeTruthy()

    // 4) Never auto-published live
    const siteCheck = await adminQuery<{ current_release_id: string | null }>(handle, `SELECT current_release_id FROM site WHERE id = $1::uuid`, [siteId])
    expect(siteCheck.rows[0]?.current_release_id).toBeNull()
    const releaseCount = await adminQuery<{ n: number }>(handle, `SELECT count(*)::int AS n FROM site_release WHERE tenant_id = $1::uuid`, [tenantId])
    expect(releaseCount.rows[0]?.n).toBe(0)

    // 5) accent_only mode must NOT alter page rows or bump draft_version
    const afterSwitchSnap = await loadTemplateSnapshot(handle.db, sessionRef.current)
    await saveSiteTemplate(handle.db, sessionRef.current, siteId, {
      themeId: 'machinery-midnight',
      mode: 'accent_only',
      inquiryAccentPreset: 'amber',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
      baseUpdatedAt: afterSwitchSnap.updatedAt,
    })
    const homeAfterAccent = await adminQuery<{ draft_version: number }>(handle, `SELECT draft_version FROM page WHERE id = $1::uuid`, [homePageId])
    expect(homeAfterAccent.rows[0]?.draft_version).toBe(2)

    // 6) Explicit publish after switching template compiles all 8 pages cleanly AND renders merchant ACTIVE product on /products
    const published = await triggerExplicitSitePublish(handle.db, sessionRef.current, 'en')
    expect(published.ok).toBe(true)
    const hostname = `${slug}.sites.neutral-host.test`
    const productsHtml = await readLiveStorefrontText(tenantId, hostname, 'products/index.html')
    expect(productsHtml).toContain('CNC-900')
  })

  it('D-71 & D-72 edge cases: offline demo preview fallback and legacy hidden:false draft blocks compile cleanly', async () => {
    // 1) Tenant with no DB site falls back to demo compile input and still omits hidden blocks cleanly
    sessionRef.current = {
      tenantId: '11111111-1111-4111-8111-111111119991',
      userId: '22222222-2222-4222-8222-222222229991',
    }
    const demo = demoHomePage('en')
    const hiddenDemo = toggleHidden(demo, 'demo-home-hero', requiredBlockIdsOf(demo))
    const offlinePreview = await previewAction(hiddenDemo, 'en')
    expect(offlinePreview.ok, offlinePreview.ok ? '' : offlinePreview.message).toBe(true)
    if (offlinePreview.ok) {
      expect(offlinePreview.html).not.toContain('Demo storefront (sample content)')
      expect(offlinePreview.html).toContain('Send an inquiry')
    }

    // 2) Legacy draft already containing `hidden: false` on a block previews without unrecognized key error
    const legacyFalseDemo = structuredClone(demo) as unknown as { content: { props: Record<string, unknown> }[] }
    const firstBlock = legacyFalseDemo.content[0]
    if (!firstBlock) throw new Error('missing first demo block')
    firstBlock.props.hidden = false
    const legacyPreview = await previewAction(legacyFalseDemo, 'en')
    expect(legacyPreview.ok, legacyPreview.ok ? '' : legacyPreview.message).toBe(true)
    if (legacyPreview.ok) {
      expect(legacyPreview.html).toContain('Demo storefront (sample content)')
    }
  })

  it('D-22 edge cases: editor atomic publish rollback clears later logo/overrides when V1 had none, and legacy specJson without visual snapshot rolls back compatibly', async () => {
    const tenantId = '11111111-1111-4111-8111-111111119922'
    const userId = '22222222-2222-4222-8222-222222229922'
    const siteId = '33333333-3333-4333-8333-333333339922'
    const homePageId = '44444444-4444-4444-8444-444444449922'
    const logoAssetB = '77777777-7777-4777-8777-777777779902'
    const slug = 'rollback-edge-d22'
    sessionRef.current = { tenantId, userId }

    await seedTenantWorkspace(handle, {
      tenantId,
      userId,
      siteId,
      slug,
      legalName: 'nordic-beam-ltd',
    })

    const homeV1: PageData = {
      root: { props: { title: 'Nordic V1' } },
      content: [
        buildBlock('Hero', 'nb-hero-1', { headline: 'Nordic V1 No Logo Headline' }),
        buildBlock('InquiryForm', 'nb-form-1', { title: 'Nordic V1 Form' }),
      ],
    } as PageData
    await adminQuery(
      handle,
      `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, $3::uuid, '/', 'HOME', 'DRAFT', 1, $4::jsonb)`,
      [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: homeV1 } })],
    )
    await adminQuery(
      handle,
      `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
       VALUES ($1::uuid, $2::uuid, 1, $3::jsonb, 'USER', $4::uuid)`,
      [tenantId, homePageId, JSON.stringify({ schemaVersion: 1, locales: { en: homeV1 } }), userId],
    )

    // V1 published via editor publishReleaseAction with NO brand row / NO logo / NO theme overrides
    const pubV1 = await publishReleaseAction(homeV1, 'en', { siteId, pageId: homePageId, expectedDraftVersion: 1 })
    expect(pubV1.ok, pubV1.ok ? '' : JSON.stringify(pubV1)).toBe(true)
    if (!pubV1.ok) return

    // V2 adds Logo B and overrides
    const bundle = getDefaultStorefrontPublishBundle()
    if (!bundle) throw new Error('default storefront publish bundle unavailable')
    const shaB = createHash('sha256').update(PNG_LOGO_B).digest('hex')
    await bundle.storage.putObject({ tenantId, path: 'brand-logos/edge-b.png', body: PNG_LOGO_B, contentType: 'image/png' })
    await adminQuery(
      handle,
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
       VALUES ($1::uuid, $2::uuid, 'IMAGE', 'UPLOADED', 'brand-logos/edge-b.png', 'image/png', $3, $4, 2, 2)`,
      [logoAssetB, tenantId, PNG_LOGO_B.byteLength, shaB],
    )
    await adminQuery(
      handle,
      `INSERT INTO brand (tenant_id, logo_asset_id, design_tokens, tone)
       VALUES ($1::uuid, $2::uuid, '{"accent":"#92400e"}'::jsonb, 'FRIENDLY')`,
      [tenantId, logoAssetB],
    )
    await adminQuery(
      handle,
      `UPDATE site
          SET settings = settings || jsonb_build_object(
            'theme', jsonb_build_object(
              'id', 'appliance-minimal',
              'overrides', jsonb_build_object('color', jsonb_build_object('accent', '#92400e', 'onAccent', '#ffffff'))
            )
          )
        WHERE id = $1::uuid AND tenant_id = $2::uuid`,
      [siteId, tenantId],
    )
    const pubV2 = await publishReleaseAction(homeV1, 'en', { siteId, pageId: homePageId, expectedDraftVersion: 1 })
    expect(pubV2.ok).toBe(true)
    if (!pubV2.ok) return

    const hostname = `${slug}.sites.neutral-host.test`
    expect(await readLiveStorefrontText(tenantId, hostname, 'index.html')).toContain(`logo.${shaB}.png`)

    // Roll back to V1 -> clears Logo B and reverts theme to lighting-studio with empty overrides
    const rb1 = await rollbackSiteRelease(handle.db, sessionRef.current, pubV1.releaseId)
    expect(rb1.ok).toBe(true)
    expect(await readLiveStorefrontText(tenantId, hostname, 'index.html')).not.toContain(`logo.${shaB}.png`)
    const snap = await loadTemplateSnapshot(handle.db, sessionRef.current)
    expect(snap.themeId).toBe('lighting-studio')
    expect(snap.overrides).toEqual({})

    // Strip theme & brand from V2's spec_version to simulate a legacy release spec, then roll back to V2 -> backward-compatible!
    await adminQuery(handle, `UPDATE site_spec_version SET spec = spec - 'theme' - 'brand' WHERE id = $1::uuid`, [pubV2.specVersionId])
    const rbLegacy = await rollbackSiteRelease(handle.db, sessionRef.current, pubV2.releaseId)
    expect(rbLegacy.ok).toBe(true)
  })
})
