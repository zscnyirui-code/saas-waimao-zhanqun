// FU-M-I6-DNS-B-GROWTH-B 独立验收测试（J2-03，非实现方编写）：CRM Webhook 事件 ID、审计写入失败计数、嵌入写法拒绝网段。
// 依据：docs/engineering/FU-M-I6-DNS-B-GROWTH-B-SPEC.md §1、§3、§4；模块规格 I6-06、A6（CRM Webhook）。
//
// 规格要点（实现者照此写）：dispatchCrmWebhookEvent
//   - 每次调用生成一个 eventId（crypto.randomUUID()），写进请求体 JSON 的 eventId（与 eventType、tenantId、occurredAtIso、payload 并列），
//     签名覆盖含 eventId 的请求体；同次 dispatch 所有 Webhook 相同，不同次不同；发送器第 5 参数为 { signal, eventId }。
//   - 返回值增加 auditWriteFailures：投递审计（delivery_blocked / delivery_failed）写入抛错、被拒或 deadline 前没写完的次数；成功不计。
//   - 没有 Webhook 或没有发送器：{ delivered: 0, auditWriteFailures: 0 }。审计写入失败不阻断其余 Webhook。
//   - webhookDeniedCidrs 走 normalizeDeniedCidrs 规约：嵌入写法登记的网段也拦纯 IPv4（注册静态检查与投递解析复核）。
//
// 测试不联网：解析器一律注入。合成夹具，零真实商户或买家信息（J2-08）。签名材料运行时拼接，避免密钥扫描误报。
// 超时类用例用 50ms 级 deadline + 永不 resolve 的 promise，并用 2000ms race 兜底，避免挂起。

import { createHmac } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fu', 'm', 'i6', 'dns', 'b', 'growth', 'b', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '151.101.1.69'
const DENIED_IP = '93.184.216.34'
const PRIVATE_IP = '10.9.8.7'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'
const FAILED_ACTION = 'crm.webhook.delivery_failed'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-fu-dns-b-gb', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-fu-dns-b-gb-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

const material = (tag: string) => ['whsec', 'fudnsbgb', tag, '919191'].join('-')

interface SentCall {
  readonly url: string
  readonly bodyJson: string
  readonly signature: string
  readonly options: { readonly signal?: AbortSignal; readonly eventId?: unknown } | undefined
}

type Sender = (...args: unknown[]) => Promise<{ status: number }>
type DispatchResult = { readonly delivered: number; readonly auditWriteFailures?: number }

function harness(opts: {
  readonly resolveWebhookHostIps?: (host: string) => Promise<readonly string[]>
  readonly sender?: Sender
  /** 自定义审计 record；不传时正常写入。传入的函数原样作为 audit.record（可同步抛错） */
  readonly auditRecord?: (entry: AuditEntry) => Promise<void>
  readonly extraDeps?: Record<string, unknown>
}) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const entries: AuditEntry[] = []
  const attempts: AuditEntry[] = []
  const audit: AuditSink = {
    record(entry) {
      attempts.push(entry)
      if (opts.auditRecord) return opts.auditRecord(entry)
      entries.push(entry)
      return Promise.resolve()
    },
  }
  const now = () => new Date('2026-12-04T11:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit: { async record() {} }, walletForTenant, factsForTenant, now })
  const sent: SentCall[] = []
  const inner: Sender = opts.sender ?? (async () => ({ status: 200 }))
  const sender: Sender = (...args) => {
    const [url, bodyJson, signature, , options] = args as [string, string, string, unknown, SentCall['options']]
    sent.push({ url, bodyJson, signature, options })
    return inner(...args)
  }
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
    resolveWebhookHostIps: (host: string) => resolve(host),
    now,
    ...(opts.extraDeps ?? {}),
  }
  const hub = createNotificationsAndCrmProHub(deps as unknown as Parameters<typeof createNotificationsAndCrmProHub>[0])
  const dispatch = (tenantId: string, inquiryId: string) =>
    hub.dispatchCrmWebhookEvent(tenantId, 'inquiry.created', { inquiryId }) as unknown as Promise<DispatchResult>
  return { hub, dispatch, sent, entries, attempts }
}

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

