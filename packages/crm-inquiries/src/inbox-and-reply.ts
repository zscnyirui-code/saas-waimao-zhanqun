// D2 询盘收件箱（列表权限/角色脱敏/状态机流转/SLA超时/保留期清理/二次验证导出）+ D3 事实绑定回复草稿 + D4 客户列表

import { redactPiiText } from '@platform/ai-gateway'
import type { FactRecord, TenantContext } from '@platform/core'
import { AppError, assertCan, assertTransition, formatFactValue, inquiryMachine, isFactUsable } from '@platform/core'
import { markPendingTerms } from './draft-commercial-terms.ts'
import { upsertContact } from './spam-and-intake.ts'
import { actorFromContext, type CrmInquiriesStore, cloneContact, cloneInquiry, type MutableInquiry, recordAudit, requireNonEmptyString } from './store.ts'
import type { ContactRecord, InquiryRecord, InquiryStatus } from './types.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const SPAM_RETENTION_DAYS = 30
const DEFAULT_RETENTION_MONTHS = 12
const DEFAULT_SLA_MINUTES = 120

/** D2-08 只读角色（VIEWER）对买家联系方式脱敏：隐藏邮箱域名、完整电话号码与买家公司标识 */
function redactInquiryForViewer(inq: InquiryRecord): InquiryRecord {
  const redactedMessage = redactPiiText(inq.message).text
  const { companyName: _redactedCompanyName, shippingAddress: _redactedAddress, ...rest } = inq
  return {
    ...rest,
    buyerEmail: '***@***.***',
    buyerPhone: inq.buyerPhone !== null ? '***-****-****' : null,
    inferredCompanyDomain: null,
    message: redactedMessage,
  }
}

function addMonthsUtc(baseMs: number, months: number): number {
  const d = new Date(baseMs)
  const targetYear = d.getUTCFullYear()
  const targetMonth = d.getUTCMonth() + months
  const day = d.getUTCDate()

  // 先跳到目标月第 1 天，再取不超出当月天数的日期，防止 1/31 + 1 月溢出到 3 月
  const firstOfTarget = new Date(Date.UTC(targetYear, targetMonth, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()))
  const daysInTargetMonth = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate()
  firstOfTarget.setUTCDate(Math.min(day, daysInTargetMonth))
  return firstOfTarget.getTime()
}

