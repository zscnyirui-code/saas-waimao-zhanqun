import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { classifyHighRiskCategory, isInternalFact } from '@/lib/fact-evidence-rule'
import { returnUndeliveredFaqReplies } from './automation-inbox-pg'
import { getDb } from './db'
import { factLabel, factText } from './marketing-evidence'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim'
import { findReplyProblems } from './public-claim-scan'
import type { AdminSession } from './session'
import { buyerSpecName } from './spec-names'

export const AGGREGATOR_SUPPORTED_PLATFORMS = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'] as const
export type AggregatorPlatform = (typeof AGGREGATOR_SUPPORTED_PLATFORMS)[number]

export const ALLOWED_INTERACTION_KINDS = ['COMMENT', 'DIRECT_MESSAGE', 'MENTION'] as const
export type InteractionKind = (typeof ALLOWED_INTERACTION_KINDS)[number]

export const ALLOWED_INBOX_VIEWS = ['ACTIVE', 'HIGH_INTENT', 'SPAM', 'ALL'] as const
export type InboxViewFilter = (typeof ALLOWED_INBOX_VIEWS)[number]

export const ALLOWED_RULE_ACTIONS = ['AUTO_REPLY_FAQ', 'DRAFT_REPLY', 'FLAG_HIGH_INTENT', 'HIDE_SPAM'] as const
export type InteractionRuleAction = (typeof ALLOWED_RULE_ACTIONS)[number]

export const ALLOWED_FAQ_CATEGORIES = ['GENERAL_FAQ', 'BUSINESS_HOURS', 'SHIPPING_INCOTERMS', 'WARRANTY_SUPPORT', 'CATALOG_ACCESS'] as const

export const AGGREGATOR_BOUNDARY_NOTE =
  'Unified social inbox aggregates comments and direct messages strictly for aggregator-supported platforms (LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X).'

export const RESTRICTED_DM_POLICY_NOTE = 'Platform DM automation restricted — held as draft for human confirmation'
export const EXPIRED_DM_WINDOW_NOTE = 'Outside 24h customer-initiated DM window — held as draft for human confirmation'
export const ALLOWED_DM_WINDOW_NOTE = 'Within 24h customer-initiated DM window: FAQ auto-reply queued'
export const KILL_SWITCH_PAUSED_NOTE = 'Automation paused via kill-switch — held as draft for human confirmation'
/** the offending wording follows the prefix; one line per kind */
export const HELD_CLAIM_NOTE_PREFIX = 'Held as draft, wording without a confirmed fact: '
export const HELD_LINK_NOTE_PREFIX = 'Held as draft, link to another website: '
export const HELD_SCHEME_NOTE_PREFIX = 'Held as draft, only http, https, mailto and tel links are allowed: '
export const HELD_UNCHECKED_NOTE = 'Held as draft, the wording could not be checked'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const CONTAINS_CHINESE_RE = /[\u4e00-\u9fff]/

const RESTRICTED_DM_PLATFORMS = new Set<string>(['LINKEDIN', 'TIKTOK', 'YOUTUBE'])
const WINDOW_24H_DM_PLATFORMS = new Set<string>(['FACEBOOK', 'INSTAGRAM', 'X'])

const HIGH_INTENT_EN_RE =
  /\b(prices?|pricing|moqs?|quotes?|quotations?|samples?|catalogs?|catalogues?|fob|cif|exw|ddp|lead[\s-]+times?|datasheets?|ies|rfqs?|bulk\s+orders?|target\s+price|unit\s+price)\b/i
const HIGH_INTENT_ZH_RE = /(询价|询盘|报价|价格|单价|起订量|最小起订|样品|拿样|寄样|目录|画册|产品册|交期|货期|规格书|参数表)/

const COMPLEX_RFQ_EN_RE =
  /\b(prices?|pricing|quotes?|quotations?|fob|cif|custom\s+(?:oem|odm|tooling|mold)|bespoke|formal\s+quotation|unit\s+price|target\s+price|tender)\b/gi
const COMPLEX_RFQ_ZH_RE = /(报价|询价|价格|单价|定制开模|正式报价|招投标)/g

const NEUTRAL_CLARIFICATION_HIGH_INTENT_EN =
  'Thank you for reaching out! Could you share your target quantity, required specifications and destination port so our team can prepare an accurate quotation?'
const NEUTRAL_CLARIFICATION_GENERAL_EN =
  'Thank you for your message! Could you share the specific model or project requirements you have in mind so our team can assist you accurately?'
const NEUTRAL_CLARIFICATION_HIGH_INTENT_ZH = '您好！感谢您的询价关注。请问您的目标采购数量、具体规格要求及目的港是什么？以便我们团队为您准备准确报价。'
const NEUTRAL_CLARIFICATION_GENERAL_ZH = '您好！感谢您的留言。请问您关注的具体产品型号或项目需求是什么？以便我们团队为您提供准确解答。'

export interface F5InboxFilter {
  readonly platform: 'ALL' | AggregatorPlatform
  readonly kind: 'ALL' | InteractionKind
  readonly view: InboxViewFilter
}

export interface ParsedF5InboxFilter {
  readonly filter: F5InboxFilter
  readonly errorCode: 'unsupported_aggregator_platform' | 'invalid_interaction_kind' | 'invalid_view_filter' | null
}

export interface F5SocialInteractionItem {
  readonly id: string
  readonly platform: AggregatorPlatform
  readonly interactionKind: InteractionKind
  readonly senderHandle: string
  readonly senderDisplayName: string
  readonly bodyText: string
  readonly intentTier: string
  readonly status: string
  readonly aiReplyDraft: string | null
  readonly matchedRuleId: string | null
  readonly convertedInquiryId: string | null
  readonly approvedAt: string | null
  readonly approvedBy: string | null
  readonly deliveryReceiptRef: string | null
  readonly deliveredAt: string | null
  readonly spamReason: string | null
  readonly autoReplied: boolean
  readonly dmPolicyNote: string | null
  readonly receivedAt: string
  readonly updatedAt: string
}

export interface F5SocialInteractionRuleItem {
  readonly id: string
  readonly ruleName: string
  readonly keywordPattern: string
  readonly actionKind: InteractionRuleAction
  readonly replyTemplate: string | null
  readonly faqCategory: string | null
  readonly dailyCap: number
  readonly enabled: boolean
}

export interface F5AutoreplyGrantState {
  readonly standingGrantActive: boolean
  readonly grantedBy: string | null
  readonly grantedAt: string | null
  readonly faqOnly: true
}

export interface F5InboxSummary {
  readonly activeCount: number
  readonly highIntentCount: number
  readonly spamCount: number
  readonly convertedCount: number
}

export interface F5InteractionsWorkspace {
  readonly outboundDeliveryEnabled: false
  readonly aggregatorSupportedPlatforms: readonly AggregatorPlatform[]
  readonly aggregatorBoundaryNote: string
  readonly canOperateInbox: boolean
  readonly canManageAutoreplyGrant: boolean
  readonly automationPausedBy: 'PLATFORM' | 'TENANT' | null
  readonly filter: F5InboxFilter
  readonly summary: F5InboxSummary
  readonly autoreplyGrant: F5AutoreplyGrantState
  readonly items: readonly F5SocialInteractionItem[]
  readonly rules: readonly F5SocialInteractionRuleItem[]
}

export type F5MutationResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> }

interface ScopedConfirmedFact {
  readonly id: string
  readonly subjectType: string
  readonly subjectId: string | null
  readonly attributeKey: string
  readonly value: unknown
  readonly unit: string | null
  readonly names?: Readonly<Partial<Record<string, string>>> | null
}

