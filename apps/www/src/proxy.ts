import { negotiateAdminLocale } from '@platform/i18n'
import { type NextRequest, NextResponse } from 'next/server'
import { STATIC_HELP_ARTICLE_SLUGS, STATIC_TEMPLATE_SLUGS } from '@/components/detail-pages/detail-pages-model'
import { DEMO_SLUGS } from '@/lib/demo-slugs'
import { resolveLegalDoc } from '@/lib/legal-docs'
import { isKnownStatusIncidentId } from '@/lib/status-incidents'
import { readPublicHelpArticles } from '@/server/help-articles'
import { resolveApprovedLegalEdition } from '@/server/legal-edition'

/**
 * WWW-STATUS-404-CODE + 动态详情页请求边界真实 HTTP 404 守卫（Next.js 16 proxy）：
 * - 根级 `src/app/loading.tsx` 包裹 Suspense 边界（锁测要求保留），若未知动态段直接落入 `[id]/page.tsx` 或 `[slug]/page.tsx`，
 *   非爬虫浏览器 UA 会在页面 `notFound()` 执行前先收到流式 HTTP 200 响应头（内嵌 `NEXT_HTTP_ERROR_FALLBACK;404`）；
 * - 在 Next.js 16 `proxy.ts` 层对 `/status/incidents/:path*`、`/templates/:slug+`、`/help/:slug+` 与 `/legal/:path*`（含 `?version=`）先行核对静态白名单：
 *   未知 slug、多段路径、特殊字符或路径穿越请求直接内部重写至顶层未匹配路由路径并附带 `X-Robots-Tag: noindex`，
 *   由 App Router 在刷出任何 200 流式分块前直接返回真实 HTTP 404 状态码与双语友好 404 引导页。
 */
export const INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH = '/__www_status_incident_not_found__'

const INCIDENTS_PREFIX = '/status/incidents'
const TEMPLATES_PREFIX = '/templates'
const HELP_PREFIX = '/help'

const KNOWN_TEMPLATES = new Set<string>([...STATIC_TEMPLATE_SLUGS, ...DEMO_SLUGS])
// a demo's compiled site: any depth, but only plain path segments (no escapes, no `..`); the route answers what exists
const DEMO_SITE_PATH = /^\/templates\/([a-z0-9]+)\/site(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)*\/?$/
const isDemoSitePath = (rawPathname: string | null) => DEMO_SLUGS.includes(DEMO_SITE_PATH.exec(rawPathname ?? '')?.[1] ?? '')
const KNOWN_HELP_SLUGS = new Set<string>(STATIC_HELP_ARTICLE_SLUGS)

export type StatusIncidentRouteGuardDecision = { readonly action: 'pass'; readonly incidentId?: string } | { readonly action: 'not-found' }

function extractRawPathname(rawUrl?: string): string | null {
  if (!rawUrl) return null
  const schemeIdx = rawUrl.indexOf('://')
  const pathStart = schemeIdx >= 0 ? rawUrl.indexOf('/', schemeIdx + 3) : rawUrl.indexOf('/')
  if (pathStart < 0) return null
  const qIdx = rawUrl.indexOf('?', pathStart)
  const hIdx = rawUrl.indexOf('#', pathStart)
  const endIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : rawUrl.length
  return rawUrl.slice(pathStart, endIdx)
}

