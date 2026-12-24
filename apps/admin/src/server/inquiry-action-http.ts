// Shared request handling of the inquiry write routes: session and origin, body schema, id, error mapping.
import type { Db } from '@platform/db'
import type { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export async function inquiryMutation<S extends z.ZodType>(
  request: Request,
  params: Promise<Record<string, string>>,
  schema: S,
  work: (db: Db, session: AdminSession, ids: Record<string, string>, body: z.output<S>) => Promise<object>,
): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = schema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const ids = await params
    if (!Object.values(ids).every(isValidUuid)) return jsonFailure('not_found')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const result = await work(await getDb(), auth.session, ids, parsed.data)
    if ('refused' in result) return jsonFailure('conflict', undefined, { reason: result.refused })
    return result instanceof Response ? result : jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
