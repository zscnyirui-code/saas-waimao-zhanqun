import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createImportSource, createSourceSchema, listImportSources, MAX_SOURCE_REQUEST_BYTES } from '@/server/onboarding-sources'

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
    return jsonOk({ source: await createImportSource(await getDb(), auth.session, parsed.data) }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
