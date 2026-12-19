// 平台运营台 /chargeback-cases 服务端专页 2FA 会话强制守卫（纯净 RSC 边界，严禁声明 use client）：
// 验证签名 ops_session Cookie（mfaVerified === true），缺失或未通过二次验证时 fail-closed 重定向至 /login?next=%2Fchargeback-cases。

import { redirect } from 'next/navigation'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { type OpsStaffSession, sanitizeOpsRedirectPath } from '@/server/staff-session'

export async function requireChargebackCasesOpsSession(nextPath = '/chargeback-cases'): Promise<OpsStaffSession> {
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
