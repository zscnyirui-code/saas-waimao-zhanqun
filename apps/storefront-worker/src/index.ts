// @platform/storefront-worker：C7 边缘静态托管、域隔离与 Cookie 剥离 + D1/D5/G1/E1 同域 /_api/* 网关 + E3 Webhook 验签入口。

import { AppError } from '@platform/core'
import { certificatePageGone, withoutLapsedCertificates, withoutLapsedSitemapEntries } from '@platform/renderer/certificate-marks'
import { readPublicPreferredHostname } from '../../../packages/db-repositories/src/public-inquiry-target-read.ts'
import { handleApiRequest } from './api.ts'
import { handleFormSelfTest } from './form-selftest.ts'
import {
  buildSafeResponseHeaders,
  DEFAULT_MAX_JSON_BODY_BYTES,
  errorResponse,
  extractRequestHostname,
  jsonResponse,
  normalizeHostname,
  withPreservedRedirectHeaders,
} from './http.ts'
import { handleInboundMail, INBOUND_MAIL_PATH } from './inbound-mail.ts'
import { createCertificateReader, createSiteStateReader, siteUnavailableResponse } from './site-state.ts'
import type { StorefrontWorkerApp, StorefrontWorkerConfig } from './types.ts'
import { handlePaymentWebhookRequest } from './webhook.ts'
import { handleWhatsappClick, WHATSAPP_CLICK_PATH, WHATSAPP_SCRIPT_PATH, withWhatsappClickScript } from './whatsapp-click.ts'

export { computeDurableInquiryReceiptRef } from './api.ts'
export * from './buyer-pageview-beacon.ts'
export { signFormSelfTest } from './form-selftest.ts'
export * from './types.ts'

/** The preferred hostname to redirect to, or null. A failed lookup serves the page: the static site does not depend on the database. */
async function preferredHostname(config: StorefrontWorkerConfig, hostname: string): Promise<string | null> {
  const edgeDb = config.pgEdge?.edgeDb
  if (!edgeDb) return null
  const { edgeKv } = config.runtime.adapters
  const tenantId = (await edgeKv.resolveHost(hostname))?.tenantId
  if (!tenantId) return null
  try {
    const preferred = await readPublicPreferredHostname(edgeDb, { tenantId, hostname, platformSiteRootDomain: config.platformSiteRootDomain })
    // only redirect to a host this storefront can actually serve for the same tenant
    return preferred && (await edgeKv.resolveHost(preferred))?.tenantId === tenantId ? preferred : null
  } catch (err) {
    console.error('[storefront-worker] preferred domain lookup failed:', err instanceof Error ? err.message : err)
    return null
  }
}

