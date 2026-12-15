// J4 / 发布指南 §3：每步都有正向和回退动作。仅用合成计划、只读开关替身和合成核验记录，不执行任何 SQL。
import type { Db, Tx } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService, type DbChangePlanInput, type DbChangeStepInput } from '../src/index.ts'

const staff = { staffId: '44770000-0000-4000-8000-000000000006', reason: '合成三步变更计划校验' }
const binding = { changeId: 'fixture-v6', targetVersion: 'sample-6', backupId: 'snapshot-6' }
const flag = 'fixture.sample_dual_write'
const phases = ['EXPAND', 'MIGRATE_DUAL_WRITE', 'CONTRACT'] as const
const steps: readonly DbChangeStepInput[] = [
  { phase: 'EXPAND', sql: 'ALTER TABLE fixture ADD COLUMN note_v2 text', rollbackSql: 'SELECT 1' },
  { phase: 'MIGRATE_DUAL_WRITE', sql: 'UPDATE fixture SET note_v2 = note', rollbackSql: 'SELECT 2', dualWriteFlagKey: flag },
  { phase: 'CONTRACT', sql: 'SELECT 3', rollbackSql: 'SELECT 4', backupVerified: true },
]
const verified = { ...binding, verificationId: 'proof-6', phases, backupVerified: true, restoreVerified: true }
const unexpected = (): never => {
  throw new Error('Only the simulated feature flag lookup is expected')
}

async function both(plan: DbChangePlanInput, registered = true) {
  const tx: Tx = {
    role: 'app_platform',
    tenantId: null,
    userId: null,
    async query<R>(text: string, args?: readonly unknown[]) {
      expect(text).toMatch(/^\s*select\b[^;]*\bfrom\s+feature_flag\b/i)
      expect(args).toEqual([flag])
      return { rows: registered ? [{} as R] : [], rowCount: registered ? 1 : 0 }
    },
  }
  const db: Db = {
    roles: ['app_platform'],
    asTenant: unexpected,
    asPublic: unexpected,
    asSystem: unexpected,
    asAuth: unexpected,
    close: unexpected,
    asPlatform(ctx, work) {
      expect(ctx).toEqual(staff)
      return work(tx)
    },
  }
  const svc = createEnvAndReleaseGovernanceService({ db, readRestoreHistory: () => [verified] })
  return [svc.validateThreeStepDbChangePlan(plan), await svc.validateThreeStepDbChangePlanWithDb(staff, plan)] as const
}

const slots = phases.flatMap((phase) => (['sql', 'rollbackSql'] as const).map((field) => ({ phase, field })))
describe.each(slots)('J4 · $phase / $field', ({ phase, field }) => {
  it.each([
    ['空白', ' \t\r\n '],
    ['分号', '; ;\t;'],
    ['行尾注释', '-- fixture note'],
    ['单层注释', '/* fixture note */'],
    ['嵌套注释', '/* outer /* inner */ text after inner */'],
    ['分隔符与注释混排', ' ; -- one\r\n ; /* two */ ; -- end'],
  ])('%s 不构成语句，即使已有核验历史也不能标记就绪', async (_label, text) => {
    const changed = steps.map((s) => (s.phase === phase ? { ...s, [field]: text } : s))
    for (const result of await both({ ...binding, steps: changed })) {
      expect(result).toMatchObject({ valid: false, rollbackReady: false })
      expect(result.violations.some((reason) => reason.includes(phase))).toBe(true)
    }
  })
})

// PostgreSQL scan.l：CR 与 LF 均结束行注释。语句中的引号、美元引用和注释不应导致误拒。
it.each([
  ['LF', '\n'],
  ['CR', '\r'],
  ['CRLF', '\r\n'],
])('%s 行尾之后仍有真实语句，结构和恢复证据均有效', async (_label, end) => {
  const decorated = steps.map((s) => ({
    ...s,
    sql: '-- fixture' + end + s.sql + '; /* tail */ ;',
    rollbackSql: '-- fixture' + end + `SELECT 'text; -- note', $fixture$/* note */$fixture$ AS "sample; label";`,
  }))
  for (const result of await both({ ...binding, steps: decorated })) {
    expect(result).toEqual({ valid: true, violations: [], rollbackReady: true })
  }
})

it('旧版结构保持原形，不能以注释替代回退动作，也不引入回退就绪字段', async () => {
  const legacy = { changeId: binding.changeId, steps }
  for (const result of await both(legacy)) expect(result).toEqual({ valid: true, violations: [] })
  const empty = steps.map((s) => (s.phase === 'CONTRACT' ? { ...s, rollbackSql: '/* pending */ ;' } : s))
  for (const result of await both({ ...legacy, steps: empty })) {
    expect(result.valid).toBe(false)
    expect(result.violations.length).toBeGreaterThan(0)
    expect(result).not.toHaveProperty('rollbackReady')
  }
})

it('有效 UPSERT 保留，查库入口仍要求开关已登记', async () => {
  const sql = 'INSERT INTO fixture_copy (id) SELECT id FROM fixture ON CONFLICT (id) DO NOTHING'
  const changed = steps.map((s) => (s.phase === 'MIGRATE_DUAL_WRITE' ? { ...s, sql } : s))
  const [local, checked] = await both({ ...binding, steps: changed }, false)
  expect(local).toEqual({ valid: true, violations: [], rollbackReady: true })
  expect(checked).toMatchObject({ valid: false, rollbackReady: false })
  expect(checked.violations.some((reason) => reason.includes(flag))).toBe(true)
})
