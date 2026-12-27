// B1-03: location data is gone from a merchant photo before it is stored; C6: an unapproved product photo is named before publishing.
// Real upload code with real migrations and real files on disk; only the session is stubbed.
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { storeUpload } from '../src/server/asset-upload'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createImportSource } from '../src/server/onboarding-sources'
import { stripLocation } from '../src/server/strip-location'
import { unapprovedProductPhotos } from '../src/server/unapproved-photos'

/** Orientation 6 and one GPS latitude, little-endian TIFF. */
function exif(): Buffer {
  const t = Buffer.alloc(8 + 2 + 24 + 4 + 2 + 12 + 4 + 24)
  t.write('II*\0', 0, 'latin1')
  t.writeUInt32LE(8, 4)
  t.writeUInt16LE(2, 8)
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    t.writeUInt16LE(tag, at)
    t.writeUInt16LE(type, at + 2)
    t.writeUInt32LE(count, at + 4)
    t.writeUInt32LE(value, at + 8)
  }
  entry(10, 0x0112, 3, 1, 6)
  entry(22, 0x8825, 4, 1, 38)
  t.writeUInt16LE(1, 38)
  entry(40, 0x0002, 5, 3, 56)
  for (let i = 0; i < 6; i += 1) t.writeUInt32LE(0x41424344, 56 + i * 4)
  return t
}
const segment = (marker: number, body: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([head, body])
}
const XMP =
  'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:Description exif:GPSLatitude="3,8.5N"><exif:GPSLongitude>101,41.2E</exif:GPSLongitude></rdf:Description></x:xmpmeta>'
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exif()])),
    segment(0xe1, Buffer.from(XMP, 'latin1')),
    segment(0xc0, Buffer.from([8, 3, 0, 4, 0, 1, 1, 0x11, 0])),
    Buffer.from([0xff, 0xd9]),
  ])

const expectClean = (stored: Buffer) => {
  const text = stored.toString('latin1')
  expect(text).not.toContain('DCBA')
  expect(text).not.toContain('3,8.5N')
  expect(text).not.toContain('101,41.2E')
  // the orientation tag stays, or phone photos would turn on their side
  expect(stored.readUInt16LE(text.indexOf('II*\0') + 10)).toBe(0x0112)
}

it('blanks the GPS block of a PNG and keeps its checksum right', () => {
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'latin1')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('eXIf', exif()), chunk('IEND', Buffer.alloc(0))])
  const out = Buffer.from(stripLocation(png))
  expect(out.toString('latin1')).not.toContain('DCBA')
  const length = out.readUInt32BE(8)
  expect(out.readUInt32BE(16 + length)).toBe(crc32(out.subarray(12, 16 + length)))
})

it('leaves other files alone', () => {
  const pdf = Buffer.from('%PDF-1.7 II*\0 exif:GPSLatitude="1"', 'latin1')
  expect(stripLocation(pdf)).toBe(pdf)
})

it('answers quickly for a crafted file and for one of a single byte', () => {
  const headers = Buffer.alloc(2 * 1024 * 1024)
  for (let at = 0; at < headers.length; at += 8) {
    headers.write('II*\0', at, 'latin1')
    headers.writeUInt32LE(8, at + 4)
  }
  const started = performance.now()
  for (const body of [Buffer.alloc(2 * 1024 * 1024, 'a'), Buffer.alloc(2 * 1024 * 1024, 'gps'), headers]) {
    stripLocation(Buffer.concat([Buffer.from([0xff, 0xd8]), body]))
  }
  expect(performance.now() - started).toBeLessThan(5_000)
  const tiny = Buffer.from('1')
  expect(stripLocation(tiny)).toBe(tiny)
})

it('stores no coordinates from the wizard or the library, and names unapproved product photos', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const root = mkdtempSync(path.join(tmpdir(), 'b103-'))
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    const db = createEntryDb(fixture.appDriver, 'admin')
    const platform = <T>(sql: string, params: unknown[] = []) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
      })
    await platform(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'walk-co', 'Walk', 'Walk', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId],
    )
    await platform("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'o@walk.test', 'O')", [userId])
    await platform("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const readStored = async () => {
      const rows = await platform<{ file_name: string; storage_key: string; sha256: string; size_bytes: string }>(
        'SELECT file_name, storage_key, sha256, size_bytes FROM source_file WHERE tenant_id = $1 ORDER BY created_at',
        [tenantId],
      )
      const storage = getDefaultStorefrontPublishBundle()?.storage
      return Promise.all(
        rows.map(async (row) => {
          const stored = await storage?.getObject({ tenantId, path: row.storage_key })
          expect(stored, row.storage_key).toBeTruthy()
          const bytes = Buffer.from(stored?.body ?? [])
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.sha256)
          expect(bytes.length).toBe(Number(row.size_bytes))
          return bytes
        }),
      )
    }

    const photo = jpeg()
    await createImportSource(db, session as never, {
      kind: 'file',
      fileName: 'floor.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: photo.length,
      contentBase64: photo.toString('base64'),
    })
    const [wizard] = await readStored()
    expectClean(wizard as Buffer)

    const second = Buffer.concat([jpeg(), Buffer.from([0])])
    const meta = { fileName: 'lamp.jpg', mimeType: 'image/jpeg', sizeBytes: second.length, group: 'product', originKind: 'uploaded' } as const
    const saved = await storeUpload(db, session as never, root, meta, second)
    const library = await readStored()
    expect(library).toHaveLength(2)
    expectClean(library[1] as Buffer)
    expect(saved?.storedSha256).toBe(
      createHash('sha256')
        .update(library[1] as Buffer)
        .digest('hex'),
    )

    const [asset] = await platform<{ id: string }>('SELECT id FROM asset WHERE tenant_id = $1', [tenantId])
    const [product] = await platform<{ id: string }>(
      "INSERT INTO product (tenant_id, model_no, name_zh, slug, status) VALUES ($1, 'L-1', '路灯', 'l-1', 'ACTIVE') RETURNING id",
      [tenantId],
    )
    await platform(
      "INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, confirmed_by, confirmed_at) VALUES ($1, $2, $3, 'MAIN', 0, $4, now())",
      [tenantId, product?.id, asset?.id, userId],
    )
    expect(await unapprovedProductPhotos(db, session as never)).toEqual([{ assetId: asset?.id, product: '路灯' }])
    await platform(
      "UPDATE source_file SET data_level = 'PUBLIC', data_level_confirmed_by = $2, data_level_confirmed_at = now() WHERE tenant_id = $1 AND file_name = 'lamp.jpg'",
      [tenantId, userId],
    )
    expect(await unapprovedProductPhotos(db, session as never)).toEqual([])
    await expect(unapprovedProductPhotos(db, { tenantId: randomUUID(), userId } as never)).rejects.toThrow()
  } finally {
    vi.unstubAllEnvs()
    await fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 120_000)
