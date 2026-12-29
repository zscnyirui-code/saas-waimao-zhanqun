// Batch 47: website sizes of photos count against the storage limit, and replaced or withdrawn ones are removed from
// storage, without breaking a rollback. Real approval, publish and rollback code with real migrations.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { readStorageUse } from '../../../packages/db-repositories/src/storage-quota.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { DELETE, POST } from '../src/app/api/merchant/assets/[assetId]/publication/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import CampaignsPage from '../src/app/marketing/campaigns/page'
import ContentHubPage from '../src/app/marketing/content-hub/page'
import { publishBlockedParams } from '../src/app/marketing/publish-blocked-params'
import { storeUpload } from '../src/server/asset-upload'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { saveAssetAlt } from '../src/server/merchant-assets'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft } from '../src/server/pages'
import { rollbackSiteRelease, triggerExplicitSitePublish } from '../src/server/site-releases'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', async (original) => ({ ...(await original()), useRouter: () => ({ refresh: () => {} }) }))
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

const session = { tenantId: randomUUID(), userId: randomUUID() }
const { tenantId, userId } = session
const siteId = randomUUID()
const previousTarget = getConfiguredStorefrontPublishTarget()
let fixture: TestDb
/** what the site engine holds of the published releases */
let released: (file: string) => Promise<boolean>
/** every file whose content was asked for */
const contentReads: string[] = []
/** what happens while a publish is about to read a file */
let beforeRead: ((file: string) => Promise<void>) | undefined
let root = ''
let db: ReturnType<typeof createEntryDb>
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')

const platform = <T>(sql: string, params: unknown[] = []) =>
  fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
  })

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  root = mkdtempSync(path.join(tmpdir(), 'b47n-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  currentSession.mockResolvedValue(session)
  const now = () => new Date(stepMs)
  const runtime = createPlatformBackendRuntime({ now })
  const disk = getDefaultStorefrontPublishBundle()?.storage
  if (!disk) throw new Error('storage missing')
  configureStorefrontPublishTarget({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    now,
    storage: {
      ...disk,
      getObject: async (input) => {
        contentReads.push(input.path)
        await beforeRead?.(input.path)
        return disk.getObject(input)
      },
    },
  })
  released = async (file) => ((await runtime.siteEngine.readObject?.({ tenantId, path: file }))?.body.byteLength ?? 0) > 0
  const tenantSlug = 'birch-notice-lighting'
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, tenantSlug)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Birch Lighting', '白桦照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, tenantSlug],
    )
    await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@birch.test', 'Owner')", [userId])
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
}, 180_000)

