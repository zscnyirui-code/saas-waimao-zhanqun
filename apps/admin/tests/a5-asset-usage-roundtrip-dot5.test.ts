// A5-15 / B5-09: logical bytes in a local catalog, not physical storage or a quota check.
// Original metadata goes through the production repository. Already-generated renditions
// are SQL fixtures; this does not upload files, run an image processor or bill a tenant.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/assets/storage-usage/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

async function owner(fixture: TestDb, slug: string) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Fixture','示例','MY','lighting','1.0','ACTIVE')`,
      [tenantId, slug],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, `${slug}@example.test`])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
  })
  return { tenantId, userId }
}

async function expectUsage(member: { tenantId: string; userId: string }, assetBytes: string, renditionBytes: string, totalBytes: string) {
  currentSession.mockResolvedValue(member)
  const response = await GET(new Request('https://merchant.example.test/api/merchant/assets/storage-usage'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toStrictEqual({ assetBytes, renditionBytes, totalBytes })
}

it('counts each saved asset once, not once per digest or rendition, on the next merchant GET', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = await owner(fixture, 'usage-alpha')
    const b = await owner(fixture, 'usage-beta')
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const catalog = createExtendedPgRepositories(db)
    const saveUpload = (key: string) =>
      catalog.insertAssetInDb({
        ...a,
        kind: 'IMAGE',
        origin: 'UPLOADED',
        storageKey: `tenants/${a.tenantId}/assets/${key}.png`,
        mimeType: 'image/png',
        sizeBytes: 2201,
        sha256: 'ab'.repeat(32),
      })

    await expectUsage(a, '0', '0', '0')
    const first = await saveUpload('original')
    await expectUsage(a, '2201', '0', '2201')
    const copy = await saveUpload('copy')
    expect(copy.id).not.toBe(first.id)
    expect(copy.sha256).toBe(first.sha256)
    await expectUsage(a, '4402', '0', '4402')
    await expectUsage(b, '0', '0', '0')

    await catalog.insertAssetInDb({
      ...b,
      kind: 'IMAGE',
      origin: 'LICENSED_STOCK',
      storageKey: `tenants/${b.tenantId}/assets/stock.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 608,
      sha256: 'cd'.repeat(32),
    })
    await expectUsage(b, '608', '0', '608')
    await expectUsage(a, '4402', '0', '4402')

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO asset_rendition (tenant_id,asset_id,purpose,format,width,height,storage_key,mime_type,size_bytes)
         VALUES ($1,$2,'RESPONSIVE','WEBP',480,320,$3,'image/webp',432),
                ($1,$2,'RESPONSIVE','AVIF',480,320,$4,'image/avif',271)`,
        [a.tenantId, first.id, first.storageKey + '.webp', first.storageKey + '.avif'],
      )
    })

    await expectUsage(a, '4402', '703', '5105')
    await expectUsage(b, '608', '0', '608')
    await expectUsage(a, '4402', '703', '5105')
  } finally {
    await fixture.close()
  }
}, 120_000)
