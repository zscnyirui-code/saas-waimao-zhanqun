// Review follow-up for #79 and #7: a hidden price stays off the compiled public site, AI provenance is never lost
// on re-upload, and an uploaded file lives in the configured storage rather than in this process.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createStaticSiteRenderer } from '@platform/renderer'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT as putUpload, POST as startUpload } from '@/app/api/merchant/assets/uploads/route'
import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { PATCH as patchPricing } from '@/app/api/merchant/products/[productId]/pricing/route'
import { readAssetImage } from '@/server/brand-store'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64')
/** 735.19 / 612.47 appear nowhere else, so any hit in the compiled site is the price. */
const PRICE_RE = /735[.,]?19|612[.,]?47/
const TIERED = {
  mode: 'TIERED_PUBLIC',
  currency: 'USD',
  tiers: [
    { minQty: 100, unitPriceMinor: 73_519 },
    { minQty: 500, unitPriceMinor: 61_247 },
  ],
  rangeMinMinor: null,
  rangeMaxMinor: null,
  validUntil: '2099-06-30',
}
const RANGE = { ...TIERED, mode: 'RANGE_REFERENCE', tiers: [], rangeMinMinor: 61_247, rangeMaxMinor: 73_519 }

interface Workspace {
  tenantId: string
  userId: string
  siteId: string
  productId: string
}

describe('product pricing and direct upload: review fixes', () => {
  let tdb: TestDb
  let db: Db
  let storageRoot: string

  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(): Promise<Workspace> {
    const id = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''
    const slug = `ws-${randomUUID().slice(0, 8)}`
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
    const productId = await id("INSERT INTO product (tenant_id, name_zh, slug, sku, status) VALUES ($1, 'Downlight', 'downlight', 'DL-1', 'ACTIVE')", [
      tenantId,
    ])
    await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES (app_tenant_id(), 'PRODUCT', $1, 'wattage', '{"t":"number","n":483.7,"unit":"W"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', app_user_id(), now())`,
        [productId],
      ),
    )
    return { tenantId, userId, siteId, productId }
  }

  async function patch(ws: Workspace, route: typeof patchBasic, name: string, body: unknown): Promise<void> {
    ctx.session = { tenantId: ws.tenantId, userId: ws.userId }
    const res = await route(
      new Request(`${ORIGIN}/api/merchant/products/${ws.productId}/${name}`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ productId: ws.productId }) },
    )
    expect(res.status).toBe(200)
  }

  /** Every text file of the site a visitor would get: pages, catalog, search index, structured data. */
  async function compiled(ws: Workspace): Promise<{ priced: string[]; all: string }> {
    const session = { tenantId: ws.tenantId, userId: ws.userId }
    const site = await assembleMerchantSiteSpecFromDb({ db, session, siteId: ws.siteId, activeLocale: 'en' })
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({ repos: createPgDatabaseRepositories(db), session, siteSpec: site.siteSpec })
    const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
      tenantId: ws.tenantId,
      releaseId: randomUUID(),
      baseUrl: 'https://shop.sites.neutral-host.test',
      trustLevel: site.trustLevel,
      servingState: site.servingState,
      today: new Date().toISOString().slice(0, 10),
      site: site.siteSpec,
      theme: site.theme,
      confirmedFacts,
      assets: site.assets,
      buyerPages: site.buyerPages,
    })
    const texts = Object.entries(files).map(([name, file]) => [name, String(file.content)] as const)
    return { priced: texts.filter(([, text]) => PRICE_RE.test(text)).map(([name]) => name), all: texts.map(([, text]) => text).join('\n') }
  }

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), 'adm-upload-review-'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', storageRoot)
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
  }, 120_000)

  beforeEach(() => resetDefaultStorefrontPublishBundle())

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    await rm(storageRoot, { recursive: true, force: true })
  })

  describe('a price switched to inquiry leaves the public site', () => {
    const hide: Record<string, (ws: Workspace) => Promise<unknown>> = {
      'for one product': (ws) => patch(ws, patchBasic, 'basic', { priceDisplay: 'INQUIRY' }),
      'for the whole workspace': (ws) => sql("INSERT INTO product_setting (tenant_id, price_display) VALUES ($1, 'INQUIRY')", [ws.tenantId]),
    }
    for (const [scope, apply] of Object.entries(hide)) {
      for (const pricing of [TIERED, RANGE]) {
        it(`${scope}, ${pricing.mode}`, async () => {
          const ws = await workspace()
          await patch(ws, patchPricing, 'pricing', pricing)
          const open = await compiled(ws)
          expect(open.priced.some((name) => name.includes('downlight'))).toBe(true)

          await apply(ws)
          const hidden = await compiled(ws)
          expect(hidden.priced).toEqual([])
          // Only the price goes; the product and its other facts stay.
          expect([open.all.includes('483.7'), hidden.all.includes('483.7')]).toEqual([true, true])
        })
      }
    }
  })

  describe('uploads', () => {
    async function upload(ws: Workspace, originKind: 'uploaded' | 'ai_generated'): Promise<void> {
      ctx.session = { tenantId: ws.tenantId, userId: ws.userId }
      const created = await startUpload(
        new Request(`${ORIGIN}/api/merchant/assets/uploads`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ fileName: 'lamp.png', mimeType: 'image/png', sizeBytes: PNG.byteLength, group: 'product', originKind }),
        }),
      )
      expect(created.ok).toBe(true)
      const plan = (await created.json()) as { uploadUrl: string; uploadHeaders: Record<string, string> }
      const stored = await putUpload(
        new Request(ORIGIN + plan.uploadUrl, {
          method: 'PUT',
          headers: { origin: ORIGIN, 'content-type': 'image/png', ...plan.uploadHeaders },
          body: new Uint8Array(PNG),
        }),
      )
      expect(stored.ok).toBe(true)
    }
    const origins = async (ws: Workspace) =>
      (await sql<{ origin: string }>('SELECT origin FROM asset WHERE tenant_id = $1', [ws.tenantId])).map((row) => row.origin)
    const readBack = async (ws: Workspace) => {
      const id = (await sql<{ id: string }>('SELECT id FROM asset WHERE tenant_id = $1', [ws.tenantId]))[0]?.id ?? ''
      const image = await readAssetImage(db, { tenantId: ws.tenantId, userId: ws.userId }, id)
      return image ? Buffer.from(image.bytes).equals(PNG) : null
    }

    it('the same file declared AI-generated later is marked AI-generated', async () => {
      const ws = await workspace()
      await upload(ws, 'uploaded')
      expect(await origins(ws)).toEqual(['UPLOADED'])
      await upload(ws, 'ai_generated')
      expect(await origins(ws)).toEqual(['AI_GENERATED'])
    })

    it('an AI-generated file sent again as a real photo stays AI-generated', async () => {
      const ws = await workspace()
      await upload(ws, 'ai_generated')
      await upload(ws, 'uploaded')
      expect(await origins(ws)).toEqual(['AI_GENERATED'])
    })

    it('a file can be read back after a restart', async () => {
      const ws = await workspace()
      await upload(ws, 'uploaded')
      resetDefaultStorefrontPublishBundle()
      expect(await readBack(ws)).toBe(true)
    })

    it('this process keeps no copy: when the storage directory is emptied the file is gone', async () => {
      const ws = await workspace()
      await upload(ws, 'uploaded')
      expect(await readBack(ws)).toBe(true)
      await rm(storageRoot, { recursive: true, force: true })
      await mkdir(storageRoot, { recursive: true })
      expect(await readBack(ws)).toBeNull()
    })
  })
})
