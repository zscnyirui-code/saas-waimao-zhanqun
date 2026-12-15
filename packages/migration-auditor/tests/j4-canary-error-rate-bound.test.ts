// J4 / ENV-AND-RELEASE-GUIDE §3：100 bps = 1%，错误率阈值最多 10000 bps，延迟单位仍是毫秒。
// 只替换矩阵读入值，启动守卫、发布服务和状态转移使用正式入口；不启动服务、不分配流量或连接数据库。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Db, Tx } from '@platform/db'
import { afterEach, expect, it, vi } from 'vitest'
import { assertBootEnvironmentFromConfig, createEnvAndReleaseGovernanceService, type EnvironmentMatrixConfig } from '../src/index.ts'

const input = vi.hoisted(() => ({ json: undefined as string | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      const path = args[0]
      if (input.json !== undefined && typeof path === 'string' && path.endsWith('/infra/environments/environments.json')) return input.json
      return fs.readFileSync(...args)
    },
  }
})
afterEach(() => {
  input.json = undefined
})

const path = fileURLToPath(new URL('../../../infra/environments/environments.json', import.meta.url))
const original: EnvironmentMatrixConfig = JSON.parse(readFileSync(path, 'utf8'))
const matrix = (maxErrorRateBps: number, maxP95LatencyMs = 500): EnvironmentMatrixConfig => ({
  ...original,
  canaryPolicy: { stagesPercent: [5, 25, 100], maxErrorRateBps, maxP95LatencyMs },
})
const boot = (config: string | EnvironmentMatrixConfig) =>
  assertBootEnvironmentFromConfig({ config, envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } })

function fixture() {
  const audit: string[] = []
  function unexpected(): never {
    throw new Error('unexpected DB access')
  }
  const actor = { staffId: '77778000-1234-4000-8000-000000000068', reason: '合成演练：错误率配置边界' }
  const plan = { releaseId: 'drill-bps', previousStableVersion: 'stable', candidateVersion: 'next', isDrill: true }
  const db: Db = {
    roles: ['app_platform'],
    asSystem: unexpected,
    asTenant: unexpected,
    asPublic: unexpected,
    asAuth: unexpected,
    close: unexpected,
    asPlatform(ctx, work) {
      expect(ctx).toMatchObject(actor)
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
  const service = createEnvAndReleaseGovernanceService({ db })
  return {
    audit,
    load: () => service.loadEnvironmentMatrix().canaryPolicy,
    metrics: () => service.getReleaseGovernanceMetrics(),
    start: () => service.startCanaryRelease(actor, plan),
    step: (errorRateBps: number, p95LatencyMs: number) => service.evaluateCanaryStep(actor, plan.releaseId, { errorRateBps, p95LatencyMs }),
  }
}

const above = [10_000.000000000002, 10_000.25, 10_001, Number.MAX_VALUE]
it.each(above)('启动对象不接受超出百分之百的有限阈值 %s bps', (bps) => {
  expect(() => boot(matrix(bps))).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
})
it.each(above)('服务和文件启动都拒绝 %s bps，不截断、取整或替换为默认值', (bps) => {
  input.json = JSON.stringify(matrix(bps))
  expect(fixture().load).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(() => boot(path)).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
})

it('未替换的正式矩阵仍使用 100 bps 和 500 ms', () => {
  expect(fixture().load()).toStrictEqual({ stagesPercent: [5, 25, 100], maxErrorRateBps: 100, maxP95LatencyMs: 500 })
  expect(boot(original).key).toBe('production')
})

it.each([0, 0.125, 100, 9_999.875, 10_000])('保留有效错误率 %s bps 与大于 10000 的毫秒阈值，等于阈值不回滚', async (bps) => {
  const config = matrix(bps, 12_500.5)
  input.json = JSON.stringify(config)
  const f = fixture()
  expect(boot(config).key).toBe('production')
  expect(boot(path).key).toBe('production')
  expect(f.load()).toStrictEqual(config.canaryPolicy)
  await expect(f.start()).resolves.toMatchObject({ trafficPercent: 5, isDrill: true })
  await expect(f.step(bps, 12_500.5)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 25 })
  await expect(f.step(bps, 12_500.75)).resolves.toMatchObject({ status: 'ROLLED_BACK', activeVersion: 'stable' })
  expect(f.metrics()).toMatchObject({ canaryPromotions: 0, canaryRollbacks: 1 })
})

it.each([
  [-0.25, 500],
  [100, -0.25],
])('仍拒绝负数阈值，bps=%s，ms=%s', (bps, ms) => {
  const config = matrix(bps, ms)
  input.json = JSON.stringify(config)
  expect(() => boot(config)).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
  expect(fixture().load).toThrow(expect.objectContaining({ code: 'invalid_input' }))
})

it('错误率上限失真时不能开始演练或占用编号；修正后同一编号可启动', async () => {
  const f = fixture()
  const baseline = f.metrics()
  input.json = JSON.stringify(matrix(10_000.5))
  await expect(f.start()).rejects.toMatchObject({ code: 'invalid_input' })
  expect(f.metrics()).toEqual(baseline)
  expect(f.audit).toEqual([])
  input.json = JSON.stringify(matrix(0))
  await expect(f.start()).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 5 })
  await expect(f.step(0.01, 1)).resolves.toMatchObject({ status: 'ROLLED_BACK', trafficPercent: 0 })
  expect(f.audit).toHaveLength(2)
  expect(f.audit[0]).toContain('j4.release.canary_started')
  expect(f.audit[1]).toContain('j4.release.canary_rolled_back')
})

it('演练中配置错误时既不放量也不误判回滚；修复后沿原阶段继续且只晋级一次', async () => {
  const f = fixture()
  await f.start()
  const previous = [...f.audit]
  const baseline = f.metrics()
  input.json = JSON.stringify(matrix(10_001))
  for (const latency of [10, 600]) {
    await expect(f.step(1, latency)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(f.metrics()).toEqual(baseline)
    expect(f.audit).toStrictEqual(previous)
  }
  input.json = JSON.stringify(matrix(10_000))
  await expect(f.step(10_000, 500)).resolves.toMatchObject({ status: 'CANARY_RUNNING', trafficPercent: 25 })
  await expect(f.step(10_000, 500)).resolves.toMatchObject({ status: 'PROMOTED', trafficPercent: 100 })
  expect(f.metrics()).toMatchObject({ canaryPromotions: 1, canaryRollbacks: 0 })
  expect(f.audit).toHaveLength(2)
  expect(f.audit[1]).toContain('j4.release.canary_promoted')
})
