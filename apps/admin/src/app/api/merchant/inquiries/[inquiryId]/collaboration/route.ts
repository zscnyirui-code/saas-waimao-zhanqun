import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { collaborationSchema, readCollaboration, writeCollaboration } from '@/server/inquiry-collaboration'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ inquiryId: string }> }

export async function GET(_request: Request, { params }: Ctx): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    return jsonOk(await readCollaboration(await getDb(), session, inquiryId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const parsed = collaborationSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    await writeCollaboration(db, auth.session, inquiryId, parsed.data)
    return jsonOk(await readCollaboration(db, auth.session, inquiryId))
  } catch (error) {
    return mapRouteError(error)
  }
}
