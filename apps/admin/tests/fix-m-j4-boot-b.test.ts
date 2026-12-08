// FIX-M-J4-BOOT-B 验收（独立测试作者编写，实现者不得修改）：apps/admin 启动钩子统一与失败退出。
// 依据：docs/engineering/fix-m-j4-boot-b-spec.md 第 2 条；背景 FU-M-J4-BOOT 交叉评审中-1、低-1。
//
// 接口约定：apps/admin/src/server/boot-guard.ts
//   export function runBootGuard(input: {
//     nodeEnv: string | undefined; env: Readonly<Record<string, string | undefined>>; runtime: string | undefined;
//     exit: (code: number) => void; log: (msg: string) => void
//   }): Promise<void> | void
//   - 先做生产档位检查（nodeEnv 严格为 production 且 env.APP_PROFILE 未设或空白即失败；任何运行时都做），
//     再在 Node 运行时（runtime 为 undefined 或 'nodejs'）调用 assertAppBootEnvironment(env)；Edge 运行时跳过第二步。
//   - 任一步失败：Node 运行时先 log（带应用名前缀与原因，不含环境变量值）再 exit(1)，并仍抛错；非 Node 运行时只抛错。
//   apps/admin/src/instrumentation.ts 的 register() 只调用 runBootGuard，nodeEnv 写字面量 process.env.NODE_ENV，
//   exit 传 process.exit，log 传 console.error。
// 本文件只用注入的 exit/log 替身，真实 process.exit 被替换为抛错的桩并断言从未被调用。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as bootGuard from '../src/server/boot-guard'

const APP = 'admin'
const APP_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

type Env = Record<string, string | undefined>
interface Input {
  nodeEnv: string | undefined
  env: Readonly<Env>
  runtime: string | undefined
  exit: (code: number) => void
  log: (msg: string) => void
}
type RunBootGuard = (input: Input) => Promise<void> | void

// 不应出现在日志里的环境变量值
const SECRET_DB = 'postgres://bbuser:bb-secret-pw-5c1e@db.internal:5432/app'
const SECRET_TOKEN = 'sk-bb-token-9d27f0'

function runBootGuard(): RunBootGuard {
  const fn = (bootGuard as Record<string, unknown>).runBootGuard
  expect(typeof fn, `apps/${APP}/src/server/boot-guard.ts 缺少导出 runBootGuard`).toBe('function')
  return fn as RunBootGuard
}

interface Outcome {
  error: unknown
  exitCodes: number[]
  logs: string[]
  order: string[]
}

async function run(nodeEnv: string | undefined, env: Env, runtime: string | undefined): Promise<Outcome> {
  const exitCodes: number[] = []
  const logs: string[] = []
  const order: string[] = []
  const fn = runBootGuard()
  let error: unknown
  try {
    await fn({
      nodeEnv,
      env: { DATABASE_URL: SECRET_DB, SECRET_TOKEN, ...env },
      runtime,
      exit: (code) => {
        exitCodes.push(code)
        order.push('exit')
      },
      log: (msg) => {
        logs.push(String(msg))
        order.push('log')
      },
    })
  } catch (e) {
    error = e
  }
  return { error, exitCodes, logs, order }
}

let realExit: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  realExit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`测试中不得调用真实 process.exit(${String(code)})`)
  }) as never)
})

