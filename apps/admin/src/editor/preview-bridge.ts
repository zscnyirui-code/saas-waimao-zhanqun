// What the editor's preview says to the dialog around it. The previewed page sits in a frame without an address or rights of
// its own, so a link that simply opened would load the console in the frame, which refuses to be framed: a dead end. Links
// are handed to the dialog instead.
export type PreviewMessage =
  /** a link or the language menu, as the page has it */
  | { kind: 'link'; href: string }
  /** something that only the published site can do, such as sending the inquiry form */
  | { kind: 'form' }
  | { kind: 'close' }
  /** said as the page loads, so that the dialog notices when something else took its place */
  | { kind: 'ready' }

/** A message of the page in this frame, or null when it is anybody else's */
export function readPreviewMessage(event: MessageEvent, frame: Window | null | undefined): PreviewMessage | null {
  if (!frame || event.source !== frame) return null
  const said = (event.data as { editorPreview?: unknown } | null)?.editorPreview as Partial<Record<string, unknown>> | undefined
  if (said?.kind === 'link' && typeof said.href === 'string') return { kind: 'link', href: said.href }
  if (said?.kind === 'form' || said?.kind === 'close' || said?.kind === 'ready') return { kind: said.kind }
  return null
}

/** Where a link leads: a page of this site with the place on it, or somewhere the preview cannot go. */
export function placeOf(href: string): { address: string; hash: string } | null {
  if (!URL.canParse(href, 'https://preview.invalid')) return null
  const url = new URL(href, 'https://preview.invalid')
  // the preview is compiled for an address under preview.invalid
  if (url.protocol !== 'https:' || !/(^|\.)preview\.invalid$/.test(url.hostname) || url.pathname.startsWith('/_api/')) return null
  return { address: url.pathname, hash: url.hash }
}

// Plain text and not a function turned into text: a bundler may rewrite a function to need helpers the frame does not have.
const BRIDGE = `
  var say = function (message) { window.parent.postMessage({ editorPreview: message }, "*"); };
  var near = function (event, selector) { return event.target && event.target.closest ? event.target.closest(selector) : null; };
  var goTo = function (id) {
    try { id = decodeURIComponent(id); } catch (e) {}
    var place = id ? document.getElementById(id) : null;
    if (place) place.scrollIntoView();
    else if (!id || id === "top") window.scrollTo(0, 0);
  };
  window.addEventListener("click", function (event) {
    var link = near(event, "a[href], area[href]");
    if (!link) return;
    var href = link.getAttribute("href");
    event.preventDefault();
    if (href.charAt(0) === "#") goTo(href.slice(1));
    else say({ kind: "link", href: href });
  }, true);
  // a middle click would ask for a tab of its own
  window.addEventListener("auxclick", function (event) { if (near(event, "a[href]")) event.preventDefault(); }, true);
  window.addEventListener("change", function (event) {
    var menu = near(event, "[data-lang-select]");
    if (!menu) return;
    event.stopImmediatePropagation();
    if (menu.value) say({ kind: "link", href: menu.value });
  }, true);
  window.addEventListener("submit", function (event) {
    var action = (event.target.getAttribute && event.target.getAttribute("action")) || "";
    if (action.indexOf("/_api/") !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    say({ kind: "form" });
  }, true);
  // any other form that the page itself does not answer
  window.addEventListener("submit", function (event) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    say({ kind: "form" });
  });
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) say({ kind: "close" });
  });
  say({ kind: "ready" });
  if (hash) window.addEventListener("load", function () { goTo(hash.slice(1)); });
`

/** The page with the bridge as its first script, so that it is there before anything can be clicked */
export function withPreviewBridge(html: string, hash = ''): string {
  const script = `<script>(function (hash) {${BRIDGE}})(${JSON.stringify(hash).replace(/</g, '\\u003c')})</script>`
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + script) : script + html
}
