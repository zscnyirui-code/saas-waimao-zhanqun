import { randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { batchPublishSchema, publishProductBatch } from '@/server/product-batch'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 262_144 })
    if (auth instanceof Response) return auth
    const parsed = batchPublishSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk({ batchId: randomUUID(), ...(await publishProductBatch(await getDb(), auth.session, parsed.data)) }, 201)
  } catch (error) {
    const existing = isAppError(error) ? (error.details as { existing?: unknown } | undefined)?.existing : undefined
    if (existing) return jsonFailure('conflict', undefined, { reason: 'exists', existing })
    return mapRouteError(error)
  }
}
