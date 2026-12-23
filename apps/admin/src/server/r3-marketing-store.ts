import { getDb } from './db'
import type { AdminSession } from './session'

export interface SocialInteractionItem {
  readonly id: string
  readonly platform: string
  readonly interactionKind: string
  readonly senderHandle: string
  readonly senderDisplayName: string
  readonly bodyText: string
  readonly intentTier: string
  readonly status: string
  readonly aiReplyDraft: string | null
  readonly convertedInquiryId: string | null
  readonly approvedAt: string | null
  readonly deliveryReceiptRef: string | null
  readonly receivedAt: string
}

export interface SocialInteractionRuleItem {
  readonly id: string
  readonly ruleName: string
  readonly keywordPattern: string
  readonly actionKind: string
  readonly dailyCap: number
  readonly enabled: boolean
}

export interface ContentHubArticleItem {
  readonly id: string
  readonly contentKind: string
  readonly slug: string
  readonly locale: string
  readonly title: string
  readonly summary: string
  readonly gatedDownload: boolean
  readonly factVerified: boolean
  readonly leadCaptureCount: number
  readonly status: string
  readonly publishedAt: string | null
  readonly updatedAt: string
}

export interface MarketingCampaignItem {
  readonly id: string
  readonly campaignName: string
  readonly channel: string
  readonly campaignType: string
  readonly objective: string
  readonly landingSlug: string
  readonly headline: string
  readonly offerCta: string
  readonly utmSource: string
  readonly utmMedium: string
  readonly utmCampaign: string
  readonly budgetMinor: number
  readonly spendMinor: number
  readonly currency: string
  readonly visitsCount: number
  readonly inquiriesCount: number
  readonly quotedValueMinor: number
  readonly status: string
  readonly startDate: string | null
  readonly endDate: string | null
}

export async function loadF5InteractionsWorkspace(session: AdminSession): Promise<{
  readonly items: readonly SocialInteractionItem[]
  readonly rules: readonly SocialInteractionRuleItem[]
}> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const rows = await tx.query<Record<string, unknown>>(
        `SELECT id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
                intent_tier, status, ai_reply_draft, converted_inquiry_id, approved_at, delivery_receipt_ref, received_at
         FROM social_interaction
         WHERE tenant_id = $1::uuid
         ORDER BY received_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      const rules = await tx.query<Record<string, unknown>>(
        `SELECT id, rule_name, keyword_pattern, action_kind, daily_cap, enabled
         FROM social_interaction_rule
         WHERE tenant_id = $1::uuid
         ORDER BY created_at DESC
         LIMIT 25`,
        [session.tenantId],
      )
      return {
        items: rows.rows.map((r) => ({
          id: String(r.id),
          platform: String(r.platform),
          interactionKind: String(r.interaction_kind),
          senderHandle: String(r.sender_handle),
          senderDisplayName: String(r.sender_display_name),
          bodyText: String(r.body_text),
          intentTier: String(r.intent_tier),
          status: String(r.status),
          aiReplyDraft: typeof r.ai_reply_draft === 'string' ? r.ai_reply_draft : null,
          convertedInquiryId: typeof r.converted_inquiry_id === 'string' ? r.converted_inquiry_id : null,
          approvedAt: r.approved_at instanceof Date ? r.approved_at.toISOString() : typeof r.approved_at === 'string' ? r.approved_at : null,
          deliveryReceiptRef: typeof r.delivery_receipt_ref === 'string' ? r.delivery_receipt_ref : null,
          receivedAt: r.received_at instanceof Date ? r.received_at.toISOString() : String(r.received_at),
        })),
        rules: rules.rows.map((r) => ({
          id: String(r.id),
          ruleName: String(r.rule_name),
          keywordPattern: String(r.keyword_pattern),
          actionKind: String(r.action_kind),
          dailyCap: Number(r.daily_cap ?? 30),
          enabled: Boolean(r.enabled),
        })),
      }
    })
  } catch {
    return { items: [], rules: [] }
  }
}

export async function loadF6ContentHubWorkspace(session: AdminSession): Promise<readonly ContentHubArticleItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, content_kind, slug, locale, title, summary, gated_download, fact_verified, lead_capture_count, status, published_at, updated_at
         FROM content_hub_article
         WHERE tenant_id = $1::uuid
         ORDER BY updated_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      return res.rows.map((r) => ({
        id: String(r.id),
        contentKind: String(r.content_kind),
        slug: String(r.slug),
        locale: String(r.locale),
        title: String(r.title),
        summary: String(r.summary),
        gatedDownload: Boolean(r.gated_download),
        factVerified: Boolean(r.fact_verified),
        leadCaptureCount: Number(r.lead_capture_count ?? 0),
        status: String(r.status),
        publishedAt: r.published_at instanceof Date ? r.published_at.toISOString() : typeof r.published_at === 'string' ? r.published_at : null,
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }))
    })
  } catch {
    return []
  }
}

export async function loadF8CampaignsWorkspace(session: AdminSession): Promise<readonly MarketingCampaignItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, campaign_name, channel, campaign_type, objective, landing_slug, headline, offer_cta, utm_source, utm_medium, utm_campaign,
                budget_minor, spend_minor, currency, visits_count, inquiries_count, quoted_value_minor, status,
                start_date::text AS start_date, end_date::text AS end_date
         FROM marketing_campaign
         WHERE tenant_id = $1::uuid
         ORDER BY created_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      return res.rows.map((r) => ({
        id: String(r.id),
        campaignName: String(r.campaign_name),
        channel: String(r.channel),
        campaignType: String(r.campaign_type ?? 'PAID_SEARCH'),
        objective: String(r.objective ?? 'RFQ_LEAD_GEN'),
        landingSlug: String(r.landing_slug),
        headline: String(r.headline),
        offerCta: String(r.offer_cta),
        utmSource: String(r.utm_source),
        utmMedium: String(r.utm_medium),
        utmCampaign: String(r.utm_campaign),
        budgetMinor: Number(r.budget_minor ?? 0),
        spendMinor: Number(r.spend_minor ?? 0),
        currency: String(r.currency ?? 'USD'),
        visitsCount: Number(r.visits_count ?? 0),
        inquiriesCount: Number(r.inquiries_count ?? 0),
        quotedValueMinor: Number(r.quoted_value_minor ?? 0),
        status: String(r.status),
        startDate: r.start_date ? String(r.start_date).slice(0, 10) : null,
        endDate: r.end_date ? String(r.end_date).slice(0, 10) : null,
      }))
    })
  } catch {
    return []
  }
}
