import { accessGate, publicUrl } from '@platform/access-gate'
import { type NextRequest, NextResponse } from 'next/server'
import { isOpsQaRequestAllowed, isOpsQaSessionAllowed, OPS_QA_ORIGIN } from '@/server/qa-session-policy'
import { isOpsPublicPath, OPS_SESSION_COOKIE, resolveOpsSessionSecret, sanitizeOpsRedirectPath, verifyOpsSession } from '@/server/staff-session'

/**
 * I1-08 运营台请求边界鉴权代理（Next.js 16 proxy）：
 * - 除 /login、/api/health 与静态资源外，所有路由均强制要求带 mfaVerified=true 的签名 ops_session Cookie；
 * - 未登录页面请求 307 跳转 /login?next=<safePath>；未登录 API 请求返回 401 JSON。
 * - 测试服配置 ACCESS_GATE_PASSWORD 时，先过共用访问密码网页（@platform/access-gate）。
 */
export async function proxy(request: NextRequest): Promise<Response> {
  // DEPLOY-ACCESS-GATE-PAGE：测试服共用访问密码网页（替代 nginx Basic Auth 弹窗）；未配置密码时直接放行
  const gated = await accessGate(request, { password: process.env.ACCESS_GATE_PASSWORD, appLabel: { 'zh-CN': '平台运营台', en: 'Platform Ops' } })
  if (gated) return gated

  const { pathname, search } = request.nextUrl
  const secret = resolveOpsSessionSecret()
  const rawToken = request.cookies.get(OPS_SESSION_COOKIE)?.value
  const session = await verifyOpsSession(rawToken, secret)

  if (
    session?.qaTenantIds &&
    (publicUrl(request).origin !== OPS_QA_ORIGIN || !isOpsQaSessionAllowed(session) || !isOpsQaRequestAllowed(pathname, request.method))
  ) {
    return NextResponse.json({ code: 'forbidden', message: 'QA session is restricted to approved test reads' }, { status: 403 })
  }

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
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
}
