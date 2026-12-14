// D2-06 内部协作备注/@提及/跟进提醒 + D3 多语种检测、双语对照回复草稿、已核实附件过滤、邮件线程归并、WhatsApp 24h 会话窗、未读报价跟进草稿与快捷片段库。

import { randomUUID } from 'node:crypto'
import { AppError, assertCan, type FactRecord, formatFactValue, isFactUsable, type SiteLocale, type TenantContext } from '@platform/core'
import type {
  BilingualReplyDraft,
  InquiryInternalNote,
  InquirySummaryAndLanguage,
  NotificationsAndCrmProDeps,
  QuoteFollowUpDraft,
} from './notifications-and-crm-pro.ts'
import { actorFromContext, type CrmInquiriesStore, requireNonEmptyString } from './store.ts'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const WHATSAPP_FREE_WINDOW_MS = 24 * HOUR_MS

const MENTION_RE = /(?:^|[^\w.])@([a-zA-Z0-9][a-zA-Z0-9._-]*)/g
const GROUP_SEP_CLASS = String.raw`[.,'’\u00A0\u202F\u2009\u2007]`
const QUANTITY_NUMERAL_SRC = String.raw`(?:\d{1,3}(?:${GROUP_SEP_CLASS}\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)`
const QUANTITY_UNIT_SRC = '(?:pcs|pieces|units|unidades|st[uü]ck|stk|sets|قطعة|proyectores|台|件|套)'
const QUANTITY_WITH_UNIT_RE = new RegExp(
  String.raw`(?<![\p{Script=Latin}\p{N}])(?<!\d${GROUP_SEP_CLASS})(${QUANTITY_NUMERAL_SRC})\s*(${QUANTITY_UNIT_SRC})(?![\p{Script=Latin}\p{N}])`,
  'giu',
)
const PLAIN_NUMBER_RE = /(?<![A-Za-z0-9])(\d{2,})(?![A-Za-z0-9])/g

function detectInquiryLocale(message: string): SiteLocale {
  if (/[\u0600-\u06ff]/.test(message)) return 'ar'
  if (/[\u0400-\u04ff]/.test(message)) return 'ru'
  if (/[\u3040-\u30ff]/.test(message)) return 'ja'
  if (/[\uac00-\ud7af]/.test(message)) return 'ko'
  if (/[\u0e00-\u0e7f]/.test(message)) return 'th'
  if (/[\u4e00-\u9fff]/.test(message)) {
    return /[報價請詢問臺灣專員聯絡]/.test(message) ? 'zh-TW' : 'zh-CN'
  }
  if (
    /[¿¡ñ]/i.test(message) ||
    /\b(?:hola|necesitamos|cotizaci[oó]n|unidades|env[ií]o|buscamos|proveedor|ficha|t[eé]cnica|proyectores|presupuesto)\b/i.test(message)
  ) {
    return 'es'
  }
  if (/[äöüß]/i.test(message) || /\b(?:guten\s+tag|wir|ben[oö]tigen|angebot|st[uü]ck|inklusive|lieferzeit|hallenstrahler|m[uü]nchen|bitte)\b/i.test(message)) {
    return 'de'
  }
  if (/\b(?:bonjour|besoin|devis|livraison|merci|avec)\b/i.test(message)) {
    return 'fr'
  }
  if (/\b(?:ol[aá]|precisamos|or[cç]amento|entrega|obrigado)\b/i.test(message)) {
    return 'pt'
  }
  return 'en'
}

function extractMentionedUserIds(body: string): string[] {
  const mentions: string[] = []
  for (const match of body.matchAll(MENTION_RE)) {
    const cleaned = match[1]?.replace(/\.+$/, '')
    if (cleaned) {
      mentions.push(cleaned)
    }
  }
  return [...new Set(mentions)]
}

function extractMentionedQuantities(message: string, requestedQuantity?: number): string[] {
  const matches: string[] = []
  for (const match of message.matchAll(QUANTITY_WITH_UNIT_RE)) {
    const full = match[0]?.trim()
    if (full) matches.push(full)
  }
  if (matches.length > 0) {
    return [...new Set(matches)]
  }
  if (typeof requestedQuantity === 'number' && Number.isFinite(requestedQuantity) && requestedQuantity > 0) {
    return [String(requestedQuantity)]
  }
  for (const match of message.matchAll(PLAIN_NUMBER_RE)) {
    const num = match[1]?.trim()
    if (num) matches.push(num)
  }
  return [...new Set(matches)]
}

