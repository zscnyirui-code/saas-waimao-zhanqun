// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-06 SSRF 防护接入真实出站调用方——D4 CRM 出站 Webhook。
// 调用方：packages/crm-inquiries/src/crm-contacts-impl.ts registerOutboundCrmWebhook / dispatchCrmWebhookEvent（商户填写的 endpointUrl）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”，
// 交叉评审 docs/engineering/reviews/M-I6-cross-review.md“I6-06 未接入调用方”。
// 约定：私网/回环/元数据/非 http(s) 的 endpointUrl 在注册时被拒（AppError('forbidden')，同步抛出或返回被拒的 Promise 均可），
// 且出站发送器 outboundWebhookSender 从不被以这些地址调用。全部用 IP 字面量或保留主机名，不依赖真实 DNS。
// 合成夹具，零真实商户或买家信息（J2-08）。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'webhook', 'signing', 'material', '0123456789'].join('-')

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-fix-i6', amountMicros: estimateMicrosUsd, currency: 'USD' }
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
    requestId: `req-fix-i6-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

function harness() {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      entries.push(entry)
    },
  }
  const now = () => new Date('2026-11-20T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit, walletForTenant, factsForTenant, now })
  const sent: Array<{ url: string; bodyJson: string }> = []
  const hub = createNotificationsAndCrmProHub({
    crm,
    mail: suite.mail,
    audit,
    walletForTenant,
    factsForTenant,
    signingSecret: SIGNING,
    channelSender: async () => ({ ok: true }),
    outboundWebhookSender: async (url, bodyJson) => {
      sent.push({ url, bodyJson })
      return { status: 200 }
    },
    now,
  })
  return { hub, sent }
}

/** 同步抛出与异步拒绝都接住，返回捕获到的错误（没有错误则为 undefined） */
async function captureRegister(fn: () => unknown): Promise<unknown> {
  try {
    await fn()
    return undefined
  } catch (err) {
    return err
  }
}

const BLOCKED_ENDPOINTS: Array<[string, string]> = [
  ['http://127.0.0.1/hook', 'IPv4 回环'],
  ['https://127.0.0.1:8443/hook', 'IPv4 回环带端口'],
  ['https://169.254.169.254/latest/meta-data/', '云元数据'],
  ['https://10.0.0.5/hook', 'RFC1918 10/8'],
  ['https://192.168.1.10/hook', 'RFC1918 192.168/16'],
  ['https://172.16.0.1/hook', 'RFC1918 172.16/12'],
  ['https://100.100.100.200/hook', '阿里云元数据'],
  ['https://[::1]/hook', 'IPv6 回环'],
  ['https://[::ffff:169.254.169.254]/hook', 'IPv4 映射元数据'],
  ['https://[64:ff9b::a9fe:a9fe]/hook', 'NAT64 元数据'],
  ['https://[fe80::1]/hook', 'IPv6 链路本地'],
  ['https://[fd00::1]/hook', 'IPv6 ULA'],
  ['https://2130706433/hook', '十进制回环'],
  ['https://0x7f000001/hook', '十六进制回环'],
  ['https://localhost/hook', 'localhost'],
  ['https://metadata.google.internal/computeMetadata/v1/', 'GCP 元数据主机名'],
  ['file:///etc/passwd', 'file 协议'],
  ['gopher://hook.partner.example:70/_x', 'gopher 协议'],
  ['ftp://hook.partner.example/x', 'ftp 协议'],
]

describe('FIX-M-I6 · I6-06 接入：CRM 出站 Webhook 注册与投递经过 SSRF 检查', () => {
  for (const [endpointUrl, label] of BLOCKED_ENDPOINTS) {
    it(`注册 ${endpointUrl}（${label}）被拒：AppError(forbidden)，投递时发送器不被调用`, async () => {
      const { hub, sent } = harness()
      const owner = ctxFor('tenant-fix-i6-alpha')
      const err = await captureRegister(() => hub.registerOutboundCrmWebhook(owner, { endpointUrl, secret: ['whsec', 'fixi6', 'alpha', '000111'].join('-') }))
      expect(err, label).toBeInstanceOf(AppError)
      expect((err as AppError).code, label).toBe('forbidden')

      const res = await hub.dispatchCrmWebhookEvent('tenant-fix-i6-alpha', 'inquiry.created', { inquiryId: 'inq-fix-i6-1' })
      expect(res.delivered, label).toBe(0)
      expect(
        sent.map((s) => s.url),
        label,
      ).not.toContain(endpointUrl)
      expect(sent, label).toHaveLength(0)
    })
  }

  it('一个私网地址被拒不影响同租户已注册的公网地址：只投递到公网地址', async () => {
    const { hub, sent } = harness()
    const owner = ctxFor('tenant-fix-i6-alpha')
    await hub.registerOutboundCrmWebhook(owner, {
      endpointUrl: 'https://93.184.216.34/crm-hook',
      secret: ['whsec', 'fixi6', 'pub', '222333'].join('-'),
    })
    const err = await captureRegister(() =>
      hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://10.1.2.3/crm-hook', secret: ['whsec', 'fixi6', 'priv', '444555'].join('-') }),
    )
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('forbidden')

    const res = await hub.dispatchCrmWebhookEvent('tenant-fix-i6-alpha', 'inquiry.created', { inquiryId: 'inq-fix-i6-2' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://93.184.216.34/crm-hook'])
  })

  it('跨租户：A 租户注册的 Webhook 不会收到 B 租户的事件', async () => {
    const { hub, sent } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-fix-i6-alpha'), {
      endpointUrl: 'https://93.184.216.34/alpha-hook',
      secret: ['whsec', 'fixi6', 'alpha', '666777'].join('-'),
    })
    const res = await hub.dispatchCrmWebhookEvent('tenant-fix-i6-beta', 'inquiry.created', { inquiryId: 'inq-fix-i6-beta' })
    expect(res.delivered).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('重放：同一租户重复注册同一 endpointUrl 多次，一个事件只投递一次', async () => {
    const { hub, sent } = harness()
    const owner = ctxFor('tenant-fix-i6-alpha')
    const secret = ['whsec', 'fixi6', 'replay', '888999'].join('-')
    for (let i = 0; i < 3; i += 1) {
      try {
        await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://93.184.216.34/replay-hook', secret })
      } catch (err) {
        // 允许实现对重复注册返回 conflict，但不能产生重复投递
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('conflict')
      }
    }
    const res = await hub.dispatchCrmWebhookEvent('tenant-fix-i6-alpha', 'inquiry.created', { inquiryId: 'inq-fix-i6-replay' })
    expect(res.delivered).toBe(1)
    expect(sent.filter((s) => s.url === 'https://93.184.216.34/replay-hook')).toHaveLength(1)
  })
})
