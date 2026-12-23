import { getDb } from './db'
import { factLabel, factText, loadUsableFacts } from './marketing-evidence'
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
  readonly sitePageId: string | null
  /** 页面已在当前线上版本里，可以标为已发布 */
  readonly inLiveRelease: boolean
  readonly leadCaptureCount: number
  readonly status: string
  readonly publishedAt: string | null
  readonly updatedAt: string
}

export interface CitableFact {
  readonly id: string
  readonly label: string
  readonly text: string
}

export interface MarketingCampaignItem {
  readonly id: string
  readonly campaignName: string
  readonly channel: string
  readonly campaignType: string | null
  readonly objective: string | null
  readonly landingSlug: string
  readonly headline: string
  readonly offerCta: string
  readonly utmSource: string
  readonly utmMedium: string
  readonly utmCampaign: string
  readonly budgetMinor: number
  readonly currency: string
  /** null：本站还没有任何访问统计，访问数未知 */
  readonly visitsCount: number | null
  readonly inquiriesCount: number
  readonly wonDealsCount: number
  readonly status: string
  readonly landingPageId: string | null
  readonly landingLocale: string | null
  readonly landingInLiveRelease: boolean
  readonly startDate: string | null
  readonly endDate: string | null
}

const LIVE_PAGE_IDS = `SELECT p.entry ->> 'id'
              FROM site s
              JOIN site_release r ON r.tenant_id = s.tenant_id AND r.site_id = s.id AND r.id = s.current_release_id AND r.status = 'LIVE'
              JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
             CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS p(entry)
             WHERE s.tenant_id = $1::uuid`

// F8-03 效果汇总直接从访问事件、询盘和商机按落地页路径归因（路径可带一段语言前缀），不维护会漂移的计数列。
export const CAMPAIGN_ROWS_SQL = `
  WITH live_pages(id) AS (${LIVE_PAGE_IDS}),
  leads AS (
    SELECT i.id, split_part(split_part(regexp_replace(i.landing_url, '^https?://[^/]+', ''), '?', 1), '#', 1) AS path
      FROM inquiry i
     WHERE i.tenant_id = $1::uuid AND i.landing_url LIKE '%/lp/%' AND NOT i.is_test AND i.status <> 'SPAM'
  ),
  views AS (
    SELECT e.page_path AS path FROM analytics_event e
     WHERE e.tenant_id = $1::uuid AND e.event_type = 'PAGE_VIEW' AND e.page_path LIKE '%/lp/%'
  ),
  measured(ok) AS (SELECT EXISTS (SELECT 1 FROM analytics_event e WHERE e.tenant_id = $1::uuid AND e.event_type = 'PAGE_VIEW'))
  SELECT c.id, c.campaign_name, c.channel, c.campaign_type, c.objective, c.landing_slug, c.headline, c.offer_cta,
         c.utm_source, c.utm_medium, c.utm_campaign, c.budget_minor::text AS budget_minor, c.currency, c.status,
         c.start_date::text AS start_date, c.end_date::text AS end_date, c.landing_page_id, c.activated_release_id,
         (SELECT l FROM page p, jsonb_object_keys(p.draft_data->'locales') l WHERE p.tenant_id = c.tenant_id AND p.id = c.landing_page_id LIMIT 1) AS landing_locale,
         c.landing_page_id::text IN (SELECT id FROM live_pages) AS landing_in_live_release,
         CASE WHEN (SELECT ok FROM measured) THEN (SELECT count(*)::int FROM views v WHERE v.path ~ lp.pattern) END AS visits_count,
         (SELECT count(*)::int FROM leads l WHERE l.path ~ lp.pattern) AS inquiries_count,
         (SELECT count(*)::int FROM deal d JOIN leads l ON l.id = d.inquiry_id
           WHERE d.tenant_id = $1::uuid AND d.stage = 'WON' AND l.path ~ lp.pattern) AS won_deals_count
    FROM marketing_campaign c
   CROSS JOIN LATERAL (SELECT '^(/[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?)?/lp/' || c.landing_slug || '/?$' AS pattern) lp
   WHERE c.tenant_id = $1::uuid
   ORDER BY c.created_at DESC
   LIMIT 50`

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

export async function loadF6ContentHubWorkspace(session: AdminSession): Promise<{
  readonly articles: readonly ContentHubArticleItem[]
  readonly facts: readonly CitableFact[]
}> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, content_kind, slug, locale, title, summary, gated_download, fact_verified, lead_capture_count, status, published_at, updated_at,
                site_page_id::text AS site_page_id, site_page_id::text IN (${LIVE_PAGE_IDS}) AS in_live_release
         FROM content_hub_article
         WHERE tenant_id = $1::uuid
         ORDER BY updated_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      const facts = await loadUsableFacts(tx, session.tenantId, null)
      const articles = res.rows.map((r) => ({
        id: String(r.id),
        contentKind: String(r.content_kind),
        slug: String(r.slug),
        locale: String(r.locale),
        title: String(r.title),
        summary: String(r.summary),
        gatedDownload: Boolean(r.gated_download),
        factVerified: Boolean(r.fact_verified),
        sitePageId: typeof r.site_page_id === 'string' ? r.site_page_id : null,
        inLiveRelease: r.in_live_release === true,
        leadCaptureCount: Number(r.lead_capture_count ?? 0),
        status: String(r.status),
        publishedAt: r.published_at instanceof Date ? r.published_at.toISOString() : typeof r.published_at === 'string' ? r.published_at : null,
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }))
      return { articles, facts: facts.map((f) => ({ id: f.id, label: factLabel(f.attributeKey), text: factText(f) })) }
    })
  } catch {
    return { articles: [], facts: [] }
  }
}

export async function loadF8CampaignsWorkspace(session: AdminSession): Promise<readonly MarketingCampaignItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(CAMPAIGN_ROWS_SQL, [session.tenantId])
      return res.rows.map((r) => ({
        id: String(r.id),
        campaignName: String(r.campaign_name),
        channel: String(r.channel),
        campaignType: typeof r.campaign_type === 'string' ? r.campaign_type : null,
        objective: typeof r.objective === 'string' ? r.objective : null,
        landingSlug: String(r.landing_slug),
        headline: String(r.headline),
        offerCta: String(r.offer_cta),
        utmSource: String(r.utm_source),
        utmMedium: String(r.utm_medium),
        utmCampaign: String(r.utm_campaign),
        budgetMinor: Number(r.budget_minor ?? 0),
        currency: String(r.currency ?? 'USD'),
        visitsCount: typeof r.visits_count === 'number' ? r.visits_count : null,
        inquiriesCount: Number(r.inquiries_count),
        wonDealsCount: Number(r.won_deals_count),
        landingPageId: typeof r.landing_page_id === 'string' ? r.landing_page_id : null,
        landingLocale: typeof r.landing_locale === 'string' ? r.landing_locale : null,
        landingInLiveRelease: r.landing_in_live_release === true,
        status: String(r.status),
        startDate: r.start_date ? String(r.start_date).slice(0, 10) : null,
        endDate: r.end_date ? String(r.end_date).slice(0, 10) : null,
      }))
    })
  } catch {
    return []
  }
}
