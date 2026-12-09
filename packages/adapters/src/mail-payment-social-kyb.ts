// FRZ-06 / E3 / E4 / 原则四：邮件短信沙盒（Novu/SES）、支付机构沙盒（Hyperswitch/Airwallex）、
// 社媒聚合沙盒（bundle.social）与企业验证筛查沙盒（KYB）实现。

import { AppError } from '@platform/core'
import {
  type AdapterClock,
  assertNoCardholderData,
  assertValidTenantId,
  buildTenantExport,
  createTenantOrgTracker,
  hmacSha256Hex,
  noRetentionPurge,
  sha256Hex,
  timingSafeHexEqual,
} from './guards.ts'
import type {
  HostedPaymentSession,
  KybScreeningAdapter,
  MailSmsAdapter,
  OutboundMailMessage,
  PaymentAdapter,
  PaymentChannel,
  PublishedSocialPost,
  SocialAggregatorAdapter,
  WebhookProcessResult,
} from './types.ts'

// ---------------------------------------------------------------- 3. MailSmsAdapter (sandbox)

export function createSandboxMailAdapter(): MailSmsAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('ses-mail')
  const suppressions = new Map<string, Set<string>>()
  const inboxByTenant = new Map<string, OutboundMailMessage[]>()
  const idempotencyMap = new Map<string, OutboundMailMessage>()

  return {
    systemCode: 'ses-mail',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至生产 Amazon SES 与短信通道时：实现 createCloudLiveMailAdapter 对接 SESv2 SendEmail 与退信 SNS Webhook，配置 SES_REGION / SES_ACCESS_KEY 并保持退订压制拦截。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const msgs = inboxByTenant.get(tenantId)
      if (msgs) {
        deletedCount += msgs.length
        inboxByTenant.delete(tenantId)
      }
      const suppressed = suppressions.get(tenantId)
      if (suppressed) {
        deletedCount += suppressed.size
        suppressions.delete(tenantId)
      }
      const prefix = `${tenantId}\0`
      for (const key of [...idempotencyMap.keys()]) {
        if (key.startsWith(prefix)) {
          idempotencyMap.delete(key)
        }
      }
      return {
        deletedCount,
        proofId: `proof-novu-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const m of inboxByTenant.get(tenantId) ?? []) records.push({ kind: 'message', ...m })
      for (const email of suppressions.get(tenantId) ?? []) records.push({ kind: 'suppression', tenantId, email })
      return buildTenantExport('ses-mail', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      if ((inboxByTenant.get(tenantId)?.length ?? 0) > 0) {
        return true
      }
      return (suppressions.get(tenantId)?.size ?? 0) > 0
    },

    async addSuppression(tenantId: string, email: string) {
      const tid = assertValidTenantId(tenantId)
      const normalized = email.trim().toLowerCase()
      if (!normalized) {
        throw new AppError('invalid_input', '退订邮箱不能为空')
      }
      let set = suppressions.get(tid)
      if (!set) {
        set = new Set<string>()
        suppressions.set(tid, set)
      }
      set.add(normalized)
    },

    async sendMail(input: { tenantId: string; to: string; subject: string; bodyText: string; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const normalizedTo = input.to.trim().toLowerCase()
      if (!normalizedTo || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '收件人与 idempotencyKey 不能为空')
      }

      const tenantSuppressions = suppressions.get(tid)
      if (tenantSuppressions?.has(normalizedTo)) {
        throw new AppError('gate_blocked', `收件人 ${normalizedTo} 在租户 ${tid} 退订压制名单中`)
      }

      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = idempotencyMap.get(idemKey)
      if (existing) {
        return {
          messageId: existing.id,
          deduplicated: true,
          sandbox: true,
        }
      }

      const messageId = `sbx-mail-${sha256Hex(`${tid}:${input.idempotencyKey}:${normalizedTo}`).slice(0, 16)}`
      const message: OutboundMailMessage = {
        id: messageId,
        tenantId: tid,
        to: normalizedTo,
        subject: input.subject,
        bodyText: input.bodyText,
        idempotencyKey: input.idempotencyKey,
        sandbox: true,
      }
      idempotencyMap.set(idemKey, message)
      let inbox = inboxByTenant.get(tid)
      if (!inbox) {
        inbox = []
        inboxByTenant.set(tid, inbox)
      }
      inbox.push(message)
      return {
        messageId,
        deduplicated: false,
        sandbox: true,
      }
    },

    listInboxForTenant(tenantId: string): readonly OutboundMailMessage[] {
      const msgs = inboxByTenant.get(tenantId)
      return msgs ? [...msgs] : []
    },
  }
}

// ---------------------------------------------------------------- 4. PaymentAdapter (Hyperswitch/Airwallex sandbox)

const VALID_PAYMENT_STATUSES = new Set<HostedPaymentSession['status']>(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED'])

export function createSandboxPaymentAdapter(hmacKeyMaterial: string, opts?: { now?: AdapterClock }): PaymentAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('hyperswitch')
  const sessions = new Map<string, HostedPaymentSession>()
  const checkoutIdem = new Map<string, string>()
  const webhookEvents = new Map<string, WebhookProcessResult>()
  const refundedMinorBySession = new Map<string, number>()
  const refundIdem = new Map<string, { refundId: string; status: 'REFUNDED'; sandbox: boolean }>()

  const sessionKey = (tenantId: string, requestId: string): string => `${tenantId}\0${requestId}`

  return {
    systemCode: 'hyperswitch',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至自托管 Hyperswitch 或 PayPal/Airwallex 生产托管收银台时：对接 /payments 跳付创建与 Webhook HMAC 验签，严守原则四绝不接收或落盘任何持卡人卡号/CVV。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const prefix = `${tenantId}\0`
      for (const k of [...sessions.keys()]) {
        if (k.startsWith(prefix)) {
          sessions.delete(k)
          deletedCount += 1
        }
      }
      for (const k of [...checkoutIdem.keys()]) {
        if (k.startsWith(prefix)) {
          checkoutIdem.delete(k)
        }
      }
      for (const k of [...webhookEvents.keys()]) {
        if (k.startsWith(prefix)) {
          webhookEvents.delete(k)
        }
      }
      for (const k of [...refundedMinorBySession.keys()]) {
        if (k.startsWith(prefix)) {
          refundedMinorBySession.delete(k)
        }
      }
      for (const k of [...refundIdem.keys()]) {
        if (k.startsWith(prefix)) {
          refundIdem.delete(k)
        }
      }
      return {
        deletedCount,
        proofId: `proof-hyperswitch-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan, opts?.now)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      const prefix = `${tenantId}\0`
      for (const [k, v] of sessions.entries()) {
        if (k.startsWith(prefix)) records.push({ kind: 'payment_session', ...v })
      }
      for (const [k, v] of webhookEvents.entries()) {
        if (k.startsWith(prefix)) records.push({ kind: 'webhook_event', eventKey: k.slice(prefix.length), ...v })
      }
      for (const [k, v] of refundedMinorBySession.entries()) {
        if (k.startsWith(prefix)) records.push({ kind: 'refunded_total', tenantId, requestId: k.slice(prefix.length), refundedMinor: v })
      }
      for (const [k, v] of refundIdem.entries()) {
        if (k.startsWith(prefix)) records.push({ kind: 'refund', idempotencyKey: k.slice(prefix.length), ...v })
      }
      return buildTenantExport('hyperswitch', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      const prefix = `${tenantId}\0`
      for (const k of sessions.keys()) {
        if (k.startsWith(prefix)) {
          return true
        }
      }
      return false
    },

    async createHostedCheckout(input: {
      tenantId: string
      requestId: string
      channel: PaymentChannel
      amountMinor: number
      currency: string
      idempotencyKey: string
      extraPayload?: Record<string, unknown>
    }): Promise<HostedPaymentSession> {
      // 原则四：先拦截任何卡号/CVV 字段或疑似 PAN
      assertNoCardholderData(input)
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const requestId = input.requestId.trim()
      if (!requestId || !input.idempotencyKey.trim() || !Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || !input.currency.trim()) {
        throw new AppError('validation_failed', '托管结账参数无效')
      }

      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existingReqKey = checkoutIdem.get(idemKey)
      if (existingReqKey) {
        const existingSession = sessions.get(existingReqKey)
        if (existingSession) {
          return existingSession
        }
      }

      const sKey = sessionKey(tid, requestId)
      if (sessions.has(sKey)) {
        throw new AppError('conflict', `租户 ${tid} 的支付单 ${requestId} 已存在，不能用新的幂等键重复建单`)
      }
      const session: HostedPaymentSession = {
        requestId,
        tenantId: tid,
        channel: input.channel,
        amountMinor: input.amountMinor,
        currency: input.currency.trim().toUpperCase(),
        settledAmountMinor: null,
        settledCurrency: null,
        checkoutUrl: `https://sandbox-checkout.local/${encodeURIComponent(input.channel.toLowerCase())}/${encodeURIComponent(requestId)}`,
        externalRef: `sbx-pay-${sha256Hex(`${tid}:${requestId}:${input.channel}`).slice(0, 16)}`,
        status: 'PENDING',
        sandbox: true,
      }
      sessions.set(sKey, session)
      checkoutIdem.set(idemKey, sKey)
      return session
    },

    signWebhookPayload(rawBody: string): string {
      return hmacSha256Hex(hmacKeyMaterial, rawBody)
    },

    verifyWebhookSignature(rawBody: string, signature: string): boolean {
      return timingSafeHexEqual(hmacSha256Hex(hmacKeyMaterial, rawBody), signature.trim())
    },

    /** E3/E4：HMAC-SHA256 恒定时间验签 + 外部事件幂等去重 */
    async handleWebhook(input: { rawBody: string; signature: string }): Promise<WebhookProcessResult> {
      const expected = hmacSha256Hex(hmacKeyMaterial, input.rawBody)
      if (!timingSafeHexEqual(expected, input.signature.trim())) {
        throw new AppError('forbidden', '支付回调签名校验失败')
      }

      let parsed: Record<string, unknown>
      try {
        const raw = JSON.parse(input.rawBody) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('not an object')
        }
        parsed = raw as Record<string, unknown>
      } catch {
        throw new AppError('invalid_input', '支付回调载荷不是合法 JSON 对象')
      }

      assertNoCardholderData(parsed)

      const eventId = typeof parsed.eventId === 'string' && parsed.eventId.trim().length > 0 ? parsed.eventId.trim() : sha256Hex(input.rawBody)
      const tenantId = typeof parsed.tenantId === 'string' ? assertValidTenantId(parsed.tenantId) : ''
      const requestId = typeof parsed.requestId === 'string' ? parsed.requestId.trim() : ''
      const nextStatus = typeof parsed.status === 'string' ? (parsed.status as HostedPaymentSession['status']) : null

      if (!tenantId || !requestId || !nextStatus || !VALID_PAYMENT_STATUSES.has(nextStatus)) {
        throw new AppError('invalid_input', '支付回调缺少必要字段或状态非法')
      }

      const dedupKey = `${tenantId}\0${eventId}`
      const previous = webhookEvents.get(dedupKey)
      if (previous) {
        return {
          ...previous,
          deduplicated: true,
        }
      }

      const sKey = sessionKey(tenantId, requestId)
      const session = sessions.get(sKey)
      if (!session) {
        throw new AppError('not_found', `未找到租户 ${tenantId} 的支付单 ${requestId}`)
      }

      // 状态单调前进：PENDING→SUCCEEDED|FAILED，SUCCEEDED→REFUNDED；金额与币种若给出必须与原单一致
      const allowedNext: Record<HostedPaymentSession['status'], readonly HostedPaymentSession['status'][]> = {
        PENDING: ['SUCCEEDED', 'FAILED'],
        SUCCEEDED: ['REFUNDED'],
        FAILED: [],
        REFUNDED: [],
      }
      const amountMismatch = parsed.amountMinor !== undefined && parsed.amountMinor !== session.amountMinor
      const currencyMismatch =
        parsed.currency !== undefined && (typeof parsed.currency !== 'string' || parsed.currency.trim().toUpperCase() !== session.currency)
      // SUCCEEDED 必须带整数金额和非空币种（所有者 2026-12-03 裁定）；缺失即拒收，不记入去重表
      const succeededMissingAmount =
        nextStatus === 'SUCCEEDED' && (!Number.isInteger(parsed.amountMinor) || typeof parsed.currency !== 'string' || parsed.currency.trim().length === 0)
      if (succeededMissingAmount || amountMismatch || currencyMismatch || !allowedNext[session.status].includes(nextStatus)) {
        return {
          accepted: false,
          deduplicated: false,
          tenantId,
          requestId,
          nextStatus: session.status,
          sandbox: true,
        }
      }

      sessions.set(sKey, {
        ...session,
        status: nextStatus,
        ...(nextStatus === 'SUCCEEDED'
          ? {
              settledAmountMinor: parsed.amountMinor as number,
              settledCurrency: (parsed.currency as string).trim().toUpperCase(),
            }
          : {}),
      })

      const result: WebhookProcessResult = {
        accepted: true,
        deduplicated: false,
        tenantId,
        requestId,
        nextStatus,
        sandbox: true,
      }
      webhookEvents.set(dedupKey, result)
      return result
    },

    async refundPayment(input: { tenantId: string; requestId: string; amountMinor: number; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!input.requestId.trim() || !input.idempotencyKey.trim() || !Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new AppError('validation_failed', '退款参数无效')
      }

      const rKey = `${tid}\0${input.idempotencyKey}`
      const cached = refundIdem.get(rKey)
      if (cached) {
        return cached
      }

      const requestId = input.requestId.trim()
      const sKey = sessionKey(tid, requestId)
      const session = sessions.get(sKey)
      if (!session) {
        throw new AppError('not_found', `未找到租户 ${tid} 的支付单 ${requestId}`)
      }
      if (input.amountMinor > session.amountMinor) {
        throw new AppError('validation_failed', '退款金额不能超过原收款金额')
      }
      if (session.status !== 'SUCCEEDED') {
        throw new AppError('invalid_state', `当前支付状态 ${session.status} 不允许退款`)
      }
      const alreadyRefunded = refundedMinorBySession.get(sKey) ?? 0
      if (alreadyRefunded + input.amountMinor > session.amountMinor) {
        throw new AppError('invalid_state', '累计退款金额不能超过原收款金额', {
          refundedMinor: alreadyRefunded,
          requestedMinor: input.amountMinor,
          amountMinor: session.amountMinor,
        })
      }
      const totalRefunded = alreadyRefunded + input.amountMinor
      refundedMinorBySession.set(sKey, totalRefunded)

      const refundResult = {
        refundId: `sbx-ref-${sha256Hex(`${tid}:${requestId}:${input.idempotencyKey}`).slice(0, 16)}`,
        status: 'REFUNDED' as const,
        sandbox: true,
      }
      if (totalRefunded === session.amountMinor) {
        sessions.set(sKey, {
          ...session,
          status: 'REFUNDED',
        })
      }
      refundIdem.set(rKey, refundResult)
      return refundResult
    },

    getSession(tenantId: string, requestId: string) {
      return sessions.get(sessionKey(tenantId, requestId.trim())) ?? null
    },
  }
}

