import { getLocale } from 'next-intl/server'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { loadStandingGrants } from '@/server/automation-inbox-pg'
import { getDb } from '@/server/db'
import { executeF5InteractionAction } from '@/server/f5-interactions-pg'
import { refusedStepUp } from '@/server/step-up-if-enrolled'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
    return jsonOk(await loadStandingGrants(await getDb(), session, locale))
  } catch (error) {
    return mapRouteError(error)
  }
}

/** Only the FAQ auto-reply authorization can be signed: it is the one a service enforces. Same action as the social inbox. */
export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const body = input.body as { scope?: unknown; acknowledgedTerms?: unknown } | null
    if (body?.scope !== 'comment_faq' || body.acknowledgedTerms !== true) return jsonFailure('invalid_input')
    const refused = await refusedStepUp(await getDb(), input.session, input.body)
    if (refused) return refused
    const result = await executeF5InteractionAction(
      input.session,
      new Map([
        ['action', 'update_autoreply_grant'],
        ['standingGrantActive', 'true'],
      ]),
    )
    return result.ok ? jsonOk(result.data, 201) : Response.json(result.body, { status: result.status })
  } catch (error) {
    return mapRouteError(error)
  }
}
