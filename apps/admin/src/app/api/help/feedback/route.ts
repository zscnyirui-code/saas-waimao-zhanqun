// Guide feedback is stored as a low-priority support ticket, through the same handler as the tickets page.
import { z } from 'zod'
import { POST as createTicket } from '@/app/api/support/tickets/route'
import { jsonFailure, mapRouteError, requireJsonMutationSession } from '@/server/api-http'

export const dynamic = 'force-dynamic'

const schema = z.object({
  slug: z.string().min(1).max(80),
  context: z.string().max(80),
  reason: z.string().min(1).max(40),
  comment: z.string().max(4000),
  idempotencyKey: z.string().min(1).max(128),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request.clone())
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { slug, context, reason, comment, idempotencyKey } = parsed.data
    const headers = new Headers(request.headers)
    headers.delete('content-length')
    return await createTicket(
      new Request(request.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          category: 'GENERAL',
          priority: 'LOW',
          subject: `Help guide feedback: ${slug} (${reason})`,
          body: comment.trim() || `${reason} on guide ${slug} (${context})`,
          idempotencyKey,
        }),
      }),
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
