// FU-FRZ-06-SEEDS 独立验收测试 · B 节 webhooks-and-channels（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-frz-06-seeds-spec.md。渠道回调验签键改用
// resolvePackageSigningKey(hmacKeyMaterial, 本地种子)：local 无密钥仍可用，staging 无密钥/公开种子/短密钥失败关闭，
// 用公开种子伪造的回调签名在 staging 被拒。

import { createHmac, randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink } from '@platform/core'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWebhooksAndChannelsHub, type WebhooksAndChannelsHub } from '../src/index.ts'

const CHANNEL_SEED = ['local', 'channel', 'seed'].join('-')
const DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const TENANT_A = 'tenant-seeds-alpha'
const TENANT_B = 'tenant-seeds-beta'

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'PLATFORM_SIGNING_SECRET', 'ADAPTER_MODE'] as const
let envSnap: Record<string, string | undefined> = {}
beforeEach(() => {
  envSnap = {}
  for (const k of ENV_KEYS) envSnap[k] = Object.hasOwn(process.env, k) ? process.env[k] : undefined
})
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envSnap[k] === undefined) delete process.env[k]
    else process.env[k] = envSnap[k]
  }
})

function useLocal(): void {
  delete process.env.APP_PROFILE
  delete process.env.PLATFORM_SIGNING_SECRET
  process.env.NODE_ENV = 'test'
}
function useStaging(): void {
  process.env.APP_PROFILE = 'staging'
  delete process.env.PLATFORM_SIGNING_SECRET
}

function createHub(hmacKeyMaterial: string | undefined): WebhooksAndChannelsHub {
  // 邮件适配器显式用 local 档位创建，只让被测包自身的签名键受 process.env 档位影响
  const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(16).toString('hex') })
  const audit: AuditSink & { entries: AuditEntry[] } = {
    entries: [],
    async record(entry: AuditEntry) {
      this.entries.push(entry)
    },
  }
  let tick = Date.parse('2026-12-03T08:00:00.000Z')
  return createWebhooksAndChannelsHub({
    mailAdapter: suite.mail,
    audit,
    ...(hmacKeyMaterial !== undefined ? { hmacKeyMaterial } : {}),
    now: () => {
      tick += 1000
      return new Date(tick)
    },
  })
}

function bounceBody(eventId: string, tenantId = TENANT_A, email = 'buyer@seeds.example'): string {
  return JSON.stringify({ eventId, tenantId, recipientEmail: email, feedbackKind: 'HARD_BOUNCE' })
}

function forge(key: string, rawBody: string): string {
  return createHmac('sha256', key).update(rawBody, 'utf8').digest('hex')
}

async function expectCode(fn: () => unknown, code: AppError['code']): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught, `应抛 AppError(${code})`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
}

/** 创建 hub 或签名任一步抛 precondition_failed 即视为失败关闭 */
async function expectFailClosed(hmacKeyMaterial: string | undefined): Promise<void> {
  await expectCode(() => createHub(hmacKeyMaterial).signWebhookBody(bounceBody('evt-fail')), 'precondition_failed')
}

describe('B webhooks-and-channels：local 档位行为不变', () => {
  it('未设 APP_PROFILE、不传 hmacKeyMaterial：同一实例签名的回调能通过验签并入账', async () => {
    useLocal()
    const hub = createHub(undefined)
    const body = bounceBody('evt-local-1')
    const res = await hub.ingestMailFeedbackWebhook({ rawBody: body, signature: hub.signWebhookBody(body) })
    expect(res.deduplicated).toBe(false)
    expect(res.suppressionAdded).toBe(true)
    expect(hub.isRecipientSuppressed(TENANT_A, 'buyer@seeds.example')).toBe(true)
  })

  it('local 无密钥时签名键仍是原来的本地种子（逐字一致）', () => {
    useLocal()
    const body = bounceBody('evt-local-2')
    expect(createHub(undefined).signWebhookBody(body)).toBe(forge(CHANNEL_SEED, body))
  })

  it('local 传短密钥仍可用', async () => {
    useLocal()
    const hub = createHub('short')
    const body = bounceBody('evt-local-3')
    await expect(hub.ingestMailFeedbackWebhook({ rawBody: body, signature: hub.signWebhookBody(body) })).resolves.toMatchObject({ deduplicated: false })
  })
})

