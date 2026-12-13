import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantCompanySamplePolicy } from '@platform/db-repositories/company-sample-policy'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const main = 'b3200000-0000-4000-8000-000000000001'
const noProfile = 'b3200000-0000-4000-8000-000000000002'
const other = 'b3200000-0000-4000-8000-000000000003'
const malformed = 'b3200000-0000-4000-8000-000000000004'
const overlapping = 'b3200000-0000-4000-8000-000000000005'
const competing = 'b3200000-0000-4000-8000-000000000006'
const owner = 'b3200000-0000-4000-8000-000000000011'
const viewer = 'b3200000-0000-4000-8000-000000000012'
const suspended = 'b3200000-0000-4000-8000-000000000013'
const otherOwner = 'b3200000-0000-4000-8000-000000000014'
const initial = { incoterms: ['FOB'], ports: ['Da Nang'], payment_methods: ['T/T'], sample_policy: 'on request', warranty: '12 months', after_sales: 'email' }
const action = 'company_profile.sample_policy.set'
const member = (tenantId = main, userId = owner) => ({ tenantId, userId })
const edit = (expectedSamplePolicy: string | null, samplePolicy: string | null) => ({ expectedSamplePolicy, samplePolicy })
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${main}', 'sample-policy-main', 'Main Co', '甲', 'VN', 'lighting', '1.0'),
      ('${noProfile}', 'sample-policy-none', 'None Co', '乙', 'VN', 'lighting', '1.0'),
      ('${other}', 'sample-policy-other', 'Other Co', '丙', 'VN', 'lighting', '1.0'),
      ('${malformed}', 'sample-policy-legacy', 'Legacy Co', '丁', 'VN', 'lighting', '1.0'),
      ('${overlapping}', 'sample-policy-overlap', 'Overlap Co', '戊', 'VN', 'lighting', '1.0'),
      ('${competing}', 'sample-policy-compete', 'Compete Co', '己', 'VN', 'lighting', '1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${owner}','sample-owner@example.test','Owner'),
      ('${viewer}','sample-viewer@example.test','Viewer'),
      ('${suspended}','sample-suspended@example.test','Suspended'),
      ('${otherOwner}','sample-other@example.test','Other owner');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${main}','${owner}','OWNER','ACTIVE',NULL),
      ('${main}','${viewer}','VIEWER','ACTIVE',NULL),
      ('${main}','${suspended}','EDITOR','SUSPENDED',now()),
      ('${noProfile}','${owner}','OWNER','ACTIVE',NULL),
      ('${other}','${otherOwner}','OWNER','ACTIVE',NULL),
      ('${malformed}','${owner}','OWNER','ACTIVE',NULL),
      ('${overlapping}','${owner}','OWNER','ACTIVE',NULL),
      ('${competing}','${owner}','OWNER','ACTIVE',NULL);
    INSERT INTO company_profile (tenant_id,trade_terms,intro_zh,updated_at) VALUES
      ('${main}',$terms$${JSON.stringify(initial)}$terms$,'Private profile introduction','2026-01-01T00:00:00Z'),
      ('${other}','{"ports":["Penang"],"sample_policy":"other tenant only"}',NULL,'2026-01-01T00:00:00Z'),
      ('${malformed}','{"incoterms":["FOB"],"sample_policy":{"legacy":"kept"}}',NULL,'2026-01-01T00:00:00Z'),
      ('${overlapping}',$terms$${JSON.stringify(initial)}$terms$,NULL,'2026-01-01T00:00:00Z'),
      ('${competing}',$terms$${JSON.stringify(initial)}$terms$,NULL,'2026-01-01T00:00:00Z');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// Same permission-checked SQL projection as the unchanged GET /api/company/trade-terms.
async function readTerms(actor = member()): Promise<Record<string, unknown> | null | undefined> {
  return t.db.asTenant({ ...actor, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ terms: Record<string, unknown> | null }>(
      `SELECT (SELECT trade_terms FROM company_profile WHERE tenant_id = $1::uuid) AS terms
       WHERE app_member_can($1::uuid, 'fact.manage', 'read')`,
      [actor.tenantId],
    )
    return rows[0]?.terms
  })
}

async function updatedAt(tenantId: string) {
  return t.db.asTenant({ ...member(tenantId), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ updated: string }>('SELECT updated_at::text AS updated FROM company_profile WHERE tenant_id = $1::uuid', [tenantId])
    return rows[0]?.updated
  })
}

async function audits(tenantId: string) {
  return t.db.asTenant({ ...member(tenantId), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query(
      'SELECT actor_id, target_type, target_id, metadata FROM audit_log WHERE action = $1 AND tenant_id = $2::uuid ORDER BY created_at, id',
      [action, tenantId],
    )
    return rows
  })
}

