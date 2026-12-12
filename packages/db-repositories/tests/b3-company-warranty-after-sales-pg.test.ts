import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantCompanyWarrantyAfterSales } from '@platform/db-repositories/company-warranty-after-sales'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const primary = 'b3250000-0000-4000-8000-000000000001'
const other = 'b3250000-0000-4000-8000-000000000002'
const absent = 'b3250000-0000-4000-8000-000000000003'
const malformed = 'b3250000-0000-4000-8000-000000000004'
const legacyNull = 'b3250000-0000-4000-8000-000000000005'
const competing = 'b3250000-0000-4000-8000-000000000006'
const editor = 'b3250000-0000-4000-8000-000000000011'
const viewer = 'b3250000-0000-4000-8000-000000000012'
const suspended = 'b3250000-0000-4000-8000-000000000013'
const otherOwner = 'b3250000-0000-4000-8000-000000000014'
const neighbours = { incoterms: ['FOB'], ports: ['Da Nang'], payment_methods: ['T/T'], sample_policy: 'on request' }
const initial = { ...neighbours, warranty: '12 months', after_sales: 'email' }
const action = 'company_profile.warranty_after_sales.set'
const member = (tenantId = primary, userId = editor) => ({ tenantId, userId })
const edit = (expectedWarranty: string | null, expectedAfterSales: string | null, warranty: string | null, afterSales: string | null) => ({
  expectedWarranty,
  expectedAfterSales,
  warranty,
  afterSales,
})
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${primary}','warranty-primary','Primary Co','甲','VN','lighting','1.0'),
      ('${other}','warranty-other','Other Co','乙','VN','lighting','1.0'),
      ('${absent}','warranty-absent','No Profile Co','丙','VN','lighting','1.0'),
      ('${malformed}','warranty-malformed','Legacy Co','丁','VN','lighting','1.0'),
      ('${legacyNull}','warranty-null','Null Co','戊','VN','lighting','1.0'),
      ('${competing}','warranty-compete','Competing Co','己','VN','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${editor}','warranty-editor@example.test','Editor'),
      ('${viewer}','warranty-viewer@example.test','Viewer'),
      ('${suspended}','warranty-suspended@example.test','Suspended'),
      ('${otherOwner}','warranty-other@example.test','Other owner');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${primary}','${editor}','EDITOR','ACTIVE',NULL), ('${primary}','${viewer}','VIEWER','ACTIVE',NULL),
      ('${primary}','${suspended}','EDITOR','SUSPENDED',now()), ('${other}','${otherOwner}','OWNER','ACTIVE',NULL),
      ('${absent}','${editor}','OWNER','ACTIVE',NULL), ('${malformed}','${editor}','OWNER','ACTIVE',NULL),
      ('${legacyNull}','${editor}','OWNER','ACTIVE',NULL), ('${competing}','${editor}','OWNER','ACTIVE',NULL);
    INSERT INTO company_profile (tenant_id,trade_terms,updated_at) VALUES
      ('${primary}',$terms$${JSON.stringify(initial)}$terms$,'2026-01-01T00:00:00Z'),
      ('${other}','{"warranty":"other tenant only"}','2026-01-01T00:00:00Z'),
      ('${malformed}','{"warranty":{"old":"retained"},"after_sales":"email"}','2026-01-01T00:00:00Z'),
      ('${legacyNull}','{"incoterms":["FOB"],"warranty":null,"after_sales":"by email"}','2026-01-01T00:00:00Z'),
      ('${competing}',$terms$${JSON.stringify(initial)}$terms$,'2026-01-01T00:00:00Z');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// Real merchant GET uses this same read permission and projection.
async function readTerms(actor = member()): Promise<Record<string, unknown> | null | undefined> {
  return t.db.asTenant({ ...actor, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ terms: Record<string, unknown> | null }>(
      `SELECT (SELECT trade_terms FROM company_profile WHERE tenant_id = $1::uuid) AS terms
       WHERE app_member_can($1::uuid, 'fact.manage', 'read')`,
      [actor.tenantId],
    )
    const terms = rows[0]?.terms
    if (terms === null || terms === undefined) return terms
    const keys = ['incoterms', 'ports', 'payment_methods', 'sample_policy', 'warranty', 'after_sales'] as const
    return Object.fromEntries(keys.filter((key) => Object.hasOwn(terms, key)).map((key) => [key, terms[key]]))
  })
}

async function effects(tenantId: string) {
  return t.db.asTenant({ ...member(tenantId), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const time = await tx.query<{ changed: string }>('SELECT updated_at::text AS changed FROM company_profile WHERE tenant_id = $1::uuid', [tenantId])
    const audit = await tx.query(
      'SELECT actor_id, target_type, target_id, metadata FROM audit_log WHERE action = $1 AND tenant_id = $2::uuid ORDER BY created_at, id',
      [action, tenantId],
    )
    return { updatedAt: time.rows[0]?.changed, audit: audit.rows }
  })
}

