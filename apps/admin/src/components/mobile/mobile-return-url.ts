// 移动端登录安全回跳纯函数模块（与服务端会话及请求头解耦，供服务端与客户端安全共用）。

const SAFE_INTERNAL_ORIGIN = 'https://admin.local.invalid'
const DEFAULT_MOBILE_RETURN_PATH = '/mobile/approvals'

function containsControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function normalizeSafeFallback(fallback: string): string {
  if (
    typeof fallback !== 'string' ||
    !fallback.startsWith('/') ||
    fallback.startsWith('//') ||
    fallback.includes('\\') ||
    containsControlCharacters(fallback) ||
    /^\/login(?:\/|$|\?|#)/i.test(fallback)
  ) {
    return DEFAULT_MOBILE_RETURN_PATH
  }
  return fallback
}

/**
 * 移动端回跳路径安全清洗（防 Open Redirect 与 /login 自循环）：
 * 仅允许单斜杠开头的同源相对路径（保留合法 search 与 hash），一切外部协议、双斜杠、反斜杠、控制字符或 /login 路径均回退至安全默认页。
 */
export function sanitizeMobileReturnPath(nextPath?: string | null, fallback = DEFAULT_MOBILE_RETURN_PATH): string {
  const safeFallback = normalizeSafeFallback(fallback)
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
