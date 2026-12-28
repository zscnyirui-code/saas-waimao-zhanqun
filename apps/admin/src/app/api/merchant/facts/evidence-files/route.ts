import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantEvidenceFiles } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ files: await listMerchantEvidenceFiles(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
