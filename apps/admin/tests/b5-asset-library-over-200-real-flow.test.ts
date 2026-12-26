// B5-09: a workspace with more than 200 stored files still reaches every one of them, and their folders, from the library.
// Real route handler, server code, migrations and `admin` database entry; only the session is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { GET as catalog } from '@/app/api/merchant/assets/route'
import { parseCatalogAssetsResponse } from '@/app/assets/upload/asset-upload-model'
import { findAssets } from '@/server/asset-finder'
import { listLibraryAssets } from '@/server/merchant-assets'

const id = (n: number) => `b5200000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenantA, tenantB, owner, other] = [id(1), id(2), id(3), id(4)]
const TOTAL = 230

describe('asset library with more than 200 files', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const platform = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql, params)
    })
  const as = (tenantId: string, userId: string) => {
    browser.session = { tenantId, userId }
    return browser.session as never
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    for (const [tenant, user, slug] of [
      [tenantA, owner, 'b5200-a'],
      [tenantB, other, 'b5200-b'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${slug}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, user])
    }
    // photo-1.png is the oldest file and the only one in its folder
    await platform(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, tags, created_at)
       SELECT $1::uuid, 'IMAGE', 'UPLOADED', 'assets/' || $1::uuid || '/photo-' || n || '.png', 'image/png', 10, lpad(to_hex(n), 64, '0'),
              CASE WHEN n = 1 THEN ARRAY['product', 'folder:First catalogue'] ELSE ARRAY['product'] END,
              '2026-01-01T00:00:00Z'::timestamptz + n * interval '1 minute'
         FROM generate_series(1, $2::int) n`,
      [tenantA, TOTAL],
    )
    await platform(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, tags)
       VALUES ($1, 'IMAGE', 'UPLOADED', 'assets/other/secret.png', 'image/png', 10, repeat('f', 64), ARRAY['folder:Other company'])`,
      [tenantB],
    )
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('/assets lists every stored file of the workspace, the oldest one with its folder', async () => {
    const files = await listLibraryAssets(db, as(tenantA, owner))
    expect(files).toHaveLength(TOTAL)
    expect(files.find((file) => file.fileName === 'photo-1.png')?.folderName).toBe('First catalogue')
    expect(files.some((file) => file.fileName === 'secret.png')).toBe(false)
  })

  it('/assets/upload still offers the folder that holds only the oldest file', async () => {
    as(tenantA, owner)
    const response = await catalog()
    const parsed = parseCatalogAssetsResponse(response.status, await response.json())
    if (parsed.kind !== 'connected') throw new Error(`catalogue is ${parsed.kind}`)
    expect(parsed.folders.map((folder) => folder.name)).toEqual(['First catalogue'])
    expect(parsed.assets).toHaveLength(TOTAL)
  })

  it('/assets/find counts every match, not the first 200', async () => {
    expect((await findAssets(db, as(tenantA, owner), { type: 'product' })).assets).toHaveLength(TOTAL)
    expect((await findAssets(db, as(tenantB, other), {})).assets.map((file) => file.fileName)).toEqual(['secret.png'])
  })
})
