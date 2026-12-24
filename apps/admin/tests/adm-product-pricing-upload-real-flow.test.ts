// Page items #79 /products/variants, #77 /products/new-sku, #7 /assets/direct-upload: the calls these pages make,
// through the real route handlers, the real `admin` database entry and the pages' own response readers.
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as readAlt } from '@/app/api/merchant/assets/[assetId]/alt/[locale]/route'
import { GET as listAssets } from '@/app/api/merchant/assets/route'
import { GET as listProducts } from '@/app/api/merchant/products/route'
import {
  type DirectAssetOriginKind,
  normalizeAssetsCatalogPayload,
  normalizePresignedUploadResponse,
} from '@/app/assets/direct-upload/asset-direct-upload-model'
import { normalizeLiveProductsPayload } from '@/app/products/variants/variant-price-validity-model'
import { readAssetImage } from '@/server/brand-store'

const ORIGIN = 'https://admin.neutral-host.test'
const API = path.resolve(__dirname, '../src/app/api/merchant')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64')
const OTHER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT'
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** Loaded by path so one missing route fails its own cases, not the whole file. */
async function handler(route: string, method: Method): Promise<Handler> {
  const file = path.join(API, route, 'route.ts')
  expect(existsSync(file), `the page calls ${method} ${route}, but it has no server route`).toBe(true)
  const found = ((await import(/* @vite-ignore */ file)) as Partial<Record<Method, Handler>>)[method]
  if (!found) throw new Error(`${route} does not handle ${method}`)
  return found
}

const TIERED = {
  mode: 'TIERED_PUBLIC',
  currency: 'USD',
  tiers: [
    { minQty: 100, unitPriceMinor: 1850 },
    { minQty: 500, unitPriceMinor: 1620 },
  ],
  rangeMinMinor: null,
  rangeMaxMinor: null,
  validUntil: '2099-06-30',
}
const RANGE = { mode: 'RANGE_REFERENCE', currency: 'EUR', tiers: [], rangeMinMinor: 640, rangeMaxMinor: 891, validUntil: '2099-03-31' }

