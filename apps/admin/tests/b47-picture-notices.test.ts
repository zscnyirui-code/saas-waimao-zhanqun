// Batch 47: the list of pictures a publish leaves out is what the compiled site really leaves out, with the right advice.
// Real upload, approval and publish code with real migrations; only the session is stubbed.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { POST as brands } from '../src/app/api/brands/route'
import { DELETE, POST } from '../src/app/api/merchant/assets/[assetId]/publication/route'
import { GET as readReleases } from '../src/app/api/releases/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { storeUpload } from '../src/server/asset-upload'
import { leftOutPictureNotices, publishNotices } from '../src/server/certification-claims'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { listEditorPhotos, saveAssetAlt } from '../src/server/merchant-assets'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft } from '../src/server/pages'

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

const session = { tenantId: randomUUID(), userId: randomUUID() }
const { tenantId, userId } = session
const siteId = randomUUID()
const previousTarget = getConfiguredStorefrontPublishTarget()
let fixture: TestDb
/** every file whose content was asked for */
const contentReads: string[] = []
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
      getObject: (input) => {
        contentReads.push(input.path)
        return disk.getObject(input)
      },
    },
  })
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
const approve = async (asset: { id: string; source_file_id: string }) => {
  const res = await POST(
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
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [asset.source_file_id])
  return res.status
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
const before = async () => {
  const body = await (await readReleases(new Request(`${ORIGIN}/api/releases?draftChecks=en`))).json()
  return (body.draftLeftOut as { text: string }[]).map((notice) => notice.text).filter((text) => text.includes('.png'))
}

it('names what the published pages leave out, not what unpublished drafts hold', async () => {
  const zhDraft = await upload('zhdraft.png')
  await onHome('zh-CN', [zhDraft.id])
  // the Chinese home page was never published and this publish is in English
  expect(await publish('en')).toEqual([])

  const zhLive = await upload('zhlive.png')
  expect(await approve(zhLive)).toBe(201)
  await onHome('zh-CN', [zhLive.id])
  expect(await publish('zh-CN')).toEqual([])
  // approval withdrawn: the live Chinese page loses the picture at the next publish in any language
  const withdrawn = await DELETE(new Request(`${ORIGIN}/api/merchant/assets/${zhLive.id}/publication`, { method: 'DELETE', headers: { origin: ORIGIN } }), {
    params: Promise.resolve({ assetId: zhLive.id }),
  })
  expect(withdrawn.status).toBe(200)
  expect(await publish('en')).toEqual([expect.stringContaining('zhlive.png')])
  await onHome('zh-CN', [])
  // the Chinese page is published again without it, so nothing live holds it any more
  expect(await publish('zh-CN')).toEqual([])

  // publishing /about leaves the saved, unpublished home page alone
  const plain = await upload('plain.png')
  await onHome('en', [plain.id])
  const [home] = await platform<{ draft_data: { locales: { en: { root: unknown; content: unknown[] } } } }>(
    `SELECT draft_data FROM page WHERE tenant_id = $1 AND route = '/'`,
    [tenantId],
  )
  const about = { root: { props: { title: 'About', description: 'About us and our lamps.' } }, content: [] }
  await platform(
    `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, '/about', 'CUSTOM', 'DRAFT', $3::jsonb, 1)`,
    [tenantId, siteId, JSON.stringify({ ...home?.draft_data, locales: { en: about } })],
  )
  expect(await publish('en', '/about')).toEqual([])
  await onHome('en', [])
}, 180_000)

it('never lists the logo, and tells an AI picture and a missing file apart from an unapproved one', async () => {
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'save', brandName: 'Birch', tone: 'INDUSTRIAL', siteSlug: 'birch-sub', tagline: '' })) form.set(k, v)
  form.set('logoFile', new File([new Uint8Array(png(64, 64))], 'logo.png', { type: 'image/png' }))
  await brands(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  const [logo] = await platform<{ id: string }>(
    'INSERT INTO brand (tenant_id, logo_asset_id) SELECT tenant_id, logo_asset_id FROM tenant_brand_profile WHERE tenant_id = $1 AND logo_asset_id IS NOT NULL RETURNING logo_asset_id AS id',
    [tenantId],
  )
  if (!logo) throw new Error('logo missing')
  const ai = await upload('render.png', 'ai_generated')
  const gone = await upload('gone.png')
  expect(await approve(gone)).toBe(201)
  expect(await approve(ai)).toBe(409)
  await onHome('en', [logo.id, ai.id, gone.id])
  const [rendition] = await platform<{ storage_key: string }>('SELECT storage_key FROM asset_rendition WHERE asset_id = $1', [gone.id])
  unlinkSync(path.join(root, 'objects', String(rendition?.storage_key)))

  const offered = await listEditorPhotos(db, session, 'en')
  expect(offered.find((photo) => photo.assetId === logo.id)).toMatchObject({ publicReady: true })
  expect(offered.find((photo) => photo.assetId === ai.id)).toMatchObject({ publicReady: false, canApprove: false, cannotUse: 'ai' })

  contentReads.length = 0
  const draft = await before()
  // the check before publishing only looks whether photo files are there
  expect(contentReads.filter((file) => file.includes('/renditions/'))).toEqual([])
  const published = await publish('en')
  for (const lines of [draft, published]) {
    expect(lines, lines.join('\n')).toHaveLength(2)
    expect(lines.find((line) => line.includes('render.png'))).toMatch(/AI/)
    expect(lines.find((line) => line.includes('render.png'))).not.toContain('Approve it')
    expect(lines.find((line) => line.includes('gone.png'))).toContain('upload it again')
  }
}, 180_000)

it('shows five pictures and counts the rest, after what stops the publish', () => {
  const photos = Array.from({ length: 1001 }, (_, i) => ({ id: randomUUID(), name: `p${i}.png`, why: 'approve' as const }))
  const lines = leftOutPictureNotices(photos, 'en')
  expect(lines).toHaveLength(6)
  expect(lines[5]).toEqual({ text: expect.stringContaining('996 more'), href: '/assets' })
  const claim = { severity: 'WARNING', message: 'claim', fixUrl: '/x' }
  expect(publishNotices([claim] as never, [], 'en', [], photos)[0]?.text).toBe('claim')
})
