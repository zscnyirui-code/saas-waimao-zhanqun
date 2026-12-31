// What the editor's preview says to the dialog around it. The previewed page sits in a frame without an address or rights of
// its own, so a link that simply opened would load the console in the frame, which refuses to be framed: a dead end. Links
// are handed to the dialog instead, and form submissions run native field validation first, then show clear localized
// preview feedback both inline inside the form and in the outer preview bar without sending network traffic.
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
  var previewFormWords = function (form) {
    var langNode = form && form.closest ? form.closest("[lang]") : null;
    var raw = (langNode && langNode.getAttribute && langNode.getAttribute("lang")) || (document.documentElement && document.documentElement.lang) || "en";
    var low = String(raw || "en").trim().toLowerCase();
    if (low === "zh-tw" || low === "zh-hk" || low === "zh-mo" || low.indexOf("zh-hant") === 0) {
      return "預覽模式：表單檢查通過。預覽中不會實際送出或儲存；發布網站後即可接收買家提交。";
    }
    if (low.indexOf("zh") === 0) {
      return "预览模式：表单校验通过。预览中不会真实发送或入库；发布网站后即可接收买家询盘。";
    }
    if (low.indexOf("ar") === 0) {
      return "وضع المعاينة: اكتمل التحقق من النموذج. لا يتم إرسال النماذج أو حفظها في المعاينة — انشر موقعك لاستلام الطلبات.";
    }
    return "Preview mode: form check passed. Test submissions aren't saved or sent—publish your site to receive real buyer inquiries.";
  };
  var showInlineFormFeedback = function (form) {
    if (!form || !form.querySelector) return;
    var status = form.querySelector(".form-status, [data-preview-form-status]");
    if (!status && document.createElement && form.appendChild) {
      status = document.createElement("p");
      status.className = "form-status";
      status.setAttribute("data-preview-form-status", "true");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      form.appendChild(status);
    }
    if (!status) return;
    status.textContent = previewFormWords(form);
    if (status.setAttribute) {
      status.setAttribute("data-state", "preview");
      status.setAttribute("data-preview-form-feedback", "true");
    }
    if (status.style) {
      status.style.display = "block";
      status.style.marginTop = "0.75rem";
      status.style.padding = "0.625rem 0.875rem";
      status.style.borderRadius = "0.5rem";
      status.style.border = "1px solid rgba(37, 99, 235, 0.28)";
      status.style.backgroundColor = "rgba(37, 99, 235, 0.08)";
      status.style.color = "#1e3a8a";
      status.style.fontWeight = "500";
    }
  };
  var interceptFormSubmit = function (event, stopAll) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var method = String(form.getAttribute("method") || "").trim().toLowerCase();
    if (method === "dialog") return;
    if (typeof form.checkValidity === "function" && !form.checkValidity()) {
      event.preventDefault();
      if (stopAll && event.stopImmediatePropagation) event.stopImmediatePropagation();
      if (typeof form.reportValidity === "function") form.reportValidity();
      return;
    }
    event.preventDefault();
    if (stopAll && event.stopImmediatePropagation) event.stopImmediatePropagation();
    showInlineFormFeedback(form);
    say({ kind: "form" });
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
    var form = event.target;
    var action = (form && form.getAttribute && form.getAttribute("action")) || "";
    var isApiForm = action.indexOf("/_api/") === 0 || (form && form.hasAttribute && (form.hasAttribute("data-inquiry-form") || form.hasAttribute("data-subscribe-form")));
    if (!isApiForm) return;
    interceptFormSubmit(event, true);
  }, true);
  // any other non-dialog form that the page itself does not answer
  window.addEventListener("submit", function (event) {
    if (event.defaultPrevented) return;
    interceptFormSubmit(event, false);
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