interface ActiveTenantProduct {
  readonly id: string
  readonly sku: string | null
  readonly modelNo: string | null
  readonly nameZh: string
  readonly slug: string
  readonly titlesByLocale: Readonly<Record<string, string>>
}

function firstParam(val: string | string[] | null | undefined): string {
  if (Array.isArray(val)) return String(val[0] ?? '').trim()
  return String(val ?? '').trim()
}

export function parseF5InboxFilter(raw?: Record<string, string | string[] | undefined> | URLSearchParams): ParsedF5InboxFilter {
  const read = (key: string): string => {
    if (!raw) return ''
    if (raw instanceof URLSearchParams) return (raw.get(key) ?? '').trim()
    return firstParam(raw[key])
  }

  const rawPlatform = read('platform').toUpperCase()
  const rawKind = read('kind').toUpperCase()
  const rawView = read('view').toUpperCase()

  let platform: F5InboxFilter['platform'] = 'ALL'
  if (rawPlatform !== '' && rawPlatform !== 'ALL') {
    if ((AGGREGATOR_SUPPORTED_PLATFORMS as readonly string[]).includes(rawPlatform)) {
      platform = rawPlatform as AggregatorPlatform
    } else {
      return {
        filter: { platform: 'ALL', kind: 'ALL', view: 'ACTIVE' },
        errorCode: 'unsupported_aggregator_platform',
      }
    }
  }

  let kind: F5InboxFilter['kind'] = 'ALL'
  if (rawKind !== '' && rawKind !== 'ALL') {
    if ((ALLOWED_INTERACTION_KINDS as readonly string[]).includes(rawKind)) {
      kind = rawKind as InteractionKind
    } else {
      return {
        filter: { platform, kind: 'ALL', view: 'ACTIVE' },
        errorCode: 'invalid_interaction_kind',
      }
    }
  }

  let view: InboxViewFilter = 'ACTIVE'
  if (rawView !== '') {
    if ((ALLOWED_INBOX_VIEWS as readonly string[]).includes(rawView)) {
      view = rawView as InboxViewFilter
    } else {
      return {
        filter: { platform, kind, view: 'ACTIVE' },
        errorCode: 'invalid_view_filter',
      }
    }
  }

  return {
    filter: { platform, kind, view },
    errorCode: null,
  }
}

export function isBuyingRfqIntent(bodyText: string): boolean {
  return HIGH_INTENT_EN_RE.test(bodyText) || HIGH_INTENT_ZH_RE.test(bodyText)
}

export function detectBuiltInMaliciousSpam(bodyText: string): string | null {
  if (
    /\b(crypto\s+giveaway|free\s+bitcoin|usdt\s+airdrop|airdrop\s+claim|double\s+your\s+(?:btc|eth|crypto)|forex\s+signals?)\b/i.test(bodyText) ||
    /(免费领币|空投福利)/.test(bodyText)
  ) {
    return 'Built-in spam filter: crypto giveaway or airdrop scam'
  }
  if (
    /\b(seed\s+phrase|verify\s+your\s+wallet|connect\s+metamask|account\s+suspended[\s\S]{0,40}click\s+here)\b/i.test(bodyText) ||
    /(javascript:|data:text\/html)/i.test(bodyText)
  ) {
    return 'Built-in malicious filter: credential phishing or unsafe link'
  }
  if (
    /\b(casino\s+bonus|betting\s+promo|buy\s+followers|cheap\s+followers|seo\s+backlinks\s+cheap)\b/i.test(bodyText) ||
    /(博彩优惠|刷粉加微)/.test(bodyText)
  ) {
    return 'Built-in spam filter: unsolicited promotional bot spam'
  }
  return null
}

const TOPIC_MATCHERS: readonly {
  readonly askEn: RegExp
  readonly askZh: RegExp
  readonly attrKey: RegExp
}[] = [
  {
    askEn: /\b(moqs?|minimum\s+order|min\s+order)\b/i,
    askZh: /(起订|最低订量|最小订单)/,
    attrKey: /(^|_)(moq|min_order|minimum_order)(_|$)/i,
  },
  {
    askEn: /\b(lead[\s-]+times?|delivery\s+times?|production\s+times?|turnaround)\b/i,
    askZh: /(交期|货期|生产周期)/,
    attrKey: /(^|_)(lead_time|delivery_time|delivery_days|production_days|turnaround)(_|$)/i,
  },
  {
    askEn: /\b(warranty|warranties|guarantee)\b/i,
    askZh: /(质保|保修|保质)/,
    attrKey: /(^|_)(warranty|guarantee)(_|$)/i,
  },
  {
    askEn: /\b(iso|ce|ul|rohs|certifications?|certificates?|standards?|compliance)\b/i,
    askZh: /(认证|证书)/,
    attrKey: /(^|_)(cert|certification|certificate|iso|standard|compliance)(_|$)/i,
  },
  {
    askEn: /\b(capacity|factory\s+size|employees?|team\s+size|production\s+lines?)\b/i,
    askZh: /(产能|人数|工厂规模|产线)/,
    attrKey: /(^|_)(capacity|output|employee_count|production_lines|factory_area)(_|$)/i,
  },
  {
    askEn: /\b(samples?)\b/i,
    askZh: /(样品|拿样|寄样)/,
    attrKey: /(^|_)(sample)(_|$)/i,
  },
  {
    askEn: /\b(power|watts?|wattage)\b/i,
    askZh: /(功率|瓦数)/,
    attrKey: /(^|_)(power|watt|wattage)(_|$)/i,
  },
  {
    askEn: /\b(ip\d{2}|ip\s*rating|waterproof|ingress)\b/i,
    askZh: /(防水|防护等级)/,
    attrKey: /(^|_)(ip|ip_rating|ingress|waterproof|protection)(_|$)/i,
  },
  {
    askEn: /\b(lumens?|luminous|efficacy)\b/i,
    askZh: /(光通量|流明|光效)/,
    attrKey: /(^|_)(lumen|luminous|efficacy)(_|$)/i,
  },
  {
    askEn: /\b(voltage|volts?)\b/i,
    askZh: /(电压)/,
    attrKey: /(^|_)(voltage|volt)(_|$)/i,
  },
  {
    askEn: /\b(cct|cri|kelvin|color\s+temp)/i,
    askZh: /(色温|显指)/,
    attrKey: /(^|_)(cct|cri|color_temp|kelvin)(_|$)/i,
  },
]

const GENERIC_FACT_KEY_STOPWORDS = new Set([
  'months',
  'month',
  'years',
  'year',
  'days',
  'hours',
  'count',
  'unit',
  'units',
  'text',
  'value',
  'number',
  'status',
  'rate',
  'type',
])

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function factLabelZh(attributeKey: string): string {
  if (/(^|_)(moq|min_order|minimum_order)(_|$)/i.test(attributeKey)) return '起订量'
  if (/(^|_)(warranty|guarantee)(_|$)/i.test(attributeKey)) return '质保期'
  if (/(^|_)(lead_time|delivery_time|delivery_days|production_days)(_|$)/i.test(attributeKey)) return '交期'
  if (/(^|_)(employee_count)(_|$)/i.test(attributeKey)) return '团队规模'
  if (/(^|_)(production_lines)(_|$)/i.test(attributeKey)) return '产线数量'
  if (/(^|_)(ip|ip_rating|ingress)(_|$)/i.test(attributeKey)) return '防护等级'
  if (/(^|_)(power|watt|wattage)(_|$)/i.test(attributeKey)) return '功率'
  if (/(^|_)(lumen|luminous)(_|$)/i.test(attributeKey)) return '光通量'
  if (/(^|_)(voltage)(_|$)/i.test(attributeKey)) return '电压'
  return factLabel(attributeKey)
}

