// J4-DUAL-WRITE-PHASE-GUARD · 独立验收（J4 环境与发布、#102 第一项）。
// 计划只作静态输入，绝不执行其 SQL。PGlite 仅用于验证开关是否存在，不证明备份或部署成功。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService, type DbChangeStepInput } from '../src/index.ts'

const staff = { staffId: '44800000-2222-4000-8000-000000000009', reason: 'J4 双写计划独立验收' }
const flag = 'jfour.sku_dual_write'
const backfill = 'UPDATE sample_catalog SET sku_v2 = sku WHERE sku_v2 IS NULL'
const retire = 'ALTER TABLE sample_catalog DROP COLUMN sku'

function plan(sql: string, overrides: { flagKey?: string; rollback?: string; backup?: boolean; expand?: string } = {}) {
  const steps: DbChangeStepInput[] = [
    {
      phase: 'EXPAND',
      sql: overrides.expand ?? 'ALTER TABLE sample_catalog ADD COLUMN sku_v2 text',
      rollbackSql: 'ALTER TABLE sample_catalog DROP COLUMN sku_v2',
    },
    {
      phase: 'MIGRATE_DUAL_WRITE',
      sql,
      dualWriteFlagKey: overrides.flagKey ?? flag,
      rollbackSql: overrides.rollback ?? 'UPDATE sample_catalog SET sku_v2 = NULL',
    },
    {
      phase: 'CONTRACT',
      sql: retire,
      rollbackSql: 'ALTER TABLE sample_catalog ADD COLUMN sku text',
      backupVerified: overrides.backup ?? true,
    },
  ]
  return { changeId: 'j4-sku-dual-write', steps }
}

describe('J4 只有 CONTRACT 正向计划才能收缩旧结构', () => {
  let t: TestDb
  let svc: ReturnType<typeof createEnvAndReleaseGovernanceService>

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${staff.staffId}';
      SET app.access_reason = 'J4 双写计划测试预置员工';
      INSERT INTO user_account (id, email, display_name, email_verified_at)
        VALUES ('${staff.staffId}', 'ops@j4-dual-write.example', '发布验收', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${staff.staffId}', 'OPERATIONS');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
    svc = createEnvAndReleaseGovernanceService({ db: t.db })
    await svc.upsertFeatureFlag(staff, { key: flag, description: '合成商品双写开关', enabled: false, rolloutPercent: 0 })
  }, 60_000)

  afterAll(async () => {
    await t?.close()
  })

  async function both(input: ReturnType<typeof plan>) {
    const local = svc.validateThreeStepDbChangePlan(input)
    const checked = await svc.validateThreeStepDbChangePlanWithDb(staff, input)
    expect(checked).toEqual(local)
    return local
  }

  it.each([
    ['删除旧列', retire],
    ['删除旧表', 'DROP TABLE sample_catalog'],
    ['重命名旧列', 'ALTER TABLE sample_catalog RENAME COLUMN sku TO legacy_sku'],
    ['重命名旧表', 'ALTER TABLE sample_catalog RENAME TO sample_catalog_v2'],
    ['修改旧列类型', 'ALTER TABLE sample_catalog ALTER COLUMN "sku" SET DATA TYPE bigint'],
    ['删除旧约束', 'ALTER TABLE sample_catalog DROP CONSTRAINT sample_sku_key'],
    ['回填后提前收缩', `${backfill};\n alter table sample_catalog DrOp /* 旧字段 */ column sku`],
    ['清空回填源', 'TRUNCATE TABLE sample_catalog'],
    ['删除旧记录', 'DELETE FROM sample_catalog WHERE sku_v2 IS NOT NULL'],
    ['无法静态核验的匿名块', 'DO $$ BEGIN NULL; END $$'],
  ])('开关已登记仍须在两个入口拒绝：%s', async (_label, sql) => {
    const result = await both(plan(sql))
    expect(result.valid).toBe(false)
    expect(result.violations.some((v) => v.includes('MIGRATE_DUAL_WRITE'))).toBe(true)
  })

  it.each([
    ['普通回填', backfill],
    ['幂等补写', 'INSERT INTO sample_catalog_v2 (sku) SELECT sku FROM sample_catalog ON CONFLICT (sku) DO NOTHING'],
    ['冲突时补写', 'INSERT INTO sample_catalog_v2 (id, sku) SELECT id, sku FROM sample_catalog ON CONFLICT (id) DO UPDATE SET sku = EXCLUDED.sku'],
    ['注释', `/* ${retire} */ ${backfill} -- RENAME`],
    ['字符串与引用标识符', `UPDATE sample_catalog SET "rename" = 'DROP COLUMN sku', sku_v2 = sku`],
    ['美元引号', 'UPDATE sample_catalog SET note = $j4$TRUNCATE sample_catalog$j4$, sku_v2 = sku'],
  ])('两入口放行：%s；不把合法 CONTRACT 或回退 SQL 当双写正向语句', async (_label, sql) => {
    expect(await both(plan(sql))).toEqual({ valid: true, violations: [] })
  })

  it('已填写但未登记的开关仍由查库入口识别', async () => {
    const input = plan(backfill, { flagKey: 'jfour.absent' })
    expect(svc.validateThreeStepDbChangePlan(input).valid).toBe(true)
    const checked = await svc.validateThreeStepDbChangePlanWithDb(staff, input)
    expect(checked.valid).toBe(false)
    expect(checked.violations.some((v) => v.includes('jfour.absent'))).toBe(true)
  })

  it('查库缺少开关与双写收缩分别报错，不互相掩盖', async () => {
    const checked = await svc.validateThreeStepDbChangePlanWithDb(staff, plan(retire, { flagKey: 'jfour.absent' }))
    expect(checked.valid).toBe(false)
    expect(checked.violations.some((v) => v.includes('jfour.absent'))).toBe(true)
    expect(checked.violations.some((v) => v.includes('MIGRATE_DUAL_WRITE'))).toBe(true)
  })

  it.each([
    ['空开关', { flagKey: ' ' }, 'dualWriteFlagKey'],
    ['空回退', { rollback: ' ' }, 'rollbackSql'],
    ['未确认备份', { backup: false }, 'CONTRACT'],
    ['扩展期提前收缩', { expand: retire }, 'EXPAND'],
  ] as const)('原有门禁不变：%s', async (_label, overrides, expected) => {
    const result = await both(plan(backfill, overrides))
    expect(result.valid).toBe(false)
    expect(result.violations.some((v) => v.includes(expected))).toBe(true)
  })
})
