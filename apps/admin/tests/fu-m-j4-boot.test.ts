// FU-M-J4-BOOT 验收（独立测试作者，J2-03）：apps/admin 启动时接入环境启动守卫，失败关闭。
//
// 接口约定（实现须按此提供）：
//   apps/admin/src/server/boot-guard.ts
//     export function assertAppBootEnvironment(env: Readonly<Record<string, string | undefined>>): { key: string }
//     - 环境名只取 APP_PROFILE（未设置或空串 → 'local'；忽略 APP_ENV）；未知环境名失败关闭；
//     - staging / production 必须 ADAPTER_MODE=live（缺失、'sandbox'、未知取值均失败关闭）；local / preview 允许沙盒；
//     - 规格来自仓库 infra/environments/environments.json（不得硬编码副本）；
//     - 失败抛 @platform/core 的 AppError，code = 'precondition_failed'。
//   apps/admin/src/instrumentation.ts
//     export async function register(): Promise<void>
//     - NEXT_RUNTIME 为 'nodejs' 或未设置时，以 process.env 调用守卫并让错误向外传播（Promise 被拒）；
//     - NEXT_RUNTIME === 'edge' 时什么都不做。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

const APP_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const REPO_ROOT = resolve(APP_ROOT, '../..')
const ENV_JSON = resolve(REPO_ROOT, 'infra/environments/environments.json')

type Env = Record<string, string | undefined>
type Guard = (env: Readonly<Env>) => { key: string } & Record<string, unknown>

async function loadGuard(): Promise<Guard> {
  const mod = (await import('../src/server/boot-guard')) as Record<string, unknown>
  expect(typeof mod.assertAppBootEnvironment, '缺少导出 assertAppBootEnvironment').toBe('function')
  return mod.assertAppBootEnvironment as Guard
}

async function loadRegister(): Promise<() => Promise<void>> {
  const mod = (await import('../src/instrumentation')) as Record<string, unknown>
  expect(typeof mod.register, '缺少导出 register').toBe('function')
  return mod.register as () => Promise<void>
}

function expectPreconditionFailed(fn: () => unknown): void {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, '应抛错（失败关闭）却放行了').toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

async function expectRejectsPrecondition(p: Promise<unknown>): Promise<void> {
  let caught: unknown
  try {
    await p
  } catch (e) {
    caught = e
  }
  expect(caught, 'register() 应被拒绝却正常完成').toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

function stubBootEnv(env: { APP_PROFILE?: string; ADAPTER_MODE?: string; APP_ENV?: string; NEXT_RUNTIME?: string }): void {
  vi.stubEnv('APP_PROFILE', env.APP_PROFILE)
  vi.stubEnv('ADAPTER_MODE', env.ADAPTER_MODE)
  vi.stubEnv('APP_ENV', env.APP_ENV)
  vi.stubEnv('NEXT_RUNTIME', env.NEXT_RUNTIME)
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('FU-M-J4-BOOT apps/admin 启动守卫 assertAppBootEnvironment', () => {
  describe('放行', () => {
    it('B1 APP_PROFILE 未设置 → local，放行', async () => {
      const guard = await loadGuard()
      expect(guard({}).key).toBe('local')
      expect(guard({ ADAPTER_MODE: 'sandbox' }).key).toBe('local')
    })

    it('B2 APP_PROFILE 为空串 → local，放行', async () => {
      const guard = await loadGuard()
      expect(guard({ APP_PROFILE: '' }).key).toBe('local')
      expect(guard({ APP_PROFILE: '', ADAPTER_MODE: 'sandbox' }).key).toBe('local')
    })

    it('B3 APP_PROFILE=local（缺省或 sandbox）放行', async () => {
      const guard = await loadGuard()
      expect(guard({ APP_PROFILE: 'local' }).key).toBe('local')
      expect(guard({ APP_PROFILE: 'local', ADAPTER_MODE: 'sandbox' }).key).toBe('local')
    })

    it('B4 preview + ADAPTER_MODE=sandbox 放行', async () => {
      const guard = await loadGuard()
      expect(guard({ APP_PROFILE: 'preview', ADAPTER_MODE: 'sandbox' }).key).toBe('preview')
    })

    it('B5 production + ADAPTER_MODE=live 放行，返回规格与 environments.json 一致（不是硬编码副本）', async () => {
      const guard = await loadGuard()
      const spec = guard({ APP_PROFILE: 'production', ADAPTER_MODE: 'live' })
      expect(spec.key).toBe('production')
      const matrix = JSON.parse(readFileSync(ENV_JSON, 'utf8')) as { environments: Array<Record<string, unknown>> }
      const prod = matrix.environments.find((e) => e.key === 'production')
      expect(prod).toBeDefined()
      expect(spec.allowSandboxAdapters).toBe(false)
      expect(spec.allowSandboxAdapters).toBe(prod?.allowSandboxAdapters)
      expect(spec.dataPolicy).toBe('REAL_TENANT_ISOLATED')
      expect(spec.dataPolicy).toBe(prod?.dataPolicy)
    })

    it('B6 staging + ADAPTER_MODE=live 放行', async () => {
      const guard = await loadGuard()
      expect(guard({ APP_PROFILE: 'staging', ADAPTER_MODE: 'live' }).key).toBe('staging')
    })
  })

  describe('失败关闭（precondition_failed）', () => {
    it('R1 production 缺少 ADAPTER_MODE', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'production' }))
    })

    it('R2 production + ADAPTER_MODE=sandbox', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox' }))
    })

    it('R3 staging 缺少 ADAPTER_MODE', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'staging' }))
    })

    it('R4 staging + ADAPTER_MODE=sandbox', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'staging', ADAPTER_MODE: 'sandbox' }))
    })

    it('R5 production + ADAPTER_MODE=LIVE（大小写变体不被认可）', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'production', ADAPTER_MODE: 'LIVE' }))
    })

    it('R6 未知 APP_PROFILE：prod、Production 被拒（即使 ADAPTER_MODE=live）', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'prod', ADAPTER_MODE: 'live' }))
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'Production', ADAPTER_MODE: 'live' }))
    })

    it('R7 APP_ENV=local 不能覆盖 APP_PROFILE=production（环境名只取 APP_PROFILE）', async () => {
      const guard = await loadGuard()
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'production', APP_ENV: 'local' }))
      expectPreconditionFailed(() => guard({ APP_PROFILE: 'production', APP_ENV: 'local', ADAPTER_MODE: 'sandbox' }))
    })

    it('R8 APP_ENV=production 不影响 APP_PROFILE 未设置时的 local 判定', async () => {
      const guard = await loadGuard()
      expect(guard({ APP_ENV: 'production', ADAPTER_MODE: 'sandbox' }).key).toBe('local')
    })
  })
})

