// FIX-M-I6-DNS-B 补充独立验收测试（J2-03，非实现方编写）：安全审查补充规格在 CRM 出站 Webhook 上的落地。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06（SSRF 防护：只允许公网地址，解析后复核）；
// FIX-M-I6-DNS-B 安全审查补充规格：
//   1. webhookDeniedCidrs 里的 IPv4 网段也拦 IPv6 写法里嵌入的同一 IPv4（IPv4 映射含十六进制写法、NAT64 64:ff9b::/96、6to4 2002::/16），
//      注册静态检查（方括号 IP 字面量）与投递解析复核都要拦；段外嵌入地址放行；IPv6 网段不误拦无关纯 IPv4。
//   2. 非法 CIDR 的 invalid_input 消息不回显配置原文。
//   3. maxOutboundWebhooksPerTenant（注册时校验）与 webhookDispatchDeadlineMs（dispatch 时校验）配置为非正整数
//      （0、-1、NaN、2.5、Infinity）→ AppError('invalid_input')，不得静默退化；deadline > 2147483647 也报 invalid_input。合法正整数照常工作。
//
// 测试不联网：解析器一律注入。合成夹具，零真实商户或买家信息（J2-08）。签名材料运行时拼接，避免密钥扫描误报。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'dns', 'b', 'review', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const OTHER_PUBLIC_IP = '151.101.1.69'
const V4_CIDR = '93.184.216.0/24'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-dns-b-review', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-dns-b-review-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

const material = (tag: string) => ['whsec', 'dnsbr', tag, '424242'].join('-')

interface SentCall {
  readonly url: string
  readonly target: { readonly href?: string; readonly pinnedIps?: readonly string[] } | undefined
}

type Sender = (...args: unknown[]) => Promise<{ status: number }>

