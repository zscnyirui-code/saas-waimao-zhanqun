// A6 14类事件六渠道通知中心实现：免打扰个人时区计算+安全事件穿透、短时合并窗口、多渠道回退链、WhatsApp计费保护、出站隐私脱敏与15分钟一次性快捷操作短链。

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { redactPiiText } from '@platform/ai-gateway'
import { AppError } from '@platform/core'
import { renderNotificationCopy } from './notification-event-copy.ts'
import {
  type MemberNotificationPreference,
  type NotificationChannelKind,
  type NotificationDispatchResult,
  type NotificationEventCode,
  type NotificationsAndCrmProDeps,
  type QuickActionTokenGrant,
  STANDARD_NOTIFICATION_EVENTS,
  type TelegramBindingRecord,
} from './notifications-and-crm-pro.ts'
import { requireNonEmptyString } from './store.ts'

const QUICK_ACTION_TTL_MS = 15 * 60 * 1000
const WHATSAPP_TEMPLATE_COST_MICROS = 5_000

const SECURITY_CRITICAL_EVENTS = new Set<NotificationEventCode>(['SECURITY_NEW_DEVICE_LOGIN', 'SECURITY_OWNERSHIP_TRANSFER'])

const BATCHABLE_EVENTS = new Set<NotificationEventCode>([
  'INQUIRY_NEW_RECEIVED',
  'QUOTE_BUYER_VIEWED',
  'PAYMENT_MILESTONE_SUCCEEDED',
  'WALLET_BALANCE_LOW',
  'CERT_EXPIRING_SOON',
  'SITE_PUBLISH_COMPLETED',
])

const VALID_ACTION_KINDS = new Set<QuickActionTokenGrant['actionKind']>(['VIEW_INQUIRY', 'APPROVE_SOCIAL_DRAFT', 'ACKNOWLEDGE_ALERT'])

interface CatalogItem {
  readonly code: NotificationEventCode
  readonly isSecurityCritical: boolean
  readonly batchable: boolean
}

interface CoalescedBatch {
  readonly groupKey: string
  readonly tenantId: string
  readonly recipientUserId: string
  readonly eventCode: NotificationEventCode
  readonly startMs: number
  readonly endMs: number
  count: number
  digestEventId?: string
  sending: boolean
}

interface InAppInboxEntry {
  readonly eventId: string
  readonly eventCode: NotificationEventCode
  readonly summary: string
  readonly createdAtIso: string
}

interface SignedQuickActionPayload {
  readonly v: 1
  readonly nonce: string
  readonly tenantId: string
  readonly userId: string
  readonly actionKind: QuickActionTokenGrant['actionKind']
  readonly targetId: string
  readonly expiresAtMs: number
}

function getLocalMinuteInTimeZone(date: Date, timeZone: string): number {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date)
  } catch {
    throw new AppError('invalid_input', `无效的时区标识: ${timeZone}`)
  }
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value)
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) throw new AppError('invalid_input', '无法确定收件人本地时间')
  return (hour % 24) * 60 + minute
}

type QuietWindow = readonly [start: number, end: number]
type StoredPreference = MemberNotificationPreference & { readonly quietWindow: QuietWindow | null }

function normalizeQuietWindow(pref: MemberNotificationPreference): QuietWindow | null {
  const { quietStartMinute, quietEndMinute, dndStartHourLocal, dndEndHourLocal } = pref
  const hasMinutes = quietStartMinute !== undefined || quietEndMinute !== undefined
  const hasHours = dndStartHourLocal !== undefined || dndEndHourLocal !== undefined
  if (hasMinutes && hasHours) throw new AppError('invalid_input', '免打扰分钟与整点格式不能混用')
  if ((!hasMinutes && !hasHours) || (quietStartMinute === null && quietEndMinute === null)) return null

  const start = hasMinutes ? quietStartMinute : dndStartHourLocal
  const end = hasMinutes ? quietEndMinute : dndEndHourLocal
  const scale = hasMinutes ? 1 : 60
  const max = hasMinutes ? 1439 : 23
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max
  if (!valid(start) || !valid(end) || start === end) throw new AppError('invalid_input', '免打扰起止须成对提供，且是范围内不同的整数')
  return [start * scale, end * scale]
}