function formatProductDisplay(prod: ActiveTenantProduct, lang: 'en' | 'zh-CN'): string {
  const code = prod.modelNo || prod.sku
  const firstLocaleTitle = Object.values(prod.titlesByLocale)[0]
  const baseTitle =
    lang === 'zh-CN'
      ? prod.titlesByLocale['zh-CN'] || prod.nameZh || prod.titlesByLocale.en || firstLocaleTitle || code || prod.slug
      : prod.titlesByLocale.en || firstLocaleTitle || code || prod.nameZh
  if (code && !baseTitle.toLowerCase().includes(code.toLowerCase())) {
    return `${baseTitle} [${code}]`
  }
  return baseTitle
}

export function isProductMentionedInMessage(prod: ActiveTenantProduct, bodyText: string): boolean {
  const lower = bodyText.toLowerCase()
  for (const code of [prod.sku, prod.modelNo]) {
    const trimmed = code?.trim()
    if (!trimmed || trimmed.length < 2) continue
    if (CONTAINS_CHINESE_RE.test(trimmed)) {
      if (bodyText.includes(trimmed)) return true
    } else {
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(trimmed)}([^a-z0-9]|$)`, 'i')
      if (re.test(bodyText)) return true
    }
  }
  const names = [prod.nameZh, ...Object.values(prod.titlesByLocale)].map((n) => n?.trim()).filter((n): n is string => Boolean(n && n.length >= 3))
  if (names.some((n) => lower.includes(n.toLowerCase()))) return true
  // buyers write "stainless steel water bottles", not the full catalogue title
  const stem = (text: string): string[] => (text.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((w) => w.replace(/s$/, ''))
  const said = new Set(stem(bodyText))
  return names.some((n) => new Set(stem(n).filter((w) => said.has(w))).size >= 2)
}

async function loadActiveProductsAndConfirmedFacts(
  tx: Tx,
  tenantId: string,
): Promise<{
  readonly activeProductsById: ReadonlyMap<string, ActiveTenantProduct>
  readonly facts: readonly ScopedConfirmedFact[]
}> {
  const [prodRes, factRes] = await Promise.all([
    tx.query<{
      id: string
      sku: string | null
      model_no: string | null
      name_zh: string
      slug: string
      titles_by_locale: Record<string, string> | null
    }>(
      `SELECT p.id::text AS id,
              p.sku,
              p.model_no,
              p.name_zh,
              p.slug,
              COALESCE(
                (SELECT jsonb_object_agg(pc.locale, pc.title)
                   FROM product_copy pc
                  WHERE pc.tenant_id = p.tenant_id AND pc.product_id = p.id),
                '{}'::jsonb
              ) AS titles_by_locale
         FROM product p
        WHERE p.tenant_id = $1::uuid
          AND p.status = 'ACTIVE'
        ORDER BY p.sort_order ASC, p.created_at DESC
        LIMIT 100`,
      [tenantId],
    ),
    tx.query<{
      id: string
      subject_type: string
      subject_id: string | null
      attribute_key: string
      value: unknown
      unit: string | null
      risk_level: string
      own_claim: boolean
      names: Partial<Record<string, string>> | null
      buyer_visible: boolean | null
    }>(
      `SELECT id::text AS id, subject_type, subject_id::text AS subject_id, attribute_key, value, unit, risk_level,
              (SELECT d.names FROM custom_attribute_def d WHERE d.tenant_id = f.tenant_id AND d.key = f.attribute_key) AS names,
              (SELECT d.buyer_visible FROM custom_attribute_def d WHERE d.tenant_id = f.tenant_id AND d.key = f.attribute_key) AS buyer_visible,
              ${OWN_CLAIM_SHOWN_SQL} AS own_claim
         FROM fact f
        WHERE tenant_id = $1::uuid
          AND status = 'CONFIRMED'
          AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
        ORDER BY confirmed_at DESC, id
        LIMIT 200`,
      [tenantId],
    ),
  ])

  const activeProductsById = new Map<string, ActiveTenantProduct>()
  for (const r of prodRes.rows) {
    activeProductsById.set(r.id, {
      id: r.id,
      sku: r.sku,
      modelNo: r.model_no,
      nameZh: r.name_zh,
      slug: r.slug,
      titlesByLocale: r.titles_by_locale ?? {},
    })
  }

  return {
    activeProductsById,
    // a certification staff have not checked, or have refused, is not told to a buyer
    facts: factRes.rows
      .filter((f) => f.own_claim || classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) !== 'certification')
      .filter((f) => !isInternalFact(f.attribute_key, f.names, f.buyer_visible))
      .map((f) => ({
        id: f.id,
        subjectType: f.subject_type,
        subjectId: f.subject_id,
        attributeKey: f.attribute_key,
        value: f.value,
        unit: f.unit,
        names: f.names,
      })),
  }
}

function matchScopedFactsForMessage(
  bodyText: string,
  activeProductsById: ReadonlyMap<string, ActiveTenantProduct>,
  allConfirmedFacts: readonly ScopedConfirmedFact[],
): ScopedConfirmedFact[] {
  const mentionedProductIds = new Set<string>()
  for (const prod of activeProductsById.values()) {
    if (isProductMentionedInMessage(prod, bodyText)) {
      mentionedProductIds.add(prod.id)
    }
  }

  // Strictly keep COMPANY facts + ACTIVE PRODUCT facts (filtered to mentioned ACTIVE products when specified)
  const eligibleFacts = allConfirmedFacts.filter((f) => {
    if (f.subjectType === 'COMPANY') return true
    if (f.subjectType === 'PRODUCT') {
      if (!f.subjectId || !activeProductsById.has(f.subjectId)) return false
      if (mentionedProductIds.size > 0 && !mentionedProductIds.has(f.subjectId)) return false
      return true
    }
    return false
  })

  const matched: ScopedConfirmedFact[] = []
  const seen = new Set<string>()
  const lower = bodyText.toLowerCase()

  for (const topic of TOPIC_MATCHERS) {
    if (!topic.askEn.test(bodyText) && !topic.askZh.test(bodyText)) continue
    for (const f of eligibleFacts) {
      if (!seen.has(f.id) && topic.attrKey.test(f.attributeKey)) {
        seen.add(f.id)
        matched.push(f)
      }
    }
  }

  for (const f of eligibleFacts) {
    if (seen.has(f.id)) continue
    const tokens = f.attributeKey
      .toLowerCase()
      .split('_')
      .filter((tok) => tok.length >= 4 && !GENERIC_FACT_KEY_STOPWORDS.has(tok))
    if (tokens.length === 0) continue
    const hasWord = tokens.some((tok) => new RegExp(`\\b${escapeRegExp(tok)}s?\\b`, 'i').test(lower))
    if (hasWord) {
      seen.add(f.id)
      matched.push(f)
    }
  }

  // If buyer explicitly mentioned an ACTIVE product by SKU/model/title and no specific topic keyword matched, cite up to 2 facts of that product
  if (matched.length === 0 && mentionedProductIds.size > 0) {
    for (const f of eligibleFacts) {
      if (f.subjectType === 'PRODUCT' && f.subjectId && mentionedProductIds.has(f.subjectId)) {
        matched.push(f)
        if (matched.length >= 2) break
      }
    }
  }

  return matched.slice(0, 4)
}

export async function draftContextAwareReply(tx: Tx, tenantId: string, senderDisplayName: string, bodyText: string, highIntent: boolean): Promise<string> {
  const isZh = CONTAINS_CHINESE_RE.test(bodyText)
  const lang: 'en' | 'zh-CN' = isZh ? 'zh-CN' : 'en'
  const { activeProductsById, facts } = await loadActiveProductsAndConfirmedFacts(tx, tenantId)
  const matched = matchScopedFactsForMessage(bodyText, activeProductsById, facts)

  if (matched.length === 0) {
    const asked = [...activeProductsById.values()].filter((prod) => isProductMentionedInMessage(prod, bodyText)).slice(0, 2)
    if (asked.length > 0) {
      const names = asked.map((prod) => formatProductDisplay(prod, lang)).join(isZh ? '、' : ', ')
      return isZh
        ? `您好 ${senderDisplayName}，感谢您关注 ${names}！相关信息我们核实后回复您。请告知您的目标采购数量、具体规格要求及目的港。`
        : `Thank you for your interest in ${names}, ${senderDisplayName}! We will confirm the details you asked about. Could you share your target quantity, required specifications and destination port?`
    }
    if (isZh) {
      return highIntent ? NEUTRAL_CLARIFICATION_HIGH_INTENT_ZH : NEUTRAL_CLARIFICATION_GENERAL_ZH
    }
    return highIntent ? NEUTRAL_CLARIFICATION_HIGH_INTENT_EN : NEUTRAL_CLARIFICATION_GENERAL_EN
  }

  const citations = matched.map((f) => {
    // a field of the merchant's own is told by the name they typed
    const label = f.names ? buyerSpecName(f.attributeKey, f.names, lang) : isZh ? factLabelZh(f.attributeKey) : factLabel(f.attributeKey)
    const val = factText(f)
    if (f.subjectType === 'PRODUCT' && f.subjectId) {
      const prod = activeProductsById.get(f.subjectId)
      if (prod) {
        const prodTitle = formatProductDisplay(prod, lang)
        return isZh ? `${prodTitle}（${label}：${val}）` : `${prodTitle} (${label}: ${val})`
      }
    }
    return isZh ? `${label}：${val}` : `${label}: ${val}`
  })

  if (isZh) {
    return `您好 ${senderDisplayName}，感谢您的留言！根据我司当前产品与企业记录：${citations.join('；')}。欢迎告知您的目标采购数量与目的港，我们的外贸团队将为您进一步跟进。`
  }
  return `Thank you for reaching out, ${senderDisplayName}! Based on our current product and company records: ${citations.join('; ')}. Could you share your target quantity and destination port so our team can assist further?`
}

const COMPANY_EN_RE =
  /(?:[A-Z0-9][\p{L}\p{N}&'’.-]* +(?:(?:&|and|of|de) +)?){0,7}[A-Z0-9][\p{L}\p{N}&'’.-]*,? +(?:Co\.?,? *Ltd|Pty\.? *Ltd|Pte\.? *Ltd|Sdn\.? *Bhd|Ltd|Limited|LLC|LLP|Inc|Corp|Corporation|Company|Co|GmbH|AG|BV|B\.V|SA|S\.A|SRL|S\.r\.l|SAS|AB|Oy|A\/S|ApS|PLC|Group)(?![\p{L}\p{N}])/u
const COMPANY_ZH_RE = /[\u4e00-\u9fffA-Za-z0-9（）()·]{2,40}?(?:有限公司|有限责任公司|股份公司|贸易公司|集团|株式会社)/

/** The company a buyer names in the message, or null. Only a name with a legal or trade suffix counts. */
export function extractBuyerCompany(bodyText: string): string | null {
  const zh = COMPANY_ZH_RE.exec(bodyText)?.[0].replace(/^.*(?:我们是|我是|我司是|来自|这里是|代表)/, '')
  if (zh && !/^(?:贵|你们|我们|我)/.test(zh) && zh.length > 3) return zh
  const en = COMPANY_EN_RE.exec(bodyText)?.[0]
    .replace(/^(?:(?:Hi|Hello|Dear|We|I|At|From|Our|This|My|The)[ ,]+)+/, '')
    .trim()
  return en && /\s/.test(en) ? en.slice(0, 200) : null
}

function hasUncoveredComplexRfqSignals(bodyText: string, ruleKeywordPattern: string): boolean {
  const lowerPattern = ruleKeywordPattern.toLowerCase()
  const enMatches = [...bodyText.matchAll(COMPLEX_RFQ_EN_RE)].map((m) => m[0].toLowerCase())
  const zhMatches = [...bodyText.matchAll(COMPLEX_RFQ_ZH_RE)].map((m) => m[0].toLowerCase())
  const allSignals = [...enMatches, ...zhMatches]
  if (allSignals.length === 0) return false
  return allSignals.some((sig) => !lowerPattern.includes(sig))
}

async function checkAutomationPausedBy(tx: Tx, tenantId: string): Promise<'PLATFORM' | 'TENANT' | null> {
  const res = await tx.query<{ paused_by: 'PLATFORM' | 'TENANT' | null }>(
    `SELECT CASE
       WHEN EXISTS (
              SELECT 1
                FROM platform_automation_switch ps
               WHERE ps.resumed_at IS NULL
                 AND (
                   ps.scope_type = 'ALL'
                   OR (ps.scope_type = 'FEATURE' AND ps.scope_key IN ('social.reply_comment', 'social.post'))
                   OR (ps.scope_type = 'INDUSTRY' AND ps.scope_key = (SELECT t.industry_pack FROM tenant t WHERE t.id = $1::uuid))
                 )
            )
         OR EXISTS (
              SELECT 1
                FROM automation_switch ts
               WHERE ts.tenant_id = $1::uuid
                 AND ts.resumed_at IS NULL
                 AND ts.paused_by_type = 'PLATFORM'
                 AND ts.scope IN ('ALL', 'social.reply_comment', 'social.post')
            )
         THEN 'PLATFORM'
       WHEN EXISTS (
              SELECT 1
                FROM automation_switch ts
               WHERE ts.tenant_id = $1::uuid
                 AND ts.resumed_at IS NULL
                 AND ts.paused_by_type = 'TENANT'
                 AND ts.scope IN ('ALL', 'social.reply_comment', 'social.post')
            )
         THEN 'TENANT'
       ELSE NULL
     END AS paused_by`,
    [tenantId],
  )
  return res.rows[0]?.paused_by ?? null
}

function toIsoOrNull(val: unknown): string | null {
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'string' && val.length > 0) return val
  return null
}

function mapInteractionRow(r: Record<string, unknown>): F5SocialInteractionItem {
  return {
    id: String(r.id),
    platform: String(r.platform) as AggregatorPlatform,
    interactionKind: String(r.interaction_kind) as InteractionKind,
    senderHandle: String(r.sender_handle),
    senderDisplayName: String(r.sender_display_name),
    bodyText: String(r.body_text),
    intentTier: String(r.intent_tier),
    status: String(r.status),
    aiReplyDraft: typeof r.ai_reply_draft === 'string' ? r.ai_reply_draft : null,
    matchedRuleId: typeof r.matched_rule_id === 'string' ? r.matched_rule_id : null,
    convertedInquiryId: typeof r.converted_inquiry_id === 'string' ? r.converted_inquiry_id : null,
    approvedAt: toIsoOrNull(r.approved_at),
    approvedBy: typeof r.approved_by === 'string' ? r.approved_by : null,
    deliveryReceiptRef: typeof r.delivery_receipt_ref === 'string' ? r.delivery_receipt_ref : null,
    deliveredAt: toIsoOrNull(r.delivered_at),
    spamReason: typeof r.spam_reason === 'string' ? r.spam_reason : null,
    autoReplied: r.auto_replied === true,
    dmPolicyNote: typeof r.dm_policy_note === 'string' ? r.dm_policy_note : null,
    receivedAt: toIsoOrNull(r.received_at) ?? new Date(0).toISOString(),
    updatedAt: toIsoOrNull(r.updated_at) ?? new Date(0).toISOString(),
  }
}

export async function canOperateInbox(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(
    `SELECT (app_member_can($1::uuid, 'inquiry.reply', 'write') OR app_member_can($1::uuid, 'content_plan.manage', 'write')) AS allowed`,
    [tenantId],
  )
  return res.rows[0]?.allowed === true
}

async function canManageAutoreplyGrant(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'autopilot.grant', 'write') AS allowed`, [tenantId])
  return res.rows[0]?.allowed === true
}

