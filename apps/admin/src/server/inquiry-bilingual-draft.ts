// D3-01 / D3-02 / D3-03 受控双语回复起草与翻译服务（D-52）：
// - 在 DB_ENTRY=admin（app_user）成员事务内校验 inquiry.view + inquiry.reply 权限及 SALES 仅看本人开关；
// - 读取真实询盘报文、买家主体及租户已确认且未过期的事实账本（fact.status = 'CONFIRMED' 且 valid_until 未到期）；
// - 支持按买家目标语种（en / es / de / fr / ar / zh-CN 等）与语气（SHORT / DETAILED / FOLLOW_UP）生成事实锚定正文，
//   并按商户当前界面语种（en / zh-CN）生成无残留的双语核对译文；
// - 严守 L1 人工确认铁律：未确认的价格与交期一律记入 pending_fields，以 author_type = 'AI' 持久化至 reply_draft 并写审计日志。

import { AppError, type FactValue, formatFactValue, isFactUsable, type Role, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import { replyLanguageFor } from '@/app/inquiries/reply-language'
import { classifyHighRiskCategory, isInternalFact } from '@/lib/fact-evidence-rule'
import type { MerchantReplyDraftView, pendingFieldSchema } from '@/server/merchant-inquiries-workbench'
import type { AdminSession } from '@/server/session'
import { maskAddress, REMOVED } from './ai-privacy'
import { companyNameFor } from './company-names'
import { isProductMentionedInMessage } from './f5-interactions-pg'
import { assertClaimed } from './inquiry-claim'
import type { UsableFact } from './marketing-evidence'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim'
import { buyerSpecName, knownSpecName, PACK_ENUM_LABELS } from './spec-names'

const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const GROUP_SEP_CLASS = String.raw`[.,'’\u00A0\u202F\u2009\u2007]`
const QUANTITY_NUMERAL_SRC = String.raw`(?:\d{1,3}(?:${GROUP_SEP_CLASS}\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)`
const QUANTITY_UNIT_SRC = '(?:pcs|pieces|units|unidades|st[uü]ck|stk|sets|قطعة|وحدة|proyectores|luminaires|pi[eè]ces|台|件|套)'
const QUANTITY_WITH_UNIT_RE = new RegExp(
  String.raw`(?<![\p{Script=Latin}\p{N}])(?<!\d${GROUP_SEP_CLASS})(${QUANTITY_NUMERAL_SRC})\s*(${QUANTITY_UNIT_SRC})(?![\p{Script=Latin}\p{N}])`,
  'giu',
)

export type ReplyDraftTone = 'SHORT' | 'DETAILED' | 'FOLLOW_UP'
export type MerchantTranslationLocale = 'zh-CN' | 'en' | 'vi'
type PendingFieldItem = z.infer<typeof pendingFieldSchema>

export const generateReplyDraftSchema = z.strictObject({
  mode: z.literal('generate').optional(),
  language: z.string().regex(LANGUAGE_RE).optional(),
  tone: z.enum(['SHORT', 'DETAILED', 'FOLLOW_UP']).optional(),
  uiLocale: z.enum(['zh-CN', 'en', 'vi']).optional(),
  translationLocale: z.enum(['zh-CN', 'en', 'vi']).nullable().optional(),
})

export type GenerateReplyDraftInput = z.infer<typeof generateReplyDraftSchema>

interface UsableTenantFact {
  /** a staff check of this certification stands (own-claim.ts); says nothing about other facts */
  /** the product the fact is about; null for the company's */
  readonly productId?: string | null
  readonly variantModel?: string | null
  readonly ownClaim?: boolean
  readonly id: string
  readonly attributeKey: string
  readonly names?: Readonly<Partial<Record<string, string>>> | null
  /** Model the fact belongs to; set only when the reader needs it to tell the facts apart. */
  readonly owner: string | null
  readonly buyerFormatted: string
  readonly merchantFormatted: string
}

export function toSiteLocale(raw: string): SiteLocale {
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('es')) return 'es'
  if (lower.startsWith('de')) return 'de'
  if (lower.startsWith('fr')) return 'fr'
  if (lower.startsWith('ar')) return 'ar'
  if (lower === 'zh-tw' || lower === 'zh-hk') return 'zh-TW'
  if (lower.startsWith('zh')) return 'zh-CN'
  if (lower.startsWith('pt')) return 'pt'
  if (lower.startsWith('ru')) return 'ru'
  if (lower.startsWith('ja')) return 'ja'
  if (lower.startsWith('ko')) return 'ko'
  if (lower.startsWith('th')) return 'th'
  return 'en'
}

function humanizeAttributeKey(attributeKey: string): string {
  return attributeKey.replace(/_/g, ' ').trim()
}

function safeFormatFactValue(raw: unknown, locale: SiteLocale): string {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (typeof obj.t === 'string') {
      try {
        const formatted = formatFactValue(raw as FactValue, locale).trim()
        if (formatted) return formatted
      } catch {
        // Fall through to structural extraction if value shape is non-standard
      }
    }
    if (typeof obj.text === 'string' && obj.text.trim()) return obj.text.trim()
    if (typeof obj.n === 'number' && Number.isFinite(obj.n)) return String(obj.n)
    if (typeof obj.b === 'boolean') return obj.b ? (locale === 'zh-CN' ? '是' : 'Yes') : locale === 'zh-CN' ? '否' : 'No'
    if (Array.isArray(obj.list) && obj.list.length > 0) return obj.list.map(String).join(', ')
  }
  if (typeof raw === 'string') return raw.trim()
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  return ''
}

