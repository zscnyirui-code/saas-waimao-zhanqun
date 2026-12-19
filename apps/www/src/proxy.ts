import { type NextRequest, NextResponse } from 'next/server'
import { isKnownStatusIncidentId } from '@/lib/status-incidents'

/**
 * WWW-STATUS-404-CODE（遗漏核查报告 PR 1277 §5-3）官网 /status/incidents/[id] 请求边界 404 守卫（Next.js 16 proxy）：
 * - 根级 `src/app/loading.tsx` 包裹 Suspense 边界（锁测要求保留），若未知事件 ID 直接落入动态 `[id]/page.tsx`，
 *   非爬虫浏览器 UA 会在页面 `notFound()` 执行前先收到流式 HTTP 200 响应头（内嵌 `NEXT_HTTP_ERROR_FALLBACK;404`）；
 * - 在 Next.js 16 `proxy.ts` 层对 `/status/incidents/:path*` 先行核对静态 `STATIC_STATUS_INCIDENT_IDS` 白名单：
 *   未知 slug、空段、多段路径、特殊字符或路径穿越请求直接内部重写至顶层未匹配路由路径并附带 `X-Robots-Tag: noindex`，
 *   由 App Router 在刷出任何 200 流式分块前直接返回真实 HTTP 404 状态码与 `src/app/not-found.tsx` 双语友好引导页。
 */
export const INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH = '/__www_status_incident_not_found__'

const INCIDENTS_PREFIX = '/status/incidents'

export type StatusIncidentRouteGuardDecision = { readonly action: 'pass'; readonly incidentId?: string } | { readonly action: 'not-found' }

export function resolveStatusIncidentRouteGuard(pathname: string, rawUrl?: string): StatusIncidentRouteGuardDecision {
  if (rawUrl) {
    const schemeIdx = rawUrl.indexOf('://')
    const pathStart = schemeIdx >= 0 ? rawUrl.indexOf('/', schemeIdx + 3) : rawUrl.indexOf('/')
    if (pathStart >= 0) {
      const qIdx = rawUrl.indexOf('?', pathStart)
      const hIdx = rawUrl.indexOf('#', pathStart)
      const endIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : rawUrl.length
      const rawPathname = rawUrl.slice(pathStart, endIdx)
      if (rawPathname === INCIDENTS_PREFIX || rawPathname.startsWith(`${INCIDENTS_PREFIX}/`)) {
        const rawRest = rawPathname.slice(INCIDENTS_PREFIX.length).replace(/^\/+/, '')
        if (!rawRest || rawRest.includes('/') || rawRest.includes('\\') || /%/i.test(rawRest) || rawRest.includes('..')) {
          return { action: 'not-found' }
        }
      }
    }
  }

  if (pathname === INCIDENTS_PREFIX) {
    return { action: 'not-found' }
  }
  if (!pathname.startsWith(`${INCIDENTS_PREFIX}/`)) {
    return { action: 'pass' }
  }

  const rest = pathname.slice(`${INCIDENTS_PREFIX}/`.length)
  if (!rest || rest.includes('/') || rest.includes('\\') || rest.includes('..') || !isKnownStatusIncidentId(rest)) {
    return { action: 'not-found' }
  }

  return { action: 'pass', incidentId: rest }
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl

  if (pathname === INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH) {
    const res = NextResponse.next()
    res.headers.set('X-Robots-Tag', 'noindex')
    return res
  }

  const decision = resolveStatusIncidentRouteGuard(pathname, request.url)
  if (decision.action === 'not-found') {
    const rewriteUrl = request.nextUrl.clone()
    rewriteUrl.pathname = INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH
    const res = NextResponse.rewrite(rewriteUrl)
    res.headers.set('X-Robots-Tag', 'noindex')
    return res
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/status/incidents', '/status/incidents/:path*', '/__www_status_incident_not_found__'],
}