afterAll(async () => {
  if (previousTarget) configureStorefrontPublishTarget(previousTarget)
  await fixture?.close()
  if (root) rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

let seed = 100
const upload = async (name: string, originKind: 'uploaded' | 'ai_generated' = 'uploaded') => {
  const bytes = png(1200, 900)
  bytes.writeUInt32BE(++seed, 30)
  await storeUpload(db, session as never, root, { fileName: name, mimeType: 'image/png', sizeBytes: 40, group: 'product', originKind }, bytes)
  const [row] = await platform<{ id: string; source_file_id: string }>(
    `SELECT a.id, a.source_file_id FROM asset a JOIN source_file s ON s.id = a.source_file_id WHERE a.tenant_id = $1 AND s.file_name = $2`,
    [tenantId, name],
  )
  if (!row) throw new Error('upload missing')
  await saveAssetAlt(db, session as never, row.id, 'en', `${name} seen from the front`)
  return row
}
const image = (id: string, assetId: string) => ({
  type: 'Image',
  props: { id, _v: 1, image: { assetId, alt: 'A lamp' }, aspect: '16:9' },
})
/** Puts these pictures, and only these, on the saved home page in one language. */
const onHome = async (locale: 'en' | 'zh-CN', ids: readonly string[]) => {
  const [page] = await platform<{ draft_data: { locales: Record<string, { root: unknown; content: { type: string }[] }> } }>(
    `SELECT draft_data FROM page WHERE tenant_id = $1 AND route = '/'`,
    [tenantId],
  )
  const doc = page?.draft_data
  if (!doc?.locales.en) throw new Error('home missing')
  const base = doc.locales[locale] ?? structuredClone(doc.locales.en)
  doc.locales[locale] = {
    ...base,
    content: [...base.content.filter((block) => block.type !== 'Image'), ...ids.map((id, i) => image(`img-${locale}-${i}`, id))],
  }
  await platform(`UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE tenant_id = $1 AND route = '/'`, [
    tenantId,
    JSON.stringify(doc),
  ])
}
/** Publishes one saved page in one language from the editor; returns the lines that name a picture file. */
const publish = async (locale: 'en' | 'zh-CN', route = '/') => {
  const [page] = await platform<{ id: string; draft_version: number; draft_data: { locales: Record<string, unknown> } }>(
    'SELECT id, draft_version, draft_data FROM page WHERE tenant_id = $1 AND route = $2',
    [tenantId, route],
  )
  if (!page) throw new Error('page missing')
  stepMs += 60_000
  const result = await publishReleaseAction(page.draft_data.locales[locale], locale, {
    siteId,
    pageId: page.id,
    expectedDraftVersion: page.draft_version,
  })
  if (!result.ok) throw new Error(JSON.stringify(result))
  return (result.notices ?? []).map((notice) => notice.text).filter((text) => text.includes('.png'))
}

const small = webp(480, 360)
const other = webp(480, 360, 'ALPH')
const big = Buffer.concat([webp(480, 360, 'ICCP'), Buffer.alloc(50_000)])
const sizes = (assetId: string, files: readonly Buffer[]) =>
  POST(
    new Request(`${ORIGIN}/api/merchant/assets/${assetId}/publication`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        attest: true,
        focalX: 0.5,
        focalY: 0.5,
        logoPermission: null,
        faceConsent: null,
        renditions: files.map((f) => f.toString('base64')),
      }),
    }),
    { params: Promise.resolve({ assetId }) },
  )
const withdraw = (assetId: string) =>
  DELETE(new Request(`${ORIGIN}/api/merchant/assets/${assetId}/publication`, { method: 'DELETE', headers: { origin: ORIGIN } }), {
    params: Promise.resolve({ assetId }),
  })
const keysOf = async (assetId: string) =>
  (await platform<{ storage_key: string }>('SELECT storage_key FROM asset_rendition WHERE asset_id = $1', [assetId])).map((r) => r.storage_key)
const onDisk = (key: string) => existsSync(path.join(root, 'objects', key))
const fileOf = (bytes: Buffer) => `assets/${tenantId}/renditions/${createHash('sha256').update(bytes).digest('hex')}.webp`
const used = () => db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, readStorageUse).then((u) => Number(u.usedBytes))
const limit = (bytes: number | null) => platform('UPDATE tenant SET free_limit_storage_bytes = $2 WHERE id = $1', [tenantId, bytes])

it('refuses new sizes past the limit, takes the same or smaller ones again, and removes what was replaced', async () => {
  const one = await upload('one.png')
  const two = await upload('two.png')
  expect((await sizes(one.id, [small])).status).toBe(201)
  const full = await used()
  await limit(full)

  // the same photo again in a full workspace, also with other files of the same size
  expect((await sizes(one.id, [small])).status).toBe(201)
  expect((await sizes(one.id, [other])).status).toBe(201)
  expect(await used()).toBe(full)
  expect([onDisk(fileOf(small)), onDisk(fileOf(other))]).toEqual([false, true])

  const refused = await sizes(one.id, [big])
  expect(refused.status).toBeGreaterThanOrEqual(400)
  expect(await refused.json()).toMatchObject({ reason: 'storage_full', usedBytes: String(full), limitBytes: String(full) })
  expect((await sizes(two.id, [small])).status).toBeGreaterThanOrEqual(400)
  // a refusal changes nothing and leaves no file
  expect(await keysOf(one.id)).toEqual([fileOf(other)])
  expect(await keysOf(two.id)).toEqual([])
  expect([onDisk(fileOf(other)), onDisk(fileOf(big)), onDisk(fileOf(small))]).toEqual([true, false, false])
  expect(await platform('SELECT data_level FROM source_file WHERE id = $1', [two.source_file_id])).toEqual([{ data_level: 'INTERNAL' }])

  // a file another photo still names stays
  await limit(null)
  expect((await sizes(two.id, [other])).status).toBe(201)
  expect((await withdraw(one.id)).status).toBe(200)
  expect(onDisk(fileOf(other))).toBe(true)
  expect((await withdraw(two.id)).status).toBe(200)
  expect(onDisk(fileOf(other))).toBe(false)
}, 180_000)

