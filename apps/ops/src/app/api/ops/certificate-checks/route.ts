// GET /api/ops/certificate-checks lists certificates waiting for a check; POST records the decision.
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { decideCertificateCheckInDb, listCertificateChecksInDb } from '@/server/ops-certificate-checks'
import { handleOpsWrite, OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取待核对的证书')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || !OPS_WRITER_ROLES.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    return opsJsonOk({ items: await listCertificateChecksInDb(auth.db, { staffId: auth.staff.staffId }) })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台核对商户证书', ({ db, staff, body }) =>
    decideCertificateCheckInDb(db, {
      staffId: staff.staffId,
      ref: body.ref,
      version: body.version,
      decision: body.decision,
      reason: body.reason,
    }),
  )
}
