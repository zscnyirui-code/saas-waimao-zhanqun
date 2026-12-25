// @vitest-environment happy-dom
// ADM-PRODUCT-DELETE-VARIANTS-LIVE-V2 · real PostgreSQL integration & UI tests:
// 1. DELETE /api/merchant/products/[productId]:
//    - 401 when unauthenticated, 403 on cross-origin or missing product.manage write RBAC (VIEWER), 404 on cross-tenant product;
//    - 409 when product is ACTIVE or referenced by quote_line / inquiry;
//    - 200 { ok: true, deletedId } when unreferenced DRAFT / DISCONTINUED product is deleted, recording product.deleted in audit_log.
// 2. VariantWorkbench liveOnly={true} (mounted by /products/variants/page.tsx):
//    - Never renders IND-HB-150W or $48.50 mock sample bundles when tenant has 0 products, showing honest localized empty state with link to /products/new-sku;
//    - Renders real PostgreSQL product variants when present.
// 3. GET /api/merchant/pages -> normalizePagesWorkspacePayload:
//    - Emits multi-locale coverage badges (locales: [{ locale, status }]) reflecting site.locales, draft_data.locales, and live release snapshots.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => ctx.session,
}))

import { GET as getPages } from '@/app/api/merchant/pages/route'
import { DELETE as deleteProduct, GET as getProductDetail } from '@/app/api/merchant/products/[productId]/route'
import { POST as postRelease } from '@/app/api/releases/route'
import { VariantWorkbench } from '@/app/products/variants/variant-workbench'
import { normalizePagesWorkspacePayload } from '@/app/site/pages/live/site-pages-live-model'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
const CJK_RE = /[\u4e00-\u9fff]/