function extractCoreRequirements(message: string, productIds: readonly string[]): string[] {
  const reqs: string[] = []
  if (productIds.length > 0) {
    reqs.push(`Products requested: ${productIds.join(', ')}`)
  }
  if (/\b(?:ce|rohs|ul|iso|certificado|certificate|ficha|datasheet|spec|مواصفات)\b/iu.test(message)) {
    reqs.push('Technical datasheet and compliance certification verification')
  }
  if (/\b(?:env[ií]o|lieferzeit|delivery|shipping|fob|cif|شحن)\b/iu.test(message)) {
    reqs.push('Delivery lead time and international shipping schedule')
  }
  if (/\b(?:quote|quotation|cotizaci[oó]n|angebot|سعر)\b/iu.test(message)) {
    reqs.push('Formal commercial quotation for target order volume')
  }
  if (reqs.length === 0) {
    reqs.push(`Buyer inquiry summary: ${message.trim().slice(0, 120)}`)
  }
  return reqs
}

function buildClarifyingQuestions(message: string): string[] {
  const questions: string[] = []
  if (!/\b(?:fob|cif|ddp|exw|dap)\b/i.test(message)) {
    questions.push('Which Incoterms (FOB, CIF, or DDP) and destination port do you prefer?')
  }
  if (!/\b(?:220v|110v|24v|4000k|5000k|6000k)\b/i.test(message)) {
    questions.push('Could you confirm your required input voltage, color temperature, or plug standard?')
  }
  questions.push('What is your target project delivery date and packaging/labeling requirement?')
  return questions
}

function composeBuyerLocalizedDraft(locale: SiteLocale, buyerName: string, factLines: readonly string[], attachmentLabels: readonly string[]): string {
  const factsBlock = factLines.length > 0 ? `\n${factLines.join('\n')}` : ''
  const attachmentPrefix = locale === 'zh-TW' ? '附件：' : 'Attachments: '
  const attachBlock = attachmentLabels.length > 0 ? `\n${attachmentPrefix}${attachmentLabels.join(', ')}` : ''

  switch (locale) {
    case 'es':
      return `Hola ${buyerName},\n\nGracias por su consulta. Compartimos nuestros datos verificados de fábrica y producto:${factsBlock}${attachBlock}\n\nQuedamos atentos a sus comentarios para preparar la cotización formal.`
    case 'de':
      return `Guten Tag ${buyerName},\n\nvielen Dank für Ihre Anfrage. Hier sind unsere geprüften Produkt- und Werksangaben:${factsBlock}${attachBlock}\n\nGerne erstellen wir Ihnen ein verbindliches Angebot.`
    case 'ar':
      return `مرحباً ${buyerName}،\n\nشكراً لاستفساركم. نرفق لكم البيانات والمواصفات المعتمدة لدينا:${factsBlock}${attachBlock}\n\nيسعدنا تزويدكم بعرض السعر الرسمي.`
    case 'fr':
      return `Bonjour ${buyerName},\n\nMerci pour votre demande. Voici nos informations produit vérifiées :${factsBlock}${attachBlock}\n\nCordialement, l'équipe commerciale.`
    case 'zh-TW':
      return `您好 ${buyerName}：\n\n感謝您的詢問，以下為我們已核實的產品與資質資訊：${factsBlock}${attachBlock}\n\n期待您的進一步確認。`
    case 'zh-CN':
      return `您好 ${buyerName}：\n\n感谢您的询盘，以下为我们已核实的产品与资质信息：${factsBlock}${attachBlock}\n\n期待您的进一步确认。`
    default:
      return `Dear ${buyerName},\n\nThank you for your inquiry. Please find our verified product and compliance details below:${factsBlock}${attachBlock}\n\nBest regards,\nSales Team`
  }
}

