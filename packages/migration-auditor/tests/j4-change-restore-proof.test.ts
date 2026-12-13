// J4-CHANGE-RESTORE-PROOF · #102 第二项 / #721。仅用合成历史，PGlite 只用于开关；绝不执行计划 SQL 或备份/恢复。
// 旧 valid 是结构校验，不是回退证明。请求方给出 targetVersion / backupId 任一字段就必须明确判定 rollbackReady。
// 可信的只读依赖 readRestoreHistory 按指定三元组返回从旧到新的核验记录；不是计划调用方自报的证明。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEnvAndReleaseGovernanceService, type DbChangeStepInput } from '../src/index.ts'

const staff = { staffId: '44800000-2222-4000-8000-000000000017', reason: 'J4 合成回退证明验收' }
const binding = { changeId: 'catalog-sku-17', targetVersion: 'catalog-v17', backupId: 'snapshot-17' }
const flag = 'jfour.synthetic_restore'
const phases = ['EXPAND', 'MIGRATE_DUAL_WRITE', 'CONTRACT'] as const
const steps: readonly DbChangeStepInput[] = [
  { phase: 'EXPAND', sql: 'ALTER TABLE catalog ADD COLUMN sku2 text', rollbackSql: 'ALTER TABLE catalog DROP COLUMN sku2' },
  { phase: 'MIGRATE_DUAL_WRITE', sql: 'UPDATE catalog SET sku2=sku', rollbackSql: 'UPDATE catalog SET sku2=NULL', dualWriteFlagKey: flag },
  { phase: 'CONTRACT', sql: 'ALTER TABLE catalog DROP COLUMN sku', rollbackSql: 'ALTER TABLE catalog ADD COLUMN sku text', backupVerified: true },
]
const plan = { ...binding, steps }
const success = Object.freeze({ ...binding, verificationId: 'restore-17', backupVerified: true, restoreVerified: true, phases: Object.freeze(phases) })
const failure = Object.freeze({ ...success, verificationId: 'restore-16', restoreVerified: false })
const sentinel = 'SYNTHETIC_PRIVATE_MATERIAL_DO_NOT_ECHO'
type Reader = (identity: typeof binding) => unknown
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite' })
  await t.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${staff.staffId}';
    SET app.access_reason = 'J4 回退证明合成预置';
    INSERT INTO user_account (id, email, display_name, email_verified_at)
      VALUES ('${staff.staffId}', 'ops@j4-restore.example', '发布验收', now());
    INSERT INTO staff_account (user_id, role) VALUES ('${staff.staffId}', 'OPERATIONS');
    RESET app.access_reason;
    RESET app.staff_id;
    RESET ROLE;
  `)
  await service().upsertFeatureFlag(staff, { key: flag, description: '回退合成开关', enabled: false, rolloutPercent: 0 })
}, 60_000)

afterAll(async () => {
  await t?.close()
})

function service(readRestoreHistory?: Reader) {
  // 测试畸形来源的运行时边界，不能用 TS 静态类型当作已完成验证。
  const opts = { db: t.db, readRestoreHistory }
  return createEnvAndReleaseGovernanceService(opts as Parameters<typeof createEnvAndReleaseGovernanceService>[0])
}

type Input = { changeId: string; steps: readonly DbChangeStepInput[] }
async function both(read: Reader | undefined, ready: boolean, input: Input = plan) {
  const svc = service(read)
  const local = svc.validateThreeStepDbChangePlan(input)
  const checked = await svc.validateThreeStepDbChangePlanWithDb(staff, input)
  for (const result of [local, checked]) {
    expect(JSON.stringify(result)).not.toContain(sentinel)
    expect(result).toMatchObject({ rollbackReady: ready })
    if (ready) expect(result).toMatchObject({ valid: true, violations: [] })
  }
}

describe('变更回退就绪与计划结构是两件事', () => {
  it('旧计划保持结构校验兼容；backupVerified 和回退文本不是可回退凭据', async () => {
    const legacy = { changeId: binding.changeId, steps }
    const svc = service()
    for (const result of [svc.validateThreeStepDbChangePlan(legacy), await svc.validateThreeStepDbChangePlanWithDb(staff, legacy)]) {
      expect(result).toEqual({ valid: true, violations: [] })
      expect(result).not.toHaveProperty('rollbackReady', true)
    }
  })

  it('两入口按准确变更、目标版本、备份读取可信记录，不把 SQL 交给读取端', async () => {
    const read = vi.fn(() => [success])
    await both(read, true)
    expect(read.mock.calls).toEqual([[binding], [binding]])
  })

  it('未接入可信来源时，计划内夹带的成功记录和自报结果无效', async () => {
    const forged = { ...plan, restoreHistory: [success], rollbackReady: true, readRestoreHistory: () => [success] }
    await both(undefined, false, forged)
  })

  it('来源不可读时不泄露异常且不沿用上次成功', async () => {
    let available = true
    const svc = service(() => {
      if (!available) throw new Error(sentinel)
      return [success]
    })
    expect(svc.validateThreeStepDbChangePlan(plan)).toMatchObject({ rollbackReady: true })
    available = false
    for (const result of [svc.validateThreeStepDbChangePlan(plan), await svc.validateThreeStepDbChangePlanWithDb(staff, plan)]) {
      expect(result).toMatchObject({ rollbackReady: false })
      expect(JSON.stringify(result)).not.toContain(sentinel)
    }
  })

  it.each([
    ['只给版本', { changeId: binding.changeId, targetVersion: binding.targetVersion }],
    ['只给备份', { changeId: binding.changeId, backupId: binding.backupId }],
    ['版本显式缺失', { ...binding, targetVersion: undefined }],
    ['备份显式缺失', { ...binding, backupId: undefined }],
    ['空版本', { ...binding, targetVersion: '' }],
    ['空备份', { ...binding, backupId: '  ' }],
    ['空变更', { ...binding, changeId: ' ' }],
    ['数字版本', { ...binding, targetVersion: 17 }],
    ['数组备份', { ...binding, backupId: [binding.backupId] }],
    ['对象变更', { ...binding, changeId: {} }],
  ] as const)('请求不完整或类型不对：%s', async (_label, fields) => {
    await both(() => [{ ...success, ...fields }], false, { ...fields, steps } as Input)
  })

  it.each([
    ['没有记录', []],
    ['不可用', null],
    ['非历史数组', success],
    ['空记录', [null]],
    ['另一项变更', [{ ...success, changeId: 'catalog-sku-18' }]],
    ['版本不符', [{ ...success, targetVersion: 'catalog-v18' }]],
    ['另一份备份', [{ ...success, backupId: 'snapshot-18' }]],
    ['无核验编号', [{ ...success, verificationId: ' ' }]],
    ['无备份核验', [{ ...success, backupVerified: undefined }]],
    ['备份失败', [{ ...success, backupVerified: false }]],
    ['恢复失败', [failure]],
    ['非布尔备份', [{ ...success, backupVerified: 'true' }]],
    ['非布尔恢复', [{ ...success, restoreVerified: 1 }]],
    ['没有阶段证据', [{ ...success, phases: undefined }]],
    ['重复阶段', [{ ...success, phases: [...phases, 'EXPAND'] }]],
    ['不明阶段', [{ ...success, phases: [...phases, 'OTHER'] }]],
    ['核验编号复用', [failure, { ...success, verificationId: failure.verificationId }]],
    ['最新失败不得回捞旧成功', [success, { ...failure, verificationId: 'restore-18' }]],
    ['混入另一个变更的记录', [{ ...failure, changeId: 'other' }, success]],
    ['混入不可读的记录', [null, success]],
  ] as const)('不可作为本次变更的回退证明：%s', async (_label, history) => {
    await both(() => history, false)
  })

  it.each(phases)('缺少 %s 的恢复验证，不得报告整个变更已就绪', async (omitted) => {
    await both(() => [{ ...success, phases: phases.filter((phase) => phase !== omitted) }], false)
  })

  it('复测成功采用新结论，原失败历史可追溯且读取时不改写', async () => {
    const history = Object.freeze([failure, success])
    const before = JSON.stringify(history)
    await both(() => history, true)
    expect(JSON.stringify(history)).toBe(before)
    expect(history[0]).toMatchObject({ verificationId: 'restore-16', restoreVerified: false })
  })

  it.each([
    ['未确认清理前备份', { backupVerified: false }, 'CONTRACT'],
    ['双写缺少回退', { rollbackSql: '' }, 'MIGRATE_DUAL_WRITE'],
    ['扩展缺少正向计划', { sql: '' }, 'EXPAND'],
  ] as const)('核验证据不能盖过原有门禁：%s', async (_label, bad, phase) => {
    await both(() => [success], false, { ...plan, steps: steps.map((s) => (s.phase === phase ? { ...s, ...bad } : s)) })
  })

  it('查库发现双写开关不存在，不能沿用静态入口的回退就绪判断', async () => {
    const input = { ...plan, steps: steps.map((s) => (s.phase === 'MIGRATE_DUAL_WRITE' ? { ...s, dualWriteFlagKey: 'jfour.restore_absent' } : s)) }
    const result = await service(() => [success]).validateThreeStepDbChangePlanWithDb(staff, input)
    expect(result).toMatchObject({ valid: false, rollbackReady: false })
    expect(result.violations.some((v) => v.includes('jfour.restore_absent'))).toBe(true)
  })
})
