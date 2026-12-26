import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { submitEnforcementAppeal } from '@/server/merchant-enforcement'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({ actionId: z.guid(), text: z.string().trim().min(10).max(5000) })

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = schema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await submitEnforcementAppeal(await getDb(), auth.session, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
