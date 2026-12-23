import { publicUrl } from '@platform/access-gate'
import { isValidSignupEmail } from '@/app/signup/signup-model'
import { issueSignupEmailChallengeWithDelivery } from '@/server/signup-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return Response.json({ code: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }
  let body: Record<string, unknown> = {}
  try {
    const parsed = (await request.json()) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    return Response.json({ code: 'invalid_input' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!isValidSignupEmail(email)) {
    return Response.json({ code: 'invalid_email' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const result = await issueSignupEmailChallengeWithDelivery(email)
  return Response.json(result.payload, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
}
