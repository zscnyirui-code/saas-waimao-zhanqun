import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantGlossaryLock } from '@platform/db-repositories/merchant-glossary-lock'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const a = '875b0000-0000-4000-8000-000000000001'
const b = '875b0000-0000-4000-8000-000000000002'
const editor = '875b0000-0000-4000-8000-000000000011'
const viewer = '875b0000-0000-4000-8000-000000000012'
const ownerB = '875b0000-0000-4000-8000-000000000013'
const member = { tenantId: a, userId: editor }
const lens = { sourceLocale: 'en', sourceTerm: 'Nova Lens', targetLocale: 'de' } as const

describe('B7-02 · 商户设置和解除指定语言对的禁译词', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0360' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${a}','b7-lock-a','A','甲','CN','lighting','1.0'), ('${b}','b7-lock-b','B','乙','CN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name)
      VALUES ('${editor}','b7-ed@example.test','Editor'), ('${viewer}','b7-read@example.test','Viewer'), ('${ownerB}','b7-b@example.test','Owner B');
      INSERT INTO membership (tenant_id,user_id,role)
      VALUES ('${a}','${editor}','EDITOR'), ('${a}','${viewer}','VIEWER'), ('${b}','${ownerB}','OWNER');
      INSERT INTO glossary_term (tenant_id,source_locale,source_term,locale,target,note,origin)
      VALUES ('${a}','en','Nova Lens','de','Linse','资料备注','PACK_SEED'), ('${a}','en','Nova Lens','fr','Lentille',NULL,'MERCHANT'),
             ('${a}','fr','Nova Lens','de','Andere',NULL,'FACT'), ('${b}','en','Nova Lens','de','Tenant B',NULL,'MERCHANT');
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('同一行从种子变成商户词条，保留备注；解绑改为指定译文；重试不重复写/审计', async () => {
    const read = () =>
      t.db.asTenant(
        { ...member, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query(
              "SELECT source_locale,locale,target,do_not_translate AS locked,origin,note FROM glossary_term WHERE source_term='Nova Lens' ORDER BY source_locale,locale",
            )
          ).rows,
      )
    expect(await setMerchantGlossaryLock(t.db, member, { ...lens, locked: true })).toBe(true)
    expect(await setMerchantGlossaryLock(t.db, member, { ...lens, locked: true })).toBe(false)
    expect(await read()).toEqual([
      { source_locale: 'en', locale: 'de', target: 'Nova Lens', locked: true, origin: 'MERCHANT', note: '资料备注' },
      { source_locale: 'en', locale: 'fr', target: 'Lentille', locked: false, origin: 'MERCHANT', note: null },
      { source_locale: 'fr', locale: 'de', target: 'Andere', locked: false, origin: 'FACT', note: null },
    ])
    expect(await setMerchantGlossaryLock(t.db, member, { ...lens, locked: false, target: 'Optik' })).toBe(true)
    expect(await setMerchantGlossaryLock(t.db, member, { ...lens, locked: false, target: 'Ignored retry' })).toBe(false)
    expect((await read())[0]).toMatchObject({ locked: false, target: 'Optik', note: '资料备注' })
    const audits = await t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query("SELECT metadata FROM audit_log WHERE action='glossary.set_lock' AND metadata->>'targetLocale'='de'"),
    )
    expect(audits.rows).toHaveLength(2)
    expect(audits.rows).toEqual(
      expect.arrayContaining([
        { metadata: { sourceLocale: 'en', targetLocale: 'de', locked: true } },
        { metadata: { sourceLocale: 'en', targetLocale: 'de', locked: false } },
      ]),
    )
    const other = await t.db.asTenant({ tenantId: b, userId: ownerB, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query("SELECT target,do_not_translate FROM glossary_term WHERE source_term='Nova Lens'"),
    )
    expect(other.rows).toEqual([{ target: 'Tenant B', do_not_translate: false }])
  })

  it('可以创建新的禁译词；解除不存在的词不创建普通译词；目标译文必须明确', async () => {
    const spelling = { sourceLocale: 'en', targetLocale: 'vi', sourceTerm: 'QX-2' }
    expect(await setMerchantGlossaryLock(t.db, member, { ...spelling, locked: false, target: 'unused' })).toBe(false)
    expect(await setMerchantGlossaryLock(t.db, member, { ...spelling, locked: true })).toBe(true)
    await expect(setMerchantGlossaryLock(t.db, member, { ...spelling, locked: false, target: ' ' })).rejects.toMatchObject({ code: 'invalid_input' })
    const current = await t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query("SELECT target,do_not_translate FROM glossary_term WHERE source_term='QX-2'"),
    )
    expect(current.rows).toEqual([{ target: 'QX-2', do_not_translate: true }])
  })

  it('只读和外租户成员不能写；无效或相同语言对不接受', async () => {
    const input = { ...lens, sourceTerm: 'Protected', locked: true } as const
    await expect(setMerchantGlossaryLock(t.db, { tenantId: a, userId: viewer }, input)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(setMerchantGlossaryLock(t.db, { tenantId: a, userId: ownerB }, input)).rejects.toThrow(/ACTIVE/)
    await expect(setMerchantGlossaryLock(t.db, member, { ...input, targetLocale: 'en' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(setMerchantGlossaryLock(t.db, member, { ...input, targetLocale: 'invalid' })).rejects.toMatchObject({ code: 'invalid_input' })
    const missing = await t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query("SELECT id FROM glossary_term WHERE source_term='Protected'"),
    )
    expect(missing.rows).toEqual([])
  })
})