/** A6-09 出站通知摘要严格脱敏：严禁暴露买家完整明文邮箱、电话或长段私密留言正文 */
function buildPrivacySafeSubject(rawSubjectName?: string): string {
  return rawSubjectName ? redactPiiText(rawSubjectName).text.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
}

/** 只在投递边界把传输故障视为渠道失败；策略、限流和计费拒绝不能靠换渠道绕过。 */
async function transportAccepted(deliver: () => Promise<boolean>): Promise<boolean> {
  try {
    return await deliver()
  } catch (error) {
    if (error instanceof AppError && error.code !== 'external_unavailable') {
      throw error
    }
    return false
  }
}

export function createNotificationsHubHandlers(deps: NotificationsAndCrmProDeps, getNow: () => Date) {
  const hmacMaterial = deps.signingSecret && deps.signingSecret.trim().length > 0 ? deps.signingSecret : randomBytes(32).toString('hex')
  const catalog: readonly CatalogItem[] = STANDARD_NOTIFICATION_EVENTS.map((code) => {
    const isSecurityCritical = SECURITY_CRITICAL_EVENTS.has(code)
    return {
      code,
      isSecurityCritical,
      batchable: !isSecurityCritical && BATCHABLE_EVENTS.has(code),
    }
  })
  const catalogByCode = new Map<NotificationEventCode, CatalogItem>(catalog.map((item) => [item.code, item]))

  const prefsByMember = new Map<string, StoredPreference>()
  const telegramBindingsByMember = new Map<string, TelegramBindingRecord & { readonly verificationCodeHash: Buffer | null }>()
  const coalescedBatches = new Set<CoalescedBatch>()
  const latestBatchByGroup = new Map<string, CoalescedBatch>()
  const inAppInboxByMember = new Map<string, InAppInboxEntry[]>()
  const consumedQuickActionNonces = new Set<string>()

  function hashVerificationCode(code: string): Buffer {
    return createHash('sha256').update(code, 'utf8').digest()
  }

  function cloneTelegramBinding(record: TelegramBindingRecord): TelegramBindingRecord {
    return {
      tenantId: record.tenantId,
      userId: record.userId,
      chatId: record.chatId,
      handle: record.handle,
      status: record.status,
      verifiedAtIso: record.verifiedAtIso,
      updatedAtIso: record.updatedAtIso,
    }
  }

  function inMemberQuietHours(pref: StoredPreference, at: Date): boolean {
    if (!pref.quietWindow) return false
    const [start, end] = pref.quietWindow
    const minute = getLocalMinuteInTimeZone(at, pref.timeZone)
    return start < end ? minute >= start && minute < end : minute >= start || minute < end
  }

  function listRegisteredEventCatalog(): readonly CatalogItem[] {
    return catalog.map((item) => ({ ...item }))
  }

  function setMemberNotificationPreference(pref: MemberNotificationPreference): void {
    const tenantId = requireNonEmptyString(pref.tenantId, 'tenantId')
    const userId = requireNonEmptyString(pref.userId, 'userId')
    const timeZone = requireNonEmptyString(pref.timeZone, 'timeZone')
    // 立即校验 IANA 时区合法性
    getLocalMinuteInTimeZone(getNow(), timeZone)
    const quietWindow = normalizeQuietWindow(pref)

    prefsByMember.set(`${tenantId}\0${userId}`, {
      ...pref,
      tenantId,
      userId,
      timeZone,
      preferredChannels: [...pref.preferredChannels],
      quietWindow,
    })
  }

  function appendInAppInbox(tenantId: string, userId: string, entry: InAppInboxEntry): void {
    const key = `${tenantId}\0${userId}`
    const existing = inAppInboxByMember.get(key) ?? []
    existing.push(entry)
    inAppInboxByMember.set(key, existing)
  }

  async function trySendOnSingleChannel(params: {
    readonly channel: NotificationChannelKind
    readonly tenantId: string
    readonly recipientUserId: string
    readonly recipientEmail: string
    readonly eventId: string
    readonly eventCode: NotificationEventCode
    readonly title: string
    readonly redactedSummary: string
    readonly createdAtIso: string
    readonly whatsappPaidOptIn: boolean
  }): Promise<{ readonly ok: boolean; readonly walletChargedMicros: number }> {
    const { channel, tenantId, recipientUserId, recipientEmail, eventId, eventCode, redactedSummary, createdAtIso, whatsappPaidOptIn } = params
    const outboundPayload = JSON.stringify({
      eventId,
      tenantId,
      eventCode,
      title: params.title,
      summary: redactedSummary,
      createdAtIso,
    })

    const sender = deps.channelSender
    const sendTo = (recipient: string): Promise<boolean> =>
      sender ? transportAccepted(async () => (await sender(channel, recipient, outboundPayload)).ok) : Promise.resolve(false)

    if (channel === 'WHATSAPP_TEMPLATE') {
      if (!whatsappPaidOptIn) {
        return { ok: false, walletChargedMicros: 0 }
      }
      const wallet = deps.walletForTenant(tenantId)
      const avail = await wallet.available()
      if (!avail || avail.availableMicros < WHATSAPP_TEMPLATE_COST_MICROS) {
        return { ok: false, walletChargedMicros: 0 }
      }
      if (!(await sendTo(recipientUserId))) {
        return { ok: false, walletChargedMicros: 0 }
      }
      try {
        await wallet.charge({
          taskKey: 'notify.whatsapp_template',
          costMicrosUsd: WHATSAPP_TEMPLATE_COST_MICROS,
          idempotencyKey: `notify-wa:${tenantId}:${eventId}`,
        })
        return { ok: true, walletChargedMicros: WHATSAPP_TEMPLATE_COST_MICROS }
      } catch (err) {
        if (err instanceof AppError && (err.code === 'insufficient_balance' || err.code === 'budget_exceeded')) {
          return { ok: false, walletChargedMicros: 0 }
        }
        throw err
      }
    }

    if (channel === 'IN_APP') {
      if (sender && !(await sendTo(recipientUserId))) {
        return { ok: false, walletChargedMicros: 0 }
      }
      appendInAppInbox(tenantId, recipientUserId, {
        eventId,
        eventCode,
        summary: redactedSummary,
        createdAtIso,
      })
      return { ok: true, walletChargedMicros: 0 }
    }

    if (channel === 'EMAIL') {
      if (sender) {
        return { ok: await sendTo(recipientEmail), walletChargedMicros: 0 }
      }
      const ok = await transportAccepted(async () => {
        await deps.mail.sendMail({
          tenantId,
          to: recipientEmail,
          subject: params.title,
          bodyText: redactedSummary,
          idempotencyKey: `notify-mail:${tenantId}:${eventId}`,
        })
        return true
      })
      return { ok, walletChargedMicros: 0 }
    }

    if (channel === 'TELEGRAM') {
      const binding = telegramBindingsByMember.get(`${tenantId}\0${recipientUserId}`)
      if (binding) {
        if (binding.status !== 'VERIFIED') {
          return { ok: false, walletChargedMicros: 0 }
        }
        return { ok: await sendTo(binding.chatId), walletChargedMicros: 0 }
      }
      return { ok: await sendTo(recipientUserId), walletChargedMicros: 0 }
    }

    // WEB_PUSH / WECHAT_TEMPLATE
    return { ok: await sendTo(recipientUserId), walletChargedMicros: 0 }
  }

  async function deliverAcrossChannelChain(params: {
    readonly tenantId: string
    readonly recipientUserId: string
    readonly recipientEmail: string
    readonly eventId: string
    readonly eventCode: NotificationEventCode
    readonly title: string
    readonly redactedSummary: string
    readonly createdAtIso: string
  }): Promise<{
    readonly status: 'DELIVERED' | 'FALLBACK_DELIVERED'
    readonly deliveredChannel: NotificationChannelKind
    readonly walletChargedMicros: number
  }> {
    const pref = prefsByMember.get(`${params.tenantId}\0${params.recipientUserId}`)
    // A6-04：未设置时可走邮件；显式关闭全部站外渠道时，回退也不能重新打开邮件。
    const chain: NotificationChannelKind[] = [...new Set(pref?.preferredChannels ?? [])]
    const allowOutbound = !pref || chain.some((channel) => channel !== 'IN_APP')
    if (allowOutbound && !chain.includes('EMAIL')) chain.push('EMAIL')
    if (!chain.includes('IN_APP')) chain.push('IN_APP')

    for (let idx = 0; idx < chain.length; idx++) {
      const channel = chain[idx]
      if (!channel) continue
      const attempt = await trySendOnSingleChannel({
        ...params,
        channel,
        whatsappPaidOptIn: Boolean(pref?.whatsappPaidOptIn),
      })
      if (attempt.ok) {
        return {
          status: idx === 0 ? 'DELIVERED' : 'FALLBACK_DELIVERED',
          deliveredChannel: channel,
          walletChargedMicros: attempt.walletChargedMicros,
        }
      }
    }

    // 极端情况下所有外部发送器均拒绝时，强制落站内收件箱防丢失
    appendInAppInbox(params.tenantId, params.recipientUserId, {
      eventId: params.eventId,
      eventCode: params.eventCode,
      summary: params.redactedSummary,
      createdAtIso: params.createdAtIso,
    })
    return {
      status: 'FALLBACK_DELIVERED',
      deliveredChannel: 'IN_APP',
      walletChargedMicros: 0,
    }
  }

  async function dispatchNotification(input: {
    readonly tenantId: string
    readonly recipientUserId: string
    readonly recipientEmail: string
    readonly eventCode: NotificationEventCode
    readonly rawSubjectName?: string
    readonly rawBuyerEmail?: string
    readonly rawBuyerMessage?: string
    readonly coalesceWindowMs?: number
  }): Promise<NotificationDispatchResult> {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const recipientUserId = requireNonEmptyString(input.recipientUserId, 'recipientUserId')
    const recipientEmail = requireNonEmptyString(input.recipientEmail, 'recipientEmail').toLowerCase()
    const eventMeta = catalogByCode.get(input.eventCode)
    if (!eventMeta) {
      throw new AppError('invalid_input', `未知的通知事件编码: ${String(input.eventCode)}`)
    }

    const nowDate = getNow()
    const createdAtIso = nowDate.toISOString()
    const eventId = `ntf-${randomUUID()}`
    const pref = prefsByMember.get(`${tenantId}\0${recipientUserId}`)
    const { title, summary: redactedSummary } = renderNotificationCopy(input.eventCode, pref?.locale, {
      safeSubject: buildPrivacySafeSubject(input.rawSubjectName),
    })
    let bypassedDndForSecurity = false

    if (pref) {
      if (inMemberQuietHours(pref, nowDate)) {
        if (eventMeta.isSecurityCritical) {
          bypassedDndForSecurity = true
        } else {
          return {
            eventId,
            status: 'DEFERRED_DND',
            deliveredChannel: null,
            bypassedDndForSecurity: false,
            walletChargedMicros: 0,
            redactedSummary,
          }
        }
      }
    }

    if (!eventMeta.isSecurityCritical && eventMeta.batchable && typeof input.coalesceWindowMs === 'number' && input.coalesceWindowMs > 0) {
      const groupKey = JSON.stringify([tenantId, recipientUserId, input.eventCode])
      const nowMs = nowDate.getTime()
      const latest = latestBatchByGroup.get(groupKey)
      // 窗口由首条通知固定；已开始投递的摘要不再接收新通知。
      if (latest && !latest.digestEventId && nowMs >= latest.startMs && nowMs < latest.endMs) {
        latest.count++
      } else {
        const batch: CoalescedBatch = {
          groupKey,
          tenantId,
          recipientUserId,
          eventCode: input.eventCode,
          startMs: nowMs,
          endMs: nowMs + input.coalesceWindowMs,
          count: 1,
          sending: false,
        }
        coalescedBatches.add(batch)
        latestBatchByGroup.set(groupKey, batch)
      }
      return {
        eventId,
        status: 'BATCH_QUEUED',
        deliveredChannel: null,
        bypassedDndForSecurity: false,
        walletChargedMicros: 0,
        redactedSummary,
      }
    }

    const delivery = await deliverAcrossChannelChain({
      tenantId,
      recipientUserId,
      recipientEmail,
      eventId,
      eventCode: input.eventCode,
      title,
      redactedSummary,
      createdAtIso,
    })

    return {
      eventId,
      status: delivery.status,
      deliveredChannel: delivery.deliveredChannel,
      bypassedDndForSecurity,
      walletChargedMicros: delivery.walletChargedMicros,
      redactedSummary,
    }
  }

  async function flushCoalescedNotifications(
    tenantId: string,
    recipientUserId: string,
    recipientEmail: string,
  ): Promise<{ readonly flushedBatches: number; readonly mergedCount: number }> {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const uid = requireNonEmptyString(recipientUserId, 'recipientUserId')
    const email = requireNonEmptyString(recipientEmail, 'recipientEmail').toLowerCase()

    let flushedBatches = 0
    let mergedCount = 0

    for (const batch of [...coalescedBatches]) {
      if (batch.tenantId !== tid || batch.recipientUserId !== uid || !coalescedBatches.has(batch)) continue
      // 同一收件人的并行 flush 不越过正在发送的摘要。
      if (batch.sending) break
      // 安全事件从不入合并队列。两批之间时区、偏好或当前时间都可能变化，发送前重查；静默时保留队列。
      const pref = prefsByMember.get(`${tid}\0${uid}`)
      if (pref && inMemberQuietHours(pref, getNow())) break

      const digestEventId = batch.digestEventId ?? `ntf-batch-${randomUUID()}`
      batch.digestEventId = digestEventId
      const digest = renderNotificationCopy(batch.eventCode, pref?.locale, { count: batch.count })
      batch.sending = true
      try {
        await deliverAcrossChannelChain({
          tenantId: tid,
          recipientUserId: uid,
          recipientEmail: email,
          eventId: digestEventId,
          eventCode: batch.eventCode,
          title: digest.title,
          redactedSummary: digest.summary,
          createdAtIso: getNow().toISOString(),
        })
      } finally {
        batch.sending = false
      }

      coalescedBatches.delete(batch)
      if (latestBatchByGroup.get(batch.groupKey) === batch) latestBatchByGroup.delete(batch.groupKey)
      flushedBatches += 1
      mergedCount += batch.count
    }

    return { flushedBatches, mergedCount }
  }

  function listInAppInbox(tenantId: string, userId: string): readonly InAppInboxEntry[] {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const uid = requireNonEmptyString(userId, 'userId')
    const entries = inAppInboxByMember.get(`${tid}\0${uid}`) ?? []
    return entries.map((e) => ({ ...e }))
  }

  function signQuickActionPayload(payloadB64: string): string {
    return createHmac('sha256', hmacMaterial).update(payloadB64).digest('hex')
  }

  function createOneTimeQuickActionLink(input: {
    readonly tenantId: string
    readonly userId: string
    readonly actionKind: QuickActionTokenGrant['actionKind']
    readonly targetId: string
  }): QuickActionTokenGrant {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const userId = requireNonEmptyString(input.userId, 'userId')
    const targetId = requireNonEmptyString(input.targetId, 'targetId')
    if (!VALID_ACTION_KINDS.has(input.actionKind)) {
      throw new AppError('invalid_input', `不支持的快捷操作类型: ${String(input.actionKind)}`)
    }

    const expiresAtMs = getNow().getTime() + QUICK_ACTION_TTL_MS
    const payload: SignedQuickActionPayload = {
      v: 1,
      nonce: randomUUID(),
      tenantId,
      userId,
      actionKind: input.actionKind,
      targetId,
      expiresAtMs,
    }
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    const signatureHex = signQuickActionPayload(payloadB64)

    return {
      token: `${payloadB64}.${signatureHex}`,
      expiresAtMs,
      actionKind: input.actionKind,
    }
  }

  function consumeOneTimeQuickActionLink(token: string): {
    readonly tenantId: string
    readonly userId: string
    readonly actionKind: QuickActionTokenGrant['actionKind']
    readonly targetId: string
  } {
    const raw = requireNonEmptyString(token, 'token')
    const dotIdx = raw.indexOf('.')
    if (dotIdx <= 0 || raw.indexOf('.', dotIdx + 1) !== -1) {
      throw new AppError('unauthenticated', '快捷操作令牌格式无效')
    }
    const payloadB64 = raw.slice(0, dotIdx)
    const sigHex = raw.slice(dotIdx + 1)
    if (!/^[a-f0-9]{64}$/.test(sigHex)) {
      throw new AppError('unauthenticated', '快捷操作令牌签名格式无效')
    }

    const expectedHex = signQuickActionPayload(payloadB64)
    const actualBuf = Buffer.from(sigHex, 'hex')
    const expectedBuf = Buffer.from(expectedHex, 'hex')
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      throw new AppError('unauthenticated', '快捷操作令牌签名校验失败')
    }

    let parsed: SignedQuickActionPayload
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SignedQuickActionPayload
    } catch {
      throw new AppError('unauthenticated', '快捷操作令牌载荷损坏')
    }

    if (
      parsed?.v !== 1 ||
      typeof parsed.nonce !== 'string' ||
      !parsed.nonce ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.targetId !== 'string' ||
      !VALID_ACTION_KINDS.has(parsed.actionKind) ||
      typeof parsed.expiresAtMs !== 'number'
    ) {
      throw new AppError('unauthenticated', '快捷操作令牌字段不完整')
    }

    if (getNow().getTime() > parsed.expiresAtMs) {
      throw new AppError('unauthenticated', '快捷操作链接已超过 15 分钟有效期')
    }

    if (consumedQuickActionNonces.has(parsed.nonce)) {
      throw new AppError('conflict', '快捷操作链接已被使用，禁止重放')
    }
    consumedQuickActionNonces.add(parsed.nonce)

    return {
      tenantId: parsed.tenantId,
      userId: parsed.userId,
      actionKind: parsed.actionKind,
      targetId: parsed.targetId,
    }
  }

  function bindTelegramChannel(input: {
    readonly tenantId: string
    readonly userId: string
    readonly chatId: string
    readonly handle?: string | null
    readonly verificationCode: string
  }): TelegramBindingRecord {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const userId = requireNonEmptyString(input.userId, 'userId')
    const chatId = requireNonEmptyString(input.chatId, 'chatId')
    const verificationCode = requireNonEmptyString(input.verificationCode, 'verificationCode')
    const handle = input.handle?.trim() ? input.handle.trim() : null
    const key = `${tenantId}\0${userId}`
    const existing = telegramBindingsByMember.get(key)
    const nowIso = getNow().toISOString()

    // A6-13：换绑 chatId 或 handle 时强制重置验证状态，防止旧验证状态越权沿用
    const sameTarget = existing && existing.chatId === chatId && existing.handle === handle
    if (sameTarget && existing.status === 'VERIFIED') {
      return cloneTelegramBinding(existing)
    }

    const stored: TelegramBindingRecord & { readonly verificationCodeHash: Buffer | null } = {
      tenantId,
      userId,
      chatId,
      handle,
      status: 'PENDING_VERIFICATION',
      verifiedAtIso: null,
      updatedAtIso: nowIso,
      verificationCodeHash: hashVerificationCode(verificationCode),
    }
    telegramBindingsByMember.set(key, stored)
    return cloneTelegramBinding(stored)
  }

  function verifyTelegramBinding(input: { readonly tenantId: string; readonly userId: string; readonly verificationCode: string }): TelegramBindingRecord {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const userId = requireNonEmptyString(input.userId, 'userId')
    const verificationCode = requireNonEmptyString(input.verificationCode, 'verificationCode')
    const key = `${tenantId}\0${userId}`
    const existing = telegramBindingsByMember.get(key)
    if (!existing?.verificationCodeHash) {
      throw new AppError('not_found', '未找到待验证的 Telegram 绑定')
    }
    const candidateHash = hashVerificationCode(verificationCode)
    if (candidateHash.length !== existing.verificationCodeHash.length || !timingSafeEqual(candidateHash, existing.verificationCodeHash)) {
      throw new AppError('unauthenticated', 'Telegram 绑定验证码不匹配')
    }
    const nowIso = getNow().toISOString()
    const verified: TelegramBindingRecord & { readonly verificationCodeHash: Buffer | null } = {
      tenantId: existing.tenantId,
      userId: existing.userId,
      chatId: existing.chatId,
      handle: existing.handle,
      status: 'VERIFIED',
      verifiedAtIso: nowIso,
      updatedAtIso: nowIso,
      verificationCodeHash: null,
    }
    telegramBindingsByMember.set(key, verified)
    return cloneTelegramBinding(verified)
  }

  function getTelegramBinding(tenantId: string, userId: string): TelegramBindingRecord | null {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const uid = requireNonEmptyString(userId, 'userId')
    const existing = telegramBindingsByMember.get(`${tid}\0${uid}`)
    return existing ? cloneTelegramBinding(existing) : null
  }

  function unbindTelegramChannel(tenantId: string, userId: string): void {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const uid = requireNonEmptyString(userId, 'userId')
    telegramBindingsByMember.delete(`${tid}\0${uid}`)
  }

  return {
    listRegisteredEventCatalog,
    setMemberNotificationPreference,
    dispatchNotification,
    flushCoalescedNotifications,
    listInAppInbox,
    createOneTimeQuickActionLink,
    consumeOneTimeQuickActionLink,
    bindTelegramChannel,
    verifyTelegramBinding,
    getTelegramBinding,
    unbindTelegramChannel,
  }
}
