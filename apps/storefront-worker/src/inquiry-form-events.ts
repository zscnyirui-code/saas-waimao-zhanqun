// G1-01: a buyer's first typing in an inquiry form is recorded as FORM_START and an accepted inquiry as FORM_SUBMIT.
// Started-but-not-sent forms are the drop-offs. No cookie, no field content; only the page path and the daily visitor hash.
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { BOT_USER_AGENT_PATTERN } from './buyer-pageview-beacon.ts'
import { jsonResponse, normalizeHostname, readBoundedBytes } from './http.ts'
import type { StorefrontPgEdgeConfig } from './types.ts'

export const FORM_SCRIPT_PATH = '/_api/form.js'
export const FORM_START_PATH = '/_api/form-start'
/** Set by the server from the same daily seed the page view uses; a client's own header is overwritten there. */
export const VISITOR_SEED_HEADER = 'x-visitor-seed'

const SCRIPT = `(function () {
  var sent = false
  document.addEventListener('input', function (event) {
    var form = event.target && event.target.form
    if (sent || !form || !/\\/_api\\/inquiry$/.test(form.getAttribute('action') || '') || !navigator.sendBeacon) return
    sent = navigator.sendBeacon('${FORM_START_PATH}', location.pathname)
  }, true)
})()
`

/** Adds the script to a served page that has an inquiry form; any other page is returned unchanged. */
export function withInquiryFormScript<T extends Uint8Array | string | null | undefined>(body: T, contentType: string | null): T | string {
  if (!body || !contentType?.toLowerCase().includes('text/html')) return body
  const html = typeof body === 'string' ? body : new TextDecoder().decode(body)
  if (!html.includes('action="/_api/inquiry"') || !html.includes('</body>')) return body
  return html.replace('</body>', `<script src="${FORM_SCRIPT_PATH}" defer></script></body>`)
}

export async function recordInquiryFormEvent(
  type: 'FORM_START' | 'FORM_SUBMIT',
  pagePath: string,
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  pgEdge: StorefrontPgEdgeConfig,
): Promise<void> {
  const userAgent = request.headers.get('user-agent') ?? ''
  const tenantId = (await runtime.adapters.edgeKv.resolveHost(hostname))?.tenantId
  if (!tenantId || !userAgent || BOT_USER_AGENT_PATTERN.test(userAgent) || !/^\/[^?#\s]*$/.test(pagePath)) return
  const seed = request.headers.get(VISITOR_SEED_HEADER) ?? `${request.headers.get('cf-connecting-ip') ?? ''}:${userAgent}`
  const country = request.headers.get('cf-ipcountry')?.trim().toUpperCase() ?? ''
  // G1-02: the same expression as edge_record_public_pageview, so one visitor has one hash for the day
  await pgEdge.edgeDb.asPublic({ tenantId }, (tx) =>
    tx.query(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, country)
       VALUES (app_tenant_id(), $1, encode(sha256(convert_to(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || app_tenant_id()::text || ':' || $2, 'UTF8')), 'hex'), $3, $4)`,
      [type, seed, pagePath.slice(0, 1024), /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : null],
    ),
  )
}

export async function handleInquiryFormBeacon(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  pgEdge: StorefrontPgEdgeConfig | undefined,
): Promise<Response> {
  if (new URL(request.url).pathname === FORM_SCRIPT_PATH) {
    return new Response(SCRIPT, {
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' },
    })
  }
  if (request.method !== 'POST') return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if ((origin && normalizeHostname(URL.parse(origin)?.hostname ?? '') !== normalizeHostname(hostname)) || (site && site !== 'same-origin')) {
    return jsonResponse(403, { code: 'forbidden', message: 'Cross-origin request rejected' }, { noindex: true })
  }
  if (!pgEdge) return jsonResponse(503, { code: 'service_unavailable', message: 'Form persistence is not configured' }, { noindex: true })
  const path = new TextDecoder().decode(await readBoundedBytes(request, 1024))
  await recordInquiryFormEvent('FORM_START', path, request, hostname, runtime, pgEdge)
  return new Response(null, { status: 204 })
}
