// D4 客户分级黑名单、企业域名自动聚合、防公式注入二次验证导出、HMAC 出站 CRM Webhook 与 GDPR 买家个人数据一键级联擦除。

import { createHash, createHmac, randomUUID } from 'node:crypto'
import { redactPiiText } from '@platform/ai-gateway'
import { AppError, assertCan, assertResolvedIpsPublic, assertStaticallyPublicUrl, normalizeHostname, SYSTEM_ACTOR, type TenantContext } from '@platform/core'
import { createDefaultWebhookHostResolver } from './default-webhook-host-resolver.ts'
import type { CustomerTierTag, EnrichedCompanyAccountView, NotificationsAndCrmProDeps } from './notifications-and-crm-pro.ts'
import { extractEmailDomain, inferCompanyDomain } from './spam-and-intake.ts'
import { actorFromContext, type CrmInquiriesStore, cloneInquiry, type MutableContact, type MutableInquiry, requireNonEmptyString } from './store.ts'
import type { CrmInquiriesService, InquiryRecord } from './types.ts'

const VALID_TIER_TAGS = new Set<CustomerTierTag>(['VIP', 'NORMAL', 'WATCH', 'COMPETITOR', 'BLACKLIST'])

interface ContactEnrichmentMeta {
  jobTitle: string | null
  tierTag: CustomerTierTag
}

interface OutboundWebhookRegistration {
  readonly endpointUrl: string
  readonly hmacMaterial: string
}

interface ChatSessionPiiEntry {
  readonly tenantId: string
  readonly sessionId: string
  buyerEmail: string
  transcript: string
  scrubbed: boolean
}