// counting words with an established translation; any other unit stays as the merchant confirmed it
const UNIT_WORDS: Readonly<Record<string, string>> = { 件: 'pcs', 个: 'pcs', 只: 'pcs', 套: 'sets', 台: 'units', 箱: 'cartons' }

/** A fact value as the public pages write it: option names and IP or IK capitals, with the unit in the reader's words. */
function draftFactValue(attributeKey: string, raw: unknown, locale: SiteLocale): string {
  if (raw && typeof raw === 'object') {
    const value = raw as Record<string, unknown>
    if (value.t === 'enum' && typeof value.code === 'string') {
      if (attributeKey === 'ip_rating' || attributeKey === 'ik_rating') return value.code.toUpperCase()
      const labels = PACK_ENUM_LABELS[attributeKey]
      return safeFormatFactValue({ ...value, code: labels?.[locale]?.[value.code] ?? labels?.en?.[value.code] ?? value.code }, locale)
    }
    const unit = typeof value.unit === 'string' && !locale.startsWith('zh') ? UNIT_WORDS[value.unit] : undefined
    if (unit) return safeFormatFactValue({ ...value, unit }, locale)
  }
  return safeFormatFactValue(raw, locale)
}

export function factName(fact: UsableTenantFact, locale: SiteLocale): string {
  // a merchant's own field is stored with the prefix x_
  const label = fact.names
    ? buyerSpecName(fact.attributeKey, fact.names, locale)
    : (knownSpecName(fact.attributeKey, locale) ?? humanizeAttributeKey(fact.attributeKey.replace(/^x_/, '')))
  return fact.owner ? `${fact.owner} ${label}` : label
}

function extractQuantities(message: string, intakeQuantity: string | null): string[] {
  const found: string[] = []
  for (const match of message.matchAll(QUANTITY_WITH_UNIT_RE)) {
    const text = match[0]?.trim()
    if (text) found.push(text)
  }
  if (found.length > 0) return [...new Set(found)]
  if (intakeQuantity?.trim()) return [intakeQuantity.trim()]
  return []
}

function sanitizeMessageFocus(message: string, maxLen = 140): string {
  const compact = message
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!compact) return ''
  return compact.length <= maxLen ? compact : `${compact.slice(0, maxLen - 1).trimEnd()}…`
}

function buildPendingCommercialFields(facts: readonly UsableTenantFact[], merchantLocale: MerchantTranslationLocale): PendingFieldItem[] {
  const isZh = merchantLocale === 'zh-CN'
  const fields: PendingFieldItem[] = [
    {
      key: 'unit_price',
      kind: 'PRICE',
      label: hasMoqFact(facts) ? (isZh ? '单价确认' : 'Unit price confirmation') : isZh ? '单价与起订量确认' : 'Unit price & MOQ confirmation',
    },
  ]
  if (!hasLeadTimeFact(facts)) {
    fields.push({
      key: 'lead_time',
      kind: 'LEAD_TIME',
      label: isZh ? '生产与交货期确认' : 'Production & delivery lead time confirmation',
    })
  }
  return fields
}

function composeBuyerSubject(params: {
  readonly buyerLocale: SiteLocale
  readonly tone: ReplyDraftTone
  readonly buyerDisplay: string
  readonly companyDisplay: string | null
}): string {
  const target = params.companyDisplay ? `${params.buyerDisplay} (${params.companyDisplay})` : params.buyerDisplay
  const isFollowUp = params.tone === 'FOLLOW_UP'

  switch (params.buyerLocale) {
    case 'es':
      return isFollowUp ? `Seguimiento: Consulta de ${target}` : `Re: Consulta comercial de ${target}`
    case 'de':
      return isFollowUp ? `Nachfrage zu Ihrer Anfrage – ${target}` : `AW: Anfrage von ${target}`
    case 'fr':
      return isFollowUp ? `Suivi : Demande de ${target}` : `Re : Demande commerciale de ${target}`
    case 'ar':
      return isFollowUp ? `متابعة: استفسار من ${target}` : `رد: استفسار تجاري من ${target}`
    case 'zh-CN':
    case 'zh-TW':
      return isFollowUp ? `跟进确认：来自 ${target} 的项目询盘` : `回复：来自 ${target} 的询盘`
    default:
      return isFollowUp ? `Follow-up: Inquiry from ${target}` : `Re: Inquiry from ${target}`
  }
}

const INCOTERM_RE = /\b(?:EXW|FCA|FAS|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP)\b/i
// a place named right after the term: "CIF Oslo", "FOB port of Ningbo", "CIF 奥斯陆"
const PLACE_RE = /^[\s,:-]*(?:(?:to|port of)\s+)?(?!(?:Price|Terms?|Quot\w*|Please|And|Or)\b)(?:\p{Lu}\p{L}+|\p{Script=Han}{2,})/u