it('keeps every published release whole, and can roll back after sizes were replaced', async () => {
  const lamp = await upload('rolled.png')
  const first = Buffer.concat([small, Buffer.from('first')])
  const second = Buffer.concat([small, Buffer.from('later')])
  expect((await sizes(lamp.id, [first])).status).toBe(201)
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [lamp.source_file_id])
  await onHome('en', [lamp.id])
  expect(await publish('en')).toEqual([])
  const [old] = await platform<{ id: string; storage_prefix: string }>("SELECT id, storage_prefix FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'", [
    tenantId,
  ])
  // no scanner here: the original goes back to waiting, or new sizes of a scanned file are refused
  await platform("UPDATE source_file SET scan_status = 'PENDING' WHERE id = $1", [lamp.source_file_id])
  expect((await sizes(lamp.id, [second])).status).toBe(201)
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [lamp.source_file_id])
  expect(onDisk(fileOf(first))).toBe(false)
  // the earlier release has its own copy
  const copy = `${old?.storage_prefix}assets/products/photo.${createHash('sha256').update(first).digest('hex')}.webp`
  expect(await released(copy)).toBe(true)
  stepMs += 60_000
  expect(await publish('en')).toEqual([])

  stepMs += 60_000
  const back = await rollbackSiteRelease(db, session as never, String(old?.id))
  expect(back).toMatchObject({ ok: true })
  const [live] = await platform<{ storage_prefix: string }>("SELECT storage_prefix FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'", [tenantId])
  expect(await released(`${live?.storage_prefix}assets/products/photo.${createHash('sha256').update(second).digest('hex')}.webp`)).toBe(true)
  expect(await released(copy)).toBe(true)
}, 180_000)

it('keeps a photo that is approved again while the publish is reading it', async () => {
  const lamp = await upload('moved.png')
  const first = Buffer.concat([small, Buffer.from('early')])
  const second = Buffer.concat([small, Buffer.from('newer')])
  expect((await sizes(lamp.id, [first])).status).toBe(201)
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [lamp.source_file_id])
  await onHome('en', [lamp.id])
  beforeRead = async (file) => {
    if (file !== fileOf(first)) return
    beforeRead = undefined
    await platform("UPDATE source_file SET scan_status = 'PENDING' WHERE id = $1", [lamp.source_file_id])
    expect((await sizes(lamp.id, [second])).status).toBe(201)
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [lamp.source_file_id])
  }
  stepMs += 60_000
  expect(await publish('en')).toEqual([])
  expect(onDisk(fileOf(first))).toBe(false)
  const [live] = await platform<{ storage_prefix: string }>("SELECT storage_prefix FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'", [tenantId])
  expect(await released(`${live?.storage_prefix}assets/products/photo.${createHash('sha256').update(second).digest('hex')}.webp`)).toBe(true)
}, 180_000)

const liveRelease = async () => (await platform<{ id: string }>("SELECT id FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'", [tenantId]))[0]?.id

