// Batch 47: a photo given during onboarding is kept as source material and as a library photo (two records, two stored
// objects). It counts once against the storage limit, and Ops and the merchant read the same figure.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readStorageUse } from '../../../packages/db-repositories/src/storage-quota.ts'

const ctx = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', async (original) => ({ ...(await original()), useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { PUT } from '@/app/api/merchant/assets/uploads/route'
import { POST as sources } from '@/app/api/onboarding/sources/route'

const ORIGIN = 'https://admin.neutral-host.test'
const GB = 1024 ** 3
const A = '11111111-1111-4111-8111-111111110044'
const OWNER = '22222222-2222-4222-8222-222222220044'
const png = (seed: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16, seed)])
let tdb: TestDb
let root = ''

const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const count = async (table: string) => Number((await platform<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} WHERE tenant_id = $1`, [A]))[0]?.n)
/** Leaves `free` bytes under the default 10 GB. */
const fill = async (free: number) => {
  await platform('DELETE FROM tenant_brand_profile WHERE tenant_id = $1', [A])
  await platform('DELETE FROM asset WHERE tenant_id = $1', [A])
  await platform('DELETE FROM source_file WHERE tenant_id = $1', [A])
  await platform(
    `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
     VALUES ($1, 'DOCUMENT', 'UPLOADED', 'assets/big.pdf', 'application/pdf', $2, repeat('a', 64))`,
    [A, 10 * GB - free],
  )
}

const upload = (bytes: Buffer, name = 'photo.png', type = 'image/png') => {
  const query = new URLSearchParams({ fileName: name, mimeType: type, sizeBytes: String(bytes.byteLength), group: 'product', originKind: 'uploaded' })
  return PUT(
    new Request(`${ORIGIN}/api/merchant/assets/uploads?${query}`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': type },
      body: new Uint8Array(bytes),
    }),
  )
}
const json = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'storage-limit-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  ctx.session = { tenantId: A, userId: OWNER }
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [A],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@t.test', 'o')", [OWNER])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [A, OWNER])
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

describe('10 GB default', () => {
  it('counts a photo handed over in onboarding once, and takes its library copy when only one fits', async () => {
    const photo = png(7)
    await fill(photo.byteLength)
    const used = async () => createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER', readOnly: true }, readStorageUse)
    const before = (await used()).usedBytes
    // the wizard's two calls for one photo
    const kept = await sources(
      json('/api/onboarding/sources', {
        kind: 'file',
        fileName: 'lamp.png',
        fileSizeBytes: photo.byteLength,
        mimeType: 'image/png',
        contentBase64: photo.toString('base64'),
      }),
    )
    expect(kept.status, await kept.clone().text()).toBeLessThan(300)
    expect((await upload(photo, 'lamp.png')).status).toBeLessThan(300)
    expect(await count('source_file')).toBeGreaterThan(0)
    expect(await count('asset')).toBe(2)
    expect((await used()).usedBytes).toBe(before + BigInt(photo.byteLength))
    // another photo still does not fit
    expect((await upload(png(8), 'other.png')).status).toBeGreaterThanOrEqual(400)
  })

  it('counts a phone photo with a location once too: both copies are stored without it', async () => {
    // EXIF block with a GPS directory (tag 0x8825) holding one inline entry
    const exif = Buffer.from('4578696600004d4d002a00000008000188250004000000010000001a0000000000010001000200000002' + '4e000000' + '00000000', 'hex')
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exif.length + 2]), exif])
    const sof = Buffer.from('ffc0000b080010001001011100', 'hex')
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])])
    await fill(photo.byteLength)
    const used = () => createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER', readOnly: true }, readStorageUse)
    const before = (await used()).usedBytes
    const kept = await sources(
      json('/api/onboarding/sources', {
        kind: 'file',
        fileName: 'site.jpg',
        fileSizeBytes: photo.byteLength,
        mimeType: 'image/jpeg',
        contentBase64: photo.toString('base64'),
      }),
    )
    expect(kept.status).toBeLessThan(300)
    const first = await upload(photo, 'site.jpg', 'image/jpeg')
    expect(first.status, await first.clone().text()).toBeLessThan(300)
    // both copies hold the same bytes, and not the ones handed over
    expect(
      (
        await platform<{ n: string }>(
          `SELECT count(DISTINCT sha256)::text AS n FROM (SELECT sha256 FROM source_file WHERE tenant_id = $1 AND file_name = 'site.jpg' UNION ALL SELECT sha256 FROM asset WHERE tenant_id = $1 AND kind = 'IMAGE') f`,
          [A],
        )
      )[0]?.n,
    ).toBe('1')
    expect((await used()).usedBytes).toBe(before + BigInt(photo.byteLength))
    // the same photo again takes no room
    expect((await upload(photo, 'site.jpg', 'image/jpeg')).status).toBeLessThan(300)
  })
})

it('shows the same used figure on the library and the find page', async () => {
  await fill(10 * GB - 300 * 1024 ** 2)
  // a library photo that is also the logo, and material the merchant handed over that is not in the library
  const [logo] = await platform<{ id: string }>(
    `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
     VALUES ($1, 'IMAGE', 'UPLOADED', 'assets/logo.png', 'image/png', $2, repeat('b', 64)) RETURNING id`,
    [A, 100 * 1024 ** 2],
  )
  await platform(
    `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, storage_key, mime_type, size_bytes)
     VALUES ($1, $2, 'LOGO_LIGHT', 'PNG', 'assets/logo.png', 'image/png', $3)`,
    [A, logo?.id, 100 * 1024 ** 2],
  )
  await platform(
    `INSERT INTO source_file (tenant_id, kind, storage_key, sha256, mime_type, size_bytes, file_name)
     VALUES ($1, 'PDF', 'intake/catalog.pdf', repeat('c', 64), 'application/pdf', $2, 'catalog.pdf')`,
    [A, 20 * 1024 ** 2],
  )
  const html = async (page: Promise<unknown>) => renderToStaticMarkup((await page) as never)
  const { default: Library } = await import('@/app/assets/page')
  const { default: Find } = await import('@/app/assets/find/page')
  const figure = /Storage: [^<]*used \(includes original files\)\./
  const library = (await html(Library({ searchParams: Promise.resolve({}) } as never))).match(figure)?.[0]
  expect(library).toContain('of 10 GB used')
  expect((await html(Find({ searchParams: Promise.resolve({}) }))).match(figure)?.[0]).toBe(library)
}, 60_000)
