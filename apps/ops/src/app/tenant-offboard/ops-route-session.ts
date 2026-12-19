// 平台运营台 /tenant-offboard 服务端专页双因素会话强制守卫（纯净 RSC 边界）：
// 验证签名 ops_session Cookie（mfaVerified === true），缺失或未通过二次验证时 fail-closed 重定向至 /login?next=%2Ftenant-offboard。

import { redirect } from 'next/navigation'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { type OpsStaffSession, sanitizeOpsRedirectPath } from '@/server/staff-session'

export async function requireTenantOffboardOpsSession(nextPath = '/tenant-offboard'): Promise<OpsStaffSession> {
  let session: OpsStaffSession | null = null
  try {
    session = await currentOpsCookieSession()
  } catch {
    session = null
  }
  if (!session) {
    const safeNext = sanitizeOpsRedirectPath(nextPath)
    redirect(`/login?next=${encodeURIComponent(safeNext)}`)
  }
  return session
}
