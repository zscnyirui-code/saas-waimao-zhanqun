import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantA = '4b710000-0000-4000-8000-000000000001'
const tenantB = '4b710000-0000-4000-8000-000000000002'
const editor = '4b710000-0000-4000-8000-000000000011'
const viewer = '4b710000-0000-4000-8000-000000000012'
const ownerB = '4b710000-0000-4000-8000-000000000013'
const member = { tenantId: tenantA, userId: editor }
const otherMember = { tenantId: tenantB, userId: ownerB }
const input = { sourceLocale: 'en', sourceTerm: 'Test line lens', targetLocale: 'de', target: 'Prüflinse' }

describe('B7-01 · 在明确语言对内保存商户普通术语', () => {
  let db: TestDb
  const entry = () => import('@platform/db-repositories/merchant-glossary-term')

  beforeAll(async () => {
    // 不受仓储包老测试脚本的 PLATFORM_DB_ONLY_RANGE 限制。每次应用所有迁移。
    db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    await db.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantA}', 'b7-term-a', 'Tenant A', '甲', 'CN', 'lighting', '1.0'),
             ('${tenantB}', 'b7-term-b', 'Tenant B', '乙', 'CN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${editor}', 'b7-term-editor@example.test', 'Editor'),
             ('${viewer}', 'b7-term-viewer@example.test', 'Viewer'),
             ('${ownerB}', 'b7-term-owner@example.test', 'Owner B');
      INSERT INTO membership (tenant_id, user_id, role)
      VALUES ('${tenantA}', '${editor}', 'EDITOR'), ('${tenantA}', '${viewer}', 'VIEWER'),
             ('${tenantB}', '${ownerB}', 'OWNER');
      INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, note, origin, do_not_translate)
      VALUES ('${tenantA}', 'en', 'Seed term', 'de', 'Saatwort', 'Keep the pack note', 'PACK_SEED', false),
             ('${tenantA}', 'en', 'Lock example', 'de', 'Lock example', 'Explicit brand lock', 'MERCHANT', true),
             ('${tenantB}', 'en', 'Test line lens', 'de', 'Other tenant value', NULL, 'MERCHANT', false);
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  const readTerms = (actor: typeof member, sourceTerm: string) =>
    db.db.asTenant(
      { ...actor, actor: 'MEMBER', readOnly: true },
      async (tx) =>
        (
          await tx.query<{ id: string }>(
            `SELECT id, source_locale, locale, target, note, origin, do_not_translate
             FROM glossary_term WHERE source_term = $1 ORDER BY source_locale, locale`,
            [sourceTerm],
          )
        ).rows,
    )

  it('应用了术语表变更及其后的完整迁移', async () => {
    const applied = await db.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(applied.rows.map(({ name }) => name)).toEqual(loadMigrations().map(({ name }) => name))
    expect(applied.rows.some(({ name }) => name === '0360_b7_glossary.sql')).toBe(true)
  })

  it('同拼写不同源语言或目标语言各自保存，并保留另一个租户的词条', async () => {
    const { upsertMerchantGlossaryTerm } = await entry()
    expect(await upsertMerchantGlossaryTerm(db.db, member, input)).toBe(true)
    expect(await upsertMerchantGlossaryTerm(db.db, member, { ...input, sourceLocale: 'fr', target: 'Französische Linse' })).toBe(true)
    expect(await upsertMerchantGlossaryTerm(db.db, member, { ...input, targetLocale: 'es', target: 'Lente de prueba' })).toBe(true)
    expect(await readTerms(member, input.sourceTerm)).toMatchObject([
      { source_locale: 'en', locale: 'de', target: 'Prüflinse', origin: 'MERCHANT', do_not_translate: false },
      { source_locale: 'en', locale: 'es', target: 'Lente de prueba', origin: 'MERCHANT', do_not_translate: false },
      { source_locale: 'fr', locale: 'de', target: 'Französische Linse', origin: 'MERCHANT', do_not_translate: false },
    ])
    expect(await readTerms(otherMember, input.sourceTerm)).toMatchObject([{ source_locale: 'en', locale: 'de', target: 'Other tenant value' }])
  })

  it('改写种子译法时保留行和备注，实际改写审计一次，同值重试不写', async () => {
    const { upsertMerchantGlossaryTerm } = await entry()
    const seed = { ...input, sourceTerm: 'Seed term', target: 'Überarbeiteter Begriff' }
    const [before] = await readTerms(member, seed.sourceTerm)
    expect(before).toBeDefined()
    expect(await upsertMerchantGlossaryTerm(db.db, member, seed)).toBe(true)
    expect(await upsertMerchantGlossaryTerm(db.db, member, seed)).toBe(false)
    expect(await readTerms(member, seed.sourceTerm)).toMatchObject([
      { id: before?.id, target: seed.target, note: 'Keep the pack note', origin: 'MERCHANT', do_not_translate: false },
    ])
    const audits = await db.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT actor_id, metadata FROM audit_log WHERE action = $1 AND target_id = $2::uuid', ['glossary.upsert_term', before?.id]),
    )
    expect(audits.rows).toEqual([{ actor_id: editor, metadata: { sourceLocale: 'en', targetLocale: 'de' } }])
  })

  it('普通术语写入不能覆盖或解除禁译锁', async () => {
    const { upsertMerchantGlossaryTerm } = await entry()
    const sourceTerm = 'Lock example'
    const [locked] = await readTerms(member, sourceTerm)
    expect(locked).toBeDefined()
    expect(await upsertMerchantGlossaryTerm(db.db, member, { ...input, sourceTerm, target: 'Übersetzt' })).toBe(false)
    expect(await readTerms(member, sourceTerm)).toEqual([locked])
    const audits = await db.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT id FROM audit_log WHERE action = $1 AND target_id = $2::uuid', ['glossary.upsert_term', locked?.id]),
    )
    expect(audits.rows).toEqual([])
  })

  it('拒绝无效语言、相同语言、空内容和没有写权限的成员', async () => {
    const { upsertMerchantGlossaryTerm } = await entry()
    const denied = { ...input, sourceTerm: 'Denied example' }
    for (const patch of [{ sourceLocale: 'xx' }, { targetLocale: 'invalid' }, { targetLocale: 'en' }, { sourceTerm: ' ' }, { target: ' ' }]) {
      await expect(upsertMerchantGlossaryTerm(db.db, member, { ...denied, ...patch })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(upsertMerchantGlossaryTerm(db.db, { ...member, userId: viewer }, denied)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(upsertMerchantGlossaryTerm(db.db, { ...member, userId: ownerB }, denied)).rejects.toThrow()
    expect(await readTerms(member, denied.sourceTerm)).toEqual([])
    expect(await readTerms(otherMember, denied.sourceTerm)).toEqual([])
  })
})