const hasMoqFact = (facts: readonly UsableTenantFact[]) => facts.some((f) => /moq|min(imum)?_?order/i.test(f.attributeKey))
const hasLeadTimeFact = (facts: readonly UsableTenantFact[]) => facts.some((f) => /lead_time|delivery_days|production_days/i.test(f.attributeKey))

/** Price, MOQ, lead time, the lead-in of the open list, its joiner, and the question for the port alone */
const TERM_WORDS = {
  en: ['unit price', 'MOQ', 'lead time', 'Still to be confirmed', ', ', 'Could you confirm your destination port?'],
  es: ['precio unitario', 'MOQ', 'plazo de producción', 'Pendiente de confirmación', ', ', '¿Puede confirmar el puerto de destino?'],
  de: ['Stückpreis', 'Mindestbestellmenge', 'Lieferzeit', 'Noch zu bestätigen', ', ', 'Bitte teilen Sie uns Ihren Zielhafen mit.'],
  fr: ['prix unitaire', 'MOQ', 'délai de fabrication', 'Reste à confirmer', ', ', 'Merci de préciser le port de destination.'],
  ar: ['سعر الوحدة', 'الحد الأدنى للطلب', 'مدة التسليم', 'بانتظار التأكيد', '، ', 'يرجى تأكيد ميناء الوصول.'],
  zh: ['单价', '起订量', '生产交期', '待人工确认', '、', '请告知目的港。'],
} as const

/**
 * The open-terms wording when the buyer or the facts already settle part of it; null keeps the template's full sentence.
 * The price is always open.
 */
function termWording(locale: SiteLocale, message: string, facts: readonly UsableTenantFact[], withMoq: boolean) {
  const lang = locale.startsWith('zh') ? 'zh' : locale === 'es' || locale === 'de' || locale === 'fr' || locale === 'ar' ? locale : 'en'
  const [price, moq, lead, open, joiner, askPort] = TERM_WORDS[lang]
  const term = INCOTERM_RE.exec(message)
  const port = !!term && PLACE_RE.test(message.slice(term.index + term[0].length))
  const moqKnown = withMoq && hasMoqFact(facts)
  const leadKnown = hasLeadTimeFact(facts)
  const list = [price, withMoq && !moqKnown ? moq : '', leadKnown ? '' : lead].filter(Boolean).join(joiner)
  const colon = lang === 'zh' ? '：' : lang === 'fr' ? ' : ' : ': '
  return {
    open: moqKnown || leadKnown ? `${open}${colon}${list}${colon}[TBD]${lang === 'zh' ? '。' : '.'}` : null,
    ask: term ? (port ? '' : askPort) : null,
  }
}