/** Publishes with two approved photos on the home page and withdraws the one read first once the other is being read. */
const withdrawnDuringPublish = async (names: readonly [string, string], bytes: readonly [Buffer, Buffer]) => {
  const photos = [await upload(names[0]), await upload(names[1])] as const
  for (const [i, photo] of photos.entries()) {
    expect((await sizes(photo.id, [bytes[i] as Buffer])).status).toBe(201)
    await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [photo.source_file_id])
  }
  await onHome('en', [photos[0].id, photos[1].id])
  const first = photos[0].id < photos[1].id ? photos[0] : photos[1]
  const before = await liveRelease()
  let reads = 0
  beforeRead = async (file) => {
    if (!bytes.some((b) => file === fileOf(b)) || ++reads !== 2) return
    beforeRead = undefined
    // pictures placed on pages are read in the order of their ids
    expect((await withdraw(first.id)).status).toBe(200)
  }
  const [page] = await platform<{ id: string; draft_version: number; draft_data: { locales: Record<string, unknown> } }>(
    `SELECT id, draft_version, draft_data FROM page WHERE tenant_id = $1 AND route = '/'`,
    [tenantId],
  )
  stepMs += 60_000
  const result = await publishReleaseAction(page?.draft_data.locales.en, 'en', {
    siteId,
    pageId: page?.id,
    expectedDraftVersion: page?.draft_version,
  })
  expect(beforeRead).toBeUndefined()
  expect(result).toMatchObject({ ok: false, code: 'conflict', message: expect.stringContaining('withdrawn while publishing') })
  // a landing page or article published from marketing says the same, not that the site set-up is incomplete
  const params = publishBlockedParams(result as never)
  expect(params).toMatchObject({ withdrawn: '1', reason: expect.stringContaining('withdrawn while publishing') })
  for (const [Page, extra] of [
    [CampaignsPage, { error: 'site_publish_failed' }],
    [CampaignsPage, { notice: 'draft_saved_publish_pending' }],
    [ContentHubPage, { error: 'site_publish_failed' }],
  ] as const) {
    const html = renderToStaticMarkup((await (Page as (p: unknown) => Promise<unknown>)({ searchParams: Promise.resolve({ ...params, ...extra }) })) as never)
    expect(html).toContain('A picture or file was withdrawn while publishing')
    expect(html).not.toMatch(/pre-publish/i)
  }
  expect(await liveRelease()).toBe(before)
  // the next publish goes out without it
  stepMs += 60_000
  expect((await publish('en')).join()).toContain(names[photos.indexOf(first)])
  expect(await liveRelease()).not.toBe(before)
}

it('publishes nothing when a photo already read is withdrawn during the publish', async () => {
  await withdrawnDuringPublish(['gone.png', 'stays.png'], [Buffer.concat([small, Buffer.from('gone!')]), Buffer.concat([small, Buffer.from('stays')])])
}, 180_000)

it('publishes nothing either when the two photos have the same website bytes', async () => {
  const same = Buffer.concat([small, Buffer.from('twins')])
  await withdrawnDuringPublish(['twin-a.png', 'twin-b.png'], [same, same])
}, 180_000)

it('says so in the Releases console too, and records no release', async () => {
  const bytes = Buffer.concat([small, Buffer.from('console')])
  const photo = await upload('console.png')
  expect((await sizes(photo.id, [bytes])).status).toBe(201)
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [photo.source_file_id])
  await onHome('en', [photo.id])
  const before = await liveRelease()
  // the approval goes while the file is being read: the assembly already chose the photo
  beforeRead = async (file) => {
    if (file !== fileOf(bytes)) return
    beforeRead = undefined
    await platform("UPDATE source_file SET data_level = 'INTERNAL' WHERE id = $1", [photo.source_file_id])
  }
  stepMs += 60_000
  const outcome = await triggerExplicitSitePublish(db, session as never, 'en')
  expect(outcome).toMatchObject({ ok: false, findings: [{ code: 'withdrawn_while_publishing' }] })
  expect(await liveRelease()).toBe(before)
}, 180_000)
