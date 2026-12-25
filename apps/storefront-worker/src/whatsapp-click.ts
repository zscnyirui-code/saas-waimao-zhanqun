// D1-11: a buyer's click on a WhatsApp chat link is recorded once per page view as a G1 event. The link itself is not
// changed, so WhatsApp opens without waiting for the record; the record is not an inquiry.
import { createHash } from 'node:crypto'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { BOT_USER_AGENT_PATTERN } from './buyer-pageview-beacon.ts'
import { jsonResponse, normalizeHostname, readBoundedBytes } from './http.ts'
import type { StorefrontPgEdgeConfig } from './types.ts'

export const WHATSAPP_SCRIPT_PATH = '/_api/wa.js'
export const WHATSAPP_CLICK_PATH = '/_api/wa-click'

// share links (wa.me/?text=) have no number and are not a contact with the merchant
const CHAT_LINK_RE = /href="https:\/\/wa\.me\/\d/

const SCRIPT = `(function () {
  var sent = false
  function record(event) {
    var link = event.target && event.target.closest ? event.target.closest('a[href^="https://wa.me/"]') : null
    if (sent || !link || event.button > 1 || !/^https:\\/\\/wa\\.me\\/\\d/.test(link.href) || !navigator.sendBeacon) return
    sent = navigator.sendBeacon('${WHATSAPP_CLICK_PATH}', location.pathname)
  }
  document.addEventListener('click', record, true)
  document.addEventListener('auxclick', record, true)
})()
`

/** Adds the click script to a served page that has a WhatsApp chat link; any other page is returned unchanged. */
export function withWhatsappClickScript<T extends Uint8Array | string | null | undefined>(body: T, contentType: string | null): T | string {
  if (!body || !contentType?.toLowerCase().includes('text/html')) return body
  const html = typeof body === 'string' ? body : new TextDecoder().decode(body)
  if (!CHAT_LINK_RE.test(html) || !html.includes('</body>')) return body
  return html.replace('</body>', `<script src="${WHATSAPP_SCRIPT_PATH}" defer></script></body>`)
}

export async function handleWhatsappClick(
  request: Request,
  hostname: string,
  runtime: PlatformBackendRuntime,
  pgEdge: StorefrontPgEdgeConfig | undefined,
): Promise<Response> {
  if (new URL(request.url).pathname === WHATSAPP_SCRIPT_PATH) {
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
  if (!pgEdge) return jsonResponse(503, { code: 'service_unavailable', message: 'Click persistence is not configured' }, { noindex: true })

  const userAgent = request.headers.get('user-agent') ?? ''
  const path = new TextDecoder().decode(await readBoundedBytes(request, 1024))
  const tenantId = (await runtime.adapters.edgeKv.resolveHost(hostname))?.tenantId
  const done = new Response(null, { status: 204 })
  if (!tenantId || !userAgent || BOT_USER_AGENT_PATTERN.test(userAgent) || !/^\/[^?#\s]*$/.test(path)) return done

  // G1-02: the address and browser only enter a hash that changes every day; neither is stored
  const visitor = createHash('sha256')
    .update(`${new Date().toISOString().slice(0, 10)}:${tenantId}:${request.headers.get('cf-connecting-ip') ?? ''}:${userAgent}`)
    .digest('hex')
  const country = request.headers.get('cf-ipcountry')?.trim().toUpperCase() ?? ''
  await pgEdge.edgeDb.asPublic({ tenantId }, (tx) =>
    tx.query(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, country)
       VALUES (app_tenant_id(), 'WHATSAPP_CLICK', $1, $2, $3)`,
      [visitor, path, /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : null],
    ),
  )
  return done
}
