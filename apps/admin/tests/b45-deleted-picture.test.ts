// A save that names a picture deleted in the meantime says so; a draft that already names a missing picture keeps working.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'

const ctx = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { PATCH } from '@/app/api/merchant/products/[productId]/basic/route'
import { publishReleaseAction } from '@/app/editor/actions'
import { storeUpload } from '@/server/asset-upload'
import { saveBrand } from '@/server/brand-store'
import { restorePageVersion } from '@/server/editor-lifecycle'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '@/server/editor-publish'
import { deleteLibraryAsset } from '@/server/library-delete'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft, saveDraft } from '@/server/pages'
import { deleteOriginal } from '@/server/source-originals'

const [tenantId, userId, siteId] = [randomUUID(), randomUUID(), randomUUID()]
const session = { tenantId, userId }
const GONE = 'This picture was deleted'
let tdb: TestDb
let root = ''
let productId = ''
const previousTarget = getConfiguredStorefrontPublishTarget()
const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const db = () => createEntryDb(tdb.appDriver, 'admin')

const home = (headline: string, assetId?: string) => ({
  root: { props: { title: 'Cedar Lighting', description: 'Commercial luminaires.' } },
  content: [
    {
      type: 'Hero',
      props: { id: 'hero', _v: 1, headline, media: assetId ? { kind: 'image', image: { assetId, alt: 'Lamp' } } : { kind: 'none' }, align: 'start' },
    },
    {
      type: 'InquiryForm',
      props: { id: 'inquiry', _v: 1, title: 'Ask', extraFields: ['company'], submitLabel: 'Send', consentText: 'Used to reply.', successMessage: 'Thanks.' },
    },
  ],
})
const load = async () => {
  const cur = await loadHomeDraft(db(), session, 'en')
  if (cur.status !== 'ok' || !cur.page) throw new Error('no home draft')
  return { pageId: cur.pageId, version: cur.draftVersion, page: cur.page }
}
const save = async (data: unknown) => {
  const cur = await load()
  return saveDraft(db(), session, { pageId: cur.pageId, locale: 'en', baseVersion: cur.version, data, requiredBlockIds: [], uiLocale: 'en' })
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'deleted-picture-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(db())
  ctx.session = session
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-20T10:00:00.000Z') })
  configureStorefrontPublishTarget({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    now: () => new Date('2026-12-20T10:00:00.000Z'),
    storage: getDefaultStorefrontPublishBundle()?.storage,
  })
  await platform(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'cedar-gone', 'Cedar', '雪松', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId],
  )
  await platform("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@cedar.test', 'Owner')", [userId])
  await platform("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
  await platform("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])", [siteId, tenantId])
  await platform('INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, $4)', [
    runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'cedar-gone'),
    tenantId,
    siteId,
    'SUBDOMAIN_ONLY',
  ])
  await createHomeDraft(db(), session, siteId, 'en', home('Cedar'))
  const product = await createExtendedPgRepositories(db()).upsertProductInDb({
    ...session,
    sku: 'A',
    modelNo: 'A',
    nameZh: '灯',
    slug: 'lamp',
    status: 'DRAFT',
  })
  productId = product.id
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  if (previousTarget) configureStorefrontPublishTarget(previousTarget)
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

let seed = 0
async function uploaded() {
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16, ++seed)])
  const file = { fileName: `p${seed}.png`, mimeType: 'image/png', sizeBytes: bytes.byteLength, group: 'product', originKind: 'uploaded' } as const
  await storeUpload(db(), session as never, root, file, bytes)
  const rows = await platform<{ id: string; source_file_id: string }>(
    'SELECT id, source_file_id FROM asset WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1',
    [tenantId],
  )
  const row = rows[0]
  if (!row) throw new Error('upload missing')
  return row
}
/** the id of a picture the merchant has just deleted from the library */
async function deleted(): Promise<string> {
  const { id } = await uploaded()
  await deleteLibraryAsset(db(), session as never, id)
  return id
}

describe('a picture deleted in the meantime', () => {
  it('is refused when a draft save adds it, and the draft stays as it was', async () => {
    const before = await load()
    const result = await save(home('New', await deleted()))
    expect(result).toMatchObject({ ok: false })
    expect(JSON.stringify(result)).toContain(GONE)
    expect((await load()).version).toBe(before.version)
  })

  it('does not stop a draft that already names it from opening, saving and publishing', async () => {
    const missing = randomUUID()
    const cur = await load()
    await platform('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [
      JSON.stringify({ schemaVersion: 1, locales: { en: home('Cedar', missing) } }),
      cur.pageId,
    ])
    expect((await load()).page).toBeTruthy()
    expect(await save(home('Cedar renamed', missing))).toMatchObject({ ok: true })
    const published = await publishReleaseAction((await load()).page, 'en')
    expect(published).toMatchObject({ ok: true })
  })

  it('is refused too when it went with its original file', async () => {
    const { id, source_file_id } = await uploaded()
    await deleteOriginal(db(), session as never, source_file_id)
    expect(JSON.stringify(await save(home('New', id)))).toContain(GONE)
  })

  it('says nothing about ids this workspace never deleted: the sample picture, or a mistyped one', async () => {
    expect(await save(home('Sample', '00000000-0000-4000-8000-00000000a101'))).toMatchObject({ ok: true })
    expect(await save(home('Typed', randomUUID()))).toMatchObject({ ok: true })
  })

  it('is named after an older version that shows it is restored, which still happens', async () => {
    const { id } = await uploaded()
    expect(await save(home('With photo', id))).toMatchObject({ ok: true })
    const withPhoto = (await load()).version
    expect(await save(home('Without'))).toMatchObject({ ok: true })
    await deleteLibraryAsset(db(), session as never, id)
    const cur = await load()
    const result = await restorePageVersion(db(), session, { pageId: cur.pageId, targetVersion: withPhoto, baseVersion: cur.version, uiLocale: 'en' })
    expect(result).toMatchObject({ ok: true, hint: expect.stringContaining(GONE) })
    const after = await load()
    const plain = await restorePageVersion(db(), session, { pageId: after.pageId, targetVersion: cur.version, baseVersion: after.version, uiLocale: 'en' })
    expect(plain).not.toHaveProperty('hint')
  })

  it('is refused as a brand logo', async () => {
    await expect(
      saveBrand(db(), session, {
        brandId: null,
        logoFile: null,
        brandName: 'Sub',
        tone: 'INDUSTRIAL',
        siteSlug: '',
        tagline: '',
        accentColor: '',
        logoAssetId: await deleted(),
      }),
    ).rejects.toMatchObject({ code: 'logo_deleted' })
  })

  it('is refused as a product photo', async () => {
    const res = await PATCH(
      new Request(`https://admin.neutral-host.test/api/merchant/products/${productId}/basic`, {
        method: 'PATCH',
        headers: { origin: 'https://admin.neutral-host.test', 'content-type': 'application/json' },
        body: JSON.stringify({ mainAssetId: await deleted() }),
      }),
      { params: Promise.resolve({ productId }) },
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ reason: 'picture_deleted' })
  })
})
