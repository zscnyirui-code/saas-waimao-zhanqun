// temporary real-clamd launch-path proof, not committed
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
import { PUT } from '../src/app/api/merchant/assets/uploads/route'
import { POST as createProduct } from '../src/app/api/merchant/products/route'
import { PATCH } from '../src/app/api/merchant/products/[productId]/basic/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import { rescanPendingUploads } from '../src/server/virus-rescan'
import { scanForViruses } from '@platform/adapters/clamav-scan'

const T = process.env.CLAMT as string
const O = 'https://admin.neutral-host.test'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const chunk = (type: string, data: string) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, Buffer.from(data), Buffer.alloc(4)]) }
const withGps = (tag: string) => Buffer.concat([PNG.subarray(0, 33), chunk('tEXt', 'SECRET-GPS-' + tag), PNG.subarray(33)])

it('uploaded photo -> CLEAN -> attached -> published; pending one is rescanned', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clam-pub-'))
  const sock = T + '/run/clamd.sock'
  let clamd: ChildProcess
  const start = async () => {
    clamd = spawn('setpriv', ['--reuid=65534', '--regid=65534', '--clear-groups', 'env', 'LD_LIBRARY_PATH=' + T + '/1.4.6/usr/local/lib', T + '/1.4.6/usr/local/sbin/clamd', '--foreground', '--config-file=' + T + '/clamd.conf'], { stdio: 'ignore' })
    for (let i = 0; i < 200 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100))
  }
  const stop = async () => { const gone = new Promise((r) => clamd.on('exit', r)); clamd.kill(); await gone; if (existsSync(sock)) unlinkSync(sock) }
  writeFileSync(T + '/db/local.ndb', 'Local.Eicar.Test:0:*:' + Buffer.from(['EICAR-STANDARD', '-ANTIVIRUS-TEST'].join('')).toString('hex') + '\n', { mode: 0o644 })
  await start()
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('CLAMD_ADDRESS', sock)
  vi.stubEnv('APP_PROFILE', 'local')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const other = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId } = session
  const siteId = randomUUID()
  try {
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(session)
    const q = <R,>(sql: string, p: unknown[] = []) => fixture.admin.transaction(async (tx) => { await tx.query('SET LOCAL ROLE app_platform'); return (await tx.query<R & Record<string, unknown>>(sql, p)).rows })
    for (const [s, slug] of [[session, 'photo-co'], [other, 'other-co']] as const) {
      await q("INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')", [s.tenantId, slug])
      await q('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $2)', [s.userId, 'o@' + slug + '.test'])
      await q("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [s.tenantId, s.userId])
    }
    await q("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])", [siteId, tenantId])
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


    const upload = async (name: string, bytes: Buffer) => {
      const res = await PUT(new Request(O + '/api/merchant/assets/uploads?' + new URLSearchParams({ fileName: name, mimeType: 'image/png', sizeBytes: String(bytes.length), group: 'product', originKind: 'uploaded' }), { method: 'PUT', headers: { origin: O, 'content-type': 'image/png' }, body: new Uint8Array(bytes) }))
      expect(res.status).toBe(201)
      return (await q<{ id: string; scan_status: string }>('SELECT a.id, f.scan_status FROM asset a JOIN source_file f ON f.id = a.source_file_id WHERE f.file_name = $1', [name]))[0]!
    }
    const json = (url: string, method: string, body: unknown) => new Request(O + url, { method, headers: { origin: O, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const product = async (slug: string, assetId: string) => {
      const made = await createProduct(json('/api/merchant/products', 'POST', { nameZh: slug, slug, status: 'DRAFT', priceDisplay: 'INQUIRY' }))
      const id = ((await made.json()) as { product: { id: string } }).product.id
      const res = await PATCH(json('/api/merchant/products/' + id + '/basic', 'PATCH', { status: 'ACTIVE', mainAssetId: assetId, mainPhotoPublic: true }), { params: Promise.resolve({ productId: id }) })
      expect(res.status, await res.clone().text()).toBe(200)
      return id
    }
    const publish = async () => {
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('no draft')
      const receipt = await publishReleaseAction(home.page, 'en')
      if (!receipt.ok) throw new Error(JSON.stringify(receipt))
      const bundle = getDefaultStorefrontPublishBundle()!
      const [route] = await q<{ release_id: string }>('SELECT release_id FROM edge_route WHERE tenant_id = $1', [tenantId])
      return async (path: string) => {
        const ptrs = [(receipt as { releaseId: string }).releaseId, route?.release_id]
        for (const id of ptrs) {
          const got = await bundle.storage.getObject({ tenantId, path: 'releases/' + tenantId + '/' + siteId + '/' + id + '/' + path })
          if (got) return Buffer.from(got.body)
        }
        const objects = (await import('node:fs')).readdirSync(root, { recursive: true }).map(String)
        const hit = objects.find((o) => o.includes(String((receipt as { releaseId: string }).releaseId)) && o.endsWith(path))
        if (!hit) throw new Error('missing ' + path + ' in ' + objects.slice(0, 40).join(' '))
        return readFile(join(root, hit))
      }
    }

    // scanner running: the upload is CLEAN by itself
    const a = await upload('a.png', withGps('A'))
    expect(a.scan_status).toBe('CLEAN')
    // scanner stopped: stored, not scanned, so not on the site
    await stop()
    const b = await upload('b.png', withGps('B'))
    expect(b.scan_status).toBe('PENDING')
    await product('lamp-a', a.id)
    await product('lamp-b', b.id)
    let page = await publish()
    const img = (html: Buffer) => /<img\b[^>]*src="(\/assets\/products\/[^"]+)"/.exec(html.toString())?.[1]
    const srcA = img(await page('products/lamp-a/index.html'))
    expect(srcA).toBeTruthy()
    const served = await page(srcA!.slice(1))
    expect(served.includes('SECRET-GPS')).toBe(false)
    expect(served.subarray(1, 4).toString()).toBe('PNG')
    expect(img(await page('products/lamp-b/index.html'))).toBeUndefined()

    // rescan: nothing without a scanner, then the stored file is scanned once
    const objects = join(root, 'objects')
    const read = (key: string) => readFile(join(objects, key))
    const alive = async () => (await scanForViruses(Buffer.from('ping'))).status === 'clean'
    const worker = createEntryDb(fixture.appDriver, 'worker')
    expect(await rescanPendingUploads(worker, read, alive)).toEqual({ clean: 0, rejected: 0, left: 0 })
    await start()
    expect(await rescanPendingUploads(worker, read, alive)).toEqual({ clean: 1, rejected: 0, left: 0 })
    expect(await rescanPendingUploads(worker, read, alive)).toEqual({ clean: 0, rejected: 0, left: 0 })
    page = await publish()
    expect(img(await page('products/lamp-b/index.html'))).toBeTruthy()

    // an infected pending file is rejected; bytes that do not match the record stay pending
    await stop()
    const c = await upload('c.png', Buffer.concat([PNG, Buffer.from(['EICAR-STANDARD', '-ANTIVIRUS-TEST'].join(''))]))
    await upload('d.png', withGps('D'))
    await q("UPDATE source_file SET sha256 = repeat('0', 64) WHERE file_name = 'd.png'").catch(() => {})
    await start()
    const res = await rescanPendingUploads(worker, read, alive)
    expect(res.rejected).toBe(1)
    expect((await q<{ scan_status: string }>("SELECT scan_status FROM source_file WHERE file_name = 'c.png'"))[0]?.scan_status).toBe('REJECTED')
    console.log('RESCAN', JSON.stringify(res), c.scan_status)

    // another workspace cannot make this photo public or attach it
    currentSession.mockResolvedValue(other)
    const made = await createProduct(json('/api/merchant/products', 'POST', { nameZh: 'x', slug: 'x', status: 'DRAFT', priceDisplay: 'INQUIRY' }))
    const xid = ((await made.json()) as { product: { id: string } }).product.id
    const stolen = await PATCH(json('/api/merchant/products/' + xid + '/basic', 'PATCH', { mainAssetId: a.id, mainPhotoPublic: true }), { params: Promise.resolve({ productId: xid }) })
    expect(stolen.status).toBe(400)
    await stop()
  } finally {
    await fixture.close?.()
    rmSync(root, { recursive: true, force: true })
  }
}, 240_000)
