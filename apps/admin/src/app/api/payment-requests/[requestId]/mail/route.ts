import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readPaymentRequestMail, sendPaymentRequestMail } from '@/server/payment-request-mail'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ requestId: string }> }

/** Whether the buyer got the mail for this request */
export async function GET(_request: Request, { params }: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await readPaymentRequestMail(await getDb(), session, (await params).requestId))
  } catch (error) {
    return mapRouteError(error)
  }
}

/** Sends the mail, or sends it again */
export async function POST(request: Request, { params }: Context): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    return jsonOk(await sendPaymentRequestMail(await getDb(), auth.session, (await params).requestId))
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'not_found') return jsonFailure('not_found')
    return mapRouteError(error)
  }
}
