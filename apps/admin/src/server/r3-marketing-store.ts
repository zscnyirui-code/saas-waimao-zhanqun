import type { SiteLocale } from '@platform/core'
import { articleCertificationChecks } from './certification-claims'
import { getDb } from './db'
import {
  buildArticleStorefrontPath,
  buildArticleStorefrontUrl,
  buildCampaignTrackingUrl,
  type CampaignSocialPostItem,
  type CampaignTemplateKey,
  factLabel,
  factText,
  type IndustryKbEntry,
  kbCitationLine,
  listIndustryKnowledgeBase,
  loadUsableFacts,
  readTenantIndustryPack,
  readTenantStorefrontInfo,
} from './marketing-evidence'
import { displayFactValue } from './pages'
import type { AdminSession } from './session'
import { knownSpecName } from './spec-names'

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

export interface CitedArticleFactItem {
  readonly factId: string
  readonly label: string
  readonly text: string
}

export interface CitedArticleKbItem {
  readonly kbEntryId: string
  readonly standardCode: string
  readonly sourceOrg: string
  readonly sourceTitle: string
  readonly claimSnapshot: string
  readonly citationLine: string
}

export interface RepurposedSocialPostItem {
  readonly id: string
  readonly platform: string
  readonly postCopy: string
  readonly status: string
}

export interface ContentHubArticleItem {
  readonly id: string
  readonly contentKind: string
  readonly slug: string
  readonly locale: string
  readonly publicPath: string
  readonly publicUrl: string
  readonly title: string
  readonly summary: string
  /** 正文；与摘要相同时为空 */
  readonly bodyMarkdown: string
  readonly gatedDownload: boolean
  readonly factVerified: boolean
  readonly sitePageId: string | null
  /** 页面已在当前线上版本里，可以标为已发布 */
  readonly inLiveRelease: boolean
  /** Buyers can open it now: its page, or its address after the page was deleted, is in the live release. */
  readonly onSite: boolean
  /** certifications it names or cites with no checked certificate: the next publish leaves it off the site */
  readonly needsCertificate?: readonly string[]
  /** marks it mentions without claiming them: it stays on the site, the merchant is told */
  readonly certificateMentions?: readonly string[]
  readonly leadCaptureCount: number
  readonly status: string
  readonly publishedAt: string | null
  readonly updatedAt: string
  readonly uniquenessSimilarity: number | null
  readonly publishTrigger: string
  readonly autoPublishBlockedReason: string | null
  readonly citedFacts: readonly CitedArticleFactItem[]
  readonly citedKbEntries: readonly CitedArticleKbItem[]
  readonly socialPosts: readonly RepurposedSocialPostItem[]
}

export interface CitableFact {
  readonly id: string
  readonly label: string
  readonly text: string
}

export interface ContentHubPolicyItem {
  readonly publishMode: 'ONE_CLICK_CONFIRM' | 'FULL_AUTO'
  readonly monthlyCap: number
  readonly standingGrantActive: boolean
  readonly publishedThisMonthCount: number
  readonly manuallyConfirmedCount: number
  readonly fullAutoReady: boolean
}

