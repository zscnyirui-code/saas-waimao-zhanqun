import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createImportSource, createSourceSchema, listImportSources, MAX_SOURCE_REQUEST_BYTES, MacroWorkbook } from '@/server/onboarding-sources'
import { readFactCounts } from '@/server/onboarding-wizard'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ sources: await listImportSources(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: MAX_SOURCE_REQUEST_BYTES })
    if (auth instanceof Response) return auth
    const parsed = createSourceSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    const source = await createImportSource(db, auth.session, parsed.data)
    return jsonOk({ source, facts: await readFactCounts(db, auth.session) }, 201)
  } catch (error) {
    if (error instanceof MacroWorkbook) return jsonFailure('validation_failed', 422, { reason: error.code })
    return mapRouteError(error)
  }
}
