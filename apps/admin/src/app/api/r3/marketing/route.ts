import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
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

function defaultCampaignTypeForChannel(channel: string): string {
  if (channel === 'LINKEDIN_ADS' || channel === 'META_ADS') return 'PAID_SOCIAL'
  if (channel === 'TRADE_MEDIA') return 'TRADE_DIRECTORY'
  if (channel === 'EMAIL_CAMPAIGN') return 'EMAIL_NURTURE'
  return 'PAID_SEARCH'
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
                intent_tier, status, ai_reply_draft, converted_inquiry_id, approved_at, delivery_receipt_ref, delivered_at, received_at, updated_at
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
                lead_capture_count, status, published_at, updated_at
           FROM content_hub_article
          WHERE tenant_id = $1::uuid
          ORDER BY updated_at DESC
          LIMIT 50`,
        [session.tenantId],
      ),
      tx.query<Record<string, unknown>>(
        `SELECT id, campaign_name, channel, campaign_type, objective, landing_slug, headline, offer_cta,
                utm_source, utm_medium, utm_campaign,
                budget_minor::text AS budget_minor, spend_minor::text AS spend_minor, currency,
                visits_count, inquiries_count, quoted_value_minor::text AS quoted_value_minor, status,
                start_date::text AS start_date, end_date::text AS end_date
           FROM marketing_campaign
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 50`,
        [session.tenantId],
      ),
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
  const url = new URL(request.url)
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

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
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

      const rulesRes = await tx.query<{ keyword_pattern: string; action_kind: string }>(
        `SELECT keyword_pattern, action_kind
           FROM social_interaction_rule
          WHERE tenant_id = $1::uuid AND enabled = true
          ORDER BY created_at DESC
          LIMIT 25`,
        [session.tenantId],
      )

      let matchedAction: string | null = null
      const lowerBody = bodyText.toLowerCase()
      for (const rule of rulesRes.rows) {
        const keywords = rule.keyword_pattern
          .split(',')
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k.length > 0)
        if (keywords.some((kw) => lowerBody.includes(kw))) {
          matchedAction = rule.action_kind
          break
        }
      }

      const intentTier =
        matchedAction === 'HIDE_SPAM'
          ? 'SPAM'
          : matchedAction === 'FLAG_HIGH_INTENT' || /price|moq|quote|sample|ies|catalog/i.test(bodyText)
            ? 'HIGH_INTENT'
            : 'QUESTION'
      const status = matchedAction === 'HIDE_SPAM' ? 'HIDDEN' : 'DRAFTED'
      const aiReplyDraft =
        matchedAction === 'HIDE_SPAM'
          ? null
          : 'Thank you for reaching out! All photometric specs are verified in our Fact Ledger. Could you share your target quantity and destination port so our engineering sales team can send a formal quotation?'

      await tx.query(
        `INSERT INTO social_interaction (tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text, intent_tier, status, ai_reply_draft)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [session.tenantId, platform, kind, handle.slice(0, 120), sender, bodyText, intentTier, status, aiReplyDraft],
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
           gated_download, fact_verified, status, published_at
         )
         VALUES ($1::uuid, $2, $3, 'en', $4, $5, $6, $7, false, 'DRAFT', NULL)`,
        [session.tenantId, contentKind, slug, title, summary, bodyMarkdown, gatedDownload],
      )
    } else if (action === 'review_publish_article') {
      const articleId = String(form.get('articleId') ?? '').trim()
      const confirmed = String(form.get('confirmFactVerified') ?? '')
        .trim()
        .toLowerCase()
      if (!UUID_RE.test(articleId)) {
        errorResp = { status: 400, body: { code: 'invalid_article_id' } }
        return
      }
      if (confirmed !== 'true' && confirmed !== '1' && confirmed !== 'on') {
        errorResp = { status: 400, body: { code: 'fact_verification_required' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE content_hub_article
            SET fact_verified = true,
                fact_verified_at = now(),
                fact_verified_by = $3::uuid,
                status = 'PUBLISHED',
                published_at = COALESCE(published_at, now()),
                updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id`,
        [session.tenantId, articleId, session.userId],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'article_not_found' } }
        return
      }
    } else if (action === 'capture_article_lead') {
      // Dot5 #1866: enforce gated_download=true + PUBLISHED/fact_verified, link live site release if present, and deduplicate idempotently per (article, buyerEmail).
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
      if (rawReleaseId && !UUID_RE.test(rawReleaseId)) {
        errorResp = { status: 400, body: { code: 'invalid_release_id' } }
        return
      }

      const artRes = await tx.query<{
        title: string
        gated_download: boolean
        fact_verified: boolean
        status: string
      }>(
        `SELECT title, gated_download, fact_verified, status
           FROM content_hub_article
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, articleId],
      )
      const art = artRes.rows[0]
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

      let linkedReleaseId: string | null = null
      if (rawReleaseId) {
        const relRes = await tx.query<{ id: string }>('SELECT id::text AS id FROM site_release WHERE tenant_id = $1::uuid AND id = $2::uuid LIMIT 1', [
          session.tenantId,
          rawReleaseId,
        ])
        if (relRes.rows.length === 0) {
          errorResp = { status: 404, body: { code: 'release_not_found' } }
          return
        }
        linkedReleaseId = relRes.rows[0]?.id ?? null
      } else {
        const activeRelRes = await tx.query<{ release_id: string | null }>(
          'SELECT current_release_id::text AS release_id FROM site WHERE tenant_id = $1::uuid AND current_release_id IS NOT NULL ORDER BY created_at ASC LIMIT 1',
          [session.tenantId],
        )
        linkedReleaseId = activeRelRes.rows[0]?.release_id ?? null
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
          `Downloaded gated technical resource: ${art.title}${linkedReleaseId ? ` (release=${linkedReleaseId})` : ''}`,
        ],
      )
      const inquiryId = inqRes.rows[0]?.id
      if (!inquiryId) {
        throw new Error('inquiry insert returned no id')
      }

      await tx.query(
        `INSERT INTO content_gated_lead_capture (tenant_id, article_id, release_id, buyer_email_norm, inquiry_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid)`,
        [session.tenantId, articleId, linkedReleaseId, buyerEmail, inquiryId],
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

      const rawCampaignType = String(form.get('campaignType') ?? '')
        .trim()
        .toUpperCase()
      const campaignType = rawCampaignType || defaultCampaignTypeForChannel(channel)
      if (!(ALLOWED_CAMPAIGN_TYPES as readonly string[]).includes(campaignType)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_type' } }
        return
      }

      const rawObjective = String(form.get('objective') ?? '')
        .trim()
        .toUpperCase()
      const objective = rawObjective || 'RFQ_LEAD_GEN'
      if (!(ALLOWED_CAMPAIGN_OBJECTIVES as readonly string[]).includes(objective)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_objective' } }
        return
      }

      const headline = String(form.get('headline') ?? '').trim() || campaignName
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
    } else if (action === 'update_campaign_status') {
      const campaignId = String(form.get('campaignId') ?? '').trim()
      const nextStatus = String(form.get('status') ?? '')
        .trim()
        .toUpperCase()
      if (!UUID_RE.test(campaignId) || !(ALLOWED_CAMPAIGN_STATUSES as readonly string[]).includes(nextStatus)) {
        errorResp = { status: 400, body: { code: 'invalid_campaign_status_update' } }
        return
      }
      const updated = await tx.query<{ id: string }>(
        `UPDATE marketing_campaign
            SET status = $3, updated_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id`,
        [session.tenantId, campaignId, nextStatus],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'campaign_not_found' } }
        return
      }
    } else {
      errorResp = { status: 400, body: { code: 'unknown_marketing_action' } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown> } = errorResp
    return NextResponse.json(err.body, { status: err.status })
  }
  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
