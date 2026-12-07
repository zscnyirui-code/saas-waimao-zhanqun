// FIX-FRZ-09 验收（FRZ-09 交叉评审 H1）：生产构建漏设 APP_PROFILE 时，服务必须拒绝启动（失败即关闭）。
// isLocalProfile()/isLoginAvailable() 口径不变（锁定测试 frz09-login-actions 依赖 NODE_ENV=production+未设时可登录），
// 改由启动闸门兜底：profile.ts 的 productionProfileProblem(env) 给出问题描述，instrumentation.ts 的 register() 在启动时据此拒绝。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type ProfileModule = typeof import('../src/server/profile.ts')
type InstrumentationModule = typeof import('../src/instrumentation.ts')

async function loadProfile(): Promise<ProfileModule> {
  vi.resetModules()
  return import('../src/server/profile.ts')
}

/**
 * 先设好环境再加载；profile 传 undefined 表示未设。
 * register() 先做本文件验收的生产档位检查，再走 main 上的 FU-M-J4-BOOT 启动守卫（staging/production 要 ADAPTER_MODE=live，
 * NEXT_RUNTIME 非 nodejs 时跳过守卫）。这里默认 NEXT_RUNTIME=nodejs、ADAPTER_MODE 未设，需要时由用例覆盖。
 */
async function loadInstrumentation(
  nodeEnv: string,
  profile?: string,
  extra: Record<string, string | undefined> = {},
): Promise<InstrumentationModule> {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', nodeEnv)
  vi.stubEnv('APP_PROFILE', profile)
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('ADAPTER_MODE', undefined)
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v)
  return import('../src/instrumentation.ts')
}

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.doUnmock('@platform/db')
})

const BLANK: Array<[string, string | undefined]> = [
  ['未设', undefined],
  ['空串', ''],
  ['只有空格', '   '],
  ['制表与换行', '\t\n'],
]

describe('FIX-FRZ-09 productionProfileProblem(env)', () => {
  it.each(BLANK)('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE %s：返回提及 APP_PROFILE 的非空字符串', async (_label, value) => {
    const { productionProfileProblem } = await loadProfile()
    const env: Record<string, string | undefined> = { NODE_ENV: 'production' }
    if (value !== undefined) env.APP_PROFILE = value
    const problem = productionProfileProblem(env)
    expect(typeof problem).toBe('string')
    expect((problem ?? '').trim().length).toBeGreaterThan(0)
    expect(problem).toContain('APP_PROFILE')
  })

  it('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE 键存在但值为 undefined：同样报问题', async () => {
    const { productionProfileProblem } = await loadProfile()
    expect(productionProfileProblem({ NODE_ENV: 'production', APP_PROFILE: undefined })).toContain('APP_PROFILE')
  })

  it.each(['local', 'staging', 'production', 'prod'])('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE=%j：返回 null', async (value) => {
    const { productionProfileProblem } = await loadProfile()
    expect(productionProfileProblem({ NODE_ENV: 'production', APP_PROFILE: value })).toBeNull()
  })

  it.each(['test', 'development', undefined])('FIX-FRZ-09 NODE_ENV=%j 且 APP_PROFILE 未设或空白：返回 null', async (nodeEnv) => {
    const { productionProfileProblem } = await loadProfile()
    for (const value of [undefined, '', '   ']) {
      const env: Record<string, string | undefined> = {}
      if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv
      if (value !== undefined) env.APP_PROFILE = value
      expect(productionProfileProblem(env)).toBeNull()
    }
  })

  it('FIX-FRZ-09 只看传入的 env，不读 process.env', async () => {
    const { productionProfileProblem } = await loadProfile()
    // process.env 是“生产+未设”，但传入的 env 合法
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', undefined)
    expect(productionProfileProblem({ NODE_ENV: 'production', APP_PROFILE: 'local' })).toBeNull()
    expect(productionProfileProblem({ NODE_ENV: 'test' })).toBeNull()
    // 反过来：process.env 合法，但传入的 env 是“生产+未设”
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('APP_PROFILE', 'local')
    expect(productionProfileProblem({ NODE_ENV: 'production' })).toContain('APP_PROFILE')
  })

  it('FIX-FRZ-09 不传参数时按调用时的 process.env 判断（不在加载时缓存）', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('APP_PROFILE', undefined)
    const { productionProfileProblem } = await loadProfile()
    expect(productionProfileProblem()).toBeNull()

    vi.stubEnv('NODE_ENV', 'production')
    expect(productionProfileProblem()).toContain('APP_PROFILE')

    vi.stubEnv('APP_PROFILE', 'local')
    expect(productionProfileProblem()).toBeNull()

    vi.stubEnv('APP_PROFILE', '  ')
    expect(productionProfileProblem()).toContain('APP_PROFILE')
  })
})

