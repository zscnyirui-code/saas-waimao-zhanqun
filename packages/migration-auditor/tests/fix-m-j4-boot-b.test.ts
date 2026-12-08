// FIX-M-J4-BOOT-B 验收（独立测试作者编写，实现者不得修改）。
// 依据：docs/engineering/fix-m-j4-boot-b-spec.md 第 1、3、4 条；背景 docs/engineering/reviews/FU-M-J4-BOOT-cross-review.md 中-1、低-2、低-3。
//
// 接口约定：
//   @platform/migration-auditor/env-and-release
//     export function productionProfileProblem(env: { NODE_ENV?: string; APP_PROFILE?: string }): string | null
//       NODE_ENV 严格等于 'production' 且 APP_PROFILE 未设或 trim 后为空 → 返回提及 APP_PROFILE 的非空字符串；否则 null。只读传入的 env。
//     assertBootEnvironmentFromConfig：
//       - ADAPTER_MODE 先 trim 再判；trim 后为空按未设处理（第 3 条）；
//       - 环境矩阵形状校验失败时抛 AppError('precondition_failed')（第 4 条，不再是 invalid_input）。
// 与已有锁定测试的关系：fix-m-j4-review-findings F4-4 断言 'LIVE '、'mock' 被拒，这里同向（trim 后仍不是 live/sandbox）；
// F4-6 允许 precondition_failed/invalid_input 两种码，这里收紧为 precondition_failed，二者不冲突。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import * as envRelease from '../src/env-and-release.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const ENV_JSON = resolve(REPO_ROOT, 'infra/environments/environments.json')

type Env = Record<string, string | undefined>
type ProblemFn = (env: { NODE_ENV?: string; APP_PROFILE?: string }) => string | null
type GuardFn = (input: { config: unknown; envKey: string; runtimeEnv: Readonly<Env> }) => { key: string }

function problemFn(): ProblemFn {
  const fn = (envRelease as Record<string, unknown>).productionProfileProblem
  expect(typeof fn, '@platform/migration-auditor/env-and-release 缺少导出 productionProfileProblem').toBe('function')
  return fn as ProblemFn
}

function guard(): GuardFn {
  const fn = (envRelease as Record<string, unknown>).assertBootEnvironmentFromConfig
  expect(typeof fn, '缺少导出 assertBootEnvironmentFromConfig').toBe('function')
  return fn as GuardFn
}

function realMatrix(): Record<string, unknown> & { environments: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(ENV_JSON, 'utf8'))
}

function expectCode(fn: () => unknown, code: string): AppError {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, `应抛 AppError(${code})，实际放行`).toBeDefined()
  expect(caught, `应为 AppError，实际为 ${String(caught)}`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

describe('FIX-M-J4-BOOT-B 第 1 条：共用 productionProfileProblem', () => {
  it('BB1-1 包入口 @platform/migration-auditor 也能拿到同一个函数', async () => {
    const fn = problemFn()
    const idx = (await import('../src/index.ts')) as Record<string, unknown>
    expect(idx.productionProfileProblem).toBe(fn)
  })

  it.each<[string, string | undefined]>([
    ['未设', undefined],
    ['空串', ''],
    ['只有空格', '   '],
    ['制表与换行', '\t\n'],
  ])('BB1-2 NODE_ENV=production 且 APP_PROFILE %s：返回提及 APP_PROFILE 的非空字符串', (_l, value) => {
    const env: Env = { NODE_ENV: 'production' }
    if (value !== undefined) env.APP_PROFILE = value
    const p = problemFn()(env)
    expect(typeof p).toBe('string')
    expect((p ?? '').trim().length).toBeGreaterThan(0)
    expect(p).toContain('APP_PROFILE')
  })

  it('BB1-3 APP_PROFILE 键存在但值为 undefined：同样报问题', () => {
    expect(problemFn()({ NODE_ENV: 'production', APP_PROFILE: undefined })).toContain('APP_PROFILE')
  })

  it.each(['local', 'staging', 'production', 'prod', ' production '])('BB1-4 NODE_ENV=production 且 APP_PROFILE=%j：返回 null', (value) => {
    expect(problemFn()({ NODE_ENV: 'production', APP_PROFILE: value })).toBeNull()
  })

  it.each([undefined, 'test', 'development', 'staging', 'Production', ' production', 'production '])(
    'BB1-5 NODE_ENV=%j（不严格等于 production）且 APP_PROFILE 未设或空白：返回 null',
    (nodeEnv) => {
      for (const value of [undefined, '', '  ']) {
        const env: Env = {}
        if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv
        if (value !== undefined) env.APP_PROFILE = value
        expect(problemFn()(env)).toBeNull()
      }
    },
  )

  it('BB1-6 只读传入的 env，不读 process.env', () => {
    const saved = { NODE_ENV: process.env.NODE_ENV, APP_PROFILE: process.env.APP_PROFILE }
    try {
      process.env.NODE_ENV = 'production'
      delete process.env.APP_PROFILE
      expect(problemFn()({ NODE_ENV: 'test' })).toBeNull()
      expect(problemFn()({ NODE_ENV: 'production', APP_PROFILE: 'local' })).toBeNull()
      process.env.NODE_ENV = 'test'
      process.env.APP_PROFILE = 'local'
      expect(problemFn()({ NODE_ENV: 'production' })).toContain('APP_PROFILE')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  it('BB1-7 问题描述不回显传入的其他环境变量值', () => {
    const p = problemFn()({ NODE_ENV: 'production', APP_PROFILE: '   ', BB_MARKER: 'bb1-marker-should-not-leak' } as Env)
    expect(p).not.toContain('bb1-marker-should-not-leak')
  })
})

describe('FIX-M-J4-BOOT-B 第 3 条：ADAPTER_MODE 先 trim 再判', () => {
  it.each([' live', 'live ', ' live ', 'live\n', '\tlive'])('BB3-1 production + ADAPTER_MODE=%j：trim 后为 live，放行', (mode) => {
    expect(guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: mode } }).key).toBe('production')
  })

  it('BB3-2 staging + ADAPTER_MODE=" live "：放行', () => {
    expect(guard()({ config: ENV_JSON, envKey: 'staging', runtimeEnv: { ADAPTER_MODE: ' live ' } }).key).toBe('staging')
  })

  it.each(['', '   ', '\t\n'])('BB3-3 local / preview + ADAPTER_MODE=%j：trim 后为空按未设，放行', (mode) => {
    expect(guard()({ config: ENV_JSON, envKey: 'local', runtimeEnv: { ADAPTER_MODE: mode } }).key).toBe('local')
    expect(guard()({ config: ENV_JSON, envKey: 'preview', runtimeEnv: { ADAPTER_MODE: mode } }).key).toBe('preview')
  })

  it('BB3-4 local + ADAPTER_MODE=" sandbox "：放行', () => {
    expect(guard()({ config: ENV_JSON, envKey: 'local', runtimeEnv: { ADAPTER_MODE: ' sandbox ' } }).key).toBe('local')
  })

  it.each(['', '   ', '\n'])('BB3-5 production / staging + ADAPTER_MODE=%j：按未设处理，失败关闭 precondition_failed', (mode) => {
    expectCode(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: mode } }), 'precondition_failed')
    expectCode(() => guard()({ config: ENV_JSON, envKey: 'staging', runtimeEnv: { ADAPTER_MODE: mode } }), 'precondition_failed')
  })

  it.each([' sandbox ', ' LIVE ', 'Live', 'li ve', 'live-ish', 'mock'])(
    'BB3-6 production + ADAPTER_MODE=%j：trim 后仍不是 live，失败关闭 precondition_failed',
    (mode) => {
      expectCode(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: { ADAPTER_MODE: mode } }), 'precondition_failed')
    },
  )

  it('BB3-7 未设 ADAPTER_MODE 时 production 仍失败关闭（回归）', () => {
    expectCode(() => guard()({ config: ENV_JSON, envKey: 'production', runtimeEnv: {} }), 'precondition_failed')
  })
})

