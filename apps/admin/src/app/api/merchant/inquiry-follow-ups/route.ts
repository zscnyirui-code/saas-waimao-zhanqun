import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { actOnFollowUp, syncFollowUps } from '@/server/inquiry-follow-ups'

export const dynamic = 'force-dynamic'

const actionSchema = z.strictObject({ taskId: z.uuid(), action: z.enum(['dismiss', 'draft']) })

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await syncFollowUps(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = actionSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await actOnFollowUp(await getDb(), auth.session, parsed.data.taskId, parsed.data.action))
  } catch (error) {
    return mapRouteError(error)
  }
}
