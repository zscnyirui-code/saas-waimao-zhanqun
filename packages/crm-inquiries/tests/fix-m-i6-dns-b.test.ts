// FIX-M-I6-DNS-B 独立验收测试（J2-03，非实现方编写）：出站 CRM Webhook DNS 复核的低级余项。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06（SSRF 防护：只允许公网地址，解析后复核）；FIX-M-I6-DNS 安全审查低级余项。
//
// 规格（实现者照此写）：
//   1. createDefaultWebhookHostResolver(opts)
//      a. 新选项 timeoutMs?: number（默认 2000）、tries?: number（默认 2）。createResolver 签名为
//         (resolverOptions: { timeout: number; tries: number }) => ResolverLike，被调用时收到 { timeout, tries }；
//         不注入 createResolver 时以 new Resolver({ timeout, tries })（node:dns/promises）创建。
//      b. setServers 抛错：本次解析 reject（fail-closed），且不缓存该实例；下一次调用重新调用工厂并再次 setServers。
//         成功后实例缓存复用（工厂只调用一次）。
//   2. deps.maxOutboundWebhooksPerTenant?: number（默认 20）。租户已有 N >= 上限条时 registerOutboundCrmWebhook 抛
//      AppError('rate_limited')，不登记；其它租户不受影响。
//   3. deps.webhookDispatchDeadlineMs?: number（默认 15000），dispatchCrmWebhookEvent 整体计时：
//      a. 解析超过剩余时间 → 该条不投递，写审计 'crm.webhook.delivery_blocked'，metadata.reason === 'deadline_exceeded'，发送器不被调用；
//      b. 发送器超过剩余时间 → 不计入 delivered，dispatch 按时返回、不抛错；发送器第 5 参数 { signal: AbortSignal }，超时后 aborted；
//      c. 截止时间已过后尚未开始的 hook 不再解析、不再发送，同样写 delivery_blocked 审计，reason 'deadline_exceeded'；
//      d. 未超时的正常投递行为不变（delivered、签名、pinnedIps）。
//   4. deps.webhookDeniedCidrs?: readonly string[]：注册静态检查与投递解析复核都使用。注册 IP 字面量落在其中 → forbidden；
//      主机名解析出段内 IP → 不投递并写 delivery_blocked 审计（reason 'forbidden'）。
//
// 测试不联网：vi.mock 替换 node:dns/promises 的 Resolver，其余解析均注入。合成夹具，零真实商户或买家信息（J2-08）。
// 签名材料运行时拼接，避免密钥扫描误报。超时类用例用 50ms 级 deadline + 永不 resolve 的 promise，并用 race 限时，避免挂起。

import { createHmac } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createDefaultWebhookHostResolver, createNotificationsAndCrmProHub } from '../src/index.ts'

const dnsState = vi.hoisted(() => ({
  ctorArgs: [] as unknown[][],
  setServersCalls: [] as string[][],
}))

vi.mock('node:dns/promises', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>
  class FakeResolver {
    constructor(...args: unknown[]) {
      dnsState.ctorArgs.push(args)
    }
    setServers(servers: string[]) {
      dnsState.setServersCalls.push([...servers])
    }
    getServers() {
      return dnsState.setServersCalls.at(-1) ?? []
    }
    cancel() {}
    resolve4() {
      return Promise.resolve(['93.184.216.34'])
    }
    resolve6() {
      return Promise.reject(Object.assign(new Error('ENODATA synthetic'), { code: 'ENODATA' }))
    }
  }
  const refuse = () => Promise.reject(Object.assign(new Error('ECONNREFUSED synthetic'), { code: 'ECONNREFUSED' }))
  const mocked = { ...orig, Resolver: FakeResolver, lookup: refuse, resolve: refuse, resolve4: refuse, resolve6: refuse }
  return { ...mocked, default: mocked }
})

