import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { getDb } from './db'
import { factLabel, factText, loadUsableFacts, type UsableFact } from './marketing-evidence'
import type { AdminSession } from './session'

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const RESTRICTED_DM_PLATFORMS = new Set<string>(['LINKEDIN', 'TIKTOK', 'YOUTUBE'])
const WINDOW_24H_DM_PLATFORMS = new Set<string>(['FACEBOOK', 'INSTAGRAM', 'X'])

const HIGH_INTENT_EN_RE =
  /\b(prices?|pricing|moqs?|quotes?|quotations?|samples?|catalogs?|catalogues?|fob|cif|exw|ddp|lead[\s-]+times?|datasheets?|ies|rfqs?|bulk\s+orders?|target\s+price|unit\s+price)\b/i
const HIGH_INTENT_ZH_RE = /(询价|询盘|报价|价格|单价|起订量|最小起订|样品|拿样|寄样|目录|画册|产品册|交期|货期|规格书|参数表)/

const COMPLEX_RFQ_EN_RE =
  /\b(prices?|pricing|quotes?|quotations?|fob|cif|custom\s+(?:oem|odm|tooling|mold)|bespoke|formal\s+quotation|unit\s+price|target\s+price|tender)\b/gi
const COMPLEX_RFQ_ZH_RE = /(报价|询价|价格|单价|定制开模|正式报价|招投标)/g

const NEUTRAL_CLARIFICATION_HIGH_INTENT =
  'Thank you for reaching out! Could you share your target quantity, required specifications and destination port so our team can prepare an accurate quotation?'
const NEUTRAL_CLARIFICATION_GENERAL =
  'Thank you for your message! Could you share the specific model or project requirements you have in mind so our team can assist you accurately?'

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
  readonly filter: F5InboxFilter
  readonly summary: F5InboxSummary
  readonly autoreplyGrant: F5AutoreplyGrantState
  readonly items: readonly F5SocialInteractionItem[]
  readonly rules: readonly F5SocialInteractionRuleItem[]
}

export type F5MutationResult = { readonly ok: true } | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> }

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
    askZh: /(起订量|最小起订)/,
    attrKey: /(^|_)(moq|min_order|minimum_order)(_|$)/i,
  },
  {
    askEn: /\b(lead[\s-]+times?|delivery\s+times?|production\s+times?|turnaround)\b/i,
    askZh: /(交期|货期|生产周期)/,
    attrKey: /(^|_)(lead_time|delivery_time|delivery_days|production_days|turnaround)(_|$)/i,
  },
  {
    askEn: /\b(warranty|warranties|guarantee)\b/i,
    askZh: /(质保|保修)/,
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

function matchConfirmedFactsForMessage(bodyText: string, usableFacts: readonly UsableFact[]): UsableFact[] {
  const matched: UsableFact[] = []
  const seen = new Set<string>()
  const lower = bodyText.toLowerCase()

  for (const topic of TOPIC_MATCHERS) {
    if (!topic.askEn.test(bodyText) && !topic.askZh.test(bodyText)) continue
    for (const f of usableFacts) {
      if (!seen.has(f.id) && topic.attrKey.test(f.attributeKey)) {
        seen.add(f.id)
        matched.push(f)
      }
    }
  }

  for (const f of usableFacts) {
    if (seen.has(f.id)) continue
    const tokens = f.attributeKey
      .toLowerCase()
      .split('_')
      .filter((tok) => tok.length >= 4 && !GENERIC_FACT_KEY_STOPWORDS.has(tok))
    if (tokens.length === 0) continue
    const hasWord = tokens.some((tok) => new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'i').test(lower))
    if (hasWord) {
      seen.add(f.id)
      matched.push(f)
    }
  }

  return matched.slice(0, 4)
}

export async function draftContextAwareReply(tx: Tx, tenantId: string, senderDisplayName: string, bodyText: string, highIntent: boolean): Promise<string> {
  const usableFacts = await loadUsableFacts(tx, tenantId, null)
  const matched = matchConfirmedFactsForMessage(bodyText, usableFacts)
  if (matched.length === 0) {
    return highIntent ? NEUTRAL_CLARIFICATION_HIGH_INTENT : NEUTRAL_CLARIFICATION_GENERAL
  }
  const citations = matched.map((f) => `${factLabel(f.attributeKey)}: ${factText(f)}`)
  return `Thank you for reaching out, ${senderDisplayName}! Based on our current product and company records: ${citations.join('; ')}. Could you share your target quantity and destination port so our team can assist further?`
}

