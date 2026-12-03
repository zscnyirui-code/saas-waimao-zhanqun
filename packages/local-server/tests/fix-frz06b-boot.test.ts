// FIX-FRZ-06-B 独立验收测试（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fix-frz-06-b-spec.md §A；来源：docs/engineering/reviews/FIX-FRZ-06-cross-review.md 的 M1。
// local-server 集群启动守卫：未设或空白 APP_PROFILE 且 NODE_ENV=production 时失败关闭（precondition_failed），否则按 local 启动。

import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const ENV_KEYS = ['APP_PROFILE', 'APP_ENV', 'NODE_ENV', 'ADAPTER_MODE', 'PLATFORM_SIGNING_SECRET'] as const

function snapshotEnv(): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {}
  for (const k of ENV_KEYS) {
    snap[k] = Object.hasOwn(process.env, k) ? process.env[k] : undefined
  }
  return snap
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = snap[k]
    }
  }
}

function bootError(): unknown {
  try {
    createLocalPlatformCluster({ now: () => new Date('2026-12-03T00:00:00.000Z') })
  } catch (err) {
    return err
  }
  return undefined
}

function expectBootFailsClosed(): void {
  const err = bootError()
  expect(err, '集群在未设 APP_PROFILE 的生产构建下启动成功（M1 未修）').toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe('precondition_failed')
  expect((err as AppError).message).toContain('APP_PROFILE')
}

function expectBootSucceeds(): void {
  const err = bootError()
  expect(err, `集群本应启动成功，实际抛出：${String((err as Error | undefined)?.message)}`).toBeUndefined()
}

describe('FIX-FRZ-06-B A · local-server 集群启动守卫在未设档位的生产构建下失败关闭', () => {
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    saved = snapshotEnv()
    delete process.env.APP_PROFILE
    delete process.env.APP_ENV
    delete process.env.ADAPTER_MODE
    delete process.env.PLATFORM_SIGNING_SECRET
  })
  afterEach(() => {
    restoreEnv(saved)
  })

  it('NODE_ENV=production、未设 APP_PROFILE：启动抛 precondition_failed，信息提到 APP_PROFILE', () => {
    process.env.NODE_ENV = 'production'
    expectBootFailsClosed()
  })

  it('NODE_ENV=production、APP_PROFILE 为空串或只有空白：启动抛 precondition_failed', () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_PROFILE = ''
    expectBootFailsClosed()
    process.env.APP_PROFILE = '   '
    expectBootFailsClosed()
  })

  it('NODE_ENV=" production "（需 trim）、未设 APP_PROFILE：启动抛 precondition_failed', () => {
    process.env.NODE_ENV = ' production '
    expectBootFailsClosed()
  })

  it('NODE_ENV=production、未设 APP_PROFILE，即使设了 ADAPTER_MODE=live 也不能放行（档位缺失本身就失败关闭）', () => {
    process.env.NODE_ENV = 'production'
    process.env.ADAPTER_MODE = 'live'
    expectBootFailsClosed()
  })

  it('NODE_ENV=production、未设 APP_PROFILE，APP_ENV=local 不能替代 APP_PROFILE', () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_ENV = 'local'
    expectBootFailsClosed()
  })

  it('反例：NODE_ENV=test、未设 APP_PROFILE 时按 local 正常启动', () => {
    process.env.NODE_ENV = 'test'
    expectBootSucceeds()
  })

  it('反例：NODE_ENV 未设置或为 development、APP_PROFILE 空白时按 local 正常启动', () => {
    delete process.env.NODE_ENV
    expectBootSucceeds()
    process.env.NODE_ENV = 'development'
    process.env.APP_PROFILE = '  '
    expectBootSucceeds()
  })

  it('显式 APP_PROFILE=local 在 NODE_ENV=test 下照旧启动', () => {
    process.env.NODE_ENV = 'test'
    process.env.APP_PROFILE = 'local'
    expectBootSucceeds()
  })

  it('显式 APP_PROFILE=staging 且未设 ADAPTER_MODE=live：照旧失败关闭（precondition_failed）', () => {
    process.env.NODE_ENV = 'test'
    process.env.APP_PROFILE = 'staging'
    const err = bootError()
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('precondition_failed')
  })
})