afterEach(() => {
  expect(realExit).not.toHaveBeenCalled()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const BLANK: Array<[string, string | undefined]> = [
  ['未设', undefined],
  ['空串', ''],
  ['只有空格', '   '],
]

describe(`FIX-M-J4-BOOT-B apps/${APP} runBootGuard：生产构建漏设 APP_PROFILE`, () => {
  for (const runtime of ['nodejs', undefined]) {
    it.each(BLANK)(`BB2-1 runtime=${String(runtime)}，nodeEnv=production 且 APP_PROFILE %s：先 log 再 exit(1)，且抛错`, async (_l, value) => {
      const env: Env = value === undefined ? {} : { APP_PROFILE: value }
      const o = await run('production', env, runtime)
      expect(o.error, '应抛错却放行').toBeDefined()
      expect(o.error).toBeInstanceOf(Error)
      expect(o.exitCodes).toEqual([1])
      expect(o.logs.length).toBeGreaterThanOrEqual(1)
      expect(o.order.indexOf('log')).toBeLessThan(o.order.indexOf('exit'))
      const all = o.logs.join('\n')
      expect(all).toContain(APP)
      expect(all).toContain('APP_PROFILE')
      expect(all).not.toContain(SECRET_DB)
      expect(all).not.toContain('bb-secret-pw-5c1e')
      expect(all).not.toContain(SECRET_TOKEN)
    })
  }

  it('BB2-2 生产档位检查先于矩阵检查：production 漏设 APP_PROFILE 且 ADAPTER_MODE=sandbox，报的是 APP_PROFILE 问题', async () => {
    const o = await run('production', { ADAPTER_MODE: 'sandbox' }, 'nodejs')
    expect(o.exitCodes).toEqual([1])
    expect(o.logs.join('\n')).toContain('APP_PROFILE')
  })

  it('BB2-3 用的是 nodeEnv 而不是 env.NODE_ENV：运行时另设 NODE_ENV=development 也绕不过', async () => {
    const o = await run('production', { NODE_ENV: 'development' }, 'nodejs')
    expect(o.error).toBeDefined()
    expect(o.exitCodes).toEqual([1])
  })

  it('BB2-4 不读 process.env：process.env 合法而传入的 env 漏设，仍失败', async () => {
    vi.stubEnv('APP_PROFILE', 'production')
    vi.stubEnv('ADAPTER_MODE', 'live')
    const o = await run('production', {}, 'nodejs')
    expect(o.error).toBeDefined()
    expect(o.exitCodes).toEqual([1])
  })
})

describe(`FIX-M-J4-BOOT-B apps/${APP} runBootGuard：矩阵检查失败（Node 运行时）`, () => {
  it.each<[string, Env]>([
    ['production 缺 ADAPTER_MODE', { APP_PROFILE: 'production' }],
    ['production + sandbox', { APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox' }],
    ['staging + sandbox', { APP_PROFILE: 'staging', ADAPTER_MODE: 'sandbox' }],
    ['production + 未知取值', { APP_PROFILE: 'production', ADAPTER_MODE: 'bb-mode-value-3e8a' }],
  ])('BB2-5 %s：log 后 exit(1)，抛 AppError(precondition_failed)，日志不含环境变量值', async (_l, env) => {
    const o = await run('production', env, 'nodejs')
    expect(o.error).toBeInstanceOf(AppError)
    expect((o.error as AppError).code).toBe('precondition_failed')
    expect(o.exitCodes).toEqual([1])
    expect(o.order.indexOf('log')).toBeGreaterThanOrEqual(0)
    expect(o.order.indexOf('log')).toBeLessThan(o.order.indexOf('exit'))
    const all = o.logs.join('\n')
    expect(all).toContain(APP)
    expect(all).not.toContain(SECRET_DB)
    expect(all).not.toContain(SECRET_TOKEN)
    expect(all).not.toContain('bb-mode-value-3e8a')
  })

  it('BB2-6 runtime 未设时同样做矩阵检查并 exit(1)', async () => {
    const o = await run('production', { APP_PROFILE: 'production' }, undefined)
    expect(o.error).toBeInstanceOf(AppError)
    expect(o.exitCodes).toEqual([1])
  })

  it('BB2-7 nodeEnv 不是 production 时矩阵检查照做（staging 缺 live 仍 exit(1)）', async () => {
    const o = await run('test', { APP_PROFILE: 'staging' }, 'nodejs')
    expect(o.error).toBeInstanceOf(AppError)
    expect(o.exitCodes).toEqual([1])
  })
})

describe(`FIX-M-J4-BOOT-B apps/${APP} runBootGuard：放行`, () => {
  it.each(['production', 'staging'])('BB2-8 nodeEnv=production + APP_PROFILE=%s + ADAPTER_MODE=live（nodejs）：通过，不调 exit 与 log', async (profile) => {
    const o = await run('production', { APP_PROFILE: profile, ADAPTER_MODE: 'live' }, 'nodejs')
    expect(o.error).toBeUndefined()
    expect(o.exitCodes).toEqual([])
    expect(o.logs).toEqual([])
  })

  it('BB2-9 nodeEnv=production + APP_PROFILE=production + ADAPTER_MODE=live（runtime 未设）：通过', async () => {
    const o = await run('production', { APP_PROFILE: 'production', ADAPTER_MODE: 'live' }, undefined)
    expect(o.error).toBeUndefined()
    expect(o.exitCodes).toEqual([])
  })

  it.each<[string, string | undefined, Env]>([
    ['nodeEnv=production + APP_PROFILE=local', 'production', { APP_PROFILE: 'local' }],
    ['nodeEnv=production + APP_PROFILE=local + sandbox', 'production', { APP_PROFILE: 'local', ADAPTER_MODE: 'sandbox' }],
    ['nodeEnv=test + APP_PROFILE 未设', 'test', {}],
    ['nodeEnv=development + APP_PROFILE 空串', 'development', { APP_PROFILE: '' }],
    ['nodeEnv 未设 + 空 env', undefined, {}],
  ])('BB2-10 %s（nodejs）：local 通过，不调 exit 与 log', async (_l, nodeEnv, env) => {
    const o = await run(nodeEnv, env, 'nodejs')
    expect(o.error).toBeUndefined()
    expect(o.exitCodes).toEqual([])
    expect(o.logs).toEqual([])
  })
})

describe(`FIX-M-J4-BOOT-B apps/${APP} runBootGuard：Edge 运行时`, () => {
  it.each(BLANK)('BB2-11 edge + nodeEnv=production 且 APP_PROFILE %s：仍做生产档位检查并抛错，但不调 exit 与 log', async (_l, value) => {
    const env: Env = value === undefined ? {} : { APP_PROFILE: value }
    const o = await run('production', env, 'edge')
    expect(o.error, 'Edge 运行时也必须做生产档位检查').toBeDefined()
    expect(o.error).toBeInstanceOf(Error)
    expect(String((o.error as Error).message)).toContain('APP_PROFILE')
    expect(o.exitCodes).toEqual([])
    expect(o.logs).toEqual([])
  })

  it.each<[string, Env]>([
    ['production 缺 ADAPTER_MODE', { APP_PROFILE: 'production' }],
    ['production + sandbox', { APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox' }],
    ['未知档位', { APP_PROFILE: 'prod', ADAPTER_MODE: 'live' }],
  ])('BB2-12 edge + nodeEnv=production + %s：跳过矩阵检查，通过且不调 exit', async (_l, env) => {
    const o = await run('production', env, 'edge')
    expect(o.error).toBeUndefined()
    expect(o.exitCodes).toEqual([])
    expect(o.logs).toEqual([])
  })
})

describe(`FIX-M-J4-BOOT-B apps/${APP} instrumentation.ts 只调用 runBootGuard`, () => {
  const src = readFileSync(resolve(APP_ROOT, 'src/instrumentation.ts'), 'utf8')
  const code = src
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n')

  it('BB2-13 register 调用 runBootGuard，nodeEnv 为字面量 process.env.NODE_ENV', () => {
    expect(code).toMatch(/export\s+async\s+function\s+register\s*\(/)
    expect(code).toMatch(/runBootGuard\s*\(/)
    expect(code).toMatch(/nodeEnv\s*:\s*process\.env\.NODE_ENV\b/)
  })

  it('BB2-14 exit 传 process.exit，log 传 console.error，runtime 取 NEXT_RUNTIME', () => {
    expect(code).toMatch(/exit\s*:\s*process\.exit\b/)
    expect(code).toMatch(/log\s*:\s*console\.error\b/)
    expect(code).toMatch(/NEXT_RUNTIME/)
  })
})

describe('FIX-M-J4-BOOT-B apps/admin profile.ts 转用共用的 productionProfileProblem（第 1 条）', () => {
  it('BB1-A profile.ts 的 productionProfileProblem 来自 @platform/migration-auditor/env-and-release，不再自写一份', () => {
    const src = readFileSync(resolve(APP_ROOT, 'src/server/profile.ts'), 'utf8')
    expect(src).toMatch(/from\s+['"]@platform\/migration-auditor\/env-and-release['"]/)
    expect(src).toMatch(/productionProfileProblem/)
    // 不再在本文件里自写 NODE_ENV 判断
    expect(src).not.toMatch(/env\.NODE_ENV\s*!==\s*['"]production['"]/)
  })

  it('BB1-B 与共用实现逐例同结果', async () => {
    const shared = (await import('@platform/migration-auditor/env-and-release')) as Record<string, unknown>
    expect(typeof shared.productionProfileProblem).toBe('function')
    const sharedFn = shared.productionProfileProblem as (env: Env) => string | null
    const { productionProfileProblem: adminFn } = await import('../src/server/profile')
    const cases: Env[] = [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'production', APP_PROFILE: '' },
      { NODE_ENV: 'production', APP_PROFILE: ' \t' },
      { NODE_ENV: 'production', APP_PROFILE: 'local' },
      { NODE_ENV: 'production', APP_PROFILE: 'staging' },
      { NODE_ENV: 'test' },
      { NODE_ENV: 'Production' },
      {},
    ]
    for (const env of cases) expect(adminFn(env), JSON.stringify(env)).toBe(sharedFn(env))
  })
})
