import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { assertMayExport, dataExportSchema, exportDataset } from '@/server/data-export'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const parsed = dataExportSchema.safeParse(auth.body)
    const code = request.headers.get('x-step-up-code')?.trim() ?? ''
    if (!parsed.success || !/^\d{6}$/.test(code)) return jsonFailure('invalid_input')

    const { session } = auth
    const db = await getDb()
    await assertMayExport(db, session)
    const verified = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
    if (!verified.verified) {
      if (verified.reason === 'factor_not_enrolled') return jsonFailure('precondition_failed', 412)
      return jsonFailure('unauthenticated', verified.reason === 'locked' ? 429 : 401)
    }
    return jsonOk(await exportDataset(db, session, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
