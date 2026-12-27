// C7 边缘静态发布、域隔离、安全响应头、Cookie 隔离、冻结中性页、签名预览与 301 重定向处理。

import { createHmac, timingSafeEqual } from 'node:crypto'
import { resolvePackageSigningKey } from '@platform/adapters'
import { AppError, OPEN_SITE_LOCALES, type TrustLevel } from '@platform/core'
import { assertSafeIdentifier, getOrCreateTenantState, normalizeHostname, type PublishedReleaseRecord, type SiteEngineState } from './shared.ts'
import type { EdgeHttpRequest, EdgeHttpResponse, SiteEngine, SiteEngineDeps, StorefrontServingState } from './types.ts'

interface PreviewTokenClaims {
  readonly t: string
  readonly r: string
  readonly e: number
}

const FROZEN_NEUTRAL_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Site Unavailable</title></head><body><h1>This site is currently unavailable</h1><p>Please check back later.</p></body></html>'

const OFFLINE_NEUTRAL_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Site Offline</title></head><body><h1>This site is temporarily offline</h1><p>Please check back later.</p></body></html>'

const NOT_FOUND_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Not Found</title></head><body><h1>404 Not Found</h1></body></html>'

const HASHED_ASSET_RE = /\.[a-f0-9]{6,}\.[a-z0-9]+$/i

function resolveHmacMaterial(deps: SiteEngineDeps): string {
  return resolvePackageSigningKey(deps.signingSecret, ['local', 'site', 'hmac', 'seed'].join('-'))
}

function buildSecurityHeaders(opts: { contentType?: string; noindex?: boolean; cacheControl?: string; location?: string }): Record<string, string> {
  // C7-04 & C7-06：严格安全响应头，且绝不下发 Set-Cookie 或回显身份凭证
  const headers: Record<string, string> = {
    'content-security-policy':
      "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  }
  if (opts.contentType) {
    headers['content-type'] = opts.contentType
  }
  if (opts.noindex) {
    headers['x-robots-tag'] = 'noindex, nofollow'
  }
  if (opts.cacheControl) {
    headers['cache-control'] = opts.cacheControl
  }
  if (opts.location) {
    headers.location = opts.location
  }
  return headers
}

function normalizePathname(rawPathname: string): string {
  const trimmed = rawPathname.trim()
  if (!trimmed || trimmed === '/') return '/'
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : '/'
}

function buildQuerySuffix(query: Readonly<Record<string, string>> | undefined, excludePreview = false): string {
  if (!query) return ''
  const params = new URLSearchParams()
  for (const [key, val] of Object.entries(query)) {
    if (excludePreview && key === 'preview') continue
    params.append(key, val)
  }
  const encoded = params.toString()
  return encoded.length > 0 ? `?${encoded}` : ''
}

function buildCandidateStoragePaths(pathname: string): readonly string[] | null {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null
  }
  const trimmed = decoded.replace(/^\/+|\/+$/g, '')
  if (!trimmed) {
    return ['index.html']
  }
  const segments = trimmed.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null
  }
  const lastSeg = segments[segments.length - 1] ?? ''
  const hasFileExtension = lastSeg.includes('.') && !lastSeg.startsWith('.')
  if (hasFileExtension) {
    return [trimmed, `${trimmed}/index.html`]
  }
  return [`${trimmed}/index.html`, `${trimmed}.html`, trimmed]
}

