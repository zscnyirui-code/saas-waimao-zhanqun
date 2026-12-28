import { publicUrl } from '@platform/access-gate'
import { AppError, isAppError, type SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { coreRegistry, normalizeStoredPage, type PageData } from '@platform/sitespec'
import { NextResponse } from 'next/server'
import { publishBlockedParams } from '@/app/marketing/publish-blocked-params'
import { toPuckData } from '@/editor/puck-data'
import { getDb } from '@/server/db'
import { createSitePageInTx, deleteSitePage, replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import { runPublishRelease } from '@/server/editor-publish'
import { canOperateInbox, executeF5InteractionAction } from '@/server/f5-interactions-pg'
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
  extractPageDataVisibleText,
  factText,
  findArticleLiveReleaseId,
  findLiveReleasePage,
  listIndustryKnowledgeBase,
  liveLacksDraftLanguage,
  loadUsableFacts,
  markLiveArticlesPublished,
  readTenantIndustryPack,
  readTenantSite,
  readTenantStorefrontInfo,
  resolveIndustryKbEntries,
  splitArticleIntoSocialPosts,
  toCitedKbSnapshot,
  unsupportedCampaignClaims,
  unsupportedClaims,
} from '@/server/marketing-evidence'
import { findUnsafeSchemeLinks, unprovenClaimPhrases } from '@/server/public-claim-scan'
import { CAMPAIGN_ROWS_SQL } from '@/server/r3-marketing-store'
import { currentSession } from '@/server/session'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

/** H5-04: links in an article whose scheme is not http, https, mailto or tel. Full-auto leaves such an article to a person. */
const unsafeArticleLinks = (article: ArticleContent): string[] => findUnsafeSchemeLinks([article.title, article.summary, article.bodyMarkdown].join('\n'))

/** certificates and numbers, plus efficacy claims and attacks on competitors (H5-05), that the chosen evidence does not back */
function blockedClaims(article: ArticleContent, facts: Parameters<typeof unsupportedClaims>[1], kbCitations: readonly CitedKbSnapshot[]): string[] {
  const text = [article.title, article.summary, article.bodyMarkdown].join('\n')
  return [...unsupportedClaims(article, facts, kbCitations), ...unprovenClaimPhrases(text, facts.map(factText))]
}

function blockedCampaignClaims(texts: readonly string[], facts: Parameters<typeof unsupportedCampaignClaims>[1]): string[] {
  const combined = texts.join('\n')
  const raw = [...unsupportedCampaignClaims(texts, facts), ...unprovenClaimPhrases(combined, facts.map(factText))]
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const key = item.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item.trim())
  }
  return out
}

const INBOX_ACTIONS = new Set(['create_interaction', 'convert_to_inquiry', 'approve_reply', 'create_rule', 'toggle_rule'])
const PAGE_EDIT_ACTIONS = new Set([
  'create_article',
  'update_article_draft',
  'delete_article_draft',
  'repurpose_article_to_posts',
  'update_article_social_post',
  'create_campaign',
  'update_campaign_draft',
  'create_campaign_landing',
  'update_campaign_status',
])
const ALLOWED_ARTICLE_SOCIAL_PLATFORMS = ['LINKEDIN', 'FACEBOOK', 'X', 'INSTAGRAM'] as const
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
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

/**
 * A campaign publishes its landing page and nothing else. Only a site that holds nothing but that page, and was never published,
 * goes out as a whole: there is no other change in it to put live by accident.
 */
