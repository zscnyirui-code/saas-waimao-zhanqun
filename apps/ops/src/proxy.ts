import { type NextRequest, NextResponse } from 'next/server'
import {
  isOpsPublicPath,
  OPS_SESSION_COOKIE,
  resolveOpsSessionSecret,
  sanitizeOpsRedirectPath,
  verifyOpsSession,
} from '@/server/staff-session'

/**
 * I1-08 运营台请求边界鉴权代理（Next.js 16 proxy）：
 * - 除 /login、/api/health 与静态资源外，所有路由均强制要求带 mfaVerified=true 的签名 ops_session Cookie；
 * - 未登录页面请求 307 跳转 /login?next=<safePath>；未登录 API 请求返回 401 JSON。
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl
  const secret = resolveOpsSessionSecret()
  const rawToken = request.cookies.get(OPS_SESSION_COOKIE)?.value
  const session = await verifyOpsSession(rawToken, secret)

  if (isOpsPublicPath(pathname)) {
    if (pathname === '/login' && session) {
      const target = sanitizeOpsRedirectPath(request.nextUrl.searchParams.get('next'))
      return NextResponse.redirect(new URL(target, request.url), 307)
    }
    return NextResponse.next()
  }

  if (!session) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json(
        {
          code: 'unauthorized',
          message: 'Staff authentication with 2FA required',
        },
        { status: 401 },
      )
    }

    const safeNext = sanitizeOpsRedirectPath(`${pathname}${search}`)
    const loginUrl = new URL('/login', request.url)
    loginUrl.searchParams.set('next', safeNext)
    return NextResponse.redirect(loginUrl, 307)
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt).*)'],
}