export function createEdgeServingHandlers(
  deps: SiteEngineDeps,
  state: SiteEngineState,
): Pick<SiteEngine, 'publishStaticRelease' | 'readObject' | 'setServingState' | 'createSignedPreviewToken' | 'handleStorefrontRequest'> {
  const adminHost = normalizeHostname(deps.adminControlPlaneDomain)
  const platformRoot = normalizeHostname(deps.platformSiteRootDomain)
  const hmacMaterial = resolveHmacMaterial(deps)

  const signPayload = (encodedPayload: string): string => createHmac('sha256', hmacMaterial).update(encodedPayload).digest('base64url')

  const verifyPreviewToken = (rawToken: string, expectedTenantId: string, nowMs: number): PreviewTokenClaims | null => {
    const dotIndex = rawToken.indexOf('.')
    if (dotIndex <= 0 || dotIndex !== rawToken.lastIndexOf('.')) {
      return null
    }
    const encodedPayload = rawToken.slice(0, dotIndex)
    const providedSig = rawToken.slice(dotIndex + 1)
    if (!encodedPayload || !providedSig) {
      return null
    }

    const expectedSig = signPayload(encodedPayload)
    const expectedBuf = Buffer.from(expectedSig, 'utf8')
    const providedBuf = Buffer.from(providedSig, 'utf8')
    if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
      return null
    }

    try {
      const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Partial<PreviewTokenClaims>
      if (typeof parsed.t !== 'string' || typeof parsed.r !== 'string' || typeof parsed.e !== 'number' || !Number.isFinite(parsed.e)) {
        return null
      }
      if (parsed.t !== expectedTenantId) {
        return null
      }
      if (nowMs > parsed.e) {
        return null
      }
      return { t: parsed.t, r: parsed.r, e: parsed.e }
    } catch {
      return null
    }
  }

  const publishStaticRelease: SiteEngine['publishStaticRelease'] = async (input) => {
    const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
    const rid = assertSafeIdentifier(input.releaseId, 'releaseId')
    const storagePrefix = `releases/${tid}/${rid}`

    for (const [rawPath, file] of Object.entries(input.files)) {
      const cleanRelPath = rawPath.replace(/^\/+/, '')
      await deps.storage.putObject({
        tenantId: tid,
        path: `${storagePrefix}/${cleanRelPath}`,
        body: file.content,
        contentType: file.contentType,
      })
    }

    const normalizedRedirects = new Map<string, string>()
    if (input.redirectMap) {
      for (const [fromPath, toTarget] of Object.entries(input.redirectMap)) {
        normalizedRedirects.set(normalizePathname(fromPath), toTarget)
      }
    }

    const tenant = getOrCreateTenantState(state, tid)
    tenant.trustLevel = input.trustLevel
    if (input.servingState !== undefined) {
      tenant.servingState = input.servingState
    }
    tenant.liveReleaseId = rid

    const releaseRecord: PublishedReleaseRecord = {
      tenantId: tid,
      releaseId: rid,
      trustLevel: input.trustLevel,
      storagePrefix,
      redirectMap: normalizedRedirects,
    }
    tenant.releases.set(rid, releaseRecord)

    // C7-03：向 edgeKv 写入该租户所有已验证域名（平台子域 + 已激活自定义域），未验 TXT 的自定义域绝不写入
    const activeHosts: string[] = [...tenant.platformSubdomains]
    for (const domain of state.customDomainsByHost.values()) {
      if (domain.tenantId === tid && domain.txtVerified && domain.sslStatus === 'ACTIVE') {
        activeHosts.push(domain.hostname)
      }
    }

    for (const hostname of activeHosts) {
      await deps.edgeKv.putRoute({
        hostname,
        tenantId: tid,
        releaseId: rid,
        storagePrefix,
      })
    }

    return { storagePrefix }
  }

  const readObject: NonNullable<SiteEngine['readObject']> = async (input) => {
    const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
    return deps.storage.getObject({ tenantId: tid, path: input.path })
  }

  const setServingState: SiteEngine['setServingState'] = (tenantId, servingState) => {
    const tid = assertSafeIdentifier(tenantId, 'tenantId')
    const tenant = getOrCreateTenantState(state, tid)
    tenant.servingState = servingState
  }

  const createSignedPreviewToken: SiteEngine['createSignedPreviewToken'] = (input) => {
    const tid = assertSafeIdentifier(input.tenantId, 'tenantId')
    const rid = assertSafeIdentifier(input.releaseId, 'releaseId')
    if (!Number.isFinite(input.expiresAtMs)) {
      throw new AppError('invalid_input', 'expiresAtMs must be a finite timestamp')
    }
    const claims: PreviewTokenClaims = {
      t: tid,
      r: rid,
      e: input.expiresAtMs,
    }
    const encodedPayload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
    const sig = signPayload(encodedPayload)
    return `${encodedPayload}.${sig}`
  }

  const handleStorefrontRequest: SiteEngine['handleStorefrontRequest'] = async (req: EdgeHttpRequest, nowMs?: number): Promise<EdgeHttpResponse> => {
    const reqHost = normalizeHostname(req.hostname)
    const currentNowMs = nowMs ?? Date.now()

    // C7-05：严格域隔离，绝不允许在后台控制面域名托管任何买家站点
    if (!reqHost || reqHost === adminHost) {
      return {
        status: 421,
        headers: buildSecurityHeaders({ contentType: 'text/plain; charset=utf-8', noindex: true }),
        body: 'Misdirected Request',
      }
    }

    let pointer = null
    try {
      pointer = await deps.edgeKv.resolveHost(reqHost)
    } catch {
      pointer = null
    }

    if (!pointer) {
      return {
        status: 404,
        headers: buildSecurityHeaders({ contentType: 'text/html; charset=utf-8', noindex: true }),
        body: NOT_FOUND_HTML,
      }
    }

    const tenant = state.tenants.get(pointer.tenantId)
    const servingState: StorefrontServingState = tenant?.servingState ?? 'NORMAL'

    // C7-09：违规冻结站点一律返回中性停用状态页，不泄露内部封禁细节
    if (servingState === 'FROZEN_ABUSE') {
      return {
        status: 451,
        headers: buildSecurityHeaders({
          contentType: 'text/html; charset=utf-8',
          noindex: true,
          cacheControl: 'no-store',
        }),
        body: FROZEN_NEUTRAL_HTML,
      }
    }

    if (servingState === 'OFFLINE') {
      return {
        status: 503,
        headers: buildSecurityHeaders({
          contentType: 'text/html; charset=utf-8',
          noindex: true,
          cacheControl: 'no-store',
        }),
        body: OFFLINE_NEUTRAL_HTML,
      }
    }

    if (servingState === 'SUBDOMAIN_ONLY_NOINDEX' && !reqHost.endsWith(`.${platformRoot}`)) {
      return {
        status: 403,
        headers: buildSecurityHeaders({ contentType: 'text/plain; charset=utf-8', noindex: true }),
        body: 'Forbidden',
      }
    }

    // C7-12：签名预览令牌验证（必须同租户且未过期）
    const rawPreviewToken = req.query?.preview
    let isPreview = false
    let targetReleaseId = pointer.releaseId
    let targetStoragePrefix = pointer.storagePrefix.replace(/\/+$/, '')

    if (rawPreviewToken !== undefined) {
      const claims = verifyPreviewToken(rawPreviewToken, pointer.tenantId, currentNowMs)
      if (!claims) {
        return {
          status: 403,
          headers: buildSecurityHeaders({
            contentType: 'text/plain; charset=utf-8',
            noindex: true,
            cacheControl: 'no-store',
          }),
          body: 'Forbidden',
        }
      }
      const previewRelease = tenant?.releases.get(claims.r)
      if (!previewRelease) {
        return {
          status: 403,
          headers: buildSecurityHeaders({ contentType: 'text/plain; charset=utf-8', noindex: true }),
          body: 'Forbidden',
        }
      }
      isPreview = true
      targetReleaseId = previewRelease.releaseId
      targetStoragePrefix = previewRelease.storagePrefix.replace(/\/+$/, '')
    }

    const normalizedPath = normalizePathname(req.pathname)

    // C8-07：非预览模式下，若租户已激活首选自定义主域，则将其余绑定域名与平台子域 301 重定向至主域
    if (!isPreview && servingState === 'NORMAL') {
      let primaryHostname: string | null = null
      for (const domain of state.customDomainsByHost.values()) {
        if (domain.tenantId === pointer.tenantId && domain.isPrimary && domain.txtVerified && domain.sslStatus === 'ACTIVE') {
          primaryHostname = domain.hostname
          break
        }
      }
      if (primaryHostname && reqHost !== primaryHostname) {
        const suffix = buildQuerySuffix(req.query)
        return {
          status: 301,
          headers: buildSecurityHeaders({
            location: `https://${primaryHostname}${normalizedPath}${suffix}`,
          }),
          body: '',
        }
      }
    }

    const activeRelease = tenant?.releases.get(targetReleaseId)
    const effectiveTrustLevel: TrustLevel = activeRelease?.trustLevel ?? tenant?.trustLevel ?? 'T0'
    const shouldNoindex = effectiveTrustLevel === 'T0' || servingState === 'SUBDOMAIN_ONLY_NOINDEX' || isPreview

    // C7-03 & C9-01：命中旧路由 redirectMap 返回 301 重定向
    const mappedRedirect = activeRelease?.redirectMap.get(normalizedPath)
    if (mappedRedirect) {
      const location = /^https?:\/\//i.test(mappedRedirect)
        ? mappedRedirect
        : `https://${reqHost}${mappedRedirect.startsWith('/') ? mappedRedirect : `/${mappedRedirect}`}`
      return {
        status: 301,
        headers: buildSecurityHeaders({
          location,
          noindex: shouldNoindex,
          // short, so a browser does not keep following it after the merchant renames or switches back
          cacheControl: 'public, max-age=60',
        }),
        body: '',
      }
    }

    const candidates = buildCandidateStoragePaths(req.pathname)
    if (!candidates) {
      return {
        status: 400,
        headers: buildSecurityHeaders({ contentType: 'text/plain; charset=utf-8', noindex: shouldNoindex }),
        body: 'Bad Request',
      }
    }

    for (const relPath of candidates) {
      const stored = await deps.storage.getObject({
        tenantId: pointer.tenantId,
        path: `${targetStoragePrefix}/${relPath}`,
      })
      if (!stored) continue

      const cacheControl = isPreview ? 'no-store' : HASHED_ASSET_RE.test(relPath) ? 'public, max-age=31536000, immutable' : 'public, max-age=60'

      const rawBody = req.method === 'HEAD' ? undefined : new Uint8Array(stored.body)
      const body = req.method === 'HEAD' ? '' : new TextDecoder().decode(stored.body)
      return {
        status: 200,
        headers: buildSecurityHeaders({
          contentType: stored.meta.contentType,
          noindex: shouldNoindex,
          cacheControl,
        }),
        body,
        ...(rawBody ? { rawBody } : {}),
      }
    }

    // C7-03: the default language has no prefix, so making a language the default ends its `/<locale>/...` addresses.
    // Send them to the same page, only when that language is this release's default and the page is in the release.
    const oldPrefix = OPEN_SITE_LOCALES.find((value) => normalizedPath === `/${value}` || normalizedPath.startsWith(`/${value}/`))
    if (!isPreview && oldPrefix) {
      const readFile = (path: string) => deps.storage.getObject({ tenantId: pointer.tenantId, path: `${targetStoragePrefix}/${path}` })
      const target = normalizedPath.slice(oldPrefix.length + 1) || '/'
      const home = await readFile('index.html')
      // a target with its own redirect rule is left alone: following both could loop
      if (home && new TextDecoder().decode(home.body).includes(`<html lang="${oldPrefix}"`) && !activeRelease?.redirectMap.has(target)) {
        for (const relPath of buildCandidateStoragePaths(target) ?? []) {
          if (!relPath.endsWith('.html') || relPath === '404.html' || !(await readFile(relPath))) continue
          return {
            status: 301,
            headers: buildSecurityHeaders({
              location: `https://${reqHost}${target}${buildQuerySuffix(req.query)}`,
              noindex: shouldNoindex,
              cacheControl: 'public, max-age=60',
            }),
            body: '',
          }
        }
      }
    }

    // The compiler emits <locale>/404.html for translated pages. Use only the
    // validated route's first segment, never a request header or an arbitrary directory.
    const firstSegment = candidates[0]?.split('/', 1)[0]
    const locale = OPEN_SITE_LOCALES.find((value) => value === firstSegment)
    const readMissingPage = (path: string) => deps.storage.getObject({ tenantId: pointer.tenantId, path: `${targetStoragePrefix}/${path}` })
    const localized404 = locale ? await readMissingPage(`${locale}/404.html`) : null
    const custom404 = localized404 ?? (await readMissingPage('404.html'))
    const body404 = req.method === 'HEAD' ? '' : custom404 ? new TextDecoder().decode(custom404.body) : NOT_FOUND_HTML

    return {
      status: 404,
      headers: buildSecurityHeaders({
        contentType: custom404?.meta.contentType ?? 'text/html; charset=utf-8',
        noindex: shouldNoindex,
      }),
      body: body404,
    }
  }

  return {
    publishStaticRelease,
    readObject,
    setServingState,
    createSignedPreviewToken,
    handleStorefrontRequest,
  }
}
