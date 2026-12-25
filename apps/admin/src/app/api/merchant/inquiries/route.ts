import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { assertMayExport } from '@/server/data-export'
import { getDb } from '@/server/db'
import { listQuarantine } from '@/server/inquiry-actions'
import { createManualInquiry, manualInquirySchema } from '@/server/manual-inquiry'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

const STATUSES = new Set(['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'])

/** `<received_at with microseconds>_<id>`; null when it is not one. */
function parseCursor(value: string): { at: string; id: string } | null {
  const [at = '', id = ''] = value.split('_')
  if (!/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) || !isValidUuid(id)) return null
  const time = new Date(at)
  if (Number.isNaN(time.getTime()) || time.toISOString().slice(0, 19) !== at.slice(0, 19)) return null
  return { at, id }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const query = new URL(request.url).searchParams
    const box = query.get('box')?.trim().toLowerCase()
    if (box === 'quarantine') {
      if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 501)
      return jsonOk(await listQuarantine(await getDb(), session))
    }
    // the home summary asks for `unreplied`, which has always meant the whole list
    const status = query.get('status') === 'unreplied' ? null : query.get('status')
    const cursor = query.get('after')
    const after = cursor === null ? null : parseCursor(cursor)
    if ((status !== null && !STATUSES.has(status)) || (cursor !== null && !after)) return jsonFailure('invalid_input')
    const db = await getDb()
    const result = status === null ? await listMerchantInboxInquiries(db, session) : await listMerchantInboxInquiries(db, session, { status, after })
    // only decides whether the list offers the export link; the export route checks again
    const canExport = await assertMayExport(db, session).then(
      () => true,
      () => false,
    )
    return jsonOk({ ...result, canExport })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 100_000 })
    if (auth instanceof Response) return auth
    const parsed = manualInquirySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await createManualInquiry(await getDb(), auth.session, parsed.data)
    return jsonOk(result, result.created ? 201 : 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
