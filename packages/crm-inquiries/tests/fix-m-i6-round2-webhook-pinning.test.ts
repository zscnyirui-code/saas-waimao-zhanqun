// FIX-M-I6 第二轮独立验收测试（J2-03，非实现方编写）：CRM 出站 Webhook 解析后复核与 IP 固定（防 DNS 重绑定）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”；
// 修复后独立安全审查 M2（解析失败/私网结果必须 fail-closed）、M3（投递前复核过的 IP 必须交给发送器固定使用，不能让发送器再解析一次）。
// 约定（接口）：
//   - outboundWebhookSender 的第 4 个参数为投递目标 { href: string; pinnedIps: readonly string[] }：
//       href 是 new URL(endpointUrl).href 规范化后的地址；pinnedIps 是本次投递前复核通过的公网 IP（主机名端点取解析器结果，IP 字面量端点取该 IP）。
//     前 3 个参数保持不变（已锁定的 fix-m-i6-webhook-ssrf.test.ts 断言第 1 个参数等于注册时的 endpointUrl）。
//   - 每次投递对每个主机名端点只调用 resolveWebhookHostIps 一次；发送器只能连 pinnedIps，不再自行解析。
//   - 解析器抛错、返回空数组、返回任一非公网地址：该端点本次不投递，发送器不被调用。
// 说明：“未注入解析器时回退到 node:dns”这条约定与已锁定的 pkg32-a6-d2-d3-d4.test.ts（未注入解析器、向 *.merchant-test.example 投递 2 次）冲突，
// 本文件不写，见交接说明。全部用注入的假解析器，不做真实 DNS。合成夹具，零真实商户或买家信息（J2-08）。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'round2', 'webhook', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const PUBLIC_IP_2 = '93.184.216.35'

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-r2', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-r2-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

interface SentCall {
  readonly url: string
  readonly bodyJson: string
  readonly signatureHeader: string
  readonly target: { readonly href?: string; readonly pinnedIps?: readonly string[] } | undefined
}

function harness(resolve: (host: string) => Promise<readonly string[]>) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const audit: AuditSink = { async record() {} }
  const now = () => new Date('2026-12-03T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit, walletForTenant, factsForTenant, now })
  const sent: SentCall[] = []
  const resolverCalls: string[] = []
  const sender = async (...args: unknown[]) => {
    const [url, bodyJson, signatureHeader, target] = args as [string, string, string, SentCall['target']]
    sent.push({ url, bodyJson, signatureHeader, target })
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
    outboundWebhookSender: sender as (url: string, bodyJson: string, signatureHeader: string) => Promise<{ status: number }>,
    resolveWebhookHostIps: async (host: string) => {
      resolverCalls.push(host)
      return resolve(host)
    },
    now,
  })
  return { hub, sent, resolverCalls }
}

const secret = (tag: string) => ['whsec', 'r2', tag, '123456'].join('-')

