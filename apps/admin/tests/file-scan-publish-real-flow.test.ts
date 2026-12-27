// B1-03 / B5 end to end: a photo uploaded by the merchant, approved for the public and linked as main photo reaches the compiled
// buyer site only after a real answer "clean". Real upload, real adapter, real step, real compiler; the clamd it talks to is a FAKE
// server inside this test (it looks for the EICAR test string and is no virus scanner). The approval and
// the web-size copy go through the real publication code of the photo page.
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createFileScannerFromEnv } from '../../../packages/adapters/src/file-scan-clamd.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { storeUpload } from '@/server/asset-upload'
import { scanPendingUploads } from '@/server/file-scan'
import { updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { publishPhoto } from '@/server/photo-publication'

const EICAR = ['X5O!P%@AP[4', '\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-', 'ANTIVIRUS-TEST-', 'FILE!$H+H*'].join('')
const T0 = Date.parse('2026-12-25T08:00:00Z')
const png = (label: string) =>
  new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16), Buffer.from(label, 'latin1')]))

/** the smallest JPEG header the platform reads as an 8 x 8 picture: what the browser hands over as web-size copy */
const jpeg = (label: string) =>
  new Uint8Array(Buffer.concat([Buffer.from('ffd8ffc0001108000800080301220002110103110100', 'hex'), Buffer.from(label, 'latin1')]))

describe('an uploaded photo on its way to the buyer', () => {
  let tdb: TestDb
  let root = ''
  let clamd: Server
  let port = 0
  let siteId = ''
  let session: { tenantId: string; userId: string }
  let db: ReturnType<typeof createEntryDb>
  const sql = <T>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })

  /** upload, approve, link as main photo, and the web-size copy; returns the bytes of original and copy */
  const photo = async (slug: string, content: string) => {
    const original = png(`GPS 3.1390N 101.6869E ${content}`)
    const copy = jpeg(`web copy of ${slug}`)
    expect(
      await storeUpload(
        db,
        session as never,
        root,
        { fileName: `${slug}.png`, mimeType: 'image/png', sizeBytes: original.byteLength, group: 'product', originKind: 'uploaded' },
        original,
      ),
    ).toEqual({ duplicate: false })
    const [asset] = await sql<{ id: string }>('SELECT a.id FROM asset a JOIN source_file s ON s.id = a.source_file_id WHERE s.file_name = $1', [`${slug}.png`])
    const [product] = await sql<{ id: string }>(
      "INSERT INTO product (tenant_id, model_no, name_zh, slug, status) VALUES ($1, $2, $2, $2, 'ACTIVE') RETURNING id",
      [session.tenantId, slug],
    )
    await updateMerchantProductBasic(db, session as never, String(product?.id), { mainAssetId: String(asset?.id) })
    await publishPhoto(db, session as never, String(asset?.id), {
      attest: true,
      focalX: 0.5,
      focalY: 0.5,
      logoPermission: null,
      faceConsent: null,
      renditions: [Buffer.from(copy).toString('base64')],
    })
    return { original, copy }
  }
  const published = async () => {
    const site = await assembleMerchantSiteSpecFromDb({ db, session: session as never, siteId, activeLocale: 'en' })
    return Object.values(site.binaryFiles ?? {}).map((f) => Buffer.from(f.content).toString('hex'))
  }
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
  const scan = (scannerEnv: Record<string, string>, hours: number) =>
    scanPendingUploads(createEntryDb(tdb.appDriver, 'worker'), {
      scanner: createFileScannerFromEnv(scannerEnv),
      storageRoot: root,
      now: new Date(T0 + hours * 3_600_000),
    })

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'scan-publish-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    clamd = createServer((socket) => {
      const parts: Buffer[] = []
      socket.on('error', () => {})
      socket.on('data', (data) => {
        parts.push(data)
        const all = Buffer.concat(parts)
        if (!all.subarray(-4).equals(Buffer.alloc(4))) return
        const end = all[0] === 0x7a ? '\0' : '\n'
        socket.end(all.includes(EICAR, 0, 'latin1') ? `stream: Eicar-Test-Signature FOUND${end}` : `stream: OK${end}`)
      })
    })
    await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
    port = (clamd.address() as { port: number }).port
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('acme', 'Acme', '甲', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const [u] = await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('owner@acme.test', 'Owner') RETURNING id")
    session = { tenantId: String(t?.id), userId: String(u?.id) }
    env.session = session
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    siteId = String((await sql<{ id: string }>('INSERT INTO site (tenant_id) VALUES ($1) RETURNING id', [session.tenantId]))[0]?.id)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    await new Promise<void>((resolve) => clamd.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('stays off the site without a scanner or with one that is down, appears once clean, and never when infected', async () => {
    const lamp = await photo('lamp', 'a normal photo')
    const virus = await photo('virus', EICAR)
    expect(await published()).toEqual([])

    expect(await scan({}, 0)).toMatchObject({ configured: false, clean: 0 })
    expect(await published()).toEqual([])
    // nothing listens on port 1
    expect(await scan({ CLAMD_HOST: '127.0.0.1', CLAMD_PORT: '1' }, 0)).toMatchObject({ clean: 0, rejected: 0 })
    expect(await published()).toEqual([])

    expect(await scan({ CLAMD_HOST: '127.0.0.1', CLAMD_PORT: String(port) }, 2)).toMatchObject({ clean: 1, rejected: 1 })
    const onSite = await published()
    // exactly the web copy of the clean photo: neither the infected one nor any original (which still holds its location)
    expect(onSite).toEqual([hex(lamp.copy)])
    expect(onSite).not.toContain(hex(lamp.original))
    expect(onSite).not.toContain(hex(virus.copy))
  })

  it('offers a public PDF to buyers only after a clean answer, and an infected one never', async () => {
    for (const [name, content] of [
      ['good-brochure', 'fine'],
      ['bad-brochure', EICAR],
    ]) {
      const body = new Uint8Array(Buffer.from(`%PDF-1.4\n${name} ${content}`, 'latin1'))
      const meta = { fileName: `${name}.pdf`, mimeType: 'application/pdf', sizeBytes: body.byteLength, group: 'general', originKind: 'uploaded' } as const
      expect(await storeUpload(db, session as never, root, meta, body)).toEqual({ duplicate: false })
      await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
        tx.query(
          "UPDATE source_file SET data_level = 'PUBLIC', data_level_confirmed_by = app_user_id(), data_level_confirmed_at = now() WHERE file_name = $1",
          [meta.fileName],
        ),
      )
    }
    const offered = async () => {
      const site = await assembleMerchantSiteSpecFromDb({ db, session: session as never, siteId, activeLocale: 'en' })
      const pages = JSON.stringify(site.buyerPages)
      return ['good-brochure', 'bad-brochure'].filter((name) => pages.includes(name))
    }
    expect(await offered()).toEqual([])
    await scan({}, 100)
    expect(await offered()).toEqual([])
    expect(await scan({ CLAMD_HOST: '127.0.0.1', CLAMD_PORT: String(port) }, 100)).toMatchObject({ clean: 1, rejected: 1 })
    expect(await offered()).toEqual(['good-brochure'])
  })
})
