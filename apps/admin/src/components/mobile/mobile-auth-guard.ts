import { redirect } from 'next/navigation'
import { type AdminSession, currentSession } from '@/server/session'
import { buildMobileLoginRedirectUrl, sanitizeMobileReturnPath } from './mobile-return-url'

const DEFAULT_MOBILE_RETURN_PATH = '/mobile/approvals'

export { buildMobileLoginRedirectUrl, sanitizeMobileReturnPath }

/**
 * 移动端受保护路由服务端会话守卫：
 * 未登录或会话已吊销/过期时，携带当前移动路由回跳参数重定向至 `/login`。
 */
export async function requireMobileSession(returnPath = DEFAULT_MOBILE_RETURN_PATH): Promise<AdminSession> {
  const session = await currentSession()
  if (!session) {
    redirect(buildMobileLoginRedirectUrl(returnPath))
  }
  return session
}
