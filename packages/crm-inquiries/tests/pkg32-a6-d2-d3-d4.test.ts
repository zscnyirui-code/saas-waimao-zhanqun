// PKG-32 独立验收测试（J2-03）：A6 14类事件六渠道通知中心 + D2-06 内部协作 + D3 双语回复/附件/线程归并/WA24h窗/跟进草稿 + D4 客户分级黑名单/公司聚合/筛选导出/Webhook/PII级联擦除。
// 全部测试夹具均为合成数据，零真实商户或买家隐私信息（J2-08）。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, ErrorCode, FactReader, FactRecord, Role, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type {
  CrmInquiriesDeps,
  CrmInquiriesService,
  InquirySubmissionInput,
  NotificationChannelKind,
  NotificationsAndCrmProDeps,
  NotificationsAndCrmProHub,
} from '../src/index.ts'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, STANDARD_NOTIFICATION_EVENTS } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'pkg32-test-signing-secret-0123456789abcdef'

const FACT_MOQ_UUID = '11111111-1111-4111-8111-111111111201'
const FACT_CERT_UUID = '11111111-1111-4111-8111-111111111202'
const FACT_DRAFT_UUID = '11111111-1111-4111-8111-111111111203'
const FACT_EXPIRED_UUID = '11111111-1111-4111-8111-111111111204'
const FACT_OTHER_TENANT_UUID = '22222222-2222-4222-8222-222222222301'
const FACT_MISSING_UUID = '99999999-9999-4999-8999-999999999998'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createTestWalletStore() {
  const balances = new Map<string, number>()
  const activeHolds = new Map<string, { readonly tenantId: string; readonly amountMicros: number }>()
  let holdSeq = 0

  const setBalance = (tenantId: string, micros: number) => {
    balances.set(tenantId, micros)
  }

  const getBalance = (tenantId: string): number => balances.get(tenantId) ?? 0

  const walletForTenant = (tenantId: string): WalletGate => ({
    async hold({ estimateMicrosUsd }) {
      const avail = balances.get(tenantId) ?? 0
      if (avail < estimateMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - estimateMicrosUsd)
      holdSeq += 1
      const holdId = `hold-${tenantId}-${holdSeq}`
      activeHolds.set(holdId, { tenantId, amountMicros: estimateMicrosUsd })
      return { holdId, amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle({ holdId, actualMicrosUsd }) {
      const held = activeHolds.get(holdId)
      if (!held) return
      activeHolds.delete(holdId)
      const diff = held.amountMicros - actualMicrosUsd
      balances.set(held.tenantId, (balances.get(held.tenantId) ?? 0) + diff)
    },
    async release({ holdId }) {
      const held = activeHolds.get(holdId)
      if (!held) return
      activeHolds.delete(holdId)
      balances.set(held.tenantId, (balances.get(held.tenantId) ?? 0) + held.amountMicros)
    },
    async charge({ costMicrosUsd }) {
      const avail = balances.get(tenantId) ?? 0
      if (avail < costMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - costMicrosUsd)
    },
    async available() {
      return { availableMicros: balances.get(tenantId) ?? 0, currency: 'USD' }
    },
  })

  return { balances, setBalance, getBalance, walletForTenant }
}

function createTestFactStore() {
  const byTenant = new Map<string, Map<string, FactRecord>>()

  const putFact = (tenantId: string, fact: FactRecord) => {
    let store = byTenant.get(tenantId)
    if (!store) {
      store = new Map<string, FactRecord>()
      byTenant.set(tenantId, store)
    }
    store.set(fact.id, fact)
  }

  const factsForTenant = (tenantId: string): FactReader => ({
    async getMany(ids: readonly string[]) {
      const store = byTenant.get(tenantId) ?? new Map<string, FactRecord>()
      const out = new Map<string, FactRecord>()
      for (const id of ids) {
        const rec = store.get(id)
        if (rec) out.set(id, rec)
      }
      return out
    },
    async confirmedFor(subjectType, subjectId) {
      const store = byTenant.get(tenantId) ?? new Map<string, FactRecord>()
      return [...store.values()].filter((f) => f.status === 'CONFIRMED' && f.subjectType === subjectType && f.subjectId === subjectId)
    },
  })

  return { putFact, factsForTenant }
}

function createTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: 'tenant-alpha',
    userId: 'user-owner-1',
    membershipId: 'mem-owner-1',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: 'req-pkg32-1',
    ip: '198.51.100.10',
    country: 'US',
    ...overrides,
  }
}

function createMemberContext(tenantId: string, userId: string, role: Role): TenantContext {
  return createTenantContext({
    tenantId,
    userId,
    membershipId: `mem-${userId}`,
    role,
    requestId: `req-${userId}`,
  })
}

interface ChannelCallLog {
  readonly channel: NotificationChannelKind
  readonly recipient: string
  readonly payload: string
}

interface WebhookCallLog {
  readonly url: string
  readonly bodyJson: string
  readonly signatureHeader: string
}

function createPkg32Harness(opts?: {
  readonly initialNowIso?: string
  readonly channelBehavior?: (channel: NotificationChannelKind, recipient: string, payload: string) => boolean | Promise<boolean>
  readonly webhookStatus?: number
}) {
  let currentNowMs = Date.parse(opts?.initialNowIso ?? '2026-11-15T10:00:00.000Z')
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const audit = createTestAuditSink()
  const wallet = createTestWalletStore()
  const facts = createTestFactStore()
  const channelCalls: ChannelCallLog[] = []
  const webhookCalls: WebhookCallLog[] = []

  wallet.setBalance('tenant-alpha', 10_000_000)
  wallet.setBalance('tenant-beta', 10_000_000)

  const crmDeps: CrmInquiriesDeps = {
    mail: suite.mail,
    audit,
    walletForTenant: wallet.walletForTenant,
    factsForTenant: facts.factsForTenant,
    now: () => new Date(currentNowMs),
  }

  const crm: CrmInquiriesService = createCrmInquiriesService(crmDeps)

  const hubDeps: NotificationsAndCrmProDeps = {
    crm,
    mail: suite.mail,
    audit,
    walletForTenant: wallet.walletForTenant,
    factsForTenant: facts.factsForTenant,
    signingSecret: TEST_SIGNING_SECRET,
    channelSender: async (channel, recipient, payload) => {
      channelCalls.push({ channel, recipient, payload })
      const ok = opts?.channelBehavior ? await opts.channelBehavior(channel, recipient, payload) : true
      return { ok }
    },
    outboundWebhookSender: async (url, bodyJson, signatureHeader) => {
      webhookCalls.push({ url, bodyJson, signatureHeader })
      return { status: opts?.webhookStatus ?? 200 }
    },
    // FIX-M-I6-DNS（所有者 2026-12-03 批准解锁）：未注入解析器时默认走真实 DNS 复核；测试不许联网，这里注入固定返回公网 IP 的假解析器。
    resolveWebhookHostIps: async () => ['93.184.216.34'],
    now: () => new Date(currentNowMs),
  }

  const hub: NotificationsAndCrmProHub = createNotificationsAndCrmProHub(hubDeps)

  const setNowIso = (iso: string) => {
    currentNowMs = Date.parse(iso)
  }

  const advanceMinutes = (minutes: number) => {
    currentNowMs += minutes * 60 * 1000
  }

  return {
    crm,
    hub,
    suite,
    audit,
    wallet,
    facts,
    channelCalls,
    webhookCalls,
    setNowIso,
    advanceMinutes,
    now: () => new Date(currentNowMs),
  }
}