describe('FIX-M-J4-BOOT-B 第 4 条：配置形状被篡改时抛 precondition_failed', () => {
  const cases: Array<[string, () => unknown, string]> = [
    [
      'production 允许沙盒',
      () => {
        const m = realMatrix()
        m.environments = m.environments.map((e) => (e.key === 'production' ? { ...e, allowSandboxAdapters: true } : e))
        return m
      },
      'production',
    ],
    [
      'staging 允许沙盒',
      () => {
        const m = realMatrix()
        m.environments = m.environments.map((e) => (e.key === 'staging' ? { ...e, allowSandboxAdapters: true } : e))
        return m
      },
      'staging',
    ],
    [
      'dataPolicy 未知',
      () => {
        const m = realMatrix()
        m.environments = m.environments.map((e) => (e.key === 'staging' ? { ...e, dataPolicy: 'REAL_OK' } : e))
        return m
      },
      'staging',
    ],
    [
      '缺 canaryPolicy',
      () => {
        const m = realMatrix()
        delete m.canaryPolicy
        return m
      },
      'production',
    ],
    [
      'stagesPercent 为空',
      () => {
        const m = realMatrix()
        m.canaryPolicy = { ...(m.canaryPolicy as object), stagesPercent: [] }
        return m
      },
      'production',
    ],
    [
      '缺 environments',
      () => {
        const m = realMatrix() as Record<string, unknown>
        delete m.environments
        return m
      },
      'production',
    ],
    [
      '环境键重复',
      () => {
        const m = realMatrix()
        m.environments = [...m.environments, { ...m.environments[0] }]
        return m
      },
      'production',
    ],
    [
      'allowSandboxAdapters 缺失',
      () => {
        const m = realMatrix()
        m.environments = m.environments.map((e) => {
          if (e.key !== 'production') return e
          const { allowSandboxAdapters: _drop, ...rest } = e
          return rest
        })
        return m
      },
      'production',
    ],
    ['配置为 null', () => null, 'production'],
    ['配置为数字', () => 42, 'production'],
  ]

  it.each(cases)('BB4-1 %s：AppError(precondition_failed)，不是 invalid_input', (_l, make, envKey) => {
    const cfg = make()
    for (const mode of ['live', 'sandbox']) {
      expectCode(() => guard()({ config: cfg, envKey, runtimeEnv: { ADAPTER_MODE: mode } }), 'precondition_failed')
    }
  })

  it('BB4-2 未篡改的真实配置对象（已解析）照常放行（回归）', () => {
    expect(guard()({ config: realMatrix(), envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } }).key).toBe('production')
    expect(guard()({ config: realMatrix(), envKey: 'local', runtimeEnv: {} }).key).toBe('local')
  })

  it('BB4-3 配置文件不存在仍为 precondition_failed（回归）', () => {
    expectCode(
      () => guard()({ config: resolve(REPO_ROOT, 'infra/environments/__missing__.json'), envKey: 'production', runtimeEnv: { ADAPTER_MODE: 'live' } }),
      'precondition_failed',
    )
  })
})
