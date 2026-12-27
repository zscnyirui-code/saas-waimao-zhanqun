// @vitest-environment node
// B1-03: what happens to a file after the upload scan refused it. Real routes, server code, pages, migrations and disk
// storage; the scanner is a local stand-in for clamd and only the session and the language are chosen by the test.
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Locale = 'en' | 'zh-CN'
const now = vi.hoisted(() => ({ session: null as unknown, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: now.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => now.session, requireSession: async () => now.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => now.locale, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { scanForViruses } from '@platform/adapters/clamav-scan'
import { GET as logoThumbnail } from '@/app/api/brands/logo/[assetId]/route'
import { POST as brandAction } from '@/app/api/brands/route'
import { POST as approvePhoto } from '@/app/api/merchant/assets/[assetId]/publication/route'
import { PUT as putBytes, POST as startUpload } from '@/app/api/merchant/assets/uploads/route'
import { POST as handOver, GET as listSources } from '@/app/api/onboarding/sources/route'
import AssetsPage from '@/app/assets/page'
import PhotoPage from '@/app/assets/photo/[assetId]/page'
import BrandsPage from '@/app/brands/page'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { ImportSourcesPanel } from '@/app/onboarding/resume-import/import-sources-panel'
import sourcesEn from '@/app/onboarding/resume-import/messages.en.json'
import sourcesZh from '@/app/onboarding/resume-import/messages.zh-CN.json'
import { type ImportSourceQueueItem, parseCreateImportSourceResponse, parseImportSourcesListResponse } from '@/app/onboarding/resume-import/resume-import-model'
import { listEditorPhotos } from '@/server/merchant-assets'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle, saveSiteStyle } from '@/server/site-style'
import { rescanPendingUploads } from '@/server/virus-rescan'

const ORIGIN = 'https://admin.neutral-host.test'
const REFUSED: Record<Locale, string> = { en: 'Refused by the virus scan', 'zh-CN': '未通过病毒扫描，已拒收' }
/** The stand-in scanner reports any file that holds this word. */
const VIRUS = 'EVILTEST'

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const png = (label: string) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16), Buffer.from(label, 'latin1')])
const jpeg = (label: string) =>
  Buffer.concat([
    Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108001000100300', 'hex'),
    Buffer.alloc(12),
    Buffer.from(label),
    Buffer.from('ffd9', 'hex'),
  ])

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let clamd: Server
let root = ''
const who = {} as Record<'owner' | 'viewer' | 'other', Session>

const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, args)).rows
  })
