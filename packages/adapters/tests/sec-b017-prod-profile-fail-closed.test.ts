// SEC-B017-PROD-PROFILE-FAIL-CLOSED（J2-03 独立验收锁测，一次锁定后严禁修改）：
// 全入口（packages/adapters、packages/api-server、apps/ops/src/lib）对齐 storefront-worker 已落地的 B-017 守卫：
//   1. NODE_ENV=production 且 APP_PROFILE 未设置 / 空字符串 / 仅空白字符时，全入口立即失败关闭（AppError，含 B-017 与 APP_PROFILE 指引），绝不静默回退到 local；
//   2. NODE_ENV=production 且显式设置合法 APP_PROFILE（按仓库既有合法枚举 local / preview / staging / production）时正常通过；
//   3. NODE_ENV=development / test / 未设置且未设置 APP_PROFILE 时仍保持默认 local，单测、开发态与 FRZ-09 既有锁测零破坏；
//   4. 非法 APP_PROFILE 值在生产态同样失败关闭，且日志/错误消息不回显敏感环境变量值。

import { randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as apiServerMod from '../../api-server/src/index.ts'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '../../orchestration/src/index.ts'
import * as adaptersMod from '../src/index.ts'

type EnvMap = Readonly<Record<string, string | undefined>>

interface BootEnvironmentSpec {
  readonly key: 'local' | 'preview' | 'staging' | 'production'
  readonly allowSandboxAdapters: boolean
}

interface RunBootGuardInput {
  readonly nodeEnv?: string | undefined
  readonly env?: EnvMap
  readonly runtime?: string | undefined
  readonly exit?: (code: number) => void
  readonly log?: (msg: string) => void
}

interface AdaptersBootExports {
  readonly resolveAppProfile: (env?: EnvMap) => 'local' | 'staging' | 'production'
  readonly createAdapterSuite: (opts?: {
    readonly profile?: 'local' | 'staging' | 'production'
    readonly signingSecret?: string
    readonly env?: EnvMap
    readonly nodeEnv?: string
  }) => { readonly profile: 'local' | 'staging' | 'production' }
  readonly b017ProductionProfileProblem?: (env?: { readonly NODE_ENV?: string; readonly APP_PROFILE?: string }) => string | null
  readonly assertAdaptersBootEnvironment?: (env?: EnvMap) => BootEnvironmentSpec
  readonly runAdaptersBootGuard?: (input: RunBootGuardInput) => BootEnvironmentSpec | null
}

interface ApiServerBootExports {
  readonly createPlatformApiServer: (deps: {
    readonly runtime: PlatformBackendRuntime
    readonly resolveAdminSession: (token: string) => { readonly userId: string; readonly tenantId: string } | null
    readonly env?: EnvMap
    readonly nodeEnv?: string
  }) => apiServerMod.PlatformApiServer
  readonly resolveApiServerProfile?: (input?: { readonly env?: EnvMap; readonly nodeEnv?: string }) => 'local' | 'staging' | 'production'
  readonly assertApiServerBootEnvironment?: (env?: EnvMap) => BootEnvironmentSpec
  readonly runApiServerBootGuard?: (input: RunBootGuardInput) => BootEnvironmentSpec | null
}

interface OpsLibBootExports {
  readonly OPS_APP_PROFILES: readonly ('local' | 'preview' | 'staging' | 'production')[]
  readonly opsProductionProfileProblem: (env?: { readonly NODE_ENV?: string; readonly APP_PROFILE?: string }) => string | null
  readonly resolveOpsAppProfile: (env?: EnvMap) => 'local' | 'preview' | 'staging' | 'production'
  readonly assertOpsBootEnvironment: (env?: EnvMap) => BootEnvironmentSpec
  readonly runOpsBootGuard: (input: RunBootGuardInput) => BootEnvironmentSpec | null
}

const adapters = adaptersMod as unknown as AdaptersBootExports
const apiServer = apiServerMod as unknown as ApiServerBootExports
const OPS_LIB_BOOT_GUARD_URL = new URL('../../../apps/ops/src/lib/boot-guard.ts', import.meta.url).href

async function loadOpsBootLib(): Promise<OpsLibBootExports> {
  return (await import(OPS_LIB_BOOT_GUARD_URL)) as OpsLibBootExports
}

const ENV_KEYS = ['NODE_ENV', 'APP_PROFILE', 'APP_ENV', 'ADAPTER_MODE', 'PLATFORM_SIGNING_SECRET'] as const
const STRONG_SIGNING_KEY = randomBytes(32).toString('hex')
const SENSITIVE_CANARY_VALUE = 'test-canary-secret-do-not-echo-9182'

const BLANK_PROFILES: ReadonlyArray<readonly [string, string | undefined]> = [
  ['未设置 (undefined)', undefined],
  ['空字符串 ("")', ''],
  ['仅空格 ("   ")', '   '],
  ['制表与换行 (" \\t\\n ")', ' \t\n '],
]

const INVALID_PROFILES = ['prod', 'cloud', 'PRODUCTION', 'Staging', 'Local', 'selfhosted'] as const

function snapshotEnv(): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {}
  for (const key of ENV_KEYS) {
    snap[key] = Object.hasOwn(process.env, key) ? process.env[key] : undefined
  }
  return snap
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (snap[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = snap[key]
    }
  }
}

