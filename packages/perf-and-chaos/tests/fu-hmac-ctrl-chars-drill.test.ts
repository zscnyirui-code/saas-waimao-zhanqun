// FU-HMAC-CTRL-CHARS 独立验收测试 · 编辑器竞态演练与预览子密钥（由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-hmac-ctrl-chars-spec.md 第 2、3、4 条。
// runEditorLockAndAutosaveRaceDrill：PLATFORM_SIGNING_SECRET 非空白时先按档位校验，
// 再以 deriveSigningKey(secret, 'editor-preview') 作为 previewSecret；为空不传（local 沿用默认键，非 local 失败关闭）。
// 源码里不放真实控制字符，一律用 \u 转义；公开种子用 join 拼接，避免密钥扫描误报。

import { deriveSigningKey } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPlatformChaosAndResilienceSuite } from '../src/index.ts'

const LOCAL_DEV_HMAC_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const EDITOR_PREVIEW_DEFAULT = ['default', 'editor', 'preview', 'hmac', 'key'].join('-')
const STRONG_MASTER = ['Zq8vLm2R', 't5Wx9Kp3', 'Hn6Jc4Ty'].join('')
const RLO_PREFIXED = ['\u202E', STRONG_MASTER].join('')

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'ADAPTER_MODE', 'PLATFORM_SIGNING_SECRET'] as const
let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  delete process.env.NODE_ENV
  delete process.env.ADAPTER_MODE
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
})

function setEnv(profile: string, secret: string | undefined): void {
  process.env.APP_PROFILE = profile
  if (secret === undefined) delete process.env.PLATFORM_SIGNING_SECRET
  else process.env.PLATFORM_SIGNING_SECRET = secret
}

async function expectPreconditionFailedAsync(fn: () => Promise<unknown>): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '应抛出 AppError(precondition_failed)，实际未抛错').toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

function expectPreconditionFailed(fn: () => unknown): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '应抛出 AppError(precondition_failed)，实际未抛错').toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

const noopAudit = { record: async () => {} }

describe('FU-HMAC-CTRL-CHARS · runEditorLockAndAutosaveRaceDrill 按档位取预览子密钥', () => {
  it('staging + 合法主密钥：演练跑完，排他锁唯一、冲突 N-1、零静默覆盖', async () => {
    setEnv('staging', STRONG_MASTER)
    const result = await createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 8 })
    expect(result.concurrentClients).toBe(8)
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(7)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)

  it('staging + 合法主密钥（首尾带空白）：默认 50 并发演练同样跑完', async () => {
    setEnv('staging', `  ${STRONG_MASTER}  `)
    const result = await createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill()
    expect(result.concurrentClients).toBe(50)
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(49)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)

  it('staging 未配主密钥：抛 precondition_failed（失败关闭）', async () => {
    setEnv('staging', undefined)
    await expectPreconditionFailedAsync(() => createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 }))
  }, 30_000)

  it('staging 主密钥只有空白：视同未配，抛 precondition_failed', async () => {
    setEnv('staging', '   ')
    await expectPreconditionFailedAsync(() => createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 }))
  }, 30_000)

  it('staging 主密钥为公开种子 + "\\u0000"：抛 precondition_failed', async () => {
    setEnv('staging', `${LOCAL_DEV_HMAC_SEED}\u0000`)
    await expectPreconditionFailedAsync(() => createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 }))
  }, 30_000)

  it('staging 主密钥含零宽字符：抛 precondition_failed', async () => {
    setEnv('staging', `${STRONG_MASTER.slice(0, 8)}\u200B${STRONG_MASTER.slice(8)}`)
    await expectPreconditionFailedAsync(() => createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 }))
  }, 30_000)

  it('staging 主密钥为弱密钥：抛 precondition_failed', async () => {
    setEnv('staging', 'short-key')
    await expectPreconditionFailedAsync(() => createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 }))
  }, 30_000)

  it('local 不配主密钥：演练照常跑完', async () => {
    setEnv('local', undefined)
    const result = await createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 6 })
    expect(result.concurrentClients).toBe(6)
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(5)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)

  it('local 配主密钥：演练照常跑完', async () => {
    setEnv('local', STRONG_MASTER)
    const result = await createPlatformChaosAndResilienceSuite().runEditorLockAndAutosaveRaceDrill({ concurrentClients: 4 })
    expect(result.lockWinnersCount).toBe(1)
    expect(result.optimisticConflictDetectedCount).toBe(3)
    expect(result.silentOverwritesCount).toBe(0)
  }, 30_000)
})

describe('FU-HMAC-CTRL-CHARS · 编辑器 resolvePreviewSigningKey 非 local 下拒绝控制字符', () => {
  for (const profile of ['staging', 'production'] as const) {
    it(`${profile}：previewSecret 为编辑器公开默认键 + "\\u0000" 被拒`, () => {
      setEnv(profile, undefined)
      expectPreconditionFailed(() => createVisualEditorEngine({ audit: noopAudit, previewSecret: `${EDITOR_PREVIEW_DEFAULT}\u0000` }))
    })

    it(`${profile}：previewSecret 为 local-dev-hmac-seed + "\\u0000" 被拒`, () => {
      setEnv(profile, undefined)
      expectPreconditionFailed(() => createVisualEditorEngine({ audit: noopAudit, previewSecret: `${LOCAL_DEV_HMAC_SEED}\u0000` }))
    })

    it(`${profile}：previewSecret 含 U+202E 方向控制字符被拒`, () => {
      setEnv(profile, undefined)
      expectPreconditionFailed(() => createVisualEditorEngine({ audit: noopAudit, previewSecret: RLO_PREFIXED }))
    })

    it(`${profile}：由合法主密钥派生的 editor-preview 子密钥可创建编辑器`, () => {
      setEnv(profile, undefined)
      const sub = deriveSigningKey(STRONG_MASTER, 'editor-preview')
      expect(() => createVisualEditorEngine({ audit: noopAudit, previewSecret: sub })).not.toThrow()
    })
  }

  it('local：previewSecret 为公开默认键 + "\\u0000" 不抛（local 行为不变）', () => {
    setEnv('local', undefined)
    expect(() => createVisualEditorEngine({ audit: noopAudit, previewSecret: `${EDITOR_PREVIEW_DEFAULT}\u0000` })).not.toThrow()
    expect(() => createVisualEditorEngine({ audit: noopAudit })).not.toThrow()
  })
})
