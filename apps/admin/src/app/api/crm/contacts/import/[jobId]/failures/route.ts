// D4-06：读一次导入的失败行（行号、字段、原因码）。
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { canImportContacts, IMPORT_FAILURES_ACTION, type ImportFailure } from '@/server/contact-import-failures'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { readonly params: Promise<{ readonly jobId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { jobId } = await context.params
    if (!isValidUuid(jobId)) return jsonFailure('not_found')
    const query = new URL(request.url).searchParams
    const int = (key: string, fallback: number, max: number) => Math.min(Math.max(Math.trunc(Number(query.get(key))) || fallback, 1), max)
    const page = int('page', 1, 10_000)
    const pageSize = int('pageSize', 10, 100)

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      if (!(await canImportContacts(tx, session))) return jsonFailure('forbidden')
      const { rows } = await tx.query<{ failures: ImportFailure[] }>(
        `SELECT metadata->'failures' AS failures FROM audit_log
          WHERE tenant_id=$1::uuid AND action=$2 AND target_id=$3::uuid`,
        [session.tenantId, IMPORT_FAILURES_ACTION, jobId],
      )
      const all = rows[0]?.failures
      if (!all) return jsonFailure('not_found')
      return jsonOk({ jobId, page, pageSize, total: all.length, items: all.slice((page - 1) * pageSize, page * pageSize) })
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