export function composeBuyerBody(params: {
  readonly buyerLocale: SiteLocale
  readonly tone: ReplyDraftTone
  readonly buyerName: string
  readonly sellerName: string
  readonly quantities: readonly string[]
  readonly focusSnippet: string
  /** the buyer's own words, for what they already said about shipping */
  readonly message: string
  readonly facts: readonly UsableTenantFact[]
}): string {
  const short = termWording(params.buyerLocale, params.message, params.facts, false)
  const full = termWording(params.buyerLocale, params.message, params.facts, true)
  /** the template's sentence about what is open, or what is left of it */
  const open = (sentence: string) => short.open ?? sentence
  /** the closing paragraph of the detailed reply: what is open, then the shipping question */
  const closing = (sentence: string, question: string) => [full.open ?? sentence, full.ask ?? question].filter(Boolean).join(' ')
  const qtyNote = params.quantities.length > 0 ? params.quantities.join(', ') : null
  const factBullets = params.facts.map((f) => `- ${factName(f, params.buyerLocale)}: ${f.buyerFormatted}`).join('\n')

  switch (params.buyerLocale) {
    case 'es': {
      const reqRef = qtyNote ? ` (${qtyNote})` : ''
      const excerpt = params.focusSnippet ? `\nReferencia de su solicitud: "${params.focusSnippet}"` : ''
      const factsSection = factBullets ? `\n\nDatos verificados de fábrica y cumplimiento:\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `Hola ${params.buyerName},\n\nGracias por su consulta${reqRef}. Hemos revisado sus requisitos.${factsSection}\n\n${open('Precio unitario y plazo de entrega pendientes de confirmación final: [TBD].')}\n\nAtentamente,\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `Hola ${params.buyerName},\n\nDamos seguimiento a su consulta${reqRef} para confirmar sus especificaciones objetivo y puerto de destino.${excerpt}${factsSection}\n\n${open('Precio unitario y plazo de entrega sujetos a confirmación comercial: [TBD].')}\n\nQuedamos atentos a sus comentarios,\n${params.sellerName}`
      }
      return `Hola ${params.buyerName},\n\nGracias por contactar a ${params.sellerName}. Hemos revisado detenidamente su consulta${reqRef}.${excerpt}${factsSection}\n\n${closing('Términos comerciales pendientes de validación final (precio unitario / MOQ y plazo de producción): [TBD].', 'Por favor confirme Incoterm preferido y puerto de destino para emitir la cotización formal.')}\n\nCordialmente,\n${params.sellerName}`
    }
    case 'de': {
      const reqRef = qtyNote ? ` (${qtyNote})` : ''
      const excerpt = params.focusSnippet ? `\nBezug auf Ihre Anfrage: "${params.focusSnippet}"` : ''
      const factsSection = factBullets ? `\n\nGeprüfte Produkt- und Werksangaben:\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `Guten Tag ${params.buyerName},\n\nvielen Dank für Ihre Anfrage${reqRef}. Wir haben Ihre Anforderungen geprüft.${factsSection}\n\n${open('Stückpreis und Lieferzeit stehen unter Vorbehalt der finalen Bestätigung: [TBD].')}\n\nMit freundlichen Grüßen\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `Guten Tag ${params.buyerName},\n\nwir möchten kurz zu Ihrer Anfrage${reqRef} nachfragen und uns nach Ihrer Rückmeldung zu den Zielspezifikationen erkundigen.${excerpt}${factsSection}\n\n${open('Stückpreis und Lieferzeit nach finaler Freigabe: [TBD].')}\n\nMit freundlichen Grüßen\n${params.sellerName}`
      }
      return `Guten Tag ${params.buyerName},\n\nvielen Dank für Ihre Anfrage${reqRef} an ${params.sellerName}.${excerpt}${factsSection}\n\n${closing('Stückpreis, Mindestbestellmenge und Lieferzeit bedürfen vor Versand noch der abschließenden kaufmännischen Bestätigung: [TBD].', 'Bitte teilen Sie uns Ihren gewünschten Incoterm und Zielhafen mit.')}\n\nMit freundlichen Grüßen\n${params.sellerName}`
    }
    case 'fr': {
      const reqRef = qtyNote ? ` (${qtyNote})` : ''
      const excerpt = params.focusSnippet ? `\nRéférence de votre demande : "${params.focusSnippet}"` : ''
      const factsSection = factBullets ? `\n\nInformations vérifiées d'usine et de conformité :\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `Bonjour ${params.buyerName},\n\nMerci pour votre demande${reqRef}. Nous avons examiné votre besoin.${factsSection}\n\n${open('Prix unitaire et délai de livraison en attente de confirmation finale : [TBD].')}\n\nCordialement,\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `Bonjour ${params.buyerName},\n\nNous revenons vers vous concernant votre demande${reqRef} afin de confirmer vos spécifications et votre calendrier de livraison.${excerpt}${factsSection}\n\n${open('Prix unitaire et délai sous réserve de validation commerciale : [TBD].')}\n\nCordialement,\n${params.sellerName}`
      }
      return `Bonjour ${params.buyerName},\n\nMerci d'avoir contacté ${params.sellerName} au sujet de votre projet${reqRef}.${excerpt}${factsSection}\n\n${closing('Les conditions commerciales (prix unitaire / MOQ et délai de fabrication) restent à confirmer avant envoi : [TBD].', "Merci de préciser l'Incoterm souhaité et le port de destination.")}\n\nCordialement,\n${params.sellerName}`
    }
    case 'ar': {
      const reqRef = qtyNote ? ` (${qtyNote})` : ''
      const excerpt = params.focusSnippet ? `\nملخص طلبكم: "${params.focusSnippet}"` : ''
      const factsSection = factBullets ? `\n\nالبيانات والمواصفات المعتمدة لدينا:\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `مرحباً ${params.buyerName}،\n\nشكراً لاستفساركم${reqRef}. لقد راجعنا متطلباتكم.${factsSection}\n\n${open('سعر الوحدة ومدة التسليم قيد التأكيد النهائي: [TBD].')}\n\nمع خالص التحية،\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `مرحباً ${params.buyerName}،\n\nنتابع معكم بخصوص استفساركم${reqRef} للتأكد من المواصفات المطلوبة وميناء الوصول.${excerpt}${factsSection}\n\n${open('سعر الوحدة ومدة التوريد بانتظار الاعتماد التجاري: [TBD].')}\n\nمع خالص التحية،\n${params.sellerName}`
      }
      return `مرحباً ${params.buyerName}،\n\nشكراً لتواصلكم مع ${params.sellerName} بخصوص طلبكم${reqRef}.${excerpt}${factsSection}\n\n${closing('يرجى ملاحظة أن سعر الوحدة والحد الأدنى للطلب ومدة التسليم قيد المراجعة النهائية: [TBD].', 'يرجى تأكيد شروط الشحن (Incoterms) وميناء الوصول لإعداد عرض السعر الرسمي.')}\n\nمع خالص التحية،\n${params.sellerName}`
    }
    case 'zh-CN':
    case 'zh-TW': {
      const reqRef = qtyNote ? `（需求数量：${qtyNote}）` : ''
      const excerpt = params.focusSnippet ? `\n询盘要点摘录：“${params.focusSnippet}”` : ''
      const factsSection = factBullets ? `\n\n已核实工厂与产品资质参数：\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `您好 ${params.buyerName}：\n\n感谢您的询盘${reqRef}，我们已核对您的项目需求。${factsSection}\n\n${open('单价与交货期需人工最终确认：[TBD]。')}\n\n此致\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `您好 ${params.buyerName}：\n\n跟进您此前的询盘${reqRef}，期待确认目标规格与目的港安排。${excerpt}${factsSection}\n\n${open('单价与交货期以最终商务核实为准：[TBD]。')}\n\n此致\n${params.sellerName}`
      }
      return `您好 ${params.buyerName}：\n\n感谢联系 ${params.sellerName}，我们已详细审阅您的询盘${reqRef}。${excerpt}${factsSection}\n\n${closing('单价、起订量及生产交期需人工核实后生效：[TBD]。', '请告知目标贸易术语（Incoterms）与目的港以便出具正式报价。')}\n\n此致\n${params.sellerName}`
    }
    default: {
      const reqRef = qtyNote ? ` (${qtyNote})` : ''
      const excerpt = params.focusSnippet ? `\nInquiry requirement noted: "${params.focusSnippet}"` : ''
      const factsSection = factBullets ? `\n\nVerified factory & compliance facts:\n${factBullets}` : ''
      if (params.tone === 'SHORT') {
        return `Dear ${params.buyerName},\n\nThank you for your inquiry${reqRef}. We have reviewed your requirements.${factsSection}\n\n${open('Unit price and lead time are pending final confirmation: [TBD].')}\n\nBest regards,\n${params.sellerName}`
      }
      if (params.tone === 'FOLLOW_UP') {
        return `Dear ${params.buyerName},\n\nWe are following up on your inquiry${reqRef} to check whether you need any further technical details or target schedule adjustments.${excerpt}${factsSection}\n\n${open('Unit price and delivery lead time remain subject to final confirmation: [TBD].')}\n\nBest regards,\n${params.sellerName}`
      }
      return `Dear ${params.buyerName},\n\nThank you for contacting ${params.sellerName} regarding your project${reqRef}.${excerpt}${factsSection}\n\n${closing('Commercial commitments (unit price, MOQ, and production lead time) are pending final verification: [TBD].', 'Could you confirm your preferred Incoterms and destination port so we can prepare a formal quotation?')}\n\nBest regards,\n${params.sellerName}`
    }
  }
}

