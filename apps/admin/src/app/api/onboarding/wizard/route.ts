import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { saveWizardSchema, saveWizardState } from '@/server/onboarding-wizard'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = saveWizardSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await saveWizardState(await getDb(), auth.session, parsed.data)
    return jsonOk({ saved: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
