// Chatwoot website widget, injected at page-out time for tenants provisioned with a Chatwoot inbox.
// Runtime injection (like addHumanCheck) instead of compile-time: no republish needed when a tenant is
// connected or switched off, and the token always comes from the tenant's channel_account row, never code.

export const CHATWOOT_BOOTSTRAP_PATH = '/_chatwoot-bootstrap.js'

/**
 * Same-origin bootstrap: inline scripts are blocked by the storefront CSP, so the page carries only
 * data attributes and this file loads the Chatwoot SDK from the configured base URL.
 * The page's own "start a chat" buttons open the built-in window, which is hidden here: as a modal nobody can see it
 * would block the page. They open Chatwoot instead, or the built-in window again when Chatwoot cannot be loaded.
 */
export const CHATWOOT_BOOTSTRAP_SCRIPT = `(function () {
  var el = document.currentScript;
  if (!el) return;
  var base = el.getAttribute('data-chatwoot-base') || '';
  var token = el.getAttribute('data-chatwoot-token') || '';
  if (!base || !token || window.__chatwootWidgetLoaded) return;
  window.__chatwootWidgetLoaded = true;
  var ready = false;
  var failed = false;
  var pressed = null;
  // capture: before the browser's own command on the button and before the built-in window's listener
  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest && event.target.closest('[data-chat-open]');
    if (!button || failed) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (ready) window.$chatwoot.toggle('open');
    else pressed = button;
  }, true);
  window.addEventListener('chatwoot:ready', function () {
    ready = true;
    if (pressed) window.$chatwoot.toggle('open');
    pressed = null;
  });
  var sdk = document.createElement('script');
  sdk.src = base.replace(/\\/+$/, '') + '/packs/js/sdk.js';
  sdk.async = true;
  sdk.onload = function () {
    if (window.chatwootSDK) window.chatwootSDK.run({ websiteToken: token, baseUrl: base });
  };
  sdk.onerror = function () {
    failed = true;
    var hidden = document.querySelector('style[data-chatwoot-hides]');
    if (hidden) hidden.remove();
    var dialog = pressed && document.getElementById(pressed.getAttribute('commandfor') || '');
    if (dialog && dialog.showModal && !dialog.open) dialog.showModal();
    pressed = null;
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
    `<style data-chatwoot-hides>[data-buyer-chat-widget]{display:none!important}</style>` +
    `<script src="${CHATWOOT_BOOTSTRAP_PATH}" data-chatwoot-base="${escapeAttr(origin)}" ` +
    `data-chatwoot-token="${escapeAttr(token)}" defer></script>`
  const end = html.lastIndexOf('</body>')
  return end < 0 ? html + snippet : html.slice(0, end) + snippet + html.slice(end)
}

export interface ChatwootTokenDb {
  asPublic<T>(ctx: { tenantId: string }, fn: (tx: { query<R>(sql: string, params?: unknown[]): Promise<{ rows: R[] }> }) => Promise<T>): Promise<T>
}

/**
 * The tenant's Chatwoot website token when its web chat is provisioned, ACTIVE and switched on; else null.
 * Reads via the narrow SECURITY DEFINER RPC d5_chatwoot_widget_token() (migration 1453) so channel_account
 * keeps public_read = false. Any database problem (including a pre-1453 schema) means no injection, never a broken page.
 */
export async function lookupChatwootWebsiteToken(db: ChatwootTokenDb, tenantId: string): Promise<string | null> {
  try {
    return await db.asPublic({ tenantId }, async (tx) => {
      const res = await tx.query<{ chatwoot_website_token: string | null }>('SELECT d5_chatwoot_widget_token() AS chatwoot_website_token')
      const token = res.rows[0]?.chatwoot_website_token?.trim()
      return token ? token : null
    })
  } catch {
    return null
  }
}
