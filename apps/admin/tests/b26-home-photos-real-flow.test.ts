// The product cards on the home page carry the same approved photo as the catalogue list, and never an unapproved one.
// Real upload, approval, publish and storefront worker, real migrations; only the session is stubbed.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { DELETE, POST } from '../src/app/api/merchant/assets/[assetId]/publication/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { storeUpload } from '../src/server/asset-upload'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { saveAssetAlt } from '../src/server/merchant-assets'
import { updateMerchantProductBasic } from '../src/server/merchant-catalog-ledger'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const ORIGIN = 'https://admin.neutral-host.test'

/** 只需过类型校验的图片头：PNG（原件）与 WebP VP8X（网站尺寸） */
const png = (width: number, height: number) => {
  const bytes = Buffer.alloc(40, 7)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}
const webp = (width: number, height: number, extraChunk = 'VP8 ') => {
  const bytes = Buffer.alloc(44)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(36, 4)
  bytes.write('WEBPVP8X', 8)
  bytes.writeUInt32LE(10, 16)
  bytes.writeUIntLE(width - 1, 24, 3)
  bytes.writeUIntLE(height - 1, 27, 3)
  bytes.write(extraChunk, 30)
  return bytes
}

it('shows the approved product photo on the home page cards, as the catalogue list does', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const siteId = randomUUID()
  const previousTarget = getConfiguredStorefrontPublishTarget()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const root = mkdtempSync(path.join(tmpdir(), 'b26-home-photos-'))

  try {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(session)

    let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
    const now = () => new Date(stepMs)
    const runtime = createPlatformBackendRuntime({ now })
    const { edgeKv } = runtime.adapters
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv, now, storage: getDefaultStorefrontPublishBundle()?.storage })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const platform = <T>(sql: string, params: unknown[] = []) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
      })
    const slug = 'birch-home-photos'
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, slug)
    await platform(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Birch Lighting', '桦木照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    await platform("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@birch.test', 'Birch Owner')", [userId])
    await platform("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await platform("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])", [siteId, tenantId])
    await platform("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
      host,
      tenantId,
      siteId,
    ])
    await createHomeDraft(db, session, siteId, 'en', {
      root: { props: { title: 'Birch Lighting', description: 'Commercial luminaires.' } },
      content: [
        {
          type: 'ProductGrid',
          props: { id: 'home-products', _v: 1, title: 'Products', source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true },
        },
        {
          type: 'InquiryForm',
          props: {
            id: 'home-inquiry',
            _v: 1,
            title: 'Request Quotation',
            extraFields: ['company'],
            submitLabel: 'Send Inquiry',
            consentText: 'Used solely to reply to your inquiry.',
            successMessage: 'Inquiry received.',
          },
        },
      ],
    })

    const addProduct = async (name: string, alt: string, width = 1200) => {
      await storeUpload(
        db,
        session as never,
        root,
        { fileName: `${name}.png`, mimeType: 'image/png', sizeBytes: 40, group: 'product', originKind: 'uploaded' },
        png(width, 900),
      )
      const [asset] = await platform<{ id: string; source_file_id: string }>(
        'SELECT id, source_file_id FROM asset WHERE tenant_id = $1 ORDER BY created_at DESC, id LIMIT 1',
        [tenantId],
      )
      if (!asset) throw new Error('upload missing')
      await saveAssetAlt(db, session as never, asset.id, 'en', alt)
      const product = await createExtendedPgRepositories(db).upsertProductInDb({
        ...session,
        sku: name,
        modelNo: name,
        nameZh: name,
        slug: name,
        status: 'ACTIVE',
      })
      await updateMerchantProductBasic(db, session as never, product.id, { mainAssetId: asset.id })
      return asset
    }
    const approved = await addProduct('panel', 'Panel light seen from the front')
    const unapproved = await addProduct('spot', 'Spot light not yet approved', 1100)
    const approval = await POST(
      new Request(`${ORIGIN}/api/merchant/assets/${approved.id}/publication`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          attest: true,
          focalX: 0.5,
          focalY: 0.5,
          logoPermission: null,
          faceConsent: null,
          renditions: [webp(480, 360).toString('base64'), webp(960, 720).toString('base64')],
        }),
      }),
      { params: Promise.resolve({ assetId: approved.id }) },
    )
    expect(approval.status).toBe(201)
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = ANY($1::uuid[])", [[approved.source_file_id, unapproved.source_file_id]])

    const publish = async () => {
      stepMs += 60_000
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('Missing saved home draft')
      const receipt = await publishReleaseAction(home.page, 'en')
      if (!receipt.ok) throw new Error(`Publish failed: ${JSON.stringify(receipt)}`)
      const read = async (at: string) => await (await worker.fetch(new Request(`https://${host}${at}`))).text()
      return { home: await read('/'), list: await read('/products') }
    }
    const images = (html: string) => [...html.matchAll(/<img\b[^>]*class="card-img"[^>]*>/g)].map((m) => m[0])
    const card = (html: string, name: string) =>
      [...html.matchAll(/<article class="card[^"]*"[\s\S]*?<\/article>/g)].map((m) => m[0]).find((c) => c.includes(`<h3>${name}</h3>`)) ?? ''

    const pages = await publish()
    expect(images(pages.list)).toHaveLength(1)
    expect(images(pages.home)).toEqual(images(pages.list))
    expect(card(pages.home, 'panel')).toContain('alt="Panel light seen from the front"')
    expect(card(pages.home, 'panel')).toContain('loading="lazy"')
    expect(card(pages.home, 'spot')).not.toBe('')
    expect(card(pages.home, 'spot')).not.toContain('<img')
    expect(pages.home).not.toContain('Spot light not yet approved')
    const src = /src="([^"]+)"/.exec(images(pages.home)[0] ?? '')?.[1] ?? ''
    expect((await worker.fetch(new Request(`https://${host}${src}`))).status).toBe(200)

    const withdrawn = await DELETE(new Request(`${ORIGIN}/api/merchant/assets/${approved.id}/publication`, { method: 'DELETE', headers: { origin: ORIGIN } }), {
      params: Promise.resolve({ assetId: approved.id }),
    })
    expect(withdrawn.status).toBe(200)
    expect(images((await publish()).home)).toEqual([])
  } finally {
    if (previousTarget) configureStorefrontPublishTarget(previousTarget)
    await fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 180_000)
