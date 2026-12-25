import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadLiveChat, setWebChatEnabled } from '@/server/live-chat-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const state = await loadLiveChat(await getDb(), session)
    return state ? jsonOk(state) : jsonFailure('forbidden')
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 256 })
    if (input instanceof Response) return input
    const enabled = (input.body as { enabled?: unknown } | null)?.enabled
    if (typeof enabled !== 'boolean') return jsonFailure('invalid_input')
    await setWebChatEnabled(await getDb(), input.session, enabled)
    return jsonOk({ enabled })
  } catch (error) {
    return mapRouteError(error)
  }
}
