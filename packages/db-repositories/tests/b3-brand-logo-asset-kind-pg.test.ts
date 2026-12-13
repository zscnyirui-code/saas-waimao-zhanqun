import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories/extended-sql-repos'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'b3040000-0000-4000-8000-000000000001'
const emptyTenant = 'b3040000-0000-4000-8000-000000000002'
const otherTenant = 'b3040000-0000-4000-8000-000000000003'
const userId = 'b3040000-0000-4000-8000-000000000011'
const otherUser = 'b3040000-0000-4000-8000-000000000012'
const missing = 'b3040000-0000-4000-8000-000000000099'
const tenant = { tenantId, userId }
const unconfigured = { tenantId: emptyTenant, userId }
const other = { tenantId: otherTenant, userId: otherUser }
const original = { primary: '#123456', radius: '4px' }
const replacement = { primary: '#765432', radius: '6px' }

let t: TestDb
let repos: ReturnType<typeof createExtendedPgRepositories>
let raster: string
let video: string
let document: string
let svg: string
let videoWithoutBrand: string
let foreign: string

function input(member: typeof tenant, logoAssetId: string | null, designTokens = replacement, tone: 'INDUSTRIAL' | 'PREMIUM' = 'PREMIUM') {
  return { ...member, logoAssetId, designTokens, tone }
}

// Same tenant-scoped logo linkage as the existing logo preflight read; also inspect other brand fields for partial writes.
async function readBrand(member = tenant) {
  return t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query(
      `SELECT b.logo_asset_id, b.design_tokens, b.tone, b.updated_at::text, a.kind, a.mime_type
         FROM brand b LEFT JOIN asset a ON (a.tenant_id,a.id) = (b.tenant_id,b.logo_asset_id)
        WHERE b.tenant_id = $1::uuid`,
      [member.tenantId],
    )
    return rows[0] ?? null
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  repos = createExtendedPgRepositories(t.db)
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${tenantId}', 'brand-logo-bound', 'Synthetic Co', '甲', 'VN', 'lighting', '1.0'),
      ('${emptyTenant}', 'brand-logo-empty', 'Empty Co', '乙', 'VN', 'lighting', '1.0'),
      ('${otherTenant}', 'brand-logo-other', 'Other Co', '丙', 'VN', 'lighting', '1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${userId}','brand-logo-owner@example.test','Owner'), ('${otherUser}','brand-logo-other@example.test','Other owner');
    INSERT INTO membership (tenant_id,user_id,role,status) VALUES
      ('${tenantId}','${userId}','OWNER','ACTIVE'), ('${emptyTenant}','${userId}','OWNER','ACTIVE'),
      ('${otherTenant}','${otherUser}','OWNER','ACTIVE');
    RESET ROLE;
  `)
  const saveAsset = async (member: typeof tenant, kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT', name: string, mimeType: string, hex: string): Promise<string> => {
    const asset = await repos.insertAssetInDb({
      ...member,
      kind,
      origin: 'UPLOADED',
      storageKey: `synthetic/${name}`,
      mimeType,
      sizeBytes: 512,
      sha256: hex.repeat(64),
    })
    return asset.id
  }
  raster = await saveAsset(tenant, 'IMAGE', 'raster.png', 'image/png', 'a')
  svg = await saveAsset(tenant, 'IMAGE', 'vector.svg', 'image/svg+xml', 'b')
  video = await saveAsset(tenant, 'VIDEO', 'clip.mp4', 'video/mp4', 'c')
  document = await saveAsset(tenant, 'DOCUMENT', 'proof.pdf', 'application/pdf', 'd')
  foreign = await saveAsset(other, 'IMAGE', 'other.png', 'image/png', 'e')
  videoWithoutBrand = await saveAsset(unconfigured, 'VIDEO', 'empty-tenant-clip.mp4', 'video/mp4', 'f')
  await repos.upsertBrandInDb(input(tenant, raster, original, 'INDUSTRIAL'))
  await repos.upsertBrandInDb(input(other, foreign, original, 'INDUSTRIAL'))
}, 120_000)

afterAll(async () => {
  await t?.close()
})

describe('B3-04 企业标志库限制来源素材种类', () => {
  it.each([
    ['VIDEO', () => video],
    ['DOCUMENT', () => document],
  ])('拒绝同租户 %s，不更新已有标志、品牌设定或时间', async (_, assetId) => {
    const before = await readBrand()
    expect(before).not.toBeNull()
    await expect(repos.upsertBrandInDb(input(tenant, assetId()))).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await readBrand()).toEqual(before)
  })

  it('在没有品牌行时拒绝视频，不创建违法绑定', async () => {
    expect(await readBrand(unconfigured)).toBeNull()
    await expect(repos.upsertBrandInDb(input(unconfigured, videoWithoutBrand))).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await readBrand(unconfigured)).toBeNull()
  })

  it('拒绝跨租户图片和不存在的素材，不更改任一租户的品牌信息', async () => {
    const before = await readBrand()
    const otherBefore = await readBrand(other)
    await expect(repos.upsertBrandInDb(input(tenant, foreign))).rejects.toThrow()
    await expect(repos.upsertBrandInDb(input(tenant, missing))).rejects.toThrow()
    expect(await readBrand()).toEqual(before)
    expect(await readBrand(other)).toEqual(otherBefore)
  })

  it('保持无像素元数据的栅格 IMAGE、SVG IMAGE 和显式清除行为', async () => {
    expect(await repos.upsertBrandInDb(input(tenant, raster))).toMatchObject({ logoAssetId: raster })
    expect(await readBrand()).toMatchObject({ kind: 'IMAGE', mime_type: 'image/png', logo_asset_id: raster })
    expect(await repos.upsertBrandInDb(input(tenant, svg))).toMatchObject({ logoAssetId: svg })
    expect(await readBrand()).toMatchObject({ kind: 'IMAGE', mime_type: 'image/svg+xml', logo_asset_id: svg })
    expect(await repos.upsertBrandInDb(input(tenant, null))).toMatchObject({ logoAssetId: null })
    expect(await readBrand()).toMatchObject({ logo_asset_id: null, kind: null, mime_type: null, design_tokens: replacement })
  })
})