function harness(opts: { readonly resolveWebhookHostIps?: (host: string) => Promise<readonly string[]>; readonly extraDeps?: Record<string, unknown> }) {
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
  const sender: Sender = async (...args) => {
    const [url, , , target] = args as [string, string, string, SentCall['target']]
    sent.push({ url, target })
    return { status: 200 }
  }
  const resolverCalls: string[] = []
  const resolve = opts.resolveWebhookHostIps ?? (async () => [OTHER_PUBLIC_IP])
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

async function errorOf(fn: () => unknown): Promise<AppError | null> {
  try {
    await fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return err as AppError
  }
}

async function codeOf(fn: () => unknown): Promise<string | null> {
  return (await errorOf(fn))?.code ?? null
}

function blockedFor(entries: readonly AuditEntry[], host: string) {
  return entries.filter((e) => e.action === BLOCKED_ACTION && (e.metadata as Record<string, unknown> | undefined)?.host === host)
}

// 93.184.216.34 = 0x5db8d822
const EMBEDDED_IN_SEGMENT = ['::ffff:93.184.216.34', '::ffff:5db8:d822', '64:ff9b::5db8:d822', '2002:5db8:d822::1'] as const
const EMBEDDED_OUT_OF_SEGMENT = ['::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808', '2002:808:808::1'] as const

// ------------------------------------------------------------------ 1. 跨族：注册静态检查

describe('FIX-M-I6-DNS-B 补充 · 1 注册：IPv4 网段拦截方括号 IPv6 字面量里嵌入的同一 IPv4', () => {
  it('基线：不配置 webhookDeniedCidrs 时，这些嵌入公网 IPv4 的字面量可以登记并投递', async () => {
    const { hub, sent } = harness({})
    const ctx = ctxFor('tenant-dnsbr-x-base')
    for (const [i, ip] of EMBEDDED_IN_SEGMENT.entries()) {
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${ip}]/hook${i}`, secret: material(`base${i}`) })
    }
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-base', 'inquiry.created', { inquiryId: 'inq-x-base' })
    expect(res.delivered).toBe(EMBEDDED_IN_SEGMENT.length)
    expect(sent).toHaveLength(EMBEDDED_IN_SEGMENT.length)
  })

  for (const ip of EMBEDDED_IN_SEGMENT) {
    it(`配置 ${V4_CIDR} 时注册 https://[${ip}]/hook → forbidden，且不登记（之后投递不到）`, async () => {
      const tenant = `tenant-dnsbr-x-reg-${ip.replace(/[^0-9a-f]/gi, '')}`
      const { hub, sent } = harness({ extraDeps: { webhookDeniedCidrs: [V4_CIDR] } })
      const ctx = ctxFor(tenant)
      expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${ip}]/hook`, secret: material('in') }))).toBe('forbidden')
      // 重试多次仍被拒，不会因第二次而放行
      expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${ip}]/hook`, secret: material('in2') }))).toBe('forbidden')
      const res = await hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-x-reg' })
      expect(res.delivered).toBe(0)
      expect(sent).toHaveLength(0)
    })
  }

  it(`段外嵌入地址在配置 ${V4_CIDR} 时照常登记并投递，pinnedIps 为该字面量`, async () => {
    const { hub, sent } = harness({ extraDeps: { webhookDeniedCidrs: [V4_CIDR] } })
    const ctx = ctxFor('tenant-dnsbr-x-out')
    for (const [i, ip] of EMBEDDED_OUT_OF_SEGMENT.entries()) {
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://[${ip}]/hook${i}`, secret: material(`out${i}`) })
    }
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-out', 'inquiry.created', { inquiryId: 'inq-x-out' })
    expect(res.delivered).toBe(EMBEDDED_OUT_OF_SEGMENT.length)
    for (const s of sent) {
      expect(s.target?.pinnedIps, s.url).toHaveLength(1)
    }
  })

  it('IPv6 网段（64:ff9b::/96、2002::/16）不误拦纯 IPv4 字面量', async () => {
    const { hub, sent } = harness({ extraDeps: { webhookDeniedCidrs: ['64:ff9b::/96', '2002::/16'] } })
    const ctx = ctxFor('tenant-dnsbr-x-v6only')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP}/hook`, secret: material('v4') })
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://[64:ff9b::5db8:d822]/hook', secret: material('v6') }))).toBe(
      'forbidden',
    )
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-v6only', 'inquiry.created', { inquiryId: 'inq-x-v6only' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual([`https://${PUBLIC_IP}/hook`])
  })
})

// ------------------------------------------------------------------ 1. 跨族：投递解析复核