describe('B3-02 保存、清除与并发保护企业样品政策', () => {
  it('只保存样品政策原文，现有读入口可读取，重试不改变时间或额外审计；清除只删除该键', async () => {
    const value = '  样品可按申请寄送。\nSize chart on request.  '
    expect(await setMerchantCompanySamplePolicy(t.db, member(), edit('on request', value))).toEqual({ changed: true, samplePolicy: value })
    expect(await readTerms(member(main, viewer))).toEqual({ ...initial, sample_policy: value })
    const changedAt = await updatedAt(main)
    expect(await setMerchantCompanySamplePolicy(t.db, member(), edit('on request', value))).toEqual({ changed: false, samplePolicy: value })
    expect(await updatedAt(main)).toEqual(changedAt)
    expect(await audits(main)).toEqual([
      { actor_id: owner, target_type: 'COMPANY_PROFILE', target_id: main, metadata: { field: 'sample_policy', operation: 'set' } },
    ])

    expect(await setMerchantCompanySamplePolicy(t.db, member(), edit(value, null))).toEqual({ changed: true, samplePolicy: null })
    const { sample_policy: _removed, ...siblings } = initial
    expect(await readTerms()).toEqual(siblings)
    expect(await setMerchantCompanySamplePolicy(t.db, member(), edit(value, null))).toEqual({ changed: false, samplePolicy: null })
    const rows = await audits(main)
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual({
      actor_id: owner,
      target_type: 'COMPANY_PROFILE',
      target_id: main,
      metadata: { field: 'sample_policy', operation: 'clear' },
    })
    expect(await readTerms(member(other, otherOwner))).toEqual({ ports: ['Penang'], sample_policy: 'other tenant only' })
  })

  it.each([
    ['查看者', viewer],
    ['已停用成员', suspended],
    ['仅另一租户成员', otherOwner],
  ])('拒绝 %s 写入，不触碰原有资料与审计', async (_, userId) => {
    const before = await readTerms()
    const log = await audits(main)
    await expect(setMerchantCompanySamplePolicy(t.db, member(main, userId), edit(null, 'never written'))).rejects.toMatchObject({ code: 'forbidden' })
    expect(await readTerms()).toEqual(before)
    expect(await audits(main)).toEqual(log)
  })

  it('没有档案时返回 not_found，不隐式新建档案', async () => {
    await expect(setMerchantCompanySamplePolicy(t.db, member(noProfile), edit(null, 'test'))).rejects.toMatchObject({ code: 'not_found' })
    expect(await readTerms(member(noProfile))).toBeNull()
    expect(await audits(noProfile)).toEqual([])
  })

  it('拒绝非字符串旧数据、隐式或空白编辑，保持原有内容和审计', async () => {
    await expect(setMerchantCompanySamplePolicy(t.db, member(malformed), edit(null, null))).rejects.toMatchObject({ code: 'conflict' })
    expect(await readTerms(member(malformed))).toEqual({ incoterms: ['FOB'], sample_policy: { legacy: 'kept' } })
    await expect(setMerchantCompanySamplePolicy(t.db, member(), edit(null, ' \t\n '))).rejects.toMatchObject({ code: 'invalid_input' })
    const omitted = { samplePolicy: null } as Parameters<typeof setMerchantCompanySamplePolicy>[2]
    await expect(setMerchantCompanySamplePolicy(t.db, member(), omitted)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await audits(malformed)).toEqual([])
  })

  it('与现有 Incoterms 同类的单键更新重叠执行时保留两个改动', async () => {
    const merchant = member(overlapping)
    const otherTermUpdate = t.db.asTenant({ ...merchant, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `UPDATE company_profile SET trade_terms = jsonb_set(trade_terms, '{incoterms}', '["CIF"]'::jsonb)
                WHERE tenant_id = $1::uuid`,
        [overlapping],
      ),
    )
    const sampleEdit = setMerchantCompanySamplePolicy(t.db, merchant, edit('on request', 'five days'))
    expect((await Promise.all([otherTermUpdate, sampleEdit]))[1]).toEqual({ changed: true, samplePolicy: 'five days' })
    expect(await readTerms(merchant)).toEqual({ ...initial, incoterms: ['CIF'], sample_policy: 'five days' })
  })

  it('来自同一旧值的不同编辑只采纳一个，另一个报冲突且不审计', async () => {
    const merchant = member(competing)
    const results = await Promise.allSettled([
      setMerchantCompanySamplePolicy(t.db, merchant, edit('on request', 'first choice')),
      setMerchantCompanySamplePolicy(t.db, merchant, edit('on request', 'second choice')),
    ])
    const accepted = results.filter((r) => r.status === 'fulfilled')
    const refused = results.filter((r) => r.status === 'rejected')
    expect(accepted).toHaveLength(1)
    expect(refused).toHaveLength(1)
    expect(refused[0]?.reason).toMatchObject({ code: 'conflict' })
    expect((await readTerms(merchant))?.sample_policy).toEqual(accepted[0]?.value.samplePolicy)
    expect(await audits(competing)).toHaveLength(1)
  })
})