// ---------------------------------------------------------------- 5. SocialAggregatorAdapter (bundle.social sandbox)

export function createSandboxSocialAdapter(): SocialAggregatorAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('bundle-social')
  const postsById = new Map<string, PublishedSocialPost>()
  const postIdem = new Map<string, PublishedSocialPost>()

  return {
    systemCode: 'bundle-social',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide: '切换至生产 bundle.social 社媒聚合服务时：对接 BUNDLE_SOCIAL_API_KEY 团队组织与帖子排期接口，保留 TikTok 草稿箱投递模式与幂等键去重。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [id, post] of postsById.entries()) {
        if (post.tenantId === tenantId) {
          postsById.delete(id)
          deletedCount += 1
        }
      }
      const prefix = `${tenantId}\0`
      for (const key of [...postIdem.keys()]) {
        if (key.startsWith(prefix)) {
          postIdem.delete(key)
        }
      }
      return {
        deletedCount,
        proofId: `proof-social-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const post of postsById.values()) {
        if (post.tenantId === tenantId) records.push({ kind: 'post', ...post })
      }
      return buildTenantExport('bundle-social', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const post of postsById.values()) {
        if (post.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async publishPost(input: { tenantId: string; platform: string; text: string; delivery?: 'PUBLISHED' | 'TIKTOK_DRAFT_BOX'; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const platform = input.platform.trim().toLowerCase()
      if (!platform || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '发帖平台与 idempotencyKey 不能为空')
      }

      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = postIdem.get(idemKey)
      if (existing) {
        return { post: existing, deduplicated: true }
      }

      const delivery = input.delivery ?? (platform === 'tiktok' ? 'TIKTOK_DRAFT_BOX' : 'PUBLISHED')
      const externalPostId = `sbx-post-${sha256Hex(`${tid}:${platform}:${input.idempotencyKey}`).slice(0, 16)}`
      const post: PublishedSocialPost = {
        externalPostId,
        tenantId: tid,
        platform,
        delivery,
        url: `https://sandbox-social.local/${encodeURIComponent(platform)}/${externalPostId}`,
        idempotencyKey: input.idempotencyKey,
        sandbox: true,
      }
      postsById.set(externalPostId, post)
      postIdem.set(idemKey, post)
      return { post, deduplicated: false }
    },

    async deletePost(tenantId: string, externalPostId: string) {
      const tid = assertValidTenantId(tenantId)
      const post = postsById.get(externalPostId)
      if (!post || post.tenantId !== tid) {
        return false
      }
      postsById.delete(externalPostId)
      return true
    },

    listTenantPosts(tenantId: string): readonly PublishedSocialPost[] {
      const out: PublishedSocialPost[] = []
      for (const post of postsById.values()) {
        if (post.tenantId === tenantId) {
          out.push(post)
        }
      }
      return out
    },
  }
}

