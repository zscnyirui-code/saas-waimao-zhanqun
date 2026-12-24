import { z } from 'zod'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { editMerchantDraftFact } from '@/server/fact-edit'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({ valueText: z.string().trim().min(1).max(4000) })

export async function PATCH(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const parsed = bodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await editMerchantDraftFact(await getDb(), auth.session, factId, parsed.data.valueText))
  } catch (error) {
    return mapRouteError(error)
  }
}
