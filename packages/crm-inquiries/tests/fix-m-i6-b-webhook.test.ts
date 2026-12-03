// FIX-M-I6-B 独立验收测试（J2-03，非实现方编写）：CRM 出站 Webhook 的明文 http、规范化去重与投递被拦审计。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”、
// I6-05“传输加密、日志里没有明文密钥”；M-I6 修复后安全审查低级余项：
//   a) 出站 Webhook 允许明文 http，签名与询盘数据走明文；
//   b) 重复注册只比对原串与 href，主机名大小写、结尾点、默认端口、片段写法可绕过去重造成重复投递；
//   c) 投递时复核不通过（解析到私网或解析失败）静默跳过，没有审计留痕。
// 约定（接口）：
//   - registerOutboundCrmWebhook 只接受 https；http 端点抛 AppError，code 为 'forbidden' 或 'validation_failed'（同步抛出或被拒的 Promise 均可）。
//   - 同一租户内按规范化地址判重：主机名小写、去掉结尾点、去掉默认端口 443、忽略 #片段；路径或查询串不同视为不同端点；
//     重复时抛 AppError('conflict')。不同租户之间互不影响。
//   - 投递时复核不通过：发送器不被调用，并经 deps.audit.record 写一条 { tenantId, action: 'crm.webhook.delivery_blocked', metadata.host }，
//     该记录不含 webhook 签名密钥，也不含端点 URL 查询串里的令牌；正常投递成功不写这条审计。
// 全部用注入的假解析器，不做真实 DNS。合成夹具，零真实商户或买家信息（J2-08）。密钥与令牌运行时拼接，避免被密钥扫描误报。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'b', 'webhook', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const TENANT_A = 'tenant-i6b-alpha'
const TENANT_B = 'tenant-i6b-beta'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-i6b', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-i6b-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

type ResolverMode = { kind: 'ips'; ips: readonly string[] } | { kind: 'throw' }

function harness(initial: ResolverMode = { kind: 'ips', ips: [PUBLIC_IP] }) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const audits: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      audits.push(entry)
    },
  }
  const now = () => new Date('2026-12-03T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit, walletForTenant, factsForTenant, now })
  const sent: Array<{ url: string }> = []
  const state = { mode: initial }
  const sender = async (url: string) => {
    sent.push({ url })
    return { status: 200 }
  }
  const hub = createNotificationsAndCrmProHub({
    crm,
    mail: suite.mail,
    audit,
    walletForTenant,
    factsForTenant,
    signingSecret: SIGNING,
    channelSender: async () => ({ ok: true }),
    outboundWebhookSender: sender,
    resolveWebhookHostIps: async () => {
      const m = state.mode
      if (m.kind === 'throw') throw new Error('ENOTFOUND (synthetic)')
      return m.ips
    },
    now,
  })
  return { hub, sent, audits, state }
}

/** 同步抛错与被拒的 Promise 都捕获下来 */
async function capture(fn: () => unknown): Promise<unknown> {
  try {
    await fn()
    return undefined
  } catch (err) {
    return err
  }
}

const secret = (tag: string) => ['whsec', 'i6b', tag, '246810'].join('-')

// ---------------------------------------------------------------- a) 明文 http

describe('FIX-M-I6-B · a) 出站 Webhook 不接受明文 http', () => {
  it('注册 http://hook.partner.example/crm（解析为公网）被拒，投递数为 0、发送器未被调用', async () => {
    const { hub, sent } = harness()
    const err = await capture(() =>
      hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: 'http://hook.partner.example/crm', secret: secret('http') }),
    )
    expect(err, 'http 端点注册没有被拒').toBeInstanceOf(AppError)
    expect(['forbidden', 'validation_failed']).toContain((err as AppError).code)

    const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-http' })
    expect(res.delivered).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('大写协议 HTTP:// 同样被拒', async () => {
    const { hub } = harness()
    const err = await capture(() =>
      hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: 'HTTP://hook.partner.example/crm', secret: secret('HTTP') }),
    )
    expect(err).toBeInstanceOf(AppError)
    expect(['forbidden', 'validation_failed']).toContain((err as AppError).code)
  })

  it('对照：https 同地址可以注册并投递成功', async () => {
    const { hub, sent } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: 'https://hook.partner.example/crm', secret: secret('https') })
    const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-https' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://hook.partner.example/crm'])
  })
})

// ---------------------------------------------------------------- b) 规范化去重