function composeMerchantTranslation(params: {
  readonly merchantLocale: MerchantTranslationLocale
  readonly buyerLanguage: string
  readonly tone: ReplyDraftTone
  readonly buyerName: string
  readonly companyDisplay: string | null
  readonly quantities: readonly string[]
  readonly focusSnippet: string
  readonly facts: readonly UsableTenantFact[]
  readonly pendingFields: readonly PendingFieldItem[]
}): string {
  const buyerLabel = params.companyDisplay ? `${params.buyerName} (${params.companyDisplay})` : params.buyerName

  if (params.merchantLocale === 'zh-CN') {
    const toneName = params.tone === 'SHORT' ? '简洁确认' : params.tone === 'FOLLOW_UP' ? '跟进催单' : '详细工程回复'
    const qtyText = params.quantities.length > 0 ? `提及数量：${params.quantities.join('、')}；` : ''
    const focusText = params.focusSnippet ? `买家来信要点：“${params.focusSnippet}”；` : ''
    const factsText =
      params.facts.length > 0
        ? `已引用核实事实：${params.facts.map((f) => `${factName(f, 'zh-CN')}=${f.merchantFormatted}`).join('；')}`
        : '当前无已确认事实引用'
    const pendingText = params.pendingFields.map((p) => p.label).join('、')
    return `【中文对照译文 · ${toneName} · 目标语种 ${params.buyerLanguage}】致 ${buyerLabel}：已接收并核对项目询盘（${qtyText}${focusText}${factsText}）。待人工确认商业条款：[${pendingText}]（发送前须人工填清并确认）。`
  }

  const toneLabel = params.tone === 'SHORT' ? 'Concise confirmation' : params.tone === 'FOLLOW_UP' ? 'Follow-up' : 'Detailed technical reply'
  const qtyPart = params.quantities.length > 0 ? `Requested volume: ${params.quantities.join(', ')}. ` : ''
  const focusPart = params.focusSnippet ? `Buyer inquiry summary: "${params.focusSnippet}". ` : ''
  const factsPart =
    params.facts.length > 0
      ? `Cited confirmed facts: ${params.facts.map((f) => `${factName(f, 'en')} = ${f.merchantFormatted}`).join('; ')}. `
      : 'No confirmed workspace facts cited. '
  const pendingPart = params.pendingFields.map((p) => p.label).join(', ')
  return `[Merchant English translation (${toneLabel} -> ${params.buyerLanguage})] To ${buyerLabel}: ${qtyPart}${focusPart}${factsPart}Pending manual verification before send: [${pendingPart}].`
}

/** A model picks what the buyer asked about, so it gets far more than a template lists */
export const MODEL_FACT_LIMIT = 60