export function createStorefrontWorker(config: StorefrontWorkerConfig): StorefrontWorkerApp {
  const webhookApiDomain = normalizeHostname(config.webhookApiDomain)
  const adminControlPlaneDomain = normalizeHostname(config.adminControlPlaneDomain)
  const maxJsonBodyBytes =
    typeof config.maxJsonBodyBytes === 'number' && Number.isFinite(config.maxJsonBodyBytes) && config.maxJsonBodyBytes > 0
      ? Math.floor(config.maxJsonBodyBytes)
      : DEFAULT_MAX_JSON_BODY_BYTES
  const nowMs = config.nowMs ?? (() => Date.now())
  const readSiteState = createSiteStateReader(config.pgEdge?.edgeDb, () => config.runtime.adapters.edgeKv)
  const readCertificates = createCertificateReader(config.pgEdge?.edgeDb, () => config.runtime.adapters.edgeKv)

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        let url: URL
        try {
          url = new URL(request.url)
        } catch {
          throw new AppError('invalid_input', 'Malformed request URL')
        }

        const hostname = extractRequestHostname(request, url)

        // C7-05：严格域隔离，严禁在管理控制面域名响应任何买家页面或买家接口
        if (adminControlPlaneDomain && hostname === adminControlPlaneDomain) {
          return jsonResponse(
            403,
            {
              code: 'forbidden',
              message: 'Storefront traffic is not served on the admin control plane domain',
            },
            { noindex: true },
          )
        }

        // E3：外部支付机构 Webhook 网关
        if (url.pathname === '/webhooks/payment') {
          return await handlePaymentWebhookRequest({
            request,
            hostname,
            webhookApiDomain,
            runtime: config.runtime,
            maxJsonBodyBytes,
          })
        }

        // D3-11: buyer replies arriving through the mail provider's signed webhook
        if (url.pathname === INBOUND_MAIL_PATH) {
          return await handleInboundMail(request, config.pgEdge, nowMs())
        }

        // C7-09: a frozen, suspended or taken-down site serves neither pages nor its own endpoints. The payment and mail
        // webhooks above come from providers, not from the site, and are still recorded.
        const siteState = await readSiteState(hostname)
        const isApi = url.pathname === '/_api' || url.pathname.startsWith('/_api/')
        if (isApi && (siteState === 'FROZEN' || siteState === 'OFFLINE')) return siteUnavailableResponse(siteState)

        // D1-11：WhatsApp 点击记录与它的页面脚本
        if (url.pathname === WHATSAPP_SCRIPT_PATH || url.pathname === WHATSAPP_CLICK_PATH) {
          return await handleWhatsappClick(request, hostname, config.runtime, config.pgEdge)
        }

        // A7-03：商户后台签名发起的表单投递自检
        if (url.pathname === '/_api/form-selftest') {
          return await handleFormSelfTest(request, hostname, config, nowMs())
        }

        // D1/D5/G1/E1/I2：买家端同域 /_api/* REST 接口
        if (url.pathname === '/_api' || url.pathname.startsWith('/_api/')) {
          return await handleApiRequest({
            request,
            url,
            hostname,
            runtime: config.runtime,
            maxJsonBodyBytes,
            nowMs: nowMs(),
            pgEdge: config.pgEdge,
            firstPartyPageviewBeacon: config.firstPartyPageviewBeacon,
          })
        }

        // C7：静态站点边缘托管（仅允许 GET / HEAD）
        const method = request.method.toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') {
          return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
        }

        const query: Record<string, string> = {}
        for (const [key, value] of url.searchParams.entries()) {
          query[key] = value
        }

        const safeHeaders: Record<string, string> = {}
        for (const [key, value] of request.headers.entries()) {
          const lower = key.toLowerCase()
          if (lower === 'cookie' || lower === 'authorization') continue
          safeHeaders[lower] = value
        }

        let edgeRes = await config.runtime.siteEngine.handleStorefrontRequest(
          {
            method,
            hostname,
            pathname: url.pathname,
            query,
            headers: safeHeaders,
            storedSiteState: siteState ?? undefined,
          },
          nowMs(),
        )

        if ((edgeRes.status === 301 || edgeRes.status === 302) && url.search.length > 1) {
          const nextHeaders = withPreservedRedirectHeaders(edgeRes.status, edgeRes.headers, url.search)
          if (nextHeaders !== edgeRes.headers) {
            edgeRes = { ...edgeRes, headers: nextHeaders }
          }
        }

        if (edgeRes.status === 404) {
          const dynamicQuoteMatch = /^(?:\/([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*))?\/quote\/([A-Za-z0-9_-]{20,256})(\/checkout)?\/?$/.exec(url.pathname)
          if (dynamicQuoteMatch) {
            const localePrefix = dynamicQuoteMatch[1] ? `/${dynamicQuoteMatch[1]}` : ''
            const checkoutSuffix = dynamicQuoteMatch[3] ?? ''
            const entryRes = await config.runtime.siteEngine.handleStorefrontRequest(
              {
                method,
                hostname,
                pathname: `${localePrefix}/quote${checkoutSuffix}`,
                query,
                headers: safeHeaders,
                storedSiteState: siteState ?? undefined,
              },
              nowMs(),
            )
            if (entryRes.status === 200) {
              edgeRes = {
                ...entryRes,
                headers: {
                  ...entryRes.headers,
                  'cache-control': 'no-store',
                  'x-robots-tag': 'noindex, nofollow',
                },
              }
            }
          }
        }

        // C8-07: other hostnames of a site 301 to its preferred domain (never previews, frozen or offline pages)
        if (config.pgEdge && query.preview === undefined && [200, 301, 404].includes(edgeRes.status)) {
          const preferred = await preferredHostname(config, hostname)
          if (preferred) {
            edgeRes = {
              status: 301,
              headers: { ...edgeRes.headers, location: `https://${preferred}${url.pathname}${url.search}`, 'cache-control': 'public, max-age=60' },
              body: '',
            }
          }
        }

        // B2-09: a generated page that only listed certificates is gone with them, for HEAD too
        const today = new Date(nowMs()).toISOString().slice(0, 10)
        let states: Awaited<ReturnType<typeof readCertificates>> | undefined
        const certificates = async () => {
          states ??= await readCertificates(hostname)
          return states
        }
        // the factory page is the only one built so; a HEAD answer has no body to read, so its page is fetched
        const factory = edgeRes.status === 200 && /\/factory\/?$/.test(url.pathname)
        const whole =
          factory && method === 'HEAD'
            ? await config.runtime.siteEngine.handleStorefrontRequest(
                { method: 'GET', hostname, pathname: url.pathname, query, headers: safeHeaders, storedSiteState: siteState ?? undefined },
                nowMs(),
              )
            : edgeRes
        const page = factory ? (whole.rawBody ? new TextDecoder().decode(whole.rawBody) : whole.body) : undefined
        if (page?.includes('name="cert-page"') && certificatePageGone(page, today, await certificates())) {
          edgeRes = await config.runtime.siteEngine.handleStorefrontRequest(
            { method, hostname, pathname: `${url.pathname.replace(/\/$/, '')}/_gone`, query, headers: safeHeaders, storedSiteState: siteState ?? undefined },
            nowMs(),
          )
        }

        const headers = buildSafeResponseHeaders(edgeRes.headers)
        const emptyBody =
          method === 'HEAD' || edgeRes.status === 204 || edgeRes.status === 304 || (edgeRes.status >= 300 && edgeRes.status < 400 && !edgeRes.body)
        const responseBody = emptyBody ? null : edgeRes.rawBody ? new Uint8Array(edgeRes.rawBody) : edgeRes.body
        // B2-09: a certificate that has ended since the publish is no longer shown
        let shownBody = responseBody
        const type = headers.get('content-type')?.toLowerCase() ?? ''
        if (shownBody && (type.includes('text/html') || type.includes('xml'))) {
          const text = typeof shownBody === 'string' ? shownBody : new TextDecoder().decode(shownBody)
          if (text.includes('data-cert'))
            shownBody = type.includes('text/html')
              ? withoutLapsedCertificates(text, today, await certificates())
              : withoutLapsedSitemapEntries(text, today, await certificates())
        }
        return new Response(withWhatsappClickScript(shownBody, headers.get('content-type')), {
          status: edgeRes.status,
          headers,
        })
      } catch (err) {
        return errorResponse(err)
      }
    },
  }
}
