// 平台运营台 /referrals 服务端 2FA 会话守卫（纯 RSC 边界，不声明 use client）：
// 验证签名 ops_session Cookie（mfaVerified === true），缺失或失效时 fail-closed 重定向至 /login?next=%2Freferrals。

import { redirect } from 'next/navigation'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { type OpsStaffSession, sanitizeOpsRedirectPath } from '@/server/staff-session'

export async function requireReferralsOpsSession(nextPath = '/referrals'): Promise<OpsStaffSession> {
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
