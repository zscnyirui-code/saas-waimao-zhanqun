import { lookupDoNotTranslateTerms } from '@platform/db-repositories/do-not-translate-repo'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantA = '59d6c101-0000-4000-8000-000000000001'
const tenantB = '59d6c101-0000-4000-8000-000000000002'
const editorA = '59d6c101-0000-4000-8000-000000000011'
const ownerB = '59d6c101-0000-4000-8000-000000000012'
const viewerA = '59d6c101-0000-4000-8000-000000000013'
const suspendedA = '59d6c101-0000-4000-8000-000000000014'
const financeA = '59d6c101-0000-4000-8000-000000000015'
const pair = { sourceLocale: 'en', targetLocale: 'fr' }

describe('B7-02 · 从已迁移的术语表读取明确标为禁译的原词', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0360' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${tenantA}','dnt-fixture-a','Fixture A','甲','CN','lighting','1.0'),
             ('${tenantB}','dnt-fixture-b','Fixture B','乙','CN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name)
      VALUES ('${editorA}','editor-a@example.test','Editor A'), ('${ownerB}','owner-b@example.test','Owner B'),
             ('${viewerA}','viewer-a@example.test','Viewer A'), ('${suspendedA}','inactive-a@example.test','Suspended A'),
             ('${financeA}','finance-a@example.test','Finance A');
      INSERT INTO membership (tenant_id,user_id,role,status,suspended_at)
      VALUES ('${tenantA}','${editorA}','EDITOR','ACTIVE',NULL), ('${tenantB}','${ownerB}','OWNER','ACTIVE',NULL),
             ('${tenantA}','${viewerA}','VIEWER','ACTIVE',NULL), ('${tenantA}','${suspendedA}','EDITOR','SUSPENDED',now()),
             ('${tenantA}','${financeA}','FINANCE','ACTIVE',NULL);
      INSERT INTO glossary_term (tenant_id,source_locale,locale,source_term,target,do_not_translate)
      VALUES ('${tenantA}','en','fr','Lumen-X','Lumen-X',true),
             ('${tenantA}','en','fr','A-03','A-03',true),
             ('${tenantA}','en','fr','Alpha','Alpha',false),
             ('${tenantA}','en','de','Arc','Arc',true),
             ('${tenantA}','de','fr','Dorn','Dorn',true),
             ('${tenantB}','en','fr','Tenant-B-only','Tenant-B-only',true);
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await t?.close()
  })

  it('只读明确的标志，精确区分大小写、源/目标语言和租户；去重并保留输入顺序', async () => {
    const result = await lookupDoNotTranslateTerms(
      t.db,
      { tenantId: tenantA, userId: editorA },
      {
        ...pair,
        candidates: ['A-03', 'lumen-x', 'Alpha', 'Arc', 'Dorn', 'Lumen-X ', 'Tenant-B-only', 'Lumen-X', 'A-03'],
      },
    )
    expect(result).toEqual(['A-03', 'Lumen-X'])
    expect(await lookupDoNotTranslateTerms(t.db, { tenantId: tenantB, userId: ownerB }, { ...pair, candidates: ['Lumen-X', 'Tenant-B-only'] })).toEqual([
      'Tenant-B-only',
    ])
  })

  it('只读成员可以查询；空候选也必须先校验读权限', async () => {
    const query = { ...pair, candidates: ['Lumen-X'] }
    expect(await lookupDoNotTranslateTerms(t.db, { tenantId: tenantA, userId: viewerA }, query)).toEqual(['Lumen-X'])
    expect(await lookupDoNotTranslateTerms(t.db, { tenantId: tenantA, userId: viewerA }, { ...pair, candidates: [] })).toEqual([])
    for (const userId of [ownerB, suspendedA, financeA]) {
      for (const candidates of [[], ['Lumen-X']]) {
        await expect(lookupDoNotTranslateTerms(t.db, { tenantId: tenantA, userId }, { ...pair, candidates })).rejects.toThrow()
      }
    }
  })

  it('语言对须有效且互异；一次最多接收 256 个候选', async () => {
    const member = { tenantId: tenantA, userId: editorA }
    const candidates = Array.from({ length: 256 }, (_, i) => `unused-${i}`)
    expect(await lookupDoNotTranslateTerms(t.db, member, { ...pair, candidates })).toEqual([])
    await expect(lookupDoNotTranslateTerms(t.db, member, { ...pair, candidates: [...candidates, 'Lumen-X'] })).rejects.toThrow()
    for (const locales of [
      { sourceLocale: 'xx', targetLocale: 'fr' },
      { sourceLocale: 'en', targetLocale: 'xy' },
      { sourceLocale: 'en', targetLocale: 'en' },
    ]) {
      await expect(lookupDoNotTranslateTerms(t.db, member, { ...locales, candidates: ['Lumen-X'] })).rejects.toThrow()
    }
  })
})
