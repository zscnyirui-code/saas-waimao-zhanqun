// D4 / Track 2 #017: real PostgreSQL contact follow-up handoff between active members in the same workspace.
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { handOffContact } from '@/server/contact-handoff'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const handoffBodySchema = z.strictObject({
  toMemberId: z.string().refine(isValidUuid),
  note: z.string().trim().min(1).max(2000),
})

export async function POST(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')

    const parsed = handoffBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const outcome = await handOffContact(await getDb(), gated.session, contactId, parsed.data.toMemberId, parsed.data.note)

    if (outcome === 'forbidden') return jsonFailure('forbidden')
    if (outcome === 'not_found') return jsonFailure('not_found')
    if (outcome === 'invalid_target') return jsonFailure('invalid_input')
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
