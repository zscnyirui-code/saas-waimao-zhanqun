// B5-09 / B1-13: a library file or original is deleted only when nothing uses it. Real routes and database.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as fonts } from '@/app/api/company/brand/fonts/route'
import { DELETE as removeAsset } from '@/app/api/merchant/assets/[assetId]/route'
import { PUT } from '@/app/api/merchant/assets/uploads/route'
import { DELETE as removeOriginal } from '@/app/api/merchant/source-files/[fileId]/route'
import { assetDeleteUrl, originalUrl } from '@/app/assets/file-urls'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `b4500000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, EDITOR, VIEWER, OTHER] = [id(1), id(2), id(3), id(4), id(5), id(6)]
let seed = 0
const png = (n = ++seed) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16, n)])

let tdb: TestDb
let root = ''
const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
/** A row that stands for a use; beforeAll takes away the chain of parents it would need. */
const seedRow = (sql: string, params: unknown[] = []) => platform(sql, params)
const STAND_INS = [
  'page',
  'site_release',
  'site_spec_version',
  'page_version',
  'release_page',
  'product',
  'social_post',
  'social_post_media',
  'brand',
  'certificate',
  'payment_link',
  'fact',
  'content_hub_article',
  'site',
  'quote',
  'reply_draft',
  'marketing_campaign',
  'company_profile',
]
const as = (userId: string, tenantId = A) => {
  ctx.session = { tenantId, userId }
}
const upload = async (bytes: Buffer) => {
  const query = new URLSearchParams({ fileName: 'p.png', mimeType: 'image/png', sizeBytes: String(bytes.byteLength), group: 'product', originKind: 'uploaded' })
  const res = await PUT(
    new Request(`${ORIGIN}/api/merchant/assets/uploads?${query}`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'image/png' },
      body: new Uint8Array(bytes),
    }),
  )
  const { assetId } = (await res.json()) as { assetId: string }
  const row = (
    await platform<{ id: string; storage_key: string; source_file_id: string }>('SELECT id, storage_key, source_file_id FROM asset WHERE id = $1', [assetId])
  )[0]
  if (!row) throw new Error(`upload failed: ${res.status}`)
  return row
}
const request = (url: string) =>
  new Request(`${ORIGIN}${url}`, { method: 'DELETE', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })
/** how the id can arrive: as the screen sends it, with dashes, in capitals */
const FORMS = ['as the page sends it', 'with dashes', 'in capitals'] as const
type Form = (typeof FORMS)[number]
const send = (url: (id: string) => string, rowId: string, form: Form) => {
  const sent = form === 'as the page sends it' ? (url(rowId).split('/').pop() ?? '') : form === 'in capitals' ? rowId.toUpperCase() : rowId
  return [request(url(rowId).replace(/[^/]+$/, sent)), sent] as const
}
const dropAsset = (rowId: string, form: Form = 'as the page sends it') => {
  const [req, assetId] = send(assetDeleteUrl, rowId, form)
  return removeAsset(req, { params: Promise.resolve({ assetId }) })
}
const dropOriginal = (rowId: string, form: Form = 'as the page sends it') => {
  const [req, fileId] = send(originalUrl, rowId, form)
  return removeOriginal(req, { params: Promise.resolve({ fileId }) })
}
const usesOf = async (res: Response) => ((await res.json()) as { uses?: { kind: string; label: string; href: string }[] }).uses ?? []
const exists = async (table: string, rowId: string) => (await platform(`SELECT 1 FROM ${table} WHERE id = $1`, [rowId])).length === 1
const onDisk = (key: string) => existsSync(path.join(root, 'objects', ...key.split('/')))

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'library-delete-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  for (const [tenant, slug] of [
    [A, 'acme'],
    [B, 'other'],
  ]) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
  }
  for (const [user, role, tenant] of [
    [OWNER, 'OWNER', A],
    [EDITOR, 'EDITOR', A],
    [VIEWER, 'VIEWER', A],
    [OTHER, 'OWNER', B],
  ]) {
    await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${role}-${user?.slice(-2)}@t.test`])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
  }
  // test database only: keep the references to the files themselves, drop the other parents and the write guards
  for (const table of STAND_INS) {
    await tdb.admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const keys = await tdb.admin.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint WHERE conrelid = '${table}'::regclass AND contype IN ('f', 'c')
          AND confrelid NOT IN ('asset'::regclass, 'source_file'::regclass)`,
    )
    for (const key of keys.rows) await tdb.admin.query(`ALTER TABLE ${table} DROP CONSTRAINT ${key.name} CASCADE`)
  }
  as(OWNER)
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

const draft = (assetId: string) =>
  JSON.stringify({ schemaVersion: 1, locales: { en: { sections: [{ type: 'image', props: { image: { assetId, alt: 'x' } } }] } } })

const USES: readonly [kind: string, href: RegExp, add: (assetId: string, key: string) => Promise<unknown>][] = [
  [
    'page_draft',
    /^\/editor\?pageId=/,
    (a) =>
      seedRow(
        `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, gen_random_uuid(), '/about-' || $3, 'ABOUT', $2::jsonb, 1)`,
        [A, draft(a), a.slice(0, 8)],
      ),
  ],
  [
    'published_version',
    /^\/site\/releases$/,
    async (a) => {
      const [release, version, page] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      await seedRow(
        `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, published_at) VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), 'SUPERSEDED', now())`,
        [release, A],
      )
      await seedRow(`INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type) VALUES ($1, $2, $3, 1, $4::jsonb, 'SYSTEM')`, [
        version,
        A,
        page,
        draft(a),
      ])
      await seedRow(`INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES ($1, $2, $3, $4, '/old', 'ABOUT')`, [
        A,
        release,
        page,
        version,
      ])
    },
  ],
  [
    'product',
    /^\/products\/catalog$/,
    async (a) => {
      const product = crypto.randomUUID()
      await seedRow(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, 'Lamp', 'lamp-' || $3)`, [product, A, a.slice(0, 8)])
      await seedRow(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES ($1, $2, $3, 'MAIN')`, [A, product, a])
    },
  ],
  [
    'theme',
    /^\/site\/theme$/,
    (a) => seedRow(`INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET logo_asset_id = $2`, [A, a]),
  ],
  [
    'brand',
    /^\/brands$/,
    (a) =>
      seedRow(
        `INSERT INTO tenant_brand_profile (tenant_id, brand_name, tone, logo_asset_id, brand_code) VALUES ($1, 'Sub ' || $3, 'INDUSTRIAL', $2, 'brand-' || $3)`,
        [A, a, a.slice(0, 8)],
      ),
  ],
  [
    'certificate',
    /^\/facts$/,
    (a) =>
      seedRow(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, display_asset_id)
         VALUES ($1, 'CE', 'C-' || $3, 'acme', true, 'MADE_BY_HOLDER', $2)`,
        [A, a, a.slice(0, 8)],
      ),
  ],
  [
    'payment_code',
    /^\/payments$/,
    (a) =>
      seedRow(`INSERT INTO payment_link (tenant_id, kind, label, url, qr_asset_id) VALUES ($1, 'QR_CODE', 'Pay', 'https://pay.example.test/x', $2)`, [A, a]),
  ],
  [
    'social_post',
    /^\/marketing\/posts$/,
    async (a) => {
      const post = crypto.randomUUID()
      await seedRow(
        `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, topic, language, target_market, caption, publish_at)
         VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), 'LINKEDIN', 'IMAGE', 'p', 'Autumn lamps', 'en', 'US', 'c', now())`,
        [post, A],
      )
      await seedRow(`INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES ($1, $2, 1, $3)`, [A, post, a])
    },
  ],
  [
    'article',
    /^\/marketing\/content-hub$/,
    (a) =>
      seedRow(
        `INSERT INTO content_hub_article (tenant_id, content_kind, slug, title, summary, body_markdown, locale)
         VALUES ($1, 'TECHNICAL_ARTICLE', 'a-' || $3, 'Guide', 's', '![x](/api/merchant/assets/' || $2 || '/content)', 'en')`,
        [A, a.replaceAll('-', ''), a.slice(0, 8)],
      ),
  ],
  [
    'theme',
    /^\/site\/theme$/,
    (a) =>
      seedRow(
        `INSERT INTO site (tenant_id, settings) VALUES ($1, jsonb_build_object('logo', $2::text)) ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings`,
        [A, a],
      ),
  ],
  [
    'quote',
    /^\/quotes\/editor\//,
    (a) => seedRow(`INSERT INTO quote (tenant_id, kind, currency, prefill_sources) VALUES ($1, 'PI', 'USD', jsonb_build_object('photo', $2::text))`, [A, a]),
  ],
  [
    'mail',
    /^\/inquiries\//,
    (a) =>
      seedRow(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, body) VALUES ($1, gen_random_uuid(), 'HUMAN', 'en', '/api/merchant/assets/' || $2::text)`,
        [A, a],
      ),
  ],
  [
    'campaign',
    /^\/marketing\/campaigns$/,
    (a) =>
      seedRow(
        `INSERT INTO marketing_campaign (tenant_id, campaign_name, channel, landing_slug, headline, offer_cta, utm_source, utm_campaign)
         VALUES ($1, 'Autumn', 'EMAIL', 'autumn-' || $3, $2::text, 'Ask', 'x', 'autumn')`,
        [A, a, a.slice(0, 8)],
      ),
  ],
  [
    'company_profile',
    /^\/settings\/profile-brand$/,
    (a) =>
      seedRow(
        `INSERT INTO company_profile (tenant_id, intro_zh, story_revision) VALUES ($1, $2::text, gen_random_uuid())
         ON CONFLICT (tenant_id) DO UPDATE SET intro_zh = $2::text`,
        [A, a],
      ),
  ],
]

describe('a use blocks the delete and is named with a link', () => {
  it.each(USES.flatMap(([kind, href, add]) => FORMS.map((form) => [`${kind}, id ${form}`, kind, href, add, form] as const)))(
    '%s',
    async (_, kind, href, add, form) => {
      const asset = await upload(png())
      await add(asset.id, asset.storage_key)
      const res = await dropAsset(asset.id, form)
      expect(res.status).toBe(409)
      const uses = await usesOf(res)
      expect(uses.map((u) => u.kind)).toContain(kind)
      expect(uses.some((u) => u.kind === kind && href.test(u.href))).toBe(true)
      // the original behind it is refused for the same use
      const original = await dropOriginal(asset.source_file_id, form)
      expect(original.status).toBe(409)
      expect((await usesOf(original)).map((u) => u.kind)).toContain(kind)
      expect(await exists('asset', asset.id)).toBe(true)
      expect(onDisk(asset.storage_key)).toBe(true)
    },
  )

  it('names the published versions that keep a picture, one entry each', async () => {
    const asset = await upload(png())
    for (const [number, route] of [
      [7, '/first'],
      [8, '/second'],
    ] as const) {
      const [release, spec, version, page] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
      await seedRow(
        `INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type) VALUES ($1, $2, gen_random_uuid(), $3, 1, '{}'::jsonb, 'SYSTEM')`,
        [spec, A, number],
      )
      await seedRow(
        `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, published_at) VALUES ($1, $2, gen_random_uuid(), $3, 'SUPERSEDED', now())`,
        [release, A, spec],
      )
      await seedRow(`INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type) VALUES ($1, $2, $3, 1, $4::jsonb, 'SYSTEM')`, [
        version,
        A,
        page,
        draft(asset.id),
      ])
      await seedRow(`INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES ($1, $2, $3, $4, $5, 'ABOUT')`, [
        A,
        release,
        page,
        version,
        route,
      ])
    }
    const kept = (await usesOf(await dropAsset(asset.id))).filter((u) => u.kind === 'published_version')
    expect(kept.map((u) => u.label).sort()).toEqual(['v7', 'v8'])
  })

  it('tells a role only the kind of a use it may not read', async () => {
    const asset = await upload(png())
    for (const kind of ['payment_code', 'quote', 'mail', 'page_draft']) {
      for (const [, , add] of USES.filter(([name]) => name === kind)) await add(asset.id, asset.storage_key)
    }
    as(EDITOR)
    for (const res of [await dropAsset(asset.id), await dropOriginal(asset.source_file_id)]) {
      const uses = await usesOf(res)
      for (const kind of ['payment_code', 'quote', 'mail']) expect(uses.filter((u) => u.kind === kind)).toEqual([{ kind, label: '', href: '' }])
      expect(uses.find((u) => u.kind === 'page_draft')?.href).toMatch(/^\/editor\?pageId=/)
    }
    as(OWNER)
    expect((await usesOf(await dropAsset(asset.id))).find((u) => u.kind === 'payment_code')).toMatchObject({ label: 'Pay', href: '/payments' })
  })

  it('a fact that cites the file keeps it in the library; deleting the original stays B1-13', async () => {
    const asset = await upload(png())
    await seedRow(
      `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, status, origin, source_file_id)
       VALUES ($1, 'COMPANY', NULL, 'founded_year', '{"type":"text","value":"2001"}'::jsonb, 'DRAFT', 'EXTRACTED', $2)`,
      [A, asset.source_file_id],
    )
    const res = await dropAsset(asset.id)
    expect(res.status).toBe(409)
    expect((await usesOf(res)).map((u) => u.kind)).toEqual(['evidence'])
    expect((await dropOriginal(asset.source_file_id)).status).toBe(200)
  })
})

describe('an unused file', () => {
  it('goes with its original and its bytes, for whoever may upload', async () => {
    as(EDITOR)
    const asset = await upload(png())
    expect(onDisk(asset.storage_key)).toBe(true)
    expect((await dropAsset(asset.id.replaceAll('-', ''))).status).toBe(200)
    expect(await exists('asset', asset.id)).toBe(false)
    expect(await exists('source_file', asset.source_file_id)).toBe(false)
    expect(onDisk(asset.storage_key)).toBe(false)
    as(OWNER)
  })

  it('a logo goes, and a font leaves the brand archive', async () => {
    const [logo] = await platform<{ id: string }>(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, 'IMAGE', 'UPLOADED', 'brand-logos/x.png', 'image/png', 5, repeat('c', 64)) RETURNING id`,
      [A],
    )
    expect((await dropAsset(logo?.id ?? '')).status).toBe(200)
    const woff2 = Buffer.alloc(64)
    woff2.write('wOF2', 0, 'latin1')
    woff2.writeUInt32BE(0x00010000, 4)
    woff2.writeUInt32BE(64, 8)
    woff2.writeUInt16BE(1, 12)
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    const made = await fonts(
      new Request(`${ORIGIN}/api/company/brand/fonts`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'upload_woff2',
          fileName: 'brand.woff2',
          format: 'woff2',
          selfHostedOnly: true,
          contentBase64: woff2.toString('base64'),
        }),
      }),
    )
    expect(made.status).toBe(201)
    const [font] = await platform<{ id: string }>("SELECT id FROM asset WHERE tenant_id = $1 AND 'brand-font' = ANY(tags)", [A])
    await platform('UPDATE brand SET logo_asset_id = NULL WHERE tenant_id = $1', [A])
    expect((await dropAsset(font?.id ?? '', 'in capitals')).status).toBe(200)
    const [brand] = await platform<{ fonts: unknown[] }>("SELECT design_tokens->'uploadedFonts' AS fonts FROM brand WHERE tenant_id = $1", [A])
    expect(brand?.fonts).toEqual([])
  })

  it('bytes another record names stay on disk', async () => {
    const asset = await upload(png())
    await platform(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, 'IMAGE', 'UPLOADED', $2, 'image/png', 5, repeat('d', 64))`,
      [A, asset.storage_key],
    )
    expect((await dropAsset(asset.id)).status).toBe(200)
    expect(onDisk(asset.storage_key)).toBe(true)
  })

  it('is refused for a role that cannot upload, and is not found from another workspace', async () => {
    const asset = await upload(png())
    as(VIEWER)
    expect((await dropAsset(asset.id)).status).toBe(403)
    as(OTHER, B)
    expect((await dropAsset(asset.id)).status).toBe(404)
    as(OWNER)
    expect(await exists('asset', asset.id)).toBe(true)
  })
})
