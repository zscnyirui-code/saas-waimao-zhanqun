import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readOnboardingMarkets, saveOnboardingMarkets, saveOnboardingMarketsSchema } from '@/server/onboarding-markets'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    if (url.search) return jsonFailure('invalid_input')
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const result = await readOnboardingMarkets(await getDb(), session)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (auth instanceof Response) return auth

    const parsed = saveOnboardingMarketsSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const result = await saveOnboardingMarkets(await getDb(), auth.session, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