describe('FU-M-J4-BOOT apps/admin instrumentation.register()', () => {
  it('I1 NEXT_RUNTIME=nodejs + production 缺 live → register() 被拒（precondition_failed）', async () => {
    const register = await loadRegister()
    stubBootEnv({ APP_PROFILE: 'production', ADAPTER_MODE: undefined, NEXT_RUNTIME: 'nodejs' })
    await expectRejectsPrecondition(register())
    stubBootEnv({ APP_PROFILE: 'production', ADAPTER_MODE: 'sandbox', NEXT_RUNTIME: 'nodejs' })
    await expectRejectsPrecondition(register())
  })

  it('I2 NEXT_RUNTIME 未设置 + production 缺 live → register() 同样被拒', async () => {
    const register = await loadRegister()
    stubBootEnv({ APP_PROFILE: 'production', ADAPTER_MODE: undefined, NEXT_RUNTIME: undefined })
    await expectRejectsPrecondition(register())
  })

  it('I3 local（nodejs）→ register() 正常完成', async () => {
    const register = await loadRegister()
    stubBootEnv({ APP_PROFILE: 'local', ADAPTER_MODE: 'sandbox', NEXT_RUNTIME: 'nodejs' })
    await expect(register()).resolves.toBeUndefined()
    stubBootEnv({ APP_PROFILE: undefined, ADAPTER_MODE: undefined, NEXT_RUNTIME: undefined })
    await expect(register()).resolves.toBeUndefined()
  })

  it('I4 production + live（nodejs）→ register() 正常完成', async () => {
    const register = await loadRegister()
    stubBootEnv({ APP_PROFILE: 'production', ADAPTER_MODE: 'live', NEXT_RUNTIME: 'nodejs' })
    await expect(register()).resolves.toBeUndefined()
  })

  it('I5 NEXT_RUNTIME=edge 时为空操作：即使 production 缺 live 也不抛', async () => {
    const register = await loadRegister()
    stubBootEnv({ APP_PROFILE: 'production', ADAPTER_MODE: undefined, NEXT_RUNTIME: 'edge' })
    await expect(register()).resolves.toBeUndefined()
  })

  it('I6 instrumentation.ts 源码确实引用 assertAppBootEnvironment', () => {
    const src = readFileSync(resolve(APP_ROOT, 'src/instrumentation.ts'), 'utf8')
    expect(src).toMatch(/assertAppBootEnvironment/)
    expect(src).toMatch(/export\s+async\s+function\s+register\s*\(/)
  })
})
