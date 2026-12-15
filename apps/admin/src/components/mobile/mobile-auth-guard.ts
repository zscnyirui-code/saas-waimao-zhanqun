import { redirect } from 'next/navigation'
import { type AdminSession, currentSession } from '@/server/session'

const SAFE_INTERNAL_ORIGIN = 'https://admin.local.invalid'
const DEFAULT_MOBILE_RETURN_PATH = '/mobile/approvals'

function containsControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * 移动端回跳路径安全清洗（防 Open Redirect 与 /login 自循环）：
 * 仅允许单斜杠开头的同源相对路径（保留合法 search 与 hash），一切外部协议、双斜杠、反斜杠、控制字符或 /login 路径均回退至安全默认页。
 */
export function sanitizeMobileReturnPath(nextPath?: string | null, fallback = DEFAULT_MOBILE_RETURN_PATH): string {
  const safeFallback = fallback.startsWith('/') && !fallback.startsWith('//') ? fallback : DEFAULT_MOBILE_RETURN_PATH
  if (typeof nextPath !== 'string') return safeFallback
  const trimmed = nextPath.trim()
  if (!trimmed) return safeFallback
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || containsControlCharacters(trimmed)) {
    return safeFallback
  }
  try {
    const parsed = new URL(trimmed, SAFE_INTERNAL_ORIGIN)
    if (parsed.origin !== SAFE_INTERNAL_ORIGIN) return safeFallback
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return safeFallback
    if (/^\/login(?:\/|$)/i.test(parsed.pathname)) return safeFallback
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return safeFallback
  }
}

/**
 * 构造携带 `next` 与 `returnTo` 双兼容安全回跳参数的登录页地址：
 * `/login?next=<encoded>&returnTo=<encoded>`。
 */
export function buildMobileLoginRedirectUrl(returnPath?: string | null): string {
  const safePath = sanitizeMobileReturnPath(returnPath)
  const encoded = encodeURIComponent(safePath)
  return `/login?next=${encoded}&returnTo=${encoded}`
}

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