function escapeCsvCell(raw: string | number | null): string {
  if (raw === null) return ''
  const str = String(raw)
  // 防止电子表格公式注入（保留纯 E.164 电话如 +491701234567 的可读性，仅对危险公式前缀加单引号）
  const safe = /^[=@\t\r]/.test(str) || (/^[+-]/.test(str) && !/^\+\d{6,15}$/.test(str)) ? `'${str}` : str
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function createInboxAndReplyHandlers(store: CrmInquiriesStore) {
  function listMerchantInquiries(ctx: TenantContext, opts?: { includeSpam?: boolean; salesOwnOnly?: boolean }): readonly InquiryRecord[] {
    const conditions = assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.view', 'read')
    const includeSpam = Boolean(opts?.includeSpam)
    const restrictOwn = conditions.includes('own_only_if_configured') && Boolean(opts?.salesOwnOnly)
    const shouldRedactContact = conditions.includes('redact_contact')

    const rows: InquiryRecord[] = []
    for (const inq of store.inquiriesById.values()) {
      if (inq.tenantId !== ctx.tenantId) continue
      // D1-07 平台每日合成探针对商户收件箱完全隐身（含 includeSpam）
      if (inq.syntheticProbe) continue
      if (!includeSpam && (inq.status === 'SPAM' || inq.quarantinedAsSpam)) continue
      if (restrictOwn && inq.assignedToUserId !== ctx.userId) continue

      const cloned = cloneInquiry(inq)
      rows.push(shouldRedactContact ? redactInquiryForViewer(cloned) : cloned)
    }

    return rows
  }

  async function transitionInquiryStatus(ctx: TenantContext, inquiryId: string, nextStatus: InquiryStatus): Promise<InquiryRecord> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const id = requireNonEmptyString(inquiryId, 'inquiryId')
    const inq = store.inquiriesById.get(id)

    if (!inq || inq.tenantId !== ctx.tenantId || inq.syntheticProbe) {
      throw new AppError('not_found', `未找到询盘: ${id}`)
    }

    // D2-03 基于 @platform/core 状态机核验流转合法性
    const transition = assertTransition(inquiryMachine, inq.status, nextStatus, 'human')
    if (transition.permission) {
      assertCan({ role: ctx.role, grants: ctx.grants }, transition.permission, 'write')
    }

    const prevStatus = inq.status
    inq.status = nextStatus
    if (nextStatus === 'SPAM') {
      inq.quarantinedAsSpam = true
    } else if (prevStatus === 'SPAM' && nextStatus === 'NEW') {
      inq.quarantinedAsSpam = false
      // 人工标为垃圾不会解除已建立的联系人关联；只有首次关联才增加询盘数。
      const existingContact = store.contactsByKey.get(`${inq.tenantId}\0${inq.buyerEmail}`)
      const countNewLink = existingContact?.id !== inq.contactId
      const contact = upsertContact(store, inq.tenantId, inq.buyerEmail, inq.buyerName, inq.inferredCompanyDomain, countNewLink)
      inq.contactId = contact.id
    }

    // D2-05 首次由 NEW 进入有效跟进阶段时记录首次响应时间
    if (inq.firstRespondedAtIso === null && nextStatus !== 'NEW' && nextStatus !== 'SPAM') {
      inq.firstRespondedAtIso = store.now().toISOString()
    }

    await recordAudit(store, {
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'inquiry.status_changed',
      targetType: 'inquiry',
      targetId: inq.id,
      ip: null,
      metadata: {
        from: prevStatus,
        to: nextStatus,
        requestId: ctx.requestId,
      },
    })

    return cloneInquiry(inq)
  }

  function findOverdueUnrespondedInquiries(tenantId: string, slaMinutes = DEFAULT_SLA_MINUTES): readonly InquiryRecord[] {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    if (!Number.isFinite(slaMinutes) || slaMinutes < 0) {
      throw new AppError('invalid_input', 'slaMinutes 必须为非负有限数字')
    }
    const nowMs = store.now().getTime()
    const slaMs = slaMinutes * 60 * 1000
    const overdue: MutableInquiry[] = []

    for (const inq of store.inquiriesById.values()) {
      if (inq.tenantId !== tid) continue
      if (inq.syntheticProbe || inq.quarantinedAsSpam || inq.status === 'SPAM') continue
      if (inq.status !== 'NEW' || inq.firstRespondedAtIso !== null) continue
      const elapsedMs = nowMs - Date.parse(inq.createdAtIso)
      if (elapsedMs >= slaMs) {
        overdue.push(inq)
      }
    }

    overdue.sort((a, b) => Date.parse(a.createdAtIso) - Date.parse(b.createdAtIso))
    return overdue.map(cloneInquiry)
  }

  function purgeExpiredInquiries(tenantId: string, retentionMonths = DEFAULT_RETENTION_MONTHS): { deletedSpam: number; deletedExpiredNormal: number } {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    if (!Number.isInteger(retentionMonths) || retentionMonths < 1) {
      throw new AppError('invalid_input', 'retentionMonths 必须为正整数')
    }

    const nowMs = store.now().getTime()
    const spamCutoffMs = SPAM_RETENTION_DAYS * DAY_MS
    let deletedSpam = 0
    let deletedExpiredNormal = 0
    const removedIds = new Set<string>()

    for (const [id, inq] of store.inquiriesById.entries()) {
      if (inq.tenantId !== tid || inq.syntheticProbe) continue
      const createdMs = Date.parse(inq.createdAtIso)

      if (inq.status === 'SPAM' || inq.quarantinedAsSpam) {
        if (nowMs - createdMs >= spamCutoffMs) {
          store.inquiriesById.delete(id)
          store.lastBuyerActivityMsById.delete(id)
          removedIds.add(id)
          deletedSpam += 1
        }
      } else {
        const lastActivityMs = store.lastBuyerActivityMsById.get(id) ?? createdMs
        const expireAtMs = addMonthsUtc(lastActivityMs, retentionMonths)
        if (nowMs >= expireAtMs) {
          store.inquiriesById.delete(id)
          store.lastBuyerActivityMsById.delete(id)
          removedIds.add(id)
          deletedExpiredNormal += 1
        }
      }
    }

    if (removedIds.size > 0) {
      for (const [key, snap] of store.submissionIdem.entries()) {
        if (removedIds.has(snap.inquiryId)) {
          store.submissionIdem.delete(key)
        }
      }
    }

    return { deletedSpam, deletedExpiredNormal }
  }

  async function exportInquiriesCsv(ctx: TenantContext, opts: { stepUpVerified: boolean }): Promise<string> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.export', 'write')
    if (!opts.stepUpVerified) {
      throw new AppError('unauthenticated', '导出询盘与客户 CSV 需要完成二次验证')
    }

    const header = [
      'id',
      'status',
      'intentTier',
      'buyerName',
      'buyerEmail',
      'buyerPhone',
      'buyerCountry',
      'inferredCompanyDomain',
      'assignedToUserId',
      'mergedSubmissionCount',
      'createdAtIso',
    ].join(',')

    const lines = [header]
    let exportedCount = 0

    for (const inq of store.inquiriesById.values()) {
      if (inq.tenantId !== ctx.tenantId) continue
      if (inq.syntheticProbe || inq.quarantinedAsSpam || inq.status === 'SPAM') continue
      lines.push(
        [
          escapeCsvCell(inq.id),
          escapeCsvCell(inq.status),
          escapeCsvCell(inq.intentTier),
          escapeCsvCell(inq.buyerName),
          escapeCsvCell(inq.buyerEmail),
          escapeCsvCell(inq.buyerPhone),
          escapeCsvCell(inq.buyerCountry),
          escapeCsvCell(inq.inferredCompanyDomain),
          escapeCsvCell(inq.assignedToUserId),
          escapeCsvCell(inq.mergedSubmissionCount),
          escapeCsvCell(inq.createdAtIso),
        ].join(','),
      )
      exportedCount += 1
    }

    await recordAudit(store, {
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'inquiry.export_csv',
      targetType: 'inquiry',
      targetId: null,
      ip: null,
      metadata: {
        exportedCount,
        requestId: ctx.requestId,
      },
    })

    return lines.join('\n')
  }

  async function draftFactBoundReply(
    ctx: TenantContext,
    input: { inquiryId: string; referencedFactIds: readonly string[]; templateBody: string },
  ): Promise<{ draftText: string }> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const inquiryId = requireNonEmptyString(input.inquiryId, 'inquiryId')
    const templateBody = requireNonEmptyString(input.templateBody, 'templateBody')

    const inq = store.inquiriesById.get(inquiryId)
    if (!inq || inq.tenantId !== ctx.tenantId || inq.syntheticProbe) {
      throw new AppError('not_found', `未找到询盘: ${inquiryId}`)
    }

    const today = store.now().toISOString().slice(0, 10)
    const factReader = store.deps.factsForTenant(ctx.tenantId)
    const loadedFacts = input.referencedFactIds.length > 0 ? await factReader.getMany(input.referencedFactIds) : new Map<string, FactRecord>()

    const confirmedFacts: FactRecord[] = []
    for (const factId of input.referencedFactIds) {
      const fact = loadedFacts.get(factId)
      // D3-01 / B2-12 强约束：缺失、未确认、已过期或跨租户事实一律拦截
      if (!fact || !isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)) {
        throw new AppError('fact_unconfirmed', `事实 ${factId} 不存在、未确认或已过期`, { factId, today })
      }
      confirmedFacts.push(fact)
    }

    const factLines = confirmedFacts.map((fact) => `- ${fact.attributeKey}: ${formatFactValue(fact.value, 'en')}`)
    const sections = [`Dear ${inq.buyerName},`, '', markPendingTerms(templateBody, inq.productIds, confirmedFacts)]
    if (factLines.length > 0) {
      sections.push('', 'Verified product & company facts:', ...factLines)
    }
    sections.push('', 'Best regards,', 'Sales Team')

    await recordAudit(store, {
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'inquiry.reply_drafted',
      targetType: 'inquiry',
      targetId: inq.id,
      ip: null,
      metadata: {
        referencedFactIds: [...input.referencedFactIds],
        requestId: ctx.requestId,
      },
    })

    return { draftText: sections.join('\n') }
  }

  function listContacts(tenantId: string): readonly ContactRecord[] {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const out: ContactRecord[] = []
    for (const contact of store.contactsByKey.values()) {
      if (contact.tenantId === tid) {
        out.push(cloneContact(contact))
      }
    }
    return out
  }

  return {
    listMerchantInquiries,
    transitionInquiryStatus,
    findOverdueUnrespondedInquiries,
    purgeExpiredInquiries,
    exportInquiriesCsv,
    draftFactBoundReply,
    listContacts,
  }
}
