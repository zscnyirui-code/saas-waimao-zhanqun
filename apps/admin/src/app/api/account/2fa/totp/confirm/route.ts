import { cookies } from 'next/headers'
import { jsonOk, mapRouteError } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { requireCodeRequest } from '@/server/two-factor-http'
import { confirmTwoFactorSetup } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireCodeRequest(request)
    if (input instanceof Response) return input
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    return jsonOk(await confirmTwoFactorSetup(await getDb(), input.session, token, input.code))
  } catch (error) {
    return mapRouteError(error)
  }
}
