import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantCompanyPorts } from '@platform/db-repositories/company-ports'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const main = 'b3220000-0000-4000-8000-000000000001'
const other = 'b3220000-0000-4000-8000-000000000002'
const noProfile = 'b3220000-0000-4000-8000-000000000003'
const malformed = 'b3220000-0000-4000-8000-000000000004'
const overlapping = 'b3220000-0000-4000-8000-000000000005'
const competing = 'b3220000-0000-4000-8000-000000000006'
const owner = 'b3220000-0000-4000-8000-000000000011'
const editor = 'b3220000-0000-4000-8000-000000000012'
const viewer = 'b3220000-0000-4000-8000-000000000013'
const suspended = 'b3220000-0000-4000-8000-000000000014'
const otherOwner = 'b3220000-0000-4000-8000-000000000015'
const initial = { incoterms: ['FOB'], ports: ['  Đà Nẵng  ', 'Penang'], payment_methods: ['T/T'], sample_policy: 'on request', warranty: '12 months' }
const action = 'company_profile.ports.set'
const member = (tenantId = main, userId = owner) => ({ tenantId, userId })
const edit = (expectedPorts: readonly string[] | null, ports: readonly string[] | null) => ({ expectedPorts, ports })
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${main}','trade-ports-main','Main Co','甲','VN','lighting','1.0'),
      ('${other}','trade-ports-other','Other Co','乙','VN','lighting','1.0'),
      ('${noProfile}','trade-ports-none','None Co','丙','VN','lighting','1.0'),
      ('${malformed}','trade-ports-legacy','Legacy Co','丁','VN','lighting','1.0'),
      ('${overlapping}','trade-ports-overlap','Overlap Co','戊','VN','lighting','1.0'),
      ('${competing}','trade-ports-compete','Compete Co','己','VN','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${owner}','ports-owner@example.test','Owner'),
      ('${editor}','ports-editor@example.test','Editor'),
      ('${viewer}','ports-viewer@example.test','Viewer'),
      ('${suspended}','ports-suspended@example.test','Suspended'),
      ('${otherOwner}','ports-other-owner@example.test','Other owner');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${main}','${owner}','OWNER','ACTIVE',NULL),
      ('${main}','${editor}','EDITOR','ACTIVE',NULL),
      ('${main}','${viewer}','VIEWER','ACTIVE',NULL),
      ('${main}','${suspended}','EDITOR','SUSPENDED',now()),
      ('${other}','${otherOwner}','OWNER','ACTIVE',NULL),
      ('${noProfile}','${owner}','OWNER','ACTIVE',NULL),
      ('${malformed}','${owner}','OWNER','ACTIVE',NULL),
      ('${overlapping}','${owner}','OWNER','ACTIVE',NULL),
      ('${competing}','${owner}','OWNER','ACTIVE',NULL);
    INSERT INTO company_profile (tenant_id,trade_terms,intro_zh,updated_at) VALUES
      ('${main}',$terms$${JSON.stringify(initial)}$terms$,'Private profile introduction','2026-01-01T00:00:00Z'),
      ('${other}','{"ports":["Port Klang"]}',NULL,'2026-01-01T00:00:00Z'),
      ('${malformed}','{"ports":["Kept",null]}',NULL,'2026-01-01T00:00:00Z'),
      ('${overlapping}',$terms$${JSON.stringify(initial)}$terms$,NULL,'2026-01-01T00:00:00Z'),
      ('${competing}',$terms$${JSON.stringify(initial)}$terms$,NULL,'2026-01-01T00:00:00Z');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// Same permission and Trade Terms projection as the existing GET /api/company/trade-terms.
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

async function updatedAt(tenantId: string) {
  return t.db.asTenant({ ...member(tenantId), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ updated: string }>('SELECT updated_at::text AS updated FROM company_profile WHERE tenant_id = $1::uuid', [tenantId])
    return rows[0]?.updated
  })
}

async function audits(tenantId: string) {
  return t.db.asTenant({ ...member(tenantId), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query('SELECT actor_id, target_type, target_id, metadata FROM audit_log WHERE action = $1 AND tenant_id = $2::uuid', [
      action,
      tenantId,
    ])
    return rows
  })
}

