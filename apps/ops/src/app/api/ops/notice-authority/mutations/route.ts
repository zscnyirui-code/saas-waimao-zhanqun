// POST /api/ops/notice-authority/mutations

import { handleOpsWrite } from '@/server/ops-finance-write'
import { mutateNoticeAuthority } from '@/server/ops-notice-writes'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台侵权通知与监管来函处置登记', mutateNoticeAuthority)
}
