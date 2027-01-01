import { ACCESS_GATE_PATH, accessGate } from '@platform/access-gate'
import { parseIndustry } from '@platform/core/industries'
import { type NextRequest, NextResponse } from 'next/server'

const ADMIN_SESSION_COOKIE = 'admin_session'
// Same name as ONE_TIME_WEBHOOK_RECEIPT_COOKIE in server/tenant-webhooks, which would pull the database into the proxy
const WEBHOOK_RECEIPT_COOKIE = 'tp_wh_receipt_once'
/** Same value as SESSION_TTL_SEC in server/auth.ts, which would pull the database into the proxy */
const SESSION_IDLE_SEC = 14 * 24 * 60 * 60

/**
 * A1-05: the server moves the 14-day idle limit on each visit, so the browser keeps the cookie that long too. Only page
 * GETs: renewing on other requests or /api would undo a sign-out. The server still decides whether the session is valid.
 */
function renewSessionCookie(request: NextRequest, response: NextResponse): NextResponse {
  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value
  if (request.method !== 'GET' || request.nextUrl.pathname.startsWith('/api/') || !token?.trim()) return response
  // Secure by the same rule as cookieSecure in server/profile.ts
  const secure = process.env.NODE_ENV === 'production' && request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() !== 'http'
  response.cookies.set(ADMIN_SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: SESSION_IDLE_SEC })
  return response
}

function isAdminPublicPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/signup' ||
    pathname.startsWith('/signup/') ||
    pathname.startsWith('/invite/') ||
    // screenshots of help articles, which the website shows to visitors
    pathname.startsWith('/help-images/') ||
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

  // The website also sends a language to /login. Store it and take it out of the address, so a reload after using the language
  // switcher does not undo the choice. GET only: the switcher posts to the address it is on.
  const asked = pathname === '/login' && request.method === 'GET' ? request.nextUrl.searchParams.get('locale') : null
  if (asked === 'en' || asked === 'zh-CN') {
    const target = new URL(request.url)
    target.searchParams.delete('locale')
    const redirect = NextResponse.redirect(target, 307)
    redirect.cookies.set('locale', asked, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
    return renewSessionCookie(request, redirect)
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
  if (industry && parseIndustry(industry)) {
    response.cookies.set('join_industry', industry, { path: '/', maxAge: 60 * 60, sameSite: 'lax' })
  } else if (signup && request.cookies.has('join_industry')) {
    response.cookies.delete('join_industry')
  }
  renewSessionCookie(request, response)
  // G6-03: the new webhook signing secret is shown once. This page load still receives the receipt cookie and renders
  // it; the same response removes it, so a reload no longer has it. Appended raw and after every response.cookies call:
  // response.cookies would drop it again, or hide the cookie from the render that has to show it
  if (pathname === '/settings/data-api' && request.cookies.has(WEBHOOK_RECEIPT_COOKIE) && request.headers.get('sec-fetch-dest') !== 'empty') {
    response.headers.append('set-cookie', `${WEBHOOK_RECEIPT_COOKIE}=; Path=/settings/data-api; Max-Age=0; HttpOnly; SameSite=Lax`)
  }
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
}
