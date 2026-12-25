import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { withFactSources } from '@/server/fact-adjudication'
import { createFactDraftSchema, createMerchantDraftFact, listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const url = new URL(request.url)
    const subjectType = url.searchParams.get('subjectType') ?? undefined
    const subjectId = url.searchParams.get('subjectId') ?? undefined
    if (subjectId !== undefined && !isValidUuid(subjectId)) return jsonFailure('invalid_input')
    const db = await getDb()
    const locale = /(?:^|;\s*)locale=en(?:;|$)/.test(request.headers.get('cookie') ?? '') ? 'en' : 'zh-CN'
    const snapshot = await listMerchantFactsSnapshot(db, session, { subjectType, subjectId }, locale)
    return jsonOk(await withFactSources(db, session, snapshot))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = createFactDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const fact = await createMerchantDraftFact(await getDb(), auth.session, parsed.data)
    return jsonOk({ fact }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