export function resolveStatusIncidentRouteGuard(pathname: string, rawUrl?: string): StatusIncidentRouteGuardDecision {
  const rawPathname = extractRawPathname(rawUrl)
  if (rawPathname && (rawPathname === INCIDENTS_PREFIX || rawPathname.startsWith(`${INCIDENTS_PREFIX}/`))) {
    const rawRest = rawPathname.slice(INCIDENTS_PREFIX.length).replace(/^\/+/, '')
    if (!rawRest || rawRest.includes('/') || rawRest.includes('\\') || /%/i.test(rawRest) || rawRest.includes('..')) {
      return { action: 'not-found' }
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

function resolveStaticDetailSlugGuard(pathname: string, rawUrl: string | undefined, prefix: string, knownSlugs: ReadonlySet<string>): 'pass' | 'not-found' {
  const rawPathname = extractRawPathname(rawUrl)
  if (rawPathname?.startsWith(`${prefix}/`)) {
    const rawRest = rawPathname.slice(prefix.length).replace(/^\/+/, '')
    if (!rawRest || rawRest.includes('/') || rawRest.includes('\\') || /%/i.test(rawRest) || rawRest.includes('..')) {
      return 'not-found'
    }
  }

  if (!pathname.startsWith(`${prefix}/`)) {
    return 'pass'
  }
  const rest = pathname.slice(`${prefix}/`.length)
  if (!rest || rest.includes('/') || rest.includes('\\') || rest.includes('..') || !knownSlugs.has(rest)) {
    return 'not-found'
  }
  return 'pass'
}

function isUnknownLegalRequest(pathname: string, version: string | null): boolean {
  if (pathname !== '/legal' && !pathname.startsWith('/legal/')) {
    return false
  }
  const resolution = resolveLegalDoc(pathname.split('/').slice(2).filter(Boolean))
  return resolution.status === 'unavailable' || resolveApprovedLegalEdition(resolution.slug, version ?? undefined).status === 'not_found'
}

const PUBLISHED_SLUG_RE = /^\/help\/([a-z0-9]+(?:-[a-z0-9]+)*)$/

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl

  if (pathname === INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH) {
    const res = NextResponse.next()
    res.headers.set('X-Robots-Tag', 'noindex')
    return res
  }

  const incidentDecision = resolveStatusIncidentRouteGuard(pathname, request.url)
  const templateDecision = isDemoSitePath(extractRawPathname(request.url))
    ? 'pass'
    : resolveStaticDetailSlugGuard(pathname, request.url, TEMPLATES_PREFIX, KNOWN_TEMPLATES)
  const helpDecision = resolveStaticDetailSlugGuard(pathname, request.url, HELP_PREFIX, KNOWN_HELP_SLUGS)

  const unknownLegal = isUnknownLegalRequest(pathname, request.nextUrl.searchParams.get('version'))

  // A help slug that is not built in exists only while Ops has it published. Next awaits a returned promise; the cast keeps
  // every other route synchronous for callers. The language is the one the page itself will use (i18n/request.ts).
  const slug = helpDecision === 'not-found' ? PUBLISHED_SLUG_RE.exec(pathname)?.[1] : undefined
  if (slug && process.env.DATABASE_URL?.trim()) {
    const locale = negotiateAdminLocale(request.cookies.get('www_locale')?.value, request.headers.get('accept-language'))
    return readPublicHelpArticles(locale, slug).then((found) => (found.length ? NextResponse.next() : notFoundRewrite(request))) as unknown as NextResponse
  }

  if (incidentDecision.action === 'not-found' || templateDecision === 'not-found' || helpDecision === 'not-found' || unknownLegal) {
    return notFoundRewrite(request)
  }

  return NextResponse.next()
}

function notFoundRewrite(request: NextRequest): NextResponse {
  // 重写目标必须与服务器自己拼出的请求地址同源（配合 next.config 的 skipProxyUrlNormalize）：nextUrl 会把 127.0.0.1 改写成
  // localhost，经 nginx（X-Forwarded-Proto: https）时 next start 会把它当外部地址、用 https 回连明文端口而返回 500。
  const rewriteUrl = new URL(INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH, request.url)
  const res = NextResponse.rewrite(rewriteUrl)
  res.headers.set('X-Robots-Tag', 'noindex')
  return res
}

export const config = {
  matcher: ['/status/incidents', '/status/incidents/:path*', '/templates/:slug+', '/help/:slug+', '/legal/:path*', '/__www_status_incident_not_found__'],
}
