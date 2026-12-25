// D4-03: a hand-written note on a customer's timeline.
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { addContactNote } from '@/server/contact-groups'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const noteSchema = z.strictObject({ note: z.string().trim().min(1).max(5000) })

export async function POST(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    const parsed = noteSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const outcome = await addContactNote(await getDb(), gated.session, contactId, parsed.data.note)
    if (outcome === 'forbidden') return jsonFailure('forbidden')
    if (outcome === 'not_found') return jsonFailure('not_found')
    return jsonOk(outcome, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
