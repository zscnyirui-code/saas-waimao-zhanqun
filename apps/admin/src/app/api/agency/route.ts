import { publicUrl } from '@platform/access-gate'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { openWorkspace } from '@/server/agency-pg'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { configuredAdminOrigin } from '@/server/public-admin-origin'
import { currentSession } from '@/server/session'
import { isVerificationMailConfigured, sendMail } from '@/server/verification-mail'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^@\s,]+@[^@\s,]+\.[^@\s,]{2,}$/
const MAX_BATCH = 20

/** One client per line: company name, owner email. The last comma separates the two, so names may contain commas. */
function parseClients(raw: string): { company: string; email: string }[] | null {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0 || lines.length > MAX_BATCH) return null
  const out: { company: string; email: string }[] = []
  for (const line of lines) {
    const at = Math.max(line.lastIndexOf(','), line.lastIndexOf('，'))
    const company = line.slice(0, Math.max(at, 0)).trim()
    const email = line
      .slice(at + 1)
      .trim()
      .toLowerCase()
    if (company.length < 2 || company.length > 120 || !EMAIL_RE.test(email) || email.length > 254) return null
    out.push({ company, email })
  }
  return out
}

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  const session = await currentSession()
  if (!session) return NextResponse.redirect(new URL('/login', url.origin), 303)

  const form = await request.formData()
  const field = (name: string): string => String(form.get(name) ?? '').trim()
  const action = field('action')
  const id = field('id')
  const back = (path: string, error?: string) => NextResponse.redirect(new URL(error ? `${path}?error=${error}` : path, url.origin), 303)
  const db = await getDb()
  const { userId, tenantId } = session
  const page = action === 'approve_invite' || action === 'decline_invite' ? '/partners' : '/agency'

  if (action === 'invite_batch') {
    const clients = parseClients(field('clients'))
    const agencyName = field('agencyName')
    const scope = field('accessScope')
    const bps = Math.round(Number(field('revenueSharePct') || '0') * 100)
    if (!clients) return back(page, 'invalid_clients')
    if (agencyName.length < 2 || agencyName.length > 160) return back(page, 'invalid_agency_name')
    if (scope !== 'CONTENT_ONLY' && scope !== 'OPERATE_NO_PAYOUT') return back(page, 'invalid_scope')
    if (!Number.isInteger(bps) || bps < 0 || bps > 5000) return back(page, 'invalid_share')
    // the mail is its links: without a mail service or the admin's address none is sent, and the page says which
    const origin = configuredAdminOrigin()
    const unsendable = !isVerificationMailConfigured() ? 'mail_not_set_up' : origin === '' ? 'admin_address_missing' : null
    let failed = false
    for (const { company, email } of clients) {
      const sent =
        unsendable === null &&
        (await sendMail({
          email,
          subject: `${agencyName} invites ${company} to open a website workspace`,
          text: `${agencyName} invites you to open a workspace for ${company}.\n\nSign up with this email address (${email}): ${origin}/signup\n\nAfter signing up, open ${origin}/partners to approve or decline ${agencyName}'s access. It has no access unless you approve.`,
        }))
      failed ||= !sent
      await db.asAuth({ userId }, (tx) =>
        tx.query('SELECT a2_agency_invite_save($1, $2, $3, $4, $5, $6)', [email, company, agencyName, scope, bps, sent ? 'SENT' : 'FAILED']),
      )
    }
    return back(page, failed ? (unsendable ?? 'mail_failed') : undefined)
  }

  if (!UUID_RE.test(id)) return NextResponse.json({ code: 'invalid_id' }, { status: 400 })
  if (action === 'open') {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    return (await openWorkspace(db, userId, token, id)) ? back('/') : back(page, 'no_access')
  }

  try {
    if (action === 'accept' || action === 'decline') {
      await db.asAuth({ userId }, (tx) => tx.query(`SELECT a2_agency_${action}($1::uuid)`, [id]))
    } else if (action === 'approve_invite' || action === 'decline_invite') {
      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
        tx.query('SELECT a2_agency_invite_decide($1::uuid, $2)', [id, action === 'approve_invite']),
      )
    } else {
      return NextResponse.json({ code: 'unknown_agency_action' }, { status: 400 })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.includes('agency_already_member')) return back(page, 'already_member')
    if (message.includes('agency_link_not_found')) return back(page, 'not_found')
    if (message.includes('member.manage')) return NextResponse.json({ code: 'forbidden' }, { status: 403 })
    throw error
  }
  return back(page)
}
