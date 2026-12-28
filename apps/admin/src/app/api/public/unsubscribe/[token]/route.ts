import { NextResponse } from 'next/server'
import { verifyOutreachUnsubscribeToken } from '@/server/d6-f7-operations-pg'
import { getDb } from '@/server/db'
import { browserLanguage, UNSUBSCRIBE_WORDS, type UnsubscribeLanguage } from '@/server/unsubscribe-page-text'

export const dynamic = 'force-dynamic'

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function renderUnsubscribeHtml(params: {
  readonly state: 'done' | 'already' | 'invalid'
  readonly language: UnsubscribeLanguage
  readonly email?: string
}): Response {
  const ok = params.state !== 'invalid'
  const { title, badge, heading, detail: template } = UNSUBSCRIBE_WORDS[params.language][params.state]
  const detail = template.replace('{email}', () => params.email ?? '')

  const html = `<!doctype html>
<html lang="${params.language}"${params.language === 'ar' ? ' dir="rtl"' : ''}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 48px 16px;">
  <main style="max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px;">
    <p style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: ${ok ? '#15803d' : '#b91c1c'}; margin: 0 0 8px;">
      ${escapeHtml(badge)}
    </p>
    <h1 style="font-size: 22px; margin: 0 0 16px;">${escapeHtml(heading)}</h1>
    <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0;">${escapeHtml(detail)}</p>
  </main>
</body>
</html>`

  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}

async function applyVerifiedUnsubscribe(token: string): Promise<{
  readonly valid: boolean
  readonly email?: string
  readonly language?: UnsubscribeLanguage
  readonly newlySuppressed?: boolean
}> {
  const claims = verifyOutreachUnsubscribeToken(token)
  if (!claims) {
    return { valid: false }
  }
  const db = await getDb()
  const res = await db.asAuth({}, (tx) =>
    tx.query<{ newly_suppressed: boolean }>('SELECT f7_public_unsubscribe_contact($1::uuid, $2::uuid, $3) AS newly_suppressed', [
      claims.tenantId,
      claims.sequenceId,
      claims.email,
    ]),
  )
  return {
    valid: true,
    email: claims.email,
    ...(claims.language ? { language: claims.language } : {}),
    newlySuppressed: Boolean(res.rows[0]?.newly_suppressed),
  }
}

export async function GET(request: Request, context: { readonly params: Promise<{ readonly token: string }> }): Promise<Response> {
  const { token } = await context.params
  const decodedToken = decodeURIComponent(token ?? '')
  const outcome = await applyVerifiedUnsubscribe(decodedToken)
  // the mail's language, else the browser's; a link that does not verify says nothing about any mail
  const language = outcome.language ?? browserLanguage(request.headers.get('accept-language'))
  if (!outcome.valid) {
    return renderUnsubscribeHtml({ state: 'invalid', language })
  }
  return renderUnsubscribeHtml({ state: outcome.newlySuppressed ? 'done' : 'already', language, ...(outcome.email ? { email: outcome.email } : {}) })
}

export async function POST(_request: Request, context: { readonly params: Promise<{ readonly token: string }> }): Promise<Response> {
  const { token } = await context.params
  const decodedToken = decodeURIComponent(token ?? '')
  const outcome = await applyVerifiedUnsubscribe(decodedToken)
  if (!outcome.valid) {
    return NextResponse.json({ ok: false, code: 'invalid_unsubscribe_token' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }
  return NextResponse.json(
    {
      ok: true,
      unsubscribed: true,
      email: outcome.email,
      newlySuppressed: outcome.newlySuppressed,
    },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } },
  )
}
