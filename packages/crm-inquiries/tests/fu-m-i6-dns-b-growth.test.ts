// FU-M-I6-DNS-B-GROWTH 独立验收测试（J2-03，非实现方编写）：CRM 出站 Webhook 投递失败的审计与 deadline 收口。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06；FIX-M-I6-DNS-B 安全审查低级余项。
//
// 规格（实现者照此写）：dispatchCrmWebhookEvent
//   1. 发送器在 deadline 前抛错：dispatch 不抛错，该条不计入 delivered，写审计 action 'crm.webhook.delivery_failed'，
//      metadata.reason 'sender_error'、metadata.host 为主机名；同租户后面的 Webhook 照常解析与投递。
//   2. 发送阶段超过整体 deadline：该条不计入 delivered，写审计 'crm.webhook.delivery_failed'，metadata.reason 'deadline_exceeded'。
//   3. 审计写入本身挂起时，dispatch 仍在 deadline 附近返回。
//   4. 被拦或失败审计里的 metadata.host 写法统一：IPv6 字面量端点一律写不带方括号的形式。
//   5. 审计 metadata 不得含完整 URL、查询串或签名密钥。
//
// 测试不联网：解析器一律注入。合成夹具，零真实商户或买家信息（J2-08）。签名材料运行时拼接，避免密钥扫描误报。
// 超时类用例用 50ms 级 deadline + 永不 resolve 的 promise，并用 2000ms race 兜底，避免挂起。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fu', 'm', 'i6', 'dns', 'b', 'growth', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const PUBLIC_IP_2 = '151.101.1.69'
const PUBLIC_V6 = '2606:4700::1111'
const FAILED_ACTION = 'crm.webhook.delivery_failed'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-fu-dns-b', amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge() {},
    async available() {
      return { availableMicros: 10_000_000, currency: 'USD' }
    },
  }
}

function factsForTenant(): FactReader {
  return {
    async getMany() {
      return new Map()
    },
    async confirmedFor() {
      return []
    },
  }
}