const scanner = (on: boolean) => vi.stubEnv('CLAMD_ADDRESS', on ? `127.0.0.1:${(clamd.address() as { port: number }).port}` : '')
/** The hourly job, with the scanner back for as long as it runs. */
async function rescan() {
  scanner(true)
  const result = await rescanPendingUploads(
    createEntryDb(tdb.appDriver, 'worker'),
    async (key) => readFileSync(path.join(root, 'objects', ...key.split('/'))),
    async () => (await scanForViruses(Buffer.from('ping'))).status === 'clean',
  )
  scanner(false)
  return result
}
const json = (url: string, body: unknown) =>
  new Request(`${ORIGIN}${url}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function toLibrary(bytes: Buffer, fileName: string, mimeType: string): Promise<number> {
  const started = await startUpload(
    json('/api/merchant/assets/uploads', { fileName, mimeType, sizeBytes: bytes.length, group: 'product', originKind: 'uploaded' }),
  )
  if (started.status !== 201) return started.status
  const { uploadUrl } = (await started.json()) as { uploadUrl: string }
  const headers = { origin: ORIGIN, 'content-type': mimeType }
  return (await putBytes(new Request(`${ORIGIN}${uploadUrl}`, { method: 'PUT', headers, body: new Uint8Array(bytes) }))).status
}
async function toOnboarding(bytes: Buffer, fileName: string, mimeType: string, kind = 'file') {
  const res = await handOver(
    json('/api/onboarding/sources', { kind, fileName, fileSizeBytes: bytes.length, mimeType, contentBase64: bytes.toString('base64') }),
  )
  expect(res.status).toBe(201)
  return (await res.json()) as { source: { id: string; readCode: string | null; attempt: number; status: string } }
}
const listed = async () => (await (await listSources()).json()) as { sources: { fileName: string; readCode: string | null; attempt: number }[] }
const fileRow = async (bytes: Buffer, tenantId = who.owner.tenantId) =>
  (
    await sql('SELECT file_name, mime_type, kind, scan_status, scan_reason, parse_status, parse_error FROM source_file WHERE tenant_id = $1 AND sha256 = $2', [
      tenantId,
      sha(bytes),
    ])
  )[0]
const assetIds = async (bytes: Buffer, tenantId = who.owner.tenantId) =>
  (await sql<{ id: string }>('SELECT id FROM asset WHERE tenant_id = $1 AND sha256 = $2 ORDER BY created_at', [tenantId, sha(bytes)])).map((r) => r.id)
const assetId = async (bytes: Buffer) => (await assetIds(bytes))[0] as string
const approve = async (id: string, label: string) =>
  (
    await approvePhoto(
      json(`/api/merchant/assets/${id}/publication`, {
        attest: true,
        focalX: 0.5,
        focalY: 0.5,
        logoPermission: null,
        faceConsent: null,
        renditions: [jpeg(label).toString('base64')],
      }),
      { params: Promise.resolve({ assetId: id }) },
    )
  ).status
const publicReady = async (id: string) => (await listEditorPhotos(db, who.owner, 'en')).find((photo) => photo.assetId === id)?.publicReady

beforeAll(async () => {
  clamd = createServer((socket) => {
    let got = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk])
      // the stream ends with a zero-length chunk
      if (got.subarray(-4).equals(Buffer.alloc(4))) socket.end(got.includes(VIRUS) ? 'stream: Test-Signature FOUND\0' : 'stream: OK\0')
    })
  })
  await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
  root = mkdtempSync(path.join(tmpdir(), 'scan-refusals-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
  scanner(false)
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  now.getDb.mockResolvedValue(db)
  const tenant = async (slug: string) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
    )[0]?.id as string
  const member = async (tenantId: string, name: string, role: string): Promise<Session> => {
    const userId = (await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${name}@example.test`, name]))[0]
      ?.id as string
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  const mine = await tenant('scan-co')
  who.owner = await member(mine, 'olive', 'OWNER')
  who.viewer = await member(mine, 'vic', 'VIEWER')
  who.other = await member(await tenant('other-co'), 'bo', 'OWNER')
  now.session = who.owner
}, 120_000)

// a failed case must not leave the scanner on, or somebody else signed in, for the next one
afterEach(() => {
  scanner(false)
  now.session = who.owner
})

