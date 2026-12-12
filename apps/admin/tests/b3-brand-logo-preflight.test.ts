import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/company/logo-preflight/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const a = 'b3040000-0000-4000-8000-000000000001'
const b = 'b3040000-0000-4000-8000-000000000002'
const viewer = 'b3040000-1000-4000-8000-000000000001'
const finance = 'b3040000-1000-4000-8000-000000000002'
const outsider = 'b3040000-1000-4000-8000-000000000003'
const raster = 'b3040000-2000-4000-8000-000000000001'
const unused = 'b3040000-2000-4000-8000-000000000002'
const foreign = 'b3040000-2000-4000-8000-000000000003'
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${a}','b3-logo-a','A Co.','A','VN','lighting','1.0'), ('${b}','b3-logo-b','B Co.','B','VN','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${viewer}','reader@example.test','Reader'), ('${finance}','fin@example.test','Finance'), ('${outsider}','other@example.test','Other');
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${a}','${viewer}','VIEWER'), ('${a}','${finance}','FINANCE'), ('${b}','${outsider}','OWNER');
    INSERT INTO asset (tenant_id,id,kind,origin,storage_key,mime_type,size_bytes,sha256,width,height) VALUES
      ('${a}','${raster}','IMAGE','UPLOADED','internal-a','image/png',128,repeat('a',64),300,200),
      ('${a}','${unused}','IMAGE','UPLOADED','internal-unused','image/png',128,repeat('b',64),400,400),
      ('${b}','${foreign}','IMAGE','UPLOADED','internal-b','image/png',128,repeat('c',64),10,10);
    INSERT INTO brand (tenant_id,logo_asset_id) VALUES ('${a}','${raster}'), ('${b}','${foreign}');
    INSERT INTO asset_rendition (tenant_id,asset_id,purpose,format,storage_key,mime_type,size_bytes) VALUES
      ('${a}','${raster}','LOGO_LIGHT','PNG','internal-light','image/png',65), ('${a}','${raster}','FAVICON','ICO','internal-favicon','image/x-icon',33),
      ('${a}','${raster}','RESPONSIVE','PNG','internal-thumb','image/png',28), ('${a}','${unused}','LOGO_DARK','SVG','internal-other','image/svg+xml',72),
      ('${b}','${foreign}','LOGO_DARK','SVG','internal-foreign','image/svg+xml',75);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: viewer })
  getDb.mockReset().mockResolvedValue(t.db)
})

describe('B3-04 GET /api/company/logo-preflight', () => {
  it('reports only the dimensions and recorded variants of the current tenant logo', async () => {
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(await response.json()).toEqual({
      logo: { assetId: raster, width: 300, height: 200, resolution: 'MEETS_MINIMUM', recordedVariants: { light: true, dark: false, favicon: true } },
    })
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true })
    currentSession.mockResolvedValue({ tenantId: b, userId: outsider })
    expect(await (await GET()).json()).toEqual({
      logo: { assetId: foreign, width: 10, height: 10, resolution: 'BELOW_MINIMUM', recordedVariants: { light: false, dark: true, favicon: false } },
    })
  })
  it('does not invent a logo or renditions if none is selected', async () => {
    await t.admin.exec(`SET ROLE app_platform; UPDATE brand SET logo_asset_id=NULL WHERE tenant_id='${a}'; RESET ROLE`)
    try {
      expect(await (await GET()).json()).toEqual({ logo: null })
    } finally {
      await t.admin.exec(`SET ROLE app_platform; UPDATE brand SET logo_asset_id='${raster}' WHERE tenant_id='${a}'; RESET ROLE`)
    }
  })
  it.each([
    ['image/png', null, 'UNKNOWN'],
    ['image/png', 299, 'BELOW_MINIMUM'],
    ['image/svg+xml', 99, 'NOT_APPLICABLE'],
  ] as const)('does not report resolution passed for %s, width %s', async (mime, width, expected) => {
    const update = async (m: string, w: number | null) =>
      t.db.asTenant({ tenantId: a, actor: 'SYSTEM' }, (tx) => tx.query('UPDATE asset SET mime_type=$1, width=$2 WHERE id=$3::uuid', [m, w, raster]))
    await update(mime, width)
    try {
      expect((await (await GET()).json()).logo.resolution).toBe(expected)
    } finally {
      await update('image/png', 300)
    }
  })
  it('rejects missing sessions before accessing the database', async () => {
    currentSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([finance, outsider])('rejects roles without access and cross-tenant sessions', async (userId) => {
    currentSession.mockResolvedValue({ tenantId: a, userId })
    const response = await GET()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: 'forbidden' })
  })
  it('sanitizes service failures', async () => {
    getDb.mockRejectedValue(new Error('secret object key'))
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'external_unavailable' })
  })
})