// ---------------------------------------------------------------- 6. KybScreeningAdapter (sandbox)

const SANCTIONED_COUNTRIES = new Set(['KP', 'IR', 'SY', 'CU', 'RU', 'BY'])
// 排除马来西亚企业常见法定后缀 Sdn Bhd / Sdn. Bhd.，避免误判为 OFAC SDN 制裁名单
const SANCTION_KEYWORD_RE = /\b(?:sanction(?:ed)?|ofac|sdn(?!\s*\.?\s*bhd\b)|restricted|embargo)\b/i

export function createSandboxKybAdapter(): KybScreeningAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('kyb-screening')
  const screenings = new Map<string, { tenantId: string; screeningRef: string; sanctionHit: boolean }>()

  return {
    systemCode: 'kyb-screening',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide: '切换至选定的企业验证与 OFAC/UN 制裁筛查供应商时：对接供应商实体筛查 API 与持续监控回调，命中或疑似命中一律转入运营台人工复核队列。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [ref, entry] of screenings.entries()) {
        if (entry.tenantId === tenantId) {
          screenings.delete(ref)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-kyb-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const [ref, entry] of screenings.entries()) {
        if (entry.tenantId === tenantId) records.push({ kind: 'screening', ref, ...entry })
      }
      return buildTenantExport('kyb-screening', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const entry of screenings.values()) {
        if (entry.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async screenEntity(input: {
      tenantId: string
      legalName: string
      country: string
      beneficialOwners: readonly { name: string; residencyCountry: string }[]
    }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const countryCode = input.country.trim().toUpperCase()
      const hitCountry =
        SANCTIONED_COUNTRIES.has(countryCode) || input.beneficialOwners.some((owner) => SANCTIONED_COUNTRIES.has(owner.residencyCountry.trim().toUpperCase()))
      const hitName = SANCTION_KEYWORD_RE.test(input.legalName) || input.beneficialOwners.some((owner) => SANCTION_KEYWORD_RE.test(owner.name))
      const sanctionHit = hitCountry || hitName
      const screeningRef = `sbx-kyb-${sha256Hex(`${tid}:${input.legalName}:${countryCode}`).slice(0, 16)}`
      screenings.set(screeningRef, {
        tenantId: tid,
        screeningRef,
        sanctionHit,
      })
      return {
        sandbox: true,
        sanctionHit,
        requiresManualReview: sanctionHit,
        screeningRef,
      }
    },
  }
}