/** Confirmed, unexpired company facts plus those of the given products, at most 8 for the company and for each product. */
export async function selectUsableFacts(
  tx: Tx,
  productLabels: ReadonlyMap<string, string>,
  models: readonly string[],
  buyerSiteLocale: SiteLocale,
  merchantSiteLocale: SiteLocale,
  perOwner = 8,
) {
  const utcToday = new Date().toISOString().slice(0, 10)
  // Company facts, plus the facts of the named products only; at most 8 for the company and for each product.
  const factsRes = await tx.query<{
    id: string
    attribute_key: string
    value: unknown
    status: 'DRAFT' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED' | 'SUPERSEDED'
    valid_until: string | null
    product_id: string | null
    variant_model: string | null
    unit: string | null
    confirmed_at: string | null
    risk_level: string
    own_claim: boolean
    custom_names: Partial<Record<string, string>> | null
    buyer_visible: boolean | null
  }>(
    `SELECT custom_names, buyer_visible, id, attribute_key, value, unit, confirmed_at::text AS confirmed_at, status, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, product_id, variant_model, risk_level, own_claim
         FROM (SELECT d.names AS custom_names, d.buyer_visible, f.id, f.attribute_key, f.value, f.unit, f.confirmed_at, f.status, f.valid_until, f.updated_at, f.risk_level,
                      ${OWN_CLAIM_SHOWN_SQL} AS own_claim,
                      coalesce(f.product_id, v.product_id) AS product_id,
                      v.model_no AS variant_model,
                      row_number() OVER (PARTITION BY coalesce(f.product_id, v.product_id) ORDER BY f.updated_at DESC, f.id) AS rank
                 FROM fact f
                 LEFT JOIN product_variant v ON v.tenant_id = f.tenant_id AND v.id = f.variant_id
                 LEFT JOIN certificate c ON c.tenant_id = f.tenant_id AND c.id = f.certificate_id
                 LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
                WHERE f.tenant_id = app_tenant_id()
                  AND f.status = 'CONFIRMED'
                  AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
                  AND (f.subject_type IN ('COMPANY', 'FACTORY', 'BRAND')
                    OR f.product_id = ANY($1::uuid[])
                    OR v.product_id = ANY($1::uuid[])
                    OR (c.id IS NOT NULL AND (cardinality(c.applicable_models) = 0 OR c.applicable_models && $2::text[])))) ranked
        WHERE rank <= $3
        ORDER BY product_id NULLS LAST, updated_at DESC, id ASC`,
    [[...productLabels.keys()], models, perOwner],
  )

  const usableFacts: UsableTenantFact[] = []
  const rawFacts: UsableFact[] = []
  for (const row of factsRes.rows) {
    if (!isFactUsable({ status: row.status, valid_until: row.valid_until }, utcToday)) continue
    // costs, margins and suppliers stay with the merchant: no template and no model reads them
    if (isInternalFact(row.attribute_key, row.custom_names, row.buyer_visible)) continue
    // a certification staff have not checked, or have refused, is not told to a buyer
    if (!row.own_claim && classifyHighRiskCategory({ attributeKey: row.attribute_key, riskLevel: row.risk_level }) === 'certification') continue
    const buyerFormatted = draftFactValue(row.attribute_key, row.value, buyerSiteLocale)
    const merchantFormatted = draftFactValue(row.attribute_key, row.value, merchantSiteLocale)
    if (!buyerFormatted) continue
    rawFacts.push({ id: row.id, attributeKey: row.attribute_key, value: row.value, unit: row.unit, confirmedAt: row.confirmed_at ?? '' })
    usableFacts.push({
      id: row.id,
      attributeKey: row.attribute_key,
      names: row.custom_names,
      owner: row.variant_model ?? (productLabels.size > 1 && row.product_id ? (productLabels.get(row.product_id) ?? null) : null),
      productId: row.product_id,
      variantModel: row.variant_model,
      buyerFormatted,
      merchantFormatted: merchantFormatted || buyerFormatted,
      ownClaim: row.own_claim,
    })
  }
  return { usableFacts, rawFacts }
}

/** Active products named in a message: by model, SKU or full name; failing that, by the looser rule for comments. */
async function productsNamedIn(tx: Tx, message: string) {
  const { rows } = await tx.query<{
    id: string
    name_en: string | null
    label: string
    models: string[]
    sku: string | null
    model_no: string | null
    name_zh: string
    slug: string
    titles: Record<string, string>
  }>(
    `SELECT p.id, p.sku, p.model_no, p.name_zh, p.slug,
              (SELECT c.title FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = 'en') AS name_en,
              coalesce((SELECT jsonb_object_agg(c.locale, c.title) FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id), '{}') AS titles,
              coalesce(nullif(btrim(p.model_no), ''), nullif(btrim(p.sku), ''), p.slug) AS label,
              array_remove(ARRAY[p.model_no, p.sku] || ARRAY(SELECT v.model_no FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id), NULL) AS models
         FROM product p WHERE p.tenant_id = app_tenant_id() AND p.status = 'ACTIVE' ORDER BY p.sort_order, p.created_at DESC LIMIT 500`,
  )
  const named = (p: (typeof rows)[number], names: boolean) =>
    isProductMentionedInMessage(
      { id: p.id, sku: p.sku, modelNo: p.model_no, slug: p.slug, nameZh: names ? p.name_zh : '', titlesByLocale: names ? p.titles : {} },
      message,
    )
  const lower = message.toLowerCase()
  const exact = rows.filter(
    (p) => named(p, false) || [p.name_zh, ...Object.values(p.titles)].some((n) => n.trim().length >= 3 && lower.includes(n.trim().toLowerCase())),
  )
  // the loose rule shares two words with many catalogue titles: used only while it points at a few products
  const loose = exact.length > 0 ? exact : rows.filter((p) => named(p, true))
  return loose.length <= 5 ? loose : []
}

