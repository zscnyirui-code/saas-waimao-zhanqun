// J4-ENV-KEY-DIAGNOSTIC · S2。FIX-M-J4-BOOT-B §4、I6-01：错误码保留，诊断不带未知配置或请求值。
// 文件入口和治理服务都只注入同一份内存矩阵。不读真实配置、进程环境或数据库。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { beforeEach, expect, it, vi } from 'vitest'
import { assertBootEnvironmentFromConfig, createEnvAndReleaseGovernanceService, type EnvironmentKey, type EnvironmentMatrixConfig } from '../src/index.ts'

const fixture = vi.hoisted(() => ({ text: '' }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      const file = args[0]
      const path = file instanceof URL ? file.pathname : file
      if (typeof path === 'string' && path.endsWith('/infra/environments/environments.json')) return fixture.text
      return fs.readFileSync(...args)
    },
  }
})

const keys: EnvironmentKey[] = ['local', 'preview', 'staging', 'production']
const values = ['fixtureAlpha', 'fixtureBeta', { label: 'fixtureGamma' }]
const matrix = (): EnvironmentMatrixConfig => ({
  schemaVersion: 1,
  canaryPolicy: { stagesPercent: [5, 100], maxErrorRateBps: 10, maxP95LatencyMs: 500 },
  environments: keys.map((key) => ({
    key,
    nameZh: key,
    dataPolicy: key === 'production' ? 'REAL_TENANT_ISOLATED' : 'SYNTHETIC_ONLY',
    allowSandboxAdapters: key === 'local' || key === 'preview',
    ephemeralPerPr: key === 'preview',
    parityWithProduction: key === 'staging' || key === 'production',
    canaryEnabled: key === 'production',
  })),
})

function wrong(key: unknown): EnvironmentMatrixConfig {
  const config = matrix()
  const changed = { ...config, environments: config.environments.map((env) => (env.key === 'preview' ? { ...env, key } : env)) } as EnvironmentMatrixConfig
  fixture.text = JSON.stringify(changed)
  return changed
}

const offline = (): never => {
  throw new Error('环境校验无需访问数据库')
}
const db: Db = { roles: [], asTenant: offline, asPublic: offline, asAuth: offline, asPlatform: offline, asSystem: offline, close: offline }
const service = () => createEnvAndReleaseGovernanceService({ db })
const request = (envKey: unknown) => ({ envKey: envKey as EnvironmentKey, sandboxEnabled: false, usesRealPiiInStaging: false })
const guard = (config: EnvironmentMatrixConfig | string, envKey: string = 'local', mode = 'live') =>
  assertBootEnvironmentFromConfig({ config, envKey, runtimeEnv: { ADAPTER_MODE: mode } })

function diagnostic(check: () => unknown, code: 'invalid_input' | 'precondition_failed') {
  try {
    check()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    if (!(error instanceof AppError)) throw error
    expect(error.code).toBe(code)
    expect(error.status).toBe(code === 'invalid_input' ? 400 : 412)
    expect(error.toJSON()).toStrictEqual({ code, message: error.message })
    return error.message
  }
  return expect.unreachable('非法环境不应被放行')
}

function neutral(messages: string[]) {
  expect(messages).toHaveLength(values.length)
  for (const message of messages) {
    expect(message).toMatch(/环境|档位/)
    expect(message).not.toMatch(/fixtureAlpha|fixtureBeta|fixtureGamma|\[object Object\]/)
  }
  expect(new Set(messages).size).toBe(1)
}

beforeEach(() => {
  fixture.text = JSON.stringify(matrix())
})

it.each(['对象', '文件'] as const)('矩阵中有未知键：%s启动入口拒绝且不带原值', (source) => {
  neutral(
    values.map((key) => {
      const config = wrong(key)
      return diagnostic(() => guard(source === '对象' ? config : '/synthetic/infra/environments/environments.json'), 'precondition_failed')
    }),
  )
})

it.each(['loadEnvironmentMatrix', 'validateEnvironmentBoot', 'assertEnvironmentBootSafe'] as const)('治理服务 %s 保留坏矩阵错误码和中性原因', (method) => {
  neutral(
    values.map((key) => {
      wrong(key)
      const svc = service()
      return diagnostic(() => (method === 'loadEnvironmentMatrix' ? svc.loadEnvironmentMatrix() : svc[method](request('local'))), 'invalid_input')
    }),
  )
})

it('合法矩阵下请求未知档位：拒绝结果仅有一条固定原因', () => {
  const svc = service()
  neutral(
    values.map((key) => {
      const result = svc.validateEnvironmentBoot(request(key))
      expect(result.allowed).toBe(false)
      expect(result.violations).toHaveLength(1)
      return result.violations[0] ?? ''
    }),
  )
})

it('合法矩阵下请求未知档位：启动断言错误不转述原值', () => {
  const svc = service()
  neutral(values.map((key) => diagnostic(() => svc.assertEnvironmentBootSafe(request(key)), 'precondition_failed')))
})

it('启动守卫本已隐藏未知请求值，继续保持', () => {
  neutral(values.map((key) => diagnostic(() => guard(matrix(), key as string), 'precondition_failed')))
})

it.each(keys)('合法档位 %s 仍能正常启动并通过治理校验', (key) => {
  const svc = service()
  expect(guard(matrix(), key, key === 'local' || key === 'preview' ? 'sandbox' : 'live').key).toBe(key)
  expect(svc.validateEnvironmentBoot(request(key))).toEqual({ allowed: true, violations: [] })
  expect(() => svc.assertEnvironmentBootSafe(request(key))).not.toThrow()
})
