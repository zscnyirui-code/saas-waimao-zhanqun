// J4：先少量、指标正常再全量。仅模拟配置读取与进程内演练，不写环境文件、数据库或真实流量。
import { readFileSync } from 'node:fs'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertBootEnvironmentFromConfig, createEnvAndReleaseGovernanceService, type EnvironmentMatrixConfig } from '../src/index.ts'

const file = vi.hoisted(() => ({ json: undefined as string | undefined }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      const path = args[0]
      if (file.json !== undefined && typeof path === 'string' && path.endsWith('/infra/environments/environments.json')) return file.json
      return fs.readFileSync(...args)
    },
  }
})

const original: EnvironmentMatrixConfig = JSON.parse(readFileSync(new URL('../../../infra/environments/environments.json', import.meta.url), 'utf8'))
const staff = { staffId: '44448000-2222-4000-8000-000000000009', reason: 'J4 阶梯策略本地演练' }
const drill = { releaseId: 'j4-test-order', previousStableVersion: 'v1', candidateVersion: 'v2', isDrill: true }
const healthy = { errorRateBps: 0, p95LatencyMs: 5 }
const config = (stagesPercent: unknown) => ({ ...original, canaryPolicy: { ...original.canaryPolicy, stagesPercent } })
const boot = (stages: unknown) =>
  assertBootEnvironmentFromConfig({ config: config(stages) as EnvironmentMatrixConfig, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } })

afterEach(() => {
  file.json = undefined
})

function setup() {
  const audits: string[] = []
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
          audits.push(sql + JSON.stringify(params))
          return { rows: [], rowCount: 1 }
        },
      }
      return work(tx)
    },
  }
  const svc = createEnvAndReleaseGovernanceService({ db })
  return {
    svc,
    audits,
    start: () => svc.startCanaryRelease(staff, drill),
    step: () => svc.evaluateCanaryStep(staff, drill.releaseId, healthy),
  }
}

const bad: Array<[string, unknown]> = [
  ['无阶梯', []],
  ['启动即全量', [100]],
  ['仅试投一段', [5]],
  ['比例持平', [5, 5, 100]],
  ['比例倒退', [25, 5, 100]],
  ['重复全量', [5, 100, 100]],
  ['未达全量', [5, 25]],
  ['非正数', [0, 100]],
  ['负数', [-1, 5, 100]],
  ['超过全量', [1, 101]],
  ['字符串比例', ['5', 100]],
  ['空值', [5, null, 100]],
  ['非数组', '5,25,100'],
]

describe('J4 金丝雀比例配置：启动守卫和服务文件入口一致', () => {
  it.each(bad)('启动守卫拒绝：%s', (_label, stages) => {
    expect(() => boot(stages)).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
  })

  it.each(bad)('读取配置文件时拒绝：%s', (_label, stages) => {
    file.json = JSON.stringify(config(stages))
    expect(() => setup().svc.loadEnvironmentMatrix()).toThrow(AppError)
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('对象入口拒绝非有限比例 %s', (n) => {
    expect(() => boot([n, 100])).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
  })

  it('对象入口拒绝遗漏首阶段的稀疏数组', () => {
    const stages = new Array<number>(2)
    stages[1] = 100
    expect(() => boot(stages)).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
  })

  it('真实默认配置保持 5 / 25 / 100', () => {
    expect(setup().svc.loadEnvironmentMatrix().canaryPolicy.stagesPercent).toEqual([5, 25, 100])
    expect(boot([5, 25, 100]).key).toBe('production')
  })

  it.each([{ stages: [5, 100] }, { stages: [0.5, 5.25, 99.9, 100] }])('合法阶梯 $stages：只在最后一次健康评估后晋级', async ({ stages }) => {
    file.json = JSON.stringify(config(stages))
    const { svc, start, step, audits } = setup()
    expect(boot(stages).key).toBe('production')
    expect(svc.loadEnvironmentMatrix().canaryPolicy.stagesPercent).toEqual(stages)
    await expect(start()).resolves.toMatchObject({ trafficPercent: stages[0], status: 'CANARY_RUNNING' })
    for (const percent of stages.slice(1)) {
      expect(svc.getReleaseGovernanceMetrics().canaryPromotions).toBe(0)
      await expect(step()).resolves.toMatchObject({ trafficPercent: percent, status: percent === 100 ? 'PROMOTED' : 'CANARY_RUNNING' })
    }
    expect(svc.getReleaseGovernanceMetrics().canaryPromotions).toBe(1)
    expect(audits.filter((a) => a.includes('j4.release.canary_promoted'))).toHaveLength(1)
  })

  it('错误阶梯不能启动、占用编号或留下启动审计，修正后可以正常启动', async () => {
    const { audits, start } = setup()
    file.json = JSON.stringify(config([100]))
    await expect(start()).rejects.toBeInstanceOf(AppError)
    expect(audits).toEqual([])
    file.json = JSON.stringify(config([5, 25, 100]))
    await expect(start()).resolves.toMatchObject({ trafficPercent: 5, status: 'CANARY_RUNNING' })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toContain('j4.release.canary_started')
  })

  it('演练过程中若阶梯变坏，不提前晋级、不写终态审计；恢复后仍处于原阶段', async () => {
    const { svc, start, step, audits } = setup()
    await start()
    file.json = JSON.stringify(config([5, 100, 100]))
    await expect(step()).rejects.toBeInstanceOf(AppError)
    expect(svc.getReleaseGovernanceMetrics()).toMatchObject({ canaryPromotions: 0, canaryRollbacks: 0 })
    expect(audits).toHaveLength(1)
    file.json = undefined
    await expect(step()).resolves.toMatchObject({ trafficPercent: 25, status: 'CANARY_RUNNING' })
    await expect(step()).resolves.toMatchObject({ trafficPercent: 100, status: 'PROMOTED' })
  })
})