function hasUncoveredComplexRfqSignals(bodyText: string, ruleKeywordPattern: string): boolean {
  const lowerPattern = ruleKeywordPattern.toLowerCase()
  const enMatches = [...bodyText.matchAll(COMPLEX_RFQ_EN_RE)].map((m) => m[0].toLowerCase())
  const zhMatches = [...bodyText.matchAll(COMPLEX_RFQ_ZH_RE)].map((m) => m[0].toLowerCase())
  const allSignals = [...enMatches, ...zhMatches]
  if (allSignals.length === 0) return false
  return allSignals.some((sig) => !lowerPattern.includes(sig))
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

    const [rows, summaryRes, rulesRes, grantRes] = await Promise.all([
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
    ])

    const sumRow = summaryRes.rows[0] ?? {}
    const gRow = grantRes.rows[0]

    return {
      outboundDeliveryEnabled: false,
      aggregatorSupportedPlatforms: AGGREGATOR_SUPPORTED_PLATFORMS,
      aggregatorBoundaryNote: AGGREGATOR_BOUNDARY_NOTE,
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

async function canOperateInbox(tx: Tx, tenantId: string): Promise<boolean> {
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

export async function executeF5InteractionAction(session: AdminSession, fields: ReadonlyMap<string, string>): Promise<F5MutationResult> {
  const read = (key: string, fallback = ''): string => (fields.get(key) ?? fallback).trim()
  const action = read('action')

  const db = await getDb()
  let failure: { readonly status: number; readonly body: Record<string, unknown> } | null = null

  const run = async (tx: Tx): Promise<void> => {
    if (action === 'update_autoreply_grant') {
      if (!(await canManageAutoreplyGrant(tx, session.tenantId))) {
        failure = { status: 403, body: { code: 'forbidden_autoreply_grant_role' } }
        return
      }
      const rawVal = read('standingGrantActive').toLowerCase()
      const active = rawVal === 'true' || rawVal === 'on' || rawVal === '1'
      await tx.query(
        `INSERT INTO social_autoreply_grant (tenant_id, standing_grant_active, granted_by, granted_at, faq_only, updated_at)
           VALUES ($1::uuid, $2, CASE WHEN $2 THEN $3::uuid ELSE NULL END, CASE WHEN $2 THEN now() ELSE NULL END, true, now())
           ON CONFLICT (tenant_id) DO UPDATE
              SET standing_grant_active = EXCLUDED.standing_grant_active,
                  granted_by = CASE WHEN EXCLUDED.standing_grant_active THEN $3::uuid ELSE social_autoreply_grant.granted_by END,
                  granted_at = CASE WHEN EXCLUDED.standing_grant_active THEN now() ELSE social_autoreply_grant.granted_at END,
                  faq_only = true,
                  updated_at = now()`,
        [session.tenantId, active, session.userId],
      )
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

      // 1. F5-04 built-in malicious/phishing/scam filter
      const builtInSpamReason = detectBuiltInMaliciousSpam(bodyText)
      if (builtInSpamReason) {
        await tx.query(
          `INSERT INTO social_interaction (
               tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
               intent_tier, status, ai_reply_draft, matched_rule_id, spam_reason, auto_replied, dm_policy_note
             )
             VALUES ($1::uuid, $2, $3, $4, $5, $6, 'SPAM', 'HIDDEN', NULL, NULL, $7, false, NULL)`,
          [session.tenantId, platform, kind, handle.slice(0, 120), sender, bodyText, builtInSpamReason],
        )
        return
      }

      // 2. Match tenant rules ordered by HIDE_SPAM -> FLAG_HIGH_INTENT -> AUTO_REPLY_FAQ -> DRAFT_REPLY under daily_cap lock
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
          .split(',')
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
        await tx.query(
          `INSERT INTO social_interaction (
               tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
               intent_tier, status, ai_reply_draft, matched_rule_id, spam_reason, auto_replied, dm_policy_note
             )
             VALUES ($1::uuid, $2, $3, $4, $5, $6, 'SPAM', 'HIDDEN', NULL, $7::uuid, $8, false, NULL)`,
          [session.tenantId, platform, kind, handle.slice(0, 120), sender, bodyText, matched.id, `Matched spam filter rule: ${matched.ruleName}`],
        )
        return
      }

      const highIntent = matched?.actionKind === 'FLAG_HIGH_INTENT' || isBuyingRfqIntent(bodyText)
      const intentTier = highIntent ? 'HIGH_INTENT' : 'QUESTION'

      // 3. F5-05 FAQ-only auto-reply evaluation + standing authorization + per-platform DM automation restrictions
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

        const grantRes = await tx.query<{ standing_grant_active: boolean; granted_by: string | null }>(
          `SELECT standing_grant_active, granted_by::text AS granted_by
               FROM social_autoreply_grant
              WHERE tenant_id = $1::uuid AND faq_only = true
              LIMIT 1`,
          [session.tenantId],
        )
        const grant = grantRes.rows[0]
        const grantActive = grant?.standing_grant_active === true

        if (kind === 'DIRECT_MESSAGE') {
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
      } else if (matched?.actionKind === 'DRAFT_REPLY' && matched.replyTemplate) {
        replyDraft = matched.replyTemplate
      } else {
        replyDraft = await draftContextAwareReply(tx, session.tenantId, sender, bodyText, highIntent)
      }

      await tx.query(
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
           )`,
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

      const inq = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, external_ref, buyer_name, buyer_email, subject, message)
           VALUES ($1::uuid, 'MANUAL', $2, $3, $4, $5, $6)
           RETURNING id::text AS id`,
        [
          session.tenantId,
          `social_interaction:${interactionId}`,
          item.sender_display_name.slice(0, 200),
          rawEmail || null,
          `[${item.platform}] Social Lead Conversion`.slice(0, 500),
          item.body_text.slice(0, 20000),
        ],
      )

      await tx.query(
        `UPDATE social_interaction
              SET status = 'CONVERTED_INQUIRY',
                  converted_inquiry_id = $3::uuid,
                  updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, inq.rows[0]?.id ?? null],
      )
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

      await tx.query(
        `INSERT INTO social_interaction_rule (tenant_id, rule_name, keyword_pattern, action_kind, reply_template, faq_category, daily_cap)
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
        [session.tenantId, ruleName, keywordPattern, actionKind, replyTemplate.length > 0 ? replyTemplate : null, faqCategory, dailyCap],
      )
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
  return { ok: true }
}