describe('B3-02 原子维护商户企业质保与售后条款', () => {
  it('一次更新两项，原文与相邻条款经已有投影可读，重试不改变更新时间或再次审计', async () => {
    const warranty = '  24 months\n按订单编号核验。  '
    const afterSales = 'Email support first'
    const change = edit(initial.warranty, initial.after_sales, warranty, afterSales)
    expect(await setMerchantCompanyWarrantyAfterSales(t.db, member(), change)).toEqual({ warranty, afterSales, changed: true })
    expect(await readTerms(member(primary, viewer))).toEqual({ ...neighbours, warranty, after_sales: afterSales })
    const recorded = await effects(primary)
    expect(recorded.audit).toEqual([
      { actor_id: editor, target_type: 'COMPANY_PROFILE', target_id: primary, metadata: { fields: ['warranty', 'after_sales'] } },
    ])
    expect(await setMerchantCompanyWarrantyAfterSales(t.db, member(), change)).toEqual({ warranty, afterSales, changed: false })
    expect(await effects(primary)).toEqual(recorded)
    expect(await readTerms(member(other, otherOwner))).toEqual({ warranty: 'other tenant only' })
  })

  it('任一旧条款变化都会拒绝另一项覆盖，不作半次更新或审计', async () => {
    const before = await readTerms()
    const recorded = await effects(primary)
    const warranty = before?.warranty as string
    const afterSales = before?.after_sales as string
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(), edit(null, afterSales, warranty, 'replace after-sales'))).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(), edit(warranty, null, 'replace warranty', afterSales))).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await readTerms()).toEqual(before)
    expect(await effects(primary)).toEqual(recorded)
  })

  it('显式清除旧 JSON null 键，保留另一项；实际只更改哪一项就审计哪一项', async () => {
    const merchant = member(legacyNull)
    expect(await readTerms(merchant)).toEqual({ incoterms: ['FOB'], warranty: null, after_sales: 'by email' })
    const clearWarranty = edit(null, 'by email', null, 'by email')
    expect(await setMerchantCompanyWarrantyAfterSales(t.db, merchant, clearWarranty)).toEqual({ warranty: null, afterSales: 'by email', changed: true })
    expect(await readTerms(merchant)).toEqual({ incoterms: ['FOB'], after_sales: 'by email' })
    const recorded = await effects(legacyNull)
    expect(recorded.audit).toEqual([{ actor_id: editor, target_type: 'COMPANY_PROFILE', target_id: legacyNull, metadata: { fields: ['warranty'] } }])
    expect(await setMerchantCompanyWarrantyAfterSales(t.db, merchant, clearWarranty)).toEqual({ warranty: null, afterSales: 'by email', changed: false })
    expect(await effects(legacyNull)).toEqual(recorded)
    expect(await setMerchantCompanyWarrantyAfterSales(t.db, merchant, edit(null, 'by email', null, null))).toEqual({
      warranty: null,
      afterSales: null,
      changed: true,
    })
    expect(await readTerms(merchant)).toEqual({ incoterms: ['FOB'] })
    expect((await effects(legacyNull)).audit).toContainEqual({
      actor_id: editor,
      target_type: 'COMPANY_PROFILE',
      target_id: legacyNull,
      metadata: { fields: ['after_sales'] },
    })
  })

  it.each([
    ['查看者', viewer],
    ['已停用成员', suspended],
    ['其他租户成员', otherOwner],
  ])('拒绝 %s，不写入或增加审计', async (_, userId) => {
    const before = await readTerms()
    const prior = await effects(primary)
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(primary, userId), edit(null, null, 'never', 'never'))).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await readTerms()).toEqual(before)
    expect(await effects(primary)).toEqual(prior)
  })

  it('缺档时不隐式新建档案', async () => {
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(absent), edit(null, null, 'test', 'test'))).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(await readTerms(member(absent))).toBeNull()
    expect((await effects(absent)).audit).toEqual([])
  })

  it('校验明示参数并拒绝覆盖旧非文本条款，原值及审计不变', async () => {
    const eq = await effects(primary)
    const invalid = { expectedWarranty: null, expectedAfterSales: null, warranty: 'not saved' } as Parameters<typeof setMerchantCompanyWarrantyAfterSales>[2]
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(), invalid)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, member(), edit(null, null, 'policy', '\t   '))).rejects.toMatchObject({
      code: 'invalid_input',
    })
    expect(await effects(primary)).toEqual(eq)
    const historic = member(malformed)
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, historic, edit(null, 'email', null, null))).rejects.toMatchObject({ code: 'conflict' })
    expect(await readTerms(historic)).toEqual({ warranty: { old: 'retained' }, after_sales: 'email' })
    expect((await effects(malformed)).audit).toEqual([])
  })

  it('竞争同一份旧条款时只采纳一份完整政策，同时保留并发编辑的相邻键', async () => {
    const merchant = member(competing)
    const updateOther = t.db.asTenant({ ...merchant, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `UPDATE company_profile SET trade_terms = jsonb_set(trade_terms, '{ports}', '["Penang"]'::jsonb)
         WHERE tenant_id = $1::uuid`,
        [competing],
      ),
    )
    const changes = [
      setMerchantCompanyWarrantyAfterSales(t.db, merchant, edit(initial.warranty, initial.after_sales, 'First warranty', 'First after sales')),
      setMerchantCompanyWarrantyAfterSales(t.db, merchant, edit(initial.warranty, initial.after_sales, 'Second warranty', 'Second after sales')),
    ]
    const [outcomes] = await Promise.all([Promise.allSettled(changes), updateOther])
    const passed = outcomes.filter((outcome) => outcome.status === 'fulfilled')
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected')
    expect(passed).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({ code: 'conflict' })
    const winner = passed[0]?.value
    expect(await readTerms(merchant)).toEqual({ ...neighbours, ports: ['Penang'], warranty: winner?.warranty, after_sales: winner?.afterSales })
    expect((await effects(competing)).audit).toHaveLength(1)
  })
})