async function codeOf(fn: () => unknown): Promise<string | null> {
  try {
    await fn()
    return null
  } catch (err) {
    expect(err, '应抛 AppError').toBeInstanceOf(AppError)
    return (err as AppError).code
  }
}

const never = <T>() => new Promise<T>(() => {})
const bodyOf = (s: SentCall | undefined) => JSON.parse(s?.bodyJson ?? '{}') as Record<string, unknown>
const meta = (e: AuditEntry | undefined) => (e?.metadata ?? {}) as Record<string, unknown>

/** 解析器：host 里含 private 的解析到私网（投递被拦，产生 delivery_blocked 审计），其余到公网 */
const splitResolver = async (host: string): Promise<readonly string[]> => (host.includes('private') ? [PRIVATE_IP] : [PUBLIC_IP])

// ------------------------------------------------------------------ 1. eventId

describe('FU-M-I6-DNS-B-GROWTH-B · 3 CRM Webhook 投递事件 ID', () => {
  it('请求体含 eventId（UUID），与 eventType、tenantId、occurredAtIso、payload 并列', async () => {
    const { hub, dispatch, sent } = harness({})
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-ev-a'), { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    const res = await dispatch('tenant-gb-ev-a', 'inq-ev-a')
    expect(res.delivered).toBe(1)
    const body = bodyOf(sent[0])
    expect(typeof body.eventId).toBe('string')
    expect(body.eventId as string).toMatch(UUID_RE)
    expect(body.eventType).toBe('inquiry.created')
    expect(body.tenantId).toBe('tenant-gb-ev-a')
    expect(body.occurredAtIso).toBe('2026-12-04T11:00:00.000Z')
    expect(body.payload).toEqual({ inquiryId: 'inq-ev-a' })
  })

  it('同一次 dispatch 发给多个 Webhook 的 eventId 相同', async () => {
    const { hub, dispatch, sent } = harness({})
    const ctx = ctxFor('tenant-gb-ev-b')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://two.partner.example/hook', secret: material('2') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP}/hook`, secret: material('3') })
    const res = await dispatch('tenant-gb-ev-b', 'inq-ev-b')
    expect(res.delivered).toBe(3)
    expect(sent).toHaveLength(3)
    const ids = sent.map((s) => bodyOf(s).eventId)
    expect(ids[0] as string).toMatch(UUID_RE)
    expect(new Set(ids).size).toBe(1)
  })

  it('不同次 dispatch 的 eventId 不同（同一事件重放 3 次得到 3 个不同 ID，每次每个 Webhook 只发一次）', async () => {
    const { hub, dispatch, sent } = harness({})
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-ev-c'), { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    for (let i = 0; i < 3; i += 1) {
      const res = await dispatch('tenant-gb-ev-c', 'inq-ev-c')
      expect(res.delivered, `第 ${i + 1} 次`).toBe(1)
    }
    expect(sent).toHaveLength(3)
    const ids = sent.map((s) => bodyOf(s).eventId as string)
    for (const id of ids) expect(id).toMatch(UUID_RE)
    expect(new Set(ids).size).toBe(3)
  })

  it('发送器第 5 参数为 { signal, eventId }，eventId 与请求体一致', async () => {
    const { hub, dispatch, sent } = harness({})
    const ctx = ctxFor('tenant-gb-ev-d')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://two.partner.example/hook', secret: material('2') })
    await dispatch('tenant-gb-ev-d', 'inq-ev-d')
    expect(sent).toHaveLength(2)
    for (const s of sent) {
      expect(s.options?.signal).toBeInstanceOf(AbortSignal)
      expect(typeof s.options?.eventId).toBe('string')
      expect(s.options?.eventId).toBe(bodyOf(s).eventId)
    }
  })

  it('签名按含 eventId 的请求体计算（HMAC-SHA256，sha256= 前缀）', async () => {
    const { hub, dispatch, sent } = harness({})
    const ctx = ctxFor('tenant-gb-ev-e')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://one.partner.example/hook', secret: material('s1') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://two.partner.example/hook', secret: material('s2') })
    await dispatch('tenant-gb-ev-e', 'inq-ev-e')
    const [a, b] = sent
    expect(bodyOf(a).eventId as string).toMatch(UUID_RE)
    expect(a?.bodyJson.includes(`"eventId":"${bodyOf(a).eventId as string}"`)).toBe(true)
    expect(a?.signature).toBe(`sha256=${createHmac('sha256', material('s1')).update(a?.bodyJson ?? '').digest('hex')}`)
    expect(b?.signature).toBe(`sha256=${createHmac('sha256', material('s2')).update(b?.bodyJson ?? '').digest('hex')}`)
    // 去掉 eventId 后的请求体签名不同：签名确实覆盖 eventId
    const withoutId = { ...bodyOf(a) }
    delete withoutId.eventId
    expect(a?.signature).not.toBe(`sha256=${createHmac('sha256', material('s1')).update(JSON.stringify(withoutId)).digest('hex')}`)
  })

  it('跨租户：A、B 各自 dispatch，各自只收到本租户请求体，eventId 互不相同', async () => {
    const { hub, dispatch, sent } = harness({})
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-ev-xa'), { endpointUrl: 'https://a.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-ev-xb'), { endpointUrl: 'https://b.partner.example/hook', secret: material('b') })
    await dispatch('tenant-gb-ev-xa', 'inq-xa')
    await dispatch('tenant-gb-ev-xb', 'inq-xb')
    expect(sent.map((s) => s.url)).toEqual(['https://a.partner.example/hook', 'https://b.partner.example/hook'])
    expect(bodyOf(sent[0]).tenantId).toBe('tenant-gb-ev-xa')
    expect(bodyOf(sent[1]).tenantId).toBe('tenant-gb-ev-xb')
    expect(bodyOf(sent[0]).eventId).not.toBe(bodyOf(sent[1]).eventId)
  })
})

