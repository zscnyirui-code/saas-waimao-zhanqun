import { ROUTING_TASK_KEYS, type RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { clearModelChoice, RouteRefusedError } from '@/server/model-routing-pg'
import { saveCallableChoice } from '@/server/platform-model-routing'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, context: { params: Promise<{ task: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { task } = await context.params
    if (!(ROUTING_TASK_KEYS as readonly string[]).includes(task)) return jsonFailure('not_found')
    const body = input.body as { primaryEndpointKey?: unknown; fallbackEndpointKey?: unknown }
    const fallback = body.fallbackEndpointKey ?? null
    if (typeof body.primaryEndpointKey !== 'string' || !body.primaryEndpointKey || (fallback !== null && typeof fallback !== 'string')) {
      return jsonFailure('invalid_input')
    }
    return jsonOk(await saveCallableChoice(await getDb(), input.session, task as RoutingTaskKey, body.primaryEndpointKey, fallback || null))
  } catch (error) {
    if (error instanceof RouteRefusedError) return jsonFailure('precondition_failed', 409, { reason: error.reason })
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ task: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { task } = await context.params
    if (!(ROUTING_TASK_KEYS as readonly string[]).includes(task)) return jsonFailure('not_found')
    return jsonOk(await clearModelChoice(await getDb(), input.session, task as RoutingTaskKey))
  } catch (error) {
    return mapRouteError(error)
  }
}