describe('B3-02 保存现有企业贸易条款中的港口列表', () => {
  it('重排不被误判为无变化，原文不裁剪、读取保留顺序，相同目标重试不写时间或审计', async () => {
    const reordered = [...initial.ports].reverse()
    expect(await setMerchantCompanyPorts(t.db, member(main, editor), edit(initial.ports, reordered))).toEqual({ changed: true, ports: reordered })
    expect(await readTerms(member(main, viewer))).toEqual({ ...initial, ports: reordered })
    const changed = await updatedAt(main)
    expect(await setMerchantCompanyPorts(t.db, member(main, editor), edit(initial.ports, reordered))).toEqual({ changed: false, ports: reordered })
    expect(await updatedAt(main)).toEqual(changed)
    await expect(setMerchantCompanyPorts(t.db, member(), edit(initial.ports, ['Singapore']))).rejects.toMatchObject({ code: 'conflict' })
    expect(await readTerms(member(other, otherOwner))).toEqual({ ports: ['Port Klang'] })
    expect(await audits(main)).toEqual([{ actor_id: editor, target_type: 'COMPANY_PROFILE', target_id: main, metadata: { field: 'ports', operation: 'set' } }])
  })

  it('空列表明确写入；null 清除整个键；再次清除已缺键的列表不变动', async () => {
    const current = await readTerms()
    const ports = current?.ports as string[]
    expect(await setMerchantCompanyPorts(t.db, member(), edit(ports, []))).toEqual({ changed: true, ports: [] })
    expect(await readTerms()).toEqual({ ...current, ports: [] })
    expect(await setMerchantCompanyPorts(t.db, member(), edit([], null))).toEqual({ changed: true, ports: null })
    const { ports: _removed, ...adjacent } = initial
    expect(await readTerms()).toEqual(adjacent)
    const changedAt = await updatedAt(main)
    const priorAudits = await audits(main)
    expect(priorAudits).toContainEqual({
      actor_id: owner,
      target_type: 'COMPANY_PROFILE',
      target_id: main,
      metadata: { field: 'ports', operation: 'clear' },
    })
    expect(await setMerchantCompanyPorts(t.db, member(), edit([], null))).toEqual({ changed: false, ports: null })
    expect(await updatedAt(main)).toEqual(changedAt)
    expect(await audits(main)).toEqual(priorAudits)
  })

  it.each([
    ['查看者', viewer],
    ['已停用成员', suspended],
    ['其他租户成员', otherOwner],
  ])('拒绝 %s，保留本租户内容及审计', async (_, userId) => {
    const before = await readTerms()
    const prior = await audits(main)
    await expect(setMerchantCompanyPorts(t.db, member(main, userId), edit(null, ['Singapore']))).rejects.toMatchObject({ code: 'forbidden' })
    expect(await readTerms()).toEqual(before)
    expect(await audits(main)).toEqual(prior)
  })

  it('没有企业档案不新建，现有读入口仍返回无档案', async () => {
    await expect(setMerchantCompanyPorts(t.db, member(noProfile), edit(null, ['Singapore']))).rejects.toMatchObject({ code: 'not_found' })
    expect(await readTerms(member(noProfile))).toBeNull()
    expect(await audits(noProfile)).toEqual([])
  })

  it('迁移拒绝 JSON null 作为整个 ports，但已存在的混合数组不得被静默覆盖', async () => {
    const before = await readTerms(member(overlapping))
    await expect(
      t.db.asTenant({ ...member(overlapping), actor: 'MEMBER' }, (tx) =>
        tx.query("UPDATE company_profile SET trade_terms = jsonb_set(trade_terms, '{ports}', 'null'::jsonb) WHERE tenant_id = $1::uuid", [overlapping]),
      ),
    ).rejects.toMatchObject({ code: '23514' })
    expect(await readTerms(member(overlapping))).toEqual(before)
    await expect(setMerchantCompanyPorts(t.db, member(malformed), edit(null, null))).rejects.toMatchObject({ code: 'conflict' })
    expect(await readTerms(member(malformed))).toEqual({ ports: ['Kept', null] })
    expect(await audits(malformed)).toEqual([])
  })

  it('拒绝空白、非字符串以及省略旧列表的输入', async () => {
    const before = await readTerms()
    const prior = await audits(main)
    await expect(setMerchantCompanyPorts(t.db, member(), edit(null, ['\t ']))).rejects.toMatchObject({ code: 'invalid_input' })
    const mixed = { expectedPorts: null, ports: ['Singapore', null] } as unknown as Parameters<typeof setMerchantCompanyPorts>[2]
    await expect(setMerchantCompanyPorts(t.db, member(), mixed)).rejects.toMatchObject({ code: 'invalid_input' })
    const omitted = { ports: null } as Parameters<typeof setMerchantCompanyPorts>[2]
    await expect(setMerchantCompanyPorts(t.db, member(), omitted)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await readTerms()).toEqual(before)
    expect(await audits(main)).toEqual(prior)
  })

  it('并发编辑样品政策时相邻条款和港口都保留', async () => {
    const merchant = member(overlapping)
    const neighbour = t.db.asTenant({ ...merchant, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `UPDATE company_profile SET trade_terms = jsonb_set(trade_terms, '{sample_policy}', to_jsonb('Within five days'::text))
         WHERE tenant_id = $1::uuid`,
        [overlapping],
      ),
    )
    const portEdit = setMerchantCompanyPorts(t.db, merchant, edit(initial.ports, ['Singapore']))
    expect((await Promise.all([neighbour, portEdit]))[1]).toEqual({ changed: true, ports: ['Singapore'] })
    expect(await readTerms(merchant)).toEqual({ ...initial, ports: ['Singapore'], sample_policy: 'Within five days' })
  })

  it('从同一个旧列表提交不同的新列表只能成功一次', async () => {
    const merchant = member(competing)
    const outcomes = await Promise.allSettled([
      setMerchantCompanyPorts(t.db, merchant, edit(initial.ports, ['Singapore'])),
      setMerchantCompanyPorts(t.db, merchant, edit(initial.ports, ['Hai Phong'])),
    ])
    const passed = outcomes.filter((outcome) => outcome.status === 'fulfilled')
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected')
    expect(passed).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({ code: 'conflict' })
    expect((await readTerms(merchant))?.ports).toEqual(passed[0]?.value.ports)
    expect(await audits(competing)).toHaveLength(1)
  })
})
