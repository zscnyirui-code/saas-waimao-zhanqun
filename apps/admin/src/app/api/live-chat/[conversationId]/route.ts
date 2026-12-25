import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadLiveChatMessages, replyLiveChat, updateLiveChat } from '@/server/live-chat-pg'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ conversationId: string }> }

export async function GET(_request: Request, context: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { conversationId } = await context.params
    if (!isValidUuid(conversationId)) return jsonFailure('not_found')
    const messages = await loadLiveChatMessages(await getDb(), session, conversationId)
    return typeof messages === 'string' ? jsonFailure(messages) : jsonOk({ messages })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, context: Context): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 16_384 })
    if (input instanceof Response) return input
    const { conversationId } = await context.params
    const raw = (input.body as { body?: unknown } | null)?.body
    const body = typeof raw === 'string' ? raw.trim() : ''
    if (!isValidUuid(conversationId) || !body || body.length > 4000) return jsonFailure('invalid_input')
    const outcome = await replyLiveChat(await getDb(), input.session, conversationId, body)
    return outcome === 'ok' ? jsonOk({ sent: true }, 201) : jsonFailure(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 256 })
    if (input instanceof Response) return input
    const { conversationId } = await context.params
    const { handledBy, status } = (input.body ?? {}) as { handledBy?: unknown; status?: unknown }
    const change = handledBy === 'AI' || handledBy === 'HUMAN' ? { handledBy } : status === 'OPEN' || status === 'RESOLVED' ? { status } : null
    if (!isValidUuid(conversationId) || !change) return jsonFailure('invalid_input')
    const outcome = await updateLiveChat(await getDb(), input.session, conversationId, change as Parameters<typeof updateLiveChat>[3])
    return outcome === 'ok' ? jsonOk({ updated: true }) : jsonFailure(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
