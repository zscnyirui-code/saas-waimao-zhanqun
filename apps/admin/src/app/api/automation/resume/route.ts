import { PUT as change } from '@/app/api/automation/pause/route'
import { asPausePut } from '@/server/automation-pause-request'

export const dynamic = 'force-dynamic'

/** Lifts the workspace's own pause only; staff and platform pauses stay (route filter and database trigger). */
export async function POST(request: Request): Promise<Response> {
  return change(await asPausePut(request, false))
}

export const PUT = POST
