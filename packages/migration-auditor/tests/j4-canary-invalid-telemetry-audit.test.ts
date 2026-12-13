// J4、M-J4 评审 P2：整包缺失不是一次有效评估；已有指标字段异常仍走 F2 失败关闭。
// 仅用本地演练与审计替身，不改矩阵、连接数据库或分配真实流量。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const staff = { staffId: '44448000-2222-4000-8000-000000000031', reason: 'J4 合成演练：整包遥测边界' }
const release = { releaseId: 'drill-missing-telemetry', previousStableVersion: 'v1', candidateVersion: 'v2', isDrill: true }
const good = { errorRateBps: 1, p95LatencyMs: 10 }
const privateMarker = 'fixture-metric-private'

async function start() {
  const audit: string[] = []
  const unexpected = (): never => {
    throw new Error('unexpected database call')
  }
  const db: Db = {
    roles: ['app_platform'],
    asTenant: unexpected,
    asPublic: unexpected,
    asAuth: unexpected,
    asSystem: unexpected,
    close: async () => {},
    asPlatform(ctx, work) {
      expect(ctx).toMatchObject(staff)
      const tx: Tx = {
        role: 'app_platform',
        tenantId: null,
        userId: null,
        async query(sql, params) {
          expect(sql).toMatch(/insert\s+into\s+audit_log/i)
          audit.push(sql + JSON.stringify(params))
          return { rows: [], rowCount: 1 }
        },
      }
      return work(tx)
    },
  }
  const svc = createEnvAndReleaseGovernanceService({ db })
  const step = (input: unknown, id = release.releaseId) => svc.evaluateCanaryStep(staff, id, input as typeof good)
  const metrics = () => svc.getReleaseGovernanceMetrics()
  await expect(svc.startCanaryRelease(staff, release)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 5 })
  expect(audit).toHaveLength(1)
  expect(audit[0]).toContain('j4.release.canary_started')
  return { step, metrics, audit }
}

const malformed: [string, unknown][] = [
  ['缺失', undefined],
  ['空值', null],
  ['数字', 0],
  ['布尔', false],
  ['字符串', privateMarker],
  ['空数组', []],
  ['带指标的数组', Object.assign([privateMarker], good)],
  ['函数', Object.assign(() => privateMarker, good)],
]

describe('J4 金丝雀整包遥测校验', () => {
  it.each(malformed)('%s：只拒绝本次评估，不占用阶段或误记回滚', async (_label, input) => {
    const f = await start()
    const before = f.metrics()
    const error = await f.step(input).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'invalid_input' })
    expect(f.metrics()).toEqual(before)
    expect(f.audit).toHaveLength(1)
    expect(JSON.stringify([error, (error as AppError).message, f.audit])).not.toContain(privateMarker)
    await expect(f.step(good)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 25, activeVersion: 'v2' })
    await expect(f.step(good)).resolves.toMatchObject({ status: 'PROMOTED', trafficPercent: 100 })
    expect(f.metrics()).toMatchObject({ canaryRollbacks: 0, canaryPromotions: 1 })
    expect(f.audit.filter((s) => s.includes('j4.release.canary_promoted'))).toHaveLength(1)
    expect(f.audit.some((s) => s.includes('j4.release.canary_rolled_back'))).toBe(false)
  })

  it('中间阶段重复拒绝的诊断固定；随后真实超阈值仍只回滚和审计一次', async () => {
    const f = await start()
    await expect(f.step(good)).resolves.toMatchObject({ trafficPercent: 25 })
    const previous = [...f.audit]
    const diagnostics = new Set<string>()
    for (const [, input] of malformed) {
      const error = await f.step(input).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(AppError)
      expect(error).toMatchObject({ code: 'invalid_input' })
      const message = (error as AppError).message
      expect(message.trim()).not.toBe('')
      diagnostics.add(message)
    }
    expect(diagnostics.size).toBe(1)
    expect(f.audit).toEqual(previous)
    expect(f.metrics()).toMatchObject({ canaryRollbacks: 0, canaryPromotions: 0 })
    await expect(f.step({ errorRateBps: 900, p95LatencyMs: 10 })).resolves.toMatchObject({
      status: 'ROLLED_BACK',
      trafficPercent: 0,
      activeVersion: 'v1',
    })
    expect(f.metrics()).toMatchObject({ canaryRollbacks: 1, canaryPromotions: 0 })
    expect(f.audit.filter((s) => s.includes('j4.release.canary_rolled_back'))).toHaveLength(1)
  })

  it.each([{}, { errorRateBps: -1, p95LatencyMs: 10 }, { errorRateBps: 2, p95LatencyMs: Number.NaN }])(
    '对象内指标缺失或异常：保留原有不健康回滚语义 %j',
    async (input) => {
      const f = await start()
      await expect(f.step(input)).resolves.toMatchObject({ status: 'ROLLED_BACK', trafficPercent: 0, activeVersion: 'v1' })
      expect(f.metrics()).toMatchObject({ canaryRollbacks: 1, canaryPromotions: 0 })
      expect(f.audit.filter((s) => s.includes('j4.release.canary_rolled_back'))).toHaveLength(1)
    },
  )

  it('不存在的发布与终态维持原有错误优先级，不重复改动指标或审计', async () => {
    const f = await start()
    await expect(f.step(null, 'missing-release')).rejects.toMatchObject({ code: 'not_found' })
    await f.step(good)
    await expect(f.step(good)).resolves.toMatchObject({ status: 'PROMOTED' })
    const before = f.metrics()
    const audit = [...f.audit]
    await expect(f.step(undefined)).rejects.toMatchObject({ code: 'invalid_state' })
    expect(f.metrics()).toEqual(before)
    expect(f.audit).toEqual(audit)
  })
})
