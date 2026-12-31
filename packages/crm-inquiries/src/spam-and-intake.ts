// A6 通知降级 + D1 询盘入口反垃圾、幂等去重、短时合并、探针隐身与隐私保护 + D2-04 自动分配 + D4-01 自动建联系人

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import {
  type CrmInquiriesStore,
  cloneInquiry,
  hashIpForRateLimit,
  type MutableContact,
  type MutableInquiry,
  recordAudit,
  requireNonEmptyString,
  type StoredPolicy,
} from './store.ts'
import type {
  AssignmentPolicy,
  InquiryFormQuantityContext,
  InquiryIntentTier,
  InquiryRecord,
  InquirySubmissionInput,
  InquirySubmissionResult,
  MerchantNotificationReceipt,
} from './types.ts'

/** D1-04 常见免费/公共邮箱域名：不用于推导企业官网域名 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.co.jp',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  'gmx.de',
  'gmx.net',
  'web.de',
  'qq.com',
  '163.com',
  '126.com',
  'sina.com',
  'foxmail.com',
  'yeah.net',
  'naver.com',
  'daum.net',
  'hanmail.net',
  'rediffmail.com',
  't-online.de',
  'orange.fr',
  'libero.it',
  'uol.com.br',
  'bol.com.br',
  '139.com',
  '189.cn',
  'sohu.com',
  'aliyun.com',
  '21cn.com',
  'tom.com',
  'sina.cn',
  'vip.sina.com',
  'vip.qq.com',
  'vip.163.com',
  'vip.126.com',
])

/** The same providers under their country domains: hotmail.de, yahoo.fr, live.com.au */
const PUBLIC_EMAIL_FAMILY = /^(hotmail|yahoo|live|outlook|gmx)\.(com|net|[a-z]{2}|(co|com)\.[a-z]{2})$/

export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAINS.has(domain) || PUBLIC_EMAIL_FAMILY.test(domain)
}

/** D1-04 一次性/临时邮箱黑名单 */
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  'guerrillamail.com',
  'guerrillamail.net',
  '10minutemail.com',
  'yopmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'fakeinbox.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'mintemail.com',
  'mytemp.email',
  'mohmal.com',
  'tempmailo.com',
  'burnermail.io',
  'mailnesia.com',
  'spamgourmet.com',
  'discard.email',
])