export function createReplyAssistantHandlers(deps: NotificationsAndCrmProDeps, crmStore: CrmInquiriesStore | undefined, getNow: () => Date) {
  const notesByTenantInquiry = new Map<string, InquiryInternalNote[]>()
  const threadInquiryByTenantMsgId = new Map<string, string>()
  const ingestedInboundMsgIdsByTenant = new Set<string>()
  const threadMessageCountByTenantInquiry = new Map<string, number>()
  const snippetsByTenant = new Map<string, Map<string, { readonly key: string; readonly locale: SiteLocale; readonly content: string }>>()

  function requireTenantInquiry(tenantId: string, inquiryId: string) {
    const id = requireNonEmptyString(inquiryId, 'inquiryId')
    const inq = crmStore?.inquiriesById.get(id)
    if (!inq || inq.tenantId !== tenantId || inq.syntheticProbe) {
      throw new AppError('not_found', `未找到询盘: ${id}`)
    }
    return inq
  }

  async function addInquiryInternalNote(
    ctx: TenantContext,
    input: { readonly inquiryId: string; readonly body: string; readonly followUpDueAtIso?: string | null },
  ): Promise<InquiryInternalNote> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const inq = requireTenantInquiry(ctx.tenantId, input.inquiryId)
    const body = requireNonEmptyString(input.body, 'body')
    const mentionedUserIds = extractMentionedUserIds(body)
    const followUpDueAtIso = input.followUpDueAtIso?.trim() ? input.followUpDueAtIso.trim() : null

    const note: InquiryInternalNote = {
      id: `note-${randomUUID()}`,
      tenantId: ctx.tenantId,
      inquiryId: inq.id,
      authorUserId: ctx.userId,
      body,
      mentionedUserIds,
      followUpDueAtIso,
      createdAtIso: getNow().toISOString(),
    }

    const key = `${ctx.tenantId}\0${inq.id}`
    const existing = notesByTenantInquiry.get(key) ?? []
    existing.push(note)
    notesByTenantInquiry.set(key, existing)

    await deps.audit.record({
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'inquiry.internal_note_added',
      targetType: 'inquiry',
      targetId: inq.id,
      ip: null,
      metadata: {
        noteId: note.id,
        mentionedUserIds: [...mentionedUserIds],
        followUpDueAtIso,
        requestId: ctx.requestId,
      },
    })

    return {
      ...note,
      mentionedUserIds: [...note.mentionedUserIds],
    }
  }

  function listInquiryInternalNotes(ctx: TenantContext, inquiryId: string): readonly InquiryInternalNote[] {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.view', 'read')
    const inq = requireTenantInquiry(ctx.tenantId, inquiryId)
    const notes = notesByTenantInquiry.get(`${ctx.tenantId}\0${inq.id}`) ?? []
    return notes.map((n) => ({ ...n, mentionedUserIds: [...n.mentionedUserIds] }))
  }

  function summarizeAndDetectInquiryLanguage(ctx: TenantContext, inquiryId: string): InquirySummaryAndLanguage {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.view', 'read')
    const inq = requireTenantInquiry(ctx.tenantId, inquiryId)
    const detectedLocale = detectInquiryLocale(inq.message)
    // 单品明填值优先于正文裸数字，但不能代表合并会话中的多次需求。
    const requestedQuantity = inq.productIds.length === 1 && inq.mergedSubmissionCount === 1 ? inq.requestedQuantity : undefined
    const mentionedQuantities = extractMentionedQuantities(inq.message, requestedQuantity)
    const coreRequirements = extractCoreRequirements(inq.message, inq.productIds)
    const suggestedClarifyingQuestions = buildClarifyingQuestions(inq.message)

    return {
      detectedLocale,
      coreRequirements,
      mentionedQuantities,
      suggestedClarifyingQuestions,
    }
  }

  async function draftBilingualReplyWithAttachments(
    ctx: TenantContext,
    input: {
      readonly inquiryId: string
      readonly targetLocale?: SiteLocale
      readonly referencedFactIds: readonly string[]
      readonly requestedAttachments?: readonly {
        readonly id: string
        readonly kind: 'DATASHEET' | 'CERTIFICATE' | 'REAL_PHOTO'
        readonly label: string
        readonly verified: boolean
      }[]
    },
  ): Promise<BilingualReplyDraft> {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const inq = requireTenantInquiry(ctx.tenantId, input.inquiryId)

    const today = getNow().toISOString().slice(0, 10)
    const factReader = deps.factsForTenant(ctx.tenantId)
    const loadedFacts = input.referencedFactIds.length > 0 ? await factReader.getMany(input.referencedFactIds) : new Map<string, FactRecord>()

    const confirmedFacts: FactRecord[] = []
    for (const factId of input.referencedFactIds) {
      const fact = loadedFacts.get(factId)
      if (!fact || !isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)) {
        throw new AppError('fact_unconfirmed', `事实 ${factId} 不存在、未确认或已过期`, { factId, today })
      }
      confirmedFacts.push(fact)
    }

    // D3-08 严格剔除任何 verified !== true 的未核实附件，绝不混入对外草稿
    const attachedVerifiedItems = (input.requestedAttachments ?? [])
      .filter((item) => item.verified === true)
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        label: item.label,
      }))

    const buyerLocale = input.targetLocale ?? detectInquiryLocale(inq.message)
    const buyerFactLines = confirmedFacts.map((f) => `- ${f.attributeKey}: ${formatFactValue(f.value, buyerLocale)}`)
    const factLinesZh = confirmedFacts.map((f) => `- ${f.attributeKey}：${formatFactValue(f.value, 'zh-CN')}`)
    const attachmentLabels = attachedVerifiedItems.map((a) => a.label)

    const buyerDraftText = composeBuyerLocalizedDraft(buyerLocale, inq.buyerName, buyerFactLines, attachmentLabels)
    const zhFactsSummary = factLinesZh.length > 0 ? factLinesZh.join('；') : '无引用事实参数'
    const zhAttachSummary = attachmentLabels.length > 0 ? `已附核实资料：${attachmentLabels.join('、')}` : '未附额外资料'
    const merchantChineseReference = `【中文核对译文（L1人工确认后发送）】尊敬的 ${inq.buyerName}，感谢您的询盘。已引用核实事实：${zhFactsSummary}。${zhAttachSummary}。`

    await deps.audit.record({
      tenantId: ctx.tenantId,
      actor: actorFromContext(ctx),
      action: 'inquiry.bilingual_reply_drafted',
      targetType: 'inquiry',
      targetId: inq.id,
      ip: null,
      metadata: {
        buyerLocale,
        referencedFactIds: [...input.referencedFactIds],
        attachedVerifiedIds: attachedVerifiedItems.map((a) => a.id),
        requestId: ctx.requestId,
      },
    })

    return {
      autonomyLockedAtL1: true,
      autoSent: false,
      buyerLocale,
      buyerDraftText,
      merchantChineseReference,
      attachedVerifiedItems,
    }
  }

  function bindOutboundThreadMessageId(tenantId: string, inquiryId: string, outboundMessageId: string): void {
    const tid = requireNonEmptyString(tenantId, 'tenantId')
    const inq = requireTenantInquiry(tid, inquiryId)
    const msgId = requireNonEmptyString(outboundMessageId, 'outboundMessageId')
    threadInquiryByTenantMsgId.set(`${tid}\0${msgId}`, inq.id)
  }

  function ingestInboundEmailReplyToThread(input: {
    readonly tenantId: string
    readonly messageId: string
    readonly inReplyToMessageId?: string
    readonly referencesHeader?: readonly string[]
    readonly fromEmail: string
    readonly bodyText: string
  }): { readonly mergedIntoInquiryId: string | null; readonly messageCountInThread: number } {
    const tid = requireNonEmptyString(input.tenantId, 'tenantId')
    const inboundMsgId = requireNonEmptyString(input.messageId, 'messageId')
    requireNonEmptyString(input.fromEmail, 'fromEmail')
    requireNonEmptyString(input.bodyText, 'bodyText')

    const candidates: string[] = []
    if (input.inReplyToMessageId?.trim()) {
      candidates.push(input.inReplyToMessageId.trim())
    }
    for (const ref of input.referencesHeader ?? []) {
      if (ref.trim()) {
        candidates.push(ref.trim())
      }
    }

    let matchedInquiryId: string | null = null
    for (const candidate of candidates) {
      const hit = threadInquiryByTenantMsgId.get(`${tid}\0${candidate}`)
      if (hit) {
        matchedInquiryId = hit
        break
      }
    }

    if (!matchedInquiryId) {
      return { mergedIntoInquiryId: null, messageCountInThread: 0 }
    }

    const threadKey = `${tid}\0${matchedInquiryId}`
    const inboundDedupKey = `${tid}\0${inboundMsgId}`
    let nextCount = threadMessageCountByTenantInquiry.get(threadKey) ?? 0
    if (!ingestedInboundMsgIdsByTenant.has(inboundDedupKey)) {
      ingestedInboundMsgIdsByTenant.add(inboundDedupKey)
      threadInquiryByTenantMsgId.set(inboundDedupKey, matchedInquiryId)
      nextCount += 1
      threadMessageCountByTenantInquiry.set(threadKey, nextCount)
    }

    return {
      mergedIntoInquiryId: matchedInquiryId,
      messageCountInThread: nextCount,
    }
  }

  function evaluateWhatsAppSendWindow(input: {
    readonly tenantId: string
    readonly lastBuyerInboundAtIso: string
    readonly messageKind: 'FREE_TEXT' | 'APPROVED_TEMPLATE'
  }): {
    readonly allowed: boolean
    readonly hoursSinceLastInbound: number
    readonly requiredMode: 'FREE_TEXT_OK' | 'TEMPLATE_REQUIRED'
  } {
    requireNonEmptyString(input.tenantId, 'tenantId')
    const inboundMs = Date.parse(requireNonEmptyString(input.lastBuyerInboundAtIso, 'lastBuyerInboundAtIso'))
    if (!Number.isFinite(inboundMs)) {
      throw new AppError('invalid_input', 'lastBuyerInboundAtIso 时间格式无效')
    }

    const elapsedMs = Math.max(0, getNow().getTime() - inboundMs)
    const hoursSinceLastInbound = Math.round((elapsedMs / HOUR_MS) * 100) / 100
    const within24h = elapsedMs <= WHATSAPP_FREE_WINDOW_MS

    if (within24h) {
      return {
        allowed: true,
        hoursSinceLastInbound,
        requiredMode: 'FREE_TEXT_OK',
      }
    }

    return {
      allowed: input.messageKind === 'APPROVED_TEMPLATE',
      hoursSinceLastInbound,
      requiredMode: 'TEMPLATE_REQUIRED',
    }
  }

  function generateUnviewedQuoteFollowUpDrafts(input: {
    readonly tenantId: string
    readonly quotes: readonly {
      readonly quoteId: string
      readonly inquiryId: string
      readonly sentAtIso: string
      readonly buyerViewedAtIso: string | null
      readonly buyerRepliedAtIso: string | null
    }[]
  }): readonly QuoteFollowUpDraft[] {
    requireNonEmptyString(input.tenantId, 'tenantId')
    const nowMs = getNow().getTime()
    const out: QuoteFollowUpDraft[] = []

    for (const quote of input.quotes) {
      // 买家已回复的报价严禁生成自动跟进打扰草稿
      if (quote.buyerRepliedAtIso !== null) continue
      const sentMs = Date.parse(quote.sentAtIso)
      if (!Number.isFinite(sentMs)) continue
      const elapsedMs = nowMs - sentMs

      if (elapsedMs >= 14 * DAY_MS) {
        out.push({
          quoteId: quote.quoteId,
          stage: 'DAY_14_FOLLOWUP',
          draftSubject: `Next steps for Quotation ${quote.quoteId}`,
          draftBody: `Hello, are you still considering Quotation ${quote.quoteId}? Please let us know if you need more information or would prefer to revisit it later.`,
        })
      } else if (elapsedMs >= 7 * DAY_MS) {
        out.push({
          quoteId: quote.quoteId,
          stage: 'DAY_7_FOLLOWUP',
          draftSubject: `Follow-up on Quotation ${quote.quoteId}`,
          draftBody: `Hello, we wanted to check if you had any questions regarding Quotation ${quote.quoteId} or need adjustments to quantities or delivery terms.`,
        })
      } else if (elapsedMs >= 3 * DAY_MS && quote.buyerViewedAtIso === null) {
        out.push({
          quoteId: quote.quoteId,
          stage: 'DAY_3_GENTLE',
          draftSubject: `Gentle reminder: Quotation ${quote.quoteId} ready for review`,
          draftBody: `Hello, we recently shared Quotation ${quote.quoteId} for your inquiry. Please let us know if you received the document safely.`,
        })
      }
    }

    return out
  }

  function upsertReplySnippet(ctx: TenantContext, snippet: { readonly key: string; readonly locale: SiteLocale; readonly content: string }): void {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.reply', 'write')
    const key = requireNonEmptyString(snippet.key, 'key')
    const content = requireNonEmptyString(snippet.content, 'content')
    let tenantSnippets = snippetsByTenant.get(ctx.tenantId)
    if (!tenantSnippets) {
      tenantSnippets = new Map()
      snippetsByTenant.set(ctx.tenantId, tenantSnippets)
    }
    tenantSnippets.set(`${key}\0${snippet.locale}`, {
      key,
      locale: snippet.locale,
      content,
    })
  }

  function listReplySnippets(
    ctx: TenantContext,
    locale?: SiteLocale,
  ): readonly { readonly key: string; readonly locale: SiteLocale; readonly content: string }[] {
    assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.view', 'read')
    const tenantSnippets = snippetsByTenant.get(ctx.tenantId)
    if (!tenantSnippets) return []
    const items = [...tenantSnippets.values()]
    return (locale ? items.filter((item) => item.locale === locale) : items).map((item) => ({ ...item }))
  }

  return {
    addInquiryInternalNote,
    listInquiryInternalNotes,
    summarizeAndDetectInquiryLanguage,
    draftBilingualReplyWithAttachments,
    bindOutboundThreadMessageId,
    ingestInboundEmailReplyToThread,
    evaluateWhatsAppSendWindow,
    generateUnviewedQuoteFollowUpDrafts,
    upsertReplySnippet,
    listReplySnippets,
  }
}
