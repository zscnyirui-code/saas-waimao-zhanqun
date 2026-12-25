// A7 / 设置审计日志查询接口 GET /api/audit/events（直连只增不改 audit_log 表，仅限本租户有 audit.view 权限的成员读取）。
import { isAuditCalendarDate } from '@/app/settings/audit/audit-calendar-date'
import { AUDIT_ACTION_CATEGORIES } from '@/app/settings/audit/audit-log-model'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { selectAuditEvents } from '@/server/audit-events'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const url = new URL(request.url)
    const fromDate = url.searchParams.get('from')
    const toDate = url.searchParams.get('to')
    // Never drop a supplied invalid bound: that would turn a narrow audit read into a broader one.
    if (
      url.searchParams.getAll('from').length > 1 ||
      url.searchParams.getAll('to').length > 1 ||
      (fromDate !== null && !isAuditCalendarDate(fromDate)) ||
      (toDate !== null && !isAuditCalendarDate(toDate)) ||
      (fromDate !== null && toDate !== null && fromDate > toDate)
    )
      return jsonFailure('invalid_input')
    const rawCategory = url.searchParams.get('category')
    const category = rawCategory === null ? undefined : AUDIT_ACTION_CATEGORIES.find((c) => c === rawCategory)
    if (rawCategory !== null && !category) return jsonFailure('invalid_input')
    const before = url.searchParams.get('before')
    if (before !== null && !UUID_RE.test(before)) return jsonFailure('invalid_input')
    const actor = url.searchParams.get('actor')?.trim().slice(0, 200)
    const limitParam = Number.parseInt(url.searchParams.get('limit') ?? '100', 10)
    const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 100

    const db = await getDb()
    const rows = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const access = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'audit.view', 'read') AS allowed`, [session.tenantId])
      if (!access.rows[0]?.allowed) return null
      // One extra row tells whether older entries remain.
      return selectAuditEvents(tx, session.tenantId, {
        from: fromDate ?? undefined,
        to: toDate ?? undefined,
        actor,
        category,
        before: before ?? undefined,
        limit: limit + 1,
      })
    })
    if (!rows) return jsonFailure('forbidden')

    const events = rows.slice(0, limit)
    const nextCursor = rows.length > limit ? events[events.length - 1]?.id : null
    // The export asks for an authenticator code, so the page needs to know whether this account has one.
    return jsonOk({ events, total: events.length, nextCursor, twoFactorEnrolled: await hasTwoFactor(db, session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