/** The inquiry, its named products and the confirmed facts a reply may use; refuses a member who may not reply to it. */
export async function loadReplyContext(
  tx: Tx,
  session: AdminSession,
  inquiryId: string,
  opts: {
    readonly language?: string | undefined
    readonly merchantLocale: MerchantTranslationLocale
    readonly lock: boolean
    readonly factLimit?: number
    /** with no product linked, take the tenant's active products the message names */
    readonly matchByMessage?: boolean
  },
) {
  const memberRes = await tx.query<{
    role: Role
    can_view: boolean
    can_reply: boolean
    sales_own_only: boolean
    legal_name: string
    display_name_zh: string | null
    short_names: Record<string, string> | null
    legal_names: Record<string, string> | null
    field_visibility: Record<string, string> | null
  }>(
    `SELECT m.role,
              app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
              app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply,
              t.sales_sees_own_inquiries_only AS sales_own_only,
              t.legal_name,
              t.display_name_zh,
              p.short_names,
              p.legal_names,
              p.field_visibility
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
         LEFT JOIN company_profile p ON p.tenant_id = t.id
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
          AND t.status IN ('ONBOARDING', 'ACTIVE')`,
  )
  const ctx = memberRes.rows[0]
  if (!ctx?.can_view || !ctx.can_reply) {
    throw new AppError('forbidden', 'insufficient permission to draft inquiry reply')
  }

  const inqRes = await tx.query<{
    id: string
    buyer_name: string | null
    buyer_company: string | null
    language: string | null
    message: string
    assignee_id: string | null
    requested_quantity: string | null
    buyer_email: string | null
    buyer_phone: string | null
    shipping_address: string | null
  }>(
    `SELECT id,
              buyer_name,
              buyer_company,
              language,
              message,
              assignee_id,
              buyer_email,
              buyer_phone,
              shipping_address,
              CASE
                WHEN jsonb_typeof(intake_signals->'requestedQuantity') = 'number'
                THEN intake_signals->>'requestedQuantity'
                ELSE NULL
              END AS requested_quantity
         FROM inquiry
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
          AND is_test = false
        ${opts.lock ? 'FOR UPDATE' : ''}`,
    [inquiryId],
  )
  const inq = inqRes.rows[0]
  if (!inq) throw new AppError('not_found', 'inquiry not found')
  if (ctx.role === 'SALES' && ctx.sales_own_only && inq.assignee_id !== session.userId) {
    throw new AppError('forbidden', 'inquiry is not assigned to current sales member')
  }
  await assertClaimed(tx, inquiryId)

  const targetLanguage = opts.language?.trim() || replyLanguageFor(inq.message, inq.language)
  const buyerSiteLocale = toSiteLocale(targetLanguage)
  const merchantLocale = opts.merchantLocale
  const merchantSiteLocale: SiteLocale = merchantLocale === 'zh-CN' ? 'zh-CN' : 'en'

  // The products this inquiry names: the product page it came from, its stored items, and every basket line
  // (the published basket sends its lines only in the message, as "- MODEL (name): quantity"; the page a basket
  // was opened from is not one of its lines).
  const productRes = await tx.query<{ id: string; name_en: string | null; label: string; models: string[] }>(
    `SELECT p.id,
              (SELECT c.title FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = 'en') AS name_en,
              coalesce(nullif(btrim(p.model_no), ''), nullif(btrim(p.sku), ''), p.slug) AS label,
              array_remove(ARRAY[p.model_no, p.sku] || ARRAY(SELECT v.model_no FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id), NULL) AS models
         FROM inquiry i
         JOIN product p ON p.tenant_id = i.tenant_id
        WHERE i.tenant_id = app_tenant_id()
          AND i.id = $1::uuid
          AND ((p.id = ANY(i.viewed_product_ids) AND i.intake_signals->>'entryKind' IS DISTINCT FROM 'INQUIRY_CART')
            OR p.id = ANY(i.product_ids)
            OR EXISTS (SELECT 1 FROM inquiry_item it WHERE it.tenant_id = i.tenant_id AND it.inquiry_id = i.id AND it.product_id = p.id)
            OR (i.intake_signals->>'entryKind' = 'INQUIRY_CART' AND EXISTS (
                  SELECT 1
                    FROM unnest(ARRAY[p.model_no, p.sku] || ARRAY(SELECT v.sku FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id)
                                || ARRAY(SELECT v.model_no FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id)) AS code
                   WHERE btrim(code) <> '' AND position(E'\\n- ' || lower(btrim(code)) || ' (' in lower(i.message)) > 0)))`,
    [inquiryId],
  )
  const products = productRes.rows.length > 0 || !opts.matchByMessage ? productRes.rows : await productsNamedIn(tx, inq.message)
  const productLabels = new Map(products.map((p) => [p.id, p.label]))

  const models = products.flatMap((p) => p.models)
  const { usableFacts, rawFacts } = await selectUsableFacts(tx, productLabels, models, buyerSiteLocale, merchantSiteLocale, opts.factLimit)
  return { ctx, inq, targetLanguage, buyerSiteLocale, products, usableFacts, rawFacts }
}