function expectB017AppError(fn: () => unknown, expectedCode: 'precondition_failed' | 'invalid_input', requireProfileHint = true): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '预期抛出 B-017 AppError 失败关闭，实际未抛错').toBeInstanceOf(AppError)
  const appErr = caught as AppError
  expect(appErr.code).toBe(expectedCode)
  expect(appErr.message).toContain('B-017')
  if (requireProfileHint) {
    expect(appErr.message).toContain('APP_PROFILE')
  }
  expect(appErr.message).not.toContain(SENSITIVE_CANARY_VALUE)
  return appErr
}

describe('SEC-B017-PROD-PROFILE-FAIL-CLOSED · 1. @platform/adapters 生产档位失败关闭守卫', () => {
  let savedEnv: Record<string, string | undefined>

  beforeEach(() => {
    savedEnv = snapshotEnv()
    delete process.env.APP_PROFILE
    delete process.env.APP_ENV
    delete process.env.ADAPTER_MODE
    delete process.env.PLATFORM_SIGNING_SECRET
  })

  afterEach(() => {
    restoreEnv(savedEnv)
    vi.restoreAllMocks()
  })

  it.each(BLANK_PROFILES)(
    'NODE_ENV=production 且 APP_PROFILE %s：resolveAppProfile / createAdapterSuite / runAdaptersBootGuard 立即失败关闭并含 B-017 指引',
    (_label, rawProfile) => {
      const env: EnvMap = {
        NODE_ENV: 'production',
        ...(rawProfile === undefined ? {} : { APP_PROFILE: rawProfile }),
        APP_ENV: 'local',
        DATABASE_URL: SENSITIVE_CANARY_VALUE,
      }

      expectB017AppError(() => adapters.resolveAppProfile(env), 'precondition_failed')
      expectB017AppError(() => adapters.createAdapterSuite({ env, signingSecret: STRONG_SIGNING_KEY }), 'precondition_failed')
      expectB017AppError(
        () => adapters.createAdapterSuite({ nodeEnv: 'production', env: rawProfile === undefined ? {} : { APP_PROFILE: rawProfile } }),
        'precondition_failed',
      )

      process.env.NODE_ENV = 'production'
      if (rawProfile === undefined) delete process.env.APP_PROFILE
      else process.env.APP_PROFILE = rawProfile
      expectB017AppError(() => adapters.createAdapterSuite({ signingSecret: STRONG_SIGNING_KEY }), 'precondition_failed')

      expect(typeof adapters.b017ProductionProfileProblem).toBe('function')
      const problem = adapters.b017ProductionProfileProblem?.({ NODE_ENV: ' production ', APP_PROFILE: rawProfile })
      expect(problem).toContain('B-017')
      expect(problem).toContain('APP_PROFILE')

      expect(typeof adapters.assertAdaptersBootEnvironment).toBe('function')
      expectB017AppError(() => adapters.assertAdaptersBootEnvironment?.(env), 'precondition_failed')

      expect(typeof adapters.runAdaptersBootGuard).toBe('function')
      const logs: string[] = []
      const exits: number[] = []
      expectB017AppError(
        () =>
          adapters.runAdaptersBootGuard?.({
            nodeEnv: 'production',
            env,
            runtime: 'nodejs',
            log: (msg) => logs.push(msg),
            exit: (code) => exits.push(code),
          }),
        'precondition_failed',
      )
      expect(exits).toEqual([1])
      expect(logs.join('\n')).toContain('[adapters]')
      expect(logs.join('\n')).toContain('B-017')
      expect(logs.join('\n')).not.toContain(SENSITIVE_CANARY_VALUE)

      // Edge 运行时同样做生产档位失败关闭（不调 Node exit）
      const edgeExits: number[] = []
      expectB017AppError(
        () =>
          adapters.runAdaptersBootGuard?.({
            nodeEnv: 'production',
            env,
            runtime: 'edge',
            exit: (code) => edgeExits.push(code),
          }),
        'precondition_failed',
      )
      expect(edgeExits).toEqual([])
    },
  )

  it('NODE_ENV=production 且显式设置合法 APP_PROFILE 时正常通过（staging/production 矩阵守卫要求 ADAPTER_MODE=live）', () => {
    expect(adapters.resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'local' })).toBe('local')
    expect(adapters.resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'staging' })).toBe('staging')
    expect(adapters.resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'production' })).toBe('production')

    const stagingSuite = adapters.createAdapterSuite({
      env: { NODE_ENV: 'production', APP_PROFILE: 'staging' },
      signingSecret: STRONG_SIGNING_KEY,
    })
    expect(stagingSuite.profile).toBe('staging')

    const localSuite = adapters.createAdapterSuite({
      env: { NODE_ENV: 'production', APP_PROFILE: 'local' },
    })
    expect(localSuite.profile).toBe('local')

    expect(typeof adapters.runAdaptersBootGuard).toBe('function')
    expect(
      adapters.runAdaptersBootGuard?.({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'production', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('production')
    expect(
      adapters.runAdaptersBootGuard?.({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'staging', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('staging')
    expect(
      adapters.runAdaptersBootGuard?.({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'preview', ADAPTER_MODE: 'sandbox' },
      })?.key,
    ).toBe('preview')

    // staging / production 漏设 ADAPTER_MODE=live 时启动守卫失败关闭
    expectB017AppError(
      () =>
        adapters.runAdaptersBootGuard?.({
          nodeEnv: 'production',
          env: { NODE_ENV: 'production', APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox' },
        }),
      'precondition_failed',
      false,
    )
  })

  it('NODE_ENV=development / test / 未设置且未设置 APP_PROFILE 时保持默认 local（单测与 FRZ-09 零破坏）', () => {
    for (const nonProd of [undefined, '', 'development', 'test']) {
      const env: EnvMap = nonProd === undefined ? {} : { NODE_ENV: nonProd }
      expect(adapters.resolveAppProfile(env)).toBe('local')
      expect(adapters.createAdapterSuite({ env }).profile).toBe('local')
      expect(adapters.runAdaptersBootGuard?.({ nodeEnv: nonProd, env })?.key).toBe('local')
    }
  })

  it.each(INVALID_PROFILES)('非法 APP_PROFILE=%s 在生产态同样失败关闭且不回显非法原值', (badProfile) => {
    const env: EnvMap = { NODE_ENV: 'production', APP_PROFILE: `${badProfile}-${SENSITIVE_CANARY_VALUE}`, ADAPTER_MODE: 'live' }
    expectB017AppError(() => adapters.resolveAppProfile(env), 'invalid_input')
    expectB017AppError(() => adapters.createAdapterSuite({ env, signingSecret: STRONG_SIGNING_KEY }), 'invalid_input')
    expectB017AppError(() => adapters.assertAdaptersBootEnvironment?.(env), 'precondition_failed')
    expectB017AppError(() => adapters.runAdaptersBootGuard?.({ nodeEnv: 'production', env, runtime: 'edge' }), 'precondition_failed')
  })
})

describe('SEC-B017-PROD-PROFILE-FAIL-CLOSED · 2. @platform/api-server 生产档位失败关闭守卫', () => {
  let savedEnv: Record<string, string | undefined>
  let baseRuntime: PlatformBackendRuntime

  beforeEach(() => {
    savedEnv = snapshotEnv()
    process.env.NODE_ENV = 'test'
    delete process.env.APP_PROFILE
    baseRuntime = createPlatformBackendRuntime()
  })

  afterEach(() => {
    restoreEnv(savedEnv)
    vi.restoreAllMocks()
  })

  it.each(BLANK_PROFILES)(
    'NODE_ENV=production 且 APP_PROFILE %s：createPlatformApiServer 与 runApiServerBootGuard 立即失败关闭（不因预构建 runtime 放行）',
    (_label, rawProfile) => {
      const env: EnvMap = {
        NODE_ENV: 'production',
        ...(rawProfile === undefined ? {} : { APP_PROFILE: rawProfile }),
        DATABASE_URL: SENSITIVE_CANARY_VALUE,
      }

      // 1) 参数注入 env / nodeEnv 失败关闭
      expectB017AppError(
        () =>
          apiServer.createPlatformApiServer({
            runtime: baseRuntime,
            resolveAdminSession: () => null,
            env,
          }),
        'precondition_failed',
      )
      expectB017AppError(
        () =>
          apiServer.createPlatformApiServer({
            runtime: baseRuntime,
            resolveAdminSession: () => null,
            nodeEnv: 'production',
            env: rawProfile === undefined ? {} : { APP_PROFILE: rawProfile },
          }),
        'precondition_failed',
      )

      // 2) 全局 process.env 失败关闭
      process.env.NODE_ENV = ' production '
      if (rawProfile === undefined) delete process.env.APP_PROFILE
      else process.env.APP_PROFILE = rawProfile

      expectB017AppError(
        () =>
          apiServer.createPlatformApiServer({
            runtime: baseRuntime,
            resolveAdminSession: () => null,
          }),
        'precondition_failed',
      )

      // 3) 独立启动守卫 API
      expect(typeof apiServer.resolveApiServerProfile).toBe('function')
      expectB017AppError(() => apiServer.resolveApiServerProfile?.({ env }), 'precondition_failed')

      expect(typeof apiServer.assertApiServerBootEnvironment).toBe('function')
      expectB017AppError(() => apiServer.assertApiServerBootEnvironment?.(env), 'precondition_failed')

      expect(typeof apiServer.runApiServerBootGuard).toBe('function')
      const logs: string[] = []
      const exits: number[] = []
      expectB017AppError(
        () =>
          apiServer.runApiServerBootGuard?.({
            nodeEnv: 'production',
            env,
            runtime: 'nodejs',
            log: (msg) => logs.push(msg),
            exit: (code) => exits.push(code),
          }),
        'precondition_failed',
      )
      expect(exits).toEqual([1])
      expect(logs.join('\n')).toContain('[api-server]')
      expect(logs.join('\n')).toContain('B-017')
      expect(logs.join('\n')).not.toContain(SENSITIVE_CANARY_VALUE)
    },
  )

  it('NODE_ENV=production 且显式设置合法 APP_PROFILE 时 createPlatformApiServer 与 runApiServerBootGuard 正常通过', async () => {
    for (const validProfile of ['local', 'staging', 'production'] as const) {
      const srv = apiServer.createPlatformApiServer({
        runtime: baseRuntime,
        resolveAdminSession: () => null,
        env: { NODE_ENV: 'production', APP_PROFILE: validProfile },
      })
      expect(srv.listAdminProcedures().length).toBeGreaterThan(0)
      const res = await srv.handleAdminFetch(new Request('https://admin.example.test/api/rpc/unknown', { method: 'POST' }))
      expect(res.status).toBe(401)
    }

    expect(
      apiServer.runApiServerBootGuard?.({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'production', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('production')
    expect(
      apiServer.runApiServerBootGuard?.({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'staging', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('staging')
  })

  it('NODE_ENV=development / test / 未设置且未设置 APP_PROFILE 时 createPlatformApiServer 保持默认 local 正常启动', () => {
    for (const nonProd of [undefined, '', 'development', 'test']) {
      const env: EnvMap = nonProd === undefined ? {} : { NODE_ENV: nonProd }
      expect(apiServer.resolveApiServerProfile?.({ env })).toBe('local')
      const srv = apiServer.createPlatformApiServer({
        runtime: baseRuntime,
        resolveAdminSession: () => null,
        env,
      })
      expect(srv.listOpsProcedures().length).toBeGreaterThan(0)
    }
  })

  it.each(INVALID_PROFILES)('非法 APP_PROFILE=%s 在生产态下 createPlatformApiServer 与 runApiServerBootGuard 均失败关闭', (badProfile) => {
    const env: EnvMap = { NODE_ENV: 'production', APP_PROFILE: `${badProfile}-${SENSITIVE_CANARY_VALUE}`, ADAPTER_MODE: 'live' }
    expectB017AppError(
      () =>
        apiServer.createPlatformApiServer({
          runtime: baseRuntime,
          resolveAdminSession: () => null,
          env,
        }),
      'invalid_input',
    )
    expectB017AppError(() => apiServer.runApiServerBootGuard?.({ nodeEnv: 'production', env }), 'precondition_failed')
  })
})

describe('SEC-B017-PROD-PROFILE-FAIL-CLOSED · 3. apps/ops/src/lib 生产档位失败关闭守卫', () => {
  let savedEnv: Record<string, string | undefined>

  beforeEach(() => {
    savedEnv = snapshotEnv()
    delete process.env.APP_PROFILE
    delete process.env.ADAPTER_MODE
  })

  afterEach(() => {
    restoreEnv(savedEnv)
    vi.restoreAllMocks()
  })

  it.each(BLANK_PROFILES)(
    'NODE_ENV=production 且 APP_PROFILE %s：resolveOpsAppProfile / assertOpsBootEnvironment / runOpsBootGuard 立即失败关闭',
    async (_label, rawProfile) => {
      const opsBoot = await loadOpsBootLib()
      const env: EnvMap = {
        NODE_ENV: 'production',
        ...(rawProfile === undefined ? {} : { APP_PROFILE: rawProfile }),
        APP_ENV: 'local',
        ADAPTER_MODE: 'live',
        DATABASE_URL: SENSITIVE_CANARY_VALUE,
      }

      const problem = opsBoot.opsProductionProfileProblem({ NODE_ENV: ' Production ', APP_PROFILE: rawProfile })
      expect(problem).toContain('B-017')
      expect(problem).toContain('APP_PROFILE')

      expectB017AppError(() => opsBoot.resolveOpsAppProfile(env), 'precondition_failed')
      expectB017AppError(() => opsBoot.assertOpsBootEnvironment(env), 'precondition_failed')

      const logs: string[] = []
      const exits: number[] = []
      // 即使运行时 env.NODE_ENV 被篡改为 development，构建期注入的 nodeEnv='production' 仍不可绕过
      expectB017AppError(
        () =>
          opsBoot.runOpsBootGuard({
            nodeEnv: 'production',
            env: { ...env, NODE_ENV: 'development' },
            runtime: 'nodejs',
            log: (msg) => logs.push(msg),
            exit: (code) => exits.push(code),
          }),
        'precondition_failed',
      )
      expect(exits).toEqual([1])
      expect(logs.join('\n')).toContain('[ops]')
      expect(logs.join('\n')).toContain('B-017')
      expect(logs.join('\n')).toContain('APP_PROFILE')
      expect(logs.join('\n')).not.toContain(SENSITIVE_CANARY_VALUE)

      // Edge 运行时同样失败关闭且不调 Node process.exit
      const edgeExits: number[] = []
      expectB017AppError(
        () =>
          opsBoot.runOpsBootGuard({
            nodeEnv: 'production',
            env,
            runtime: 'edge',
            exit: (code) => edgeExits.push(code),
          }),
        'precondition_failed',
      )
      expect(edgeExits).toEqual([])
    },
  )

  it('NODE_ENV=production 且显式设置合法 APP_PROFILE 时 apps/ops/src/lib 正常通过（对齐 environments.json 矩阵）', async () => {
    const opsBoot = await loadOpsBootLib()
    expect(opsBoot.OPS_APP_PROFILES).toEqual(['local', 'preview', 'staging', 'production'])

    expect(opsBoot.resolveOpsAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'local' })).toBe('local')
    expect(opsBoot.resolveOpsAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'preview' })).toBe('preview')
    expect(opsBoot.resolveOpsAppProfile({ NODE_ENV: 'production', APP_PROFILE: ' staging ' })).toBe('staging')
    expect(opsBoot.resolveOpsAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'production' })).toBe('production')

    expect(
      opsBoot.runOpsBootGuard({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'production', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('production')
    expect(
      opsBoot.runOpsBootGuard({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'staging', ADAPTER_MODE: 'live' },
      })?.key,
    ).toBe('staging')
    expect(
      opsBoot.runOpsBootGuard({
        nodeEnv: 'production',
        env: { NODE_ENV: 'production', APP_PROFILE: 'local' },
      })?.key,
    ).toBe('local')

    // staging / production 缺 ADAPTER_MODE=live 时失败关闭
    expectB017AppError(
      () =>
        opsBoot.runOpsBootGuard({
          nodeEnv: 'production',
          env: { NODE_ENV: 'production', APP_PROFILE: 'production' },
        }),
      'precondition_failed',
      false,
    )
  })

  it('NODE_ENV=development / test / 未设置且未设置 APP_PROFILE 时 apps/ops/src/lib 保持默认 local（零破坏 FRZ-09 锁测）', async () => {
    const opsBoot = await loadOpsBootLib()
    for (const nonProd of [undefined, '', 'development', 'test']) {
      const env: EnvMap = nonProd === undefined ? {} : { NODE_ENV: nonProd }
      expect(opsBoot.opsProductionProfileProblem(env)).toBeNull()
      expect(opsBoot.resolveOpsAppProfile(env)).toBe('local')
      expect(opsBoot.assertOpsBootEnvironment(env).key).toBe('local')
      expect(opsBoot.runOpsBootGuard({ nodeEnv: nonProd, env })?.key).toBe('local')
    }
  })

  it.each(INVALID_PROFILES)('非法 APP_PROFILE=%s 在生产态下 apps/ops/src/lib 全部入口失败关闭且不回显原值', async (badProfile) => {
    const opsBoot = await loadOpsBootLib()
    const env: EnvMap = { NODE_ENV: 'production', APP_PROFILE: `${badProfile}-${SENSITIVE_CANARY_VALUE}`, ADAPTER_MODE: 'live' }
    expectB017AppError(() => opsBoot.resolveOpsAppProfile(env), 'precondition_failed')
    expectB017AppError(() => opsBoot.assertOpsBootEnvironment(env), 'precondition_failed')
    expectB017AppError(() => opsBoot.runOpsBootGuard({ nodeEnv: 'production', env, runtime: 'nodejs' }), 'precondition_failed')
    expectB017AppError(() => opsBoot.runOpsBootGuard({ nodeEnv: 'production', env, runtime: 'edge' }), 'precondition_failed')
  })
})
