// B7-01：原有 sourceZh 仓储入口在多源语言迁移后的真实表上仍表示中文源词。
import { createTestDb, loadTestMigrations, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createExtendedPgRepositories } from '../src/index.ts'

const READ_TENANT = 'b7000000-0000-4000-8000-000000000001'
const WRITE_TENANT = 'b7000000-0000-4000-8000-000000000002'
const READER = 'b7000000-0000-4000-8000-000000000011'
const WRITER = 'b7000000-0000-4000-8000-000000000012'

// 包的旧测试仍按 0001–0006 执行；仅本夹具在同步读取迁移文件时选择截至 0360 的版本。
function glossaryMigrations() {
  const previous = process.env.PLATFORM_DB_ONLY_RANGE
  try {
    process.env.PLATFORM_DB_ONLY_RANGE = '0001-0360'
    return loadTestMigrations()
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_DB_ONLY_RANGE
    else process.env.PLATFORM_DB_ONLY_RANGE = previous
  }
}

describe('B7-01：迁移 0360 后的中文源词仓储', () => {
  let t: TestDb

  beforeAll(async () => {
    const files = glossaryMigrations()
    expect(files.at(-1)?.name).toBe('0360_b7_glossary.sql')
    t = await createTestDb({ files })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${READ_TENANT}','b7-read','B7 Read','术语甲','VN','lighting','1.0'),
        ('${WRITE_TENANT}','b7-write','B7 Write','术语乙','VN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${READER}','reader-b7@example.invalid','Reader'),
        ('${WRITER}','writer-b7@example.invalid','Writer');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${READ_TENANT}','${READER}','OWNER'), ('${WRITE_TENANT}','${WRITER}','OWNER');
      INSERT INTO glossary_term (tenant_id,source_locale,source_term,locale,target) VALUES
        ('${READ_TENANT}','zh-CN','LED','vi','Đèn LED'),
        ('${READ_TENANT}','en','LED','vi','LED source in English'),
        ('${READ_TENANT}','zh-CN','LED','en','LED light'),
        ('${WRITE_TENANT}','en','LED','vi','English source preserved'),
        ('${WRITE_TENANT}','zh-CN','另一条','en','Other company term');
      RESET ROLE;
    `)
  }, 60_000)

  afterAll(async () => {
    if (t) await t.close()
  })

  it('列出本租户的中文源词，保留 sourceZh 形状与排序，不把相同拼写的英语源词算入', async () => {
    expect(await createExtendedPgRepositories(t.db).listGlossaryTermsFromDb(READ_TENANT, undefined, READER)).toEqual([
      { sourceZh: 'LED', locale: 'en', target: 'LED light' },
      { sourceZh: 'LED', locale: 'vi', target: 'Đèn LED' },
    ])
  })

  it('按目标语筛选时也只返回中文源词', async () => {
    const repo = createExtendedPgRepositories(t.db)
    expect(await repo.listGlossaryTermsFromDb(READ_TENANT, 'vi', READER)).toEqual([{ sourceZh: 'LED', locale: 'vi', target: 'Đèn LED' }])
    expect(await repo.listGlossaryTermsFromDb(READ_TENANT, 'fr', READER)).toEqual([])
  })

  it('同词同目标语的中文记录可新增、保留 ID 更新，原有英语源词与备注不被改写', async () => {
    const repo = createExtendedPgRepositories(t.db)
    const key = { tenantId: WRITE_TENANT, userId: WRITER, sourceZh: 'LED', locale: 'vi' }
    const first = await repo.upsertGlossaryTermInDb({ ...key, target: 'Đèn', note: 'initial' })
    expect(first).toEqual({ id: expect.any(String), sourceZh: 'LED', locale: 'vi', target: 'Đèn' })
    const updated = await repo.upsertGlossaryTermInDb({ ...key, target: 'Đèn LED', note: 'confirmed' })
    expect(updated).toEqual({ ...first, target: 'Đèn LED' })
    const persisted = await t.db.asTenant({ tenantId: WRITE_TENANT, userId: WRITER, actor: 'MEMBER' }, (tx) =>
      tx.query(`SELECT source_locale, target, note FROM glossary_term WHERE source_term = 'LED' AND locale = 'vi' ORDER BY source_locale`),
    )
    expect(persisted.rows).toEqual([
      { source_locale: 'en', target: 'English source preserved', note: null },
      { source_locale: 'zh-CN', target: 'Đèn LED', note: 'confirmed' },
    ])
  })
})
