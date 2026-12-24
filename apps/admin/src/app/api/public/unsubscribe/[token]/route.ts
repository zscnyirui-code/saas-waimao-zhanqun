import { NextResponse } from 'next/server'
import { verifyOutreachUnsubscribeToken } from '@/server/d6-f7-operations-pg'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function renderUnsubscribeHtml(params: { readonly ok: boolean; readonly status: number; readonly email?: string }): Response {
  const title = params.ok ? 'Unsubscribed Successfully · 已成功退订' : 'Invalid Unsubscribe Link · 退订链接无效'
  const headingEn = params.ok ? 'You have been unsubscribed' : 'Invalid or expired unsubscribe link'
  const headingZh = params.ok ? '您已成功退订邮件跟进' : '退订链接无效或签名校验未通过'
  const detailEn = params.ok
    ? `Address ${params.email ?? ''} has been immediately added to this merchant's permanent do-not-send suppression list.`
    : 'This unsubscribe token could not be verified. No changes were made.'
  const detailZh = params.ok
    ? `邮箱 ${params.email ?? ''} 已立即写入该商户的全局退订抑制名单，后续不会再向您发送任何主动开发或序列邮件。`
    : '无法核验该退订签名令牌，未执行任何变更。'

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 48px 16px;">
  <main style="max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px;">
    <p style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: ${params.ok ? '#15803d' : '#b91c1c'}; margin: 0 0 8px;">
      ${params.ok ? '1-Click Unsubscribe Confirmed · 一键退订已生效' : 'Verification Failed · 校验失败'}
    </p>
    <h1 style="font-size: 22px; margin: 0 0 6px;">${escapeHtml(headingEn)}</h1>
    <h2 style="font-size: 17px; font-weight: 500; color: #334155; margin: 0 0 16px;">${escapeHtml(headingZh)}</h2>
    <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 10px;">${escapeHtml(detailEn)}</p>
    <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0;">${escapeHtml(detailZh)}</p>
  </main>
</body>
</html>`

  return new Response(html, {
    status: params.status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}

async function applyVerifiedUnsubscribe(token: string): Promise<{
  readonly valid: boolean
  readonly email?: string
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
    newlySuppressed: Boolean(res.rows[0]?.newly_suppressed),
  }
}

export async function GET(_request: Request, context: { readonly params: Promise<{ readonly token: string }> }): Promise<Response> {
  const { token } = await context.params
  const decodedToken = decodeURIComponent(token ?? '')
  const outcome = await applyVerifiedUnsubscribe(decodedToken)
  if (!outcome.valid) {
    return renderUnsubscribeHtml({ ok: false, status: 400 })
  }
  return renderUnsubscribeHtml({ ok: true, status: 200, email: outcome.email })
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
