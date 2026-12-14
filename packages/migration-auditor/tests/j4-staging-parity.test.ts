// J4 / V4.4：预发必须明确声明与生产同构。只校验配置契约，不证明实际部署拓扑。
import { readFileSync } from 'node:fs'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertBootEnvironmentFromConfig, createEnvAndReleaseGovernanceService, type EnvironmentKey, type EnvironmentMatrixConfig } from '../src/index.ts'

const fixture = vi.hoisted(() => ({ json: undefined as string | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      if (fixture.json !== undefined && typeof args[0] === 'string' && args[0].endsWith('/infra/environments/environments.json')) return fixture.json
      return fs.readFileSync(...args)
    },
  }
})
afterEach(() => {
  fixture.json = undefined
})

const file = '/fixture/infra/environments/environments.json'
const valid: EnvironmentMatrixConfig = JSON.parse(readFileSync(new URL('../../../infra/environments/environments.json', import.meta.url), 'utf8'))
const input = { envKey: 'staging', sandboxEnabled: false, usesRealPiiInStaging: false } as const
const marker = 'fixture-parity-detail'
const noDb = (): never => {
  throw new Error('Matrix validation must not access the database')
}
const db: Db = { roles: [], asAuth: noDb, asTenant: noDb, asSystem: noDb, asPublic: noDb, asPlatform: noDb, close: noDb }
const service = () => createEnvAndReleaseGovernanceService({ db })
const boot = (config: string | EnvironmentMatrixConfig, envKey: EnvironmentKey = 'staging', mode?: string) =>
  assertBootEnvironmentFromConfig({ config, envKey, runtimeEnv: { ADAPTER_MODE: mode } })

function withParity(value: unknown) {
  const environments = valid.environments.map((env) => {
    if (env.key !== 'staging') return env
    const copy: Record<string, unknown> = { ...env }
    if (value === undefined) delete copy.parityWithProduction
    else copy.parityWithProduction = value
    return copy
  })
  return { ...valid, environments } as EnvironmentMatrixConfig
}

function rejects(run: () => unknown, code: 'invalid_input' | 'precondition_failed') {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code })
    expect(String(error)).not.toContain(marker)
    expect(JSON.stringify(error)).not.toContain(marker)
    return
  }
  expect.unreachable('预发配置不合规时不应放行')
}

describe.each([
  { label: '缺失', value: undefined },
  { label: '布尔假', value: false },
  { label: '空值', value: null },
  { label: '字符串真', value: 'true' },
  { label: '数字一', value: 1 },
  { label: '不透明文本', value: marker },
  { label: '嵌套对象', value: { detail: marker } },
])('J4 预发同构声明：$label', ({ value }) => {
  it('对象启动守卫拒绝，不自动修正原配置', () => {
    const config = withParity(value)
    const before = structuredClone(config)
    rejects(() => boot(config, 'staging', 'live'), 'precondition_failed')
    expect(config).toStrictEqual(before)
  })

  it('文件启动守卫同样拒绝', () => {
    fixture.json = JSON.stringify(withParity(value))
    rejects(() => boot(file, 'staging', 'live'), 'precondition_failed')
  })

  it('治理服务加载即拒绝，不回显配置值', () => {
    fixture.json = JSON.stringify(withParity(value))
    rejects(() => service().loadEnvironmentMatrix(), 'invalid_input')
  })
})

it('治理服务校验和断言遇到坏矩阵均失败，原服务读取修正配置后可以继续', () => {
  const svc = service()
  fixture.json = JSON.stringify(withParity(marker))
  rejects(() => svc.validateEnvironmentBoot(input), 'invalid_input')
  rejects(() => svc.assertEnvironmentBootSafe(input), 'invalid_input')
  fixture.json = JSON.stringify(withParity(true))
  expect(svc.validateEnvironmentBoot(input)).toEqual({ allowed: true, violations: [] })
  expect(() => svc.assertEnvironmentBootSafe(input)).not.toThrow()
})

it('仓库预发配置仍要求显式 live 与合成数据，声明同构不放宽两项校验', () => {
  const expected = { key: 'staging', parityWithProduction: true, dataPolicy: 'SYNTHETIC_ONLY', allowSandboxAdapters: false }
  expect(boot(valid, 'staging', ' live ')).toMatchObject(expected)
  fixture.json = JSON.stringify(valid)
  expect(boot(file, 'staging', 'live')).toMatchObject(expected)
  rejects(() => boot(valid), 'precondition_failed')
  rejects(() => boot(valid, 'staging', 'sandbox'), 'precondition_failed')
  rejects(() => service().assertEnvironmentBootSafe({ ...input, usesRealPiiInStaging: true }), 'precondition_failed')
})

it.each(['local', 'preview'] as const)('%s 可继续声明非同构和使用沙盒', (key) => {
  expect(boot(valid, key, 'sandbox')).toMatchObject({ key, parityWithProduction: false, allowSandboxAdapters: true })
})

it('生产维持真实租户隔离策略和显式 live', () => {
  expect(boot(valid, 'production', 'live')).toMatchObject({ key: 'production', dataPolicy: 'REAL_TENANT_ISOLATED' })
  rejects(() => boot(valid, 'production', 'sandbox'), 'precondition_failed')
})
