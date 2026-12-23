import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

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
  const action = String(form.get('action') ?? '')
  const returnTo = String(form.get('returnTo') ?? '/marketing')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/marketing'

  const db = await getDb()
  let validationError: { code: string } | null = null
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if (action === 'create_interaction') {
      const platform = String(form.get('platform') ?? 'LINKEDIN').toUpperCase()
      const kind = String(form.get('interactionKind') ?? 'COMMENT').toUpperCase()
      const sender = String(form.get('senderDisplayName') ?? '').trim() || 'European Lighting Buyer'
      const handle = String(form.get('senderHandle') ?? '').trim() || '@buyer-inquiry'
      const bodyText = String(form.get('bodyText') ?? '').trim()
      const intentTier = /price|moq|quote|sample|ies|catalog/i.test(bodyText) ? 'HIGH_INTENT' : 'QUESTION'
      if (bodyText.length >= 2) {
        await tx.query(
          `INSERT INTO social_interaction (tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text, intent_tier, ai_reply_draft)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            session.tenantId,
            ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'].includes(platform) ? platform : 'LINKEDIN',
            ['COMMENT', 'DIRECT_MESSAGE', 'MENTION'].includes(kind) ? kind : 'COMMENT',
            handle,
            sender,
            bodyText,
            intentTier,
            'Thank you for reaching out! All photometric specs are verified in our Fact Ledger. Could you share your target quantity and destination port so our engineering sales team can send a formal quotation?',
          ],
        )
      }
    } else if (action === 'convert_to_inquiry') {
      const interactionId = String(form.get('interactionId') ?? '').trim()
      if (interactionId) {
        const row = await tx.query<{ sender_display_name: string; body_text: string; platform: string }>(
          'SELECT sender_display_name, body_text, platform FROM social_interaction WHERE tenant_id = $1 AND id = $2',
          [session.tenantId, interactionId],
        )
        const item = row.rows[0]
        if (item) {
          const inq = await tx.query<{ id: string }>(
            `INSERT INTO inquiry (tenant_id, channel, buyer_name, subject, message)
             VALUES ($1, 'MANUAL', $2, $3, $4)
             RETURNING id`,
            [session.tenantId, item.sender_display_name, `[${item.platform}] Social Lead Conversion`, item.body_text],
          )
          await tx.query(
            "UPDATE social_interaction SET status = 'CONVERTED_INQUIRY', converted_inquiry_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2",
            [session.tenantId, interactionId, inq.rows[0]?.id ?? null],
          )
        }
      }
    } else if (action === 'create_rule') {
      const ruleName = String(form.get('ruleName') ?? '').trim()
      const keywordPattern = String(form.get('keywordPattern') ?? '').trim()
      const actionKind = String(form.get('actionKind') ?? 'FLAG_HIGH_INTENT')
      if (ruleName && keywordPattern) {
        await tx.query(
          `INSERT INTO social_interaction_rule (tenant_id, rule_name, keyword_pattern, action_kind)
           VALUES ($1, $2, $3, $4)`,
          [session.tenantId, ruleName, keywordPattern, ['DRAFT_REPLY', 'FLAG_HIGH_INTENT', 'HIDE_SPAM'].includes(actionKind) ? actionKind : 'FLAG_HIGH_INTENT'],
        )
      }
    } else if (action === 'create_article') {
      const title = String(form.get('title') ?? '').trim()
      const contentKind = String(form.get('contentKind') ?? 'TECHNICAL_ARTICLE')
      const summary = String(form.get('summary') ?? '').trim()
      const bodyMarkdown = String(form.get('bodyMarkdown') ?? '').trim() || summary
      const gatedDownload = form.get('gatedDownload') === 'on'
      if (title && summary) {
        const slugBase =
          title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32) || 'b2b-guide'
        const slug = `${slugBase}-${Date.now().toString(36).slice(-4)}`
        await tx.query(
          `INSERT INTO content_hub_article (tenant_id, content_kind, slug, locale, title, summary, body_markdown, gated_download, status, published_at)
           VALUES ($1, $2, $3, 'en', $4, $5, $6, $7, 'PUBLISHED', now())`,
          [
            session.tenantId,
            ['TECHNICAL_ARTICLE', 'APPLICATION_NOTE', 'CASE_STUDY', 'WHITEPAPER', 'FAQ_CLUSTER'].includes(contentKind) ? contentKind : 'TECHNICAL_ARTICLE',
            slug,
            title,
            summary,
            bodyMarkdown,
            gatedDownload,
          ],
        )
      }
    } else if (action === 'create_campaign') {
      const campaignName = String(form.get('campaignName') ?? '').trim()
      const channel = String(form.get('channel') ?? 'GOOGLE_ADS')
        .trim()
        .toUpperCase()
      const allowedChannels = ['GOOGLE_ADS', 'LINKEDIN_ADS', 'META_ADS', 'EMAIL_CAMPAIGN', 'TRADE_MEDIA']
      if (campaignName.length < 2 || campaignName.length > 120) {
        validationError = { code: 'invalid_campaign_name' }
        return
      }
      if (!allowedChannels.includes(channel)) {
        validationError = { code: 'invalid_campaign_channel' }
        return
      }
      const rawBudget = String(form.get('budgetUsd') ?? '0').trim()
      const budgetUsd = rawBudget === '' ? 0 : Number(rawBudget)
      if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
        validationError = { code: 'invalid_budget' }
        return
      }
      const parseStrictIsoDate = (raw: string): string | null => {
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
      const rawStart = String(form.get('startDate') ?? '').trim()
      const rawEnd = String(form.get('endDate') ?? '').trim()
      const startDate = rawStart ? parseStrictIsoDate(rawStart) : null
      const endDate = rawEnd ? parseStrictIsoDate(rawEnd) : null
      if ((rawStart && !startDate) || (rawEnd && !endDate)) {
        validationError = { code: 'invalid_date_range' }
        return
      }
      if (startDate && endDate && endDate < startDate) {
        validationError = { code: 'invalid_date_range' }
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
        `INSERT INTO marketing_campaign (tenant_id, campaign_name, channel, landing_slug, headline, offer_cta, utm_source, utm_medium, utm_campaign, budget_minor, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, 'Request Engineering Quote & Photometric Files', $6, 'cpc', $7, $8, $9::date, $10::date)`,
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
        ],
      )
    }
  })

  if (validationError) {
    return NextResponse.json(validationError, { status: 400 })
  }
  return NextResponse.redirect(new URL(safeReturn, url.origin), 303)
}