export async function loadF5InteractionsWorkspace(
  session: AdminSession,
  filter: F5InboxFilter = { platform: 'ALL', kind: 'ALL', view: 'ACTIVE' },
): Promise<F5InteractionsWorkspace> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const viewSql =
      filter.view === 'HIGH_INTENT'
        ? `AND intent_tier = 'HIGH_INTENT' AND status <> 'HIDDEN'`
        : filter.view === 'SPAM'
          ? `AND (status = 'HIDDEN' OR intent_tier = 'SPAM')`
          : filter.view === 'ACTIVE'
            ? `AND status <> 'HIDDEN' AND intent_tier <> 'SPAM'`
            : ''

    const platformParam = filter.platform === 'ALL' ? null : filter.platform
    const kindParam = filter.kind === 'ALL' ? null : filter.kind

    const [rows, summaryRes, rulesRes, grantRes, operateAllowed, grantAllowed, pausedBy] = await Promise.all([
      tx.query<Record<string, unknown>>(
        `SELECT id::text AS id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
                intent_tier, status, ai_reply_draft, matched_rule_id::text AS matched_rule_id,
                converted_inquiry_id::text AS converted_inquiry_id, approved_at, approved_by::text AS approved_by,
                delivery_receipt_ref, delivered_at, spam_reason, auto_replied, dm_policy_note, received_at, updated_at
           FROM social_interaction
          WHERE tenant_id = $1::uuid
            AND ($2::text IS NULL OR platform = $2)
            AND ($3::text IS NULL OR interaction_kind = $3)
            ${viewSql}
          ORDER BY received_at DESC, id DESC
          LIMIT 50`,
        [session.tenantId, platformParam, kindParam],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT
            count(*) FILTER (WHERE status <> 'HIDDEN' AND intent_tier <> 'SPAM')::int AS active_count,
            count(*) FILTER (WHERE intent_tier = 'HIGH_INTENT' AND status <> 'HIDDEN')::int AS high_intent_count,
            count(*) FILTER (WHERE status = 'HIDDEN' OR intent_tier = 'SPAM')::int AS spam_count,
            count(*) FILTER (WHERE converted_inquiry_id IS NOT NULL OR status = 'CONVERTED_INQUIRY')::int AS converted_count
           FROM social_interaction
          WHERE tenant_id = $1::uuid`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT id::text AS id, rule_name, keyword_pattern, action_kind, reply_template, faq_category, daily_cap, enabled
           FROM social_interaction_rule
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 30`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT standing_grant_active, granted_by::text AS granted_by, granted_at
           FROM social_autoreply_grant
          WHERE tenant_id = $1::uuid
          LIMIT 1`,
        [session.tenantId],
      ),
      canOperateInbox(tx, session.tenantId),
      canManageAutoreplyGrant(tx, session.tenantId),
      checkAutomationPausedBy(tx, session.tenantId),
    ])

    const sumRow = summaryRes.rows[0] ?? {}
    const gRow = grantRes.rows[0]

    return {
      outboundDeliveryEnabled: false,
      aggregatorSupportedPlatforms: AGGREGATOR_SUPPORTED_PLATFORMS,
      aggregatorBoundaryNote: AGGREGATOR_BOUNDARY_NOTE,
      canOperateInbox: operateAllowed,
      canManageAutoreplyGrant: grantAllowed,
      automationPausedBy: pausedBy,
      filter,
      summary: {
        activeCount: Number(sumRow.active_count ?? 0),
        highIntentCount: Number(sumRow.high_intent_count ?? 0),
        spamCount: Number(sumRow.spam_count ?? 0),
        convertedCount: Number(sumRow.converted_count ?? 0),
      },
      autoreplyGrant: {
        standingGrantActive: gRow?.standing_grant_active === true,
        grantedBy: typeof gRow?.granted_by === 'string' ? gRow.granted_by : null,
        grantedAt: toIsoOrNull(gRow?.granted_at),
        faqOnly: true,
      },
      items: rows.rows.map(mapInteractionRow),
      rules: rulesRes.rows.map((r) => ({
        id: String(r.id),
        ruleName: String(r.rule_name),
        keywordPattern: String(r.keyword_pattern),
        actionKind: String(r.action_kind) as InteractionRuleAction,
        replyTemplate: typeof r.reply_template === 'string' && r.reply_template.length > 0 ? r.reply_template : null,
        faqCategory: typeof r.faq_category === 'string' && r.faq_category.length > 0 ? r.faq_category : null,
        dailyCap: Number(r.daily_cap ?? 30),
        enabled: Boolean(r.enabled),
      })),
    }
  })
}

export async function executeF5InteractionAction(session: AdminSession, fields: ReadonlyMap<string, string>): Promise<F5MutationResult> {
  const read = (key: string, fallback = ''): string => (fields.get(key) ?? fallback).trim()
  const action = read('action')

  const db = await getDb()
  let failure: { readonly status: number; readonly body: Record<string, unknown> } | null = null
  let okData: Record<string, unknown> = { action }

  const run = async (tx: Tx): Promise<void> => {
    if (action === 'update_autoreply_grant') {
      if (!(await canManageAutoreplyGrant(tx, session.tenantId))) {
        failure = { status: 403, body: { code: 'forbidden_autoreply_grant_role' } }
        return
      }
      const rawVal = read('standingGrantActive').toLowerCase()
      const active = rawVal === 'true' || rawVal === 'on' || rawVal === '1'
      const upserted = await tx.query<{ id: string }>(
        `INSERT INTO social_autoreply_grant (tenant_id, standing_grant_active, granted_by, granted_at, faq_only, updated_at)
         VALUES ($1::uuid, $2, CASE WHEN $2 THEN $3::uuid ELSE NULL END, CASE WHEN $2 THEN now() ELSE NULL END, true, now())
         ON CONFLICT (tenant_id) DO UPDATE
            SET standing_grant_active = EXCLUDED.standing_grant_active,
                granted_by = CASE WHEN EXCLUDED.standing_grant_active THEN $3::uuid ELSE social_autoreply_grant.granted_by END,
                granted_at = CASE WHEN EXCLUDED.standing_grant_active THEN now() ELSE social_autoreply_grant.granted_at END,
                faq_only = true,
                updated_at = now()
         RETURNING id::text AS id`,
        [session.tenantId, active, session.userId],
      )
      const grantId = upserted.rows[0]?.id ?? null
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, $3, 'social_autoreply_grant', $4::uuid, $5::jsonb)`,
        [
          session.tenantId,
          session.userId,
          active ? 'social.autoreply_grant.enable' : 'social.autoreply_grant.revoke',
          grantId,
          JSON.stringify({ standingGrantActive: active, faqOnly: true }),
        ],
      )
      if (!active) await returnUndeliveredFaqReplies(tx, session.tenantId)
      okData = { action, standingGrantActive: active, grantId }
      return
    }

    if (!(await canOperateInbox(tx, session.tenantId))) {
      failure = { status: 403, body: { code: 'forbidden_role' } }
      return
    }

    if (action === 'create_interaction') {
      const platform = read('platform', 'LINKEDIN').toUpperCase()
      const kind = read('interactionKind', 'COMMENT').toUpperCase()
      const sender = read('senderDisplayName')
      const handle = read('senderHandle') || '@buyer-social'
      const bodyText = read('bodyText')
      const rawDmHours = read('dmWindowHours')

      if (!(AGGREGATOR_SUPPORTED_PLATFORMS as readonly string[]).includes(platform)) {
        failure = {
          status: 400,
          body: {
            code: 'unsupported_aggregator_platform',
            supportedPlatforms: AGGREGATOR_SUPPORTED_PLATFORMS,
            message: AGGREGATOR_BOUNDARY_NOTE,
          },
        }
        return
      }
      if (!(ALLOWED_INTERACTION_KINDS as readonly string[]).includes(kind)) {
        failure = { status: 400, body: { code: 'invalid_interaction_kind' } }
        return
      }
      if (platform === 'YOUTUBE' && kind === 'DIRECT_MESSAGE') {
        failure = {
          status: 400,
          body: {
            code: 'youtube_dm_not_supported',
            message: 'YouTube does not support Direct Messages; only public comments are supported on YouTube.',
          },
        }
        return
      }
      if (sender.length < 1 || sender.length > 200) {
        failure = { status: 400, body: { code: 'invalid_sender_name' } }
        return
      }
      if (bodyText.length < 2 || bodyText.length > 5000) {
        failure = { status: 400, body: { code: 'invalid_body_text' } }
        return
      }

      let dmWindowHours = 0
      if (rawDmHours !== '') {
        const parsed = Number(rawDmHours)
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 8760) {
          failure = { status: 400, body: { code: 'invalid_dm_window_hours' } }
          return
        }
        dmWindowHours = parsed
      }

      const builtInSpamReason = detectBuiltInMaliciousSpam(bodyText)
      if (builtInSpamReason) {
        const insSpam = await tx.query<{ id: string }>(
          `INSERT INTO social_interaction (
             tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
             intent_tier, status, ai_reply_draft, matched_rule_id, spam_reason, auto_replied, dm_policy_note
           )
           VALUES ($1::uuid, $2, $3, $4, $5, $6, 'SPAM', 'HIDDEN', NULL, NULL, $7, false, NULL)
           RETURNING id::text AS id`,
          [session.tenantId, platform, kind, handle.slice(0, 120), sender, bodyText, builtInSpamReason],
        )
        okData = { action, interactionId: insSpam.rows[0]?.id ?? null, status: 'HIDDEN', intentTier: 'SPAM' }
        return
      }

      const rulesRes = await tx.query<{
        id: string
        rule_name: string
        keyword_pattern: string
        action_kind: InteractionRuleAction
        reply_template: string | null
      }>(
        `SELECT id::text AS id, rule_name, keyword_pattern, action_kind, reply_template
           FROM social_interaction_rule
          WHERE tenant_id = $1::uuid AND enabled = true
          ORDER BY CASE action_kind
                     WHEN 'HIDE_SPAM' THEN 1
                     WHEN 'FLAG_HIGH_INTENT' THEN 2
                     WHEN 'AUTO_REPLY_FAQ' THEN 3
                     ELSE 4
                   END,
                   created_at DESC
          LIMIT 30`,
        [session.tenantId],
      )

      let matched: {
        readonly id: string
        readonly ruleName: string
        readonly keywordPattern: string
        readonly actionKind: InteractionRuleAction
        readonly replyTemplate: string | null
      } | null = null

      const lowerBody = bodyText.toLowerCase()
      for (const rule of rulesRes.rows) {
        const keywords = rule.keyword_pattern
          .split(/[,，、；\r\n]/)
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k.length > 0)
        if (!keywords.some((kw) => lowerBody.includes(kw))) continue

        const cap = await tx.query<{ daily_cap: number }>(
          'SELECT daily_cap FROM social_interaction_rule WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
          [session.tenantId, rule.id],
        )
        const used = await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n
             FROM social_interaction
            WHERE tenant_id = $1::uuid AND matched_rule_id = $2::uuid
              AND received_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
          [session.tenantId, rule.id],
        )
        if ((used.rows[0]?.n ?? 0) < (cap.rows[0]?.daily_cap ?? 0)) {
          matched = {
            id: rule.id,
            ruleName: rule.rule_name,
            keywordPattern: rule.keyword_pattern,
            actionKind: rule.action_kind,
            replyTemplate: typeof rule.reply_template === 'string' && rule.reply_template.trim() !== '' ? rule.reply_template.trim() : null,
          }
          break
        }
      }

      if (matched?.actionKind === 'HIDE_SPAM') {
        const insRuleSpam = await tx.query<{ id: string }>(
          `INSERT INTO social_interaction (
             tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
             intent_tier, status, ai_reply_draft, matched_rule_id, spam_reason, auto_replied, dm_policy_note
           )
           VALUES ($1::uuid, $2, $3, $4, $5, $6, 'SPAM', 'HIDDEN', NULL, $7::uuid, $8, false, NULL)
           RETURNING id::text AS id`,
          [session.tenantId, platform, kind, handle.slice(0, 120), sender, bodyText, matched.id, `Matched spam filter rule: ${matched.ruleName}`],
        )
        okData = { action, interactionId: insRuleSpam.rows[0]?.id ?? null, status: 'HIDDEN', intentTier: 'SPAM' }
        return
      }

      const highIntent = matched?.actionKind === 'FLAG_HIGH_INTENT' || isBuyingRfqIntent(bodyText)
      const intentTier = highIntent ? 'HIGH_INTENT' : 'QUESTION'

      const isFaqCandidate =
        matched !== null &&
        matched.actionKind === 'AUTO_REPLY_FAQ' &&
        matched.replyTemplate !== null &&
        !hasUncoveredComplexRfqSignals(bodyText, matched.keywordPattern)

      let status: 'DRAFTED' | 'APPROVED' = 'DRAFTED'
      let autoReplied = false
      let dmPolicyNote: string | null = null
      let approvedBy: string | null = null
      let replyDraft: string

      if (isFaqCandidate && matched?.replyTemplate) {
        replyDraft = matched.replyTemplate

        const [grantRes, pausedBy] = await Promise.all([
          tx.query<{ standing_grant_active: boolean; granted_by: string | null }>(
            `SELECT standing_grant_active, granted_by::text AS granted_by
               FROM social_autoreply_grant
              WHERE tenant_id = $1::uuid AND faq_only = true
              LIMIT 1`,
            [session.tenantId],
          ),
          checkAutomationPausedBy(tx, session.tenantId),
        ])
        const grant = grantRes.rows[0]
        const grantActive = grant?.standing_grant_active === true

        if (pausedBy !== null) {
          dmPolicyNote = KILL_SWITCH_PAUSED_NOTE
          status = 'DRAFTED'
          autoReplied = false
        } else if (kind === 'DIRECT_MESSAGE') {
          if (RESTRICTED_DM_PLATFORMS.has(platform)) {
            dmPolicyNote = RESTRICTED_DM_POLICY_NOTE
            status = 'DRAFTED'
            autoReplied = false
          } else if (WINDOW_24H_DM_PLATFORMS.has(platform)) {
            if (dmWindowHours > 24) {
              dmPolicyNote = EXPIRED_DM_WINDOW_NOTE
              status = 'DRAFTED'
              autoReplied = false
            } else if (grantActive) {
              dmPolicyNote = ALLOWED_DM_WINDOW_NOTE
              status = 'APPROVED'
              autoReplied = true
              approvedBy = grant?.granted_by ?? session.userId
            }
          }
        } else if (grantActive) {
          status = 'APPROVED'
          autoReplied = true
          approvedBy = grant?.granted_by ?? session.userId
        }

        // H5-04 / H5-05: nothing is approved without reading what it says
        if (status === 'APPROVED') {
          // a failed read must not lose the buyer's message: go back to the savepoint and keep the reply for a person
          await tx.query('SAVEPOINT reply_check')
          let held: string[]
          try {
            const { claims, links, unsafe } = await findReplyProblems(tx, session.tenantId, replyDraft)
            held = [
              ...(claims.length > 0 ? [HELD_CLAIM_NOTE_PREFIX + claims.join(', ')] : []),
              ...(links.length > 0 ? [HELD_LINK_NOTE_PREFIX + links.join(', ')] : []),
              ...(unsafe.length > 0 ? [HELD_SCHEME_NOTE_PREFIX + unsafe.join(', ')] : []),
            ]
          } catch (error) {
            console.error('automatic reply check failed', error)
            await tx.query('ROLLBACK TO SAVEPOINT reply_check')
            held = [HELD_UNCHECKED_NOTE]
          }
          if (held.length > 0) {
            status = 'DRAFTED'
            autoReplied = false
            approvedBy = null
            dmPolicyNote = held.join('\n')
          }
        }
      } else if (matched?.actionKind === 'DRAFT_REPLY' && matched.replyTemplate) {
        replyDraft = matched.replyTemplate
      } else {
        replyDraft = await draftContextAwareReply(tx, session.tenantId, sender, bodyText, highIntent)
      }

      const ins = await tx.query<{ id: string }>(
        `INSERT INTO social_interaction (
           tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
           intent_tier, status, ai_reply_draft, matched_rule_id,
           approved_at, approved_by, spam_reason, auto_replied, dm_policy_note
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, $6,
           $7, $8, $9, $10::uuid,
           CASE WHEN $8 = 'APPROVED' THEN now() ELSE NULL END,
           $11::uuid,
           NULL, $12, $13
         )
         RETURNING id::text AS id`,
        [
          session.tenantId,
          platform,
          kind,
          handle.slice(0, 120),
          sender,
          bodyText,
          intentTier,
          status,
          replyDraft,
          matched?.id ?? null,
          approvedBy,
          autoReplied,
          dmPolicyNote,
        ],
      )
      okData = { action, interactionId: ins.rows[0]?.id ?? null, status, intentTier, autoReplied }
    } else if (action === 'generate_draft') {
      const interactionId = read('interactionId')
      if (!UUID_RE.test(interactionId)) {
        failure = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }

      const existing = await tx.query<{ sender_display_name: string; body_text: string; status: string; intent_tier: string }>(
        `SELECT sender_display_name, body_text, status, intent_tier
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = existing.rows[0]
      if (!item) {
        failure = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
      if (item.status === 'HIDDEN' || item.intent_tier === 'SPAM') {
        failure = { status: 409, body: { code: 'interaction_hidden_spam' } }
        return
      }

      const highIntent = item.intent_tier === 'HIGH_INTENT' || isBuyingRfqIntent(item.body_text)
      const draft = await draftContextAwareReply(tx, session.tenantId, item.sender_display_name, item.body_text, highIntent)
      await tx.query(
        `UPDATE social_interaction
            SET ai_reply_draft = $3,
                status = CASE WHEN status = 'UNREAD' THEN 'DRAFTED' ELSE status END,
                intent_tier = CASE WHEN intent_tier = 'GENERAL' AND $4::boolean THEN 'HIGH_INTENT' ELSE intent_tier END,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, draft, highIntent],
      )
      okData = { action, interactionId, aiReplyDraft: draft }
    } else if (action === 'approve_reply') {
      const interactionId = read('interactionId')
      const submittedDraft = read('replyDraft')
      if (!UUID_RE.test(interactionId)) {
        failure = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }

      const existing = await tx.query<{ status: string; intent_tier: string; ai_reply_draft: string | null }>(
        `SELECT status, intent_tier, ai_reply_draft
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = existing.rows[0]
      if (!item) {
        failure = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
      if (item.status === 'HIDDEN' || item.intent_tier === 'SPAM') {
        failure = { status: 409, body: { code: 'interaction_hidden_spam' } }
        return
      }

      const finalDraft = (submittedDraft || (item.ai_reply_draft ?? '').trim()).slice(0, 5000)
      if (finalDraft.length < 1) {
        failure = { status: 400, body: { code: 'empty_reply_draft' } }
        return
      }

      await tx.query(
        `UPDATE social_interaction
            SET status = CASE WHEN status = 'CONVERTED_INQUIRY' THEN status ELSE 'APPROVED' END,
                ai_reply_draft = $3,
                approved_at = now(),
                approved_by = $4::uuid,
                auto_replied = false,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, finalDraft, session.userId],
      )
      okData = { action, interactionId, status: 'APPROVED' }
    } else if (action === 'convert_to_inquiry') {
      const interactionId = read('interactionId')
      const rawEmail = read('buyerEmail').toLowerCase()
      if (!UUID_RE.test(interactionId)) {
        failure = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }
      if (rawEmail !== '' && (!EMAIL_RE.test(rawEmail) || rawEmail.length > 320)) {
        failure = { status: 400, body: { code: 'invalid_buyer_email' } }
        return
      }

      const row = await tx.query<{
        sender_display_name: string
        body_text: string
        platform: string
        status: string
        intent_tier: string
        converted_inquiry_id: string | null
      }>(
        `SELECT sender_display_name, body_text, platform, status, intent_tier, converted_inquiry_id::text AS converted_inquiry_id
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = row.rows[0]
      if (!item) {
        failure = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
      if (item.status === 'HIDDEN' || item.intent_tier === 'SPAM') {
        failure = { status: 409, body: { code: 'cannot_convert_spam' } }
        return
      }
      if (item.converted_inquiry_id || item.status === 'CONVERTED_INQUIRY') {
        failure = { status: 409, body: { code: 'already_converted', inquiryId: item.converted_inquiry_id } }
        return
      }

      const contactName = item.sender_display_name.trim().slice(0, 200) || 'Social Lead'
      const companyName = extractBuyerCompany(item.body_text) ?? extractBuyerCompany(item.sender_display_name)
      let contactId: string | null = null
      let companyId: string | null = null
      if (companyName) {
        const company = await tx.query<{ id: string }>(
          `WITH found AS (
             SELECT id FROM company WHERE tenant_id = $1::uuid AND lower(name) = lower($2::text) ORDER BY created_at LIMIT 1
           ), added AS (
             INSERT INTO company (tenant_id, name, source, created_by)
             SELECT $1::uuid, $2::text, 'MANUAL', $3::uuid WHERE NOT EXISTS (SELECT 1 FROM found)
             RETURNING id
           )
           SELECT id::text AS id FROM found UNION ALL SELECT id::text FROM added`,
          [session.tenantId, companyName, session.userId],
        )
        companyId = company.rows[0]?.id ?? null
      }

      if (rawEmail !== '') {
        const contactRes = await tx.query<{ id: string }>(
          `INSERT INTO contact (tenant_id, name, email, source, created_by)
           VALUES ($1::uuid, $2, $3, 'MANUAL', $4::uuid)
           ON CONFLICT (tenant_id, email) DO UPDATE
              SET name = COALESCE(contact.name, EXCLUDED.name),
                  updated_at = now()
           RETURNING id::text AS id`,
          [session.tenantId, contactName, rawEmail, session.userId],
        )
        contactId = contactRes.rows[0]?.id ?? null
      } else {
        const existingNoEmail = await tx.query<{ id: string }>(
          `SELECT id::text AS id
             FROM contact
            WHERE tenant_id = $1::uuid
              AND email IS NULL
              AND lower(btrim(name)) = lower(btrim($2))
            ORDER BY created_at DESC
            LIMIT 1`,
          [session.tenantId, contactName],
        )
        if (existingNoEmail.rows[0]?.id) {
          contactId = existingNoEmail.rows[0].id
        } else {
          const insContact = await tx.query<{ id: string }>(
            `INSERT INTO contact (tenant_id, name, source, created_by)
             VALUES ($1::uuid, $2, 'MANUAL', $3::uuid)
             RETURNING id::text AS id`,
            [session.tenantId, contactName, session.userId],
          )
          contactId = insContact.rows[0]?.id ?? null
        }
      }

      if (companyId && contactId) {
        await tx.query('UPDATE contact SET company_id = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid AND company_id IS NULL', [
          session.tenantId,
          contactId,
          companyId,
        ])
      }

      const inq = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, external_ref, contact_id, assignee_id, buyer_name, buyer_email, subject, message, buyer_company)
         VALUES ($1::uuid, 'MANUAL', $2, $3::uuid, $4::uuid, $5, $6, $7, $8, $9)
         RETURNING id::text AS id`,
        [
          session.tenantId,
          `social_interaction:${interactionId}`,
          contactId,
          session.userId,
          contactName,
          rawEmail || null,
          `[${item.platform}] Social Lead Conversion`.slice(0, 500),
          item.body_text.slice(0, 20000),
          companyName,
        ],
      )
      const inquiryId = inq.rows[0]?.id ?? null

      await tx.query(
        `UPDATE social_interaction
            SET status = 'CONVERTED_INQUIRY',
                converted_inquiry_id = $3::uuid,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, inquiryId],
      )
      okData = { action, interactionId, inquiryId, contactId }
    } else if (action === 'hide_spam') {
      const interactionId = read('interactionId')
      const spamReason = (read('spamReason') || 'Manually flagged and hidden by merchant').slice(0, 500)
      if (!UUID_RE.test(interactionId)) {
        failure = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }

      const existing = await tx.query<{ converted_inquiry_id: string | null; status: string }>(
        `SELECT converted_inquiry_id::text AS converted_inquiry_id, status
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = existing.rows[0]
      if (!item) {
        failure = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
      if (item.converted_inquiry_id || item.status === 'CONVERTED_INQUIRY') {
        failure = { status: 409, body: { code: 'cannot_hide_converted_inquiry' } }
        return
      }

      await tx.query(
        `UPDATE social_interaction
            SET intent_tier = 'SPAM',
                status = 'HIDDEN',
                spam_reason = $3,
                auto_replied = false,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, spamReason],
      )
      okData = { action, interactionId, status: 'HIDDEN' }
    } else if (action === 'restore_interaction') {
      const interactionId = read('interactionId')
      if (!UUID_RE.test(interactionId)) {
        failure = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }

      const existing = await tx.query<{ sender_display_name: string; body_text: string; ai_reply_draft: string | null }>(
        `SELECT sender_display_name, body_text, ai_reply_draft
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = existing.rows[0]
      if (!item) {
        failure = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }

      const highIntent = isBuyingRfqIntent(item.body_text)
      const restoredTier = highIntent ? 'HIGH_INTENT' : 'QUESTION'
      const draft =
        item.ai_reply_draft && item.ai_reply_draft.trim().length > 0
          ? item.ai_reply_draft
          : await draftContextAwareReply(tx, session.tenantId, item.sender_display_name, item.body_text, highIntent)

      await tx.query(
        `UPDATE social_interaction
            SET status = 'DRAFTED',
                intent_tier = $3,
                spam_reason = NULL,
                ai_reply_draft = $4,
                auto_replied = false,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, restoredTier, draft],
      )
      okData = { action, interactionId, status: 'DRAFTED', intentTier: restoredTier }
    } else if (action === 'create_rule') {
      const ruleName = read('ruleName')
      const keywordPattern = read('keywordPattern')
      const actionKind = read('actionKind', 'FLAG_HIGH_INTENT').toUpperCase()
      const replyTemplate = read('replyTemplate')
      const rawFaqCat = read('faqCategory').toUpperCase()
      const rawCap = read('dailyCap', '30')
      const dailyCap = rawCap === '' ? 30 : Number(rawCap)

      if (ruleName.length < 2 || ruleName.length > 120 || keywordPattern.length < 1 || keywordPattern.length > 300) {
        failure = { status: 400, body: { code: 'invalid_rule_input' } }
        return
      }
      if (!(ALLOWED_RULE_ACTIONS as readonly string[]).includes(actionKind)) {
        failure = { status: 400, body: { code: 'invalid_rule_action' } }
        return
      }
      if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 500) {
        failure = { status: 400, body: { code: 'invalid_daily_cap' } }
        return
      }
      if (actionKind === 'AUTO_REPLY_FAQ' && (replyTemplate.length < 2 || replyTemplate.length > 2000)) {
        failure = { status: 400, body: { code: 'reply_template_required' } }
        return
      }
      if (replyTemplate.length > 2000) {
        failure = { status: 400, body: { code: 'invalid_reply_template' } }
        return
      }

      const faqCategory =
        actionKind === 'AUTO_REPLY_FAQ' || (actionKind === 'DRAFT_REPLY' && rawFaqCat !== '')
          ? (ALLOWED_FAQ_CATEGORIES as readonly string[]).includes(rawFaqCat)
            ? rawFaqCat
            : 'GENERAL_FAQ'
          : null

      const insRule = await tx.query<{ id: string }>(
        `INSERT INTO social_interaction_rule (tenant_id, rule_name, keyword_pattern, action_kind, reply_template, faq_category, daily_cap)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
         RETURNING id::text AS id`,
        [session.tenantId, ruleName, keywordPattern, actionKind, replyTemplate.length > 0 ? replyTemplate : null, faqCategory, dailyCap],
      )
      okData = { action, ruleId: insRule.rows[0]?.id ?? null }
    } else if (action === 'toggle_rule') {
      const ruleId = read('ruleId')
      const nextEnabled = read('enabled', 'false') === 'true'
      if (!UUID_RE.test(ruleId)) {
        failure = { status: 400, body: { code: 'invalid_rule_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE social_interaction_rule
            SET enabled = $3
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id::text AS id`,
        [session.tenantId, ruleId, nextEnabled],
      )
      if (updated.rows.length === 0) {
        failure = { status: 404, body: { code: 'rule_not_found' } }
        return
      }
      okData = { action, ruleId, enabled: nextEnabled }
    } else {
      failure = { status: 400, body: { code: 'unknown_interaction_action' } }
    }
  }

  try {
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, run)
  } catch (e) {
    if (e instanceof AppError) {
      return { ok: false, status: e.status, body: { code: e.code, message: e.message } }
    }
    throw e
  }

  if (failure) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = failure
    return { ok: false, status: err.status, body: err.body }
  }
  return { ok: true, data: okData }
}