afterAll(async () => {
  vi.unstubAllEnvs()
  resetDefaultStorefrontPublishBundle()
  clamd?.close()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

describe('a file refused only for its name is checked again under the right name', () => {
  it.each([
    ['the scanner is back later', false],
    ['the scanner is running', true],
  ])('a JPEG handed over as photo.png goes public after a library upload as photo.jpg (%s)', async (_, running) => {
    const photo = jpeg(`renamed ${running}`)
    const [wrong, right] = [`shot-${running}.png`, `shot-${running}.jpg`]
    scanner(running)
    expect((await toOnboarding(photo, wrong, 'image/png')).source).toMatchObject({ status: 'FAILED', readCode: 'WRONG_FORMAT' })
    expect(await fileRow(photo)).toMatchObject({ scan_status: 'REJECTED', parse_error: 'WRONG_FORMAT' })

    expect(await toLibrary(photo, right, 'image/jpeg')).toBe(201)
    expect(await fileRow(photo)).toEqual({
      file_name: right,
      mime_type: 'image/jpeg',
      kind: 'IMAGE',
      scan_status: running ? 'CLEAN' : 'PENDING',
      scan_reason: null,
      parse_status: 'PENDING',
      parse_error: null,
    })
    const id = await assetId(photo)
    expect(await approve(id, `size ${running}`)).toBe(201)
    await rescan()
    expect((await fileRow(photo))?.scan_status).toBe('CLEAN')
    expect(await publicReady(id)).toBe(true)
    // the onboarding list no longer says that the content does not match the name
    expect((await listed()).sources.find((source) => source.fileName === right)).toMatchObject({ readCode: null })

    // sent again: nothing is opened a second time and nothing is stored twice
    const attempts = () => sql('SELECT j.attempt FROM parse_job j JOIN source_file f ON f.id = j.source_file_id WHERE f.sha256 = $1 ORDER BY 1', [sha(photo)])
    const before = await attempts()
    scanner(false)
    expect(await toLibrary(photo, right, 'image/jpeg')).toBe(200)
    expect((await fileRow(photo))?.scan_status).toBe('CLEAN')
    expect(await assetIds(photo)).toEqual([id])
    expect(await attempts()).toEqual(before)
  })

  it('a PDF handed over as an image becomes a PDF, and onboarding can read it afterwards', async () => {
    const pdf = Buffer.from('%PDF-1.4\nno pages\n')
    expect((await toOnboarding(pdf, 'sheet.jpg', 'image/jpeg')).source.readCode).toBe('WRONG_FORMAT')
    expect(await toLibrary(pdf, 'sheet.pdf', 'application/pdf')).toBe(201)
    expect(await fileRow(pdf)).toMatchObject({ file_name: 'sheet.pdf', mime_type: 'application/pdf', kind: 'PDF', scan_status: 'PENDING' })
    // read for the first time under its real type: this one is damaged, which is a different answer
    expect((await toOnboarding(pdf, 'sheet.pdf', 'application/pdf')).source).toMatchObject({ readCode: 'UNREADABLE', attempt: 2 })
  })

  it('a file with a virus stays refused however often and wherever it is sent again', async () => {
    const plain = jpeg(`${VIRUS} plain`)
    const renamed = jpeg(`${VIRUS} renamed`)
    expect(await toLibrary(plain, 'plain.jpg', 'image/jpeg')).toBe(201)
    expect((await toOnboarding(renamed, 'renamed.png', 'image/png')).source.readCode).toBe('WRONG_FORMAT')
    expect(await toLibrary(renamed, 'renamed.jpg', 'image/jpeg')).toBe(201)
    // the wrong name is settled; the scan has not seen the file yet
    expect((await fileRow(renamed))?.scan_status).toBe('PENDING')
    expect(await rescan()).toMatchObject({ rejected: 2 })
    for (const [bytes, name] of [
      [plain, 'plain.jpg'],
      [renamed, 'renamed.jpg'],
    ] as const) {
      for (let again = 0; again < 2; again += 1) {
        expect(await toLibrary(bytes, name, 'image/jpeg')).toBe(200)
        await toOnboarding(bytes, name, 'image/jpeg')
        expect(await fileRow(bytes)).toMatchObject({ file_name: name, scan_status: 'REJECTED', scan_reason: 'virus found: Test-Signature' })
      }
      expect(await publicReady(await assetId(bytes))).toBe(false)
    }
    expect(await rescan()).toMatchObject({ clean: 0, rejected: 0 })
  })

  it('leaves the same file of another workspace alone and is refused for a viewer', async () => {
    const photo = jpeg('shared by two workspaces')
    await toOnboarding(photo, 'both.png', 'image/png')
    now.session = who.other
    await toOnboarding(photo, 'both.png', 'image/png')
    const theirs = await fileRow(photo, who.other.tenantId)
    expect(theirs).toMatchObject({ scan_status: 'REJECTED', parse_error: 'WRONG_FORMAT' })
    now.session = who.viewer
    expect(await toLibrary(photo, 'both.jpg', 'image/jpeg')).toBe(403)
    expect(await fileRow(photo)).toMatchObject({ file_name: 'both.png', scan_status: 'REJECTED' })
    now.session = who.owner
    expect(await toLibrary(photo, 'both.jpg', 'image/jpeg')).toBe(201)
    expect(await fileRow(photo)).toMatchObject({ file_name: 'both.jpg', scan_status: 'PENDING' })
    expect(await fileRow(photo, who.other.tenantId)).toEqual(theirs)
  })
})

describe('a picture the scan refused is not a brand logo', () => {
  const good = png('good logo')
  const bad = png(`${VIRUS} logo`)
  const post = async (fields: Record<string, string | Blob>) => {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const res = await brandAction(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }
  const save = (brandName: string, logo: Record<string, string | Blob>) =>
    post({ action: 'save', tone: 'TECHNICAL', brandName, siteSlug: brandName.toLowerCase().replaceAll(' ', '-'), ...logo })
  const asFile = (bytes: Buffer) => ({ logoFile: new File([new Uint8Array(bytes)], 'logo.png') })
  const brandId = async (name: string) => (await sql<{ id: string }>('SELECT id FROM tenant_brand_profile WHERE brand_name = $1', [name]))[0]?.id
  const publish = async (name: string) => post({ action: 'publish', brandId: (await brandId(name)) ?? '' })
  const publicFiles = (bytes: Buffer) =>
    readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.includes(`/assets/brand/logo.${sha(bytes)}.`))

  beforeAll(async () => {
    const { tenantId } = who.owner
    // brand sites are built from the published pages of the main site
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Home', align: 'start', media: { kind: 'none' } } }],
    }
    const site = (await sql<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId]))[0]
      ?.id
    const page = (
      await sql<{ id: string }>(
        `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data) VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
        [tenantId, site, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
      )
    )[0]?.id
    const released = await publishReleaseAction(home as never, 'en', { siteId: site, pageId: page, expectedDraftVersion: 1 } as never)
    expect(released, JSON.stringify(released)).toMatchObject({ ok: true })

    expect(await toLibrary(good, 'good.png', 'image/png')).toBe(201)
    expect(await toLibrary(bad, 'bad.png', 'image/png')).toBe(201)
    // two brands took the picture while it was still waiting: from the library, and as a file of its own
    expect(await save('Early Choice', { logoAssetId: await assetId(bad) })).toBe('?done=saved')
    expect(await save('Early File', asFile(bad))).toBe('?done=saved')
    await rescan()
    expect(await fileRow(bad)).toMatchObject({ scan_status: 'REJECTED' })
    expect(await fileRow(good)).toMatchObject({ scan_status: 'CLEAN' })
  }, 60_000)

  it('offers the clean picture and not the refused one', async () => {
    const page = renderToStaticMarkup(h('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
    expect(page).toContain(`value="${await assetId(good)}"`)
    const refused = await assetIds(bad)
    expect(refused).toHaveLength(2)
    for (const id of refused) {
      expect(page).not.toContain(`value="${id}"`)
      expect((await logoThumbnail(new Request(ORIGIN), { params: Promise.resolve({ assetId: id }) })).status).toBe(404)
    }
  })

  it('does not save the refused picture, from the library or as a new file, while the scanner is off', async () => {
    const stored = (await assetIds(bad)).length
    for (let again = 0; again < 2; again += 1) {
      expect(await save('Late Choice', { logoAssetId: await assetId(bad) })).toBe('?error=invalid_logo')
      expect(await save('Late File', asFile(bad))).toBe('?error=virus_found')
    }
    expect(await brandId('Late Choice')).toBeUndefined()
    expect(await brandId('Late File')).toBeUndefined()
    // the main site's own logo is stored by the same code
    const style = await loadSiteStyle(db, who.owner as never)
    if (!style) throw new Error('site style missing')
    const { primary, accent, headingFont, bodyFont, updatedAt } = style as unknown as Record<string, string>
    const input = { primary, accent, headingFont, bodyFont, baseUpdatedAt: updatedAt }
    await expect(saveSiteStyle(db, who.owner as never, input as never, { file: bad, remove: false } as never)).rejects.toMatchObject({ code: 'virus_found' })
    expect(await assetIds(bad)).toHaveLength(stored)
  })

  it('does not publish it for a brand that took it before the scan', async () => {
    for (const name of ['Early Choice', 'Early File']) {
      expect(await publish(name)).toBe('?error=logo_required')
      expect(await publish(name)).toBe('?error=logo_required')
    }
    expect(publicFiles(bad)).toEqual([])
    expect(await save('Clean Brand', { logoAssetId: await assetId(good) })).toBe('?done=saved')
    expect(await publish('Clean Brand')).toBe('?done=published')
    expect(publicFiles(good)).not.toEqual([])
  })

  it('still takes a picture that was refused only for its file name, and does not judge another workspace', async () => {
    const misnamed = jpeg('logo with a wrong name')
    expect((await toOnboarding(misnamed, 'brand.png', 'image/png')).source.readCode).toBe('WRONG_FORMAT')
    expect(await save('Misnamed Logo', asFile(misnamed))).toBe('?done=saved')
    expect(await publish('Misnamed Logo')).toBe('?done=published')
    now.session = who.other
    try {
      // no refusal is on record there, so the answer must not reveal that somebody else has this file
      expect(await save('Other Brand', asFile(bad))).toBe('?done=saved')
      expect(await save('Other Choice', { logoAssetId: await assetId(good) })).toBe('?error=invalid_logo')
    } finally {
      now.session = who.owner
    }
  })
})

describe('the refusal is said in one plain sentence', () => {
  const clean = png('text clean')
  const waiting = png('text waiting')
  const bad = png(`${VIRUS} text`)
  const badCsv = Buffer.from(`Model,Power (W)\n${VIRUS}-1,18\n`)
  const cleanCsv = Buffer.from('Model,Power (W)\nGOOD-1,18\n')
  const waitingCsv = Buffer.from('Model,Power (W)\nWAIT-1,18\n')
  const badExport = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from(`${VIRUS} export`)])

  beforeAll(async () => {
    await toLibrary(clean, 'text-clean.png', 'image/png')
    await toLibrary(bad, 'text-bad.png', 'image/png')
    expect((await toOnboarding(badCsv, 'bad.csv', 'text/csv')).source).toMatchObject({ status: 'DONE' })
    await toOnboarding(cleanCsv, 'clean.csv', 'text/csv')
    await toOnboarding(badExport, 'export.zip', 'application/zip', 'social_export')
    await rescan()
    await toLibrary(waiting, 'text-waiting.png', 'image/png')
    await toOnboarding(waitingCsv, 'waiting.csv', 'text/csv')
    for (const bytes of [bad, badCsv, badExport]) expect((await fileRow(bytes))?.scan_status).toBe('REJECTED')
    for (const bytes of [clean, cleanCsv]) expect((await fileRow(bytes))?.scan_status).toBe('CLEAN')
  })

  const inLocale = async <T>(locale: Locale, run: () => Promise<T>): Promise<T> => {
    now.locale = locale
    try {
      return await run()
    } finally {
      now.locale = 'en'
    }
  }
  const photoState = async (bytes: Buffer, locale: Locale) => {
    const page = await inLocale(locale, async () => PhotoPage({ params: Promise.resolve({ assetId: await assetId(bytes) }) }))
    return /data-publication=""[\s\S]*?<\/div>/.exec(renderToStaticMarkup(h('div', null, page)))?.[0] ?? ''
  }
  const libraryPage = (locale: Locale) => inLocale(locale, async () => h('div', null, await AssetsPage({ searchParams: Promise.resolve({ live: '1' }) })))
  /** The piece of the page that starts at an opening tag and shows this file name. */
  const pieceOf = (html: string, tag: string, name: string) =>
    html
      .split(tag)
      .slice(1)
      .find((piece) => piece.includes(name)) ?? ''
  const queue = (items: readonly ImportSourceQueueItem[], locale: Locale) =>
    renderToStaticMarkup(
      h(ImportSourcesPanel, {
        copy: (locale === 'en' ? sourcesEn : sourcesZh) as typeof sourcesEn,
        headingRef: { current: null },
        queueItems: items,
        loadingQueue: false,
        loadQueueError: false,
        endpointUnwired: false,
        onReloadQueue: () => {},
        onAppendItem: () => {},
        onUpdateItem: () => {},
      }),
    )

  it.each(['en', 'zh-CN'] as const)('on the photo page (%s)', async (locale) => {
    const refused = await photoState(bad, locale)
    expect(refused).toContain(REFUSED[locale])
    expect(refused).not.toMatch(/yet|within about an hour|暂时|还没有|小时/)
    const later = await photoState(waiting, locale)
    expect(later).toContain(locale === 'en' ? 'within about an hour' : '约一小时内')
    expect(later).not.toContain(REFUSED[locale])
    expect(await photoState(clean, locale)).not.toContain(REFUSED[locale])
  })

  it.each(['en', 'zh-CN'] as const)('in the asset library on phone and desktop (%s)', async (locale) => {
    const html = renderToStaticMarkup(await libraryPage(locale))
    const phone = /<ul data-mobile-stored-assets=""[\s\S]*?<\/ul>/.exec(html)?.[0] ?? ''
    const shown = (name: string) => [pieceOf(phone, '<li', name), pieceOf(html, '<article', name)]
    for (const place of shown('text-bad.png')) expect(place).toContain(REFUSED[locale])
    for (const name of ['text-clean.png', 'text-waiting.png']) {
      for (const place of shown(name)) {
        expect(place).toContain(name)
        expect(place).not.toContain(REFUSED[locale])
      }
    }
  })

  it.each(['en', 'zh-CN'] as const)('in the onboarding file list (%s)', async (locale) => {
    const items = parseImportSourcesListResponse(await listed())
    if (!items) throw new Error('unreadable list')
    const html = queue(items, locale)
    const item = (name: string) => pieceOf(html, '<li', name)
    const [notScanned, passed] = locale === 'en' ? ['has not been virus-scanned', 'passed the virus scan'] : ['未经病毒扫描', '已通过病毒扫描']
    for (const name of ['bad.csv', 'export.zip']) {
      expect(item(name)).toContain(REFUSED[locale])
      expect(item(name)).not.toContain(notScanned)
      expect(item(name)).not.toContain(passed)
    }
    expect(item('clean.csv')).toContain(passed)
    expect(item('waiting.csv')).toContain(notScanned)
    for (const name of ['clean.csv', 'waiting.csv']) expect(item(name)).not.toContain(REFUSED[locale])
  })

  it('also in the answer to a second upload, but not for a refused name', async () => {
    const answer = async (...file: Parameters<typeof toOnboarding>) => {
      const item = parseCreateImportSourceResponse(await toOnboarding(...file), 1)
      if (!item) throw new Error('unreadable answer')
      return queue([item], 'en')
    }
    const again = await answer(badCsv, 'bad.csv', 'text/csv')
    expect(again).toContain(REFUSED.en)
    expect(again).not.toContain('has not been virus-scanned')
    // the scanner had no part in this refusal; its own reason is shown instead
    const misnamed = await answer(jpeg('misnamed for the list'), 'misnamed.png', 'image/png')
    expect(misnamed).toContain('The content does not match the file extension')
    expect(misnamed).not.toContain(REFUSED.en)
  })

  it('and says nothing about it to another workspace', async () => {
    now.session = who.other
    try {
      await toLibrary(bad, 'text-bad.png', 'image/png')
      await toOnboarding(badCsv, 'bad.csv', 'text/csv')
      const library = renderToStaticMarkup(await libraryPage('en'))
      expect(library).toContain('text-bad.png')
      expect(library).not.toContain(REFUSED.en)
      const theirs = queue(parseImportSourcesListResponse(await listed()) ?? [], 'en')
      expect(pieceOf(theirs, '<li', 'bad.csv')).toContain('has not been virus-scanned')
      expect(theirs).not.toContain(REFUSED.en)
    } finally {
      now.session = who.owner
    }
  })
})