function buildSyntheticInquiry(overrides?: Partial<InquirySubmissionInput>): InquirySubmissionInput {
  return {
    tenantId: 'tenant-alpha',
    idempotencyKey: 'idem-pkg32-001',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Lena Meyer',
    buyerEmail: 'lena.meyer@acme-lighting.de',
    buyerPhone: '+491700001122',
    companyName: 'Acme Lighting GmbH',
    message: 'We need 600 pcs of IP65 Linear LED Highbay 150W with CE datasheet and delivery time to Hamburg.',
    productIds: ['prod-led-highbay-150w'],
    requestedQuantity: 600,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.81',
    resolvedCountryCode: 'DE',
    utmSource: 'organic',
    landingPath: '/products/led-highbay-150w',
    ...overrides,
  }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCodes?: ErrorCode | readonly ErrorCode[]): Promise<AppError> {
  const allowed = expectedCodes === undefined ? null : Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes]
  try {
    await fn()
    expect.fail(`expected AppError(${allowed ? allowed.join('|') : 'any'}) to be thrown`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    if (allowed) {
      expect(allowed).toContain(appErr.code)
    }
    return appErr
  }
}

describe('@platform/crm-inquiries PKG-32 (A6 / D2-06 / D3 / D4)', () => {
  describe('A6 14类事件六渠道通知中心（免打扰时区+安全穿透、合并窗口、回退链、WhatsApp计费保护、出站脱敏与15分钟一次性短链）', () => {
    it('1. A6-01 / A6-03 listRegisteredEventCatalog 完整返回全部 14 类标准事件，准确区分安全事件与可合并事件', () => {
      const { hub } = createPkg32Harness()
      const catalog = hub.listRegisteredEventCatalog()

      expect(catalog).toHaveLength(14)
      expect(new Set(catalog.map((item) => item.code))).toEqual(new Set(STANDARD_NOTIFICATION_EVENTS))

      const byCode = new Map(catalog.map((item) => [item.code, item]))
      expect(byCode.get('SECURITY_NEW_DEVICE_LOGIN')?.isSecurityCritical).toBe(true)
      expect(byCode.get('SECURITY_OWNERSHIP_TRANSFER')?.isSecurityCritical).toBe(true)
      expect(byCode.get('SECURITY_NEW_DEVICE_LOGIN')?.batchable).toBe(false)
      expect(byCode.get('SECURITY_OWNERSHIP_TRANSFER')?.batchable).toBe(false)

      expect(byCode.get('SITE_PUBLISH_COMPLETED')?.isSecurityCritical).toBe(false)
      expect(byCode.get('QUOTE_BUYER_VIEWED')?.isSecurityCritical).toBe(false)
      expect(catalog.some((item) => !item.isSecurityCritical && item.batchable)).toBe(true)
    })

    it('2. A6-04 按成员个人时区计算免打扰窗口（含跨午夜 22 -> 8）：普通通知延后，安全事件强制穿透立即送达', async () => {
      // UTC 15:30 对应 Asia/Shanghai (UTC+8) 当地 23:30，处于 22 -> 8 跨午夜免打扰窗口内
      const { hub, setNowIso } = createPkg32Harness({ initialNowIso: '2026-11-15T15:30:00.000Z' })

      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-shanghai-1',
        locale: 'zh-CN',
        timeZone: 'Asia/Shanghai',
        preferredChannels: ['EMAIL'],
        dndStartHourLocal: 22,
        dndEndHourLocal: 8,
      })

      const deferredNight = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-shanghai-1',
        recipientEmail: 'owner.shanghai@merchant-test.example',
        eventCode: 'SITE_PUBLISH_COMPLETED',
        rawSubjectName: 'Acme Site v3',
      })
      expect(deferredNight.status).toBe('DEFERRED_DND')
      expect(deferredNight.bypassedDndForSecurity).toBe(false)
      expect(deferredNight.deliveredChannel).toBeNull()

      // 推进到 UTC 22:30 -> Asia/Shanghai 次日凌晨 06:30，仍处于 22 -> 8 跨午夜窗口内
      setNowIso('2026-11-15T22:30:00.000Z')
      const deferredEarlyMorning = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-shanghai-1',
        recipientEmail: 'owner.shanghai@merchant-test.example',
        eventCode: 'SITE_PUBLISH_COMPLETED',
        rawSubjectName: 'Acme Site v4',
      })
      expect(deferredEarlyMorning.status).toBe('DEFERRED_DND')
      expect(deferredEarlyMorning.bypassedDndForSecurity).toBe(false)

      // 安全关键事件在免打扰时段内必须强制穿透立即送达
      const securityBypass = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-shanghai-1',
        recipientEmail: 'owner.shanghai@merchant-test.example',
        eventCode: 'SECURITY_NEW_DEVICE_LOGIN',
        rawSubjectName: 'Chrome on Windows',
      })
      expect(securityBypass.status).toBe('DELIVERED')
      expect(securityBypass.bypassedDndForSecurity).toBe(true)
      expect(securityBypass.deliveredChannel).toBe('EMAIL')

      // 推进到 UTC 次日 03:00 -> Asia/Shanghai 11:00（免打扰窗口外），普通通知恢复正常送达
      setNowIso('2026-11-16T03:00:00.000Z')
      const normalDaytime = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-shanghai-1',
        recipientEmail: 'owner.shanghai@merchant-test.example',
        eventCode: 'SITE_PUBLISH_COMPLETED',
        rawSubjectName: 'Acme Site v5',
      })
      expect(normalDaytime.status).toBe('DELIVERED')
      expect(normalDaytime.bypassedDndForSecurity).toBe(false)
    })

    it('3. A6-05 合并窗口（coalesceWindowMs）：短时间多条同类非紧急通知进入 BATCH_QUEUED，flushCoalescedNotifications 合并单次发送', async () => {
      const { hub, channelCalls, suite } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })

      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-digest-1',
        locale: 'en',
        timeZone: 'UTC',
        preferredChannels: ['TELEGRAM', 'EMAIL'],
      })

      const r1 = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-digest-1',
        recipientEmail: 'digest@merchant-test.example',
        eventCode: 'QUOTE_BUYER_VIEWED',
        rawSubjectName: 'Quote #101',
        coalesceWindowMs: 300_000,
      })
      const r2 = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-digest-1',
        recipientEmail: 'digest@merchant-test.example',
        eventCode: 'QUOTE_BUYER_VIEWED',
        rawSubjectName: 'Quote #102',
        coalesceWindowMs: 300_000,
      })
      const r3 = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-digest-1',
        recipientEmail: 'digest@merchant-test.example',
        eventCode: 'QUOTE_BUYER_VIEWED',
        rawSubjectName: 'Quote #103',
        coalesceWindowMs: 300_000,
      })

      expect(r2.status).toBe('BATCH_QUEUED')
      expect(r3.status).toBe('BATCH_QUEUED')
      expect([r1.status, r2.status, r3.status]).toContain('BATCH_QUEUED')

      const deliveriesBeforeFlush = channelCalls.length + suite.mail.listInboxForTenant('tenant-alpha').length
      const flushed = await hub.flushCoalescedNotifications('tenant-alpha', 'user-digest-1', 'digest@merchant-test.example')
      const deliveriesAfterFlush = channelCalls.length + suite.mail.listInboxForTenant('tenant-alpha').length

      expect(flushed.flushedBatches).toBe(1)
      expect(flushed.mergedCount).toBeGreaterThanOrEqual(2)
      expect(deliveriesAfterFlush - deliveriesBeforeFlush).toBe(1)

      // 队列清空后再次刷写应幂等返回 0
      const secondFlush = await hub.flushCoalescedNotifications('tenant-alpha', 'user-digest-1', 'digest@merchant-test.example')
      expect(secondFlush).toEqual({ flushedBatches: 0, mergedCount: 0 })
    })

    it('4. A6-06 多渠道回退链与站内收件箱：首选推送/Telegram 失败自动回退至备用渠道返回 FALLBACK_DELIVERED 并隔离站内信', async () => {
      const { hub } = createPkg32Harness({
        channelBehavior: (channel) => channel === 'EMAIL' || channel === 'IN_APP',
      })

      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-fallback-1',
        locale: 'en',
        timeZone: 'UTC',
        preferredChannels: ['WEB_PUSH', 'TELEGRAM', 'EMAIL', 'IN_APP'],
      })

      const fallbackRes = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-fallback-1',
        recipientEmail: 'fallback@merchant-test.example',
        eventCode: 'DOMAIN_SSL_ISSUE',
        rawSubjectName: 'lighting.merchant-test.example',
      })
      expect(fallbackRes.status).toBe('FALLBACK_DELIVERED')
      expect(fallbackRes.deliveredChannel).toBe('EMAIL')

      // 验证回退至 IN_APP 时写入站内收件箱，且跨租户严格隔离
      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-inbox-1',
        locale: 'zh-CN',
        timeZone: 'UTC',
        preferredChannels: ['WEB_PUSH', 'IN_APP'],
      })
      const inAppRes = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-inbox-1',
        recipientEmail: 'inbox@merchant-test.example',
        eventCode: 'CERT_EXPIRING_SOON',
        rawSubjectName: 'CE-2026',
      })
      expect(inAppRes.status).toBe('FALLBACK_DELIVERED')
      expect(inAppRes.deliveredChannel).toBe('IN_APP')

      const inboxAlpha = hub.listInAppInbox('tenant-alpha', 'user-inbox-1')
      expect(inboxAlpha).toHaveLength(1)
      expect(inboxAlpha[0]?.eventId).toBe(inAppRes.eventId)
      expect(inboxAlpha[0]?.eventCode).toBe('CERT_EXPIRING_SOON')
      expect(hub.listInAppInbox('tenant-beta', 'user-inbox-1')).toHaveLength(0)
    })

    it('5. A6-10 付费 WhatsApp 通知保护：钱包余额为零或通道投递失败时绝不扣款（walletChargedMicros === 0）并自动降级至免费邮件', async () => {
      let allowWhatsAppChannel = false
      const { hub, wallet } = createPkg32Harness({
        channelBehavior: (channel) => {
          if (channel === 'WHATSAPP_TEMPLATE') return allowWhatsAppChannel
          return true
        },
      })

      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-wa-1',
        locale: 'en',
        timeZone: 'UTC',
        preferredChannels: ['WHATSAPP_TEMPLATE', 'EMAIL'],
        whatsappPaidOptIn: true,
      })

      // 场景 A：钱包余额充足，但 WhatsApp 通道发送失败 -> 绝不扣费并回退免费邮件
      wallet.setBalance('tenant-alpha', 500_000)
      allowWhatsAppChannel = false
      const failedWaRes = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-wa-1',
        recipientEmail: 'wa.owner@merchant-test.example',
        eventCode: 'INQUIRY_NEW_RECEIVED',
        rawSubjectName: 'Germany LED Inquiry',
      })
      expect(failedWaRes.walletChargedMicros).toBe(0)
      expect(wallet.getBalance('tenant-alpha')).toBe(500_000)
      expect(failedWaRes.status).toBe('FALLBACK_DELIVERED')
      expect(failedWaRes.deliveredChannel).toBe('EMAIL')

      // 场景 B：WhatsApp 通道正常，但商户钱包余额为 0 -> 绝不抛错、绝不透支扣费，自动降级免费邮件
      wallet.setBalance('tenant-alpha', 0)
      allowWhatsAppChannel = true
      const zeroWalletRes = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-wa-1',
        recipientEmail: 'wa.owner@merchant-test.example',
        eventCode: 'INQUIRY_NEW_RECEIVED',
        rawSubjectName: 'Spain Solar Inquiry',
      })
      expect(zeroWalletRes.walletChargedMicros).toBe(0)
      expect(wallet.getBalance('tenant-alpha')).toBe(0)
      expect(zeroWalletRes.status).toBe('FALLBACK_DELIVERED')
      expect(zeroWalletRes.deliveredChannel).toBe('EMAIL')

      // 场景 C：钱包充足且通道正常 -> 成功走 WHATSAPP_TEMPLATE 并准确扣费
      wallet.setBalance('tenant-alpha', 500_000)
      allowWhatsAppChannel = true
      const paidWaRes = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-wa-1',
        recipientEmail: 'wa.owner@merchant-test.example',
        eventCode: 'INQUIRY_NEW_RECEIVED',
        rawSubjectName: 'France OEM Inquiry',
      })
      expect(paidWaRes.status).toBe('DELIVERED')
      expect(paidWaRes.deliveredChannel).toBe('WHATSAPP_TEMPLATE')
      expect(paidWaRes.walletChargedMicros).toBeGreaterThan(0)
      expect(wallet.getBalance('tenant-alpha')).toBe(500_000 - paidWaRes.walletChargedMicros)
    })

    it('6. A6-09 出站通知载荷隐私脱敏：redactedSummary 与渠道报文严禁暴露买家完整明文邮箱或大段私密留言正文', async () => {
      const { hub, channelCalls } = createPkg32Harness()

      hub.setMemberNotificationPreference({
        tenantId: 'tenant-alpha',
        userId: 'user-privacy-1',
        locale: 'en',
        timeZone: 'UTC',
        preferredChannels: ['WEB_PUSH', 'IN_APP'],
      })

      const rawBuyerEmail = 'confidential.director@secret-lighting-buyer.de'
      const rawBuyerMessage =
        'Strictly confidential OEM target price USD 11.85 FOB Ningbo for project AURORA-PRIVATE-CODE-9988776655, direct phone +491709998877, do not disclose to third parties.'

      const res = await hub.dispatchNotification({
        tenantId: 'tenant-alpha',
        recipientUserId: 'user-privacy-1',
        recipientEmail: 'privacy@merchant-test.example',
        eventCode: 'INQUIRY_NEW_RECEIVED',
        rawSubjectName: 'Germany OEM Buyer',
        rawBuyerEmail,
        rawBuyerMessage,
      })

      expect(res.redactedSummary.length).toBeGreaterThan(0)
      expect(res.redactedSummary).not.toContain(rawBuyerEmail)
      expect(res.redactedSummary).not.toContain('AURORA-PRIVATE-CODE-9988776655')
      expect(res.redactedSummary).not.toContain('+491709998877')

      for (const call of channelCalls) {
        expect(call.payload).not.toContain(rawBuyerEmail)
        expect(call.payload).not.toContain('AURORA-PRIVATE-CODE-9988776655')
      }
    })

    it('7. A6-08 15 分钟有效、一次性使用的签名快捷操作链接：首次成功，重放、超时与篡改签名一律抛 AppError 拒绝', async () => {
      const { hub, advanceMinutes, now } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })

      const grant = hub.createOneTimeQuickActionLink({
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'VIEW_INQUIRY',
        targetId: 'inq-quick-001',
      })
      expect(grant.token.length).toBeGreaterThan(16)
      expect(grant.actionKind).toBe('VIEW_INQUIRY')
      expect(grant.expiresAtMs).toBe(now().getTime() + 15 * 60 * 1000)

      const consumed = hub.consumeOneTimeQuickActionLink(grant.token)
      expect(consumed).toEqual({
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'VIEW_INQUIRY',
        targetId: 'inq-quick-001',
      })

      // 第二次重放同一令牌必须抛 AppError 拒绝
      await expectAppError(() => hub.consumeOneTimeQuickActionLink(grant.token))

      // 篡改签名必须抛 AppError 拒绝
      const freshForTamper = hub.createOneTimeQuickActionLink({
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'APPROVE_SOCIAL_DRAFT',
        targetId: 'draft-002',
      })
      const lastChar = freshForTamper.token.slice(-1)
      const tamperedToken = `${freshForTamper.token.slice(0, -1)}${lastChar === 'a' ? 'b' : 'a'}`
      await expectAppError(() => hub.consumeOneTimeQuickActionLink(tamperedToken))

      // 超过 15 分钟有效期后消费必须抛过期错误拒绝
      const expiringGrant = hub.createOneTimeQuickActionLink({
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'ACKNOWLEDGE_ALERT',
        targetId: 'alert-003',
      })
      advanceMinutes(16)
      await expectAppError(() => hub.consumeOneTimeQuickActionLink(expiringGrant.token))
    })
  })

  describe('D2-06 询盘内部协作备注、@提及与跟进提醒', () => {
    it('8. D2-06 自动提取 @提及列表并持久化 followUpDueAtIso，无 inquiry.view 权限与跨租户越权访问一律拦截', async () => {
      const { crm, hub } = createPkg32Harness()
      const salesAlpha = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })
      const editorAlpha = createMemberContext('tenant-alpha', 'user-editor-1', 'EDITOR')
      const ownerBeta = createTenantContext({ tenantId: 'tenant-beta', userId: 'user-beta-owner' })

      const inqAlpha = await crm.submitInquiry(buildSyntheticInquiry({ idempotencyKey: 'idem-note-alpha' }))

      const note = await hub.addInquiryInternalNote(salesAlpha, {
        inquiryId: inqAlpha.inquiry.id,
        body: 'Buyer needs custom carton printing, loop in @user-sales-2 and @user-admin-3 (@user-sales-2 priority).',
        followUpDueAtIso: '2026-11-18T09:30:00.000Z',
      })

      expect(note.tenantId).toBe('tenant-alpha')
      expect(note.inquiryId).toBe(inqAlpha.inquiry.id)
      expect(note.authorUserId).toBe('user-sales-1')
      expect(note.mentionedUserIds).toContain('user-sales-2')
      expect(note.mentionedUserIds).toContain('user-admin-3')
      expect(note.followUpDueAtIso).toBe('2026-11-18T09:30:00.000Z')

      const listed = hub.listInquiryInternalNotes(ownerAlpha, inqAlpha.inquiry.id)
      expect(listed).toHaveLength(1)
      expect(listed[0]?.id).toBe(note.id)
      expect(listed[0]?.followUpDueAtIso).toBe('2026-11-18T09:30:00.000Z')

      // EDITOR 无 inquiry.view / inquiry.reply 权限
      await expectAppError(() => hub.listInquiryInternalNotes(editorAlpha, inqAlpha.inquiry.id), 'forbidden')
      await expectAppError(() => hub.addInquiryInternalNote(editorAlpha, { inquiryId: inqAlpha.inquiry.id, body: 'Unauthorized note' }), 'forbidden')

      // 跨租户越权读写必须抛错拦截
      await expectAppError(() => hub.listInquiryInternalNotes(ownerBeta, inqAlpha.inquiry.id), ['not_found', 'forbidden'])
      await expectAppError(
        () => hub.addInquiryInternalNote(ownerBeta, { inquiryId: inqAlpha.inquiry.id, body: 'Cross-tenant note' }),
        ['not_found', 'forbidden'],
      )
    })
  })

  describe('D3 AI 回复助手、已核实附件、邮件线程归并、WhatsApp 24h 会话窗与报价未读跟进草稿', () => {
    it('9. D3-01 / D2-02 summarizeAndDetectInquiryLanguage 准确识别西语/德语/阿语/英语询盘，提取数量、核心诉求与补问建议', async () => {
      const { crm, hub } = createPkg32Harness()
      const salesCtx = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')

      const esInq = await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-lang-es',
          buyerEmail: 'carlos@madrid-luz.es',
          resolvedCountryCode: 'ES',
          sourceIpForRateLimit: '198.51.100.91',
          requestedQuantity: 1200,
          message: 'Hola, necesitamos cotización urgente para 1200 unidades de paneles LED solares con certificado CE y envío a Madrid.',
        }),
      )
      const deInq = await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-lang-de',
          buyerEmail: 'klaus@licht-technik.de',
          resolvedCountryCode: 'DE',
          sourceIpForRateLimit: '198.51.100.92',
          requestedQuantity: 800,
          message: 'Guten Tag, wir benötigen ein Angebot für 800 Stück LED Hallenstrahler IP65 inklusive Lieferzeit nach München.',
        }),
      )
      const arInq = await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-lang-ar',
          buyerEmail: 'omar@gulf-lighting.ae',
          resolvedCountryCode: 'AE',
          sourceIpForRateLimit: '198.51.100.93',
          requestedQuantity: 2500,
          message: 'مرحبا، نحتاج إلى عرض سعر لعدد 2500 قطعة من مصابيح الشوارع بالطاقة الشمسية مع المواصفات الفنية والشحن إلى دبي.',
        }),
      )
      const enInq = await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-lang-en',
          buyerEmail: 'sarah@austin-electric.us',
          resolvedCountryCode: 'US',
          sourceIpForRateLimit: '198.51.100.94',
          requestedQuantity: 500,
          message: 'Hello, please send quotation for 500 pcs of waterproof tri-proof batten light 40W.',
        }),
      )

      const esSummary = hub.summarizeAndDetectInquiryLanguage(salesCtx, esInq.inquiry.id)
      expect(esSummary.detectedLocale).toBe('es')
      expect(esSummary.mentionedQuantities.some((q) => q.includes('1200'))).toBe(true)
      expect(esSummary.coreRequirements.length).toBeGreaterThan(0)
      expect(esSummary.suggestedClarifyingQuestions.length).toBeGreaterThan(0)

      const deSummary = hub.summarizeAndDetectInquiryLanguage(salesCtx, deInq.inquiry.id)
      expect(deSummary.detectedLocale).toBe('de')
      expect(deSummary.mentionedQuantities.some((q) => q.includes('800'))).toBe(true)

      const arSummary = hub.summarizeAndDetectInquiryLanguage(salesCtx, arInq.inquiry.id)
      expect(arSummary.detectedLocale).toBe('ar')
      expect(arSummary.mentionedQuantities.some((q) => q.includes('2500'))).toBe(true)

      const enSummary = hub.summarizeAndDetectInquiryLanguage(salesCtx, enInq.inquiry.id)
      expect(enSummary.detectedLocale).toBe('en')
      expect(enSummary.mentionedQuantities.some((q) => q.includes('500'))).toBe(true)
    })

    it('10. D3-01 / D3-06 / D3-08 draftBilingualReplyWithAttachments 输出买家语种草稿与中文核对译文（L1 锁定不自动发），且严禁混入未核实附件', async () => {
      const { crm, hub, facts } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })
      const salesCtx = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')

      facts.putFact('tenant-alpha', {
        id: FACT_MOQ_UUID,
        subjectType: 'PRODUCT',
        subjectId: 'prod-led-highbay-150w',
        attributeKey: 'moq',
        value: { t: 'number', n: 200, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: null,
      })
      facts.putFact('tenant-alpha', {
        id: FACT_CERT_UUID,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'ce_lvd',
        value: { t: 'text', text: 'CE-LVD EN60598' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2027-12-31',
      })

      const esInq = await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-draft-es',
          buyerEmail: 'lucia@valencia-solar.es',
          resolvedCountryCode: 'ES',
          message: 'Hola, buscamos proveedor para 600 proyectores LED 150W con ficha técnica.',
        }),
      )

      const cleanDraft = await hub.draftBilingualReplyWithAttachments(salesCtx, {
        inquiryId: esInq.inquiry.id,
        referencedFactIds: [FACT_MOQ_UUID, FACT_CERT_UUID],
        requestedAttachments: [
          { id: 'att-ds-01', kind: 'DATASHEET', label: 'Highbay-150W-Datasheet.pdf', verified: true },
          { id: 'att-cert-01', kind: 'CERTIFICATE', label: 'CE-LVD-Report.pdf', verified: true },
          { id: 'att-photo-01', kind: 'REAL_PHOTO', label: 'Aging-Test-Workshop.jpg', verified: true },
        ],
      })

      expect(cleanDraft.autonomyLockedAtL1).toBe(true)
      expect(cleanDraft.autoSent).toBe(false)
      expect(cleanDraft.buyerLocale).toBe('es')
      expect(cleanDraft.buyerDraftText.length).toBeGreaterThan(10)
      expect(cleanDraft.merchantChineseReference).toMatch(/[\u4e00-\u9fff]/)
      expect(cleanDraft.attachedVerifiedItems.map((a) => a.id)).toEqual(['att-ds-01', 'att-cert-01', 'att-photo-01'])

      // 传入 verified: false 的未核实附件时：要么剔除未核实项仅保留 verified === true，要么直接抛 AppError 拦截
      try {
        const mixedDraft = await hub.draftBilingualReplyWithAttachments(salesCtx, {
          inquiryId: esInq.inquiry.id,
          referencedFactIds: [FACT_MOQ_UUID],
          requestedAttachments: [
            { id: 'att-ds-01', kind: 'DATASHEET', label: 'Highbay-150W-Datasheet.pdf', verified: true },
            { id: 'att-fake-99', kind: 'CERTIFICATE', label: 'Unverified-UL-Draft.pdf', verified: false },
          ],
        })
        expect(mixedDraft.attachedVerifiedItems.map((a) => a.id)).toEqual(['att-ds-01'])
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
      }
    })

    it('11. D3-02 事实红线与权限护栏：引用未确认、已过期、不存在或跨租户事实时抛 AppError 拦截，无回复权限角色禁止起草', async () => {
      const { crm, hub, facts } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })
      const salesCtx = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')
      const viewerCtx = createMemberContext('tenant-alpha', 'user-viewer-1', 'VIEWER')

      facts.putFact('tenant-alpha', {
        id: FACT_MOQ_UUID,
        subjectType: 'PRODUCT',
        subjectId: 'prod-led-highbay-150w',
        attributeKey: 'moq',
        value: { t: 'number', n: 200, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: null,
      })
      facts.putFact('tenant-alpha', {
        id: FACT_DRAFT_UUID,
        subjectType: 'PRODUCT',
        subjectId: 'prod-led-highbay-150w',
        attributeKey: 'lead_time_days',
        value: { t: 'number', n: 10, unit: 'days' },
        status: 'DRAFT',
        riskLevel: 'MEDIUM',
        validUntil: null,
      })
      facts.putFact('tenant-alpha', {
        id: FACT_EXPIRED_UUID,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'rohs_cert',
        value: { t: 'text', text: 'RoHS-2024' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2026-11-15',
      })
      facts.putFact('tenant-beta', {
        id: FACT_OTHER_TENANT_UUID,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'warranty',
        value: { t: 'text', text: '5 years' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      })

      const inq = await crm.submitInquiry(buildSyntheticInquiry({ idempotencyKey: 'idem-fact-guard' }))

      for (const badFactId of [FACT_DRAFT_UUID, FACT_EXPIRED_UUID, FACT_MISSING_UUID, FACT_OTHER_TENANT_UUID]) {
        await expectAppError(
          () =>
            hub.draftBilingualReplyWithAttachments(salesCtx, {
              inquiryId: inq.inquiry.id,
              referencedFactIds: [badFactId],
            }),
          'fact_unconfirmed',
        )
      }

      await expectAppError(
        () =>
          hub.draftBilingualReplyWithAttachments(viewerCtx, {
            inquiryId: inq.inquiry.id,
            referencedFactIds: [FACT_MOQ_UUID],
          }),
        'forbidden',
      )
    })

    it('12. D3-11 邮件线程归并：bindOutboundThreadMessageId + ingestInboundEmailReplyToThread 按 In-Reply-To / References 精准归并并递增计数', async () => {
      const { crm, hub } = createPkg32Harness()
      const inq = await crm.submitInquiry(buildSyntheticInquiry({ idempotencyKey: 'idem-thread-1' }))

      hub.bindOutboundThreadMessageId('tenant-alpha', inq.inquiry.id, '<out-msg-1001@reply.platform-test.example>')

      const firstReply = hub.ingestInboundEmailReplyToThread({
        tenantId: 'tenant-alpha',
        messageId: '<buyer-msg-2001@acme-lighting.de>',
        inReplyToMessageId: '<out-msg-1001@reply.platform-test.example>',
        fromEmail: 'lena.meyer@acme-lighting.de',
        bodyText: 'Thanks, can you confirm 4000K color temperature availability?',
      })
      expect(firstReply.mergedIntoInquiryId).toBe(inq.inquiry.id)
      expect(firstReply.messageCountInThread).toBeGreaterThanOrEqual(1)

      const secondReply = hub.ingestInboundEmailReplyToThread({
        tenantId: 'tenant-alpha',
        messageId: '<buyer-msg-2002@acme-lighting.de>',
        referencesHeader: ['<out-msg-1001@reply.platform-test.example>', '<buyer-msg-2001@acme-lighting.de>'],
        fromEmail: 'lena.meyer@acme-lighting.de',
        bodyText: 'Also please include DALI dimmable driver option.',
      })
      expect(secondReply.mergedIntoInquiryId).toBe(inq.inquiry.id)
      expect(secondReply.messageCountInThread).toBe(firstReply.messageCountInThread + 1)

      // 未知线程与跨租户伪造引用不得错误归并
      const unmatched = hub.ingestInboundEmailReplyToThread({
        tenantId: 'tenant-alpha',
        messageId: '<stranger-999@unknown.example>',
        inReplyToMessageId: '<non-existent@reply.platform-test.example>',
        fromEmail: 'stranger@unknown.example',
        bodyText: 'Cold email',
      })
      expect(unmatched).toEqual({ mergedIntoInquiryId: null, messageCountInThread: 0 })

      const crossTenantAttempt = hub.ingestInboundEmailReplyToThread({
        tenantId: 'tenant-beta',
        messageId: '<cross-tenant-1@evil.example>',
        inReplyToMessageId: '<out-msg-1001@reply.platform-test.example>',
        fromEmail: 'lena.meyer@acme-lighting.de',
        bodyText: 'Cross-tenant thread probe',
      })
      expect(crossTenantAttempt.mergedIntoInquiryId).toBeNull()
    })

    it('13. D3 WhatsApp 24 小时会话窗守卫：<= 24h 允许 FREE_TEXT，超过 24h 拦截 FREE_TEXT 并要求 APPROVED_TEMPLATE', () => {
      const { hub } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })

      const withinWindow = hub.evaluateWhatsAppSendWindow({
        tenantId: 'tenant-alpha',
        lastBuyerInboundAtIso: '2026-11-15T02:00:00.000Z', // 8 小时前
        messageKind: 'FREE_TEXT',
      })
      expect(withinWindow.allowed).toBe(true)
      expect(withinWindow.hoursSinceLastInbound).toBe(8)
      expect(withinWindow.requiredMode).toBe('FREE_TEXT_OK')

      const exactBoundary = hub.evaluateWhatsAppSendWindow({
        tenantId: 'tenant-alpha',
        lastBuyerInboundAtIso: '2026-11-14T10:00:00.000Z', // 恰好 24 小时
        messageKind: 'FREE_TEXT',
      })
      expect(exactBoundary.allowed).toBe(true)
      expect(exactBoundary.requiredMode).toBe('FREE_TEXT_OK')

      const expiredFreeText = hub.evaluateWhatsAppSendWindow({
        tenantId: 'tenant-alpha',
        lastBuyerInboundAtIso: '2026-11-14T09:00:00.000Z', // 25 小时前
        messageKind: 'FREE_TEXT',
      })
      expect(expiredFreeText.allowed).toBe(false)
      expect(expiredFreeText.hoursSinceLastInbound).toBe(25)
      expect(expiredFreeText.requiredMode).toBe('TEMPLATE_REQUIRED')

      const expiredWithApprovedTemplate = hub.evaluateWhatsAppSendWindow({
        tenantId: 'tenant-alpha',
        lastBuyerInboundAtIso: '2026-11-14T09:00:00.000Z', // 25 小时前
        messageKind: 'APPROVED_TEMPLATE',
      })
      expect(expiredWithApprovedTemplate.allowed).toBe(true)
      expect(expiredWithApprovedTemplate.requiredMode).toBe('TEMPLATE_REQUIRED')
    })

    it('14. D3-07 / D3-09 报价满 3 天未读与满 7 天未回自动生成跟进草稿（已回复不打扰），以及租户隔离的快捷回复片段库', () => {
      const { hub } = createPkg32Harness({ initialNowIso: '2026-11-15T10:00:00.000Z' })
      const alphaSales = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')
      const betaSales = createMemberContext('tenant-beta', 'user-sales-beta', 'SALES')

      const drafts = hub.generateUnviewedQuoteFollowUpDrafts({
        tenantId: 'tenant-alpha',
        quotes: [
          {
            quoteId: 'quote-1d-fresh',
            inquiryId: 'inq-1',
            sentAtIso: '2026-11-14T12:00:00.000Z', // 仅 22 小时
            buyerViewedAtIso: null,
            buyerRepliedAtIso: null,
          },
          {
            quoteId: 'quote-3d-unviewed',
            inquiryId: 'inq-2',
            sentAtIso: '2026-11-11T22:00:00.000Z', // 3.5 天未读
            buyerViewedAtIso: null,
            buyerRepliedAtIso: null,
          },
          {
            quoteId: 'quote-8d-unreplied',
            inquiryId: 'inq-3',
            sentAtIso: '2026-11-07T10:00:00.000Z', // 8 天未回复
            buyerViewedAtIso: '2026-11-08T10:00:00.000Z',
            buyerRepliedAtIso: null,
          },
          {
            quoteId: 'quote-9d-already-replied',
            inquiryId: 'inq-4',
            sentAtIso: '2026-11-06T10:00:00.000Z', // 买家已回复，严禁再生成跟进打扰草稿
            buyerViewedAtIso: '2026-11-06T14:00:00.000Z',
            buyerRepliedAtIso: '2026-11-06T15:00:00.000Z',
          },
        ],
      })

      const draftByQuote = new Map(drafts.map((d) => [d.quoteId, d]))
      expect(draftByQuote.has('quote-1d-fresh')).toBe(false)
      expect(draftByQuote.has('quote-9d-already-replied')).toBe(false)

      expect(draftByQuote.get('quote-3d-unviewed')?.stage).toBe('DAY_3_GENTLE')
      expect(draftByQuote.get('quote-3d-unviewed')?.draftSubject.length).toBeGreaterThan(0)
      expect(draftByQuote.get('quote-3d-unviewed')?.draftBody.length).toBeGreaterThan(0)

      expect(draftByQuote.get('quote-8d-unreplied')?.stage).toBe('DAY_7_FOLLOWUP')
      expect(draftByQuote.get('quote-8d-unreplied')?.draftBody.length).toBeGreaterThan(0)

      // 快捷回复片段库：支持幂等覆盖更新、按语言过滤与严格跨租户隔离
      hub.upsertReplySnippet(alphaSales, { key: 'sample_lead_time', locale: 'en', content: 'Sample v1: 5 days' })
      hub.upsertReplySnippet(alphaSales, { key: 'sample_lead_time', locale: 'en', content: 'Standard sample lead time is 3-5 working days.' })
      hub.upsertReplySnippet(alphaSales, { key: 'sample_lead_time', locale: 'es', content: 'El plazo de muestra es de 3 a 5 días hábiles.' })
      hub.upsertReplySnippet(betaSales, { key: 'sample_lead_time', locale: 'en', content: 'Beta private snippet' })

      const allAlphaSnippets = hub.listReplySnippets(alphaSales)
      expect(allAlphaSnippets).toHaveLength(2)
      const enAlpha = hub.listReplySnippets(alphaSales, 'en')
      expect(enAlpha).toEqual([{ key: 'sample_lead_time', locale: 'en', content: 'Standard sample lead time is 3-5 working days.' }])
    })
  })

  describe('D4 客户分级黑名单、企业域名聚合、筛选防注入导出、CRM Webhook 与买家 PII 一键级联擦除', () => {
    it('15. D4-01 / D4-05 enrichAndTagContact + listCompanyAccountsByDomain 自动将同企业域名多位联系人聚合并汇总询盘数', async () => {
      const { crm, hub, advanceMinutes } = createPkg32Harness()
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })

      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-comp-1a',
          buyerName: 'Lena Meyer',
          buyerEmail: 'lena.meyer@acme-lighting.de',
          sourceIpForRateLimit: '198.51.100.101',
        }),
      )
      // 推进 15 分钟避开短时重复合并窗口，使同一联系人累计第 2 条独立询盘
      advanceMinutes(15)
      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-comp-1b',
          buyerName: 'Lena Meyer',
          buyerEmail: 'lena.meyer@acme-lighting.de',
          sourceIpForRateLimit: '198.51.100.101',
        }),
      )
      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-comp-2',
          buyerName: 'Markus Klein',
          buyerEmail: 'markus.klein@acme-lighting.de',
          sourceIpForRateLimit: '198.51.100.102',
        }),
      )
      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-comp-3',
          buyerName: 'Elena Rossi',
          buyerEmail: 'elena@milano-lux.it',
          resolvedCountryCode: 'IT',
          sourceIpForRateLimit: '198.51.100.103',
        }),
      )
      // 另一租户同域名联系人绝不能串入 tenant-alpha
      await crm.submitInquiry(
        buildSyntheticInquiry({
          tenantId: 'tenant-beta',
          idempotencyKey: 'idem-comp-beta',
          buyerName: 'Beta Contact',
          buyerEmail: 'beta@acme-lighting.de',
          sourceIpForRateLimit: '198.51.100.104',
        }),
      )

      await hub.enrichAndTagContact(ownerAlpha, {
        email: 'lena.meyer@acme-lighting.de',
        name: 'Lena Meyer',
        jobTitle: 'Head of Procurement',
        tierTag: 'VIP',
      })
      await hub.enrichAndTagContact(ownerAlpha, {
        email: 'markus.klein@acme-lighting.de',
        name: 'Markus Klein',
        jobTitle: 'Lighting Engineer',
        tierTag: 'NORMAL',
      })

      const companies = hub.listCompanyAccountsByDomain(ownerAlpha)
      const acme = companies.find((c) => c.companyDomain === 'acme-lighting.de')
      expect(acme).toBeDefined()
      expect(acme?.tenantId).toBe('tenant-alpha')
      expect(acme?.contacts).toHaveLength(2)
      expect(acme?.totalInquiries).toBe(3)

      const lena = acme?.contacts.find((c) => c.email === 'lena.meyer@acme-lighting.de')
      expect(lena?.tierTag).toBe('VIP')
      expect(lena?.jobTitle).toBe('Head of Procurement')
      expect(lena?.inquiryCount).toBe(2)
    })

    it('16. D4-04 黑名单自动隔离：标记 BLACKLIST 后再次经 submitInquiryWithBlacklistGuard 提交询盘自动垃圾隔离，不影响其他租户', async () => {
      const { crm, hub } = createPkg32Harness()
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })

      await hub.enrichAndTagContact(ownerAlpha, {
        email: 'blocked.competitor@rival-corp.example',
        name: 'Rival Scraper',
        tierTag: 'BLACKLIST',
      })

      const blockedSubmission = await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-blacklist-hit',
          buyerEmail: 'BLOCKED.COMPETITOR@rival-corp.example',
          sourceIpForRateLimit: '198.51.100.111',
        }),
      )
      expect(blockedSubmission.autoQuarantinedByBlacklist).toBe(true)
      expect(blockedSubmission.inquiry.quarantinedAsSpam).toBe(true)
      expect(blockedSubmission.inquiry.status).toBe('SPAM')
      expect(crm.listMerchantInquiries(ownerAlpha)).toHaveLength(0)
      expect(crm.listMerchantInquiries(ownerAlpha, { includeSpam: true })).toHaveLength(1)

      // 正常买家不受影响
      const normalSubmission = await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-blacklist-clean',
          buyerEmail: 'genuine.buyer@nordic-light.se',
          sourceIpForRateLimit: '198.51.100.112',
        }),
      )
      expect(normalSubmission.autoQuarantinedByBlacklist).toBe(false)
      expect(normalSubmission.inquiry.quarantinedAsSpam).toBe(false)

      // tenant-alpha 的黑名单不得误伤 tenant-beta
      const betaSubmission = await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          tenantId: 'tenant-beta',
          idempotencyKey: 'idem-blacklist-beta',
          buyerEmail: 'blocked.competitor@rival-corp.example',
          sourceIpForRateLimit: '198.51.100.113',
        }),
      )
      expect(betaSubmission.autoQuarantinedByBlacklist).toBe(false)
      expect(betaSubmission.inquiry.quarantinedAsSpam).toBe(false)
    })

    it('17. D4-05 / D4-06 exportFilteredContactsCsv 强制二次验证+权限+防公式注入，registerOutboundCrmWebhook 携带 HMAC 签名投递', async () => {
      const { crm, hub, audit, webhookCalls } = createPkg32Harness()
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })
      const salesAlpha = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')

      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-export-vip',
          buyerName: "=cmd|' /C calc'!A0",
          buyerEmail: 'vip.formula@safe-lighting.de',
          sourceIpForRateLimit: '198.51.100.121',
        }),
      )
      await crm.submitInquiry(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-export-normal',
          buyerName: 'Regular Buyer',
          buyerEmail: 'regular@safe-lighting.de',
          sourceIpForRateLimit: '198.51.100.122',
        }),
      )

      await hub.enrichAndTagContact(ownerAlpha, {
        email: 'vip.formula@safe-lighting.de',
        name: "=cmd|' /C calc'!A0",
        jobTitle: '+SUM(10,20)',
        tierTag: 'VIP',
      })
      await hub.enrichAndTagContact(ownerAlpha, {
        email: 'regular@safe-lighting.de',
        name: 'Regular Buyer',
        tierTag: 'NORMAL',
      })

      await expectAppError(() => hub.exportFilteredContactsCsv(ownerAlpha, { stepUpVerified: false }), 'unauthenticated')
      await expectAppError(() => hub.exportFilteredContactsCsv(salesAlpha, { stepUpVerified: true }), 'forbidden')

      const auditBefore = audit.entries.length
      const vipCsv = await hub.exportFilteredContactsCsv(ownerAlpha, { stepUpVerified: true, tierTag: 'VIP' })

      expect(vipCsv).toContain('vip.formula@safe-lighting.de')
      expect(vipCsv).not.toContain('regular@safe-lighting.de')
      expect(audit.entries.length).toBeGreaterThan(auditBefore)

      // 验证防 CSV 公式注入：去掉首尾双引号后的单元格绝不能直接以 =cmd 或 +SUM 裸开头
      const cells = vipCsv
        .trim()
        .split('\n')
        .flatMap((line) => line.split(','))
        .map((cell) => cell.replace(/^"|"$/g, ''))
      for (const cell of cells) {
        expect(cell.startsWith('=cmd')).toBe(false)
        expect(cell.startsWith('+SUM')).toBe(false)
      }

      // CRM 出站 Webhook 注册与 HMAC 签名投递验证
      hub.registerOutboundCrmWebhook(ownerAlpha, {
        endpointUrl: 'https://crm-receiver-1.merchant-test.example/hook',
        secret: 'whsec-alpha-secret-key-111111',
      })
      hub.registerOutboundCrmWebhook(ownerAlpha, {
        endpointUrl: 'https://crm-receiver-2.merchant-test.example/hook',
        secret: 'whsec-alpha-secret-key-222222',
      })

      const whRes = await hub.dispatchCrmWebhookEvent('tenant-alpha', 'inquiry.created', {
        inquiryId: 'inq-webhook-001',
        intentTier: 'HIGH_INTENT',
      })
      expect(whRes.delivered).toBe(2)
      expect(webhookCalls).toHaveLength(2)
      expect(webhookCalls[0]?.bodyJson).toContain('inquiry.created')
      expect(webhookCalls[0]?.bodyJson).toContain('inq-webhook-001')
      expect(webhookCalls[0]?.signatureHeader.length).toBeGreaterThanOrEqual(32)
      expect(webhookCalls[1]?.signatureHeader.length).toBeGreaterThanOrEqual(32)
      // 不同密钥对同一载荷生成的 HMAC 签名必须不同
      expect(webhookCalls[0]?.signatureHeader).not.toBe(webhookCalls[1]?.signatureHeader)
    })

    it('18. D4-08 eraseBuyerPersonalDataCascade：一键级联擦除联系人/询盘/聊天记录明文 PII，返回退订压制哈希墓碑并写审计日志', async () => {
      const { crm, hub, audit } = createPkg32Harness()
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })
      const ownerBeta = createTenantContext({ tenantId: 'tenant-beta', userId: 'user-beta-owner' })
      const salesAlpha = createMemberContext('tenant-alpha', 'user-sales-1', 'SALES')

      const targetEmail = 'gdpr.erase.buyer@euro-client.de'
      const targetPhone = '+491708889900'

      await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-erase-target',
          buyerName: 'Klara EraseTarget',
          buyerEmail: targetEmail,
          buyerPhone: targetPhone,
          message: `Please send quotation to ${targetEmail} or WhatsApp ${targetPhone}.`,
          sourceIpForRateLimit: '198.51.100.131',
        }),
      )
      await hub.enrichAndTagContact(ownerAlpha, {
        email: targetEmail,
        name: 'Klara EraseTarget',
        jobTitle: 'Purchasing Manager',
        tierTag: 'VIP',
      })
      hub.recordChatSessionPiiForErasure(
        'tenant-alpha',
        'chat-sess-erase-01',
        targetEmail,
        `Visitor Klara left ${targetEmail} and phone ${targetPhone} in chat.`,
      )

      // 同租户另一买家与另一租户同名买家的数据不得被误删
      await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          idempotencyKey: 'idem-erase-keep',
          buyerName: 'Keep Buyer',
          buyerEmail: 'keep.intact@euro-client.de',
          buyerPhone: '+491701112233',
          sourceIpForRateLimit: '198.51.100.132',
        }),
      )
      await hub.submitInquiryWithBlacklistGuard(
        buildSyntheticInquiry({
          tenantId: 'tenant-beta',
          idempotencyKey: 'idem-erase-beta',
          buyerName: 'Beta Same Email',
          buyerEmail: targetEmail,
          buyerPhone: targetPhone,
          sourceIpForRateLimit: '198.51.100.133',
        }),
      )

      // 二次验证与高敏权限校验
      await expectAppError(() => hub.eraseBuyerPersonalDataCascade(ownerAlpha, { buyerEmail: targetEmail, stepUpVerified: false }), 'unauthenticated')
      await expectAppError(() => hub.eraseBuyerPersonalDataCascade(salesAlpha, { buyerEmail: targetEmail, stepUpVerified: true }), 'forbidden')

      const auditCountBefore = audit.entries.length
      const erased = await hub.eraseBuyerPersonalDataCascade(ownerAlpha, {
        buyerEmail: targetEmail,
        stepUpVerified: true,
      })

      expect(erased.scrubbedContacts).toBeGreaterThanOrEqual(1)
      expect(erased.scrubbedInquiries).toBeGreaterThanOrEqual(1)
      expect(erased.scrubbedChatSessions).toBeGreaterThanOrEqual(1)
      expect(erased.suppressionTombstoneSha256).toMatch(/^[a-f0-9]{64}$/i)

      // 擦除后查询 tenant-alpha 的询盘、联系人、公司视图与导出 CSV 均不再暴露原明文邮箱与电话
      const serializedInquiries = JSON.stringify(crm.listMerchantInquiries(ownerAlpha, { includeSpam: true }))
      const serializedContacts = JSON.stringify(crm.listContacts('tenant-alpha'))
      const serializedCompanies = JSON.stringify(hub.listCompanyAccountsByDomain(ownerAlpha))
      const exportedCsv = await hub.exportFilteredContactsCsv(ownerAlpha, { stepUpVerified: true })

      for (const dump of [serializedInquiries, serializedContacts, serializedCompanies, exportedCsv]) {
        expect(dump).not.toContain(targetEmail)
        expect(dump).not.toContain(targetPhone)
      }

      // 同租户其他买家与跨租户买家记录保持完好
      expect(serializedInquiries).toContain('keep.intact@euro-client.de')
      expect(JSON.stringify(crm.listMerchantInquiries(ownerBeta))).toContain(targetEmail)

      // 写入审计日志
      expect(audit.entries.length).toBeGreaterThan(auditCountBefore)
      const eraseAudit = audit.entries.slice(auditCountBefore).find((e) => e.tenantId === 'tenant-alpha')
      expect(eraseAudit).toBeDefined()
    })
  })
})