describe('product pricing, copy drafting and direct upload', () => {
  let tdb: TestDb
  let storageRoot: string
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const products: Record<string, string> = {}

  const as = (who: string) => {
    ctx.session = people[who] ?? null
  }
  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const count = async (from: string, params: unknown[] = []) => Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`, params))[0]?.n)
  const productId = (slug: string) => {
    const id = products[slug]
    if (!id) throw new Error(slug)
    return id
  }
  const send = (url: string, method: Method, body: unknown) =>
    new Request(ORIGIN + url, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), 'adm-direct-upload-'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('APP_PROFILE', 'local')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const id = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''
    for (const slug of ['acme', 'other']) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      for (const role of ['OWNER', 'EDITOR', 'SALES']) {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${role.toLowerCase()}@${slug}.test`, `${role} ${slug}`])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        people[`${slug}:${role}`] = { tenantId, userId }
      }
      for (const item of ['downlight', 'panel', 'spot', 'copy']) {
        products[`${slug}-${item}`] = await id("INSERT INTO product (tenant_id, name_zh, slug, sku) VALUES ($1, '灯具', $2, $2)", [tenantId, `${slug}-${item}`])
      }
    }
  }, 120_000)

  beforeEach(() => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', storageRoot)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    await rm(storageRoot, { recursive: true, force: true })
  })

  describe('#79 price and validity', () => {
    const PRICING = 'products/[productId]/pricing'
    const save = async (who: string, id: string, body: unknown) => {
      const patch = await handler(PRICING, 'PATCH')
      as(who)
      return patch(send(`/api/merchant/products/${id}/pricing`, 'PATCH', body), { params: Promise.resolve({ productId: id }) })
    }
    const read = async (who: string, id: string) => {
      const get = await handler(PRICING, 'GET')
      as(who)
      return get(new Request(`${ORIGIN}/api/merchant/products/${id}/pricing`), { params: Promise.resolve({ productId: id }) })
    }
    const shown = async (who: string, id: string) => {
      const res = await read(who, id)
      expect(res.status).toBe(200)
      return ((await res.json()) as { pricing: unknown }).pricing
    }

    it('the page can read the real product list, so it leaves the sample data', async () => {
      as('acme:OWNER')
      const list = normalizeLiveProductsPayload(await (await listProducts(new Request(`${ORIGIN}/api/merchant/products`))).json())
      if (!list.ok) throw new Error('the page cannot read the product list returned by the server')
      expect(list.products.map((p) => p.apiProductId)).toContain(productId('acme-downlight'))
      expect(list.products.map((p) => p.apiProductId)).not.toContain(productId('other-downlight'))
    })

    it('keeps tier prices in minor units with currency and expiry, and shows them to colleagues', async () => {
      const id = productId('acme-downlight')
      expect(await shown('acme:OWNER', id)).toBeNull()
      const saved = await save('acme:OWNER', id, TIERED)
      expect(saved.status).toBe(200)
      expect(await saved.json()).toMatchObject({ pricing: TIERED })
      expect(await shown('acme:OWNER', id)).toMatchObject(TIERED)
      expect(await shown('acme:SALES', id)).toMatchObject(TIERED)
      expect(
        await sql(
          "SELECT currency, min_qty::int AS min_qty, price_minor::int AS price_minor FROM price_tier WHERE product_id = $1 AND kind = 'TIER' ORDER BY min_qty",
          [id],
        ),
      ).toEqual([
        { currency: 'USD', min_qty: 100, price_minor: 1850 },
        { currency: 'USD', min_qty: 500, price_minor: 1620 },
      ])
    })

    it('the public site can use the saved price: a confirmed fact carries it and its expiry', async () => {
      const id = productId('acme-panel')
      expect((await save('acme:EDITOR', id, TIERED)).status).toBe(200)
      const facts = await sql(
        `SELECT DISTINCT f.status, f.confirmed_by, f.valid_until::text AS valid_until
           FROM price_tier pt JOIN fact f ON f.tenant_id = pt.tenant_id AND f.id = pt.fact_id WHERE pt.product_id = $1`,
        [id],
      )
      expect(facts).toEqual([{ status: 'CONFIRMED', confirmed_by: people['acme:EDITOR']?.userId, valid_until: '2099-06-30' }])
      expect(await count('price_tier WHERE product_id = $1 AND fact_id IS NULL', [id])).toBe(0)
    })

    it('a repeated save changes nothing, a new save replaces the old price, and inquiry-only hides it', async () => {
      const id = productId('acme-spot')
      const tenantId = people['acme:OWNER']?.tenantId
      await sql("INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor) VALUES ($1, $2, 'FLOOR', 'USD', 987654)", [tenantId, id])
      expect((await save('acme:OWNER', id, TIERED)).status).toBe(200)
      const facts = await count('fact WHERE product_id = $1', [id])
      for (let i = 0; i < 2; i += 1) expect((await save('acme:OWNER', id, TIERED)).status).toBe(200)
      expect(await count('fact WHERE product_id = $1', [id])).toBe(facts)
      expect(await count("price_tier WHERE product_id = $1 AND kind = 'TIER'", [id])).toBe(2)

      expect((await save('acme:OWNER', id, RANGE)).status).toBe(200)
      expect(await shown('acme:OWNER', id)).toMatchObject(RANGE)

      // The page sends the previous tiers along when switching to inquiry only.
      expect((await save('acme:OWNER', id, { ...TIERED, mode: 'INQUIRY_ONLY', validUntil: null })).status).toBe(200)
      expect(await shown('acme:OWNER', id)).toMatchObject({ mode: 'INQUIRY_ONLY', validUntil: null })
      expect(await sql('SELECT price_display FROM product WHERE id = $1', [id])).toEqual([{ price_display: 'INQUIRY' }])

      expect((await save('acme:OWNER', id, TIERED)).status).toBe(200)
      expect(await shown('acme:OWNER', id)).toMatchObject(TIERED)
      expect(await sql('SELECT price_display FROM product WHERE id = $1', [id])).toEqual([{ price_display: 'AUTO' }])

      // The internal floor price survives every save and is never returned.
      expect(await count("price_tier WHERE product_id = $1 AND kind = 'FLOOR' AND price_minor = 987654", [id])).toBe(1)
      expect(await (await read('acme:OWNER', id)).text()).not.toContain('987654')
    })

    it('refuses invalid prices and keeps the saved one', async () => {
      const id = productId('acme-downlight')
      expect((await save('acme:OWNER', id, TIERED)).status).toBe(200)
      const bad: Record<string, unknown> = {
        'fractional minor units': { ...TIERED, tiers: [{ minQty: 100, unitPriceMinor: 18.5 }] },
        'zero price': { ...TIERED, tiers: [{ minQty: 100, unitPriceMinor: 0 }] },
        'zero quantity': { ...TIERED, tiers: [{ minQty: 0, unitPriceMinor: 1850 }] },
        'same quantity twice': {
          ...TIERED,
          tiers: [
            { minQty: 100, unitPriceMinor: 1850 },
            { minQty: 100, unitPriceMinor: 1620 },
          ],
        },
        'no tiers': { ...TIERED, tiers: [] },
        'reversed range': { ...RANGE, rangeMinMinor: 900 },
        'unknown currency': { ...TIERED, currency: 'usd' },
        'unknown mode': { ...TIERED, mode: 'FREE' },
        'no expiry': { ...TIERED, validUntil: null },
        'impossible date': { ...TIERED, validUntil: '2099-02-30' },
        'date already past': { ...TIERED, validUntil: '2020-01-01' },
      }
      for (const [name, body] of Object.entries(bad)) {
        const res = await save('acme:OWNER', id, body)
        expect(res.status, name).toBe(400)
        expect(await res.json(), name).toMatchObject({ error: 'invalid_input' })
      }
      expect((await save('acme:OWNER', 'not-an-id', TIERED)).status).toBe(400)
      expect(await shown('acme:OWNER', id)).toMatchObject(TIERED)
    })

    it('sales cannot change prices, and another workspace sees and changes nothing', async () => {
      const id = productId('acme-downlight')
      expect((await save('acme:OWNER', id, TIERED)).status).toBe(200)
      const refused = await save('acme:SALES', id, RANGE)
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ error: 'forbidden' })
      expect((await save('nobody', id, RANGE)).status).toBe(401)
      const foreign = await save('other:OWNER', id, RANGE)
      expect(foreign.status).toBe(404)
      expect(await foreign.json()).toMatchObject({ error: 'not_found' })
      expect((await read('other:OWNER', id)).status).toBe(404)
      expect(await shown('other:OWNER', productId('other-downlight'))).toBeNull()
      expect(await shown('acme:OWNER', id)).toMatchObject(TIERED)
    })
  })

  describe('#77 copy drafting', () => {
    const draft = async (who: string, id: string, locale: string, body: unknown = { locale }) => {
      const post = await handler('products/[productId]/copy/[locale]/ai-draft', 'POST')
      as(who)
      return post(send(`/api/merchant/products/${id}/copy/${locale}/ai-draft`, 'POST', body), { params: Promise.resolve({ productId: id, locale }) })
    }

    beforeEach(() => {
      for (const key of ['AI_GATEWAY_API_KEY', 'AI_GATEWAY_BASE_URL', 'AI_GATEWAY_MODEL']) vi.stubEnv(key, '')
    })

    it('says drafting is unavailable when no model is configured, and writes no copy', async () => {
      const id = productId('acme-copy')
      const res = await draft('acme:OWNER', id, 'en')
      expect(res.status).toBe(503)
      const body = (await res.json()) as Record<string, unknown>
      expect(body).toMatchObject({ error: 'external_unavailable', reason: 'model_unconfigured' })
      expect(body).not.toHaveProperty('copy')
      expect(await count('product_copy WHERE product_id = $1', [id])).toBe(0)
    })

    it('refuses sales, signed-out visitors, another workspace and unknown languages', async () => {
      const id = productId('acme-copy')
      expect((await draft('acme:SALES', id, 'en')).status).toBe(403)
      expect((await draft('nobody', id, 'en')).status).toBe(401)
      expect((await draft('other:OWNER', id, 'en')).status).toBe(404)
      expect((await draft('acme:OWNER', id, 'xx')).status).toBe(400)
      expect((await draft('acme:OWNER', id, 'en', { locale: 'zh-CN' })).status).toBe(400)
    })
  })

  describe('#7 direct upload', () => {
    const UPLOADS = 'assets/uploads'
    interface Picked {
      fileName: string
      mimeType: string
      bytes: Buffer
      group: 'product' | 'factory' | 'certificate' | 'general'
      originKind: DirectAssetOriginKind
    }
    const lamp: Picked = { fileName: 'lamp front.png', mimeType: 'image/png', bytes: PNG, group: 'factory', originKind: 'uploaded' }

    const announce = async (who: string, file: Picked, sizeBytes = file.bytes.byteLength) => {
      const post = await handler(UPLOADS, 'POST')
      as(who)
      const { bytes: _bytes, ...meta } = file
      return post(send('/api/merchant/assets/uploads', 'POST', { ...meta, sizeBytes }), { params: Promise.resolve({}) })
    }
    /** Announce, then send the bytes where the server says, exactly as the page does. */
    const upload = async (who: string, file: Picked): Promise<Response> => {
      const created = await announce(who, file)
      if (!created.ok) return created
      const plan = normalizePresignedUploadResponse(await created.json(), { ...file, sizeBytes: file.bytes.byteLength })
      expect(plan.uploadUrl).toMatch(/^\/api\/merchant\/assets\/uploads(\?|$)/)
      expect(plan.uploadMethod).toBe('PUT')
      const put = await handler(UPLOADS, 'PUT')
      as(who)
      return put(
        new Request(ORIGIN + plan.uploadUrl, {
          method: 'PUT',
          headers: { origin: ORIGIN, 'content-type': file.mimeType, ...plan.uploadHeaders },
          body: new Uint8Array(file.bytes),
        }),
        { params: Promise.resolve({}) },
      )
    }
    const listed = async (who: string) => {
      as(who)
      const res = await listAssets()
      expect(res.status).toBe(200)
      const outcome = normalizeAssetsCatalogPayload(await res.json(), res.status)
      if (outcome.kind !== 'ready') throw new Error(outcome.kind)
      return outcome.assets
    }
    const assetsOf = (who: string) => count('asset WHERE tenant_id = $1', [people[who]?.tenantId])

    it('stores the file, lists it with its real details, and only once when sent again', async () => {
      expect(await listed('acme:OWNER')).toEqual([])
      for (let i = 0; i < 3; i += 1) expect((await upload('acme:OWNER', lamp)).ok).toBe(true)

      const assets = await listed('acme:OWNER')
      expect(assets).toHaveLength(1)
      const asset = assets[0]
      expect(asset).toMatchObject({ fileName: 'lamp front.png', mimeType: 'image/png', sizeBytes: PNG.byteLength, group: 'factory', originKind: 'uploaded' })

      // The listed id is the one the alt-text dialog uses, and the stored bytes are the uploaded ones.
      const assetId = asset?.id ?? ''
      const owner = people['acme:OWNER']
      if (!owner) throw new Error('owner')
      const alt = await readAlt(new Request(`${ORIGIN}/api/merchant/assets/${assetId}/alt/en`), { params: Promise.resolve({ assetId, locale: 'en' }) })
      expect(alt.status).toBe(200)
      const stored = await readAssetImage(await ctx.getDb(), owner, assetId)
      expect(Buffer.from(stored?.bytes ?? []).equals(PNG)).toBe(true)
    })

    it('keeps workspaces apart, even for the same file', async () => {
      expect(await listed('other:OWNER')).toEqual([])
      expect((await upload('other:OWNER', { ...lamp, fileName: 'ours.png' })).ok).toBe(true)
      expect((await listed('other:OWNER')).map((a) => a.fileName)).toEqual(['ours.png'])
      expect((await listed('acme:OWNER')).map((a) => a.fileName)).toEqual(['lamp front.png'])
    })

    it('accepts a PDF certificate and never lists an AI picture as a real photo', async () => {
      expect(
        (await upload('acme:EDITOR', { fileName: 'ce.pdf', mimeType: 'application/pdf', bytes: PDF, group: 'certificate', originKind: 'uploaded' })).ok,
      ).toBe(true)
      expect((await upload('acme:EDITOR', { ...lamp, fileName: 'scene.png', bytes: OTHER_PNG, group: 'general', originKind: 'ai_generated' })).ok).toBe(true)
      const byName = new Map((await listed('acme:EDITOR')).map((a) => [a.fileName, a]))
      expect(byName.get('ce.pdf')).toMatchObject({ mimeType: 'application/pdf', group: 'certificate', isImage: false })
      expect(byName.get('scene.png')).toMatchObject({ originKind: 'ai_generated', isAiGenerated: true, group: 'general' })
      expect(await sql("SELECT origin, kind FROM asset WHERE tenant_id = $1 AND mime_type = 'application/pdf'", [people['acme:OWNER']?.tenantId])).toEqual([
        { origin: 'UPLOADED', kind: 'DOCUMENT' },
      ])
    })

    it('refuses unsupported, disguised, empty and oversized files, and stores none of them', async () => {
      const before = await assetsOf('acme:OWNER')
      const text = Buffer.from('MZ not a picture')
      const unsupported = await announce('acme:OWNER', { ...lamp, fileName: 'setup.exe', mimeType: 'application/x-msdownload', bytes: text })
      expect(unsupported.status).toBe(415)
      expect(await unsupported.json()).toMatchObject({ error: 'invalid_input' })
      const disguised = await upload('acme:OWNER', { ...lamp, fileName: 'fake.png', bytes: text })
      expect(disguised.status).toBe(415)
      expect(await disguised.json()).toMatchObject({ error: 'invalid_input' })
      expect((await announce('acme:OWNER', lamp, 0)).status).toBe(400)
      expect((await announce('acme:OWNER', lamp, 20 * 1024 * 1024 + 1)).status).toBe(413)
      expect((await announce('acme:OWNER', { ...lamp, fileName: '' })).status).toBe(400)
      expect(await assetsOf('acme:OWNER')).toBe(before)
    })

    it('refuses sales and signed-out visitors', async () => {
      const before = await assetsOf('acme:OWNER')
      const refused = await announce('acme:SALES', lamp)
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ error: 'forbidden' })
      expect((await announce('nobody', lamp)).status).toBe(401)
      expect(await assetsOf('acme:OWNER')).toBe(before)
    })

    it('says storage is not connected instead of pretending to store the file', async () => {
      vi.stubEnv('STOREFRONT_STATIC_ROOT', '')
      const before = await assetsOf('acme:OWNER')
      const res = await announce('acme:OWNER', lamp)
      expect(res.status).toBe(501)
      const body = (await res.json()) as Record<string, unknown>
      expect(body).toMatchObject({ code: 'STORAGE_UNCONNECTED' })
      expect(body).not.toHaveProperty('uploadUrl')
      expect(await assetsOf('acme:OWNER')).toBe(before)
    })
  })
})
