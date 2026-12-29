// Batch 47: a draft preview shows the photos publishing would show, read from storage only when they are asked for.
// Real approval, preview link and preview route with real migrations.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { POST } from '../src/app/api/merchant/assets/[assetId]/publication/route'
import { GET } from '../src/app/api/preview/[token]/[[...path]]/route'
import { storeUpload } from '../src/server/asset-upload'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { saveAssetAlt } from '../src/server/merchant-assets'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft } from '../src/server/pages'
import { createPreviewLink, revokePreviewLink } from '../src/server/site-preview-links'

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
const stepMs = Date.parse('2026-12-20T10:00:00.000Z')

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
  vi.stubEnv('SESSION_SECRET', randomUUID() + randomUUID())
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
const small = webp(480, 360)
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
const get = async (token: string, file: string) =>
  GET(new Request(`${ORIGIN}/api/preview/${token}/${file}`), { params: Promise.resolve({ token, path: file.split('/').filter(Boolean) }) })

it('shows an approved photo in a draft preview, not an unapproved one, and reads a file only when asked', async () => {
  const approved = await upload('approved.png')
  const unapproved = await upload('unapproved.png')
  expect((await sizes(approved.id, [small])).status).toBe(201)
  await platform("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1", [approved.source_file_id])
  await onHome('en', [approved.id, unapproved.id])
  const link = await createPreviewLink(db, session as never, siteId, { scope: 'draft', hours: 24, note: null }, ORIGIN)
  const token = link.url.split('/').pop() as string

  contentReads.length = 0
  const page = await (await get(token, '')).text()
  const photos = [...new Set(page.match(/assets\/products\/photo\.[0-9a-f]{64}\.webp/g))]
  expect(photos).toHaveLength(1)
  expect(page).toContain(`src="/api/preview/${token}/${photos[0]}"`)
  expect(contentReads.filter((key) => key.includes(approved.id))).toEqual([])

  const file = await get(token, photos[0] as string)
  expect(file.status).toBe(200)
  expect(file.headers.get('content-type')).toBe('image/webp')
  expect(Buffer.from(await file.arrayBuffer()).equals(small)).toBe(true)

  // no valid link, no file
  expect((await get('A'.repeat(43), photos[0] as string)).status).toBe(404)
  await revokePreviewLink(db, session as never, siteId, link.id)
  expect((await get(token, photos[0] as string)).status).toBe(404)
})

it('lets the Download button of the preview save its file, and nothing more of the sandbox', async () => {
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
  const key = `sources/${tenantId}/catalogue.pdf`
  await getDefaultStorefrontPublishBundle()?.storage.putObject({ tenantId, path: key, body: pdf, contentType: 'application/pdf' } as never)
  await platform(
    `INSERT INTO source_file (tenant_id, kind, storage_key, sha256, mime_type, size_bytes, file_name, category, data_level, data_level_confirmed_by, data_level_confirmed_at, scan_status)
     VALUES ($1, 'PDF', $2, repeat('d', 64), 'application/pdf', $3, 'catalogue.pdf', 'CATALOG', 'PUBLIC', $4, now(), 'CLEAN')`,
    [tenantId, key, pdf.length, userId],
  )
  const link = await createPreviewLink(db, session as never, siteId, { scope: 'draft', hours: 24, note: null }, ORIGIN)
  const token = link.url.split('/').pop() as string
  const page = await get(token, 'downloads')
  // Chromium blocks every download from a sandboxed page without allow-downloads; never allow-same-origin here
  expect(page.headers.get('content-security-policy')).toBe("sandbox allow-scripts allow-downloads; frame-ancestors 'none'")
  expect(page.headers.get('content-disposition')).toBeNull()
  const href = (await page.text()).match(/assets\/downloads\/[^"]+\.pdf/)?.[0] as string
  const file = await get(token, href)
  expect(file.status).toBe(200)
  // the sandbox makes the link cross-origin, where the download attribute is ignored
  expect(file.headers.get('content-disposition')).toBe('attachment')
  expect(Buffer.from(await file.arrayBuffer()).equals(pdf)).toBe(true)
})
