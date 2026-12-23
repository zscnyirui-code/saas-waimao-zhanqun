import { publicUrl } from '@platform/access-gate'
import { AppError, type SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { createSitePageInTx, replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import {
  type ArticleContent,
  articleContentSha256,
  buildArticlePage,
  findArticleLiveReleaseId,
  findLiveReleasePage,
  loadUsableFacts,
  readTenantSite,
  unsupportedClaims,
} from '@/server/marketing-evidence'
import { CAMPAIGN_ROWS_SQL } from '@/server/r3-marketing-store'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ALLOWED_PLATFORMS = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'] as const
const ALLOWED_INTERACTION_KINDS = ['COMMENT', 'DIRECT_MESSAGE', 'MENTION'] as const
const ALLOWED_RULE_ACTIONS = ['DRAFT_REPLY', 'FLAG_HIGH_INTENT', 'HIDE_SPAM'] as const
const ALLOWED_CONTENT_KINDS = ['TECHNICAL_ARTICLE', 'APPLICATION_NOTE', 'CASE_STUDY', 'WHITEPAPER', 'FAQ_CLUSTER'] as const
const ALLOWED_CAMPAIGN_CHANNELS = ['GOOGLE_ADS', 'LINKEDIN_ADS', 'META_ADS', 'EMAIL_CAMPAIGN', 'TRADE_MEDIA'] as const
const ALLOWED_CAMPAIGN_TYPES = ['PAID_SEARCH', 'PAID_SOCIAL', 'TRADE_DIRECTORY', 'EMAIL_NURTURE', 'EVENT_PROMO'] as const
const ALLOWED_CAMPAIGN_OBJECTIVES = ['RFQ_LEAD_GEN', 'SAMPLE_REQUEST', 'WHITEPAPER_DOWNLOAD', 'CATALOG_INQUIRY'] as const
const ALLOWED_CAMPAIGN_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED'] as const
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
            site_page_id::text AS site_page_id, reviewed_content_sha256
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

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const db = await getDb()
  const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const [interactions, rules, articles, campaigns] = await Promise.all([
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
                site_page_id, published_release_id, lead_capture_count, status, published_at, updated_at
           FROM content_hub_article
          WHERE tenant_id = $1::uuid
          ORDER BY updated_at DESC
          LIMIT 50`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(CAMPAIGN_ROWS_SQL, [session.tenantId]),
    ])

    return {
      outboundDeliveryEnabled: false,
      interactions: interactions.rows,
      rules: rules.rows,
      articles: articles.rows,
      campaigns: campaigns.rows,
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

  const form = await request.formData()
  const action = String(form.get('action') ?? '').trim()
  const returnTo = String(form.get('returnTo') ?? '/marketing')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/marketing'

  const db = await getDb()
  let errorResp: { readonly status: number; readonly body: Record<string, unknown> } | null = null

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
    } else if (action === 'create_article') {
      // Dot5 #1866: initial save MUST preserve DRAFT and fact_verified=false with published_at=NULL until explicit review.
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
      const locale = String(form.get('locale') ?? 'en').trim()
      if (!(ALLOWED_CONTENT_LOCALES as readonly string[]).includes(locale)) {
        errorResp = { status: 400, body: { code: 'invalid_locale' } }
        return
      }
      if (title.length < 3 || title.length > 200 || summary.length < 5 || summary.length > 2000) {
        errorResp = { status: 400, body: { code: 'invalid_article_input' } }
        return
      }

      const slugBase =
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 32) || 'b2b-guide'
      const slug = `${slugBase}-${Date.now().toString(36).slice(-4)}`
      await tx.query(
        `INSERT INTO content_hub_article (
           tenant_id, content_kind, slug, locale, title, summary, body_markdown,
           gated_download, fact_verified, status, published_at, content_sha256
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, false, 'DRAFT', NULL, $9)
         ON CONFLICT (tenant_id, content_sha256) WHERE content_sha256 IS NOT NULL DO NOTHING`,
        [
          session.tenantId,
          contentKind,
          slug,
          locale,
          title,
          summary,
          bodyMarkdown,
          gatedDownload,
          articleContentSha256({ contentKind, locale, title, summary, bodyMarkdown, gatedDownload }),
        ],
      )
    } else if (action === 'review_article_facts') {
      const articleId = String(form.get('articleId') ?? '').trim()
      const factIds = [...new Set(form.getAll('factIds').map((v) => String(v).trim().toLowerCase()))]
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if (factIds.length === 0 || factIds.length > 60 || !factIds.every((id) => UUID_RE.test(id))) {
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
      const facts = await loadUsableFacts(tx, session.tenantId, factIds)
      if (facts.length !== factIds.length) {
        errorResp = { status: 409, body: { code: 'fact_not_confirmed' } }
        return
      }
      const article = articleContentOf(row)
      const claims = unsupportedClaims(article, facts)
      if (claims.length > 0) {
        errorResp = { status: 409, body: { code: 'unsupported_claims', claims } }
        return
      }
      const site = await readTenantSite(tx, session.tenantId)
      if (!site) {
        errorResp = { status: 409, body: { code: 'site_required' } }
        return
      }
      if (!site.locales.includes(row.locale)) {
        errorResp = { status: 409, body: { code: 'locale_not_enabled' } }
        return
      }

      // 页面到这一步才生成：整站发布会带上所有已保存页面，没审核过的文章不能先有页面
      const page = buildArticlePage(article, facts)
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
      await tx.query('DELETE FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid', [session.tenantId, articleId])
      await tx.query(
        `INSERT INTO content_article_fact (tenant_id, article_id, fact_id, attribute_key, value_snapshot, unit, fact_confirmed_at)
         SELECT tenant_id, $2::uuid, id, attribute_key, value, unit, confirmed_at
           FROM fact WHERE tenant_id = $1::uuid AND id = ANY($3::uuid[])`,
        [session.tenantId, articleId, factIds],
      )
      await tx.query(
        `UPDATE content_hub_article
            SET fact_verified = true, fact_verified_at = now(), fact_verified_by = $3::uuid,
                reviewed_content_sha256 = $4, site_page_id = $5::uuid,
                status = 'DRAFT', published_at = NULL, published_release_id = NULL, updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, articleId, session.userId, articleContentSha256(article), sitePageId],
      )
    } else if (action === 'review_publish_article') {
      const articleId = String(form.get('articleId') ?? '').trim()
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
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
      if (!row.fact_verified || row.reviewed_content_sha256 !== articleContentSha256(article)) {
        errorResp = { status: 409, body: { code: 'fact_review_required' } }
        return
      }
      const cited = await tx.query<{ fact_id: string }>(
        'SELECT fact_id::text AS fact_id FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid',
        [session.tenantId, articleId],
      )
      const citedIds = cited.rows.map((r) => r.fact_id)
      if (citedIds.length === 0 || (await loadUsableFacts(tx, session.tenantId, citedIds)).length !== citedIds.length) {
        errorResp = { status: 409, body: { code: 'fact_evidence_stale' } }
        return
      }
      const releaseId = await findArticleLiveReleaseId(tx, session.tenantId, articleId, row.site_page_id, article)
      if (!releaseId) {
        errorResp = { status: 409, body: { code: 'article_release_required' } }
        return
      }
      await tx.query(
        `UPDATE content_hub_article
            SET status = 'PUBLISHED', published_at = COALESCE(published_at, now()), published_release_id = $3::uuid, updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, articleId, releaseId],
      )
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

      const headline = String(form.get('headline') ?? '').trim() || campaignName.slice(0, 90)
      if (headline.length > 90) {
        errorResp = { status: 400, body: { code: 'invalid_headline' } }
        return
      }
      const utmSource = String(form.get('utmSource') ?? 'google')
        .trim()
        .toLowerCase()
      const utmCampaign = String(form.get('utmCampaign') ?? 'q1-export')
        .trim()
        .toLowerCase()
      const landingSlug = `lp-${utmCampaign.replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`.replace(/--+/g, '-').toLowerCase()
      await tx.query(
        `INSERT INTO marketing_campaign (
           tenant_id, campaign_name, channel, landing_slug, headline, offer_cta,
           utm_source, utm_medium, utm_campaign, budget_minor, start_date, end_date,
           campaign_type, objective, status
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, 'Request Engineering Quote & Photometric Files',
           $6, 'cpc', $7, $8, $9::date, $10::date, $11, $12, 'DRAFT'
         )`,
        [
          session.tenantId,
          campaignName,
          channel,
          landingSlug,
          headline,
          utmSource || 'google',
          utmCampaign || 'export-launch',
          Math.round(budgetUsd * 100),
          startDate,
          endDate,
          campaignType,
          objective,
        ],
      )
    } else if (action === 'create_campaign_landing') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      if (!UUID_RE.test(campaignId)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_id' } }
        return
      }
      const found = await tx.query<{ landing_slug: string; headline: string; landing_page_id: string | null }>(
        `SELECT landing_slug, headline, landing_page_id::text AS landing_page_id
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
      const created = await createSitePageInTx(tx, session, {
        route: `/lp/${campaign.landing_slug}`,
        pageType: 'CUSTOM',
        locale: site.defaultLocale,
        title: campaign.headline,
      })
      await tx.query('UPDATE marketing_campaign SET landing_page_id = $3::uuid, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        session.tenantId,
        campaignId,
        created.pageId,
      ])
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
  try {
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, run)
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ code: e.code, message: e.message }, { status: e.status })
    // 同事正开着这个页面的编辑锁
    if ((e as { code?: string } | null)?.code === '55P03') return NextResponse.json({ code: 'page_locked' }, { status: 409 })
    throw e
  }

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
    return NextResponse.json(err.body, { status: err.status })
  }
  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
