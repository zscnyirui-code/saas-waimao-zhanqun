// Independent B6-CUSTOM-ATTRIBUTE-CREATE-PG acceptance test (B6-07).
// Verifies tenant-scoped custom_attribute_def creation in full-migration isolated PGlite:
// x_-prefixed key validation, numeric unit / enum options constraints, duplicate conflict rejection,
// dual-tenant isolation, fact.manage write RBAC enforcement, audit logging, and zero mutation to industry_pack / attribute_def / fact.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createCustomAttributeDefInTx } from '../src/merchant-custom-attribute.ts'

const tenantA = randomUUID()
const tenantB = randomUUID()
const editorA = randomUUID()
const viewerA = randomUUID()
const ownerB = randomUUID()
const staffId = randomUUID()

let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenantA}','b6-custom-a','Custom Attr A','属性甲','CN','lighting','1.0','ACTIVE'),
      ('${tenantB}','b6-custom-b','Custom Attr B','属性乙','CN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${editorA}','editor-a@b6-custom.example','Editor A'),
      ('${viewerA}','viewer-a@b6-custom.example','Viewer A'),
      ('${ownerB}','owner-b@b6-custom.example','Owner B');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenantA}','${editorA}','EDITOR'),
      ('${tenantA}','${viewerA}','VIEWER'),
      ('${tenantB}','${ownerB}','OWNER');
    RESET ROLE;`)
}, 120_000)

afterAll(async () => {
  await testDb?.close()
}, 30_000)

it('B6-07：仅创建本租户自定义属性定义、严格校验 x_ 键与值类型约束、双租户隔离、拒绝越权与重复键，不修改行业包或事实声明', async () => {
  const adminDb = createDb(testDb.appDriver, { entry: 'admin' })
  const platformDb = createDb(testDb.appDriver, { entry: 'all' })

  const beforeCounts = await platformDb.asPlatform({ staffId, reason: 'snapshot pack and fact counts before custom attribute test' }, async (tx) => {
    const packs = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM industry_pack')
    const attrs = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM attribute_def')
    const facts = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM fact')
    return { packs: packs.rows[0]?.n, attrs: attrs.rows[0]?.n, facts: facts.rows[0]?.n }
  })

  // 1. EDITOR 创建数值型自定义属性（含 unit）与枚举型自定义属性（含 enumOptions）
  const beamAngle = await adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
    createCustomAttributeDefInTx(tx, {
      key: 'x_beam_angle',
      names: { 'zh-CN': '光束角', en: 'Beam Angle' },
      valueType: 'number',
      unit: 'deg',
    }),
  )
  expect(beamAngle).toMatchObject({
    tenantId: tenantA,
    key: 'x_beam_angle',
    names: { 'zh-CN': '光束角', en: 'Beam Angle' },
    subjectTypes: ['PRODUCT', 'VARIANT'],
    valueType: 'number',
    unit: 'deg',
    enumOptions: null,
    riskLevel: 'MEDIUM',
    createdBy: editorA,
  })

  const finishAttr = await adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
    createCustomAttributeDefInTx(tx, {
      key: 'x_housing_finish',
      names: { 'zh-CN': '外壳表面处理', en: 'Housing Finish' },
      subjectTypes: ['PRODUCT'],
      valueType: 'enum',
      enumOptions: [
        { code: 'matte_black', names: { 'zh-CN': '哑光黑', en: 'Matte Black' } },
        { code: 'anodized_silver', names: { 'zh-CN': '阳极银', en: 'Anodized Silver' } },
      ],
      riskLevel: 'HIGH',
    }),
  )
  expect(finishAttr.valueType).toBe('enum')
  expect(finishAttr.enumOptions).toHaveLength(2)
  expect(finishAttr.riskLevel).toBe('HIGH')

  // 2. 同租户重复键报 conflict
  await expect(
    adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
      createCustomAttributeDefInTx(tx, {
        key: 'x_beam_angle',
        names: { en: 'Duplicate Beam Angle' },
        valueType: 'number',
        unit: 'deg',
      }),
    ),
  ).rejects.toMatchObject({ code: 'conflict' })

  // 3. 非法键名（不以 x_ 开头）、降级为 LOW 与非法 unit/enum 组合均被拒
  await expect(
    adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
      createCustomAttributeDefInTx(tx, {
        key: 'beam_angle',
        names: { en: 'Missing Prefix' },
        valueType: 'number',
      }),
    ),
  ).rejects.toMatchObject({ code: 'invalid_input' })

  await expect(
    adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
      createCustomAttributeDefInTx(tx, {
        key: 'x_low_risk_denied',
        names: { en: 'Low risk denied' },
        valueType: 'text',
        riskLevel: 'LOW' as unknown as 'MEDIUM',
      }),
    ),
  ).rejects.toMatchObject({ code: 'invalid_input' })

  await expect(
    adminDb.asTenant({ tenantId: tenantA, userId: editorA, actor: 'MEMBER' }, (tx) =>
      createCustomAttributeDefInTx(tx, {
        key: 'x_bad_unit',
        names: { en: 'Text with unit' },
        valueType: 'text',
        unit: 'mm',
      }),
    ),
  ).rejects.toMatchObject({ code: 'invalid_input' })

  // 4. 无 fact.manage 写权限的 VIEWER 被拒
  await expect(
    adminDb.asTenant({ tenantId: tenantA, userId: viewerA, actor: 'MEMBER' }, (tx) =>
      createCustomAttributeDefInTx(tx, {
        key: 'x_viewer_denied',
        names: { en: 'Denied' },
        valueType: 'text',
      }),
    ),
  ).rejects.toMatchObject({ code: 'forbidden' })

  // 5. 租户 B 可独立创建同名 x_beam_angle，互不串户
  const tenantBAttr = await adminDb.asTenant({ tenantId: tenantB, userId: ownerB, actor: 'MEMBER' }, (tx) =>
    createCustomAttributeDefInTx(tx, {
      key: 'x_beam_angle',
      names: { en: 'Tenant B Beam Angle' },
      valueType: 'number',
      unit: 'deg',
    }),
  )
  expect(tenantBAttr.tenantId).toBe(tenantB)
  expect(tenantBAttr.id).not.toBe(beamAngle.id)

  // 6. 核验行业包、属性字典、事实表零改动，且已落审计
  await platformDb.asPlatform({ staffId, reason: 'verify pack and fact unchanged and audit recorded' }, async (tx) => {
    const packs = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM industry_pack')
    const attrs = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM attribute_def')
    const facts = await tx.query<{ n: string }>('SELECT count(*)::text AS n FROM fact')
    expect({ packs: packs.rows[0]?.n, attrs: attrs.rows[0]?.n, facts: facts.rows[0]?.n }).toEqual(beforeCounts)

    const auditsA = await tx.query<{ action: string; target_id: string }>(
      "SELECT action, target_id FROM audit_log WHERE tenant_id = $1::uuid AND action = 'custom_attribute.create'",
      [tenantA],
    )
    expect(auditsA.rows).toHaveLength(2)
  })
}, 60_000)
