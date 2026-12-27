import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { executeScheduledPublish } from '@/server/scheduled-publish-execute'
import { RUNNER_TOKEN_HEADER, scheduledPublishRunnerToken } from '@/server/scheduled-publish-token'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const bodySchema = z.union([z.object({ ping: z.literal(true) }).strict(), z.object({ tenantId: z.uuid(), userId: z.uuid(), scheduleId: z.uuid() }).strict()])

function fromRunner(request: Request): boolean {
  const secret = process.env.SESSION_SECRET?.trim()
  if (!secret) return false
  const given = Buffer.from(request.headers.get(RUNNER_TOKEN_HEADER) ?? '')
  const expected = Buffer.from(scheduledPublishRunnerToken(secret))
  return given.length === expected.length && timingSafeEqual(given, expected)
}

// Called only by apps/admin/scripts/run-scheduled-publishes.ts on the same server.
export async function POST(request: Request): Promise<Response> {
  if (!fromRunner(request)) return Response.json({ code: 'unauthenticated' }, { status: 401, headers })
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ code: 'invalid_input' }, { status: 400, headers })
  if ('ping' in parsed.data) return Response.json({ ok: true }, { headers })
  try {
    return Response.json(await executeScheduledPublish(await getDb(), parsed.data), { headers })
  } catch (error) {
    console.error('scheduled publish failed', error instanceof Error ? error.message : error)
    return Response.json({ code: 'external_unavailable' }, { status: 503, headers })
  }
}