const SIGNING = ['fix', 'm', 'i6', 'dns', 'b', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const PUBLIC_IP_2 = '151.101.1.69'
const NAT64_CIDR = '2a00:1450:64::/96'
const NAT64_IP = '2a00:1450:64::808:808'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-dns-b', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-dns-b-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

const material = (tag: string) => ['whsec', 'dnsb', tag, '424242'].join('-')

interface SentCall {
  readonly url: string
  readonly bodyJson: string
  readonly signature: string
  readonly target: { readonly href?: string; readonly pinnedIps?: readonly string[] } | undefined
  readonly options: { readonly signal?: AbortSignal } | undefined
}

type Sender = (...args: unknown[]) => Promise<{ status: number }>

function harness(opts: {
  readonly resolveWebhookHostIps?: (host: string) => Promise<readonly string[]>
  readonly sender?: Sender
  readonly extraDeps?: Record<string, unknown>
}) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      entries.push(entry)
    },
  }
  const now = () => new Date('2026-12-03T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit, walletForTenant, factsForTenant, now })
  const sent: SentCall[] = []
  const inner: Sender = opts.sender ?? (async () => ({ status: 200 }))
  const sender: Sender = (...args) => {
    const [url, bodyJson, signature, target, options] = args as [string, string, string, SentCall['target'], SentCall['options']]
    sent.push({ url, bodyJson, signature, target, options })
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

async function codeOf(fn: () => unknown): Promise<string | null> {
  try {
    await fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return (err as AppError).code
  }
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

function blockedFor(entries: readonly AuditEntry[], host: string) {
  return entries.filter((e) => e.action === BLOCKED_ACTION && (e.metadata as Record<string, unknown> | undefined)?.host === host)
}

beforeEach(() => {
  dnsState.ctorArgs.length = 0
  dnsState.setServersCalls.length = 0
})

afterEach(() => {
  vi.useRealTimers()
})

// ------------------------------------------------------------------ 1. 默认解析器

describe('FIX-M-I6-DNS-B · 1a 默认解析器的 timeout / tries', () => {
  function fakeInstance(onSetServers?: () => void) {
    return {
      setServers(_servers: string[]) {
        onSetServers?.()
      },
      resolve4: async () => [PUBLIC_IP],
      resolve6: async () => [] as string[],
    }
  }

  it('默认：createResolver 收到 { timeout: 2000, tries: 2 }', async () => {
    const received: unknown[] = []
    const factory = ((o: unknown) => {
      received.push(o)
      return fakeInstance()
    }) as unknown as () => ReturnType<typeof fakeInstance>
    const resolve = createDefaultWebhookHostResolver({ createResolver: factory })
    await expect(resolve('hook.partner.example')).resolves.toEqual([PUBLIC_IP])
    expect(received).toEqual([{ timeout: 2000, tries: 2 }])
  })

  it('自定义 timeoutMs / tries 原样传给 createResolver', async () => {
    const received: unknown[] = []
    const factory = ((o: unknown) => {
      received.push(o)
      return fakeInstance()
    }) as unknown as () => ReturnType<typeof fakeInstance>
    const resolve = createDefaultWebhookHostResolver({ createResolver: factory, timeoutMs: 750, tries: 3 } as Parameters<typeof createDefaultWebhookHostResolver>[0])
    await resolve('hook.partner.example')
    expect(received).toEqual([{ timeout: 750, tries: 3 }])
  })

  it('不注入 createResolver：以 new Resolver({ timeout: 2000, tries: 2 }) 创建并 setServers([8.8.8.8])', async () => {
    const resolve = createDefaultWebhookHostResolver()
    await expect(resolve('hook.partner.example')).resolves.toEqual([PUBLIC_IP])
    expect(dnsState.ctorArgs).toEqual([[{ timeout: 2000, tries: 2 }]])
    expect(dnsState.setServersCalls).toEqual([['8.8.8.8']])
  })

  it('不注入 createResolver 但给了 timeoutMs / tries：Resolver 构造参数随之变化', async () => {
    const resolve = createDefaultWebhookHostResolver({ timeoutMs: 500, tries: 1 } as Parameters<typeof createDefaultWebhookHostResolver>[0])
    await resolve('hook.partner.example')
    expect(dnsState.ctorArgs).toEqual([[{ timeout: 500, tries: 1 }]])
  })
})

describe('FIX-M-I6-DNS-B · 1b setServers 失败不缓存实例', () => {
  it('第一次 setServers 抛错：本次 reject；第二次重新创建并再次 setServers；成功后缓存（工厂共调用 2 次）', async () => {
    let factoryCalls = 0
    let setServersCalls = 0
    const r4Calls: string[] = []
    const factory = () => {
      factoryCalls += 1
      const n = factoryCalls
      return {
        setServers(_s: string[]) {
          setServersCalls += 1
          if (n === 1) throw new Error('setServers synthetic failure')
        },
        resolve4: async (h: string) => {
          r4Calls.push(h)
          return [PUBLIC_IP]
        },
        resolve6: async () => [] as string[],
      }
    }
    const resolve = createDefaultWebhookHostResolver({ createResolver: factory as never })

    // 用 Promise.resolve().then 包一层：无论实现同步抛还是返回 rejected promise，都按“本次调用失败”处理
    await expect(Promise.resolve().then(() => resolve('a.partner.example'))).rejects.toBeTruthy()
    expect(factoryCalls).toBe(1)
    expect(r4Calls, 'setServers 失败的实例不得用于解析（否则可能走系统默认 DNS）').toEqual([])

    await expect(resolve('b.partner.example')).resolves.toEqual([PUBLIC_IP])
    expect(factoryCalls).toBe(2)
    expect(setServersCalls).toBe(2)

    await expect(resolve('c.partner.example')).resolves.toEqual([PUBLIC_IP])
    await expect(resolve('d.partner.example')).resolves.toEqual([PUBLIC_IP])
    expect(factoryCalls, '成功后应缓存实例').toBe(2)
    expect(setServersCalls).toBe(2)
  })

  it('setServers 连续失败：每次调用都 reject 且都重新创建实例，永不返回结果', async () => {
    let factoryCalls = 0
    const factory = () => {
      factoryCalls += 1
      return {
        setServers() {
          throw new Error('setServers synthetic failure')
        },
        resolve4: async () => [PUBLIC_IP],
        resolve6: async () => [] as string[],
      }
    }
    const resolve = createDefaultWebhookHostResolver({ createResolver: factory as never })
    for (let i = 0; i < 3; i++) {
      await expect(Promise.resolve().then(() => resolve('x.partner.example'))).rejects.toBeTruthy()
    }
    expect(factoryCalls).toBe(3)
  })
})

// ------------------------------------------------------------------ 2. 每租户上限

describe('FIX-M-I6-DNS-B · 2 每租户 Webhook 数量上限', () => {
  it('默认上限 20：第 21 条抛 rate_limited 且不登记；别的租户不受影响', async () => {
    const { hub, sent } = harness({})
    const a = ctxFor('tenant-dnsb-cap-a')
    for (let i = 0; i < 20; i++) {
      await hub.registerOutboundCrmWebhook(a, { endpointUrl: `https://h${i}.partner.example/hook`, secret: material(`a${i}`) })
    }
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://h20.partner.example/hook', secret: material('a20') }))).toBe('rate_limited')

    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cap-a', 'inquiry.created', { inquiryId: 'inq-cap' })
    expect(res.delivered).toBe(20)
    expect(sent.map((s) => s.url)).not.toContain('https://h20.partner.example/hook')

    // 跨租户：B 租户照常登记
    const b = ctxFor('tenant-dnsb-cap-b')
    await hub.registerOutboundCrmWebhook(b, { endpointUrl: 'https://h20.partner.example/hook', secret: material('b0') })
    const resB = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cap-b', 'inquiry.created', { inquiryId: 'inq-cap-b' })
    expect(resB.delivered).toBe(1)
  })

  it('自定义上限 2：第 3 条 rate_limited；被拒的地址之后也投递不到', async () => {
    const { hub, sent } = harness({ extraDeps: { maxOutboundWebhooksPerTenant: 2 } })
    const a = ctxFor('tenant-dnsb-cap2-a')
    await hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    await hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://two.partner.example/hook', secret: material('2') })
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://three.partner.example/hook', secret: material('3') }))).toBe('rate_limited')
    // 再试一次仍然被拒（不是只拦一次）
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://four.partner.example/hook', secret: material('4') }))).toBe('rate_limited')

    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cap2-a', 'inquiry.created', { inquiryId: 'inq-cap2' })
    expect(res.delivered).toBe(2)
    expect(sent.map((s) => s.url).sort()).toEqual(['https://one.partner.example/hook', 'https://two.partner.example/hook'])

    // 跨租户：B 租户不占 A 的额度
    const b = ctxFor('tenant-dnsb-cap2-b')
    await hub.registerOutboundCrmWebhook(b, { endpointUrl: 'https://one.partner.example/hook', secret: material('b1') })
    await hub.registerOutboundCrmWebhook(b, { endpointUrl: 'https://two.partner.example/hook', secret: material('b2') })
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(b, { endpointUrl: 'https://three.partner.example/hook', secret: material('b3') }))).toBe('rate_limited')
  })

  it('重复注册同一地址多次只占一个名额（conflict 不计数）', async () => {
    const { hub } = harness({ extraDeps: { maxOutboundWebhooksPerTenant: 2 } })
    const a = ctxFor('tenant-dnsb-cap-replay')
    await hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://dup.partner.example/hook', secret: material('d') })
    for (let i = 0; i < 4; i++) {
      expect(await codeOf(() => hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://dup.partner.example/hook', secret: material(`d${i}`) }))).toBe('conflict')
    }
    await hub.registerOutboundCrmWebhook(a, { endpointUrl: 'https://other.partner.example/hook', secret: material('o') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cap-replay', 'inquiry.created', { inquiryId: 'inq-replay' })
    expect(res.delivered).toBe(2)
  })
})

// ------------------------------------------------------------------ 3. 投递整体 deadline

describe('FIX-M-I6-DNS-B · 3 投递整体 deadline', () => {
  it('3a 解析挂起超过 deadline：该条不投递，审计 reason=deadline_exceeded，发送器不被调用，dispatch 按时返回', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: () => never(),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-dl-a'), { endpointUrl: 'https://slow-dns.partner.example/hook', secret: material('s') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-a', 'inquiry.created', { inquiryId: 'inq-dl-a' }), 2000)
    expect(r.settled, 'dispatch 必须在 deadline 附近返回，不得随解析挂起').toBe(true)
    expect('error' in r ? r.error : undefined, 'dispatch 不应抛错').toBeUndefined()
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    expect(sent).toHaveLength(0)
    const blocked = blockedFor(entries, 'slow-dns.partner.example')
    expect(blocked).toHaveLength(1)
    expect(blocked[0]?.tenantId).toBe('tenant-dnsb-dl-a')
    expect((blocked[0]?.metadata as Record<string, unknown>).reason).toBe('deadline_exceeded')
  })

  it('3b 发送器挂起超过 deadline：不计 delivered、dispatch 按时返回不抛错，第 5 参数 signal 被 abort', async () => {
    const { hub, sent } = harness({
      sender: () => never(),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-dl-b'), { endpointUrl: 'https://slow-send.partner.example/hook', secret: material('s') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-b', 'inquiry.created', { inquiryId: 'inq-dl-b' }), 2000)
    expect(r.settled, 'dispatch 必须在 deadline 附近返回，不得随发送器挂起').toBe(true)
    expect('error' in r ? r.error : undefined, 'dispatch 不应抛错').toBeUndefined()
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    expect(sent).toHaveLength(1)
    const signal = sent[0]?.options?.signal
    expect(signal, '发送器第 5 个参数应为 { signal: AbortSignal }').toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(true)
  })

  it('3b 发送器在超时后才返回 2xx：仍不计 delivered', async () => {
    const { hub } = harness({
      sender: () => new Promise((r) => setTimeout(() => r({ status: 200 }), 300)),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-dl-b2'), { endpointUrl: 'https://late.partner.example/hook', secret: material('l') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-b2', 'inquiry.created', { inquiryId: 'inq-dl-b2' }), 2000)
    expect(r.settled).toBe(true)
    expect('value' in r ? r.value.delivered : -1).toBe(0)
  })

  it('3c 截止后尚未开始的 hook 不再解析、不再发送，各写一条 deadline_exceeded 审计', async () => {
    const { hub, sent, entries, resolverCalls } = harness({
      resolveWebhookHostIps: async (host) => (host === 'first.partner.example' ? never<readonly string[]>() : [PUBLIC_IP]),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    const ctx = ctxFor('tenant-dnsb-dl-c')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://first.partner.example/hook', secret: material('1') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://second.partner.example/hook', secret: material('2') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP_2}/hook`, secret: material('3') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-c', 'inquiry.created', { inquiryId: 'inq-dl-c' }), 2000)
    expect(r.settled).toBe(true)
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    expect(resolverCalls, '截止后不得再解析后续 hook').toEqual(['first.partner.example'])
    expect(sent, '截止后不得再发送（含 IP 字面量端点）').toHaveLength(0)
    for (const host of ['first.partner.example', 'second.partner.example', PUBLIC_IP_2]) {
      const b = blockedFor(entries, host)
      expect(b, host).toHaveLength(1)
      expect((b[0]?.metadata as Record<string, unknown>).reason, host).toBe('deadline_exceeded')
    }
  })

  it('3c 第一条发送器耗尽 deadline 后，第二条不再解析、不再发送', async () => {
    const { hub, sent, entries, resolverCalls } = harness({
      sender: (...args) => ((args[0] as string).includes('hang') ? never() : Promise.resolve({ status: 200 })),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    const ctx = ctxFor('tenant-dnsb-dl-c2')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://hang.partner.example/hook', secret: material('h') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://after.partner.example/hook', secret: material('a') })
    const r = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-c2', 'inquiry.created', { inquiryId: 'inq-dl-c2' }), 2000)
    expect(r.settled).toBe(true)
    expect('value' in r ? r.value.delivered : -1).toBe(0)
    expect(resolverCalls).toEqual(['hang.partner.example'])
    expect(sent.map((s) => s.url)).toEqual(['https://hang.partner.example/hook'])
    const b = blockedFor(entries, 'after.partner.example')
    expect(b).toHaveLength(1)
    expect((b[0]?.metadata as Record<string, unknown>).reason).toBe('deadline_exceeded')
  })

  it('3d 未超时：delivered、HMAC 签名、pinnedIps 不变；signal 存在且未 abort', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async () => [PUBLIC_IP],
      extraDeps: { webhookDispatchDeadlineMs: 5000 },
    })
    const ctx = ctxFor('tenant-dnsb-dl-d')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://ok.partner.example/hook', secret: material('ok') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP_2}/hook`, secret: material('lit') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-d', 'inquiry.created', { inquiryId: 'inq-dl-d' })
    expect(res.delivered).toBe(2)
    expect(entries.filter((e) => e.action === BLOCKED_ACTION)).toHaveLength(0)
    const byUrl = new Map(sent.map((s) => [s.url, s]))
    const host = byUrl.get('https://ok.partner.example/hook')
    const lit = byUrl.get(`https://${PUBLIC_IP_2}/hook`)
    expect(host?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(lit?.target?.pinnedIps).toEqual([PUBLIC_IP_2])
    expect(host?.signature).toBe(`sha256=${createHmac('sha256', material('ok')).update(host?.bodyJson ?? '').digest('hex')}`)
    expect(lit?.signature).toBe(`sha256=${createHmac('sha256', material('lit')).update(lit?.bodyJson ?? '').digest('hex')}`)
    for (const s of sent) {
      expect(s.options?.signal).toBeInstanceOf(AbortSignal)
      expect(s.options?.signal?.aborted).toBe(false)
    }
  })

  it('3d 默认 deadline 不是极小值：解析 + 发送各耗时 150ms 仍正常投递', async () => {
    const { hub } = harness({
      resolveWebhookHostIps: () => new Promise((r) => setTimeout(() => r([PUBLIC_IP]), 150)),
      sender: () => new Promise((r) => setTimeout(() => r({ status: 200 }), 150)),
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-dl-def'), { endpointUrl: 'https://normal.partner.example/hook', secret: material('n') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-def', 'inquiry.created', { inquiryId: 'inq-dl-def' })
    expect(res.delivered).toBe(1)
  })

  it('3d 默认 deadline 约 15000ms：假时钟推进 14000ms 时挂起的解析尚未被判超时', async () => {
    vi.useFakeTimers()
    const { hub, entries } = harness({ resolveWebhookHostIps: () => never() })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-dl-fake'), { endpointUrl: 'https://wait.partner.example/hook', secret: material('w') })
    let done = false
    void hub.dispatchCrmWebhookEvent('tenant-dnsb-dl-fake', 'inquiry.created', { inquiryId: 'inq-dl-fake' }).finally(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(14_000)
    expect(done).toBe(false)
    expect(blockedFor(entries, 'wait.partner.example')).toHaveLength(0)
  })

  it('跨租户：A 租户的慢端点超时不影响 B 租户随后的投递', async () => {
    const { hub } = harness({
      resolveWebhookHostIps: async (host) => (host === 'slow-a.partner.example' ? never<readonly string[]>() : [PUBLIC_IP]),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-x-a'), { endpointUrl: 'https://slow-a.partner.example/hook', secret: material('xa') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-x-b'), { endpointUrl: 'https://fast-b.partner.example/hook', secret: material('xb') })
    const ra = await within(hub.dispatchCrmWebhookEvent('tenant-dnsb-x-a', 'inquiry.created', { inquiryId: 'inq-x-a' }), 2000)
    expect(ra.settled).toBe(true)
    const rb = await hub.dispatchCrmWebhookEvent('tenant-dnsb-x-b', 'inquiry.created', { inquiryId: 'inq-x-b' })
    expect(rb.delivered).toBe(1)
  })
})

// ------------------------------------------------------------------ 4. webhookDeniedCidrs

describe('FIX-M-I6-DNS-B · 4b webhookDeniedCidrs', () => {
  it('基线：不配置时 NAT64 自定义前缀内的公网地址照常投递', async () => {
    const { hub, sent } = harness({ resolveWebhookHostIps: async () => [NAT64_IP] })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-cidr-base'), { endpointUrl: 'https://nat64.partner.example/hook', secret: material('b') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cidr-base', 'inquiry.created', { inquiryId: 'inq-cidr-base' })
    expect(res.delivered).toBe(1)
    expect(sent[0]?.target?.pinnedIps).toEqual([NAT64_IP])
  })

  it('注册 IP 字面量落在 deniedCidrs（IPv4 与 IPv6）→ forbidden，且不登记', async () => {
    const { hub, sent } = harness({ extraDeps: { webhookDeniedCidrs: ['93.184.216.0/24', NAT64_CIDR] } })
    const ctx = ctxFor('tenant-dnsb-cidr-lit')
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP}/hook`, secret: material('v4') }))).toBe('forbidden')
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${NAT64_IP}]/hook`, secret: material('v6') }))).toBe('forbidden')
    // 段外字面量照常登记
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP_2}/hook`, secret: material('ok') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cidr-lit', 'inquiry.created', { inquiryId: 'inq-cidr-lit' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual([`https://${PUBLIC_IP_2}/hook`])
  })

  it('主机名解析出段内 IP（展开写法也算）：不投递，审计 reason=forbidden', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async (host) => (host === 'nat64.partner.example' ? ['2a00:1450:0064:0000:0000:0000:0808:0808'] : [PUBLIC_IP]),
      extraDeps: { webhookDeniedCidrs: [NAT64_CIDR] },
    })
    const ctx = ctxFor('tenant-dnsb-cidr-dns')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://nat64.partner.example/hook', secret: material('n') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://fine.partner.example/hook', secret: material('f') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cidr-dns', 'inquiry.created', { inquiryId: 'inq-cidr-dns' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://fine.partner.example/hook'])
    const b = blockedFor(entries, 'nat64.partner.example')
    expect(b).toHaveLength(1)
    expect(b[0]?.tenantId).toBe('tenant-dnsb-cidr-dns')
    expect((b[0]?.metadata as Record<string, unknown>).reason).toBe('forbidden')
  })

  it('混合解析结果中有一个段内 IP 即整条拒绝', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async () => [PUBLIC_IP, NAT64_IP],
      extraDeps: { webhookDeniedCidrs: [NAT64_CIDR] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsb-cidr-mix'), { endpointUrl: 'https://mix.partner.example/hook', secret: material('m') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsb-cidr-mix', 'inquiry.created', { inquiryId: 'inq-cidr-mix' })
    expect(res.delivered).toBe(0)
    expect(sent).toHaveLength(0)
    expect((blockedFor(entries, 'mix.partner.example')[0]?.metadata as Record<string, unknown> | undefined)?.reason).toBe('forbidden')
  })
})
