import { ACCESS_GATE_PATH, accessGate } from '@platform/access-gate'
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
 * Session boundary of the merchant admin (Next.js 16 proxy).
 * - Sign-in, signup, invitations and /api/* are public; any other page without a session cookie goes to /login with a 307.
 *   Pages and handlers still verify the session themselves.
 * - The shared test-server password no longer stands in front of merchants. /__access stays so the team can enter it
 *   to see one-time codes on the page (see server/on-page-code.ts).
 */
export async function proxy(request: NextRequest): Promise<Response> {
  const { pathname } = request.nextUrl
  if (pathname === ACCESS_GATE_PATH) {
    const gated = await accessGate(request, { password: process.env.ACCESS_GATE_PASSWORD, appLabel: { 'zh-CN': '商户后台', en: 'Merchant Admin' } })
    if (gated) return gated
  }

  if (!isAdminPublicPath(pathname)) {
    const rawToken = request.cookies.get(ADMIN_SESSION_COOKIE)?.value
    if (!rawToken || rawToken.trim().length === 0) {
      return NextResponse.redirect(new URL('/login', request.url), 307)
    }
  }

  // The website's /join hands over the visitor's language and industry; keep them for signup and the workspace that follows
  const signup = pathname === '/signup' ? request.nextUrl.searchParams : null
  const locale = signup?.get('locale')
  const keepLocale = locale === 'en' || locale === 'zh-CN'
  if (keepLocale) request.cookies.set('locale', locale)
  const response = keepLocale ? NextResponse.next({ request }) : NextResponse.next()
  if (keepLocale) response.cookies.set('locale', locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
  // Mirrors the latest signup link, so a choice from an earlier visit never carries over
  const industry = signup?.get('industry')
  if (industry === 'lighting' || industry === 'appliances') {
    response.cookies.set('join_industry', industry, { path: '/', maxAge: 60 * 60, sameSite: 'lax' })
  } else if (signup && request.cookies.has('join_industry')) {
    response.cookies.delete('join_industry')
  }
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
}
