// RFC 9116 /.well-known/security.txt：
// 纯文本负责任安全漏洞披露入口；仅输出合规 https URI，不含任何真实秘密或虚构邮箱。

const DEFAULT_PUBLIC_ORIGIN = 'https://www.example.invalid'
const EXPIRES_WINDOW_DAYS = 180

const isLoopback = (hostname: string) => /^(localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/i.test(hostname)

function resolveHttpsOrigin(request?: Request): string {
  const configured = process.env.WWW_PUBLIC_URL?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'https:') return parsed.origin
    } catch {
      // 忽略无效环境变量，回退至请求来源或保留占位域名
    }
  }

  if (request) {
    try {
      const parsed = new URL(request.url)
      // Behind the proxy request.url holds the address the server listens on, so the Host it passes on comes first.
      // X-Forwarded-Host is not read: the proxy does not clear what a visitor sends there
      const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
      const host = request.headers.get('host')?.trim()
      if (forwardedProto === 'https' && host && /^[A-Za-z0-9.-]+(?::\d+)?$/.test(host) && !isLoopback(new URL(`https://${host}`).hostname)) {
        return `https://${host}`
      }
      if (parsed.protocol === 'https:' && !isLoopback(parsed.hostname)) return parsed.origin
    } catch {
      // 忽略无法解析的请求 URL
    }
  }

  return DEFAULT_PUBLIC_ORIGIN
}

function buildExpiresIso(now: Date = new Date()): string {
  const expires = new Date(now.getTime() + EXPIRES_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  expires.setUTCHours(0, 0, 0, 0)
  return expires.toISOString()
}

export function GET(request?: Request): Response {
  const origin = resolveHttpsOrigin(request)
  const expires = buildExpiresIso()

  const body = [
    '# Responsible vulnerability disclosure policy (RFC 9116)',
    '# Production canonical domain is configured via WWW_PUBLIC_URL upon launch.',
    `Contact: ${origin}/status#security`,
    `Expires: ${expires}`,
    'Preferred-Languages: zh-CN, en',
    `Canonical: ${origin}/.well-known/security.txt`,
    `Policy: ${origin}/legal/aup`,
    '',
  ].join('\n')

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      Vary: 'Host, X-Forwarded-Proto',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
