import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { assertReconcileRole } from '@/server/reconciliation'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { id } = await params
    const db = await getDb()
    const saved = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await assertReconcileRole(tx)
      const res = await tx.query<{ metadata: { exportCode: string; rowCount: number; checksumDigest: string; generatedAt: string } }>(
        `SELECT metadata FROM audit_log
          WHERE tenant_id = app_tenant_id() AND action = 'finance.settlement_exported' AND metadata ->> 'exportCode' = $1
          LIMIT 1`,
        [id],
      )
      return res.rows[0]?.metadata
    })
    if (!saved) return jsonFailure('not_found')
    const { exportCode, rowCount, checksumDigest, generatedAt } = saved
    return jsonOk({ exportId: exportCode, status: 'completed', rowCount, checksumDigest, generatedAt })
  } catch (error) {
    return mapRouteError(error)
  }
}
