// The Audit page's CSV export, offered with this page's time ranges
import { POST as exportAuditCsv } from '@/app/api/audit/exports/route'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'

export const dynamic = 'force-dynamic'

const RANGE_DAYS: Record<string, number> = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 }

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request.clone(), { maxBytes: 4096 })
    if (input instanceof Response) return input
    const body = input.body as { timeRange?: unknown; stepUpCode?: unknown } | null
    const days = RANGE_DAYS[String(body?.timeRange)]
    if (!days) return jsonFailure('invalid_input')
    const db = await getDb()
    const { session } = input
    const role = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ role: string }>('SELECT app_member_role($1::uuid, $2::uuid) AS role', [session.tenantId, session.userId]),
    )
    if (!['OWNER', 'ADMIN'].includes(role.rows[0]?.role ?? '')) return jsonFailure('forbidden')
    if (!(await hasTwoFactor(db, session))) return jsonFailure('precondition_failed', 412, { code: 'two_factor_required' })

    const headers = new Headers(request.headers)
    headers.delete('content-length')
    const res = await exportAuditCsv(
      new Request(request.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          format: 'csv',
          stepUpCode: body?.stepUpCode,
          filters: { from: new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) },
        }),
      }),
    )
    // The role was checked above, so a refusal here is the code; 403 would switch the page to read-only.
    if (res.status === 403) return jsonFailure('unauthenticated')
    if (!res.ok) return res
    const made = (await res.json()) as { exportId: string; createdAt: string; recordCount: number; csv: string }
    return jsonOk(
      {
        exportId: made.exportId,
        recordCount: made.recordCount,
        generatedAtIso: made.createdAt,
        downloadUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(made.csv)}`,
      },
      201,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
