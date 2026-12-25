// POST /api/ops/notice-authority/intake

import { handleOpsWrite } from '@/server/ops-finance-write'
import { registerNoticeIntake } from '@/server/ops-notice-intake'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台登记侵权通知与官方来函', registerNoticeIntake)
}
