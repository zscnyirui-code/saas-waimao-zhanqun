// Batch 47: a picture nobody approved for the website is left out of the published site. The picker says so and the
// publish result names it. Real upload, approval and publish code with real migrations; only the session is stubbed.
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
import { POST } from '../src/app/api/merchant/assets/[assetId]/publication/route'
import { GET as readReleases } from '../src/app/api/releases/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { storeUpload } from '../src/server/asset-upload'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { listEditorPhotos, saveAssetAlt } from '../src/server/merchant-assets'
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

it('names the pictures a publish leaves out, on pages and on products, and says who may approve them', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const [siteId, sales, otherTenant, otherOwner] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const previousTarget = getConfiguredStorefrontPublishTarget()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const root = mkdtempSync(path.join(tmpdir(), 'b47p-'))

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

    const _body = (over: Record<string, unknown> = {}) => ({
      attest: true,
      focalX: 0.25,
      focalY: 0.75,
      logoPermission: null,
      faceConsent: null,
      renditions: [webp(480, 360).toString('base64'), webp(960, 720).toString('base64')],
      ...over,
    })
    const _approve = (value: unknown) =>
      POST(
        new Request(`${ORIGIN}/api/merchant/assets/${asset.id}/publication`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(value),
        }),
        { params: Promise.resolve({ assetId: asset.id }) },
      )
    await platform(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,media}', $2::jsonb), draft_version = draft_version + 1 WHERE tenant_id = $1 AND route = '/'`,
      [tenantId, JSON.stringify({ kind: 'image', image: { assetId: asset.id, alt: 'Panel light in an office' } })],
    )
    const offered = async (userId_: string) => (await listEditorPhotos(db, { tenantId, userId: userId_ }, 'en')).find((photo) => photo.assetId === asset.id)
    expect(await offered(userId)).toMatchObject({ publicReady: false, canApprove: true })
    expect(await offered(sales)).toMatchObject({ publicReady: false, canApprove: false })

    const published = async () => {
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('Missing saved home draft')
      const result = await publishReleaseAction(home.page, 'en')
      if (!result.ok) throw new Error(JSON.stringify(result))
      return (result.notices ?? []).filter((notice) => notice.text.includes('lamp.png'))
    }
    // said before the click too, where a publish is started
    const before = async () => {
      const body = await (await readReleases(new Request(`${ORIGIN}/api/releases?draftChecks=en`))).json()
      return (body.draftLeftOut as { text: string }[]).filter((notice) => notice.text.includes('lamp.png'))
    }
    expect(await before()).toHaveLength(1)

    const notices = await published()
    expect(notices).toEqual([{ text: expect.stringContaining('will not appear'), href: `/assets/photo/${asset.id.replaceAll('-', '')}` }])
    expect(await (await worker.fetch(new Request(`https://${host}/`))).text()).not.toContain('alt="Panel light in an office"')
    // never approved on the merchant's behalf
    expect(await platform('SELECT data_level, data_level_confirmed_by AS by FROM source_file WHERE id = $1', [asset.source_file_id])).toEqual([
      { data_level: 'INTERNAL', by: null },
    ])

    // the product's main photo alone, with no page placing it
    await platform(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,media}', '{"kind":"none"}'::jsonb), draft_version = draft_version + 1 WHERE tenant_id = $1 AND route = '/'`,
      [tenantId],
    )
    stepMs += 60_000
    expect(await published()).toHaveLength(1)

    const approved = await POST(
      new Request(`${ORIGIN}/api/merchant/assets/${asset.id}/publication`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          attest: true,
          focalX: 0.5,
          focalY: 0.5,
          logoPermission: null,
          faceConsent: null,
          renditions: [webp(480, 360).toString('base64')],
        }),
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    )
    expect(approved.status).toBe(201)
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [asset.source_file_id])
    expect(await offered(userId)).toMatchObject({ publicReady: true })
    stepMs += 60_000
    expect(await published()).toEqual([])
    expect(await before()).toEqual([])
  } finally {
    if (previousTarget) configureStorefrontPublishTarget(previousTarget)
    await fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 180_000)
