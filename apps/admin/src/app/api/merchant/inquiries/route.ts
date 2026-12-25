import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listQuarantine } from '@/server/inquiry-actions'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const box = new URL(request.url).searchParams.get('box')?.trim().toLowerCase()
    if (box === 'quarantine') {
      if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 501)
      return jsonOk(await listQuarantine(await getDb(), session))
    }
    const params = new URL(request.url).searchParams
    const result = await listMerchantInboxInquiries(await getDb(), session, params.get('q') ?? undefined, params.get('status') ?? undefined)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
