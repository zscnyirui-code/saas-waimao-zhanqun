import { publicUrl } from '@platform/access-gate'
import { AppError, type SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { coreRegistry, normalizeStoredPage, type PageData } from '@platform/sitespec'
import { NextResponse } from 'next/server'
import { toPuckData } from '@/editor/puck-data'
import { getDb } from '@/server/db'
import { createSitePageInTx, replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import { runPublishRelease } from '@/server/editor-publish'
import {
  type ArticleContent,
  articleContentSha256,
  buildArticlePage,
  buildArticleStorefrontPath,
  buildArticleStorefrontUrl,
  buildCampaignLandingPage,
  buildCampaignSocialBundle,
  buildCampaignTrackingUrl,
  type CampaignTemplateKey,
  type CitedKbSnapshot,
  CROSS_SITE_SIMILARITY_LIMIT,
  checkArticleUniqueness,
  computeArticleShingles,
  defaultTemplateForCampaignType,
  findArticleLiveReleaseId,
  findLiveReleasePage,
  listIndustryKnowledgeBase,
  loadUsableFacts,
  readTenantIndustryPack,
  readTenantSite,
  readTenantStorefrontInfo,
  resolveIndustryKbEntries,
  splitArticleIntoSocialPosts,
  toCitedKbSnapshot,
  unsupportedClaims,
} from '@/server/marketing-evidence'
import { CAMPAIGN_ROWS_SQL } from '@/server/r3-marketing-store'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const PAGE_EDIT_ACTIONS = new Set(['create_article', 'repurpose_article_to_posts', 'create_campaign', 'create_campaign_landing', 'update_campaign_status'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ALLOWED_PLATFORMS = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'] as const
const ALLOWED_INTERACTION_KINDS = ['COMMENT', 'DIRECT_MESSAGE', 'MENTION'] as const
const ALLOWED_RULE_ACTIONS = ['DRAFT_REPLY', 'FLAG_HIGH_INTENT', 'HIDE_SPAM'] as const
const ALLOWED_CONTENT_KINDS = [
  'APPLICATION_GUIDE',
  'SELECTION_GUIDE',
  'CERTIFICATION_GUIDE',
  'FACTORY_NEWS',
  'TRADE_SHOW_PREVIEW',
  'TECHNICAL_ARTICLE',
  'APPLICATION_NOTE',
  'CASE_STUDY',
  'WHITEPAPER',
  'FAQ_CLUSTER',
] as const
const ALLOWED_PUBLISH_MODES = ['ONE_CLICK_CONFIRM', 'FULL_AUTO'] as const
const ALLOWED_CAMPAIGN_CHANNELS = ['GOOGLE_ADS', 'LINKEDIN_ADS', 'META_ADS', 'EMAIL_CAMPAIGN', 'TRADE_MEDIA'] as const
const ALLOWED_CAMPAIGN_TYPES = [
  'NEW_PRODUCT',
  'TRADE_SHOW',
  'PROMOTION',
  'PAID_SEARCH',
  'PAID_SOCIAL',
  'TRADE_DIRECTORY',
  'EMAIL_NURTURE',
  'EVENT_PROMO',
] as const
const ALLOWED_CAMPAIGN_OBJECTIVES = ['RFQ_LEAD_GEN', 'SAMPLE_REQUEST', 'WHITEPAPER_DOWNLOAD', 'CATALOG_INQUIRY'] as const
const ALLOWED_CAMPAIGN_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED'] as const
const ALLOWED_TEMPLATE_KEYS = ['PRODUCT_LAUNCH', 'TRADE_SHOW_BOOTH', 'SEASONAL_PROMO'] as const
const ALLOWED_CONTENT_LOCALES = ['en', 'zh-CN'] as const
const HIGH_INTENT_RE = /\b(price|prices|pricing|moq|quote|quotes|quotation|sample|samples|ies|catalog|catalogs|catalogue)\b/i
// 不带任何参数或认证说法：入库时没有可引用的已确认事实
const NEUTRAL_REPLY_DRAFT =
  'Thank you for reaching out! Could you share your target quantity, required specifications and destination port so our team can prepare a reply?'

function parseStrictIsoDate(raw: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const dt = new Date(Date.UTC(year, month - 1, day))
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    return null
  }
  return raw
}

interface ArticleRow {
  content_kind: string
  slug: string
  locale: SiteLocale
  title: string
  summary: string
  body_markdown: string
  gated_download: boolean
  fact_verified: boolean
  status: string
  site_page_id: string | null
  reviewed_content_sha256: string | null
  shingles: string[] | null
}

const articleContentOf = (r: ArticleRow): ArticleContent => ({
  contentKind: r.content_kind,
  locale: r.locale,
  title: r.title,
  summary: r.summary,
  bodyMarkdown: r.body_markdown,
  gatedDownload: r.gated_download,
})

async function lockArticle(tx: Tx, tenantId: string, articleId: string): Promise<ArticleRow | null> {
  const res = await tx.query<ArticleRow>(
    `SELECT content_kind, slug, locale, title, summary, body_markdown, gated_download, fact_verified, status,
            site_page_id::text AS site_page_id, reviewed_content_sha256, shingles
       FROM content_hub_article
      WHERE tenant_id = $1::uuid AND id = $2::uuid
      FOR UPDATE`,
    [tenantId, articleId],
  )
  return res.rows[0] ?? null
}

async function canPublishSite(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'site.publish', 'write') AS allowed`, [tenantId])
  return res.rows[0]?.allowed === true
}

interface PolicySnapshot {
  readonly publishMode: 'ONE_CLICK_CONFIRM' | 'FULL_AUTO'
  readonly monthlyCap: number
  readonly standingGrantActive: boolean
  readonly publishedThisMonthCount: number
  readonly manuallyConfirmedCount: number
}

async function readContentPolicyInTx(tx: Tx, tenantId: string, excludeArticleId?: string): Promise<PolicySnapshot> {
  const policyRes = await tx.query<{ publish_mode: string; monthly_cap: number; standing_grant_active: boolean }>(
    'SELECT publish_mode, monthly_cap, standing_grant_active FROM content_hub_policy WHERE tenant_id = $1::uuid LIMIT 1',
    [tenantId],
  )
  const countsRes = await tx.query<{ month_published: number; manually_confirmed: number }>(
    `SELECT
       count(*) FILTER (
         WHERE status = 'PUBLISHED'
           AND ($2::uuid IS NULL OR id <> $2::uuid)
           AND published_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
       )::int AS month_published,
       count(*) FILTER (
         WHERE status = 'PUBLISHED'
           AND publish_trigger = 'MANUAL_CONFIRM'
       )::int AS manually_confirmed
     FROM content_hub_article
     WHERE tenant_id = $1::uuid`,
    [tenantId, excludeArticleId ?? null],
  )
  const row = policyRes.rows[0]
  return {
    publishMode: row?.publish_mode === 'FULL_AUTO' ? 'FULL_AUTO' : 'ONE_CLICK_CONFIRM',
    monthlyCap: Number(row?.monthly_cap ?? 4),
    standingGrantActive: Boolean(row?.standing_grant_active),
    publishedThisMonthCount: Number(countsRes.rows[0]?.month_published ?? 0),
    manuallyConfirmedCount: Number(countsRes.rows[0]?.manually_confirmed ?? 0),
  }
}

async function ensureHomeDraftForPublishInTx(
  tx: Tx,
  session: { readonly tenantId: string; readonly userId: string },
  site: { readonly siteId: string; readonly defaultLocale: SiteLocale; readonly locales: readonly string[] },
  activeLocale: SiteLocale,
): Promise<void> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND page_type = 'HOME' LIMIT 1`,
    [session.tenantId, site.siteId],
  )
  if (existing.rows[0]) return

  const tenantRes = await tx.query<{ legal_name: string | null }>('SELECT legal_name FROM tenant WHERE id = $1::uuid LIMIT 1', [session.tenantId])
  const headline = (tenantRes.rows[0]?.legal_name ?? 'Official Export Storefront').slice(0, 88)
  const homePage: PageData = {
    root: { props: { title: headline } },
    content: [
      {
        type: 'Hero',
        props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'home-hero-auto', _v: 1, headline },
      },
      {
        type: 'InquiryForm',
        props: { ...structuredClone(coreRegistry.get('InquiryForm')?.defaults ?? {}), id: 'home-form-auto', _v: 1 },
      },
    ],
  } as unknown as PageData

  const locales: Record<string, PageData> = { [site.defaultLocale]: homePage }
  if (site.locales.includes(activeLocale)) {
    locales[activeLocale] = homePage
  }
  const doc = { schemaVersion: 1, locales }
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version)
     VALUES ($1::uuid, $2::uuid, '/', 'HOME', $3::jsonb, 1)
     RETURNING id::text AS id`,
    [session.tenantId, site.siteId, JSON.stringify(doc)],
  )
  const pageId = inserted.rows[0]?.id
  if (pageId) {
    await tx.query(
      `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
       VALUES ($1::uuid, $2::uuid, 1, $3::jsonb, 'USER', $4::uuid)`,
      [session.tenantId, pageId, JSON.stringify(doc), session.userId],
    )
  }
}

async function readPagePublishSnapshotInTx(
  tx: Tx,
  tenantId: string,
  pageId: string,
  locale: SiteLocale,
): Promise<{ readonly draftVersion: number; readonly page: PageData } | null> {
  const res = await tx.query<{ draft_version: number; draft_data: { locales?: Record<string, PageData> } | null }>(
    'SELECT draft_version, draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid',
    [tenantId, pageId],
  )
  const row = res.rows[0]
  const page = normalizeStoredPage(row?.draft_data?.locales?.[locale])
  if (!row || !page) return null
  return { draftVersion: row.draft_version, page }
}

type PendingPublishJob =
  | {
      readonly kind: 'article'
      readonly articleId: string
      readonly trigger: 'MANUAL_CONFIRM' | 'FULL_AUTO'
      readonly siteId: string
      readonly pageId: string
      readonly draftVersion: number
      readonly locale: SiteLocale
      readonly puckData: unknown
      readonly holdAsDraftOnFailure: boolean
    }
  | {
      readonly kind: 'campaign'
      readonly campaignId: string
      readonly siteId: string
      readonly pageId: string
      readonly draftVersion: number
      readonly locale: SiteLocale
      readonly puckData: unknown
      readonly holdAsDraftOnFailure: boolean
    }

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const db = await getDb()
  const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const [interactions, rules, articles, campaigns, kbCitations, articleFacts, articleSocialPosts, policy, industryPack, storefront] = await Promise.all([
      tx.query<Record<string, unknown>>(
        `SELECT id, platform, interaction_kind, sender_handle, sender_display_name, body_text,
                intent_tier, status, ai_reply_draft, matched_rule_id, converted_inquiry_id, approved_at, delivery_receipt_ref, delivered_at, received_at, updated_at
           FROM social_interaction
          WHERE tenant_id = $1::uuid
          ORDER BY received_at DESC
          LIMIT 50`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT id, rule_name, keyword_pattern, action_kind, daily_cap, enabled, created_at
           FROM social_interaction_rule
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 25`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT id, content_kind, slug, locale, title, summary, gated_download, fact_verified, fact_verified_at,
                site_page_id, published_release_id, lead_capture_count, status, published_at, updated_at,
                uniqueness_similarity, publish_trigger, auto_publish_blocked_reason
           FROM content_hub_article
          WHERE tenant_id = $1::uuid
          ORDER BY updated_at DESC
          LIMIT 50`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(CAMPAIGN_ROWS_SQL, [session.tenantId]),
      tx.query<Record<string, unknown>>(
        `SELECT article_id, kb_entry_id, standard_code, source_org, source_title, claim_snapshot, created_at
           FROM content_article_kb_citation
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT article_id, fact_id, attribute_key, value_snapshot, unit, fact_confirmed_at
           FROM content_article_fact
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT id, article_id, platform, post_copy, status, created_at
           FROM content_article_social_post
          WHERE tenant_id = $1::uuid
          ORDER BY created_at ASC`,
        [session.tenantId],
      ),
      readContentPolicyInTx(tx, session.tenantId),
      readTenantIndustryPack(tx, session.tenantId),
      readTenantStorefrontInfo(tx, session.tenantId),
    ])

    return {
      outboundDeliveryEnabled: false,
      siteBaseUrl: storefront.siteBaseUrl,
      siteDefaultLocale: storefront.defaultLocale,
      enabledContentLocales: storefront.enabledContentLocales,
      interactions: interactions.rows,
      rules: rules.rows,
      articles: articles.rows.map((r) => {
        const slug = String(r.slug ?? '')
        const loc = String(r.locale ?? storefront.defaultLocale)
        return {
          ...r,
          public_path: buildArticleStorefrontPath(slug, loc, storefront.defaultLocale),
          public_url: buildArticleStorefrontUrl(storefront.siteBaseUrl, slug, loc, storefront.defaultLocale),
        }
      }),
      campaigns: campaigns.rows.map((c) => ({
        ...c,
        tracking_url: buildCampaignTrackingUrl({
          landingSlug: String(c.landing_slug ?? ''),
          utmSource: String(c.utm_source ?? 'google'),
          utmMedium: String(c.utm_medium ?? 'cpc'),
          utmCampaign: String(c.utm_campaign ?? ''),
          siteBaseUrl: storefront.siteBaseUrl,
        }),
      })),
      articleKbCitations: kbCitations.rows,
      articleFacts: articleFacts.rows,
      articleSocialPosts: articleSocialPosts.rows,
      contentPolicy: {
        publish_mode: policy.publishMode,
        monthly_cap: policy.monthlyCap,
        standing_grant_active: policy.standingGrantActive,
        published_this_month_count: policy.publishedThisMonthCount,
        manually_confirmed_count: policy.manuallyConfirmedCount,
      },
      industryKnowledgeBase: listIndustryKnowledgeBase(industryPack),
    }
  })

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }
  const session = await currentSession()
  if (!session) {
    return NextResponse.redirect(new URL('/login', url.origin), 303)
  }

  const acceptHeader = request.headers.get('accept') ?? ''
  const wantsHtmlNavigation =
    !acceptHeader.includes('application/json') && (acceptHeader.includes('text/html') || request.headers.get('sec-fetch-mode') === 'navigate')

  const form = await request.formData()
  const action = String(form.get('action') ?? '').trim()
  const returnTo = String(form.get('returnTo') ?? '/marketing')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/marketing'

  const respondError = (status: number, body: Record<string, unknown>): Response => {
    if (wantsHtmlNavigation) {
      const target = new URL(safeReturn, url.origin)
      target.searchParams.set('error', String(body.code ?? 'action_failed'))
      return NextResponse.redirect(target, 303)
    }
    return NextResponse.json(body, { status })
  }

  const db = await getDb()
  let errorResp = null as { readonly status: number; readonly body: Record<string, unknown> } | null
  let pendingPublishJob = null as PendingPublishJob | null

  /** 依据随文章落库：新建时记下商户所选，审核时按当前事实与知识库快照重写 */
  const saveArticleEvidenceInTx = async (tx: Tx, articleId: string, factIds: readonly string[], kbCitations: readonly CitedKbSnapshot[]) => {
    await tx.query('DELETE FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid', [session.tenantId, articleId])
    if (factIds.length > 0) {
      await tx.query(
        `INSERT INTO content_article_fact (tenant_id, article_id, fact_id, attribute_key, value_snapshot, unit, fact_confirmed_at)
         SELECT tenant_id, $2::uuid, id, attribute_key, value, unit, confirmed_at
           FROM fact WHERE tenant_id = $1::uuid AND id = ANY($3::uuid[])`,
        [session.tenantId, articleId, [...factIds]],
      )
    }

    await tx.query('DELETE FROM content_article_kb_citation WHERE tenant_id = $1::uuid AND article_id = $2::uuid', [session.tenantId, articleId])
    for (const kb of kbCitations) {
      await tx.query(
        `INSERT INTO content_article_kb_citation (tenant_id, article_id, kb_entry_id, standard_code, source_org, source_title, claim_snapshot)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
        [session.tenantId, articleId, kb.kbEntryId, kb.standardCode, kb.sourceOrg, kb.sourceTitle, kb.claimSnapshot],
      )
    }
  }

  const saveCitationsAndArticlePageInTx = async (
    tx: Tx,
    params: {
      readonly articleId: string
      readonly row: ArticleRow
      readonly factIds: readonly string[]
      readonly kbIds: readonly string[]
      readonly similarity: number
      readonly shingles: readonly string[]
    },
  ): Promise<
    { readonly ok: true; readonly sitePageId: string; readonly site: NonNullable<Awaited<ReturnType<typeof readTenantSite>>> } | { readonly ok: false }
  > => {
    const { articleId, row, factIds, kbIds, similarity, shingles } = params
    const facts = await loadUsableFacts(tx, session.tenantId, factIds)
    if (facts.length !== factIds.length) {
      errorResp = { status: 409, body: { code: 'fact_not_confirmed' } }
      return { ok: false }
    }
    const industryPack = await readTenantIndustryPack(tx, session.tenantId)
    const kbEntries = resolveIndustryKbEntries(kbIds, industryPack)
    if (kbEntries === null) {
      errorResp = { status: 400, body: { code: 'invalid_kb_entry' } }
      return { ok: false }
    }
    const kbCitations = kbEntries.map(toCitedKbSnapshot)
    const article = articleContentOf(row)
    const claims = unsupportedClaims(article, facts, kbCitations)
    if (claims.length > 0) {
      errorResp = { status: 409, body: { code: 'unsupported_claims', claims } }
      return { ok: false }
    }
    if (similarity >= CROSS_SITE_SIMILARITY_LIMIT) {
      errorResp = { status: 409, body: { code: 'cross_site_uniqueness_failed', similarity } }
      return { ok: false }
    }
    const site = await readTenantSite(tx, session.tenantId)
    if (!site) {
      errorResp = { status: 409, body: { code: 'site_required' } }
      return { ok: false }
    }
    if (!site.locales.includes(row.locale)) {
      errorResp = { status: 409, body: { code: 'locale_not_enabled' } }
      return { ok: false }
    }

    const page = buildArticlePage(article, facts, kbCitations)
    let sitePageId = row.site_page_id
    if (sitePageId) {
      await replaceSitePageDraftInTx(tx, session, { pageId: sitePageId, locale: row.locale, page })
    } else {
      const created = await createSitePageInTx(tx, session, {
        route: `/resources/${row.slug}`,
        pageType: 'CUSTOM',
        locale: row.locale,
        title: row.title,
        templatePage: page,
      })
      sitePageId = created.pageId
    }

    await saveArticleEvidenceInTx(tx, articleId, factIds, kbCitations)

    await tx.query(
      `UPDATE content_hub_article
          SET fact_verified = true, fact_verified_at = now(), fact_verified_by = $3::uuid,
              reviewed_content_sha256 = $4, site_page_id = $5::uuid,
              shingles = $6::text[], uniqueness_similarity = $7,
              auto_publish_blocked_reason = NULL,
              status = 'DRAFT', published_at = NULL, published_release_id = NULL, updated_at = now()
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, articleId, session.userId, articleContentSha256(article), sitePageId, [...shingles], similarity],
    )

    return { ok: true, sitePageId, site }
  }

  const run = async (tx: Tx): Promise<void> => {
    if (action === 'create_interaction') {
      const platform = String(form.get('platform') ?? 'LINKEDIN')
        .trim()
        .toUpperCase()
      const kind = String(form.get('interactionKind') ?? 'COMMENT')
        .trim()
        .toUpperCase()
      const sender = String(form.get('senderDisplayName') ?? '').trim()
      const handle = String(form.get('senderHandle') ?? '').trim() || '@buyer-inquiry'
      const bodyText = String(form.get('bodyText') ?? '').trim()

      if (!(ALLOWED_PLATFORMS as readonly string[]).includes(platform)) {
        errorResp = { status: 400, body: { code: 'invalid_platform' } }
        return
      }
      if (!(ALLOWED_INTERACTION_KINDS as readonly string[]).includes(kind)) {
        errorResp = { status: 400, body: { code: 'invalid_interaction_kind' } }
        return
      }
      if (sender.length < 1 || sender.length > 200) {
        errorResp = { status: 400, body: { code: 'invalid_sender_name' } }
        return
      }
      if (bodyText.length < 2 || bodyText.length > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_body_text' } }
        return
      }

      const rulesRes = await tx.query<{ id: string; keyword_pattern: string; action_kind: string }>(
        `SELECT id::text AS id, keyword_pattern, action_kind
           FROM social_interaction_rule
          WHERE tenant_id = $1::uuid AND enabled = true
          ORDER BY created_at DESC
          LIMIT 25`,
        [session.tenantId],
      )

      let matched: { readonly id: string; readonly action: string } | null = null
      const lowerBody = bodyText.toLowerCase()
      for (const rule of rulesRes.rows) {
        const keywords = rule.keyword_pattern
          .split(',')
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k.length > 0)
        if (!keywords.some((kw) => lowerBody.includes(kw))) continue
        // 锁住规则行再数当天已生效的条数：并发入库也不会超过每日上限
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
          matched = { id: rule.id, action: rule.action_kind }
          break
        }
      }

      const intentTier =
        matched?.action === 'HIDE_SPAM' ? 'SPAM' : matched?.action === 'FLAG_HIGH_INTENT' || HIGH_INTENT_RE.test(bodyText) ? 'HIGH_INTENT' : 'QUESTION'
      const hidden = matched?.action === 'HIDE_SPAM'

      await tx.query(
        `INSERT INTO social_interaction (tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text, intent_tier, status, ai_reply_draft, matched_rule_id)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid)`,
        [
          session.tenantId,
          platform,
          kind,
          handle.slice(0, 120),
          sender,
          bodyText,
          intentTier,
          hidden ? 'HIDDEN' : 'DRAFTED',
          hidden ? null : NEUTRAL_REPLY_DRAFT,
          matched?.id ?? null,
        ],
      )
    } else if (action === 'convert_to_inquiry') {
      const interactionId = String(form.get('interactionId') ?? '').trim()
      if (!UUID_RE.test(interactionId)) {
        errorResp = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }
      const row = await tx.query<{
        sender_display_name: string
        body_text: string
        platform: string
        status: string
        converted_inquiry_id: string | null
      }>(
        `SELECT sender_display_name, body_text, platform, status, converted_inquiry_id::text AS converted_inquiry_id
           FROM social_interaction
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, interactionId],
      )
      const item = row.rows[0]
      if (!item) {
        errorResp = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
      if (item.converted_inquiry_id || item.status === 'CONVERTED_INQUIRY') {
        errorResp = { status: 409, body: { code: 'already_converted', inquiryId: item.converted_inquiry_id } }
        return
      }

      const inq = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, subject, message)
         VALUES ($1::uuid, 'MANUAL', $2, $3, $4)
         RETURNING id`,
        [session.tenantId, item.sender_display_name.slice(0, 200), `[${item.platform}] Social Lead Conversion`.slice(0, 500), item.body_text.slice(0, 20000)],
      )
      await tx.query(
        `UPDATE social_interaction
            SET status = 'CONVERTED_INQUIRY',
                converted_inquiry_id = $3::uuid,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, interactionId, inq.rows[0]?.id ?? null],
      )
    } else if (action === 'approve_reply') {
      // Dot5 #1866: approval without external provider delivery receipt MUST store APPROVED (never REPLIED/sent).
      const interactionId = String(form.get('interactionId') ?? '').trim()
      const replyBody = String(form.get('replyDraft') ?? '').trim()
      if (!UUID_RE.test(interactionId)) {
        errorResp = { status: 400, body: { code: 'invalid_interaction_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE social_interaction
            SET status = CASE WHEN status = 'CONVERTED_INQUIRY' THEN status ELSE 'APPROVED' END,
                ai_reply_draft = COALESCE(NULLIF($3, ''), ai_reply_draft),
                approved_at = now(),
                approved_by = $4::uuid,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id`,
        [session.tenantId, interactionId, replyBody.slice(0, 5000), session.userId],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'interaction_not_found' } }
        return
      }
    } else if (action === 'create_rule') {
      const ruleName = String(form.get('ruleName') ?? '').trim()
      const keywordPattern = String(form.get('keywordPattern') ?? '').trim()
      const actionKind = String(form.get('actionKind') ?? 'FLAG_HIGH_INTENT')
        .trim()
        .toUpperCase()
      const rawCap = String(form.get('dailyCap') ?? '30').trim()
      const dailyCap = rawCap === '' ? 30 : Number(rawCap)

      if (ruleName.length < 2 || ruleName.length > 120 || keywordPattern.length < 1 || keywordPattern.length > 300) {
        errorResp = { status: 400, body: { code: 'invalid_rule_input' } }
        return
      }
      if (!(ALLOWED_RULE_ACTIONS as readonly string[]).includes(actionKind)) {
        errorResp = { status: 400, body: { code: 'invalid_rule_action' } }
        return
      }
      if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 500) {
        errorResp = { status: 400, body: { code: 'invalid_daily_cap' } }
        return
      }

      await tx.query(
        `INSERT INTO social_interaction_rule (tenant_id, rule_name, keyword_pattern, action_kind, daily_cap)
         VALUES ($1::uuid, $2, $3, $4, $5)`,
        [session.tenantId, ruleName, keywordPattern, actionKind, dailyCap],
      )
    } else if (action === 'toggle_rule') {
      const ruleId = String(form.get('ruleId') ?? '').trim()
      const nextEnabled = String(form.get('enabled') ?? 'false').trim() === 'true'
      if (!UUID_RE.test(ruleId)) {
        errorResp = { status: 400, body: { code: 'invalid_rule_id' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE social_interaction_rule
            SET enabled = $3
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id`,
        [session.tenantId, ruleId, nextEnabled],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'rule_not_found' } }
        return
      }
    } else if (action === 'update_content_policy') {
      if (!(await canPublishSite(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_policy_role' } }
        return
      }
      const publishMode = String(form.get('publishMode') ?? 'ONE_CLICK_CONFIRM')
        .trim()
        .toUpperCase()
      if (!(ALLOWED_PUBLISH_MODES as readonly string[]).includes(publishMode)) {
        errorResp = { status: 400, body: { code: 'invalid_publish_mode' } }
        return
      }
      const rawCap = String(form.get('monthlyCap') ?? '4').trim()
      const monthlyCap = rawCap === '' ? 4 : Number(rawCap)
      if (!Number.isInteger(monthlyCap) || monthlyCap < 1 || monthlyCap > 20) {
        errorResp = { status: 400, body: { code: 'invalid_monthly_cap' } }
        return
      }
      const grantRaw = String(form.get('standingGrantActive') ?? '')
        .trim()
        .toLowerCase()
      const standingGrantActive = grantRaw === 'true' || grantRaw === 'on' || grantRaw === '1'

      await tx.query(
        `INSERT INTO content_hub_policy (tenant_id, publish_mode, monthly_cap, standing_grant_active, updated_by, updated_at)
         VALUES ($1::uuid, $2, $3, $4, $5::uuid, now())
         ON CONFLICT (tenant_id) DO UPDATE
           SET publish_mode = EXCLUDED.publish_mode,
               monthly_cap = EXCLUDED.monthly_cap,
               standing_grant_active = EXCLUDED.standing_grant_active,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`,
        [session.tenantId, publishMode, monthlyCap, standingGrantActive, session.userId],
      )
    } else if (action === 'create_article') {
      const title = String(form.get('title') ?? '').trim()
      const contentKind = String(form.get('contentKind') ?? 'TECHNICAL_ARTICLE')
        .trim()
        .toUpperCase()
      const summary = String(form.get('summary') ?? '').trim()
      const bodyMarkdown = String(form.get('bodyMarkdown') ?? '').trim() || summary
      const gatedRaw = String(form.get('gatedDownload') ?? '')
        .trim()
        .toLowerCase()
      const gatedDownload = gatedRaw === 'on' || gatedRaw === 'true' || gatedRaw === '1'

      if (!(ALLOWED_CONTENT_KINDS as readonly string[]).includes(contentKind)) {
        errorResp = { status: 400, body: { code: 'invalid_content_kind' } }
        return
      }
      const locale = String(form.get('locale') ?? 'en').trim() as SiteLocale
      if (!(ALLOWED_CONTENT_LOCALES as readonly string[]).includes(locale)) {
        errorResp = { status: 400, body: { code: 'invalid_locale' } }
        return
      }
      if (title.length < 3 || title.length > 200 || summary.length < 5 || summary.length > 2000) {
        errorResp = { status: 400, body: { code: 'invalid_article_input' } }
        return
      }

      const article: ArticleContent = { contentKind, locale, title, summary, bodyMarkdown, gatedDownload }
      const contentSha = articleContentSha256(article)
      const shingles = computeArticleShingles(article)
      const similarity = await checkArticleUniqueness(tx, session.tenantId, shingles)
      const policy = await readContentPolicyInTx(tx, session.tenantId)

      const slugBase =
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 32)
          .replace(/^-+|-+$/g, '') || 'b2b-guide'
      const slug = `${slugBase}-${Date.now().toString(36).slice(-4)}`

      // F6-03 & F6-05: 默认 ONE_CLICK_CONFIRM 一律存草稿；选 FULL_AUTO 时前 4 篇仍要人工确认，且必须开常设授权、过独特性/事实/月上限闸门
      let blockedReason: string | null = null
      let autoEligible = false
      const rawFactIds = [
        ...new Set(
          form
            .getAll('factIds')
            .map((v) => String(v).trim().toLowerCase())
            .filter((v) => v.length > 0),
        ),
      ]
      const rawKbIds = [
        ...new Set(
          form
            .getAll('kbEntryIds')
            .map((v) => String(v).trim())
            .filter((v) => v.length > 0),
        ),
      ]

      const pickedKb = resolveIndustryKbEntries(rawKbIds, await readTenantIndustryPack(tx, session.tenantId))
      if (pickedKb === null) {
        errorResp = { status: 400, body: { code: 'invalid_kb_entry' } }
        return
      }
      if (!rawFactIds.every((id) => UUID_RE.test(id)) || (await loadUsableFacts(tx, session.tenantId, rawFactIds)).length !== rawFactIds.length) {
        errorResp = { status: 409, body: { code: 'fact_not_confirmed' } }
        return
      }

      if (policy.publishMode === 'FULL_AUTO') {
        if (policy.manuallyConfirmedCount < 4) {
          blockedReason = 'warmup_confirm_required'
        } else if (!policy.standingGrantActive) {
          blockedReason = 'standing_grant_required'
        } else if (!(await canPublishSite(tx, session.tenantId))) {
          blockedReason = 'forbidden_review_role'
        } else if (similarity >= CROSS_SITE_SIMILARITY_LIMIT) {
          blockedReason = 'cross_site_uniqueness_failed'
        } else if (policy.publishedThisMonthCount >= policy.monthlyCap) {
          blockedReason = 'monthly_article_cap_reached'
        } else if (rawFactIds.length === 0 && rawKbIds.length === 0) {
          blockedReason = 'evidence_required'
        } else {
          const facts = await loadUsableFacts(tx, session.tenantId, rawFactIds)
          const site = await readTenantSite(tx, session.tenantId)
          if (unsupportedClaims(article, facts, pickedKb.map(toCitedKbSnapshot)).length > 0) {
            blockedReason = 'unsupported_claims'
          } else if (!site?.locales.includes(locale)) {
            blockedReason = 'site_required'
          } else {
            autoEligible = true
          }
        }
      }

      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO content_hub_article (
           tenant_id, content_kind, slug, locale, title, summary, body_markdown,
           gated_download, fact_verified, status, published_at, content_sha256,
           shingles, uniqueness_similarity, auto_publish_blocked_reason
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, false, 'DRAFT', NULL, $9, $10::text[], $11, $12)
         ON CONFLICT (tenant_id, content_sha256) WHERE content_sha256 IS NOT NULL DO NOTHING
         RETURNING id::text AS id`,
        [session.tenantId, contentKind, slug, locale, title, summary, bodyMarkdown, gatedDownload, contentSha, shingles, similarity, blockedReason],
      )

      const newArticleId = inserted.rows[0]?.id
      if (newArticleId) {
        await saveArticleEvidenceInTx(tx, newArticleId, rawFactIds, pickedKb.map(toCitedKbSnapshot))
      }
      if (autoEligible && newArticleId) {
        const locked = await lockArticle(tx, session.tenantId, newArticleId)
        if (locked) {
          const reviewed = await saveCitationsAndArticlePageInTx(tx, {
            articleId: newArticleId,
            row: locked,
            factIds: rawFactIds,
            kbIds: rawKbIds,
            similarity,
            shingles,
          })
          if (reviewed.ok) {
            await ensureHomeDraftForPublishInTx(tx, session, reviewed.site, locale)
            const snap = await readPagePublishSnapshotInTx(tx, session.tenantId, reviewed.sitePageId, locale)
            if (snap) {
              pendingPublishJob = {
                kind: 'article',
                articleId: newArticleId,
                trigger: 'FULL_AUTO',
                siteId: reviewed.site.siteId,
                pageId: reviewed.sitePageId,
                draftVersion: snap.draftVersion,
                locale,
                puckData: toPuckData(snap.page),
                holdAsDraftOnFailure: true,
              }
            }
          }
        }
      }
    } else if (action === 'review_article_facts') {
      const articleId = String(form.get('articleId') ?? '').trim()
      const factIds = [...new Set(form.getAll('factIds').map((v) => String(v).trim().toLowerCase()))]
      const kbEntryIds = [
        ...new Set(
          form
            .getAll('kbEntryIds')
            .map((v) => String(v).trim())
            .filter((v) => v.length > 0),
        ),
      ]
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if ((factIds.length === 0 && kbEntryIds.length === 0) || factIds.length > 60 || kbEntryIds.length > 20 || !factIds.every((id) => UUID_RE.test(id))) {
        errorResp = { status: 400, body: { code: 'fact_evidence_required' } }
        return
      }
      if (!(await canPublishSite(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_review_role' } }
        return
      }
      const row = await lockArticle(tx, session.tenantId, articleId)
      if (!row) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
      const article = articleContentOf(row)
      const shingles = computeArticleShingles(article)
      const similarity = await checkArticleUniqueness(tx, session.tenantId, shingles, articleId)
      await saveCitationsAndArticlePageInTx(tx, {
        articleId,
        row,
        factIds,
        kbIds: kbEntryIds,
        similarity,
        shingles,
      })
    } else if (action === 'review_publish_article' || action === 'one_click_publish_article') {
      const articleId = String(form.get('articleId') ?? '').trim()
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if (!(await canPublishSite(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_review_role' } }
        return
      }
      let row = await lockArticle(tx, session.tenantId, articleId)
      if (!row) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }

      const inlineFactIds = [
        ...new Set(
          form
            .getAll('factIds')
            .map((v) => String(v).trim().toLowerCase())
            .filter((v) => v.length > 0),
        ),
      ]
      const inlineKbIds = [
        ...new Set(
          form
            .getAll('kbEntryIds')
            .map((v) => String(v).trim())
            .filter((v) => v.length > 0),
        ),
      ]
      if (action === 'one_click_publish_article' && (inlineFactIds.length > 0 || inlineKbIds.length > 0)) {
        if (!inlineFactIds.every((id) => UUID_RE.test(id)) || inlineFactIds.length > 60 || inlineKbIds.length > 20) {
          errorResp = { status: 400, body: { code: 'fact_evidence_required' } }
          return
        }
        const article0 = articleContentOf(row)
        const shingles0 = computeArticleShingles(article0)
        const similarity0 = await checkArticleUniqueness(tx, session.tenantId, shingles0, articleId)
        const reviewed = await saveCitationsAndArticlePageInTx(tx, {
          articleId,
          row,
          factIds: inlineFactIds,
          kbIds: inlineKbIds,
          similarity: similarity0,
          shingles: shingles0,
        })
        if (!reviewed.ok) return
        row = await lockArticle(tx, session.tenantId, articleId)
        if (!row) return
      }

      const article = articleContentOf(row)
      if (!row.fact_verified || row.reviewed_content_sha256 !== articleContentSha256(article)) {
        errorResp = { status: 409, body: { code: 'fact_review_required' } }
        return
      }

      const [citedFacts, citedKb] = await Promise.all([
        tx.query<{ fact_id: string }>('SELECT fact_id::text AS fact_id FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid', [
          session.tenantId,
          articleId,
        ]),
        tx.query<{ kb_entry_id: string }>('SELECT kb_entry_id FROM content_article_kb_citation WHERE tenant_id = $1::uuid AND article_id = $2::uuid', [
          session.tenantId,
          articleId,
        ]),
      ])
      const citedIds = citedFacts.rows.map((r) => r.fact_id)
      if (
        (citedIds.length === 0 && citedKb.rows.length === 0) ||
        (citedIds.length > 0 && (await loadUsableFacts(tx, session.tenantId, citedIds)).length !== citedIds.length)
      ) {
        errorResp = { status: 409, body: { code: 'fact_evidence_stale' } }
        return
      }

      const shingles = computeArticleShingles(article)
      const similarity = await checkArticleUniqueness(tx, session.tenantId, shingles, articleId)
      if (similarity >= CROSS_SITE_SIMILARITY_LIMIT) {
        errorResp = { status: 409, body: { code: 'cross_site_uniqueness_failed', similarity } }
        return
      }

      const policy = await readContentPolicyInTx(tx, session.tenantId, articleId)
      if (policy.publishedThisMonthCount >= policy.monthlyCap) {
        errorResp = { status: 409, body: { code: 'monthly_article_cap_reached', monthlyCap: policy.monthlyCap } }
        return
      }

      const existingReleaseId = await findArticleLiveReleaseId(tx, session.tenantId, articleId, row.site_page_id, article)
      if (existingReleaseId) {
        await tx.query(
          `UPDATE content_hub_article
              SET status = 'PUBLISHED',
                  published_at = COALESCE(published_at, now()),
                  published_release_id = $3::uuid,
                  publish_trigger = 'MANUAL_CONFIRM',
                  auto_publish_blocked_reason = NULL,
                  shingles = $4::text[],
                  uniqueness_similarity = $5,
                  updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, articleId, existingReleaseId, shingles, similarity],
        )
        return
      }

      if (action === 'review_publish_article') {
        errorResp = { status: 409, body: { code: 'article_release_required' } }
        return
      }

      const site = await readTenantSite(tx, session.tenantId)
      if (!site || !row.site_page_id) {
        errorResp = { status: 409, body: { code: 'site_required' } }
        return
      }
      await ensureHomeDraftForPublishInTx(tx, session, site, row.locale)
      const snap = await readPagePublishSnapshotInTx(tx, session.tenantId, row.site_page_id, row.locale)
      if (!snap) {
        errorResp = { status: 409, body: { code: 'article_release_required' } }
        return
      }
      pendingPublishJob = {
        kind: 'article',
        articleId,
        trigger: 'MANUAL_CONFIRM',
        siteId: site.siteId,
        pageId: row.site_page_id,
        draftVersion: snap.draftVersion,
        locale: row.locale,
        puckData: toPuckData(snap.page),
        holdAsDraftOnFailure: false,
      }
    } else if (action === 'repurpose_article_to_posts') {
      const articleId = String(form.get('articleId') ?? '').trim()
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      const row = await lockArticle(tx, session.tenantId, articleId)
      if (!row) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
      const storefront = await readTenantStorefrontInfo(tx, session.tenantId)
      const drafts = splitArticleIntoSocialPosts(
        {
          title: row.title,
          summary: row.summary,
          bodyMarkdown: row.body_markdown,
          slug: row.slug,
          locale: row.locale,
          contentKind: row.content_kind,
        },
        {
          siteBaseUrl: storefront.siteBaseUrl,
          defaultLocale: storefront.defaultLocale,
        },
      )
      for (const draft of drafts) {
        await tx.query(
          `INSERT INTO content_article_social_post (tenant_id, article_id, platform, post_copy, status)
           VALUES ($1::uuid, $2::uuid, $3, $4, 'DRAFT')
           ON CONFLICT (tenant_id, article_id, platform) DO UPDATE
             SET post_copy = EXCLUDED.post_copy,
                 created_at = now()`,
          [session.tenantId, articleId, draft.platform, draft.postCopy],
        )
      }
    } else if (action === 'capture_article_lead') {
      const articleId = String(form.get('articleId') ?? '').trim()
      const buyerEmail = String(form.get('buyerEmail') ?? '')
        .trim()
        .toLowerCase()
      const buyerName = String(form.get('buyerName') ?? '').trim() || 'Whitepaper Subscriber'
      const buyerCompany = String(form.get('buyerCompany') ?? '').trim() || null
      const rawReleaseId = String(form.get('releaseId') ?? '').trim()

      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail) || buyerEmail.length > 320) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_email' } }
        return
      }

      const art = await lockArticle(tx, session.tenantId, articleId)
      if (!art) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
      if (!art.gated_download) {
        errorResp = { status: 400, body: { code: 'article_not_gated' } }
        return
      }
      if (art.status !== 'PUBLISHED' || !art.fact_verified) {
        errorResp = { status: 409, body: { code: 'article_not_published' } }
        return
      }

      if (!UUID_RE.test(rawReleaseId)) {
        errorResp = { status: 400, body: { code: 'invalid_release_id' } }
        return
      }
      const releaseId = await findArticleLiveReleaseId(tx, session.tenantId, articleId, art.site_page_id, articleContentOf(art))
      if (releaseId !== rawReleaseId.toLowerCase()) {
        errorResp = { status: 409, body: { code: 'article_not_in_release' } }
        return
      }

      const existing = await tx.query<{ id: string; inquiry_id: string }>(
        `SELECT id::text AS id, inquiry_id::text AS inquiry_id
           FROM content_gated_lead_capture
          WHERE tenant_id = $1::uuid AND article_id = $2::uuid AND buyer_email_norm = $3
          LIMIT 1`,
        [session.tenantId, articleId, buyerEmail],
      )
      if (existing.rows.length > 0) {
        return
      }

      const inqRes = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message)
         VALUES ($1::uuid, 'WEB_FORM', $2, $3, $4, $5, $6)
         RETURNING id::text AS id`,
        [
          session.tenantId,
          buyerName.slice(0, 200),
          buyerEmail,
          buyerCompany ? buyerCompany.slice(0, 300) : null,
          `[Gated Content] ${art.title}`.slice(0, 500),
          `Downloaded gated technical resource: ${art.title} (release=${releaseId})`,
        ],
      )
      const inquiryId = inqRes.rows[0]?.id
      if (!inquiryId) {
        throw new Error('inquiry insert returned no id')
      }

      await tx.query(
        `INSERT INTO content_gated_lead_capture (tenant_id, article_id, release_id, buyer_email_norm, inquiry_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid)`,
        [session.tenantId, articleId, releaseId, buyerEmail, inquiryId],
      )
      await tx.query(
        `UPDATE content_hub_article
            SET lead_capture_count = lead_capture_count + 1,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, articleId],
      )
    } else if (action === 'create_campaign') {
      const campaignName = String(form.get('campaignName') ?? '').trim()
      const channel = String(form.get('channel') ?? 'GOOGLE_ADS')
        .trim()
        .toUpperCase()
      if (campaignName.length < 2 || campaignName.length > 120) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_name' } }
        return
      }
      if (!(ALLOWED_CAMPAIGN_CHANNELS as readonly string[]).includes(channel)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_channel' } }
        return
      }
      const rawBudget = String(form.get('budgetUsd') ?? '0').trim()
      const budgetUsd = rawBudget === '' ? 0 : Number(rawBudget)
      if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
        errorResp = { status: 400, body: { code: 'invalid_budget' } }
        return
      }

      const rawTargetInquiries = String(form.get('targetInquiries') ?? '10').trim()
      const targetInquiries = rawTargetInquiries === '' ? 10 : Number(rawTargetInquiries)
      if (!Number.isInteger(targetInquiries) || targetInquiries < 0 || targetInquiries > 100000) {
        errorResp = { status: 400, body: { code: 'invalid_target_inquiries' } }
        return
      }

      // Dot5 #1866: require valid startDate and endDate (reject missing, malformed, non-existent, or inverted dates).
      const rawStart = String(form.get('startDate') ?? '').trim()
      const rawEnd = String(form.get('endDate') ?? '').trim()
      const startDate = rawStart ? parseStrictIsoDate(rawStart) : null
      const endDate = rawEnd ? parseStrictIsoDate(rawEnd) : null
      if (!startDate || !endDate || endDate < startDate) {
        errorResp = { status: 400, body: { code: 'invalid_date_range' } }
        return
      }

      const campaignType = String(form.get('campaignType') ?? '')
        .trim()
        .toUpperCase()
      if (!(ALLOWED_CAMPAIGN_TYPES as readonly string[]).includes(campaignType)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_type' } }
        return
      }

      const objective = String(form.get('objective') ?? '')
        .trim()
        .toUpperCase()
      if (!(ALLOWED_CAMPAIGN_OBJECTIVES as readonly string[]).includes(objective)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_objective' } }
        return
      }

      const rawTemplateKey = String(form.get('templateKey') ?? '')
        .trim()
        .toUpperCase()
      const templateKey: CampaignTemplateKey = rawTemplateKey ? (rawTemplateKey as CampaignTemplateKey) : defaultTemplateForCampaignType(campaignType)
      if (!(ALLOWED_TEMPLATE_KEYS as readonly string[]).includes(templateKey)) {
        errorResp = { status: 400, body: { code: 'invalid_template_key' } }
        return
      }

      const headline = String(form.get('headline') ?? '').trim() || campaignName.slice(0, 90)
      if (headline.length > 90) {
        errorResp = { status: 400, body: { code: 'invalid_headline' } }
        return
      }
      const offerCta = String(form.get('offerCta') ?? '').trim() || 'Request Engineering Quote & Photometric Files'
      const utmSource =
        String(form.get('utmSource') ?? 'google')
          .trim()
          .toLowerCase() || 'google'
      const utmMedium =
        String(form.get('utmMedium') ?? 'cpc')
          .trim()
          .toLowerCase() || 'cpc'
      const utmCampaign =
        String(form.get('utmCampaign') ?? 'q1-export')
          .trim()
          .toLowerCase() || 'export-launch'
      const cleanUtmSlug =
        utmCampaign
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 36)
          .replace(/^-+|-+$/g, '') || 'export-launch'
      const landingSlug = `lp-${cleanUtmSlug}-${Date.now().toString(36).slice(-4)}`.toLowerCase()

      const storefront = await readTenantStorefrontInfo(tx, session.tenantId)
      const socialBundle = buildCampaignSocialBundle({
        campaignName,
        campaignType,
        templateKey,
        headline,
        landingSlug,
        utmSource,
        utmMedium,
        utmCampaign,
        startDate,
        endDate,
        siteBaseUrl: storefront.siteBaseUrl,
      })

      const autoLandingRaw = String(form.get('autoCreateLanding') ?? '')
        .trim()
        .toLowerCase()
      let landingPageId: string | null = null
      let targetSite: NonNullable<Awaited<ReturnType<typeof readTenantSite>>> | null = null
      if (autoLandingRaw === 'true' || autoLandingRaw === 'on' || autoLandingRaw === '1') {
        targetSite = await readTenantSite(tx, session.tenantId)
        if (targetSite) {
          const created = await createSitePageInTx(tx, session, {
            route: `/lp/${landingSlug}`,
            pageType: 'CUSTOM',
            locale: targetSite.defaultLocale,
            title: headline,
            templatePage: buildCampaignLandingPage({ templateKey, headline, campaignName, offerCta }),
          })
          landingPageId = created.pageId
        }
      }

      const insertedCamp = await tx.query<{ id: string }>(
        `INSERT INTO marketing_campaign (
           tenant_id, campaign_name, channel, landing_slug, headline, offer_cta,
           utm_source, utm_medium, utm_campaign, budget_minor, start_date, end_date,
           campaign_type, objective, target_inquiries, template_key, social_bundle, landing_page_id, status
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11::date, $12::date,
           $13, $14, $15, $16, $17::jsonb, $18::uuid, 'DRAFT'
         )
         RETURNING id::text AS id`,
        [
          session.tenantId,
          campaignName,
          channel,
          landingSlug,
          headline,
          offerCta.slice(0, 200),
          utmSource,
          utmMedium,
          utmCampaign,
          Math.round(budgetUsd * 100),
          startDate,
          endDate,
          campaignType,
          objective,
          targetInquiries,
          templateKey,
          JSON.stringify(socialBundle),
          landingPageId,
        ],
      )

      const newCampaignId = insertedCamp.rows[0]?.id
      if (newCampaignId && landingPageId && targetSite && (await canPublishSite(tx, session.tenantId))) {
        await ensureHomeDraftForPublishInTx(tx, session, targetSite, targetSite.defaultLocale)
        const snap = await readPagePublishSnapshotInTx(tx, session.tenantId, landingPageId, targetSite.defaultLocale)
        if (snap) {
          pendingPublishJob = {
            kind: 'campaign',
            campaignId: newCampaignId,
            siteId: targetSite.siteId,
            pageId: landingPageId,
            draftVersion: snap.draftVersion,
            locale: targetSite.defaultLocale,
            puckData: toPuckData(snap.page),
            holdAsDraftOnFailure: true,
          }
        }
      }
    } else if (action === 'create_campaign_landing') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      if (!UUID_RE.test(campaignId)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_id' } }
        return
      }
      const found = await tx.query<{
        campaign_name: string
        landing_slug: string
        headline: string
        offer_cta: string
        template_key: string
        landing_page_id: string | null
      }>(
        `SELECT campaign_name, landing_slug, headline, offer_cta, template_key, landing_page_id::text AS landing_page_id
           FROM marketing_campaign WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
        [session.tenantId, campaignId],
      )
      const campaign = found.rows[0]
      if (!campaign) {
        errorResp = { status: 404, body: { code: 'campaign_not_found' } }
        return
      }
      if (campaign.landing_page_id) {
        errorResp = { status: 409, body: { code: 'landing_exists', pageId: campaign.landing_page_id } }
        return
      }
      const site = await readTenantSite(tx, session.tenantId)
      if (!site) {
        errorResp = { status: 409, body: { code: 'site_required' } }
        return
      }
      const tplKey: CampaignTemplateKey =
        campaign.template_key === 'TRADE_SHOW_BOOTH' || campaign.template_key === 'SEASONAL_PROMO' ? campaign.template_key : 'PRODUCT_LAUNCH'
      const created = await createSitePageInTx(tx, session, {
        route: `/lp/${campaign.landing_slug}`,
        pageType: 'CUSTOM',
        locale: site.defaultLocale,
        title: campaign.headline,
        templatePage: buildCampaignLandingPage({
          templateKey: tplKey,
          headline: campaign.headline,
          campaignName: campaign.campaign_name,
          offerCta: campaign.offer_cta,
        }),
      })
      await tx.query('UPDATE marketing_campaign SET landing_page_id = $3::uuid, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        session.tenantId,
        campaignId,
        created.pageId,
      ])
    } else if (action === 'publish_and_activate_campaign') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      if (!UUID_RE.test(campaignId)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_id' } }
        return
      }
      if (!(await canPublishSite(tx, session.tenantId))) {
        errorResp = { status: 403, body: { code: 'forbidden_campaign_role' } }
        return
      }
      const found = await tx.query<{
        complete: boolean
        campaign_name: string
        landing_slug: string
        headline: string
        offer_cta: string
        template_key: string
        landing_page_id: string | null
      }>(
        `SELECT (campaign_type IS NOT NULL AND objective IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL) AS complete,
                campaign_name, landing_slug, headline, offer_cta, template_key, landing_page_id::text AS landing_page_id
           FROM marketing_campaign WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
        [session.tenantId, campaignId],
      )
      const campaign = found.rows[0]
      if (!campaign) {
        errorResp = { status: 404, body: { code: 'campaign_not_found' } }
        return
      }
      if (!campaign.complete) {
        errorResp = { status: 409, body: { code: 'campaign_incomplete' } }
        return
      }
      const site = await readTenantSite(tx, session.tenantId)
      if (!site) {
        errorResp = { status: 409, body: { code: 'site_required' } }
        return
      }

      let landingPageId = campaign.landing_page_id
      if (!landingPageId) {
        const tplKey: CampaignTemplateKey =
          campaign.template_key === 'TRADE_SHOW_BOOTH' || campaign.template_key === 'SEASONAL_PROMO' ? campaign.template_key : 'PRODUCT_LAUNCH'
        const created = await createSitePageInTx(tx, session, {
          route: `/lp/${campaign.landing_slug}`,
          pageType: 'CUSTOM',
          locale: site.defaultLocale,
          title: campaign.headline,
          templatePage: buildCampaignLandingPage({
            templateKey: tplKey,
            headline: campaign.headline,
            campaignName: campaign.campaign_name,
            offerCta: campaign.offer_cta,
          }),
        })
        landingPageId = created.pageId
        await tx.query('UPDATE marketing_campaign SET landing_page_id = $3::uuid, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          campaignId,
          landingPageId,
        ])
      }

      const live = await findLiveReleasePage(tx, session.tenantId, landingPageId)
      if (live) {
        await tx.query(
          `UPDATE marketing_campaign
              SET status = 'ACTIVE', activated_release_id = $3::uuid, updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, campaignId, live.releaseId],
        )
        return
      }

      await ensureHomeDraftForPublishInTx(tx, session, site, site.defaultLocale)
      const snap = await readPagePublishSnapshotInTx(tx, session.tenantId, landingPageId, site.defaultLocale)
      if (!snap) {
        errorResp = { status: 409, body: { code: 'landing_release_required' } }
        return
      }
      pendingPublishJob = {
        kind: 'campaign',
        campaignId,
        siteId: site.siteId,
        pageId: landingPageId,
        draftVersion: snap.draftVersion,
        locale: site.defaultLocale,
        puckData: toPuckData(snap.page),
        holdAsDraftOnFailure: false,
      }
    } else if (action === 'update_campaign_status') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      const nextStatus = String(form.get('status') ?? '')
        .trim()
        .toUpperCase()
      if (!UUID_RE.test(campaignId) || !(ALLOWED_CAMPAIGN_STATUSES as readonly string[]).includes(nextStatus)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_status_update' } }
        return
      }
      const found = await tx.query<{ complete: boolean; landing_page_id: string | null }>(
        `SELECT (campaign_type IS NOT NULL AND objective IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL) AS complete,
                landing_page_id::text AS landing_page_id
           FROM marketing_campaign WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
        [session.tenantId, campaignId],
      )
      const campaign = found.rows[0]
      if (!campaign) {
        errorResp = { status: 404, body: { code: 'campaign_not_found' } }
        return
      }
      let activatedReleaseId: string | null = null
      if (nextStatus === 'ACTIVE') {
        if (!(await canPublishSite(tx, session.tenantId))) {
          errorResp = { status: 403, body: { code: 'forbidden_campaign_role' } }
          return
        }
        if (!campaign.complete) {
          errorResp = { status: 409, body: { code: 'campaign_incomplete' } }
          return
        }
        const live = campaign.landing_page_id ? await findLiveReleasePage(tx, session.tenantId, campaign.landing_page_id) : null
        if (!live) {
          errorResp = { status: 409, body: { code: 'landing_release_required' } }
          return
        }
        activatedReleaseId = live.releaseId
      }
      await tx.query(
        `UPDATE marketing_campaign
            SET status = $3, activated_release_id = COALESCE($4::uuid, activated_release_id), updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, campaignId, nextStatus, activatedReleaseId],
      )
    } else {
      errorResp = { status: 400, body: { code: 'unknown_marketing_action' } }
    }
  }
  // Articles and campaigns are site content: only members who may edit pages change them.
  const runAsEditor = async (tx: Tx): Promise<void> => {
    if (PAGE_EDIT_ACTIONS.has(action)) {
      const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
      if (res.rows[0]?.allowed !== true) {
        errorResp = { status: 403, body: { code: action === 'update_campaign_status' ? 'forbidden_campaign_role' : 'forbidden' } }
        return
      }
    }
    await run(tx)
  }
  try {
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, runAsEditor)
  } catch (e) {
    if (e instanceof AppError) return respondError(e.status, { code: e.code, message: e.message })
    // 同事正开着这个页面的编辑锁
    if ((e as { code?: string } | null)?.code === '55P03') return respondError(409, { code: 'page_locked' })
    throw e
  }

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
    return respondError(err.status, err.body)
  }

  if (pendingPublishJob) {
    const job: PendingPublishJob = pendingPublishJob
    let pub: Awaited<ReturnType<typeof runPublishRelease>>
    try {
      pub = await runPublishRelease(job.puckData, job.locale, {
        hasExplicitTarget: true,
        target: { siteId: job.siteId, pageId: job.pageId, expectedDraftVersion: job.draftVersion },
      })
    } catch (err) {
      if (job.holdAsDraftOnFailure) {
        if (job.kind === 'article') {
          await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
            await tx.query(
              `UPDATE content_hub_article
                  SET auto_publish_blocked_reason = 'site_publish_failed', updated_at = now()
                WHERE tenant_id = $1::uuid AND id = $2::uuid`,
              [session.tenantId, job.articleId],
            )
          })
        }
        const target = new URL(safeReturn, url.origin)
        if (wantsHtmlNavigation && job.kind === 'campaign') target.searchParams.set('notice', 'draft_saved_publish_pending')
        return NextResponse.redirect(target, 303)
      }
      throw err
    }

    if (!pub.ok) {
      if (job.holdAsDraftOnFailure) {
        if (job.kind === 'article') {
          await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
            await tx.query(
              `UPDATE content_hub_article
                  SET auto_publish_blocked_reason = $3, updated_at = now()
                WHERE tenant_id = $1::uuid AND id = $2::uuid`,
              [session.tenantId, job.articleId, `site_publish_${pub.code}`],
            )
          })
        }
        const target = new URL(safeReturn, url.origin)
        if (wantsHtmlNavigation && job.kind === 'campaign') target.searchParams.set('notice', 'draft_saved_publish_pending')
        return NextResponse.redirect(target, 303)
      }
      return respondError(409, {
        code: pub.code === 'legal_reconsent_required' ? 'legal_reconsent_required' : 'site_publish_failed',
        publishResult: pub,
      })
    }

    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      if (job.kind === 'article') {
        const row = await lockArticle(tx, session.tenantId, job.articleId)
        if (!row) {
          errorResp = { status: 404, body: { code: 'article_not_found' } }
          return
        }
        const policy = await readContentPolicyInTx(tx, session.tenantId, job.articleId)
        if (policy.publishedThisMonthCount >= policy.monthlyCap) {
          if (job.holdAsDraftOnFailure) {
            await tx.query(
              `UPDATE content_hub_article SET auto_publish_blocked_reason = 'monthly_article_cap_reached', updated_at = now()
                WHERE tenant_id = $1::uuid AND id = $2::uuid`,
              [session.tenantId, job.articleId],
            )
            return
          }
          errorResp = { status: 409, body: { code: 'monthly_article_cap_reached', monthlyCap: policy.monthlyCap } }
          return
        }
        const liveReleaseId = await findArticleLiveReleaseId(tx, session.tenantId, job.articleId, row.site_page_id, articleContentOf(row))
        if (!liveReleaseId) {
          errorResp = { status: 409, body: { code: 'article_release_required' } }
          return
        }
        await tx.query(
          `UPDATE content_hub_article
              SET status = 'PUBLISHED',
                  published_at = COALESCE(published_at, now()),
                  published_release_id = $3::uuid,
                  publish_trigger = $4,
                  auto_publish_blocked_reason = NULL,
                  updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, job.articleId, liveReleaseId, job.trigger],
        )
      } else {
        const live = await findLiveReleasePage(tx, session.tenantId, job.pageId)
        if (!live) {
          if (job.holdAsDraftOnFailure) return
          errorResp = { status: 409, body: { code: 'landing_release_required' } }
          return
        }
        await tx.query(
          `UPDATE marketing_campaign
              SET status = 'ACTIVE', activated_release_id = $3::uuid, updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, job.campaignId, live.releaseId],
        )
      }
    })

    if (errorResp) {
      const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
      return respondError(err.status, err.body)
    }
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