describe('B webhooks-and-channels：staging 档位失败关闭', () => {
  it('不传 hmacKeyMaterial 抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed(undefined)
  })

  it('hmacKeyMaterial 为空白抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed('  ')
  })

  it('hmacKeyMaterial 为公开种子（本包种子、开发种子、大小写/空白变体）抛 precondition_failed', async () => {
    useStaging()
    for (const seed of [CHANNEL_SEED, DEV_SEED, `  ${CHANNEL_SEED.toUpperCase()}  `, ['local', 'trade', 'hmac', 'seed'].join('-')]) {
      await expectFailClosed(seed)
    }
  })

  it('hmacKeyMaterial 短于 16 字符抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed('0123456789abcde')
  })

  it('production 档位与未设档位但 NODE_ENV=production 同样失败关闭', async () => {
    process.env.APP_PROFILE = 'production'
    await expectFailClosed(undefined)
    await expectFailClosed(CHANNEL_SEED)
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    await expectFailClosed(undefined)
  })
})

describe('B webhooks-and-channels：staging 档位合法密钥可用', () => {
  it('16 字符以上密钥：合法签名回调入账；公开种子伪造的签名抛 unauthenticated 且不入账', async () => {
    useStaging()
    const hub = createHub(randomBytes(24).toString('hex'))
    const forgedBody = bounceBody('evt-forged', TENANT_A, 'victim@seeds.example')
    await expectCode(() => hub.ingestMailFeedbackWebhook({ rawBody: forgedBody, signature: forge(CHANNEL_SEED, forgedBody) }), 'unauthenticated')
    await expectCode(() => hub.ingestMailFeedbackWebhook({ rawBody: forgedBody, signature: forge(DEV_SEED, forgedBody) }), 'unauthenticated')
    expect(hub.isRecipientSuppressed(TENANT_A, 'victim@seeds.example')).toBe(false)

    const body = bounceBody('evt-ok')
    const res = await hub.ingestMailFeedbackWebhook({ rawBody: body, signature: hub.signWebhookBody(body) })
    expect(res).toMatchObject({ deduplicated: false, suppressionAdded: true })
  })

  it('合法签名回调重放 5 次只生效一次，且不串到其他租户', async () => {
    useStaging()
    const hub = createHub(randomBytes(24).toString('hex'))
    const body = bounceBody('evt-replay', TENANT_A, 'replay@seeds.example')
    const signature = hub.signWebhookBody(body)
    const results = []
    for (let i = 0; i < 5; i += 1) results.push(await hub.ingestMailFeedbackWebhook({ rawBody: body, signature }))
    expect(results.filter((r) => r.deduplicated === false)).toHaveLength(1)
    expect(results.filter((r) => r.suppressionAdded === true)).toHaveLength(1)
    expect(hub.listSuppressionRecords(TENANT_A)).toHaveLength(1)
    expect(hub.listSuppressionRecords(TENANT_B)).toHaveLength(0)
    expect(hub.isRecipientSuppressed(TENANT_B, 'replay@seeds.example')).toBe(false)
  })

  it('不同实例使用不同密钥时互不接受对方签名', async () => {
    useStaging()
    const hubA = createHub(randomBytes(24).toString('hex'))
    const hubB = createHub(randomBytes(24).toString('hex'))
    const body = bounceBody('evt-cross')
    await expectCode(() => hubB.ingestMailFeedbackWebhook({ rawBody: body, signature: hubA.signWebhookBody(body) }), 'unauthenticated')
  })

  it('恰好 16 字符的密钥可用', async () => {
    useStaging()
    const hub = createHub('0123456789abcdef')
    const body = bounceBody('evt-16')
    await expect(hub.ingestMailFeedbackWebhook({ rawBody: body, signature: hub.signWebhookBody(body) })).resolves.toMatchObject({ deduplicated: false })
  })
})
