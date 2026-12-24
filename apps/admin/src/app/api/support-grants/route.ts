import { jsonFailure, requireApiSession } from '@/server/api-http'

export const dynamic = 'force-dynamic'

// A2-08：代入只能由平台员工发起申请、商户同意。运营台还没有发起申请的动作，所以这里如实回 501，页面显示“尚未接通”。
async function notConnected(): Promise<Response> {
  const session = await requireApiSession()
  return session instanceof Response ? session : jsonFailure('external_unavailable', 501)
}

export const GET = notConnected
export const POST = notConnected
export const DELETE = notConnected
