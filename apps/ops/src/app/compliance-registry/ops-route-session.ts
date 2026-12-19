// 平台运营台 /compliance-registry 服务端专页 2FA 会话强制守卫（纯服务端模块，禁止声明客户端指令）：
// 验证签名 ops_session Cookie（mfaVerified === true），缺失或失效时 fail-closed 重定向至 /login?next=%2Fcompliance-registry。

import { redirect } from 'next/navigation'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { type OpsStaffSession, sanitizeOpsRedirectPath } from '@/server/staff-session'

export async function requireComplianceRegistryOpsSession(nextPath = '/compliance-registry'): Promise<OpsStaffSession> {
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
