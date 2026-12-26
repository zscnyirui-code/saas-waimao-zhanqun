import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { generateDraftSchema, generateOnboardingDraft } from '@/server/onboarding-generate'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = generateDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await generateOnboardingDraft(await getDb(), auth.session, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