describe('FIX-M-I6 第二轮 · M3 发送器拿到复核过的固定 IP', () => {
  it('主机名端点：解析器只调用一次，发送器第 4 个参数带规范化 href 与解析出的公网 pinnedIps', async () => {
    const { hub, sent, resolverCalls } = harness(async () => [PUBLIC_IP, PUBLIC_IP_2])
    const endpointUrl = 'https://hook.partner.example/crm'
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl, secret: secret('a') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-1' })
    expect(res.delivered).toBe(1)
    expect(resolverCalls).toEqual(['hook.partner.example'])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(endpointUrl)
    expect(sent[0]?.target, '发送器没有拿到投递目标（第 4 个参数）').toBeDefined()
    expect(sent[0]?.target?.href).toBe(new URL(endpointUrl).href)
    const pinned = sent[0]?.target?.pinnedIps ?? []
    expect(pinned.length).toBeGreaterThan(0)
    for (const ip of pinned) expect([PUBLIC_IP, PUBLIC_IP_2]).toContain(ip)
  })

  it('DNS 重绑定：解析器第一次返回公网、之后返回 127.0.0.1，本次投递 pinnedIps 仍是第一次的公网 IP 且解析器只调用一次', async () => {
    let n = 0
    const { hub, sent, resolverCalls } = harness(async () => (n++ === 0 ? [PUBLIC_IP] : ['127.0.0.1']))
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl: 'https://rebind.partner.example/hook', secret: secret('rb') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-rebind' })
    expect(res.delivered).toBe(1)
    expect(resolverCalls).toHaveLength(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(sent[0]?.target?.pinnedIps ?? []).not.toContain('127.0.0.1')

    // 下一次投递重新解析，此时解析到回环：不投递，发送器不再被调用
    const res2 = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-rebind-2' })
    expect(res2.delivered).toBe(0)
    expect(resolverCalls).toHaveLength(2)
    expect(sent).toHaveLength(1)
  })

  it('IP 字面量端点：pinnedIps 就是该 IP，href 为规范化地址', async () => {
    const { hub, sent } = harness(async () => [PUBLIC_IP_2])
    const endpointUrl = `https://${PUBLIC_IP}/crm-hook`
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl, secret: secret('lit') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-lit' })
    expect(res.delivered).toBe(1)
    expect(sent[0]?.target?.href).toBe(new URL(endpointUrl).href)
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
  })

  it('大小写主机名与默认端口：解析与 href 都用规范化主机名', async () => {
    const { hub, sent, resolverCalls } = harness(async () => [PUBLIC_IP])
    const endpointUrl = 'https://Hook.Partner.EXAMPLE:443/crm?src=r2'
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl, secret: secret('case') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-case' })
    expect(res.delivered).toBe(1)
    expect(resolverCalls).toEqual(['hook.partner.example'])
    expect(sent[0]?.target?.href).toBe('https://hook.partner.example/crm?src=r2')
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
  })
})

describe('FIX-M-I6 第二轮 · M2 解析后复核 fail-closed（注入解析器）', () => {
  const failing: Array<[string, (host: string) => Promise<readonly string[]>]> = [
    [
      '解析失败（抛错）',
      async () => {
        throw new Error('ENOTFOUND')
      },
    ],
    ['解析结果为空', async () => []],
    ['解析到云元数据 169.254.169.254', async () => ['169.254.169.254']],
    ['解析到回环 127.0.0.1', async () => ['127.0.0.1']],
    ['解析到 IPv4 映射回环 ::ffff:127.0.0.1', async () => ['::ffff:127.0.0.1']],
    ['公网与私网混合', async () => [PUBLIC_IP, '10.0.0.8']],
    ['解析结果不是 IP', async () => ['not-an-ip']],
  ]
  for (const [label, resolve] of failing) {
    it(`${label}：不投递，发送器不被调用`, async () => {
      const { hub, sent } = harness(resolve)
      await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl: 'https://hook.partner.example/crm', secret: secret('f') })
      const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-fail' })
      expect(res.delivered, label).toBe(0)
      expect(sent, label).toHaveLength(0)
    })
  }

  it('跨租户：B 租户端点解析到私网被拒，不影响 A 租户投递；A 的事件不会发到 B 的端点', async () => {
    const { hub, sent } = harness(async (host) => (host === 'a.partner.example' ? [PUBLIC_IP] : ['192.168.0.9']))
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl: 'https://a.partner.example/hook', secret: secret('ta') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-b'), { endpointUrl: 'https://b.partner.example/hook', secret: secret('tb') })

    const resB = await hub.dispatchCrmWebhookEvent('tenant-r2-b', 'inquiry.created', { inquiryId: 'inq-r2-b' })
    expect(resB.delivered).toBe(0)
    expect(sent).toHaveLength(0)

    const resA = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-a' })
    expect(resA.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://a.partner.example/hook'])
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(sent[0]?.bodyJson).toContain('tenant-r2-a')
    expect(sent[0]?.bodyJson).not.toContain('tenant-r2-b')
  })

  it('重放：同一端点重复注册 3 次，一次投递只解析一次、只发送一次', async () => {
    const { hub, sent, resolverCalls } = harness(async () => [PUBLIC_IP])
    for (let i = 0; i < 3; i += 1) {
      try {
        await hub.registerOutboundCrmWebhook(ctxFor('tenant-r2-a'), { endpointUrl: 'https://hook.partner.example/replay', secret: secret('rp') })
      } catch {
        // 允许对重复注册返回 conflict
      }
    }
    const res = await hub.dispatchCrmWebhookEvent('tenant-r2-a', 'inquiry.created', { inquiryId: 'inq-r2-replay' })
    expect(res.delivered).toBe(1)
    expect(sent).toHaveLength(1)
    expect(resolverCalls).toHaveLength(1)
  })
})
