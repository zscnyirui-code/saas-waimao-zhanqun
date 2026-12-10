import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createTranslationMemoryRepository } from '../src/index.ts'

const tenantA = '748f25c0-0000-4000-8000-000000000001'
const tenantB = '748f25c0-0000-4000-8000-000000000002'
const userA = '748f25c0-0000-4000-8000-000000000011'
const editorA = '748f25c0-0000-4000-8000-000000000012'
const userB = '748f25c0-0000-4000-8000-000000000013'
const suspendedA = '748f25c0-0000-4000-8000-000000000014'
const a = { tenantId: tenantA, userId: userA }
const b = { tenantId: tenantB, userId: userB }
const segment = { sourceLocale: 'en', targetLocale: 'fr', sourceText: '  Frosted lens  ' } as const

describe('B7-04 确认的译文记忆 · 已迁移的 PostgreSQL 仓储', () => {
  let t: TestDb

  beforeAll(async () => {
    // The package-wide suite otherwise limits migrations to the original six;
    // membership lifecycle and sentence memory require 0110 and 0360 respectively.
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0360' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantA}','tm-fixture-a','Test A','测试甲','CN','lighting','1.0'),
             ('${tenantB}','tm-fixture-b','Test B','测试乙','CN','lighting','1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${userA}','owner-a@example.test','A'), ('${editorA}','editor@example.test','E'),
             ('${userB}','owner-b@example.test','B'), ('${suspendedA}','suspended@example.test','S');
      INSERT INTO membership (tenant_id,user_id,role,status,suspended_at)
      VALUES ('${tenantA}','${userA}','OWNER','ACTIVE',NULL), ('${tenantA}','${editorA}','ADMIN','ACTIVE',NULL),
             ('${tenantB}','${userB}','OWNER','ACTIVE',NULL), ('${tenantA}','${suspendedA}','EDITOR','SUSPENDED',now());
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await t?.close()
  })

  it('同一租户、语言对及完全相同的原句才能从另一仓储实例读回译文', async () => {
    const writer = createTranslationMemoryRepository(t.db)
    await writer.confirm(a, { ...segment, targetText: 'Lentille dépolie' })
    await writer.confirm(b, { ...segment, targetText: 'Verre dépoli' })
    const reader = createTranslationMemoryRepository(t.db)
    expect(await reader.lookup(a, segment)).toBe('Lentille dépolie')
    expect(await reader.lookup(b, segment)).toBe('Verre dépoli')
    expect(await reader.lookup(a, { ...segment, sourceText: segment.sourceText.trim() })).toBeNull()
    expect(await reader.lookup(a, { ...segment, sourceText: segment.sourceText.toUpperCase() })).toBeNull()
    expect(await reader.lookup(a, { ...segment, sourceLocale: 'de' })).toBeNull()
    expect(await reader.lookup(a, { ...segment, targetLocale: 'de' })).toBeNull()
  })

  it('第二人重新确认时更新同一个库记录和确认人，不遗留旧译文', async () => {
    const repo = createTranslationMemoryRepository(t.db)
    const revised = { ...segment, sourceText: 'Brushed finish' }
    await repo.confirm(a, { ...revised, targetText: 'Fini brossé' })
    await repo.confirm({ ...a, userId: editorA }, { ...revised, targetText: 'Finition brossée' })
    const records = await t.db.asTenant(
      { ...a, actor: 'MEMBER' },
      async (tx) =>
        (
          await tx.query<{ confirmed_by: string; target_text: string }>('SELECT confirmed_by, target_text FROM translation_memory WHERE source_text = $1', [
            revised.sourceText,
          ])
        ).rows,
    )
    expect(records).toEqual([{ confirmed_by: editorA, target_text: 'Finition brossée' }])
    expect(await repo.lookup(a, revised)).toBe('Finition brossée')
  })

  it('其他租户成员和已停用的成员不可读取或确认目标租户译文', async () => {
    const repo = createTranslationMemoryRepository(t.db)
    const privateSegment = { ...segment, sourceText: 'Synthetic private description' }
    await repo.confirm(a, { ...privateSegment, targetText: 'Description synthétique' })
    for (const userId of [userB, suspendedA]) {
      const wrong = { tenantId: tenantA, userId }
      await expect(repo.lookup(wrong, privateSegment)).rejects.toThrow()
      await expect(repo.confirm(wrong, { ...privateSegment, targetText: 'incorrect' })).rejects.toThrow()
    }
    expect(await repo.lookup(a, privateSegment)).toBe('Description synthétique')
  })
})