// ------------------------------------------------------------------ 2. auditWriteFailures

describe('FU-M-I6-DNS-B-GROWTH-B · 4 审计写入失败计数', () => {
  it('没有 Webhook：返回 { delivered: 0, auditWriteFailures: 0 }', async () => {
    const { dispatch } = harness({})
    expect(await dispatch('tenant-gb-aw-none', 'inq-none')).toEqual({ delivered: 0, auditWriteFailures: 0 })
  })

  it('有 Webhook 但没有发送器：返回 { delivered: 0, auditWriteFailures: 0 }', async () => {
    const { hub, dispatch } = harness({ extraDeps: { outboundWebhookSender: undefined } })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-aw-nosender'), { endpointUrl: 'https://one.partner.example/hook', secret: material('1') })
    expect(await dispatch('tenant-gb-aw-nosender', 'inq-nosender')).toEqual({ delivered: 0, auditWriteFailures: 0 })
  })

  it('审计全部成功（含被拦审计）：auditWriteFailures 为 0', async () => {
    const { hub, dispatch, entries } = harness({ resolveWebhookHostIps: splitResolver })
    const ctx = ctxFor('tenant-gb-aw-ok')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-a.partner.example/hook', secret: material('p') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://good.partner.example/hook', secret: material('g') })
    const res = await dispatch('tenant-gb-aw-ok', 'inq-aw-ok')
    expect(res).toEqual({ delivered: 1, auditWriteFailures: 0 })
    expect(entries.filter((e) => e.action === BLOCKED_ACTION)).toHaveLength(1)
  })

  it('审计 record 同步抛错：每次计 1；失败不阻断其余 Webhook', async () => {
    const { hub, dispatch, sent, attempts } = harness({
      resolveWebhookHostIps: splitResolver,
      extraDeps: {
        audit: {
          record(): Promise<void> {
            throw new Error('audit store down')
          },
        },
      },
    })
    const ctx = ctxFor('tenant-gb-aw-sync')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-b.partner.example/hook', secret: material('b') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://good.partner.example/hook', secret: material('g') })
    const r = await within(dispatch('tenant-gb-aw-sync', 'inq-aw-sync'), 2000)
    expect('error' in r ? r.error : undefined, 'dispatch 不应因审计抛错而抛错').toBeUndefined()
    expect('value' in r ? r.value : null).toEqual({ delivered: 1, auditWriteFailures: 2 })
    expect(sent.map((s) => s.url)).toEqual(['https://good.partner.example/hook'])
    expect(attempts).toHaveLength(0) // 被替换的 audit 不经 harness 记录
  })

  it('审计 record 返回被拒的 promise：每次计 1；后面的审计与投递照常', async () => {
    const { hub, dispatch, sent, attempts } = harness({
      resolveWebhookHostIps: splitResolver,
      auditRecord: () => Promise.reject(new Error('audit rejected')),
    })
    const ctx = ctxFor('tenant-gb-aw-rej')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://good.partner.example/hook', secret: material('g') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-b.partner.example/hook', secret: material('b') })
    const r = await within(dispatch('tenant-gb-aw-rej', 'inq-aw-rej'), 2000)
    expect('error' in r ? r.error : undefined).toBeUndefined()
    expect('value' in r ? r.value : null).toEqual({ delivered: 1, auditWriteFailures: 2 })
    expect(sent.map((s) => s.url)).toEqual(['https://good.partner.example/hook'])
    expect(attempts.map((e) => meta(e).host)).toEqual(['private-a.partner.example', 'private-b.partner.example'])
  })

  it('只有部分审计失败：只计失败的那几次，成功写入不计', async () => {
    const { hub, dispatch, entries } = harness({
      resolveWebhookHostIps: splitResolver,
      auditRecord: async (entry) => {
        if (meta(entry).host === 'private-a.partner.example') throw new Error('audit down for a')
        entries.push(entry)
      },
    })
    const ctx = ctxFor('tenant-gb-aw-part')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://private-b.partner.example/hook', secret: material('b') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://good.partner.example/hook', secret: material('g') })
    const res = await dispatch('tenant-gb-aw-part', 'inq-aw-part')
    expect(res).toEqual({ delivered: 1, auditWriteFailures: 1 })
    expect(entries.map((e) => meta(e).host)).toEqual(['private-b.partner.example'])
  })

  it('delivery_failed 审计（发送器抛错）写入失败也计数', async () => {
    const { hub, dispatch, attempts } = harness({
      sender: async (...args) => {
        if ((args[0] as string).includes('broken')) throw new Error('ECONNRESET')
        return { status: 200 }
      },
      auditRecord: () => Promise.reject(new Error('audit rejected')),
    })
    const ctx = ctxFor('tenant-gb-aw-send')
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://broken.partner.example/hook', secret: material('x') })
    await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://good.partner.example/hook', secret: material('g') })
    const r = await within(dispatch('tenant-gb-aw-send', 'inq-aw-send'), 2000)
    expect('error' in r ? r.error : undefined).toBeUndefined()
    expect('value' in r ? r.value : null).toEqual({ delivered: 1, auditWriteFailures: 1 })
    expect(attempts.map((e) => e.action)).toEqual([FAILED_ACTION])
  })

  it('审计挂起到整体 deadline：计 1，dispatch 在 deadline 附近返回', async () => {
    const { hub, dispatch } = harness({
      resolveWebhookHostIps: splitResolver,
      auditRecord: () => never(),
      extraDeps: { webhookDispatchDeadlineMs: 50 },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-aw-hang'), { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    const r = await within(dispatch('tenant-gb-aw-hang', 'inq-aw-hang'), 2000)
    expect(r.settled, 'dispatch 应在 deadline 附近返回').toBe(true)
    expect('error' in r ? r.error : undefined).toBeUndefined()
    expect('value' in r ? r.value : null).toEqual({ delivered: 0, auditWriteFailures: 1 })
  })

  it('重放：同一事件 dispatch 3 次，每次只返回本次的失败数（不累加）', async () => {
    const { hub, dispatch } = harness({
      resolveWebhookHostIps: splitResolver,
      auditRecord: () => Promise.reject(new Error('audit rejected')),
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-aw-rp'), { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    for (let i = 0; i < 3; i += 1) {
      expect(await dispatch('tenant-gb-aw-rp', 'inq-aw-rp'), `第 ${i + 1} 次`).toEqual({ delivered: 0, auditWriteFailures: 1 })
    }
  })

  it('跨租户：A 租户的审计失败不计入 B 租户的 dispatch', async () => {
    const { hub, dispatch } = harness({
      resolveWebhookHostIps: splitResolver,
      auditRecord: async (entry) => {
        if (entry.tenantId === 'tenant-gb-aw-xa') throw new Error('audit down for A')
      },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-aw-xa'), { endpointUrl: 'https://private-a.partner.example/hook', secret: material('a') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-aw-xb'), { endpointUrl: 'https://private-b.partner.example/hook', secret: material('b') })
    expect(await dispatch('tenant-gb-aw-xa', 'inq-xa')).toEqual({ delivered: 0, auditWriteFailures: 1 })
    expect(await dispatch('tenant-gb-aw-xb', 'inq-xb')).toEqual({ delivered: 0, auditWriteFailures: 0 })
  })
})

// ------------------------------------------------------------------ 3. webhookDeniedCidrs 嵌入写法

describe('FU-M-I6-DNS-B-GROWTH-B · 1 webhookDeniedCidrs 用嵌入写法登记', () => {
  const EMBEDDED = ['::ffff:93.184.0.0/112', '64:ff9b::93.184.0.0/112', '2002:5db8::/32'] as const

  for (const cidr of EMBEDDED) {
    it(`${cidr}：注册纯 IPv4 字面量与 NAT64/6to4/映射写法字面量 → forbidden，段外照常登记`, async () => {
      const { hub, dispatch, sent } = harness({ extraDeps: { webhookDeniedCidrs: [cidr] } })
      const ctx = ctxFor(`tenant-gb-cidr-reg-${cidr.length}`)
      for (const url of [
        `https://${DENIED_IP}/hook`,
        'https://[::ffff:93.184.216.34]/hook',
        'https://[64:ff9b::5db8:d822]/hook',
        'https://[2002:5db8:d822::1]/hook',
      ]) {
        expect(await codeOf(() => hub.registerOutboundCrmWebhook(ctx, { endpointUrl: url, secret: material('d') })), url).toBe('forbidden')
      }
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: `https://${PUBLIC_IP}/hook`, secret: material('ok') })
      const res = await dispatch(ctx.tenantId, 'inq-cidr-reg')
      expect(res.delivered).toBe(1)
      expect(sent.map((s) => s.url)).toEqual([`https://${PUBLIC_IP}/hook`])
    })

    it(`${cidr}：主机名解析出段内纯 IPv4 → 不投递，审计 delivery_blocked（reason=forbidden）；段外主机照常投递`, async () => {
      const { hub, dispatch, sent, entries } = harness({
        resolveWebhookHostIps: async (host) => (host.startsWith('denied') ? [DENIED_IP] : [PUBLIC_IP]),
        extraDeps: { webhookDeniedCidrs: [cidr] },
      })
      const ctx = ctxFor(`tenant-gb-cidr-dns-${cidr.length}`)
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://denied.partner.example/hook', secret: material('d') })
      await hub.registerOutboundCrmWebhook(ctx, { endpointUrl: 'https://fine.partner.example/hook', secret: material('f') })
      const res = await dispatch(ctx.tenantId, 'inq-cidr-dns')
      expect(res.delivered).toBe(1)
      expect(sent.map((s) => s.url)).toEqual(['https://fine.partner.example/hook'])
      const blocked = entries.filter((e) => e.action === BLOCKED_ACTION && meta(e).host === 'denied.partner.example')
      expect(blocked).toHaveLength(1)
      expect(meta(blocked[0]).reason).toBe('forbidden')
      expect(blocked[0]?.tenantId).toBe(ctx.tenantId)
    })
  }

  it('解析结果是 NAT64 嵌入写法的段内地址也拦', async () => {
    const { hub, dispatch, sent } = harness({
      resolveWebhookHostIps: async () => ['64:ff9b::93.184.216.34'],
      extraDeps: { webhookDeniedCidrs: ['::ffff:93.184.0.0/112'] },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-cidr-n64'), { endpointUrl: 'https://n64.partner.example/hook', secret: material('n') })
    const res = await dispatch('tenant-gb-cidr-n64', 'inq-cidr-n64')
    expect(res.delivered).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('规约后前缀过小的配置（::ffff:0:0/96）：注册即 invalid_input（fail-closed）', async () => {
    const { hub } = harness({ extraDeps: { webhookDeniedCidrs: ['::ffff:0:0/96'] } })
    expect(
      await codeOf(() => hub.registerOutboundCrmWebhook(ctxFor('tenant-gb-cidr-bad'), { endpointUrl: 'https://ok.partner.example/hook', secret: material('o') })),
    ).toBe('invalid_input')
  })
})