export const URL_RE = /(?:https?:\/\/|www\.)[^\s"'<>]+/gi
export const PROMO_SPAM_RE =
  /\b(?:seo|backlinks?|buy\s+cheap\s+traffic|boost\s+your\s+(?:google|website|ranking|traffic)|guest\s+post|link\s+building|casino|crypto\s+airdrop|viagra|cialis|forex\s+signals|guaranteed\s+first\s+page)\b/i
const TECH_INTENT_RE = /\b(?:datasheet|spec(?:ification)?s?|delivery|schedule|fob|cif|exw|ddp|moq|quote|quotation|sample|ip[0-9]{2}|iso\s*\d+|ce|rohs|ul)\b/i

const IP_RATE_WINDOW_MS = 10 * 60 * 1000
const IP_RATE_MAX_SUBMISSIONS = 5
const SHORT_MERGE_WINDOW_MS = 10 * 60 * 1000
const SPAM_THRESHOLD = 60

export function extractEmailDomain(email: string): string {
  const atIdx = email.lastIndexOf('@')
  return atIdx >= 0
    ? email
        .slice(atIdx + 1)
        .trim()
        .toLowerCase()
    : ''
}

export function isDisposableDomain(domain: string): boolean {
  if (!domain) return false
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true
  for (const d of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${d}`)) return true
  }
  return false
}

export function inferCompanyDomain(domain: string, hasValidMxRecord: boolean | undefined): string | null {
  if (!domain || hasValidMxRecord === false) return null
  if (isPublicEmailDomain(domain) || isDisposableDomain(domain)) return null
  return domain
}

function recordAndCheckIpRateLimit(store: CrmInquiriesStore, tenantId: string, sourceIp: string, nowMs: number): boolean {
  if (!sourceIp.trim()) return false
  const ipHash = hashIpForRateLimit(tenantId, sourceIp)
  const cutoff = nowMs - IP_RATE_WINDOW_MS
  const existing = store.ipRateWindowByHash.get(ipHash) ?? []
  const recent = existing.filter((ts) => ts > cutoff)
  recent.push(nowMs)
  store.ipRateWindowByHash.set(ipHash, recent)
  return recent.length > IP_RATE_MAX_SUBMISSIONS
}

interface SpamEvaluation {
  readonly spamScore: number
  readonly quarantinedAsSpam: boolean
  readonly reasons: string[]
}

function evaluateAntiSpam(store: CrmInquiriesStore, input: InquirySubmissionInput, domain: string, nowMs: number): SpamEvaluation {
  let score = 0
  const reasons: string[] = []

  // D1-04 隐形人机验证
  if (!input.turnstileVerified) {
    score += 100
    reasons.push('turnstile_failed')
  }

  // D1-04 隐藏诱饵蜜罐字段
  if (typeof input.honeypotValue === 'string' && input.honeypotValue.trim().length > 0) {
    score += 100
    reasons.push('honeypot_triggered')
  }

  // D1-04 一次性邮箱与 MX 记录检查
  if (!domain || isDisposableDomain(domain)) {
    score += 80
    reasons.push('disposable_or_invalid_email_domain')
  }
  if (input.hasValidMxRecord === false) {
    score += 80
    reasons.push('invalid_mx_record')
  }

  // D1-04 同 IP 短时间高频限流（探针跳过限流，避免误伤连通性自检）
  if (!input.syntheticProbe && recordAndCheckIpRateLimit(store, input.tenantId, input.sourceIpForRateLimit, nowMs)) {
    score += 80
    reasons.push('ip_rate_limited')
  }

  // D1-04 外链数量与推广话术内容评分
  const urlMatches = input.message.match(URL_RE) ?? []
  if (urlMatches.length >= 3) {
    score += 60
    reasons.push('excessive_outbound_links')
  } else if (urlMatches.length === 2) {
    score += 30
    reasons.push('multiple_outbound_links')
  } else if (urlMatches.length === 1) {
    score += 10
  }

  if (PROMO_SPAM_RE.test(input.message)) {
    score += 35
    reasons.push('promotional_spam_keywords')
  }

  const spamScore = Math.min(100, score)
  return {
    spamScore,
    quarantinedAsSpam: spamScore >= SPAM_THRESHOLD,
    reasons,
  }
}

function isSpecificQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function evaluateIntentTier(
  input: InquirySubmissionInput,
  inferredCompanyDomain: string | null,
  spam: SpamEvaluation,
): { tier: InquiryIntentTier; reasons: string[] } {
  if (spam.quarantinedAsSpam) {
    return { tier: 'SUSPICIOUS', reasons: spam.reasons }
  }

  let score = 0
  const reasons: string[] = []

  if (inferredCompanyDomain !== null) {
    score += 2
    reasons.push('corporate_email_domain')
  }
  if (isSpecificQuantity(input.requestedQuantity)) {
    score += 2
    reasons.push('specific_quantity')
  }
  if ((input.productIds?.length ?? 0) > 0) {
    score += 1
    reasons.push('specific_product_interest')
  }
  if (typeof input.companyName === 'string' && input.companyName.trim().length > 0) {
    score += 1
    reasons.push('company_name_provided')
  }
  if (input.entryKind === 'QUOTE_FORM' || input.entryKind === 'INQUIRY_CART') {
    score += 1
    reasons.push('quote_or_cart_entry')
  }
  if (TECH_INTENT_RE.test(input.message)) {
    score += 1
    reasons.push('technical_or_commercial_details')
  }

  if (reasons.length === 0) {
    reasons.push('standard_inquiry')
  }

  if (spam.spamScore >= 30) {
    return { tier: 'SUSPICIOUS', reasons: [...reasons, ...spam.reasons] }
  }

  return {
    tier: score >= 4 ? 'HIGH_INTENT' : 'NORMAL',
    reasons,
  }
}

function firstAttribution(input: InquirySubmissionInput): Pick<InquiryRecord, 'utmSource' | 'landingPath'> {
  const utmSource = typeof input.utmSource === 'string' ? input.utmSource.trim() : ''
  const path = typeof input.landingPath === 'string' ? input.landingPath.split(/[?#]/, 1)[0]?.trim() : undefined
  const local = path?.startsWith('/') && !path.startsWith('//') && !/[\\\s\p{Cc}]/u.test(path)
  return {
    ...(utmSource ? { utmSource } : {}),
    ...(local ? { landingPath: path } : {}),
  }
}

function findMergeTarget(store: CrmInquiriesStore, tenantId: string, normalizedEmail: string, nowMs: number): MutableInquiry | undefined {
  let latestMatch: MutableInquiry | undefined
  let latestCreatedMs = -1
  const minCreatedMs = nowMs - SHORT_MERGE_WINDOW_MS

  for (const inq of store.inquiriesById.values()) {
    if (inq.tenantId !== tenantId) continue
    if (inq.syntheticProbe || inq.quarantinedAsSpam || inq.status === 'SPAM') continue
    if (inq.status === 'WON' || inq.status === 'LOST') continue
    if (inq.buyerEmail !== normalizedEmail) continue
    const createdMs = Date.parse(inq.createdAtIso)
    if (createdMs >= minCreatedMs && createdMs > latestCreatedMs) {
      latestCreatedMs = createdMs
      latestMatch = inq
    }
  }

  return latestMatch
}

/** D4-01 为合规非探针询盘建立或去重更新联系人记录 */
export function upsertContact(
  store: CrmInquiriesStore,
  tenantId: string,
  normalizedEmail: string,
  buyerName: string,
  companyDomain: string | null,
  incrementInquiryCount: boolean,
): MutableContact {
  const key = `${tenantId}\0${normalizedEmail}`
  const existing = store.contactsByKey.get(key)
  if (existing) {
    if (incrementInquiryCount) {
      existing.inquiryCount += 1
    }
    if (!existing.companyDomain && companyDomain) {
      existing.companyDomain = companyDomain
    }
    if (buyerName.trim().length > 0) {
      existing.name = buyerName.trim()
    }
    return existing
  }

  const created: MutableContact = {
    id: randomUUID(),
    tenantId,
    email: normalizedEmail,
    name: buyerName.trim(),
    companyDomain,
    inquiryCount: 1,
  }
  store.contactsByKey.set(key, created)
  return created
}

function assignSalesRep(store: CrmInquiriesStore, tenantId: string, countryCode: string | null): string | null {
  const policy = store.policiesByTenant.get(tenantId)
  if (!policy || policy.mode === 'MANUAL' || policy.salesMemberIds.length === 0) {
    return null
  }

  if (policy.mode === 'ROUND_ROBIN') {
    const memberId = policy.salesMemberIds[policy.roundRobinCursor % policy.salesMemberIds.length] ?? null
    policy.roundRobinCursor += 1
    return memberId
  }

  // BY_COUNTRY_OR_PRODUCT：先按国家映射，无命中则回落第一位默认业务员
  const normalizedCountry = countryCode ? countryCode.trim().toUpperCase() : ''
  if (normalizedCountry && Object.hasOwn(policy.countryMap, normalizedCountry)) {
    return policy.countryMap[normalizedCountry] ?? policy.salesMemberIds[0] ?? null
  }
  return policy.salesMemberIds[0] ?? null
}

async function sendBuyerAutoReceipt(store: CrmInquiriesStore, input: InquirySubmissionInput, normalizedEmail: string): Promise<void> {
  // D1-08 买家回执自动邮件；若被退订列表拦下或临时不可用，绝不丢弃已落库询盘
  try {
    await store.deps.mail.sendMail({
      tenantId: input.tenantId,
      to: normalizedEmail,
      subject: `Inquiry Received - ${input.buyerName.trim()}`,
      bodyText: `Dear ${input.buyerName.trim()}, thank you for your inquiry. Our sales team has received your message and will respond shortly.`,
      idempotencyKey: `buyer-receipt:${input.tenantId}:${input.idempotencyKey}`,
    })
  } catch (err) {
    if (err instanceof AppError && (err.code === 'gate_blocked' || err.code === 'external_unavailable')) {
      return
    }
    throw err
  }
}

async function notifyMerchantWithDegradation(
  store: CrmInquiriesStore,
  tenantId: string,
  idempotencyKey: string,
): Promise<{
  merchantNotified: boolean
  notificationChannel: 'NONE' | 'EMAIL_FREE' | 'PAID_PUSH'
  notificationReceipt: MerchantNotificationReceipt
}> {
  const notifier = store.deps.merchantNotifier
  const deliver = async (channel: 'PAID_PUSH' | 'EMAIL_FREE'): Promise<boolean> => {
    if (!notifier) return true
    try {
      return (await notifier({ tenantId, idempotencyKey, channel })).ok
    } catch (err) {
      if (err instanceof AppError && err.code !== 'external_unavailable') {
        throw err
      }
      return false
    }
  }

  let attemptFailed = false
  let degraded = false

  // A6 / A5-14：钱包余额 > 0 走付费实时推送；仅在真实投递确认成功后才扣费，失败/余额不足/预算耗尽自动降级为免费邮件通知
  try {
    const wallet = store.deps.walletForTenant(tenantId)
    const avail = await wallet.available()
    if (avail && avail.availableMicros > 0) {
      const paidDelivered = await deliver('PAID_PUSH')
      if (paidDelivered) {
        const chargeMicros = Math.min(1_000, avail.availableMicros)
        await wallet.charge({
          taskKey: 'notify.inquiry_paid_push',
          costMicrosUsd: chargeMicros,
          idempotencyKey: `notify:${tenantId}:${idempotencyKey}`,
        })
        return {
          merchantNotified: true,
          notificationChannel: 'PAID_PUSH',
          notificationReceipt: {
            deliveryStatus: 'DELIVERED',
            channel: 'PAID_PUSH',
            billingMode: 'METERED_PAID',
            chargedMicros: chargeMicros,
            attemptFailed: false,
          },
        }
      }
      attemptFailed = true
      degraded = true
    } else {
      degraded = true
    }
  } catch (err) {
    if (err instanceof AppError && (err.code === 'insufficient_balance' || err.code === 'budget_exceeded')) {
      degraded = true
    } else {
      throw err
    }
  }

  const emailDelivered = await deliver('EMAIL_FREE')
  if (emailDelivered) {
    return {
      merchantNotified: true,
      notificationChannel: 'EMAIL_FREE',
      notificationReceipt: {
        deliveryStatus: degraded ? 'DEGRADED_FALLBACK' : 'DELIVERED',
        channel: 'EMAIL_FREE',
        billingMode: 'FREE_INCLUDED',
        chargedMicros: 0,
        attemptFailed,
      },
    }
  }

  return {
    merchantNotified: false,
    notificationChannel: 'NONE',
    notificationReceipt: {
      deliveryStatus: 'FAILED',
      channel: 'NONE',
      billingMode: 'NONE',
      chargedMicros: 0,
      attemptFailed: true,
    },
  }
}

export function createSpamAndIntakeHandlers(store: CrmInquiriesStore) {
  function setAssignmentPolicy(tenantId: string, policy: AssignmentPolicy): void {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const normalizedCountryMap: Record<string, string> = {}
    if (policy.countryMap) {
      for (const [country, userId] of Object.entries(policy.countryMap)) {
        const cc = country.trim().toUpperCase()
        const uid = userId.trim()
        if (cc && uid) {
          normalizedCountryMap[cc] = uid
        }
      }
    }

    const stored: StoredPolicy = {
      mode: policy.mode,
      salesMemberIds: policy.salesMemberIds.map((id) => id.trim()).filter(Boolean),
      countryMap: normalizedCountryMap,
      roundRobinCursor: 0,
    }
    store.policiesByTenant.set(tid, stored)
  }

  async function submitInquiry(input: InquirySubmissionInput): Promise<InquirySubmissionResult> {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const idempotencyKey = requireNonEmptyString(input.idempotencyKey, 'idempotencyKey')
    const buyerName = requireNonEmptyString(input.buyerName, 'buyerName')
    const buyerEmail = requireNonEmptyString(input.buyerEmail, 'buyerEmail').toLowerCase()
    const message = requireNonEmptyString(input.message, 'message')

    // D1-06 同 (tenantId, idempotencyKey) 严格幂等重放，不重复写库、不重复发信、不重复扣费
    const idemKey = `${tenantId}\0${idempotencyKey}`
    const existingIdem = store.submissionIdem.get(idemKey)
    if (existingIdem) {
      const liveRecord = store.inquiriesById.get(existingIdem.inquiryId)
      return {
        inquiry: cloneInquiry(liveRecord ?? existingIdem.fallbackInquiry),
        deduplicated: true,
        merchantNotified: existingIdem.merchantNotified,
        notificationChannel: existingIdem.notificationChannel,
        ...(existingIdem.notificationReceipt ? { notificationReceipt: { ...existingIdem.notificationReceipt } } : {}),
      }
    }

    const nowDate = store.now()
    const nowMs = nowDate.getTime()
    const nowIso = nowDate.toISOString()
    const domain = extractEmailDomain(buyerEmail)
    const spam = evaluateAntiSpam(store, { ...input, tenantId, idempotencyKey, buyerName, buyerEmail, message }, domain, nowMs)
    const inferredCompanyDomain = inferCompanyDomain(domain, input.hasValidMxRecord)
    const normalizedProducts = [...new Set((input.productIds ?? []).map((p) => p.trim()).filter(Boolean))]
    const requestedQuantity = normalizedProducts.length === 1 && isSpecificQuantity(input.requestedQuantity) ? input.requestedQuantity : undefined
    const intent = evaluateIntentTier({ ...input, productIds: normalizedProducts }, inferredCompanyDomain, spam)
    const buyerCountry = input.resolvedCountryCode ? input.resolvedCountryCode.trim().toUpperCase() || null : null
    const buyerPhone = input.buyerPhone?.trim() ? input.buyerPhone.trim() : null
    const companyName = typeof input.companyName === 'string' && input.companyName.trim().length > 0 ? input.companyName.trim() : undefined
    const syntheticProbe = Boolean(input.syntheticProbe)
    const unselectedContactFormQuantity =
      !spam.quarantinedAsSpam &&
      !syntheticProbe &&
      input.entryKind === 'CONTACT_FORM' &&
      normalizedProducts.length === 0 &&
      isSpecificQuantity(input.requestedQuantity)
        ? input.requestedQuantity
        : undefined

    // D2-07 短时窗口内同一买家换幂等键提交自动合并为同一会话（不建重复联系人）
    if (!spam.quarantinedAsSpam && !syntheticProbe) {
      const mergeTarget = findMergeTarget(store, tenantId, buyerEmail, nowMs)
      if (mergeTarget) {
        mergeTarget.mergedSubmissionCount += 1
        mergeTarget.message = `${mergeTarget.message}\n\n---\n${message}`
        mergeTarget.productIds = [...new Set([...mergeTarget.productIds, ...normalizedProducts])]
        // A scalar cannot describe a mixed-product thread. A productless follow-up cannot revise the previous SKU's quantity.
        if (mergeTarget.productIds.length !== 1) delete mergeTarget.requestedQuantity
        else if (requestedQuantity !== undefined) mergeTarget.requestedQuantity = requestedQuantity
        if (unselectedContactFormQuantity !== undefined) {
          const entry: InquiryFormQuantityContext = {
            submissionOrder: mergeTarget.mergedSubmissionCount,
            entryKind: 'CONTACT_FORM',
            quantity: unselectedContactFormQuantity,
            submittedAtIso: nowIso,
          }
          if (mergeTarget.formQuantityContexts) {
            mergeTarget.formQuantityContexts.push(entry)
          } else {
            mergeTarget.formQuantityContexts = [entry]
          }
        }
        if (!mergeTarget.buyerPhone && buyerPhone) {
          mergeTarget.buyerPhone = buyerPhone
        }
        if (!mergeTarget.companyName && companyName !== undefined) {
          mergeTarget.companyName = companyName
        }
        // as for telephone and company, the first one stands: anyone who knows the e-mail address can post with it
        if (!mergeTarget.shippingAddress && input.shippingAddress) mergeTarget.shippingAddress = input.shippingAddress
        if (!mergeTarget.preferredCallTime && input.preferredCallTime) mergeTarget.preferredCallTime = input.preferredCallTime
        if (mergeTarget.intentTier === 'NORMAL' && intent.tier === 'HIGH_INTENT') {
          mergeTarget.intentTier = 'HIGH_INTENT'
        }
        mergeTarget.intentReasons = [...new Set([...mergeTarget.intentReasons, ...intent.reasons])]
        const prevActivityMs = store.lastBuyerActivityMsById.get(mergeTarget.id) ?? Date.parse(mergeTarget.createdAtIso)
        store.lastBuyerActivityMsById.set(mergeTarget.id, Math.max(prevActivityMs, nowMs))

        upsertContact(store, tenantId, buyerEmail, buyerName, inferredCompanyDomain, false)
        await sendBuyerAutoReceipt(store, { ...input, tenantId, idempotencyKey, buyerName }, buyerEmail)
        const notify = await notifyMerchantWithDegradation(store, tenantId, idempotencyKey)

        const snapshot = cloneInquiry(mergeTarget)
        store.submissionIdem.set(idemKey, {
          inquiryId: mergeTarget.id,
          fallbackInquiry: snapshot,
          merchantNotified: notify.merchantNotified,
          notificationChannel: notify.notificationChannel,
          notificationReceipt: notify.notificationReceipt,
        })

        return {
          inquiry: snapshot,
          deduplicated: false,
          merchantNotified: notify.merchantNotified,
          notificationChannel: notify.notificationChannel,
          notificationReceipt: { ...notify.notificationReceipt },
        }
      }
    }

    const inquiryId = randomUUID()
    let contactId = `quarantine-${inquiryId}`
    if (!spam.quarantinedAsSpam && !syntheticProbe) {
      const contact = upsertContact(store, tenantId, buyerEmail, buyerName, inferredCompanyDomain, true)
      contactId = contact.id
    } else if (syntheticProbe) {
      contactId = `probe-${inquiryId}`
    }

    const assignedToUserId = !spam.quarantinedAsSpam && !syntheticProbe ? assignSalesRep(store, tenantId, buyerCountry) : null

    // D1-09 只保存国家代码与脱敏推导域名，绝不在入库记录中存储来源 IP
    const record: MutableInquiry = {
      id: inquiryId,
      tenantId,
      contactId,
      status: spam.quarantinedAsSpam ? 'SPAM' : 'NEW',
      intentTier: intent.tier,
      intentReasons: intent.reasons,
      spamScore: spam.spamScore,
      quarantinedAsSpam: spam.quarantinedAsSpam,
      syntheticProbe,
      assignedToUserId,
      buyerName,
      buyerEmail,
      buyerPhone,
      ...(companyName !== undefined ? { companyName } : {}),
      ...(input.shippingAddress ? { shippingAddress: input.shippingAddress } : {}),
      ...(input.preferredCallTime ? { preferredCallTime: input.preferredCallTime } : {}),
      inferredCompanyDomain,
      buyerCountry,
      message,
      mergedSubmissionCount: 1,
      productIds: normalizedProducts,
      ...(requestedQuantity !== undefined ? { requestedQuantity } : {}),
      ...(unselectedContactFormQuantity !== undefined
        ? {
            formQuantityContexts: [
              {
                submissionOrder: 1,
                entryKind: 'CONTACT_FORM',
                quantity: unselectedContactFormQuantity,
                submittedAtIso: nowIso,
              },
            ],
          }
        : {}),
      sourceSocialPostId: input.sourceSocialPostId?.trim() || null,
      ...(!spam.quarantinedAsSpam &&
      !syntheticProbe &&
      (normalizedProducts.length > 0 || input.entryKind === 'AI_CHAT_HANDOFF' || input.entryKind === 'CONTACT_FORM')
        ? firstAttribution(input)
        : {}),
      createdAtIso: nowIso,
      firstRespondedAtIso: null,
    }
    store.inquiriesById.set(inquiryId, record)
    store.lastBuyerActivityMsById.set(inquiryId, nowMs)

    let merchantNotified = false
    let notificationChannel: 'NONE' | 'EMAIL_FREE' | 'PAID_PUSH' = 'NONE'
    let notificationReceipt: MerchantNotificationReceipt = {
      deliveryStatus: 'SKIPPED',
      channel: 'NONE',
      billingMode: 'NONE',
      chargedMicros: 0,
      attemptFailed: false,
    }

    if (!spam.quarantinedAsSpam && !syntheticProbe) {
      await sendBuyerAutoReceipt(store, { ...input, tenantId, idempotencyKey, buyerName }, buyerEmail)
      const notify = await notifyMerchantWithDegradation(store, tenantId, idempotencyKey)
      merchantNotified = notify.merchantNotified
      notificationChannel = notify.notificationChannel
      notificationReceipt = notify.notificationReceipt
    }

    await recordAudit(store, {
      tenantId,
      actor: { type: syntheticProbe ? 'SYSTEM' : 'BUYER', id: null },
      action: spam.quarantinedAsSpam ? 'inquiry.quarantined_spam' : 'inquiry.submitted',
      targetType: 'inquiry',
      targetId: inquiryId,
      ip: null,
      metadata: {
        entryKind: input.entryKind,
        status: record.status,
        intentTier: record.intentTier,
        syntheticProbe,
        notificationChannel,
      },
    })

    const snapshot = cloneInquiry(record)
    store.submissionIdem.set(idemKey, {
      inquiryId,
      fallbackInquiry: snapshot,
      merchantNotified,
      notificationChannel,
      notificationReceipt,
    })

    return {
      inquiry: snapshot,
      created: true,
      deduplicated: false,
      merchantNotified,
      notificationChannel,
      notificationReceipt: { ...notificationReceipt },
    }
  }

  return {
    setAssignmentPolicy,
    submitInquiry,
  }
}