describe('FIX-M-I6-DNS-B 补充 · 1 投递：主机名解析出嵌入段内 IPv4 的 IPv6 → 不投递并审计', () => {
  for (const ip of EMBEDDED_IN_SEGMENT) {
    it(`解析结果 ${ip}：不投递，delivery_blocked 审计 reason=forbidden，归属本租户`, async () => {
      const tenant = 'tenant-dnsbr-x-dns'
      const { hub, sent, entries } = harness({
        resolveWebhookHostIps: async (host) => (host === 'mapped.partner.example' ? [ip] : [OTHER_PUBLIC_IP]),
        extraDeps: { webhookDeniedCidrs: [V4_CIDR] },
      })
      const ctx = ctxFor(tenant)
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://mapped.partner.example/hook', secret: material('m') })
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://fine.partner.example/hook', secret: material('f') })
      const res = await hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-x-dns' })
      expect(res.delivered).toBe(1)
      expect(sent.map((s) => s.url)).toEqual(['https://fine.partner.example/hook'])
      const b = blockedFor(entries, 'mapped.partner.example')
      expect(b).toHaveLength(1)
      expect(b[0]?.tenantId).toBe(tenant)
      expect((b[0]?.metadata as Record<string, unknown>).reason).toBe('forbidden')
    })
  }

  it('同一事件重放多次：每次都拦，发送器从未收到段内目标', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async () => ['64:ff9b::5db8:d822'],
      extraDeps: { webhookDeniedCidrs: [V4_CIDR] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsbr-x-replay'), { endpointUrl: 'https://nat64.partner.example/hook', secret: material('r') })
    for (let i = 0; i < 3; i++) {
      const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-replay', 'inquiry.created', { inquiryId: 'inq-x-replay' })
      expect(res.delivered).toBe(0)
    }
    expect(sent).toHaveLength(0)
    expect(blockedFor(entries, 'nat64.partner.example')).toHaveLength(3)
  })

  it('段外嵌入地址解析结果照常投递，pinnedIps 原样传给发送器', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async () => ['::ffff:8.8.8.8', '64:ff9b::808:808'],
      extraDeps: { webhookDeniedCidrs: [V4_CIDR] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsbr-x-dns-out'), { endpointUrl: 'https://outside.partner.example/hook', secret: material('o') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-dns-out', 'inquiry.created', { inquiryId: 'inq-x-dns-out' })
    expect(res.delivered).toBe(1)
    expect(sent[0]?.target?.pinnedIps).toEqual(['::ffff:8.8.8.8', '64:ff9b::808:808'])
    expect(entries.filter((e) => e.action === BLOCKED_ACTION)).toHaveLength(0)
  })

  it('IPv6 网段不误拦解析出的纯 IPv4', async () => {
    const { hub } = harness({
      resolveWebhookHostIps: async () => [PUBLIC_IP],
      extraDeps: { webhookDeniedCidrs: ['64:ff9b::/96', '2002::/16', '2a00:1450:64::/96'] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsbr-x-dns-v6only'), { endpointUrl: 'https://v4.partner.example/hook', secret: material('v') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-dns-v6only', 'inquiry.created', { inquiryId: 'inq-x-dns-v6only' })
    expect(res.delivered).toBe(1)
  })

  it('跨租户：A 租户的段内目标被拦，不影响 B 租户段外目标投递', async () => {
    const { hub, sent, entries } = harness({
      resolveWebhookHostIps: async (host) => (host === 'a.partner.example' ? ['2002:5db8:d822::1'] : ['2002:808:808::1']),
      extraDeps: { webhookDeniedCidrs: [V4_CIDR] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsbr-x-ta'), { endpointUrl: 'https://a.partner.example/hook', secret: material('ta') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dnsbr-x-tb'), { endpointUrl: 'https://b.partner.example/hook', secret: material('tb') })
    expect((await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-ta', 'inquiry.created', { inquiryId: 'inq-ta' })).delivered).toBe(0)
    expect((await hub.dispatchCrmWebhookEvent('tenant-dnsbr-x-tb', 'inquiry.created', { inquiryId: 'inq-tb' })).delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://b.partner.example/hook'])
    const b = blockedFor(entries, 'a.partner.example')
    expect(b).toHaveLength(1)
    expect(b[0]?.tenantId).toBe('tenant-dnsbr-x-ta')
  })
})

// ------------------------------------------------------------------ 2. 非法 CIDR 消息不回显

describe('FIX-M-I6-DNS-B 补充 · 2 非法 webhookDeniedCidrs 的错误消息不回显配置原文', () => {
  for (const bad of ['10.20.0.0/33', 'tenant-zz-SECRETISH-9f8e/8']) {
    it(`注册时配置 ${JSON.stringify(bad)} → invalid_input，message 不含原文，且不登记`, async () => {
      const { hub, sent } = harness({ extraDeps: { webhookDeniedCidrs: [V4_CIDR, bad] } })
      const ctx = ctxFor('tenant-dnsbr-badcidr')
      const err = await errorOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://hook.partner.example/x', secret: material('bc') }))
      expect(err?.code).toBe('invalid_input')
      expect(err?.message).not.toContain(bad)
      const res = await hub.dispatchCrmWebhookEvent('tenant-dnsbr-badcidr', 'inquiry.created', { inquiryId: 'inq-badcidr' })
      expect(res.delivered).toBe(0)
      expect(sent).toHaveLength(0)
    })
  }
})

// ------------------------------------------------------------------ 3. 配置项须为正整数

const NON_POSITIVE_INTEGERS: ReadonlyArray<readonly [string, number]> = [
  ['0', 0],
  ['-1', -1],
  ['NaN', Number.NaN],
  ['2.5', 2.5],
  ['Infinity', Number.POSITIVE_INFINITY],
]

describe('FIX-M-I6-DNS-B 补充 · 3 maxOutboundWebhooksPerTenant 非正整数 → 注册时 invalid_input', () => {
  for (const [label, value] of NON_POSITIVE_INTEGERS) {
    it(`maxOutboundWebhooksPerTenant=${label}：注册抛 invalid_input（不是 rate_limited、不静默放行），且不登记`, async () => {
      const tenant = `tenant-dnsbr-max-${label}`
      const { hub, sent } = harness({ extraDeps: { maxOutboundWebhooksPerTenant: value } })
      const ctx = ctxFor(tenant)
      expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://cap.partner.example/hook', secret: material('c') }))).toBe(
        'invalid_input',
      )
      // 再试一次仍然 invalid_input
      expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://cap2.partner.example/hook', secret: material('c2') }))).toBe(
        'invalid_input',
      )
      const res = await hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-max' })
      expect(res.delivered).toBe(0)
      expect(sent).toHaveLength(0)
    })
  }

  it('合法正整数 1：第 1 条登记成功并投递，第 2 条 rate_limited', async () => {
    const { hub } = harness({ extraDeps: { maxOutboundWebhooksPerTenant: 1 } })
    const ctx = ctxFor('tenant-dnsbr-max-ok')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://two.partner.example/hook', secret: material('2') }))).toBe(
      'rate_limited',
    )
    expect((await hub.dispatchCrmWebhookEvent('tenant-dnsbr-max-ok', 'inquiry.created', { inquiryId: 'inq-max-ok' })).delivered).toBe(1)
  })
})

describe('FIX-M-I6-DNS-B 补充 · 3 webhookDispatchDeadlineMs 非正整数或超上限 → dispatch 时 invalid_input', () => {
  const BAD_DEADLINES: ReadonlyArray<readonly [string, number]> = [...NON_POSITIVE_INTEGERS, ['2147483648', 2_147_483_648], ['1e12', 1e12]]

  for (const [label, value] of BAD_DEADLINES) {
    it(`webhookDispatchDeadlineMs=${label}：已登记 Webhook 且有发送器时 dispatch 抛 invalid_input，不解析、不发送`, async () => {
      const tenant = `tenant-dnsbr-dl-${label}`
      const { hub, sent, resolverCalls } = harness({ extraDeps: { webhookDispatchDeadlineMs: value } })
      await hub.registerOutboundCrmWebhook(ctxFor(tenant), { endpointUrl: 'https://deadline.partner.example/hook', secret: material('d') })
      expect(await codeOf(() => hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-dl' }))).toBe('invalid_input')
      // 重放：每次都报错，始终不发送
      expect(await codeOf(() => hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-dl' }))).toBe('invalid_input')
      expect(sent).toHaveLength(0)
      expect(resolverCalls).toHaveLength(0)
    })
  }

  for (const value of [1_000, 2_147_483_647]) {
    it(`合法值 ${value}：照常投递`, async () => {
      const tenant = `tenant-dnsbr-dl-ok-${value}`
      const { hub, sent } = harness({ extraDeps: { webhookDispatchDeadlineMs: value } })
      await hub.registerOutboundCrmWebhook(ctxFor(tenant), { endpointUrl: 'https://ok.partner.example/hook', secret: material('ok') })
      const res = await hub.dispatchCrmWebhookEvent(tenant, 'inquiry.created', { inquiryId: 'inq-dl-ok' })
      expect(res.delivered).toBe(1)
      expect(sent).toHaveLength(1)
    })
  }
})
