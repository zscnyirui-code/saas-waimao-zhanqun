// H1-12: apply the "Standard" or "High quality" preset to every task in one request.
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { applyModelPreset, MODEL_PRESETS } from '@/server/model-presets-pg'
import { RouteRefusedError } from '@/server/model-routing-pg'

export const dynamic = 'force-dynamic'

const Body = z.strictObject({ preset: z.enum(MODEL_PRESETS) })

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = Body.safeParse(input.body)
    if (!body.success) return jsonFailure('invalid_input')
    return jsonOk(await applyModelPreset(await getDb(), input.session, body.data.preset))
  } catch (error) {
    if (error instanceof RouteRefusedError) return jsonFailure('precondition_failed', 409, { reason: error.reason })
    return mapRouteError(error)
  }
}
