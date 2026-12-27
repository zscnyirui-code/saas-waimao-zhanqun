// POST: add a staff member (the authenticator key is returned once) or deactivate one. Platform administrators only.
import { handleOpsWrite } from '@/server/ops-finance-write'
import { manageOpsStaff } from '@/server/ops-staff-admin'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台员工账号管理', manageOpsStaff)
}