function escapeSafeCsvCell(raw: string | number | null): string {
  if (raw === null) return ''
  const str = String(raw)
  // 防电子表格公式注入（=, +, -, @, Tab, CR 开头一律前置单引号，保留合法纯数字 E.164 电话）
  const needsFormulaGuard = /^\s*[=@\t\r]/.test(str) || (/^\s*[+-]/.test(str) && !/^\+\d{6,15}$/.test(str))
  const safe = needsFormulaGuard ? `'${str}` : str
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createCrmContactsProHandlers(deps: NotificationsAndCrmProDeps, crmStore: CrmInquiriesStore | undefined, getNow: () => Date) {
  const contactMetaByKey = new Map<string, ContactEnrichmentMeta>()
  const webhooksByTenant = new Map<string, OutboundWebhookRegistration[]>()
  const chatSessionsByKey = new Map<string, ChatSessionPiiEntry>()
  const suppressionTombstonesByTenant = new Map<string, Set<string>>()

  async function enrichAndTagContact(
    ctx: TenantContext,
    input: { readonly email: string; readonly name?: string; readonly jobTitle?: string; readonly tierTag: CustomerTierTag },
  ): Promise<void> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const email = requireNonEmptyString(input.email, 'email').toLowerCase()
    if (!VALID_TIER_TAGS.has(input.tierTag)) {
      throw new AppError('invalid_input', `无效的客户分级标签: ${String(input.tierTag)}`)
    }

    const key = `${ctx.tenantId}\0${email}`
    const prevMeta = contactMetaByKey.get(key)
    const nextJobTitle = input.jobTitle !== undefined ? input.jobTitle.trim() || null : (prevMeta?.jobTitle ?? null)
    contactMetaByKey.set(key, {
      jobTitle: nextJobTitle,
      tierTag: input.tierTag,
    })

    if (crmStore) {
      const domain = extractEmailDomain(email)
      const companyDomain = inferCompanyDomain(domain, true)
      const existing = crmStore.contactsByKey.get(key)
      if (existing) {
        if (input.name?.trim()) {
          existing.name = input.name.trim()
        }
        if (!existing.companyDomain && companyDomain) {
          existing.companyDomain = companyDomain
        }
      } else {
        const created: MutableContact = {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          email,
          name: input.name?.trim() || email.split('@')[0] || 'Contact',
          companyDomain,
          inquiryCount: 0,
        }
        crmStore.contactsByKey.set(key, created)
      }
    }
  }

  async function submitInquiryWithBlacklistGuard(
    input: Parameters<CrmInquiriesService['submitInquiry']>[0],
  ): Promise<{ readonly inquiry: InquiryRecord; readonly autoQuarantinedByBlacklist: boolean }> {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const idempotencyKey = requireNonEmptyString(input.idempotencyKey, 'idempotencyKey')
    const buyerName = requireNonEmptyString(input.buyerName, 'buyerName')
    const buyerEmail = requireNonEmptyString(input.buyerEmail, 'buyerEmail').toLowerCase()
    const message = requireNonEmptyString(input.message, 'message')

    const meta = contactMetaByKey.get(`${tenantId}\0${buyerEmail}`)
    if (meta?.tierTag === 'BLACKLIST' && crmStore) {
      const idemKey = `${tenantId}\0${idempotencyKey}`
      const existingIdem = crmStore.submissionIdem.get(idemKey)
      if (existingIdem) {
        const live = crmStore.inquiriesById.get(existingIdem.inquiryId)
        return {
          inquiry: cloneInquiry(live ?? existingIdem.fallbackInquiry),
          autoQuarantinedByBlacklist: true,
        }
      }

      const inquiryId = randomUUID()
      const domain = extractEmailDomain(buyerEmail)
      const inferredCompanyDomain = inferCompanyDomain(domain, input.hasValidMxRecord)
      const buyerCountry = input.resolvedCountryCode ? input.resolvedCountryCode.trim().toUpperCase() || null : null
      const buyerPhone = input.buyerPhone?.trim() ? input.buyerPhone.trim() : null
      const normalizedProducts = [...new Set((input.productIds ?? []).map((p) => p.trim()).filter(Boolean))]
      const quarantinedRecord: MutableInquiry = {
        id: inquiryId,
        tenantId,
        contactId: `blacklist-quarantine-${inquiryId}`,
        status: 'SPAM',
        intentTier: 'SUSPICIOUS',
        intentReasons: ['blacklisted_contact'],
        spamScore: 100,
        quarantinedAsSpam: true,
        syntheticProbe: Boolean(input.syntheticProbe),
        assignedToUserId: null,
        buyerName,
        buyerEmail,
        buyerPhone,
        inferredCompanyDomain,
        buyerCountry,
        message,
        mergedSubmissionCount: 1,
        productIds: normalizedProducts,
        sourceSocialPostId: input.sourceSocialPostId?.trim() || null,
        createdAtIso: getNow().toISOString(),
        firstRespondedAtIso: null,
      }

      crmStore.inquiriesById.set(inquiryId, quarantinedRecord)
      const snapshot = cloneInquiry(quarantinedRecord)
      crmStore.submissionIdem.set(idemKey, {
        inquiryId,
        fallbackInquiry: snapshot,
        merchantNotified: false,
        notificationChannel: 'NONE',
      })

      await deps.audit.record({
        tenantId,
        actor: { type: 'BUYER', id: null },
        action: 'inquiry.quarantined_blacklist',
        targetType: 'inquiry',
        targetId: inquiryId,
        ip: null,
        metadata: {
          entryKind: input.entryKind,
          status: 'SPAM',
        },
      })

      return {
        inquiry: snapshot,
        autoQuarantinedByBlacklist: true,
      }
    }

    const res = await deps.crm.submitInquiry(input)
    return {
      inquiry: res.inquiry,
      autoQuarantinedByBlacklist: false,
    }
  }

  function listCompanyAccountsByDomain(ctx: TenantContext): readonly EnrichedCompanyAccountView[] {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.view', 'read')
    const contacts = crmStore ? [...crmStore.contactsByKey.values()].filter((c) => c.tenantId === ctx.tenantId) : [...deps.crm.listContacts(ctx.tenantId)]

    const grouped = new Map<
      string,
      {
        readonly contactId: string
        readonly email: string
        readonly name: string
        readonly jobTitle: string | null
        readonly tierTag: CustomerTierTag
        readonly inquiryCount: number
      }[]
    >()

    for (const contact of contacts) {
      if (!contact.companyDomain) continue
      const meta = contactMetaByKey.get(`${ctx.tenantId}\0${contact.email.toLowerCase()}`)
      const bucket = grouped.get(contact.companyDomain) ?? []
      bucket.push({
        contactId: contact.id,
        email: contact.email,
        name: contact.name,
        jobTitle: meta?.jobTitle ?? null,
        tierTag: meta?.tierTag ?? 'NORMAL',
        inquiryCount: contact.inquiryCount,
      })
      grouped.set(contact.companyDomain, bucket)
    }

    const out: EnrichedCompanyAccountView[] = []
    for (const [companyDomain, domainContacts] of grouped.entries()) {
      const totalInquiries = domainContacts.reduce((sum, item) => sum + item.inquiryCount, 0)
      out.push({
        companyDomain,
        tenantId: ctx.tenantId,
        contacts: domainContacts,
        totalInquiries,
      })
    }
    return out
  }

  async function exportFilteredContactsCsv(
    ctx: TenantContext,
    opts: { readonly stepUpVerified: boolean; readonly tierTag?: CustomerTierTag },
  ): Promise<string> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.export', 'write')
    if (!opts.stepUpVerified) {
      throw new AppError('unauthenticated', '导出客户 CSV 需要完成二次验证')
    }

    const contacts = crmStore ? [...crmStore.contactsByKey.values()].filter((c) => c.tenantId === ctx.tenantId) : [...deps.crm.listContacts(ctx.tenantId)]

    const header = ['contactId', 'email', 'name', 'companyDomain', 'jobTitle', 'tierTag', 'inquiryCount'].join(',')
    const lines = [header]
    let exportedCount = 0

    for (const contact of contacts) {
      const meta = contactMetaByKey.get(`${ctx.tenantId}\0${contact.email.toLowerCase()}`)
      const tierTag: CustomerTierTag = meta?.tierTag ?? 'NORMAL'
      if (opts.tierTag !== undefined && tierTag !== opts.tierTag) {
        continue
      }
      lines.push(
        [
          escapeSafeCsvCell(contact.id),
          escapeSafeCsvCell(contact.email),
          escapeSafeCsvCell(contact.name),
          escapeSafeCsvCell(contact.companyDomain),
          escapeSafeCsvCell(meta?.jobTitle ?? null),
          escapeSafeCsvCell(tierTag),
          escapeSafeCsvCell(contact.inquiryCount),
        ].join(','),
      )
      exportedCount += 1
    }

    await deps.audit.record({
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'contact.export_csv',
      targetType: 'contact',
      targetId: null,
      ip: null,
      metadata: {
        exportedCount,
        tierTagFilter: opts.tierTag ?? null,
        requestId: ctx.requestId,
      },
    })

    return lines.join('\n')
  }

  /** Webhook 只允许 https：载荷含买家个人数据，不经明文 http 投递 */
  const WEBHOOK_PROTOCOLS = ['https:'] as const

  /** 规范化端点地址用于去重：主机名小写去结尾点、去默认端口与片段；无法解析返回 null */
  function endpointKey(raw: string): string | null {
    try {
      const u = new URL(raw)
      const host = u.hostname.toLowerCase().replace(/\.+$/, '')
      return `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}${decodePercentSafely(u.pathname)}${decodePercentSafely(u.search)}`
    } catch {
      return null
    }
  }

  /** 去重用：还原百分号编码（/%68ook 与 /hook 视为同一地址）；编码不合法时保留原样 */
  function decodePercentSafely(part: string): string {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  }

  let defaultResolver: ((hostname: string) => Promise<readonly string[]>) | undefined

  const DEADLINE = Symbol('deadline_exceeded')

  /** 让 promise 与整体 deadline 赛跑；deadline 先到返回 DEADLINE。输掉的 promise 之后的拒绝被吞掉，不留未处理拒绝。 */
  function raceDeadline<T>(p: Promise<T>, signal: AbortSignal): Promise<T | typeof DEADLINE> {
    if (signal.aborted) {
      p.catch(() => undefined)
      return Promise.resolve(DEADLINE)
    }
    return new Promise<T | typeof DEADLINE>((resolve, reject) => {
      const onAbort = (): void => resolve(DEADLINE)
      signal.addEventListener('abort', onAbort, { once: true })
      p.then(
        (v) => {
          signal.removeEventListener('abort', onAbort)
          resolve(v)
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort)
          if (signal.aborted) resolve(DEADLINE)
          else reject(err)
        },
      )
    })
  }

  type DeliveryTarget =
    | { readonly ok: true; readonly href: string; readonly pinnedIps: readonly string[] }
    | { readonly ok: false; readonly host: string; readonly reason: string }

  /** 配置项须为正整数（且不超过 max），否则 fail-closed 报 invalid_input，不静默退化 */
  function positiveIntOption(value: number | undefined, fallback: number, name: string, max = Number.MAX_SAFE_INTEGER): number {
    if (value === undefined) return fallback
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new AppError('invalid_input', `配置项 ${name} 须为 1 到 ${max} 之间的整数`)
    }
    return value
  }

  function hostOf(endpointUrl: string): string {
    try {
      return normalizeHostname(new URL(endpointUrl).hostname)
    } catch {
      return ''
    }
  }

  /** 复核端点并返回本次投递固定的公网 IP；不可投递时给出主机名与原因（供审计）。每次投递每个主机名端点只解析一次。 */
  async function resolveDeliveryTarget(endpointUrl: string, signal: AbortSignal): Promise<DeliveryTarget> {
    let host = hostOf(endpointUrl)
    try {
      const checked = assertStaticallyPublicUrl(endpointUrl, { protocols: WEBHOOK_PROTOCOLS, deniedCidrs: deps.webhookDeniedCidrs })
      host = checked.host
      const href = new URL(endpointUrl).href
      if (checked.literalIp) {
        return { ok: true, href, pinnedIps: [checked.host.replace(/^\[|\]$/g, '')] }
      }
      // 未注入解析器时用默认解析器（独立 Resolver，8.8.8.8）；解析失败或为空一律拒绝，永远不把空 pinnedIps 交给发送器
      defaultResolver ??= createDefaultWebhookHostResolver()
      const resolveHost = deps.resolveWebhookHostIps ?? defaultResolver
      const resolved = await raceDeadline(resolveHost(checked.host), signal)
      if (resolved === DEADLINE) {
        return { ok: false, host, reason: 'deadline_exceeded' }
      }
      const ips = [...resolved]
      assertResolvedIpsPublic(checked.host, ips, { deniedCidrs: deps.webhookDeniedCidrs })
      return { ok: true, href, pinnedIps: ips }
    } catch (err) {
      const reason = err instanceof AppError ? err.code : 'resolve_failed'
      return { ok: false, host, reason }
    }
  }

  function registerOutboundCrmWebhook(ctx: TenantContext, input: { readonly endpointUrl: string; readonly secret: string }): void {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.export', 'write')
    const endpointUrl = requireNonEmptyString(input.endpointUrl, 'endpointUrl')
    const hmacMaterial = requireNonEmptyString(input.secret, 'secret')

    // I6-06：注册时同步做静态 SSRF 检查（协议、保留主机名、IP 字面量）；投递时再复核，必要时解析复核
    assertStaticallyPublicUrl(endpointUrl, { protocols: WEBHOOK_PROTOCOLS, deniedCidrs: deps.webhookDeniedCidrs })
    const key = endpointKey(endpointUrl)
    const existing = webhooksByTenant.get(ctx.tenantId) ?? []
    if (existing.some((h) => h.endpointUrl === endpointUrl || (key !== null && endpointKey(h.endpointUrl) === key))) {
      throw new AppError('conflict', '该 Webhook 地址已注册，请先移除旧注册')
    }
    const maxHooks = positiveIntOption(deps.maxOutboundWebhooksPerTenant, 20, 'maxOutboundWebhooksPerTenant')
    if (existing.length >= maxHooks) {
      throw new AppError('rate_limited', `每个租户最多登记 ${maxHooks} 个出站 Webhook`)
    }
    existing.push({ endpointUrl, hmacMaterial })
    webhooksByTenant.set(ctx.tenantId, existing)
  }

  async function dispatchCrmWebhookEvent(
    tenantId: string,
    eventType: 'inquiry.created' | 'inquiry.status_changed',
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly delivered: number; readonly auditWriteFailures: number }> {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const hooks = webhooksByTenant.get(tid) ?? []
    if (hooks.length === 0 || !deps.outboundWebhookSender) {
      return { delivered: 0, auditWriteFailures: 0 }
    }

    // 每次 dispatch 一个事件 ID，进请求体（受签名保护）并交给发送器，供接收方去重
    const eventId = randomUUID()
    const bodyJson = JSON.stringify({
      eventId,
      eventType,
      tenantId: tid,
      occurredAtIso: getNow().toISOString(),
      payload,
    })

    // 整体 deadline（含解析与发送）：到期 abort，未完成的不计投递，未开始的不再解析
    const deadline = new AbortController()
    const deadlineTimer = setTimeout(
      () => deadline.abort(),
      positiveIntOption(deps.webhookDispatchDeadlineMs, 15_000, 'webhookDispatchDeadlineMs', 2_147_483_647),
    )
    let delivered = 0
    let auditWriteFailures = 0
    /** 写投递审计：受整体 deadline 约束，审计挂起不拖住 dispatch；写入失败不阻断其余 Webhook */
    const recordDeliveryAudit = async (action: string, host: string, reason: string): Promise<void> => {
      try {
        const r = await raceDeadline(
          Promise.resolve().then(() =>
            deps.audit.record({
              tenantId: tid,
              actor: SYSTEM_ACTOR,
              action,
              targetType: 'crm_webhook',
              targetId: null,
              ip: null,
              metadata: { host, reason, eventType },
            }),
          ),
          deadline.signal,
        )
        if (r === DEADLINE) auditWriteFailures += 1 // deadline 前没写完
      } catch {
        // 审计写入失败不阻断同租户其余 Webhook 的投递，只计数
        auditWriteFailures += 1
      }
    }
    try {
      for (const hook of hooks) {
        const target: DeliveryTarget = deadline.signal.aborted
          ? { ok: false, host: hostOf(hook.endpointUrl), reason: 'deadline_exceeded' }
          : await resolveDeliveryTarget(hook.endpointUrl, deadline.signal)
        if (!target.ok) {
          // 投递被拦留审计：只记主机名与原因，不记完整地址（查询串可能带令牌）和密钥
          await recordDeliveryAudit('crm.webhook.delivery_blocked', target.host, target.reason)
          continue
        }
        const digestHex = createHmac('sha256', hook.hmacMaterial).update(bodyJson).digest('hex')
        const signatureHeader = `sha256=${digestHex}`
        const sender = deps.outboundWebhookSender
        let res: { readonly status: number } | typeof DEADLINE
        try {
          // 同步抛错也收口成被拒的 promise
          res = await raceDeadline(
            Promise.resolve().then(() => sender(hook.endpointUrl, bodyJson, signatureHeader, target, { signal: deadline.signal, eventId })),
            deadline.signal,
          )
        } catch {
          // 发送器出错不阻断同租户其余 Webhook；错误信息可能含完整地址，不写进审计
          await recordDeliveryAudit('crm.webhook.delivery_failed', hostOf(hook.endpointUrl), 'sender_error')
          continue
        }
        if (res === DEADLINE) {
          await recordDeliveryAudit('crm.webhook.delivery_failed', hostOf(hook.endpointUrl), 'deadline_exceeded')
          continue
        }
        // 发送器违反契约（返回 null、status 读取抛错）按发送出错处理，不中断其余 Webhook、不冒泡含 URL 的错误
        let status: number
        try {
          status = Number((res as { readonly status?: unknown } | null)?.status)
        } catch {
          status = Number.NaN
        }
        if (!Number.isInteger(status)) {
          await recordDeliveryAudit('crm.webhook.delivery_failed', hostOf(hook.endpointUrl), 'sender_error')
          continue
        }
        if (status >= 200 && status < 300) {
          delivered += 1
        }
      }
    } finally {
      clearTimeout(deadlineTimer)
    }

    return { delivered, auditWriteFailures }
  }

  function recordChatSessionPiiForErasure(tenantId: string, sessionId: string, buyerEmail: string, transcript: string): void {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const sid = requireNonEmptyString(sessionId, 'sessionId')
    const email = requireNonEmptyString(buyerEmail, 'buyerEmail').toLowerCase()
    const text = requireNonEmptyString(transcript, 'transcript')
    chatSessionsByKey.set(`${tid}\0${sid}`, {
      tenantId: tid,
      sessionId: sid,
      buyerEmail: email,
      transcript: text,
      scrubbed: false,
    })
  }

  async function eraseBuyerPersonalDataCascade(
    ctx: TenantContext,
    input: { readonly buyerEmail: string; readonly stepUpVerified: boolean },
  ): Promise<{
    readonly scrubbedContacts: number
    readonly scrubbedInquiries: number
    readonly scrubbedChatSessions: number
    readonly suppressionTombstoneSha256: string
  }> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.export', 'write')
    if (!input.stepUpVerified) {
      throw new AppError('unauthenticated', '级联擦除买家个人数据需要完成二次验证')
    }

    const targetEmail = requireNonEmptyString(input.buyerEmail, 'buyerEmail').toLowerCase()
    const suppressionTombstoneSha256 = createHash('sha256').update(`${ctx.tenantId}\0${targetEmail}`).digest('hex')
    const tombstoneEmailPlaceholder = `erased-${suppressionTombstoneSha256.slice(0, 12)}@redacted.invalid`

    let tombstones = suppressionTombstonesByTenant.get(ctx.tenantId)
    if (!tombstones) {
      tombstones = new Set()
      suppressionTombstonesByTenant.set(ctx.tenantId, tombstones)
    }
    tombstones.add(suppressionTombstoneSha256)
    await deps.mail.addSuppression(ctx.tenantId, targetEmail)

    let scrubbedContacts = 0
    let scrubbedInquiries = 0
    let scrubbedChatSessions = 0

    const contactKey = `${ctx.tenantId}\0${targetEmail}`
    const hadMeta = contactMetaByKey.delete(contactKey)
    if (crmStore) {
      const deletedContact = crmStore.contactsByKey.delete(contactKey)
      if (deletedContact || hadMeta) {
        scrubbedContacts += 1
      }

      const emailPattern = new RegExp(escapeRegExp(targetEmail), 'gi')
      for (const inq of crmStore.inquiriesById.values()) {
        if (inq.tenantId !== ctx.tenantId) continue
        if (inq.buyerEmail.toLowerCase() !== targetEmail) continue

        const oldPhone = inq.buyerPhone
        let scrubbedMsg = inq.message.replace(emailPattern, '[REDACTED_EMAIL]')
        if (oldPhone) {
          scrubbedMsg = scrubbedMsg.replace(new RegExp(escapeRegExp(oldPhone), 'g'), '[REDACTED_PHONE]')
        }
        scrubbedMsg = redactPiiText(scrubbedMsg).text

        inq.buyerName = '[REDACTED]'
        inq.buyerEmail = tombstoneEmailPlaceholder
        inq.buyerPhone = null
        inq.inferredCompanyDomain = null
        inq.message = scrubbedMsg
        scrubbedInquiries += 1
      }

      // 同步清理幂等快照中可能残留的明文联系方式
      for (const [idemKey, snap] of crmStore.submissionIdem.entries()) {
        if (!idemKey.startsWith(`${ctx.tenantId}\0`)) continue
        if (snap.fallbackInquiry.buyerEmail.toLowerCase() === targetEmail) {
          const live = crmStore.inquiriesById.get(snap.inquiryId)
          if (live) {
            crmStore.submissionIdem.set(idemKey, {
              ...snap,
              fallbackInquiry: cloneInquiry(live),
            })
          }
        }
      }
    } else if (hadMeta) {
      scrubbedContacts += 1
    }

    for (const sess of chatSessionsByKey.values()) {
      if (sess.tenantId !== ctx.tenantId) continue
      if (sess.buyerEmail === targetEmail && !sess.scrubbed) {
        sess.buyerEmail = tombstoneEmailPlaceholder
        sess.transcript = '[REDACTED_BY_BUYER_ERASURE]'
        sess.scrubbed = true
        scrubbedChatSessions += 1
      }
    }

    await deps.audit.record({
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'privacy.buyer_pii_erased',
      targetType: 'buyer_pii',
      targetId: suppressionTombstoneSha256,
      ip: null,
      metadata: {
        scrubbedContacts,
        scrubbedInquiries,
        scrubbedChatSessions,
        suppressionTombstoneSha256,
        requestId: ctx.requestId,
      },
    })

    return {
      scrubbedContacts,
      scrubbedInquiries,
      scrubbedChatSessions,
      suppressionTombstoneSha256,
    }
  }

  return {
    enrichAndTagContact,
    submitInquiryWithBlacklistGuard,
    listCompanyAccountsByDomain,
    exportFilteredContactsCsv,
    registerOutboundCrmWebhook,
    dispatchCrmWebhookEvent,
    recordChatSessionPiiForErasure,
    eraseBuyerPersonalDataCascade,
  }
}