export async function generateMerchantInquiryBilingualDraft(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: GenerateReplyDraftInput,
): Promise<{ readonly draft: MerchantReplyDraftView }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const tone: ReplyDraftTone = input.tone ?? 'DETAILED'
    const merchantLocale: MerchantTranslationLocale = input.translationLocale ?? input.uiLocale ?? 'zh-CN'
    const { ctx, inq, targetLanguage, buyerSiteLocale, usableFacts } = await loadReplyContext(tx, session, inquiryId, {
      language: input.language,
      merchantLocale,
      lock: true,
    })

    const buyerFallback =
      buyerSiteLocale === 'es'
        ? 'Cliente'
        : buyerSiteLocale === 'de'
          ? 'Interessent'
          : buyerSiteLocale === 'fr'
            ? 'Client'
            : buyerSiteLocale === 'ar'
              ? 'العميل'
              : buyerSiteLocale === 'zh-CN' || buyerSiteLocale === 'zh-TW'
                ? '客户'
                : 'Customer'
    const buyerName = inq.buyer_name?.trim() || buyerFallback
    const companyDisplay = inq.buyer_company?.trim() || null
    const sellerName = companyNameFor(ctx, buyerSiteLocale)

    // the draft quotes the buyer back; the delivery address is not repeated in it, and no mark stands in its place
    const message = maskAddress(inq.message, inq.shipping_address).replaceAll(REMOVED, '…')
    const quantities = extractQuantities(message, inq.requested_quantity)
    const focusSnippet = sanitizeMessageFocus(message)
    const pendingFields = buildPendingCommercialFields(usableFacts, merchantLocale)

    const subject = composeBuyerSubject({
      buyerLocale: buyerSiteLocale,
      tone,
      buyerDisplay: buyerName,
      companyDisplay,
    }).slice(0, 500)

    const body = composeBuyerBody({
      buyerLocale: buyerSiteLocale,
      tone,
      buyerName,
      sellerName,
      quantities,
      focusSnippet,
      message,
      facts: usableFacts,
    }).slice(0, 20_000)

    const translation = composeMerchantTranslation({
      merchantLocale,
      buyerLanguage: targetLanguage,
      tone,
      buyerName,
      companyDisplay,
      quantities,
      focusSnippet,
      facts: usableFacts,
      pendingFields,
    }).slice(0, 40_000)

    const existingRes = await tx.query<{ id: string; author_type: string }>(
      `SELECT id, author_type
         FROM reply_draft
        WHERE tenant_id = app_tenant_id()
          AND inquiry_id = $1::uuid
          AND status = 'DRAFT'
        ORDER BY updated_at DESC
        LIMIT 1
        FOR UPDATE`,
      [inquiryId],
    )
    const existing = existingRes.rows[0]
    const pendingJson = JSON.stringify(pendingFields)
    let draftId = ''

    if (existing && existing.author_type === 'AI') {
      draftId = existing.id
      await tx.query(
        `UPDATE reply_draft
            SET tone = $2,
                language = $3,
                subject = $4,
                body = $5,
                translation = $6,
                translation_locale = $7,
                pending_fields = $8::jsonb
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [draftId, tone, targetLanguage, subject, body, translation, merchantLocale, pendingJson],
      )
    } else {
      if (existing) {
        // trg_reply_draft_guard forbids mutating author_type on an existing USER draft; retire it cleanly first
        await tx.query(`UPDATE reply_draft SET status = 'DISCARDED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [existing.id])
      }
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO reply_draft (
           tenant_id, inquiry_id, author_type, tone, language, subject, body, translation, translation_locale, pending_fields, created_by
         ) VALUES (
           app_tenant_id(), $1::uuid, 'AI', $2, $3, $4, $5, $6, $7, $8::jsonb, app_user_id()
         ) RETURNING id`,
        [inquiryId, tone, targetLanguage, subject, body, translation, merchantLocale, pendingJson],
      )
      draftId = ins.rows[0]?.id ?? ''
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (
         app_tenant_id(),
         'USER',
         app_user_id(),
         'inquiry.bilingual_reply_drafted',
         'INQUIRY',
         $1::uuid,
         jsonb_build_object(
           'draftId', $2::text,
           'language', $3::text,
           'tone', $4::text,
           'translationLocale', $5::text,
           'referencedFactCount', $6::int
         )
       )`,
      [inquiryId, draftId, targetLanguage, tone, merchantLocale, usableFacts.length],
    )

    return {
      draft: {
        id: draftId,
        status: 'DRAFT',
        tone,
        language: targetLanguage,
        subject,
        body,
        translation,
        translationLocale: merchantLocale,
        pendingFields,
        sentVia: null,
        sentAtIso: null,
      },
    }
  })
}
