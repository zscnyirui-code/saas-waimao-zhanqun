import { createTestDb, loadTestMigrations, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createExtendedPgRepositories, type ExtendedPgRepositories, type PgAssetRow } from '../src/index.ts'

const TENANT = 'b5000000-0000-4000-8000-000000000001'
const MEMBER = 'b5000000-0000-4000-8000-000000000002'
const KEY = 'fixtures/b5/licensed-stock.jpg'
const HASH = 'b5'.repeat(32)
type MigratedOrigin = 'UPLOADED' | 'AI_GENERATED' | 'AI_EDITED' | 'LICENSED_STOCK'

// 包级脚本默认验证旧基线；本套件只在已应用 0320 的独立数据库中验证新来源。
function allMigrations() {
  vi.stubEnv('PLATFORM_DB_ONLY_RANGE', '')
  try {
    return loadTestMigrations()
  } finally {
    vi.unstubAllEnvs()
  }
}

describe('B5 素材仓储：0320 后的来源契约', () => {
  let t: TestDb
  beforeAll(async () => {
    const files = allMigrations()
    expect(files.map((file) => file.name)).toContain('0320_b5_assets.sql')
    t = await createTestDb({ files, cache: false })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
        VALUES ('${TENANT}', 'b5-stock-fixture', 'Example Lighting', '示例照明', 'VN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name) VALUES ('${MEMBER}', 'b5@example.invalid', '示例编辑');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${MEMBER}', 'OWNER', 'ACTIVE');
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('公开的写入参数和返回行都列出数据库支持的四种来源', () => {
    type Insert = ExtendedPgRepositories['insertAssetInDb']
    expectTypeOf<Parameters<Insert>[0]['origin']>().toEqualTypeOf<MigratedOrigin>()
    expectTypeOf<PgAssetRow['origin']>().toEqualTypeOf<MigratedOrigin>()
  })

  it('写入图库元数据后，返回值和数据库都保留来源，不会默认当作实拍或 AI 素材', async () => {
    const row = await createExtendedPgRepositories(t.db).insertAssetInDb({
      tenantId: TENANT,
      userId: MEMBER,
      kind: 'IMAGE',
      origin: 'LICENSED_STOCK',
      storageKey: KEY,
      mimeType: 'image/jpeg',
      sizeBytes: 512,
      sha256: HASH,
    })
    expect(row).toMatchObject({ tenantId: TENANT, origin: 'LICENSED_STOCK', storageKey: KEY, sha256: HASH, isFactualDepiction: false, aiModel: null })
    const stored = await t.db.asTenant({ tenantId: TENANT, userId: MEMBER, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ origin: string; is_factual_depiction: boolean; ai_model: string | null }>(
        'SELECT origin, is_factual_depiction, ai_model FROM asset WHERE tenant_id = $1 AND id = $2',
        [TENANT, row.id],
      )
      return rows
    })
    expect(stored).toEqual([{ origin: 'LICENSED_STOCK', is_factual_depiction: false, ai_model: null }])
  })
})
