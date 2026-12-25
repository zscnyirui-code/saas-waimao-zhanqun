// @platform/storefront-worker：C7 边缘静态托管、域隔离与 Cookie 剥离 + D1/D5/G1/E1 同域 /_api/* 网关 + E3 Webhook 验签入口。

import { AppError } from '@platform/core'
import { readPublicPreferredHostname } from '../../../packages/db-repositories/src/public-inquiry-target-read.ts'
import { handleApiRequest } from './api.ts'
import { handleFormSelfTest } from './form-selftest.ts'
import { buildSafeResponseHeaders, DEFAULT_MAX_JSON_BODY_BYTES, errorResponse, extractRequestHostname, jsonResponse, normalizeHostname } from './http.ts'
import { FORM_START_PATH, handleInquiryFormBeacon, recordInquiryFormEvent } from './inquiry-form-events.ts'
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

        // G1-01：询价表单开始填写的记录
        if (url.pathname === FORM_START_PATH) {
          return await handleInquiryFormBeacon(request, hostname, config.runtime, config.pgEdge)
        }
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
          const response = await handleApiRequest({
            request,
            url,
            hostname,
            runtime: config.runtime,
            maxJsonBodyBytes,
            nowMs: nowMs(),
            pgEdge: config.pgEdge,
            firstPartyPageviewBeacon: config.firstPartyPageviewBeacon,
          })
          if (url.pathname === '/_api/inquiry' && request.method === 'POST' && response.status < 400 && config.pgEdge) {
            const referer = URL.parse(request.headers.get('referer') ?? '')?.pathname ?? '/'
            // a lost statistic must never fail the inquiry itself
            await recordInquiryFormEvent('FORM_SUBMIT', referer, request, hostname, config.runtime, config.pgEdge).catch(() => {})
          }
          return response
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
          },
          nowMs(),
        )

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

        const headers = buildSafeResponseHeaders(edgeRes.headers)
        const emptyBody =
          method === 'HEAD' || edgeRes.status === 204 || edgeRes.status === 304 || (edgeRes.status >= 300 && edgeRes.status < 400 && !edgeRes.body)
        const responseBody = emptyBody ? null : edgeRes.rawBody ? new Uint8Array(edgeRes.rawBody) : edgeRes.body
        return new Response(withWhatsappClickScript(responseBody, headers.get('content-type')), {
          status: edgeRes.status,
          headers,
        })
      } catch (err) {
        return errorResponse(err)
      }
    },
  }
}
