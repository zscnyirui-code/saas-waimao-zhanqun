// 平台运营台 /automation-control 服务端专页 2FA 会话强制守卫（纯净 RSC 边界，不声明 use client）：
// 验证签名 ops_session Cookie（mfaVerified === true），缺失或失效时 fail-closed 重定向至 /login?next=%2Fautomation-control。

import { redirect } from 'next/navigation'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { type OpsStaffSession, sanitizeOpsRedirectPath } from '@/server/staff-session'

export async function requireAutomationControlOpsSession(nextPath = '/automation-control'): Promise<OpsStaffSession> {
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
