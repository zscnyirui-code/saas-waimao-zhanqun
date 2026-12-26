// D4-01 (R-121): merge another customer record into this one. It cannot be undone, so the body says it was confirmed.
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { mergeContacts } from '@/server/contact-merge'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({ mergeContactId: z.string().uuid(), confirmIrreversible: z.literal(true) })

export async function POST(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const result = await mergeContacts(await getDb(), gated.session, contactId, parsed.data.mergeContactId)
    if (result.outcome === 'forbidden') return jsonFailure('forbidden')
    if (result.outcome === 'not_found') return jsonFailure('not_found')
    if (result.outcome === 'invalid') return jsonFailure('invalid_input')
    if (result.outcome === 'privacy_pending' || result.outcome === 'too_many_tags') return jsonFailure('conflict', 409, { reason: result.outcome })
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
