// J4 / V4.4：预发与生产同构，但只能用合成数据。所有配置和启动参数均为内存夹具。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assertBootEnvironmentFromConfig, createEnvAndReleaseGovernanceService, type EnvironmentKey, type EnvironmentMatrixConfig } from '../src/index.ts'

const file = vi.hoisted(() => ({ contents: '' }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      const path = args[0]
      if (typeof path === 'string' && path.endsWith('/infra/environments/environments.json')) return file.contents
      return fs.readFileSync(...args)
    },
  }
})

function matrix(): EnvironmentMatrixConfig {
  const keys: EnvironmentKey[] = ['local', 'preview', 'staging', 'production']
  return {
    schemaVersion: 1,
    canaryPolicy: { stagesPercent: [5, 25, 100], maxErrorRateBps: 100, maxP95LatencyMs: 500 },
    environments: keys.map((key) => ({
      key,
      nameZh: key,
      dataPolicy: key === 'production' ? 'REAL_TENANT_ISOLATED' : 'SYNTHETIC_ONLY',
      allowSandboxAdapters: key === 'local' || key === 'preview',
      ephemeralPerPr: key === 'preview',
      parityWithProduction: key === 'production' || key === 'staging',
      canaryEnabled: key === 'production' || key === 'staging',
    })),
  }
}

function misconfigured(policy: unknown): EnvironmentMatrixConfig {
  const config = matrix()
  return { ...config, environments: config.environments.map((e) => (e.key === 'staging' ? { ...e, dataPolicy: policy } : e)) } as EnvironmentMatrixConfig
}

const noDatabase = (): never => {
  throw new Error('配置校验不应调用数据库')
}
const db: Db = { roles: [], asTenant: noDatabase, asPublic: noDatabase, asAuth: noDatabase, asPlatform: noDatabase, asSystem: noDatabase, close: noDatabase }
const service = () => createEnvAndReleaseGovernanceService({ db })
const input = (usesRealPiiInStaging: boolean) => ({ envKey: 'staging' as const, sandboxEnabled: false, usesRealPiiInStaging })
const boot = (config: string | EnvironmentMatrixConfig, envKey: EnvironmentKey = 'staging', mode = 'live') =>
  assertBootEnvironmentFromConfig({ config, envKey, runtimeEnv: { ADAPTER_MODE: mode } })

function rejects(fn: () => unknown, code: 'invalid_input' | 'precondition_failed') {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code })
    return
  }
  expect.unreachable('不得放行')
}

beforeEach(() => {
  file.contents = JSON.stringify(matrix())
})

describe('J4：预发只用合成数据', () => {
  it('生产策略是已知枚举，但在预发的解析对象里仍必须拒绝，不能静默改写', () => {
    const wrong = misconfigured('REAL_TENANT_ISOLATED')
    rejects(() => boot(wrong), 'precondition_failed')
    expect(wrong.environments.find((e) => e.key === 'staging')?.dataPolicy).toBe('REAL_TENANT_ISOLATED')
  })

  it('从配置路径启动时也拒绝预发套用生产策略', () => {
    file.contents = JSON.stringify(misconfigured('REAL_TENANT_ISOLATED'))
    rejects(() => boot('/fixture/infra/environments/environments.json'), 'precondition_failed')
  })

  it('治理服务加载矩阵时即拒绝该错配，无须等到启动调用', () => {
    file.contents = JSON.stringify(misconfigured('REAL_TENANT_ISOLATED'))
    rejects(() => service().loadEnvironmentMatrix(), 'invalid_input')
  })

  it.each([false, true])('错配时校验不能放行，模拟真实数据标记为 %s', (flag) => {
    file.contents = JSON.stringify(misconfigured('REAL_TENANT_ISOLATED'))
    rejects(() => service().validateEnvironmentBoot(input(flag)), 'invalid_input')
  })

  it.each([false, true])('错配时启动断言必须拦截，模拟真实数据标记为 %s', (flag) => {
    file.contents = JSON.stringify(misconfigured('REAL_TENANT_ISOLATED'))
    rejects(() => service().assertEnvironmentBootSafe(input(flag)), 'invalid_input')
  })

  it.each([undefined, null, 'synthetic_only', 'SYNTHETIC_ONLY ', 'UNKNOWN'])('预发拒绝缺失或非法策略 %s', (value) => {
    rejects(() => boot(misconfigured(value)), 'precondition_failed')
  })

  it('正常预发必须显式选择 live；合成数据不代表允许沙盒', () => {
    expect(boot(matrix()).dataPolicy).toBe('SYNTHETIC_ONLY')
    rejects(() => boot(matrix(), 'staging', 'sandbox'), 'precondition_failed')
    rejects(() => assertBootEnvironmentFromConfig({ config: matrix(), envKey: 'staging', runtimeEnv: {} }), 'precondition_failed')
  })

  it('正常预发放行合成标记，但仍拒绝模拟的真实数据标记', () => {
    const svc = service()
    expect(svc.validateEnvironmentBoot(input(false))).toEqual({ allowed: true, violations: [] })
    expect(() => svc.assertEnvironmentBootSafe(input(false))).not.toThrow()
    expect(svc.validateEnvironmentBoot(input(true)).allowed).toBe(false)
    rejects(() => svc.assertEnvironmentBootSafe(input(true)), 'precondition_failed')
  })

  it.each(['local', 'preview'] as const)('%s 仍可使用合成数据和沙盒', (envKey) => {
    expect(boot(matrix(), envKey, 'sandbox')).toMatchObject({ key: envKey, dataPolicy: 'SYNTHETIC_ONLY' })
  })

  it('不把预发限制误加到生产环境，也不放宽生产适配器约束', () => {
    expect(boot(matrix(), 'production')).toMatchObject({ key: 'production', dataPolicy: 'REAL_TENANT_ISOLATED' })
    rejects(() => boot(matrix(), 'production', 'sandbox'), 'precondition_failed')
  })
})
