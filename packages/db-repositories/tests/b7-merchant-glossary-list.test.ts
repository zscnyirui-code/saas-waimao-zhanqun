import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantA = '4b720000-0000-4000-8000-000000000001'
const tenantB = '4b720000-0000-4000-8000-000000000002'
const viewer = '4b720000-0000-4000-8000-000000000011'
const sales = '4b720000-0000-4000-8000-000000000012'
const suspended = '4b720000-0000-4000-8000-000000000013'
const ownerB = '4b720000-0000-4000-8000-000000000014'
const member = { tenantId: tenantA, userId: viewer }
const pair = { sourceLocale: 'en', targetLocale: 'de' }

describe('B7-01 · 商户读取指定语言对的普通术语', () => {
  let db: TestDb
  const entry = () => import('@platform/db-repositories/merchant-glossary-list')

  beforeAll(async () => {
    // 此验收明确绕过老仓储测试的分段迁移，使用当前全部迁移。
    db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    await db.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantA}', 'b7-term-read-a', 'Tenant A', '甲', 'CN', 'lighting', '1.0'),
             ('${tenantB}', 'b7-term-read-b', 'Tenant B', '乙', 'CN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${viewer}', 'b7-list-viewer@example.test', 'Viewer'), ('${sales}', 'b7-list-sales@example.test', 'Sales'),
             ('${suspended}', 'b7-list-suspended@example.test', 'Suspended'), ('${ownerB}', 'b7-list-owner@example.test', 'Owner B');
      INSERT INTO membership (tenant_id, user_id, role, status, suspended_at)
      VALUES ('${tenantA}', '${viewer}', 'VIEWER', 'ACTIVE', NULL), ('${tenantA}', '${sales}', 'SALES', 'ACTIVE', NULL),
             ('${tenantA}', '${suspended}', 'EDITOR', 'SUSPENDED', now()), ('${tenantB}', '${ownerB}', 'OWNER', 'ACTIVE', NULL);
      INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, note, origin, do_not_translate)
      VALUES ('${tenantA}', 'en', 'Zulu', 'de', 'Ziel', NULL, 'PACK_SEED', false),
             ('${tenantA}', 'en', 'Alpha', 'de', 'Anfang', 'Not a response field', 'MERCHANT', false),
             ('${tenantA}', 'en', 'Mixed lock', 'de', 'Mixed lock', NULL, 'MERCHANT', true),
             ('${tenantA}', 'fr', 'Alpha', 'de', 'Französisch', NULL, 'MERCHANT', false),
             ('${tenantA}', 'en', 'Alpha', 'es', 'Inicio', NULL, 'MERCHANT', false),
             ('${tenantA}', 'de', 'Anfang', 'en', 'Reverse direction', NULL, 'MERCHANT', false),
             ('${tenantB}', 'en', 'Alpha', 'de', 'Other tenant', NULL, 'MERCHANT', false);
      INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target)
      SELECT '${tenantA}', 'en', 'Item ' || lpad(n::text, 3, '0'), 'ko', '합성어 ' || n
      FROM generate_series(1, 103) AS n;
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  it('使用所有当前迁移，而不只是术语表基线', async () => {
    const applied = await db.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(applied.rows.map(({ name }) => name)).toEqual(loadMigrations().map(({ name }) => name))
    expect(applied.rows.some(({ name }) => name === '0360_b7_glossary.sql')).toBe(true)
  })

  it('在只读会员事务内只返回当前租户的普通译法和明确语言方向', async () => {
    const { listMerchantGlossaryTerms } = await entry()
    const transact = vi.spyOn(db.db, 'asTenant')
    try {
      expect(await listMerchantGlossaryTerms(db.db, member, pair)).toEqual({
        terms: [
          { sourceTerm: 'Alpha', target: 'Anfang' },
          { sourceTerm: 'Zulu', target: 'Ziel' },
        ],
        nextSourceTerm: null,
      })
      expect(transact).toHaveBeenCalledWith({ ...member, actor: 'MEMBER', readOnly: true }, expect.any(Function))
    } finally {
      transact.mockRestore()
    }
    expect(await listMerchantGlossaryTerms(db.db, { tenantId: tenantB, userId: ownerB }, pair)).toEqual({
      terms: [{ sourceTerm: 'Alpha', target: 'Other tenant' }],
      nextSourceTerm: null,
    })
    expect(await listMerchantGlossaryTerms(db.db, member, { sourceLocale: 'de', targetLocale: 'en' })).toEqual({
      terms: [{ sourceTerm: 'Anfang', target: 'Reverse direction' }],
      nextSourceTerm: null,
    })
  })

  it('稳定分页；恰好满最后一页或已经没有记录时不给出下一页游标', async () => {
    const { listMerchantGlossaryTerms } = await entry()
    const first = await listMerchantGlossaryTerms(db.db, member, { ...pair, limit: 1 })
    expect(first).toEqual({ terms: [{ sourceTerm: 'Alpha', target: 'Anfang' }], nextSourceTerm: 'Alpha' })
    const last = await listMerchantGlossaryTerms(db.db, member, { ...pair, limit: 1, afterSourceTerm: 'Alpha' })
    expect(last).toEqual({ terms: [{ sourceTerm: 'Zulu', target: 'Ziel' }], nextSourceTerm: null })
    expect(await listMerchantGlossaryTerms(db.db, member, { ...pair, afterSourceTerm: 'Zulu' })).toEqual({ terms: [], nextSourceTerm: null })
    expect(await listMerchantGlossaryTerms(db.db, member, { ...pair, targetLocale: 'ja' })).toEqual({ terms: [], nextSourceTerm: null })
  })

  it('省略数量取默认 50 项，最多 100 项且游标排除上一页最后一项', async () => {
    const { listMerchantGlossaryTerms } = await entry()
    const largePair = { sourceLocale: 'en', targetLocale: 'ko' }
    const defaultPage = await listMerchantGlossaryTerms(db.db, member, largePair)
    expect(defaultPage.terms).toHaveLength(50)
    expect(defaultPage.nextSourceTerm).toBe('Item 050')
    const largePage = await listMerchantGlossaryTerms(db.db, member, { ...largePair, limit: 100 })
    expect(largePage.terms).toHaveLength(100)
    expect(largePage.nextSourceTerm).toBe('Item 100')
    const tail = await listMerchantGlossaryTerms(db.db, member, { ...largePair, afterSourceTerm: 'Item 100' })
    expect(tail.terms.map(({ sourceTerm }) => sourceTerm)).toEqual(['Item 101', 'Item 102', 'Item 103'])
    expect(tail.nextSourceTerm).toBeNull()
  })

  it('拒绝错误语言对、数量、空游标和没有有效读取权限的成员', async () => {
    const { listMerchantGlossaryTerms } = await entry()
    for (const patch of [
      { sourceLocale: 'unknown' },
      { targetLocale: 'invalid' },
      { targetLocale: 'en' },
      { limit: 0 },
      { limit: 101 },
      { limit: 2.5 },
      { afterSourceTerm: '  ' },
    ]) {
      await expect(listMerchantGlossaryTerms(db.db, member, { ...pair, ...patch })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(listMerchantGlossaryTerms(db.db, { ...member, userId: sales }, pair)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(listMerchantGlossaryTerms(db.db, { ...member, userId: suspended }, pair)).rejects.toThrow()
    await expect(listMerchantGlossaryTerms(db.db, { ...member, userId: ownerB }, pair)).rejects.toThrow()
  })
})
