import { createTestDb, type TestDb } from '@platform/db/testing'
import { seedGlossaryFromSelectedPack } from '@platform/db-repositories/pack-glossary-seed'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const a = '0e87c280-0000-4000-8000-000000000001'
const b = '0e87c280-0000-4000-8000-000000000002'
const c = '0e87c280-0000-4000-8000-000000000003'
const editor = '0e87c280-0000-4000-8000-000000000011'
const viewer = '0e87c280-0000-4000-8000-000000000012'
const ownerB = '0e87c280-0000-4000-8000-000000000013'

describe('B7-01 按选定行业包版本初始化商户词库', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0360' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${a}', 'b7-seed-a', 'A', '甲', 'CN', 'lighting', '2.0'), ('${b}', 'b7-seed-b', 'B', '乙', 'CN', NULL, NULL),
             ('${c}', 'b7-seed-c', 'C', '丙', 'CN', NULL, NULL);
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${editor}', 'b7-editor@example.test', 'Editor'), ('${viewer}', 'b7-viewer@example.test', 'Viewer'),
             ('${ownerB}', 'b7-owner-b@example.test', 'Owner B');
      INSERT INTO membership (tenant_id, user_id, role)
      VALUES ('${a}', '${editor}', 'EDITOR'), ('${a}', '${viewer}', 'VIEWER'), ('${b}', '${ownerB}', 'OWNER'), ('${c}', '${ownerB}', 'OWNER');

      INSERT INTO pack_version (pack_id, version)
      SELECT id, v FROM industry_pack CROSS JOIN (VALUES ('2.0'), ('3.0')) versions(v) WHERE code IN ('lighting', 'appliance');
      INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target, do_not_translate, note)
      SELECT id, 'en', 'Lens', 'de', pack_code || version, false, NULL FROM pack_version WHERE version IN ('2.0', '3.0');
      INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target, do_not_translate, note)
      SELECT id, 'en', 'AX-1', 'fr', 'AX-1', true, 'Model' FROM pack_version WHERE pack_code='lighting' AND version='2.0';
      INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target)
      SELECT id, 'zh-CN', '光束角', 'en', 'beam angle' FROM pack_version WHERE pack_code='lighting' AND version='2.0';
      UPDATE pack_version SET status='PUBLISHED', published_at=now(), changelog='{"en":"Ready"}' WHERE version IN ('2.0', '3.0');
      INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, note, origin)
      VALUES ('${a}', 'zh-CN', '光束角', 'en', 'custom angle', 'Keep', 'MERCHANT');
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('只补本租户选中的行业与版本，不覆盖商户原词；重复执行不写词条或审计', async () => {
    expect(await seedGlossaryFromSelectedPack(t.db, { tenantId: a, userId: editor })).toBe(2)
    expect(await seedGlossaryFromSelectedPack(t.db, { tenantId: a, userId: editor })).toBe(0)
    const result = await t.db.asTenant({ tenantId: a, userId: editor, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const terms = await tx.query('SELECT source_locale, source_term, locale, target, do_not_translate, note, origin FROM glossary_term ORDER BY source_term')
      const audits = await tx.query("SELECT metadata FROM audit_log WHERE action='glossary.seed_from_pack'")
      return { terms: terms.rows, audits: audits.rows }
    })
    expect(result.terms).toEqual([
      { source_locale: 'en', source_term: 'AX-1', locale: 'fr', target: 'AX-1', do_not_translate: true, note: 'Model', origin: 'PACK_SEED' },
      { source_locale: 'en', source_term: 'Lens', locale: 'de', target: 'lighting2.0', do_not_translate: false, note: null, origin: 'PACK_SEED' },
      { source_locale: 'zh-CN', source_term: '光束角', locale: 'en', target: 'custom angle', do_not_translate: false, note: 'Keep', origin: 'MERCHANT' },
    ])
    expect(result.audits).toEqual([{ metadata: { inserted: 2 } }])
  })

  it('无行业包时不取其他租户的种子；空操作也要有写权限', async () => {
    expect(await seedGlossaryFromSelectedPack(t.db, { tenantId: b, userId: ownerB })).toBe(0)
    await expect(seedGlossaryFromSelectedPack(t.db, { tenantId: b, userId: editor })).rejects.toThrow(/ACTIVE/)
    await expect(seedGlossaryFromSelectedPack(t.db, { tenantId: a, userId: viewer })).rejects.toMatchObject({ code: 'forbidden' })
    const { rows } = await t.db.asTenant({ tenantId: b, userId: ownerB, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT id FROM glossary_term'))
    expect(rows).toEqual([])
  })

  it('只消费已发布种子；继续支持已经锁定的退役版本', async () => {
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO pack_version (pack_id, version) SELECT id, '4.0' FROM industry_pack WHERE code='appliance';
      INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target)
      SELECT id, 'en', 'Motor', 'de', 'Motor' FROM pack_version WHERE pack_code='appliance' AND version='4.0';
      UPDATE tenant SET industry_pack='appliance', industry_pack_version='4.0' WHERE id='${c}';
      RESET ROLE;
    `)
    const member = { tenantId: c, userId: ownerB }
    expect(await seedGlossaryFromSelectedPack(t.db, member)).toBe(0)
    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE tenant SET industry_pack_version='3.0' WHERE id='${c}';
      UPDATE pack_version SET status='RETIRED' WHERE pack_code='appliance' AND version='3.0';
      RESET ROLE;
    `)
    expect(await seedGlossaryFromSelectedPack(t.db, member)).toBe(1)
  })
})
