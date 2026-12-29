// Chatwoot website widget, injected at page-out time for tenants provisioned with a Chatwoot inbox.
// Runtime injection (like addHumanCheck) instead of compile-time: no republish needed when a tenant is
// connected or switched off, and the token always comes from the tenant's channel_account row, never code.

export const CHATWOOT_BOOTSTRAP_PATH = '/_chatwoot-bootstrap.js'

/**
 * Same-origin bootstrap: inline scripts are blocked by the storefront CSP, so the page carries only
 * data attributes and this file loads the Chatwoot SDK from the configured base URL.
 */
export const CHATWOOT_BOOTSTRAP_SCRIPT = `(function () {
  var el = document.currentScript;
  if (!el) return;
  var base = el.getAttribute('data-chatwoot-base') || '';
  var token = el.getAttribute('data-chatwoot-token') || '';
  if (!base || !token || window.__chatwootWidgetLoaded) return;
  window.__chatwootWidgetLoaded = true;
  var sdk = document.createElement('script');
  sdk.src = base.replace(/\\/+$/, '') + '/packs/js/sdk.js';
  sdk.async = true;
  sdk.onload = function () {
    if (window.chatwootSDK) window.chatwootSDK.run({ websiteToken: token, baseUrl: base });
  };
  document.head.appendChild(sdk);
})();
`

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Clean http(s) origin of the configured Chatwoot base URL, or null when unconfigured/invalid. */
export function chatwootOrigin(baseUrl: string | null | undefined): string | null {
  if (!baseUrl?.trim()) return null
  try {
    const url = new URL(baseUrl.trim())
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * Insert the Chatwoot bootstrap before </body> and hide the builtin buyer widget so the page never
 * shows two chat windows. Pages already carrying the bootstrap are returned unchanged.
 */
export function addChatwootWidget(html: string, baseUrl: string, websiteToken: string): string {
  const origin = chatwootOrigin(baseUrl)
  const token = websiteToken.trim()
  if (!origin || !token || html.includes(CHATWOOT_BOOTSTRAP_PATH)) return html
  const snippet =
    `<style>[data-buyer-chat-widget]{display:none!important}</style>` +
    `<script src="${CHATWOOT_BOOTSTRAP_PATH}" data-chatwoot-base="${escapeAttr(origin)}" ` +
    `data-chatwoot-token="${escapeAttr(token)}" defer></script>`
  return html.includes('</body>') ? html.replace('</body>', `${snippet}</body>`) : html + snippet
}

export interface ChatwootTokenDb {
  asPublic<T>(ctx: { tenantId: string }, fn: (tx: { query<R>(sql: string, params?: unknown[]): Promise<{ rows: R[] }> }) => Promise<T>): Promise<T>
}

/**
 * The tenant's Chatwoot website token when its web chat is provisioned, ACTIVE and switched on; else null.
 * Any database problem (including a pre-1445 schema) means no injection, never a broken page.
 */
export async function lookupChatwootWebsiteToken(db: ChatwootTokenDb, tenantId: string): Promise<string | null> {
  try {
    return await db.asPublic({ tenantId }, async (tx) => {
      const res = await tx.query<{ chatwoot_website_token: string | null }>(
        `SELECT chatwoot_website_token FROM channel_account
          WHERE tenant_id = $1::uuid AND channel = 'WEB_CHAT' AND status = 'ACTIVE' AND web_chat_enabled
            AND chatwoot_website_token IS NOT NULL
            AND (hub_inbox_id IS NULL OR hub_inbox_id NOT LIKE 'builtin:%')
          LIMIT 1`,
        [tenantId],
      )
      const token = res.rows[0]?.chatwoot_website_token?.trim()
      return token ? token : null
    })
  } catch {
    return null
  }
}