export interface MarketingCampaignItem {
  readonly id: string
  readonly campaignName: string
  readonly channel: string
  readonly campaignType: string | null
  readonly objective: string | null
  readonly targetInquiries: number
  readonly templateKey: CampaignTemplateKey
  readonly trackingUrl: string
  readonly socialBundle: readonly CampaignSocialPostItem[]
  readonly landingSlug: string
  readonly headline: string
  readonly offerCta: string
  readonly utmSource: string
  readonly utmMedium: string
  readonly utmCampaign: string
  readonly budgetMinor: number
  readonly currency: string
  /** null：尚无站点与访问统计；已有站点或统计后默认从 0 计起 */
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

// F8-03 效果汇总直接从访问事件、询盘和商机按落地页路径（/lp/<landing_slug>）或 utm_campaign 参数归因，不维护会漂移的计数列。
export const CAMPAIGN_ROWS_SQL = `
  WITH live_pages(id) AS (${LIVE_PAGE_IDS}),
  leads AS (
    SELECT i.id,
           split_part(split_part(regexp_replace(COALESCE(i.landing_url, ''), '^https?://[^/]+', ''), '?', 1), '#', 1) AS path,
           COALESCE(
             NULLIF(lower(replace((regexp_match(split_part(split_part(COALESCE(i.landing_url, ''), '#', 1), '?', 2), '(?:^|&)utm_campaign=([^&]+)'))[1], '%20', ' ')), ''),
             NULLIF(lower(btrim(i.utm ->> 'campaign')), '')
           ) AS utm_campaign
      FROM inquiry i
     WHERE i.tenant_id = $1::uuid
       AND (i.landing_url LIKE '%/lp/%' OR i.landing_url LIKE '%utm_campaign=%' OR (i.utm ? 'campaign'))
       AND NOT i.is_test
       AND i.status <> 'SPAM'
  ),
  views AS (
    SELECT e.page_path AS path,
           NULLIF(lower(btrim(e.utm ->> 'campaign')), '') AS utm_campaign
      FROM analytics_event e
     WHERE e.tenant_id = $1::uuid
       AND e.event_type = 'PAGE_VIEW'
       AND (e.page_path LIKE '%/lp/%' OR (e.utm ? 'campaign'))
  ),
  measured(ok) AS (
    SELECT EXISTS (SELECT 1 FROM analytics_event e WHERE e.tenant_id = $1::uuid AND e.event_type = 'PAGE_VIEW')
        OR EXISTS (SELECT 1 FROM site s WHERE s.tenant_id = $1::uuid)
  ),
  -- 落地页上的访问和询盘只归那个落地页的活动；utm_campaign 只认其他页面，多个活动同名时不互相串数
  landing(pattern) AS (
    SELECT '^(/[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?)?/lp/' || landing_slug || '/?$'
      FROM marketing_campaign WHERE tenant_id = $1::uuid
  )
  SELECT c.id, c.campaign_name, c.channel, c.campaign_type, c.objective, c.landing_slug, c.headline, c.offer_cta,
         c.utm_source, c.utm_medium, c.utm_campaign, c.budget_minor::text AS budget_minor, c.currency, c.status,
         c.target_inquiries, c.template_key, c.social_bundle,
         c.start_date::text AS start_date, c.end_date::text AS end_date, c.landing_page_id, c.activated_release_id,
         (SELECT l FROM page p, jsonb_object_keys(p.draft_data->'locales') l WHERE p.tenant_id = c.tenant_id AND p.id = c.landing_page_id LIMIT 1) AS landing_locale,
         c.landing_page_id::text IN (SELECT id FROM live_pages) AS landing_in_live_release,
         CASE WHEN (SELECT ok FROM measured)
              THEN (SELECT count(*)::int FROM views v WHERE v.path ~ lp.pattern OR (v.utm_campaign = lower(c.utm_campaign) AND NOT EXISTS (SELECT 1 FROM landing o WHERE v.path ~ o.pattern)))
         END AS visits_count,
         (SELECT count(*)::int FROM leads l
           WHERE l.path ~ lp.pattern OR (l.utm_campaign = lower(c.utm_campaign) AND NOT EXISTS (SELECT 1 FROM landing o WHERE l.path ~ o.pattern))) AS inquiries_count,
         (SELECT count(*)::int FROM deal d JOIN leads l ON l.id = d.inquiry_id
           WHERE d.tenant_id = $1::uuid AND d.stage = 'WON'
             AND (l.path ~ lp.pattern OR (l.utm_campaign = lower(c.utm_campaign) AND NOT EXISTS (SELECT 1 FROM landing o WHERE l.path ~ o.pattern)))) AS won_deals_count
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

const DEFAULT_POLICY: ContentHubPolicyItem = {
  publishMode: 'ONE_CLICK_CONFIRM',
  monthlyCap: 4,
  standingGrantActive: false,
  publishedThisMonthCount: 0,
  manuallyConfirmedCount: 0,
  fullAutoReady: false,
}

function normalizeRepurposedPostCopy(rawCopy: string, siteBaseUrl: string, defaultLocale: string): string {
  const cleanBase = siteBaseUrl.replace(/\/+$/, '')
  // 将历史相对链接（如 /en/resources/<slug>?... 或 /resources/<slug>?...）升级为对齐 localizedRoute 的完整买家站点 URL
  return rawCopy.replace(
    /(^|[\s：:])(\/(?:([A-Za-z]{2}(?:-[A-Za-z0-9]+)?)\/)?resources\/[a-z0-9-]+(?:\?[^\s]*)?)/g,
    (_m, prefix: string, fullRel: string, locPrefix?: string) => {
      const stripped = locPrefix && locPrefix === defaultLocale ? fullRel.replace(`/${locPrefix}/resources/`, '/resources/') : fullRel
      return `${prefix}${cleanBase}${stripped}`
    },
  )
}

export async function loadF6ContentHubWorkspace(
  session: AdminSession,
  locale = 'en',
): Promise<{
  readonly articles: readonly ContentHubArticleItem[]
  readonly facts: readonly CitableFact[]
  readonly kbCatalog: readonly IndustryKbEntry[]
  readonly policy: ContentHubPolicyItem
  readonly siteBaseUrl: string
  readonly siteDefaultLocale: SiteLocale
  readonly enabledContentLocales: readonly ('en' | 'zh-CN')[]
}> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const [res, facts, industryPack, storefront, policyRes, countsRes, citedFactsRes, citedKbRes, socialPostsRes] = await Promise.all([
        tx.query<Record<string, unknown>>(
          `SELECT id, content_kind, slug, locale, title, summary, body_markdown, gated_download, fact_verified, lead_capture_count, status, published_at, updated_at,
                  uniqueness_similarity, publish_trigger, auto_publish_blocked_reason,
                  site_page_id::text AS site_page_id, site_page_id::text IN (${LIVE_PAGE_IDS}) AS in_live_release,
                  '/resources/' || slug IN (${LIVE_PAGE_IDS.replace("->> 'id'", "->> 'route'")}) AS route_in_live_release
             FROM content_hub_article
            WHERE tenant_id = $1::uuid
            ORDER BY updated_at DESC
            LIMIT 50`,
          [session.tenantId],
        ),
        loadUsableFacts(tx, session.tenantId, null),
        readTenantIndustryPack(tx, session.tenantId),
        readTenantStorefrontInfo(tx, session.tenantId),
        tx.query<{ publish_mode: string; monthly_cap: number; standing_grant_active: boolean }>(
          'SELECT publish_mode, monthly_cap, standing_grant_active FROM content_hub_policy WHERE tenant_id = $1::uuid LIMIT 1',
          [session.tenantId],
        ),
        tx.query<{ month_published: number; manually_confirmed: number }>(
          `SELECT
             count(*) FILTER (
               WHERE status = 'PUBLISHED'
                 AND published_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
             )::int AS month_published,
             count(*) FILTER (
               WHERE status = 'PUBLISHED'
                 AND publish_trigger = 'MANUAL_CONFIRM'
             )::int AS manually_confirmed
           FROM content_hub_article
           WHERE tenant_id = $1::uuid`,
          [session.tenantId],
        ),
        tx.query<{ article_id: string; fact_id: string; attribute_key: string; value_snapshot: unknown; unit: string | null }>(
          `SELECT article_id::text AS article_id, fact_id::text AS fact_id, attribute_key, value_snapshot, unit
             FROM content_article_fact
            WHERE tenant_id = $1::uuid
            ORDER BY attribute_key, fact_id`,
          [session.tenantId],
        ),
        tx.query<{
          article_id: string
          kb_entry_id: string
          standard_code: string
          source_org: string
          source_title: string
          claim_snapshot: string
        }>(
          `SELECT article_id::text AS article_id, kb_entry_id, standard_code, source_org, source_title, claim_snapshot
             FROM content_article_kb_citation
            WHERE tenant_id = $1::uuid
            ORDER BY kb_entry_id`,
          [session.tenantId],
        ),
        tx.query<{ id: string; article_id: string; platform: string; post_copy: string; status: string }>(
          `SELECT id::text AS id, article_id::text AS article_id, platform, post_copy, status
             FROM content_article_social_post
            WHERE tenant_id = $1::uuid
            ORDER BY CASE platform WHEN 'LINKEDIN' THEN 1 WHEN 'FACEBOOK' THEN 2 WHEN 'X' THEN 3 ELSE 4 END, created_at ASC`,
          [session.tenantId],
        ),
      ])

      const factsByArticle = new Map<string, CitedArticleFactItem[]>()
      // which product each fact is about, so that two "Power" lines can be told apart
      const named = await tx.query<{ id: string; name: string }>(
        `SELECT f.id::text AS id, coalesce(c.title, p.name_zh) AS name
           FROM fact f
           LEFT JOIN product_variant v ON v.tenant_id = f.tenant_id AND v.id = f.subject_id AND f.subject_type = 'VARIANT'
           JOIN product p ON p.tenant_id = f.tenant_id AND p.id = CASE f.subject_type WHEN 'PRODUCT' THEN f.subject_id ELSE v.product_id END
           LEFT JOIN product_copy c ON c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = $2
          WHERE f.tenant_id = $1::uuid AND f.subject_type IN ('PRODUCT', 'VARIANT')`,
        [session.tenantId, locale === 'en' ? 'en' : 'zh-CN'],
      )
      const productOf = new Map(named.rows.map((r) => [r.id, r.name]))
      const lang = locale === 'en' ? 'en' : 'zh-CN'
      const own = await tx.query<{ key: string; names: Record<string, string> }>('SELECT key, names FROM custom_attribute_def WHERE tenant_id = $1::uuid', [
        session.tenantId,
      ])
      const ownNames = new Map(own.rows.map((r) => [r.key, r.names[lang] || r.names.en || r.names['zh-CN']]))
      const namedLabel = (factId: string, attributeKey: string) =>
        [productOf.get(factId), ownNames.get(attributeKey) ?? knownSpecName(attributeKey, lang) ?? factLabel(attributeKey)].filter(Boolean).join(' · ')

      for (const row of citedFactsRes.rows) {
        const list = factsByArticle.get(row.article_id) ?? []
        const rawText = displayFactValue(row.value_snapshot, locale)
        const text = row.unit && !rawText.endsWith(row.unit) ? `${rawText} ${row.unit}` : rawText
        list.push({ factId: row.fact_id, label: namedLabel(row.fact_id, row.attribute_key), text })
        factsByArticle.set(row.article_id, list)
      }

      const articleLocales = new Map(res.rows.map((r) => [String(r.id), String(r.locale)]))
      const kbByArticle = new Map<string, CitedArticleKbItem[]>()
      for (const row of citedKbRes.rows) {
        const list = kbByArticle.get(row.article_id) ?? []
        const snap = {
          kbEntryId: row.kb_entry_id,
          standardCode: row.standard_code,
          sourceOrg: row.source_org,
          sourceTitle: row.source_title,
          claimSnapshot: row.claim_snapshot,
        }
        list.push({ ...snap, citationLine: kbCitationLine(snap, articleLocales.get(row.article_id) ?? 'en') })
        kbByArticle.set(row.article_id, list)
      }

      const postsByArticle = new Map<string, RepurposedSocialPostItem[]>()
      for (const row of socialPostsRes.rows) {
        const list = postsByArticle.get(row.article_id) ?? []
        list.push({
          id: row.id,
          platform: row.platform,
          postCopy: normalizeRepurposedPostCopy(row.post_copy, storefront.siteBaseUrl, storefront.defaultLocale),
          status: row.status,
        })
        postsByArticle.set(row.article_id, list)
      }

      const pRow = policyRes.rows[0]
      const publishMode: 'ONE_CLICK_CONFIRM' | 'FULL_AUTO' = pRow?.publish_mode === 'FULL_AUTO' ? 'FULL_AUTO' : 'ONE_CLICK_CONFIRM'
      const monthlyCap = Number(pRow?.monthly_cap ?? 4)
      const standingGrantActive = Boolean(pRow?.standing_grant_active)
      const publishedThisMonthCount = Number(countsRes.rows[0]?.month_published ?? 0)
      const manuallyConfirmedCount = Number(countsRes.rows[0]?.manually_confirmed ?? 0)
      const policy: ContentHubPolicyItem = {
        publishMode,
        monthlyCap,
        standingGrantActive,
        publishedThisMonthCount,
        manuallyConfirmedCount,
        fullAutoReady: publishMode === 'FULL_AUTO' && standingGrantActive && manuallyConfirmedCount >= 4,
      }

      const checked = new Map((await articleCertificationChecks(tx, session.tenantId)).map((a) => [a.id, a]))
      const articles: ContentHubArticleItem[] = res.rows.map((r) => {
        const id = String(r.id)
        const slug = String(r.slug)
        const locale = String(r.locale)
        return {
          id,
          contentKind: String(r.content_kind),
          slug,
          locale,
          publicPath: buildArticleStorefrontPath(slug, locale, storefront.defaultLocale),
          publicUrl: buildArticleStorefrontUrl(storefront.siteBaseUrl, slug, locale, storefront.defaultLocale),
          title: String(r.title),
          summary: String(r.summary),
          bodyMarkdown: r.body_markdown === r.summary ? '' : String(r.body_markdown ?? ''),
          gatedDownload: Boolean(r.gated_download),
          factVerified: Boolean(r.fact_verified),
          sitePageId: typeof r.site_page_id === 'string' ? r.site_page_id : null,
          inLiveRelease: r.in_live_release === true,
          onSite: typeof r.site_page_id === 'string' ? r.in_live_release === true : r.route_in_live_release === true,
          leadCaptureCount: Number(r.lead_capture_count ?? 0),
          status: String(r.status),
          publishedAt: r.published_at instanceof Date ? r.published_at.toISOString() : typeof r.published_at === 'string' ? r.published_at : null,
          updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
          uniquenessSimilarity: typeof r.uniqueness_similarity === 'number' ? r.uniqueness_similarity : null,
          publishTrigger: typeof r.publish_trigger === 'string' ? r.publish_trigger : 'MANUAL_CONFIRM',
          autoPublishBlockedReason: typeof r.auto_publish_blocked_reason === 'string' ? r.auto_publish_blocked_reason : null,
          citedFacts: factsByArticle.get(id) ?? [],
          needsCertificate: checked.get(id)?.names ?? [],
          certificateMentions: checked.get(id)?.mentions ?? [],
          citedKbEntries: kbByArticle.get(id) ?? [],
          socialPosts: postsByArticle.get(id) ?? [],
        }
      })

      return {
        articles,
        facts: facts.map((f) => ({ id: f.id, label: namedLabel(f.id, f.attributeKey), text: factText(f) })),
        kbCatalog: listIndustryKnowledgeBase(industryPack),
        policy,
        siteBaseUrl: storefront.siteBaseUrl,
        siteDefaultLocale: storefront.defaultLocale,
        enabledContentLocales: storefront.enabledContentLocales,
      }
    })
  } catch {
    return {
      articles: [],
      facts: [],
      kbCatalog: listIndustryKnowledgeBase(null),
      policy: DEFAULT_POLICY,
      siteBaseUrl: 'https://merchant-site.residential-agent.com',
      siteDefaultLocale: 'en',
      enabledContentLocales: ['en'],
    }
  }
}

function upgradeRelativeLpUrls(text: string, siteBaseUrl: string): string {
  const cleanBase = siteBaseUrl.replace(/\/+$/, '')
  return text.replace(/(^|[\s：:])(\/lp\/[a-z0-9-]+(?:\?[^\s]*)?)/g, (_m, prefix: string, rel: string) => `${prefix}${cleanBase}${rel}`)
}

function parseSocialBundle(raw: unknown, siteBaseUrl: string): readonly CampaignSocialPostItem[] {
  if (!Array.isArray(raw)) return []
  const cleanBase = siteBaseUrl.replace(/\/+$/, '')
  const out: CampaignSocialPostItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { platform?: unknown; copy?: unknown; trackingUrl?: unknown }
    if (
      (rec.platform === 'LINKEDIN' || rec.platform === 'FACEBOOK' || rec.platform === 'X') &&
      typeof rec.copy === 'string' &&
      typeof rec.trackingUrl === 'string'
    ) {
      const trackingUrl = rec.trackingUrl.startsWith('/') ? `${cleanBase}${rec.trackingUrl}` : rec.trackingUrl
      out.push({
        platform: rec.platform,
        copy: upgradeRelativeLpUrls(rec.copy, cleanBase),
        trackingUrl,
      })
    }
  }
  return out
}

export async function loadF8CampaignsWorkspace(session: AdminSession): Promise<readonly MarketingCampaignItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const [res, storefront] = await Promise.all([
        tx.query<Record<string, unknown>>(CAMPAIGN_ROWS_SQL, [session.tenantId]),
        readTenantStorefrontInfo(tx, session.tenantId),
      ])
      return res.rows.map((r) => {
        const landingSlug = String(r.landing_slug)
        const utmSource = String(r.utm_source)
        const utmMedium = String(r.utm_medium)
        const utmCampaign = String(r.utm_campaign)
        const rawTpl = String(r.template_key ?? 'PRODUCT_LAUNCH')
        const templateKey: CampaignTemplateKey = rawTpl === 'TRADE_SHOW_BOOTH' || rawTpl === 'SEASONAL_PROMO' ? rawTpl : 'PRODUCT_LAUNCH'
        return {
          id: String(r.id),
          campaignName: String(r.campaign_name),
          channel: String(r.channel),
          campaignType: typeof r.campaign_type === 'string' ? r.campaign_type : null,
          objective: typeof r.objective === 'string' ? r.objective : null,
          targetInquiries: Number(r.target_inquiries ?? 10),
          templateKey,
          trackingUrl: buildCampaignTrackingUrl({
            landingSlug,
            utmSource,
            utmMedium,
            utmCampaign,
            siteBaseUrl: storefront.siteBaseUrl,
          }),
          socialBundle: parseSocialBundle(r.social_bundle, storefront.siteBaseUrl),
          landingSlug,
          headline: String(r.headline),
          offerCta: String(r.offer_cta),
          utmSource,
          utmMedium,
          utmCampaign,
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
        }
      })
    })
  } catch {
    return []
  }
}
