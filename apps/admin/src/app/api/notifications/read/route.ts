// POST /api/notifications/read: marks the signed-in member's own in-app notifications as read.
import { createNotificationReadState } from '@platform/db-repositories/notification-read-state'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const BodySchema = z
  .strictObject({ all: z.literal(true).optional(), ids: z.array(z.guid()).max(100) })
  .refine((body) => body.all === true || body.ids.length > 0)

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = BodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const readState = createNotificationReadState(await getDb())
    return jsonOk(await readState.markInboxReadForMember({ ...gated.session, ids: parsed.data.ids, all: parsed.data.all === true }))
  } catch (error) {
    return mapRouteError(error)
  }
}
