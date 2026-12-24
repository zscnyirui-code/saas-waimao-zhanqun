import { pauseAutomation } from '@/server/automation-service'
import { handleOpsWrite } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, 'ops automation pause', pauseAutomation)
}
