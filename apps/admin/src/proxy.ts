import { accessGate } from '@platform/access-gate'
import { type NextRequest, NextResponse } from 'next/server'

const ADMIN_SESSION_COOKIE = 'admin_session'

function isAdminPublicPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/signup' ||
    pathname.startsWith('/signup/') ||
    pathname.startsWith('/invite/') ||
    pathname.startsWith('/api/')
  )
}

/**
 * DEPLOY-ACCESS-GATE-PAGE + 商户后台统一会话边界（Next.js 16 proxy）：
 * - 测试服配置 ACCESS_GATE_PASSWORD 时，所有页面与接口先过共用访问密码网页（替代 nginx Basic Auth 弹窗），
 *   /api/health 与静态资源不拦；未配置密码（本机开发、单测）时放行。
 * - 除 /login、/login/*、/signup、/signup/*、/invite/*、/api/* 外，未携带 admin_session 会话 Cookie 的页面请求统一 307 重定向至 /login，
 *   消除未登录直出壳页的不一致行为；携带 Cookie 的请求继续由页面与接口执行完整服务端会话校验。
 */
export async function proxy(request: NextRequest): Promise<Response> {
  const gated = await accessGate(request, { password: process.env.ACCESS_GATE_PASSWORD, appLabel: { 'zh-CN': '商户后台', en: 'Merchant Admin' } })
  if (gated) return gated

  const { pathname } = request.nextUrl
  if (!isAdminPublicPath(pathname)) {
    const rawToken = request.cookies.get(ADMIN_SESSION_COOKIE)?.value
    if (!rawToken || rawToken.trim().length === 0) {
      return NextResponse.redirect(new URL('/login', request.url), 307)
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
}