async function siteHoldsOnly(tx: Tx, tenantId: string, siteId: string, pageId: string): Promise<boolean> {
  const res = await tx.query<{ alone: boolean }>(
    `SELECT s.current_release_id IS NULL AND NOT EXISTS (SELECT 1 FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.id <> $3::uuid) AS alone
       FROM site s WHERE s.tenant_id = $1::uuid AND s.id = $2::uuid`,
    [tenantId, siteId, pageId],
  )
  return res.rows[0]?.alone === true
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
      readonly onlyTargetPage: boolean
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
      // the page names the wording that stopped the article
      for (const claim of Array.isArray(body.claims) ? body.claims.slice(0, 8) : []) target.searchParams.append('claim', String(claim).slice(0, 120))
      const pub = body.publishResult as Awaited<ReturnType<typeof runPublishRelease>> | undefined
      for (const [key, value] of Object.entries(pub ? publishBlockedParams(pub) : {})) target.searchParams.set(key, value)
      return NextResponse.redirect(target, 303)
    }
    return NextResponse.json(body, { status })
  }

  // inbox actions have one implementation, shared with /api/r3/interactions, including its role check
  if (INBOX_ACTIONS.has(action)) {
    const fields = new Map([...form].flatMap(([key, value]) => (typeof value === 'string' ? [[key, value] as const] : [])))
    const result = await executeF5InteractionAction(session, fields)
    if (!result.ok) return respondError(result.status, result.body)
    return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
  }

  const db = await getDb()

  // Taking an article off the site is the editor's page delete (same page.edit check); the next site publish removes it.
  if (action === 'remove_article_page') {
    const articleId = String(form.get('articleId') ?? '').trim()
    if (!UUID_RE.test(articleId)) return respondError(400, { code: 'invalid_article_id' })
    try {
      const found = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query<{ site_page_id: string | null }>(
          'SELECT site_page_id::text AS site_page_id FROM content_hub_article WHERE tenant_id = $1::uuid AND id = $2::uuid',
          [session.tenantId, articleId],
        ),
      )
      const pageId = found.rows[0]?.site_page_id
      if (!pageId) return respondError(404, { code: 'article_not_found' })
      await deleteSitePage(db, session, { pageId })
    } catch (error) {
      if (isAppError(error) && error.code === 'forbidden') return respondError(403, { code: 'forbidden' })
      throw error
    }
    return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
  }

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

  const detachUnliveArticlePageInTx = async (tx: Tx, articleId: string, sitePageId: string | null): Promise<void> => {
    if (!sitePageId) return
    const live = await findLiveReleasePage(tx, session.tenantId, sitePageId)
    if (live) return
    await tx.query('UPDATE content_hub_article SET site_page_id = NULL, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
      session.tenantId,
      articleId,
    ])
    await tx.query('DELETE FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, sitePageId])
  }

  const detachCapHeldDraftArticlePagesInTx = async (tx: Tx, excludeArticleId?: string): Promise<void> => {
    const draftsWithPage = await tx.query<{ id: string; site_page_id: string }>(
      `SELECT id::text AS id, site_page_id::text AS site_page_id
         FROM content_hub_article
        WHERE tenant_id = $1::uuid
          AND status = 'DRAFT'
          AND site_page_id IS NOT NULL
          AND ($2::uuid IS NULL OR id <> $2::uuid)`,
      [session.tenantId, excludeArticleId ?? null],
    )
    for (const r of draftsWithPage.rows) {
      await detachUnliveArticlePageInTx(tx, r.id, r.site_page_id)
    }
  }

  const syncSocialPostDraftRowInTx = async (tx: Tx, platform: string, nextBody: string, previousBody?: string | null): Promise<void> => {
    const candidates = previousBody && previousBody !== nextBody ? [nextBody, previousBody] : [nextBody]
    const found = await tx.query<{ id: string }>(
      `SELECT id::text AS id
         FROM social_post_draft
        WHERE tenant_id = $1::uuid
          AND platform = $2
          AND status = 'DRAFT'
          AND body = ANY($3::text[])
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1`,
      [session.tenantId, platform, candidates],
    )
    const existingId = found.rows[0]?.id
    if (existingId) {
      await tx.query('UPDATE social_post_draft SET body = $3, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        session.tenantId,
        existingId,
        nextBody,
      ])
    } else {
      await tx.query(`INSERT INTO social_post_draft (tenant_id, platform, body, status) VALUES ($1::uuid, $2, $3, 'DRAFT')`, [
        session.tenantId,
        platform,
        nextBody,
      ])
    }
  }

  const upsertArticleSocialPostsInTx = async (
    tx: Tx,
    articleId: string,
    drafts: readonly { readonly platform: string; readonly postCopy: string }[],
  ): Promise<void> => {
    const prevRes = await tx.query<{ platform: string; post_copy: string }>(
      'SELECT platform, post_copy FROM content_article_social_post WHERE tenant_id = $1::uuid AND article_id = $2::uuid',
      [session.tenantId, articleId],
    )
    const prevByPlatform = new Map(prevRes.rows.map((r) => [r.platform, r.post_copy]))

    for (const draft of drafts) {
      await tx.query(
        `INSERT INTO content_article_social_post (tenant_id, article_id, platform, post_copy, status)
         VALUES ($1::uuid, $2::uuid, $3, $4, 'DRAFT')
         ON CONFLICT (tenant_id, article_id, platform) DO UPDATE
           SET post_copy = EXCLUDED.post_copy,
               created_at = now()`,
        [session.tenantId, articleId, draft.platform, draft.postCopy],
      )
      await syncSocialPostDraftRowInTx(tx, draft.platform, draft.postCopy, prevByPlatform.get(draft.platform) ?? null)
    }
  }

  const refreshSplitSocialPostsOnPublishInTx = async (tx: Tx, articleId: string, row: ArticleRow): Promise<void> => {
    const existing = await tx.query<{ platform: string; post_copy: string }>(
      `SELECT platform, post_copy
         FROM content_article_social_post
        WHERE tenant_id = $1::uuid AND article_id = $2::uuid AND status = 'DRAFT'`,
      [session.tenantId, articleId],
    )
    if (existing.rows.length === 0) return

    const storefront = await readTenantStorefrontInfo(tx, session.tenantId)
    const liveDrafts = splitArticleIntoSocialPosts(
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
        isPublished: true,
      },
    )
    const existingByPlatform = new Map(existing.rows.map((r) => [r.platform, r.post_copy]))
    const toUpgrade = liveDrafts.filter((d) => {
      const prev = existingByPlatform.get(d.platform)
      return prev !== undefined && !prev.includes(`/resources/${row.slug}`)
    })
    if (toUpgrade.length > 0) {
      await upsertArticleSocialPostsInTx(tx, articleId, toUpgrade)
    }
  }

  const validateArticleReviewInputsInTx = async (
    tx: Tx,
    params: {
      readonly row: ArticleRow
      readonly factIds: readonly string[]
      readonly kbIds: readonly string[]
      readonly similarity: number
    },
  ): Promise<
    | {
        readonly ok: true
        readonly facts: Awaited<ReturnType<typeof loadUsableFacts>>
        readonly kbCitations: readonly CitedKbSnapshot[]
        readonly site: NonNullable<Awaited<ReturnType<typeof readTenantSite>>>
      }
    | { readonly ok: false }
  > => {
    const { row, factIds, kbIds, similarity } = params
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
    const claims = blockedClaims(article, facts, kbCitations)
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
    return { ok: true, facts, kbCitations, site }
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
    const validated = await validateArticleReviewInputsInTx(tx, { row, factIds, kbIds, similarity })
    if (!validated.ok) return { ok: false }

    const policy = await readContentPolicyInTx(tx, session.tenantId, articleId)
    if (row.status !== 'PUBLISHED' && policy.publishedThisMonthCount >= policy.monthlyCap) {
      await detachUnliveArticlePageInTx(tx, articleId, row.site_page_id)
      errorResp = { status: 409, body: { code: 'monthly_article_cap_reached', monthlyCap: policy.monthlyCap } }
      return { ok: false }
    }

    const article = articleContentOf(row)
    const page = buildArticlePage(article, validated.facts, validated.kbCitations)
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

    await saveArticleEvidenceInTx(tx, articleId, factIds, validated.kbCitations)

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

    return { ok: true, sitePageId, site: validated.site }
  }

  const readTenantDisplayNameInTx = async (tx: Tx): Promise<string | null> => {
    const res = await tx.query<{ legal_name: string | null; display_name_zh: string | null }>(
      'SELECT legal_name, display_name_zh FROM tenant WHERE id = $1::uuid LIMIT 1',
      [session.tenantId],
    )
    const row = res.rows[0]
    return (row?.legal_name ?? '').trim() || (row?.display_name_zh ?? '').trim() || null
  }

  const validateCampaignClaimsInTx = async (tx: Tx, texts: readonly string[]): Promise<boolean> => {
    const combined = texts.join('\n')
    if (findUnsafeSchemeLinks(combined).length > 0) {
      errorResp = { status: 409, body: { code: 'unsafe_link' } }
      return false
    }
    const facts = await loadUsableFacts(tx, session.tenantId, null)
    const claims = blockedCampaignClaims(texts, facts)
    if (claims.length > 0) {
      errorResp = { status: 409, body: { code: 'unsupported_claims', claims } }
      return false
    }
    return true
  }

  const run = async (tx: Tx): Promise<void> => {
    if (action === 'update_content_policy') {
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
      const updatedPolicy = await readContentPolicyInTx(tx, session.tenantId)
      if (updatedPolicy.publishedThisMonthCount >= updatedPolicy.monthlyCap) {
        await detachCapHeldDraftArticlePagesInTx(tx)
      }
    } else if (action === 'update_article_draft' || action === 'delete_article_draft') {
      // A draft the merchant has not put on the site: change its wording, or drop it with its unpublished page.
      const articleId = String(form.get('articleId') ?? '').trim()
      const row = UUID_RE.test(articleId) ? await lockArticle(tx, session.tenantId, articleId) : null
      if (!row) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
      if (row.status !== 'DRAFT' || (row.site_page_id && (await findLiveReleasePage(tx, session.tenantId, row.site_page_id)))) {
        errorResp = { status: 409, body: { code: 'article_published' } }
        return
      }
      if (action === 'delete_article_draft') {
        await detachUnliveArticlePageInTx(tx, articleId, row.site_page_id)
        await tx.query('DELETE FROM content_hub_article WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, articleId])
        return
      }
      const title = String(form.get('title') ?? '').trim()
      const summary = String(form.get('summary') ?? '').trim()
      if (title.length < 3 || title.length > 200 || summary.length < 5 || summary.length > 2000) {
        errorResp = { status: 400, body: { code: 'invalid_article_input' } }
        return
      }
      const bodyMarkdown = String(form.get('bodyMarkdown') ?? '').trim() || summary
      const article: ArticleContent = { ...articleContentOf(row), title, summary, bodyMarkdown }
      const contentSha = articleContentSha256(article)
      const twin = await tx.query('SELECT 1 FROM content_hub_article WHERE tenant_id = $1::uuid AND content_sha256 = $2 AND id <> $3::uuid', [
        session.tenantId,
        contentSha,
        articleId,
      ])
      if (twin.rows.length > 0) {
        errorResp = { status: 409, body: { code: 'duplicate_article' } }
        return
      }
      const shingles = computeArticleShingles(article)
      const similarity = await checkArticleUniqueness(tx, session.tenantId, shingles)
      // the old page and its translations carry the old wording, and the review was of the old text
      await detachUnliveArticlePageInTx(tx, articleId, row.site_page_id)
      await tx.query(
        `UPDATE content_hub_article
            SET title = $3, summary = $4, body_markdown = $5, content_sha256 = $6, shingles = $7::text[], uniqueness_similarity = $8,
                fact_verified = false, fact_verified_at = NULL, fact_verified_by = NULL, reviewed_content_sha256 = NULL,
                auto_publish_blocked_reason = NULL, updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, articleId, title, summary, bodyMarkdown, contentSha, shingles, similarity],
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

      await tx.query('SELECT id FROM content_hub_article WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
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
          if (unsafeArticleLinks(article).length > 0) {
            blockedReason = 'unsafe_link'
          } else if (blockedClaims(article, facts, pickedKb.map(toCitedKbSnapshot)).length > 0) {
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
        await detachUnliveArticlePageInTx(tx, articleId, row.site_page_id)
        errorResp = { status: 409, body: { code: 'monthly_article_cap_reached', monthlyCap: policy.monthlyCap } }
        return
      }

      const existingReleaseId = await findArticleLiveReleaseId(tx, session.tenantId, articleId, row.site_page_id, article)
      // "publish" after a language was added or translated needs a release, not only the mark
      const behind = action === 'one_click_publish_article' && row.site_page_id && (await liveLacksDraftLanguage(tx, session.tenantId, row.site_page_id))
      if (existingReleaseId && !behind) {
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
        await refreshSplitSocialPostsOnPublishInTx(tx, articleId, row)
        if (policy.publishedThisMonthCount + 1 >= policy.monthlyCap) {
          await detachCapHeldDraftArticlePagesInTx(tx, articleId)
        }
        return
      }

      if (action === 'review_publish_article') {
        errorResp = { status: 409, body: { code: 'article_release_required' } }
        return
      }

      const site = await readTenantSite(tx, session.tenantId)
      if (!site) {
        errorResp = { status: 409, body: { code: 'site_required' } }
        return
      }
      let activePageId = row.site_page_id
      if (!activePageId) {
        const rebuilt = await saveCitationsAndArticlePageInTx(tx, {
          articleId,
          row,
          factIds: citedIds,
          kbIds: citedKb.rows.map((r) => r.kb_entry_id),
          similarity,
          shingles,
        })
        if (!rebuilt.ok) return
        activePageId = rebuilt.sitePageId
      }
      await ensureHomeDraftForPublishInTx(tx, session, site, row.locale)
      const snap = await readPagePublishSnapshotInTx(tx, session.tenantId, activePageId, row.locale)
      if (!snap) {
        errorResp = { status: 409, body: { code: 'article_release_required' } }
        return
      }
      pendingPublishJob = {
        kind: 'article',
        articleId,
        trigger: 'MANUAL_CONFIRM',
        siteId: site.siteId,
        pageId: activePageId,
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
          isPublished: row.status === 'PUBLISHED',
        },
      )
      await upsertArticleSocialPostsInTx(tx, articleId, drafts)
    } else if (action === 'update_article_social_post') {
      const articleId = String(form.get('articleId') ?? '').trim()
      const platform = String(form.get('slot') ?? form.get('platform') ?? '')
        .trim()
        .toUpperCase()
      const postCopy = String(form.get('postCopy') ?? '').trim()
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if (!(ALLOWED_ARTICLE_SOCIAL_PLATFORMS as readonly string[]).includes(platform)) {
        errorResp = { status: 400, body: { code: 'invalid_social_platform' } }
        return
      }
      if (postCopy.length < 1 || postCopy.length > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_social_post_copy' } }
        return
      }
      const row = await lockArticle(tx, session.tenantId, articleId)
      if (!row) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
      await upsertArticleSocialPostsInTx(tx, articleId, [{ platform, postCopy }])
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
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message, assignee_id)
         VALUES ($1::uuid, 'WEB_FORM', $2, $3, $4, $5, $6, CASE WHEN app_own_inquiries_only() THEN app_user_id() END)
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
      const offerCta = String(form.get('offerCta') ?? '').trim() || 'Request a Quotation'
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
        const tenantName = await readTenantDisplayNameInTx(tx)
        const templatePage = buildCampaignLandingPage({
          templateKey,
          headline,
          campaignName,
          offerCta,
          startDate,
          endDate,
          tenantName,
        })
        if (!(await validateCampaignClaimsInTx(tx, [campaignName, headline, offerCta, extractPageDataVisibleText(templatePage)]))) {
          return
        }
        targetSite = await readTenantSite(tx, session.tenantId)
        if (targetSite) {
          const created = await createSitePageInTx(tx, session, {
            route: `/lp/${landingSlug}`,
            pageType: 'CUSTOM',
            locale: targetSite.defaultLocale,
            title: headline,
            templatePage,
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
        const onlyLanding = !(await siteHoldsOnly(tx, session.tenantId, targetSite.siteId, landingPageId))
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
            onlyTargetPage: onlyLanding,
          }
        }
      }
    } else if (action === 'update_campaign_draft') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      if (!UUID_RE.test(campaignId)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_id' } }
        return
      }
      const found = await tx.query<{
        campaign_name: string
        campaign_type: string
        landing_slug: string
        headline: string
        offer_cta: string
        utm_source: string
        utm_medium: string
        utm_campaign: string
        start_date: string | null
        end_date: string | null
        template_key: string
        landing_page_id: string | null
        status: string
      }>(
        `SELECT campaign_name, COALESCE(campaign_type, 'NEW_PRODUCT') AS campaign_type, landing_slug, headline, offer_cta,
                utm_source, utm_medium, utm_campaign, start_date::text AS start_date, end_date::text AS end_date,
                template_key, landing_page_id::text AS landing_page_id, status
           FROM marketing_campaign WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
        [session.tenantId, campaignId],
      )
      const campaign = found.rows[0]
      if (!campaign) {
        errorResp = { status: 404, body: { code: 'campaign_not_found' } }
        return
      }
      if (campaign.status === 'ACTIVE') {
        errorResp = { status: 409, body: { code: 'campaign_active_pause_first' } }
        return
      }
      const rawCampaignName = form.get('campaignName')
      const nextCampaignName = rawCampaignName !== null ? String(rawCampaignName).trim() : campaign.campaign_name
      if (nextCampaignName.length < 2 || nextCampaignName.length > 120) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_name' } }
        return
      }
      const nextHeadline = String(form.get('headline') ?? '').trim()
      if (nextHeadline.length < 1 || nextHeadline.length > 90) {
        errorResp = { status: 400, body: { code: 'invalid_headline' } }
        return
      }
      const nextOfferCta = String(form.get('offerCta') ?? '').trim() || 'Request a Quotation'
      if (nextOfferCta.length > 200) {
        errorResp = { status: 400, body: { code: 'invalid_offer_cta' } }
        return
      }

      const tplKey: CampaignTemplateKey =
        campaign.template_key === 'TRADE_SHOW_BOOTH' || campaign.template_key === 'SEASONAL_PROMO' ? campaign.template_key : 'PRODUCT_LAUNCH'
      const storefront = await readTenantStorefrontInfo(tx, session.tenantId)
      const socialBundle = buildCampaignSocialBundle({
        campaignName: nextCampaignName,
        campaignType: campaign.campaign_type,
        templateKey: tplKey,
        headline: nextHeadline,
        landingSlug: campaign.landing_slug,
        utmSource: campaign.utm_source,
        utmMedium: campaign.utm_medium,
        utmCampaign: campaign.utm_campaign,
        startDate: campaign.start_date ?? '',
        endDate: campaign.end_date ?? '',
        siteBaseUrl: storefront.siteBaseUrl,
      })

      await tx.query(
        `UPDATE marketing_campaign
            SET campaign_name = $3,
                headline = $4,
                offer_cta = $5,
                social_bundle = $6::jsonb,
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, campaignId, nextCampaignName, nextHeadline, nextOfferCta, JSON.stringify(socialBundle)],
      )

      if (campaign.landing_page_id) {
        const site = await readTenantSite(tx, session.tenantId)
        if (site) {
          const tenantName = await readTenantDisplayNameInTx(tx)
          const updatedPage = buildCampaignLandingPage({
            templateKey: tplKey,
            headline: nextHeadline,
            campaignName: nextCampaignName,
            offerCta: nextOfferCta,
            startDate: campaign.start_date,
            endDate: campaign.end_date,
            tenantName,
          })
          await replaceSitePageDraftInTx(tx, session, {
            pageId: campaign.landing_page_id,
            locale: site.defaultLocale,
            page: updatedPage,
          })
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
        start_date: string | null
        end_date: string | null
        landing_page_id: string | null
      }>(
        `SELECT campaign_name, landing_slug, headline, offer_cta, template_key,
                start_date::text AS start_date, end_date::text AS end_date,
                landing_page_id::text AS landing_page_id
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
      const tenantName = await readTenantDisplayNameInTx(tx)
      const templatePage = buildCampaignLandingPage({
        templateKey: tplKey,
        headline: campaign.headline,
        campaignName: campaign.campaign_name,
        offerCta: campaign.offer_cta,
        startDate: campaign.start_date,
        endDate: campaign.end_date,
        tenantName,
      })
      if (!(await validateCampaignClaimsInTx(tx, [campaign.campaign_name, campaign.headline, campaign.offer_cta, extractPageDataVisibleText(templatePage)]))) {
        return
      }
      const created = await createSitePageInTx(tx, session, {
        route: `/lp/${campaign.landing_slug}`,
        pageType: 'CUSTOM',
        locale: site.defaultLocale,
        title: campaign.headline,
        templatePage,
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
        start_date: string | null
        end_date: string | null
        landing_page_id: string | null
      }>(
        `SELECT (campaign_type IS NOT NULL AND objective IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL) AS complete,
                campaign_name, landing_slug, headline, offer_cta, template_key,
                start_date::text AS start_date, end_date::text AS end_date,
                landing_page_id::text AS landing_page_id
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
        const tenantName = await readTenantDisplayNameInTx(tx)
        const templatePage = buildCampaignLandingPage({
          templateKey: tplKey,
          headline: campaign.headline,
          campaignName: campaign.campaign_name,
          offerCta: campaign.offer_cta,
          startDate: campaign.start_date,
          endDate: campaign.end_date,
          tenantName,
        })
        if (
          !(await validateCampaignClaimsInTx(tx, [campaign.campaign_name, campaign.headline, campaign.offer_cta, extractPageDataVisibleText(templatePage)]))
        ) {
          return
        }
        const created = await createSitePageInTx(tx, session, {
          route: `/lp/${campaign.landing_slug}`,
          pageType: 'CUSTOM',
          locale: site.defaultLocale,
          title: campaign.headline,
          templatePage,
        })
        landingPageId = created.pageId
        await tx.query('UPDATE marketing_campaign SET landing_page_id = $3::uuid, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          campaignId,
          landingPageId,
        ])
      } else {
        const existingSnap = await readPagePublishSnapshotInTx(tx, session.tenantId, landingPageId, site.defaultLocale)
        const liveExisting = existingSnap ? null : await findLiveReleasePage(tx, session.tenantId, landingPageId)
        const pageForCheck = existingSnap?.page ?? liveExisting?.document ?? null
        if (
          !(await validateCampaignClaimsInTx(tx, [
            campaign.campaign_name,
            campaign.headline,
            campaign.offer_cta,
            ...(pageForCheck ? [extractPageDataVisibleText(pageForCheck)] : []),
          ]))
        ) {
          return
        }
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

      const onlyLanding = !(await siteHoldsOnly(tx, session.tenantId, site.siteId, landingPageId))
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
        onlyTargetPage: onlyLanding,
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
      const found = await tx.query<{
        complete: boolean
        campaign_name: string
        headline: string
        offer_cta: string
        landing_page_id: string | null
      }>(
        `SELECT (campaign_type IS NOT NULL AND objective IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL) AS complete,
                campaign_name, headline, offer_cta,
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
        if (
          !(await validateCampaignClaimsInTx(tx, [campaign.campaign_name, campaign.headline, campaign.offer_cta, extractPageDataVisibleText(live.document)]))
        ) {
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
    // recording a lead creates an inquiry, so it takes the same right as converting an interaction into one
    if (action === 'capture_article_lead' && !(await canOperateInbox(tx, session.tenantId))) {
      errorResp = { status: 403, body: { code: 'forbidden_role' } }
      return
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
        onlyTargetPage: job.kind === 'campaign' && job.onlyTargetPage,
        publishingArticlePageId: job.kind === 'article' ? job.pageId : undefined,
      })
    } catch (err) {
      if (job.kind === 'article') {
        await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
          await detachUnliveArticlePageInTx(tx, job.articleId, job.pageId)
          if (job.holdAsDraftOnFailure) {
            await tx.query(
              `UPDATE content_hub_article
                  SET auto_publish_blocked_reason = 'site_publish_failed', updated_at = now()
                WHERE tenant_id = $1::uuid AND id = $2::uuid`,
              [session.tenantId, job.articleId],
            )
          }
        })
      }
      if (job.holdAsDraftOnFailure) {
        const target = new URL(safeReturn, url.origin)
        if (wantsHtmlNavigation && job.kind === 'campaign') target.searchParams.set('notice', 'draft_saved_publish_pending')
        return NextResponse.redirect(target, 303)
      }
      throw err
    }

    if (!pub.ok) {
      const untranslated = pub.code === 'validation_failed' && Boolean(pub.untranslated?.length)
      if (job.kind === 'article') {
        await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
          // the merchant asked for this publish: the page stays as a draft, so it is listed for translation
          if (!untranslated || job.holdAsDraftOnFailure) await detachUnliveArticlePageInTx(tx, job.articleId, job.pageId)
          if (job.holdAsDraftOnFailure) {
            await tx.query(
              `UPDATE content_hub_article
                  SET auto_publish_blocked_reason = $3, updated_at = now()
                WHERE tenant_id = $1::uuid AND id = $2::uuid`,
              [session.tenantId, job.articleId, untranslated ? 'translation_missing' : `site_publish_${pub.code}`],
            )
          }
        })
      }
      if (job.holdAsDraftOnFailure) {
        const target = new URL(safeReturn, url.origin)
        if (wantsHtmlNavigation && job.kind === 'campaign') {
          target.searchParams.set('notice', pub.code === 'live_site_required' ? 'draft_saved_publish_site_first' : 'draft_saved_publish_pending')
        }
        return NextResponse.redirect(target, 303)
      }
      return respondError(409, {
        code:
          pub.code === 'legal_reconsent_required' || pub.code === 'live_site_required'
            ? pub.code
            : untranslated
              ? 'translation_missing'
              : 'site_publish_failed',
        publishResult: pub,
      })
    }

    // G6-03: this publish goes live without the editor's publish action, so it pushes the event itself
    fireAndForgetTenantWebhookEvent({ db, session, eventType: 'site.published', payload: { releaseId: pub.releaseId, versionNumber: pub.version } })

    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      if (job.kind === 'article') {
        const row = await lockArticle(tx, session.tenantId, job.articleId)
        if (!row) {
          errorResp = { status: 404, body: { code: 'article_not_found' } }
          return
        }
        const policy = await readContentPolicyInTx(tx, session.tenantId, job.articleId)
        if (policy.publishedThisMonthCount >= policy.monthlyCap) {
          await detachUnliveArticlePageInTx(tx, job.articleId, row.site_page_id)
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
        await refreshSplitSocialPostsOnPublishInTx(tx, job.articleId, row)
        if (policy.publishedThisMonthCount + 1 >= policy.monthlyCap) {
          await detachCapHeldDraftArticlePagesInTx(tx, job.articleId)
        }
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
    // the same release may have put other reviewed drafts live
    await markLiveArticlesPublished(db, session)

    if (errorResp) {
      const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
      return respondError(err.status, err.body)
    }
  }

  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