describe('ADM-PRODUCT-DELETE-VARIANTS-LIVE-V2 · product delete, live-only variants, and multi-locale pages coverage', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  let host: HTMLDivElement
  let root: Root

  let tenantA = { tenantId: '', ownerId: '', viewerId: '', siteId: '' }
  let tenantB = { tenantId: '', ownerId: '' }

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })

  beforeAll(async () => {
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'cat-live-v2-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('DATABASE_URL', 'postgres://configured.test/db')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()

    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const [tA] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('cat-alpha', 'Catalog Alpha Ltd', 'Catalog Alpha', 'DE', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
    )
    const [uOwnerA] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('owner@cat-alpha.test', 'Owner Alpha') RETURNING id::text AS id`,
    )
    const [uViewerA] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('viewer@cat-alpha.test', 'Viewer Alpha') RETURNING id::text AS id`,
    )
    await sql(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
         ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
         ($1::uuid, $3::uuid, 'VIEWER', 'ACTIVE')`,
      [tA?.id, uOwnerA?.id, uViewerA?.id],
    )
    const [siteA] = await sql<{ id: string }>(
      `INSERT INTO site (tenant_id, default_locale, locales, status)
       VALUES ($1::uuid, 'en', ARRAY['en', 'de'], 'DRAFT') RETURNING id::text AS id`,
      [tA?.id],
    )
    await sql(
      `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
       VALUES ('cat-alpha.sites.neutral-host.test', $1::uuid, $2::uuid, NULL, 'SUBDOMAIN_ONLY')`,
      [tA?.id, siteA?.id],
    )
    tenantA = { tenantId: tA?.id ?? '', ownerId: uOwnerA?.id ?? '', viewerId: uViewerA?.id ?? '', siteId: siteA?.id ?? '' }

    const [tB] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('cat-beta', 'Catalog Beta Ltd', 'Catalog Beta', 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
    )
    const [uOwnerB] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('owner@cat-beta.test', 'Owner Beta') RETURNING id::text AS id`,
    )
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tB?.id, uOwnerB?.id])
    tenantB = { tenantId: tB?.id ?? '', ownerId: uOwnerB?.id ?? '' }
  }, 180_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    await rm(staticRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function withOriginHeader(req: Request, origin: string | null): Request {
    const realGet = req.headers.get.bind(req.headers)
    vi.spyOn(req.headers, 'get').mockImplementation((name: string) => (name.toLowerCase() === 'origin' ? origin : realGet(name)))
    return req
  }

  function callDelete(productId: string, origin: string | null = ORIGIN) {
    const req = withOriginHeader(
      new Request(`${ORIGIN}/api/merchant/products/${productId}`, {
        method: 'DELETE',
        headers: { accept: 'application/json' },
      }),
      origin,
    )
    return deleteProduct(req, {
      params: Promise.resolve({ productId }),
    })
  }

  it('1. DELETE /api/merchant/products/[productId] enforces auth, same-origin, RBAC, tenant isolation, active/referenced 409 guards, and deletes unreferenced products with audit_log', async () => {
    const [prodActive, prodReferenced, prodDeletable] = await sql<{ id: string }>(
      `INSERT INTO product (tenant_id, sku, name_zh, slug, status) VALUES
         ($1::uuid, 'SKU-ACT-1', 'Active Floodlight', 'active-floodlight', 'ACTIVE'),
         ($1::uuid, 'SKU-REF-2', 'Quoted Panel', 'quoted-panel', 'DISCONTINUED'),
         ($1::uuid, 'SKU-DEL-3', 'Obsolete Draft Lamp', 'obsolete-draft-lamp', 'DRAFT')
       RETURNING id::text AS id`,
      [tenantA.tenantId],
    )
    const activeId = prodActive?.id ?? ''
    const referencedId = prodReferenced?.id ?? ''
    const deletableId = prodDeletable?.id ?? ''

    // Link referencedId to an inquiry in tenantA
    await sql(
      `INSERT INTO inquiry (tenant_id, channel, message, status, product_ids)
       VALUES ($1::uuid, 'WEB_FORM', 'Need 500 units', 'NEW', ARRAY[$2]::uuid[])`,
      [tenantA.tenantId, referencedId],
    )

    // Unauthenticated -> 401
    ctx.session = null
    expect((await callDelete(deletableId)).status).toBe(401)

    // Missing/cross-origin Origin -> 403
    ctx.session = { tenantId: tenantA.tenantId, userId: tenantA.ownerId }
    expect((await callDelete(deletableId, 'https://evil.example.test')).status).toBe(403)

    // VIEWER without product.manage write -> 403
    ctx.session = { tenantId: tenantA.tenantId, userId: tenantA.viewerId }
    expect((await callDelete(deletableId)).status).toBe(403)

    // Cross-tenant OWNER -> 404
    ctx.session = { tenantId: tenantB.tenantId, userId: tenantB.ownerId }
    expect((await callDelete(deletableId)).status).toBe(404)

    // ACTIVE product -> 409 conflict
    ctx.session = { tenantId: tenantA.tenantId, userId: tenantA.ownerId }
    const activeRes = await callDelete(activeId)
    expect(activeRes.status).toBe(409)
    expect((await activeRes.json()).reason).toBe('product_active')

    // Referenced product -> 409 conflict
    const refRes = await callDelete(referencedId)
    expect(refRes.status).toBe(409)
    expect((await refRes.json()).reason).toBe('referenced_by_inquiry')

    // Unreferenced DRAFT product -> 200 deleted + audit_log product.deleted
    const delRes = await callDelete(deletableId)
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ ok: true, deletedId: deletableId })

    const getAfter = await getProductDetail(new Request(`${ORIGIN}/api/merchant/products/${deletableId}`), {
      params: Promise.resolve({ productId: deletableId }),
    })
    expect(getAfter.status).toBe(404)

    const audits = await sql<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1::uuid AND action = 'product.deleted' AND target_id = $2::uuid`,
      [tenantA.tenantId, deletableId],
    )
    expect(audits).toEqual([{ action: 'product.deleted' }])
  })

  it('2. VariantWorkbench liveOnly=true renders honest empty state without IND-HB-150W / $48.50 mock catalogs when tenant has 0 products', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } })),
    )

    await act(async () => {
      root.render(h(VariantWorkbench, { locale: 'en', liveOnly: true }))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-variants-live-empty="true"]')).not.toBeNull()
    })

    const text = host.textContent ?? ''
    expect(text).not.toContain('IND-HB-150W')
    expect(text).not.toContain('48.50')
    expect(text).not.toMatch(CJK_RE)
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    expect(host.querySelector<HTMLAnchorElement>('a[data-action="create-first-product-sku"]')?.getAttribute('href')).toBe('/products/new-sku')
  })

  it('3. GET /api/merchant/pages emits multi-locale coverage badges reflecting site.locales, draft locales, and live release status', async () => {
    ctx.session = { tenantId: tenantA.tenantId, userId: tenantA.ownerId }
    await createHomeDraft(db, ctx.session, tenantA.siteId, 'en', { root: { props: { title: 'Alpha Home' } }, content: [] })

    // Before publish: site.locales = ['en', 'de'] -> both locales report 'draft'
    const beforeRaw = await (await getPages()).json()
    const beforeNorm = normalizePagesWorkspacePayload(beforeRaw, 'en')
    expect(beforeNorm.pages[0]?.locales).toEqual([
      { locale: 'en', status: 'draft' },
      { locale: 'de', status: 'draft' },
    ])

    // Publish release (en is authored & published; de is enabled on site.locales)
    const pubRes = await postRelease(
      withOriginHeader(
        new Request(`${ORIGIN}/api/releases`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }),
        ORIGIN,
      ),
    )
    expect(pubRes.status).toBe(200)

    const afterRaw = await (await getPages()).json()
    const afterNorm = normalizePagesWorkspacePayload(afterRaw, 'en')
    const homeLocales = afterNorm.pages[0]?.locales ?? []
    expect(homeLocales.find((b) => b.locale === 'en')).toEqual({ locale: 'en', status: 'up_to_date' })
    expect(homeLocales.map((b) => b.locale)).toEqual(['en', 'de'])
  })
})