describe('FIX-FRZ-09 启动闸门 instrumentation register()', () => {
  it.each(BLANK)('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE %s：register 拒绝启动，错误信息含 APP_PROFILE', async (_label, value) => {
    const inst = await loadInstrumentation('production', value)
    expect(typeof inst.register).toBe('function')
    const err = await inst.register().then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('APP_PROFILE')
  })

  it('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE="local"（不设 ADAPTER_MODE）：register 正常完成', async () => {
    const inst = await loadInstrumentation('production', 'local')
    await expect(inst.register()).resolves.toBeUndefined()
  })

  it.each(['staging', 'production'])('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE=%j、ADAPTER_MODE=live：register 正常完成', async (value) => {
    const inst = await loadInstrumentation('production', value, { ADAPTER_MODE: 'live' })
    await expect(inst.register()).resolves.toBeUndefined()
  })

  it('FIX-FRZ-09 NODE_ENV=production 且 APP_PROFILE 未设、NEXT_RUNTIME=edge：register 仍拒绝（生产档位检查先于运行时跳过）', async () => {
    const inst = await loadInstrumentation('production', undefined, { NEXT_RUNTIME: 'edge' })
    await expect(inst.register()).rejects.toThrow(/APP_PROFILE/)
  })

  it.each(['test', 'development'])('FIX-FRZ-09 NODE_ENV=%s 且 APP_PROFILE 未设：register 正常完成', async (nodeEnv) => {
    const inst = await loadInstrumentation(nodeEnv, undefined)
    await expect(inst.register()).resolves.toBeUndefined()
  })

  it('FIX-FRZ-09 register 在调用时读取环境：加载时合法，调用前改成生产+未设则拒绝', async () => {
    const inst = await loadInstrumentation('development', undefined)
    vi.stubEnv('NODE_ENV', 'production')
    await expect(inst.register()).rejects.toThrow(/APP_PROFILE/)
    vi.stubEnv('APP_PROFILE', 'local')
    await expect(inst.register()).resolves.toBeUndefined()
  })

  it('FIX-FRZ-09 生产档位拒绝路径不碰数据库：@platform/db 一被加载就报错，拒绝信息仍是 APP_PROFILE 问题', async () => {
    // 只断言拒绝路径：生产档位检查在加载启动守卫之前就抛出，不应加载任何数据库模块。
    vi.resetModules()
    vi.doMock('@platform/db', () => {
      throw new Error('instrumentation 不应加载 @platform/db')
    })
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', undefined)
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    vi.stubEnv('ADAPTER_MODE', undefined)
    const inst = await import('../src/instrumentation.ts')
    const err = await inst.register().then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('APP_PROFILE')
    expect((err as Error).message).not.toContain('@platform/db')
  })
})

describe('FIX-FRZ-09 原有登录口径不变', () => {
  it('FIX-FRZ-09 NODE_ENV=test 且 APP_PROFILE 未设：isLoginAvailable 仍为 true', async () => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('APP_PROFILE', undefined)
    const auth = await import('../src/server/auth.ts')
    expect(auth.isLoginAvailable()).toBe(true)
  })
})
