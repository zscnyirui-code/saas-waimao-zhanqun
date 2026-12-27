// B5-07 / B5-02 / B5-03: real upload, confirmation and publish code with real migrations; only the session is stubbed.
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
import { PATCH } from '../src/app/api/merchant/products/[productId]/basic/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { storeUpload } from '../src/server/asset-upload'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { listEditorPhotos, saveAssetAlt } from '../src/server/merchant-assets'
import { updateMerchantProductBasic } from '../src/server/merchant-catalog-ledger'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import { readPhoto } from '../src/server/photo-publication'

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

it('records who approved a photo, checks the sizes, and shows it with its alt text once the file is scanned', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const [siteId, sales, otherTenant, otherOwner] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const previousTarget = getConfiguredStorefrontPublishTarget()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const root = mkdtempSync(path.join(tmpdir(), 'b507-'))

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
    // 派生图从磁盘读（与线上默认目标一致），发布产物走本地运行时
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv, now, storage: getDefaultStorefrontPublishBundle()?.storage })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const platform = <T>(sql: string, params: unknown[] = []) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
      })

    const tenantSlug = 'cedar-photo-lighting'
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, tenantSlug)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Cedar Photo Lighting', '雪松影像照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, tenantSlug],
      )
      await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@cedar-photo.test', 'Cedar Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN']::text[])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })

    await createHomeDraft(db, session, siteId, 'en', {
      root: { props: { title: 'Cedar Photo Lighting', description: 'Commercial luminaires with verified product photography.' } },
      content: [
        { type: 'Hero', props: { id: 'home-hero', _v: 1, headline: 'Cedar Photo Lighting', media: { kind: 'none' }, align: 'start' } },
        {
          type: 'InquiryForm',
          props: {
            id: 'home-inquiry',
            _v: 1,
            title: 'Request Quotation',
            extraFields: ['company', 'country'],
            submitLabel: 'Send Inquiry',
            consentText: 'Used solely to reply to your inquiry.',
            successMessage: 'Inquiry received.',
          },
        },
      ],
    })

    await platform(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'other-co', 'Other', 'Other', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [otherTenant],
    )
    for (const [id, tenant, role] of [
      [sales, tenantId, 'SALES'],
      [otherOwner, otherTenant, 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${role}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }

    await storeUpload(
      db,
      session as never,
      root,
      { fileName: 'lamp.png', mimeType: 'image/png', sizeBytes: 40, group: 'product', originKind: 'uploaded' },
      png(1200, 900),
    )
    const [asset] = await platform<{ id: string; source_file_id: string }>('SELECT id, source_file_id FROM asset WHERE tenant_id = $1', [tenantId])
    if (!asset) throw new Error('upload missing')
    await saveAssetAlt(db, session as never, asset.id, 'en', 'Panel light seen from the front')
    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      ...session,
      sku: 'LP-9',
      modelNo: 'LP-9',
      nameZh: '面板灯',
      slug: 'panel',
      status: 'ACTIVE',
    })
    await updateMerchantProductBasic(db, session as never, product.id, { mainAssetId: asset.id })
    // 素材页“保存为产品主图”走同一个保存：第二个租户拿不到这个产品
    await expect(
      updateMerchantProductBasic(db, { tenantId: otherTenant, userId: otherOwner } as never, product.id, { mainAssetId: asset.id }),
    ).rejects.toMatchObject({ code: 'not_found' })

    const body = (over: Record<string, unknown> = {}) => ({
      attest: true,
      focalX: 0.25,
      focalY: 0.75,
      logoPermission: null,
      faceConsent: null,
      renditions: [webp(480, 360).toString('base64'), webp(960, 720).toString('base64')],
      ...over,
    })
    const approve = (value: unknown) =>
      POST(
        new Request(`${ORIGIN}/api/merchant/assets/${asset.id}/publication`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(value),
        }),
        { params: Promise.resolve({ assetId: asset.id }) },
      )
    const state = async () =>
      (
        await platform(
          `SELECT s.data_level, s.data_level_confirmed_by AS by, s.data_level_confirmed_at IS NOT NULL AS dated, s.scan_status,
                  (SELECT count(*)::int FROM asset_rendition r WHERE r.asset_id = a.id) AS renditions
             FROM asset a JOIN source_file s ON s.id = a.source_file_id WHERE a.id = $1`,
          [asset.id],
        )
      )[0]

    currentSession.mockResolvedValue({ tenantId, userId: sales })
    expect((await approve(body())).status).toBe(403)
    currentSession.mockResolvedValue({ tenantId: otherTenant, userId: otherOwner })
    expect((await approve(body())).status).toBe(404)
    await expect(readPhoto(db, { tenantId: otherTenant, userId: otherOwner } as never, asset.id)).rejects.toMatchObject({ code: 'not_found' })
    currentSession.mockResolvedValue(session)
    for (const bad of [
      body({ attest: false }),
      body({ renditions: [png(480, 360).toString('base64')] }),
      body({ renditions: [webp(1600, 1200).toString('base64')] }),
      body({ renditions: [webp(480, 360, 'EXIF').toString('base64')] }),
    ]) {
      expect((await approve(bad)).status).toBe(400)
    }
    expect(await state()).toEqual({ data_level: 'INTERNAL', by: null, dated: false, scan_status: 'PENDING', renditions: 0 })

    expect((await approve(body())).status).toBe(201)
    expect(await state()).toEqual({ data_level: 'PUBLIC', by: userId, dated: true, scan_status: 'PENDING', renditions: 2 })
    expect((await readPhoto(db, session as never, asset.id)).published?.by).toBe('Cedar Owner')

    const publish = async () => {
      stepMs += 60_000
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('Missing saved home draft')
      const receipt = await publishReleaseAction(home.page, 'en')
      if (!receipt.ok) throw new Error(`Publish failed: ${JSON.stringify(receipt)}`)
      const html = await (await worker.fetch(new Request(`https://${host}/products/panel`))).text()
      return /<img\b[^>]*alt="Panel light seen from the front"[^>]*>/.exec(html)?.[0] ?? null
    }
    // 没扫描过的文件不上站
    expect(await publish()).toBeNull()

    // 平台还没有病毒扫描器：这里代它写结论，只为验证其余链路已经接通
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [asset.source_file_id])
    const img = await publish()
    expect(img).toContain('width="960"')
    expect(img).toContain('height="720"')
    const src = /src="([^"]+)"/.exec(img ?? '')?.[1] ?? ''
    const served = await worker.fetch(new Request(`https://${host}${src}`))
    expect(Buffer.from(await served.arrayBuffer())).toEqual(webp(960, 720))

    // 第二张照片：同样上传、确认、扫描；商户排序后产品页按此顺序显示
    await storeUpload(
      db,
      session as never,
      root,
      { fileName: 'side.png', mimeType: 'image/png', sizeBytes: 40, group: 'product', originKind: 'uploaded' },
      png(800, 600),
    )
    const [side] = await platform<{ id: string; source_file_id: string }>('SELECT id, source_file_id FROM asset WHERE tenant_id = $1 AND id <> $2', [
      tenantId,
      asset.id,
    ])
    if (!side) throw new Error('second upload missing')
    await saveAssetAlt(db, session as never, side.id, 'en', 'Panel light seen from the side')
    const approvedSide = await POST(
      new Request(`${ORIGIN}/api/merchant/assets/${side.id}/publication`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body({ renditions: [webp(640, 480).toString('base64')] })),
      }),
      { params: Promise.resolve({ assetId: side.id }) },
    )
    expect(approvedSide.status).toBe(201)
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [side.source_file_id])

    const order = (photoAssetIds: string[]) =>
      PATCH(
        new Request(`${ORIGIN}/api/merchant/products/${product.id}/basic`, {
          method: 'PATCH',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ photoAssetIds }),
        }),
        { params: Promise.resolve({ productId: product.id }) },
      )
    const stored = () =>
      platform('SELECT asset_id, role, sort_order FROM product_asset WHERE tenant_id = $1 AND product_id = $2 ORDER BY sort_order', [tenantId, product.id])
    const alts = async () => {
      await publish()
      const html = await (await worker.fetch(new Request(`https://${host}/products/panel`))).text()
      return [...html.matchAll(/<img\b[^>]*alt="Panel light seen from the (\w+)"/g)].map((m) => m[1])
    }

    expect((await order([asset.id, asset.id])).status).toBe(400)
    currentSession.mockResolvedValue({ tenantId, userId: sales })
    expect((await order([side.id])).status).toBe(403)
    currentSession.mockResolvedValue({ tenantId: otherTenant, userId: otherOwner })
    expect((await order([side.id])).status).toBe(404)
    currentSession.mockResolvedValue(session)
    expect((await order([randomUUID()])).status).toBe(400)
    expect(await stored()).toEqual([{ asset_id: asset.id, role: 'MAIN', sort_order: 0 }])

    expect((await order([asset.id, side.id])).status).toBe(200)
    expect(await alts()).toEqual(['front', 'side'])
    expect((await order([side.id, asset.id])).status).toBe(200)
    expect(await stored()).toEqual([
      { asset_id: side.id, role: 'MAIN', sort_order: 0 },
      { asset_id: asset.id, role: 'GALLERY', sort_order: 1 },
    ])
    expect(await alts()).toEqual(['side', 'front'])
    // 图集里的照片可以直接改设为主图
    await updateMerchantProductBasic(db, session as never, product.id, { mainAssetId: asset.id })
    expect(await stored()).toEqual([{ asset_id: asset.id, role: 'MAIN', sort_order: 0 }])

    // D-23: the same photo placed on a page, by the editor's own list: published while buyers may see it, left out once they may not
    const offered = async () => (await listEditorPhotos(db, session, 'en')).find((photo) => photo.assetId === asset.id)
    expect(await offered()).toMatchObject({
      label: 'lamp.png',
      alt: 'Panel light seen from the front',
      origin: 'UPLOADED',
      publicReady: true,
      thumbnailUrl: `/api/merchant/assets/${asset.id.replaceAll('-', '')}/content`,
    })
    expect(await listEditorPhotos(db, { tenantId: otherTenant, userId: otherOwner }, 'en')).toEqual([])
    await platform(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,media}', $2::jsonb), draft_version = draft_version + 1 WHERE tenant_id = $1 AND route = '/'`,
      [tenantId, JSON.stringify({ kind: 'image', image: { assetId: asset.id, alt: 'Panel light in an office' } })],
    )
    const homeImage = async () => {
      await publish()
      const html = await (await worker.fetch(new Request(`https://${host}/`))).text()
      expect(html).toContain('Cedar Photo Lighting')
      return /<img\b[^>]*alt="Panel light in an office"[^>]*>/.exec(html)?.[0] ?? null
    }
    const placed = /src="([^"]+)"/.exec((await homeImage()) ?? '')?.[1]
    const placedFile = await worker.fetch(new Request(`https://${host}${placed}`))
    expect(placedFile.status).toBe(200)
    expect(Buffer.from(await placedFile.arrayBuffer())).toEqual(webp(960, 720))
    await platform("UPDATE source_file SET scan_status = 'PENDING' WHERE id = $1", [asset.source_file_id])
    expect((await offered())?.publicReady).toBe(false)
    expect(await homeImage()).toBeNull()
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [asset.source_file_id])

    const withdrawn = await DELETE(new Request(`${ORIGIN}/api/merchant/assets/${asset.id}/publication`, { method: 'DELETE', headers: { origin: ORIGIN } }), {
      params: Promise.resolve({ assetId: asset.id }),
    })
    expect(withdrawn.status).toBe(200)
    expect(await publish()).toBeNull()
  } finally {
    if (previousTarget) configureStorefrontPublishTarget(previousTarget)
    await fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 180_000)