describe('FIX-M-I6-B · b) 重复注册按规范化地址判定', () => {
  const BASE = 'https://hook.partner.example/crm'
  const SAME: Array<[string, string]> = [
    ['https://HOOK.Partner.example/crm', '主机名大小写'],
    ['https://hook.partner.example./crm', '主机名结尾点'],
    ['https://hook.partner.example:443/crm', '显式默认端口 443'],
    ['https://hook.partner.example/crm#frag', '带 #片段'],
  ]

  for (const [variant, label] of SAME) {
    it(`已注册 ${BASE} 后再注册 ${variant}（${label}）：AppError(conflict)，事件只投递一次`, async () => {
      const { hub, sent } = harness()
      const owner = ctxFor(TENANT_A)
      await hub.registerOutboundCrmWebhook(owner, { endpointUrl: BASE, secret: secret('base') })
      const err = await capture(() => hub.registerOutboundCrmWebhook(owner, { endpointUrl: variant, secret: secret('dup') }))
      expect(err, `${label} 绕过了去重`).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('conflict')

      const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-dup' })
      expect(res.delivered).toBe(1)
      expect(sent).toHaveLength(1)
    })
  }

  it('所有等价写法连续重放注册：只有第一次生效，一个事件只投递一次', async () => {
    const { hub, sent } = harness()
    const owner = ctxFor(TENANT_A)
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: BASE, secret: secret('base') })
    for (let round = 0; round < 3; round += 1) {
      for (const [variant] of SAME) {
        const err = await capture(() => hub.registerOutboundCrmWebhook(owner, { endpointUrl: variant, secret: secret(`r${round}`) }))
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('conflict')
      }
      const again = await capture(() => hub.registerOutboundCrmWebhook(owner, { endpointUrl: BASE, secret: secret('base') }))
      expect((again as AppError).code).toBe('conflict')
    }
    const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-replay' })
    expect(res.delivered).toBe(1)
    expect(sent).toHaveLength(1)
  })

  it('路径或查询串不同的地址可以注册，各投递一次', async () => {
    const { hub, sent } = harness()
    const owner = ctxFor(TENANT_A)
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: BASE, secret: secret('base') })
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://hook.partner.example/crm2', secret: secret('crm2') })
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://hook.partner.example/crm?v=2', secret: secret('v2') })
    const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-distinct' })
    expect(res.delivered).toBe(3)
    expect(sent).toHaveLength(3)
  })

  it('跨租户：另一个租户注册同一地址可以，且各自事件只投递给自己的端点', async () => {
    const { hub, sent } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: BASE, secret: secret('a') })
    await hub.registerOutboundCrmWebhook(ctxFor(TENANT_B), { endpointUrl: BASE, secret: secret('b') })
    const resB = await hub.dispatchCrmWebhookEvent(TENANT_B, 'inquiry.created', { inquiryId: 'inq-i6b-b' })
    expect(resB.delivered).toBe(1)
    expect(sent).toHaveLength(1)
    const resOther = await hub.dispatchCrmWebhookEvent('tenant-i6b-gamma', 'inquiry.created', { inquiryId: 'inq-i6b-c' })
    expect(resOther.delivered).toBe(0)
    expect(sent).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- c) 投递被拦留审计

describe('FIX-M-I6-B · c) 投递时复核不通过：不发送并写审计', () => {
  const TOKEN = ['tok', 'I6b', 'q9Z', 'x7Lm', 'P2wR', 'k5Vn', 'aab'].join('')
  const HOOK_SECRET = ['whsec', 'i6b', 'audit', 'Zx81Qp'].join('-')
  const ENDPOINT = `https://hook.partner.example/crm?token=${TOKEN}`

  it('夹具自检：令牌长 24 字符', () => {
    expect(TOKEN).toHaveLength(24)
  })

  const BLOCKS: Array<[string, ResolverMode]> = [
    ['解析器改为返回私网 10.0.0.5', { kind: 'ips', ips: ['10.0.0.5'] }],
    ['解析器改为返回公网与回环混合', { kind: 'ips', ips: [PUBLIC_IP, '127.0.0.1'] }],
    ['解析器改为抛错', { kind: 'throw' }],
  ]

  for (const [label, mode] of BLOCKS) {
    it(`${label}：发送器不被调用，审计 ${BLOCKED_ACTION} 一条，不含密钥与令牌`, async () => {
      const { hub, sent, audits, state } = harness()
      await hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: ENDPOINT, secret: HOOK_SECRET })
      state.mode = mode
      const before = audits.length
      const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-blocked' })
      expect(res.delivered).toBe(0)
      expect(sent).toHaveLength(0)

      const blocked = audits.slice(before).filter((a) => a.action === BLOCKED_ACTION)
      expect(blocked, '投递被拦没有写审计').toHaveLength(1)
      const entry = blocked[0] as AuditEntry
      expect(entry.tenantId).toBe(TENANT_A)
      expect(entry.metadata?.host).toBe('hook.partner.example')
      const json = JSON.stringify(entry)
      expect(json, '审计记录含 webhook 密钥').not.toContain(HOOK_SECRET)
      expect(json, '审计记录含查询串令牌').not.toContain(TOKEN)
    })
  }

  it('对照：正常投递成功不产生 delivery_blocked 审计', async () => {
    const { hub, sent, audits } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: ENDPOINT, secret: HOOK_SECRET })
    const res = await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-ok' })
    expect(res.delivered).toBe(1)
    expect(sent).toHaveLength(1)
    expect(audits.filter((a) => a.action === BLOCKED_ACTION)).toHaveLength(0)
  })

  it('跨租户：A 租户的端点被拦，审计只记在 A 租户名下；B 租户投递不产生 A 的审计', async () => {
    const { hub, audits, state } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor(TENANT_A), { endpointUrl: ENDPOINT, secret: HOOK_SECRET })
    state.mode = { kind: 'ips', ips: ['10.0.0.5'] }
    await hub.dispatchCrmWebhookEvent(TENANT_B, 'inquiry.created', { inquiryId: 'inq-i6b-b-only' })
    expect(audits.filter((a) => a.action === BLOCKED_ACTION)).toHaveLength(0)
    await hub.dispatchCrmWebhookEvent(TENANT_A, 'inquiry.created', { inquiryId: 'inq-i6b-a' })
    const blocked = audits.filter((a) => a.action === BLOCKED_ACTION)
    expect(blocked).toHaveLength(1)
    expect(blocked.every((a) => a.tenantId === TENANT_A)).toBe(true)
  })
})
