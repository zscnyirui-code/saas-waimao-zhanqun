import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const box = new URL(request.url).searchParams.get('box')?.trim().toLowerCase()
    if (box === 'quarantine') {
      return jsonFailure('external_unavailable', 501)
    }
    const result = await listMerchantInboxInquiries(await getDb(), session)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
