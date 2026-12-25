// B5-09: real upload, tag and search code with real migrations and the `admin` database entry; only the session is stubbed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { PUT } from '@/app/api/merchant/assets/[assetId]/tags/route'
import { differenceHash, similarGroups } from '@/app/assets/find/similar'
import { findAssets } from '@/server/asset-finder'
import { storeUpload } from '@/server/asset-upload'
import { updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `b5090000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenantA, tenantB, owner, other, sales, finance, product] = [id(1), id(2), id(3), id(4), id(5), id(6), id(7)]
const png = (seed: number) => {
  // 只需要过类型校验：PNG 签名加 IHDR 里的宽高
  const bytes = Buffer.alloc(40, seed)
  Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex').copy(bytes)
  return new Uint8Array(bytes)
}

describe('B5-09 asset search, tags and similar images', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let root = ''
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const as = (tenantId: string, userId: string) => {
    browser.session = { tenantId, userId }
    return browser.session as never
  }
  const tag = (assetId: string, tags: string[]) =>
    PUT(
      new Request(`${ORIGIN}/api/merchant/assets/${assetId}/tags`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ tags }),
      }),
      { params: Promise.resolve({ assetId }) },
    )
  const names = async (search: Parameters<typeof findAssets>[2]) => (await findAssets(db, as(tenantA, owner), search)).assets.map((a) => a.fileName).sort()

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b509-'))
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    for (const [tenant, slug] of [
      [tenantA, 'b509-a'],
      [tenantB, 'b509-b'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [user, tenant, role] of [
      [owner, tenantA, 'OWNER'],
      [other, tenantB, 'OWNER'],
      [sales, tenantA, 'SALES'],
      [finance, tenantA, 'FINANCE'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${role}-${user}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
    }
    for (const [fileName, seed, group] of [
      ['lamp.png', 1, 'product'],
      ['workshop.png', 2, 'factory'],
    ] as const) {
      await storeUpload(db, as(tenantA, owner), root, { fileName, mimeType: 'image/png', sizeBytes: 40, group, originKind: 'uploaded' }, png(seed))
    }
    await platform("INSERT INTO product (id, tenant_id, model_no, name_zh, slug) VALUES ($1, $2, 'LP-9', 'Panel', 'lp-9')", [product, tenantA])
    // 商户在产品页设主图走的就是这个保存
    const [lampRow] = await platform<{ id: string }>("SELECT a.id FROM asset a JOIN source_file s ON s.id = a.source_file_id WHERE s.file_name = 'lamp.png'")
    await updateMerchantProductBasic(db, as(tenantA, owner), product, { mainAssetId: lampRow?.id ?? '' })
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('saves tags and searches by name, type, tag and product; other tenant 404, read-only role 403', async () => {
    const lamp = (await findAssets(db, as(tenantA, owner), { q: 'LAMP' })).assets[0]
    if (!lamp) throw new Error('upload missing')
    expect(lamp.products).toEqual(['LP-9 · Panel'])

    as(tenantA, owner)
    expect((await tag(lamp.id.replaceAll('-', ''), ['catalog 2026', 'hero'])).status).toBe(200)
    const [row] = await platform<{ tags: string[] }>('SELECT tags FROM asset WHERE id = $1', [lamp.id])
    expect(row?.tags).toEqual(['product', 'tag:catalog 2026', 'tag:hero'])

    expect(await names({ tag: 'hero' })).toEqual(['lamp.png'])
    expect(await names({ type: 'factory' })).toEqual(['workshop.png'])
    expect(await names({ type: 'IMAGE' })).toEqual(['lamp.png', 'workshop.png'])
    expect(await names({ type: 'DOCUMENT' })).toEqual([])
    expect(await names({ product })).toEqual(['lamp.png'])
    expect((await findAssets(db, as(tenantA, owner), {})).tagOptions).toEqual(['catalog 2026', 'hero'])

    as(tenantB, other)
    expect((await tag(lamp.id, ['stolen'])).status).toBe(404)
    expect((await findAssets(db, as(tenantB, other), { product })).assets).toEqual([])

    expect((await findAssets(db, as(tenantA, sales), {})).canTag).toBe(false)
    expect((await tag(lamp.id, ['x'])).status).toBe(403)
    await expect(findAssets(db, as(tenantA, finance), {})).rejects.toMatchObject({ code: 'forbidden' })
    const [after] = await platform<{ tags: string[] }>('SELECT tags FROM asset WHERE id = $1', [lamp.id])
    expect(after?.tags).toEqual(['product', 'tag:catalog 2026', 'tag:hero'])
  })

  it('groups near-identical images and leaves different ones alone', () => {
    const pixels = (level: (x: number, y: number) => number) => {
      const out = new Uint8ClampedArray(9 * 8 * 4)
      for (let y = 0; y < 8; y += 1) for (let x = 0; x < 9; x += 1) out.fill(level(x, y), (y * 9 + x) * 4, (y * 9 + x) * 4 + 4)
      return out
    }
    const base = (x: number, y: number) => (x * 37 + y * 11) % 200
    const groups = similarGroups(
      new Map([
        ['a', differenceHash(pixels(base))],
        ['brighter', differenceHash(pixels((x, y) => base(x, y) + 30))],
        ['other', differenceHash(pixels((x, y) => 200 - base(x, y)))],
      ]),
    )
    expect(groups).toEqual([['a', 'brighter']])
  })
})