function ctxFor(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: `user-owner-${tenantId}`,
    membershipId: `mem-owner-${tenantId}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-fu-dns-b-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

const material = (tag: string) => ['whsec', 'fudnsb', tag, '737373'].join('-')

interface SentCall {
  readonly url: string
  readonly options: { readonly signal?: AbortSignal } | undefined
}

type Sender = (...args: unknown[]) => Promise<{ status: number }>

function harness(opts: {
  readonly resolveWebhookHostIps?: (host: string) => Promise<readonly string[]>
  readonly sender?: Sender
  readonly auditRecord?: (entry: AuditEntry) => Promise<void>
  readonly extraDeps?: Record<string, unknown>
}) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      entries.push(entry)
      if (opts.auditRecord) await opts.auditRecord(entry)
    },
  }
  const now = () => new Date('2026-12-04T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit: { async record() {} }, walletForTenant, factsForTenant, now })
  const sent: SentCall[] = []
  const inner: Sender = opts.sender ?? (async () => ({ status: 200 }))
  const sender: Sender = (...args) => {
    const [url, , , , options] = args as [string, string, string, unknown, SentCall['options']]
    sent.push({ url, options })
    return inner(...args)
  }
  const resolverCalls: string[] = []
  const resolve = opts.resolveWebhookHostIps ?? (async () => [PUBLIC_IP])
  const deps = {
    crm,
    mail: suite.mail,
    audit,
    walletForTenant,
    factsForTenant,
    signingSecret: SIGNING,
    channelSender: async () => ({ ok: true }),
    outboundWebhookSender: sender,
    resolveWebhookHostIps: (host: string) => {
      resolverCalls.push(host)
      return resolve(host)
    },
    now,
    ...(opts.extraDeps ?? {}),
  }
  const hub = createNotificationsAndCrmProHub(deps as unknown as Parameters<typeof createNotificationsAndCrmProHub>[0])
  return { hub, sent, entries, resolverCalls }
}

/** 在 ms 内看 promise 是否落定；超时返回 settled=false，避免用例挂到 vitest 超时 */
async function within<T>(p: Promise<T>, ms: number): Promise<{ settled: true; value: T } | { settled: false } | { settled: true; error: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ settled: false }>((r) => {
    timer = setTimeout(() => r({ settled: false }), ms)
  })
  try {
    return await Promise.race([p.then((value) => ({ settled: true as const, value })).catch((error) => ({ settled: true as const, error })), timeout])
  } finally {
    clearTimeout(timer)
  }
}

const never = <T>() => new Promise<T>(() => {})
const meta = (e: AuditEntry | undefined) => (e?.metadata ?? {}) as Record<string, unknown>
const byAction = (entries: readonly AuditEntry[], action: string) => entries.filter((e) => e.action === action)
const forHost = (entries: readonly AuditEntry[], action: string, host: string) => byAction(entries, action).filter((e) => meta(e).host === host)

// ------------------------------------------------------------------ 1. 发送器抛错

describe('FU-M-I6-DNS-B-GROWTH · 1 发送器在 deadline 前抛错', () => {
  it('dispatch 不抛错；该条不计 delivered；写一条 delivery_failed（reason=sender_error，host=主机名）；后面的 Webhook 照常解析与投递', async () => {
    const { hub, sent, entries, resolverCalls } = harness({
      sender: async (...args) => {
        if ((args[0] as string).includes('broken.partner.example')) throw new Error('ECONNRESET')
        return { status: 200 }
      },
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    const ctx = ctxFor('tenant-fu-se-a')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://broken.partner.example/hook', secret: material('b') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://healthy.partner.example/hook', secret: material('h') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP_2}/hook`, secret: material('l') })

    const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-se-a', 'inquiry.created', { inquiryId: 'inq-se-a' }), 2000)
    expect(r.settled).toBe(true)
    expect('error' in r ? r.error : undefined, 'dispatch 不应因发送器抛错而抛错').toBeUndefined()
    expect('value' in r ? r.value.delivered : -1).toBe(2)
    expect(resolverCalls).toEqual(['broken.partner.example', 'healthy.partner.example'])
    expect(sent.map((s) => s.url)).toEqual(['https://broken.partner.example/hook', 'https://healthy.partner.example/hook', `https://${PUBLIC_IP_2}/hook`])

    const failed = byAction(entries, FAILED_ACTION)
    expect(failed, '只有出错的那一条写 delivery_failed').toHaveLength(1)
    expect(failed[0]?.tenantId).toBe('tenant-fu-se-a')
    expect(meta(failed[0]).host).toBe('broken.partner.example')
    expect(meta(failed[0]).reason).toBe('sender_error')
    expect(byAction(entries, BLOCKED_ACTION), '发送失败不应记成 delivery_blocked').toHaveLength(0)
  })

  it('发送器同步抛错（不是 rejected promise）也同样收口', async () => {
    const { hub, entries } = harness({
      sender: ((...args: unknown[]) => {
        if ((args[0] as string).includes('sync-throw')) throw new Error('ECONNRESET')
        return Promise.resolve({ status: 200 })
      }) as Sender,
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    const ctx = ctxFor('tenant-fu-se-sync')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://sync-throw.partner.example/hook', secret: material('s') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://next.partner.example/hook', secret: material('n') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-se-sync', 'inquiry.created', { inquiryId: 'inq-se-sync' }), 2000)
    expect('error' in r ? r.error : undefined).toBeUndefined()
    expect('value' in r ? r.value.delivered : -1).toBe(1)
    const failed = forHost(entries, FAILED_ACTION, 'sync-throw.partner.example')
    expect(failed).toHaveLength(1)
    expect(meta(failed[0]).reason).toBe('sender_error')
  })

  it('非 2xx 响应不是 sender_error：不计 delivered，也不写 reason=sender_error', async () => {
    const { hub, entries } = harness({ sender: async () => ({ status: 500 }), extraDeps: { webhookDispatchDeadlineMs: 5000 } })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-se-500'), { endpointUrl: 'https://five.partner.example/hook', secret: material('5') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-fu-se-500', 'inquiry.created', { inquiryId: 'inq-500' })
    expect(res.delivered).toBe(0)
    expect(byAction(entries, FAILED_ACTION).filter((e) => meta(e).reason === 'sender_error')).toHaveLength(0)
  })

  it('跨租户：A 租户发送器抛错，审计只记在 A 名下；B 租户投递与审计不受影响', async () => {
    const { hub, entries } = harness({
      sender: async (...args) => {
        if ((args[0] as string).includes('tenant-a-hook')) throw new Error('ECONNRESET')
        return { status: 200 }
      },
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-x-a'), { endpointUrl: 'https://tenant-a-hook.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-x-b'), { endpointUrl: 'https://tenant-b-hook.partner.example/hook', secret: material('b') })

    const ra = await within(hub.dispatchCrmWebhookEvent('tenant-fu-x-a', 'inquiry.created', { inquiryId: 'inq-x-a' }), 2000)
    expect('error' in ra ? ra.error : undefined).toBeUndefined()
    expect('value' in ra ? ra.value.delivered : -1).toBe(0)
    const rb = await hub.dispatchCrmWebhookEvent('tenant-fu-x-b', 'inquiry.created', { inquiryId: 'inq-x-b' })
    expect(rb.delivered).toBe(1)

    const failed = byAction(entries, FAILED_ACTION)
    expect(failed).toHaveLength(1)
    expect(failed[0]?.tenantId).toBe('tenant-fu-x-a')
    expect(entries.filter((e) => e.tenantId === 'tenant-fu-x-b' && (e.action === FAILED_ACTION || e.action === BLOCKED_ACTION))).toHaveLength(0)
  })

  it('同一事件重放 3 次、每次发送器都抛错：每次 dispatch 只为该端点写 1 条 delivery_failed（共 3 条，不重复不漏记）', async () => {
    const { hub, entries } = harness({
      sender: async () => {
        throw new Error('ECONNRESET')
      },
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-rp'), { endpointUrl: 'https://replay.partner.example/hook', secret: material('r') })
    for (let i = 0; i < 3; i += 1) {
      const before = byAction(entries, FAILED_ACTION).length
      const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-rp', 'inquiry.created', { inquiryId: 'inq-rp' }), 2000)
      expect('error' in r ? r.error : undefined, `第 ${i + 1} 次`).toBeUndefined()
      expect('value' in r ? r.value.delivered : -1, `第 ${i + 1} 次`).toBe(0)
      expect(byAction(entries, FAILED_ACTION).length - before, `第 ${i + 1} 次`).toBe(1)
    }
  })
})

// ------------------------------------------------------------------ 2. 发送阶段超过 deadline

describe('FU-M-I6-DNS-B-GROWTH · 2 发送阶段超过整体 deadline', () => {
  it('发送器挂起：不计 delivered，写一条 delivery_failed（reason=deadline_exceeded，host=主机名），dispatch 按时返回', async () => {
    const { hub, entries } = harness({ sender: () => never(), extraDeps: { webhookDispatchDeadlineMs: 50 } })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-dl-a'), { endpointUrl: 'https://slow-send.partner.example/hook', secret: material('s') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-dl-a', 'inquiry.created', { inquiryId: 'inq-dl-a' }), 2000)
    expect(r.settled).toBe(true)
    expect('error' in r ? r.error : undefined).toBeUndefined()
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    const failed = forHost(entries, FAILED_ACTION, 'slow-send.partner.example')
    expect(failed).toHaveLength(1)
    expect(failed[0]?.tenantId).toBe('tenant-fu-dl-a')
    expect(meta(failed[0]).reason).toBe('deadline_exceeded')
  })

  it('发送器在 deadline 之后才返回 2xx：仍不计 delivered，并写 delivery_failed（deadline_exceeded）', async () => {
    const { hub, entries } = harness({
      sender: () => new Promise((r) => setTimeout(() => r({ status: 200 }), 300)),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-dl-b'), { endpointUrl: 'https://late.partner.example/hook', secret: material('l') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-dl-b', 'inquiry.created', { inquiryId: 'inq-dl-b' }), 2000)
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    const failed = forHost(entries, FAILED_ACTION, 'late.partner.example')
    expect(failed).toHaveLength(1)
    expect(meta(failed[0]).reason).toBe('deadline_exceeded')
  })

  it('发送器在 deadline 到期后才拒绝：只算 deadline_exceeded，不再额外记 sender_error', async () => {
    const { hub, entries } = harness({
      sender: () => new Promise((_r, rej) => setTimeout(() => rej(new Error('ECONNRESET')), 200)),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-dl-c'), { endpointUrl: 'https://late-err.partner.example/hook', secret: material('e') })
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-dl-c', 'inquiry.created', { inquiryId: 'inq-dl-c' }), 2000)
    await new Promise((r) => setTimeout(r, 300))
    const failed = forHost(entries, FAILED_ACTION, 'late-err.partner.example')
    expect(failed).toHaveLength(1)
    expect(meta(failed[0]).reason).toBe('deadline_exceeded')
  })

  it('发送超时的那条记 delivery_failed，之后未开始的那条记 delivery_blocked，各一条不混记', async () => {
    const { hub, entries } = harness({
      sender: (...args) => ((args[0] as string).includes('hang') ? never() : Promise.resolve({ status: 200 })),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    const ctx = ctxFor('tenant-fu-dl-d')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://hang.partner.example/hook', secret: material('h') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://after.partner.example/hook', secret: material('a') })
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-dl-d', 'inquiry.created', { inquiryId: 'inq-dl-d' }), 2000)
    expect(forHost(entries, FAILED_ACTION, 'hang.partner.example')).toHaveLength(1)
    expect(forHost(entries, BLOCKED_ACTION, 'hang.partner.example')).toHaveLength(0)
    expect(forHost(entries, BLOCKED_ACTION, 'after.partner.example')).toHaveLength(1)
    expect(forHost(entries, FAILED_ACTION, 'after.partner.example')).toHaveLength(0)
  })
})

// ------------------------------------------------------------------ 3. 审计写入挂起

describe('FU-M-I6-DNS-B-GROWTH · 3 audit.record 永不 resolve 时 dispatch 仍按时返回', () => {
  const cases: Array<[string, { resolveWebhookHostIps?: (h: string) => Promise<readonly string[]>; sender?: Sender }]> = [
    ['解析挂起触发 delivery_blocked 审计', { resolveWebhookHostIps: () => never() }],
    ['发送器抛错触发 delivery_failed 审计', { sender: async () => Promise.reject(new Error('ECONNRESET')) }],
    ['发送器挂起触发 delivery_failed 审计', { sender: () => never() }],
  ]
  for (const [label, o] of cases) {
    it(`${label}：dispatch 在 2000ms 内落定、不抛错、delivered=0`, async () => {
      const { hub, entries } = harness({ ...o, auditRecord: () => never(), extraDeps: { webhookDispatchDeadlineMs: 50 } })
      await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-au'), { endpointUrl: 'https://audit-hang.partner.example/hook', secret: material('a') })
      const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-au', 'inquiry.created', { inquiryId: 'inq-au' }), 2000)
      expect(r.settled, `${label}：审计挂起不得拖住 dispatch`).toBe(true)
      expect('error' in r ? r.error : undefined).toBeUndefined()
      expect('value' in r ? r.value.delivered : -1).toBe(0)
      expect(entries.length, '审计仍应被尝试写入').toBeGreaterThanOrEqual(1)
    })
  }

  it('多条 Webhook、每条审计都挂起：dispatch 仍在 2000ms 内返回，且之后的条目都被处理（尝试写审计）', async () => {
    const { hub, entries } = harness({
      resolveWebhookHostIps: () => never(),
      auditRecord: () => never(),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    const ctx = ctxFor('tenant-fu-au-m')
    for (const h of ['one', 'two', 'three']) {
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${h}.partner.example/hook`, secret: material(h) })
    }
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-fu-au-m', 'inquiry.created', { inquiryId: 'inq-au-m' }), 2000)
    expect(r.settled).toBe(true)
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    expect(new Set(entries.map((e) => meta(e).host))).toEqual(new Set(['one.partner.example', 'two.partner.example', 'three.partner.example']))
  })
})

// ------------------------------------------------------------------ 4. IPv6 字面量 host 写法统一

describe('FU-M-I6-DNS-B-GROWTH · 4 IPv6 字面量端点的审计 host 不带方括号', () => {
  it('发送器抛错：delivery_failed 的 host 为不带方括号的 IPv6', async () => {
    const { hub, entries } = harness({
      sender: async () => {
        throw new Error('ECONNRESET')
      },
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-v6-a'), { endpointUrl: `https://[${PUBLIC_V6}]/h`, secret: material('v6a') })
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-v6-a', 'inquiry.created', { inquiryId: 'inq-v6-a' }), 2000)
    const failed = byAction(entries, FAILED_ACTION)
    expect(failed).toHaveLength(1)
    expect(meta(failed[0]).host).toBe(PUBLIC_V6)
  })

  it('发送超时：delivery_failed 的 host 为不带方括号的 IPv6', async () => {
    const { hub, entries } = harness({ sender: () => never(), extraDeps: { webhookDispatchDeadlineMs: 50 } })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-v6-b'), { endpointUrl: `https://[${PUBLIC_V6}]/h`, secret: material('v6b') })
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-v6-b', 'inquiry.created', { inquiryId: 'inq-v6-b' }), 2000)
    const failed = byAction(entries, FAILED_ACTION)
    expect(failed).toHaveLength(1)
    expect(meta(failed[0]).host).toBe(PUBLIC_V6)
    expect(meta(failed[0]).reason).toBe('deadline_exceeded')
  })

  it('deadline 已过被跳过的 IPv6 字面量端点：delivery_blocked 的 host 不带方括号', async () => {
    const { hub, entries } = harness({
      resolveWebhookHostIps: () => never(),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    const ctx = ctxFor('tenant-fu-v6-c')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://first.partner.example/hook', secret: material('f') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${PUBLIC_V6}]/h`, secret: material('v6c') })
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-v6-c', 'inquiry.created', { inquiryId: 'inq-v6-c' }), 2000)
    const skipped = forHost(entries, BLOCKED_ACTION, PUBLIC_V6)
    expect(skipped).toHaveLength(1)
    expect(meta(skipped[0]).reason).toBe('deadline_exceeded')
  })

  it('投递时静态复核拦下 IPv6 字面量端点：delivery_blocked 的 host 不带方括号', async () => {
    // 注册时拒绝网段为空；之后运营方在同一配置数组里追加网段，投递时的静态复核据此拦截
    const denied: string[] = []
    const { hub, sent, entries } = harness({ extraDeps: { webhookDeniedCidrs: denied, webhookDispatchDeadlineMs: 5000 } })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fu-v6-d'), { endpointUrl: `https://[${PUBLIC_V6}]/h`, secret: material('v6d') })
    denied.push('2606:4700::/32')
    const res = await hub.dispatchCrmWebhookEvent('tenant-fu-v6-d', 'inquiry.created', { inquiryId: 'inq-v6-d' })
    const withHost = entries.filter((e) => typeof meta(e).host === 'string')
    for (const e of withHost) {
      expect(String(meta(e).host), `${e.action} 的 host 不得带方括号`).not.toMatch(/[[\]]/)
    }
    if (res.delivered === 0) {
      // 实现按调用时读取配置：被拦且必须留下一条不带方括号的审计
      expect(sent).toHaveLength(0)
      const blocked = forHost(entries, BLOCKED_ACTION, PUBLIC_V6)
      expect(blocked).toHaveLength(1)
      expect(meta(blocked[0]).reason).toBe('forbidden')
    }
  })

  it('所有被拦或失败审计（混合场景）的 host 都不含方括号', async () => {
    const { hub, entries } = harness({
      sender: async (...args) => {
        if ((args[0] as string).includes('[')) throw new Error('ECONNRESET')
        return { status: 200 }
      },
      resolveWebhookHostIps: async (h) => (h === 'private.partner.example' ? ['10.0.0.8'] : [PUBLIC_IP]),
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    const ctx = ctxFor('tenant-fu-v6-e')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${PUBLIC_V6}]/h`, secret: material('e1') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private.partner.example/hook', secret: material('e2') })
    await hub.dispatchCrmWebhookEvent('tenant-fu-v6-e', 'inquiry.created', { inquiryId: 'inq-v6-e' })
    const relevant = entries.filter((e) => e.action === FAILED_ACTION || e.action === BLOCKED_ACTION)
    expect(relevant).toHaveLength(2)
    for (const e of relevant) expect(String(meta(e).host)).not.toMatch(/[[\]]/)
    expect(new Set(relevant.map((e) => meta(e).host))).toEqual(new Set([PUBLIC_V6, 'private.partner.example']))
  })
})

// ------------------------------------------------------------------ 5. 审计不泄露 URL、查询串、密钥

describe('FU-M-I6-DNS-B-GROWTH · 5 审计 metadata 不含完整 URL、查询串、签名密钥', () => {
  it('sender_error、deadline_exceeded、blocked 三类审计都只记主机名与原因', async () => {
    const QUERY_TOKEN = ['qtok', 'fu', '991188'].join('-')
    const { hub, entries } = harness({
      sender: (...args) => {
        const url = args[0] as string
        if (url.includes('err.partner.example')) return Promise.reject(new Error(`ECONNRESET ${url}`))
        if (url.includes('hang.partner.example')) return never()
        return Promise.resolve({ status: 200 })
      },
      extraDeps: { webhookDispatchDeadlineMs: 80 },
    })
    const ctx = ctxFor('tenant-fu-leak')
    const hooks = [
      { endpointUrl: `https://err.partner.example/path/secret-path?token=${QUERY_TOKEN}`, secret: material('err') },
      { endpointUrl: `https://hang.partner.example/hook?token=${QUERY_TOKEN}`, secret: material('hang') },
      { endpointUrl: `https://skipped.partner.example/hook?token=${QUERY_TOKEN}`, secret: material('skip') },
    ]
    for (const h of hooks) await hub.registerOutboundCrmWebhook(ctx, h)
    await within(hub.dispatchCrmWebhookEvent('tenant-fu-leak', 'inquiry.created', { inquiryId: 'inq-leak' }), 2000)

    const relevant = entries.filter((e) => e.action === FAILED_ACTION || e.action === BLOCKED_ACTION)
    expect(relevant.map((e) => `${e.action}:${meta(e).host}:${meta(e).reason}`).sort()).toEqual(
      [
        `${FAILED_ACTION}:err.partner.example:sender_error`,
        `${FAILED_ACTION}:hang.partner.example:deadline_exceeded`,
        `${BLOCKED_ACTION}:skipped.partner.example:deadline_exceeded`,
      ].sort(),
    )
    for (const e of relevant) {
      const dump = JSON.stringify(e)
      expect(dump, e.action).not.toContain('https://')
      expect(dump, e.action).not.toContain('?token')
      expect(dump, e.action).not.toContain(QUERY_TOKEN)
      expect(dump, e.action).not.toContain('secret-path')
      expect(dump, e.action).not.toContain('ECONNRESET https')
      for (const h of hooks) expect(dump, e.action).not.toContain(h.secret)
      expect(dump).not.toContain(SIGNING)
    }
  })
})
