import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireStepUpRequest, stepUpFailure } from '@/server/two-factor-http'
import { loadTwoFactorStatus, turnOffTwoFactor } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    return jsonOk(await loadTwoFactorStatus(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const input = await requireStepUpRequest(request)
    if (input instanceof Response) return input
    const step = await turnOffTwoFactor(await getDb(), input.session, input.code)
    return step === 'ok' ? jsonOk({ enabled: false }) : stepUpFailure(step)
  } catch (error) {
    return mapRouteError(error)
  }
}
