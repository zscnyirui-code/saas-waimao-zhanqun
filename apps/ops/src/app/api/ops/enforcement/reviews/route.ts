import { approveEnforcement } from '@/server/enforcement-service'
import { handleOpsWrite } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, 'ops enforcement review', approveEnforcement)
}
