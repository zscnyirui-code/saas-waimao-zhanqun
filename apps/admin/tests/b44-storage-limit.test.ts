// R-061 (A5-15): 10 GB of storage per workspace, the workspace's own limit wins. Real upload routes and database.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('@/app/assets/assets-desktop-live', () => ({ AssetsDesktopLive: () => null }))

import { POST as brands } from '@/app/api/brands/route'
import { POST as fonts } from '@/app/api/company/brand/fonts/route'
import { PUT } from '@/app/api/merchant/assets/uploads/route'
import { POST as kyb } from '@/app/api/merchant/kyb/submissions/route'
import { POST as sources } from '@/app/api/onboarding/sources/route'
import AssetsPage from '@/app/assets/page'
import BrandsPage from '@/app/brands/page'

const ORIGIN = 'https://admin.neutral-host.test'
const GB = 1024 ** 3
const A = '11111111-1111-4111-8111-111111110044'
const OWNER = '22222222-2222-4222-8222-222222220044'
const png = (seed: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16, seed)])
const woff2 = (() => {
  const bytes = Buffer.alloc(64)
  bytes.write('wOF2', 0, 'latin1')
  bytes.writeUInt32BE(0x00010000, 4)
  bytes.writeUInt32BE(64, 8)
  bytes.writeUInt16BE(1, 12)
  return bytes
})()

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
const ownLimit = (bytes: number | null) => platform('UPDATE tenant SET free_limit_storage_bytes = $2 WHERE id = $1', [A, bytes])

const upload = (bytes: Buffer, name = 'photo.png') => {
  const query = new URLSearchParams({ fileName: name, mimeType: 'image/png', sizeBytes: String(bytes.byteLength), group: 'product', originKind: 'uploaded' })
  return PUT(
    new Request(`${ORIGIN}/api/merchant/assets/uploads?${query}`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'image/png' },
      body: new Uint8Array(bytes),
    }),
  )
}
const json = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const material = (bytes: Buffer, name = 'certificate.pdf') =>
  sources(
    json('/api/onboarding/sources', {
      kind: 'file',
      fileName: name,
      fileSizeBytes: bytes.byteLength,
      mimeType: 'application/pdf',
      contentBase64: bytes.toString('base64'),
    }),
  )
const font = () =>
  fonts(
    json('/api/company/brand/fonts', {
      action: 'upload_woff2',
      fileName: 'brand.woff2',
      format: 'woff2',
      selfHostedOnly: true,
      contentBase64: woff2.toString('base64'),
    }),
  )
const logo = async (bytes: Buffer) => {
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'save', brandName: 'Acme Sub', tone: 'INDUSTRIAL', siteSlug: 'acme-sub', tagline: '' })) form.set(k, v)
  form.set('logoFile', new File([new Uint8Array(bytes)], 'logo.png', { type: 'image/png' }))
  const res = await brands(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  return new URL(res.headers.get('location') ?? '', ORIGIN).searchParams
}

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
  it('refuses a photo past the limit and says how much is used', async () => {
    await fill(10)
    const res = await upload(png(1))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ reason: 'storage_full', usedBytes: String(10 * GB - 10), limitBytes: String(10 * GB) })
    expect(await count('source_file')).toBe(0)
    expect(await count('asset')).toBe(1)
  })

  it('takes a photo that still fits, and the same photo again when full', async () => {
    await fill(png(2).byteLength)
    expect((await upload(png(2))).status).toBe(201)
    expect((await upload(png(2))).status).toBe(200)
  })

  it('refuses a material file past the limit', async () => {
    await fill(3)
    const res = await material(Buffer.from('%PDF-1.4\n%%EOF\n'))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ reason: 'storage_full' })
    expect(await count('source_file')).toBe(0)
  })

  it('refuses a brand font past the limit', async () => {
    await fill(3)
    const res = await font()
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ reason: 'storage_full' })
    expect(await count('asset')).toBe(1)
  })

  it('refuses a logo past the limit', async () => {
    await fill(3)
    const back = await logo(png(3))
    expect(back.get('error')).toBe('storage_full')
    expect(back.get('detail')).toBe(`${10 * GB - 3}-${10 * GB}`)
    expect(await count('asset')).toBe(1)
  })

  it('lets only one of two uploads take the last room', async () => {
    await fill(png(4).byteLength)
    const statuses = (await Promise.all([upload(png(4)), upload(png(5), 'other.png')])).map((r) => r.status)
    expect(statuses.sort()).toEqual([201, 422])
  })
})

describe("the workspace's own limit", () => {
  it('wins over the default in both directions', async () => {
    await fill(3)
    await ownLimit(20 * GB)
    expect((await upload(png(6))).status).toBe(201)
    await fill(GB)
    await ownLimit(5 * GB)
    expect((await upload(png(7))).status).toBe(422)
    await ownLimit(null)
  })
})

describe('the assets page', () => {
  it('shows used and limit', async () => {
    await fill(9 * GB)
    const html = renderToStaticMarkup(await AssetsPage({ searchParams: Promise.resolve({ live: '1' }) }))
    expect(html).toContain('data-storage-quota')
    expect(html).toContain('1 GB of 10 GB')
  })
})

describe('a logo whose brand is not saved', () => {
  const onDisk = () => {
    const dir = path.join(root, 'objects', 'brand-logos', A)
    return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.png')).length : 0
  }

  it('leaves no file behind when the address is taken', async () => {
    await fill(GB)
    expect((await logo(png(8))).get('done')).toBe('saved')
    expect(onDisk()).toBe(1)
    expect((await logo(png(9))).get('error')).toBe('address_taken')
    expect(onDisk()).toBe(1)
  })
})

describe('the refusal on the logo pages', () => {
  it('words the figures', async () => {
    const html = renderToStaticMarkup(await BrandsPage({ searchParams: Promise.resolve({ error: 'storage_full', detail: `${9 * GB}-${10 * GB}` }) }))
    expect(html).toContain('9 GB of 10 GB used')
    expect(html).toContain('logos and fonts cannot be deleted there')
  })
})

describe('evidence that must always be accepted', () => {
  it('takes a verification document when the library is full', async () => {
    await fill(0)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/platform')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_44')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
    const res = await kyb(
      json('/api/merchant/kyb/submissions', {
        legalName: 'Acme',
        countryRegion: 'MY',
        registrationNumber: '202601000001',
        legalRepresentative: 'Lee',
        registeredAddress: 'Street 1',
        licenseFile: { name: 'reg.pdf', type: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4 reg').toString('base64') },
        ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
        uboDeclaration: true,
        supplementRemark: '',
      }),
    )
    expect(res.status).toBe(201)
  })
})
