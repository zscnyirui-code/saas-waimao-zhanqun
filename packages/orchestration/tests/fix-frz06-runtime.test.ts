// FIX-FRZ-06 第二轮独立验收测试（J2-03，由非实现方编写）：后端运行时不再写死本机档位。
// 目标行为：createPlatformBackendRuntime 按 APP_PROFILE 选档位，签名密钥取自 PLATFORM_SIGNING_SECRET；
// staging 缺密钥、production 一律抛 precondition_failed；未设置时仍为 local。

import { createHmac, randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

const ENV_KEYS = ['APP_PROFILE', 'PLATFORM_SIGNING_SECRET'] as const
let saved: Record<string, string | undefined> = {}

beforeEach(() => {
  saved = {}
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = saved[k]
    }
  }
})

function newSecret(): string {
  return randomBytes(32).toString('hex')
}

function expectPreconditionFailed(action: () => unknown): void {
  let caught: unknown
  try {
    action()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

describe('FIX-FRZ-06 R2-B 后端运行时档位与签名密钥', () => {
  it('未设置 APP_PROFILE 时仍为 local 档位，本机开发验证码照常返回', async () => {
    const runtime = createPlatformBackendRuntime()
    expect(runtime.adapters.profile).toBe('local')
    const otp = await runtime.tenancy.requestLoginOtp({ email: 'r2b-local@example.test', ip: '203.0.113.10' })
    expect(otp.codeForLocalDevOnly).toMatch(/^\d{6}$/)
  })

  it('APP_PROFILE=staging 且没有 PLATFORM_SIGNING_SECRET：抛 precondition_failed', () => {
    process.env.APP_PROFILE = 'staging'
    expectPreconditionFailed(() => createPlatformBackendRuntime())
  })

  it('APP_PROFILE=staging 且 PLATFORM_SIGNING_SECRET 只有空白：抛 precondition_failed', () => {
    process.env.APP_PROFILE = 'staging'
    process.env.PLATFORM_SIGNING_SECRET = '   '
    expectPreconditionFailed(() => createPlatformBackendRuntime())
  })

  it('APP_PROFILE=production：无论有没有签名密钥都抛 precondition_failed（当前套件含沙盒实现）', () => {
    process.env.APP_PROFILE = 'production'
    expectPreconditionFailed(() => createPlatformBackendRuntime())
    process.env.PLATFORM_SIGNING_SECRET = newSecret()
    expectPreconditionFailed(() => createPlatformBackendRuntime())
  })

  it('APP_PROFILE=staging 且提供密钥：运行时为 staging 档位，回调签名用的就是该密钥，且不下发本机验证码', async () => {
    const secret = newSecret()
    process.env.APP_PROFILE = 'staging'
    process.env.PLATFORM_SIGNING_SECRET = secret
    const runtime = createPlatformBackendRuntime()
    expect(runtime.adapters.profile).toBe('staging')

    const body = JSON.stringify({ eventId: 'ev-r2b', tenantId: 'tenant-r2b', requestId: 'req-r2b', status: 'FAILED' })
    expect(runtime.adapters.payment.signWebhookPayload(body)).toBe(createHmac('sha256', secret).update(body).digest('hex'))

    const otp = await runtime.tenancy.requestLoginOtp({ email: 'r2b-staging@example.test', ip: '203.0.113.10' })
    expect(typeof otp.challengeId).toBe('string')
    expect(otp.codeForLocalDevOnly).toBeUndefined()
  })

  it('staging 运行时拒绝用本机默认键签出的回调（forbidden），也拒绝另一密钥签出的回调', async () => {
    const localRuntime = createPlatformBackendRuntime()
    const otherSecret = newSecret()
    process.env.APP_PROFILE = 'staging'
    process.env.PLATFORM_SIGNING_SECRET = newSecret()
    const stagingRuntime = createPlatformBackendRuntime()

    const rawBody = JSON.stringify({ eventId: 'ev-r2b-forge', tenantId: 'tenant-r2b', requestId: 'req-r2b', status: 'SUCCEEDED' })
    const forgedSignatures = [localRuntime.adapters.payment.signWebhookPayload(rawBody), createHmac('sha256', otherSecret).update(rawBody).digest('hex')]
    for (const signature of forgedSignatures) {
      let caught: unknown
      try {
        await stagingRuntime.adapters.payment.handleWebhook({ rawBody, signature })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('forbidden')
    }
  })
})
