import { jsonOk, mapRouteError } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireStepUpRequest, stepUpFailure } from '@/server/two-factor-http'
import { replaceRecoveryCodes } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireStepUpRequest(request)
    if (input instanceof Response) return input
    const result = await replaceRecoveryCodes(await getDb(), input.session, input.code)
    return typeof result === 'string' ? stepUpFailure(result) : jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
