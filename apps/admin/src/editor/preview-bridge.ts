// What the editor's preview says to the dialog around it. The previewed page sits in a frame without an address or rights of
// its own, so a link that simply opened would load the console in the frame, which refuses to be framed: a dead end. Links
// are handed to the dialog instead. Forms run native field validation first; then they, and the chat, say inside the page and
// above it what works only on the published site, and nothing is sent.

/** What only the published site can do: take an inquiry, chat, filter, search, any other look-up, open a file */
const LIVE_ONLY = ['form', 'chat', 'filter', 'search', 'lookup', 'file'] as const

export type PreviewMessage =
  /** a link or the language menu, as the page has it */
  | { kind: 'link'; href: string }
  | { kind: (typeof LIVE_ONLY)[number] }
  | { kind: 'close' }
  /** said as the page starts and when all of it is there: a document in the frame that says neither is not the page */
  | { kind: 'ready' }
  | { kind: 'loaded' }

/** A message of the page in this frame, or null when it is anybody else's */
export function readPreviewMessage(event: MessageEvent, frame: Window | null | undefined, token = ''): PreviewMessage | null {
  if (!frame || event.source !== frame) return null
  const said = (event.data as { editorPreview?: unknown } | null)?.editorPreview as Partial<Record<string, unknown>> | undefined
  // only the page knows its frame's secret: another document in its place cannot say that it is the page
  if ((said?.kind === 'ready' || said?.kind === 'loaded') && said.token !== token) return null
  if (said?.kind === 'link' && typeof said.href === 'string') return { kind: 'link', href: said.href }
  const kind = [...LIVE_ONLY, 'close', 'ready', 'loaded'].find((known) => known === said?.kind) as Exclude<PreviewMessage['kind'], 'link'> | undefined
  return kind ? { kind } : null
}

/** Where a link leads: a page of this site with the place on it, or somewhere the preview cannot go. */
export function placeOf(href: string, from = 'https://preview.invalid'): { address: string; hash: string } | null {
  if (!URL.canParse(href, from)) return null
  const url = new URL(href, from)
  // the preview is compiled for an address under preview.invalid
  if (url.protocol !== 'https:' || !/(^|\.)preview\.invalid$/.test(url.hostname) || url.pathname.startsWith('/_api/')) return null
  return { address: url.pathname, hash: url.hash }
}

/** The address a previewed page names as its own: what its relative links are read against */
export function addressOf(html: string): string | undefined {
  const named = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1]
  return named && placeOf(named) ? named : undefined
}

// The words said inside the page, in the page's language; the dialog says the same in the console's language
const WORDS = {
  en: {
    form: "Preview mode: form check passed. Test submissions aren't saved or sent—publish your site to receive real buyer inquiries.",
    chat: 'Preview mode: chat works on your published site. Nothing was sent.',
    filter: 'Preview mode: filtering works on your published site. Nothing was sent.',
    search: 'Preview mode: search works on your published site. Nothing was sent.',
    lookup: 'Preview mode: this works on your published site. Nothing was sent.',
  },
  'zh-CN': {
    form: '预览模式：表单校验通过。预览中不会真实发送或入库；发布网站后即可接收买家询盘。',
    chat: '预览模式：聊天要在发布后的网站上使用，没有发送任何内容。',
    filter: '预览模式：筛选要在发布后的网站上使用，没有发送任何内容。',
    search: '预览模式：搜索要在发布后的网站上使用，没有发送任何内容。',
    lookup: '预览模式：此功能要在发布后的网站上使用，没有发送任何内容。',
  },
  'zh-TW': {
    form: '預覽模式：表單檢查通過。預覽中不會實際送出或儲存；發布網站後即可接收買家提交。',
    chat: '預覽模式：聊天要在發布後的網站上使用，沒有送出任何內容。',
    filter: '預覽模式：篩選要在發布後的網站上使用，沒有送出任何內容。',
    search: '預覽模式：搜尋要在發布後的網站上使用，沒有送出任何內容。',
    lookup: '預覽模式：此功能要在發布後的網站上使用，沒有送出任何內容。',
  },
  ar: {
    form: 'وضع المعاينة: اكتمل التحقق من النموذج. لا يتم إرسال النماذج أو حفظها في المعاينة — انشر موقعك لاستلام الطلبات.',
    chat: 'وضع المعاينة: تعمل الدردشة على موقعك المنشور. لم يتم إرسال أي شيء.',
    filter: 'وضع المعاينة: تعمل التصفية على موقعك المنشور. لم يتم إرسال أي شيء.',
    search: 'وضع المعاينة: يعمل البحث على موقعك المنشور. لم يتم إرسال أي شيء.',
    lookup: 'وضع المعاينة: يعمل هذا على موقعك المنشور. لم يتم إرسال أي شيء.',
  },
}

// The sandbox forbids cookies, and a consent script that throws on them cannot close its banner. Only a page with such a
// script gets the stand-in, which keeps nothing.
const NO_COOKIES = 'Object.defineProperty(document, "cookie", { configurable: true, get: function () { return ""; }, set: function () {} });'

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
  var wordsFor = function (node, kind) {
    var langNode = node && node.closest ? node.closest("[lang]") : null;
    var raw = (langNode && langNode.getAttribute && langNode.getAttribute("lang")) || (document.documentElement && document.documentElement.lang) || "en";
    var low = String(raw).trim().toLowerCase();
    var lang = /^zh-(tw|hk|mo|hant)/.test(low) ? "zh-TW" : low.indexOf("zh") === 0 ? "zh-CN" : low.indexOf("ar") === 0 ? "ar" : "en";
    return WORDS[lang][kind];
  };
  // opaque colours of its own, so that it can be read on every theme
  var paint = function (status) {
    if (!status.style) return;
    status.style.display = "block";
    status.style.marginTop = "0.75rem";
    status.style.padding = "0.625rem 0.875rem";
    status.style.borderRadius = "0.5rem";
    status.style.border = "1px solid #1d4ed8";
    status.style.backgroundColor = "#eff6ff";
    status.style.color = "#1e3a8a";
    status.style.fontWeight = "500";
  };
  var kindOf = function (form) {
    if (form.hasAttribute("data-chat-form") || form.hasAttribute("data-chat-lead-form")) return "chat";
    if (form.hasAttribute("data-catalog-filter")) return "filter";
    if (form.hasAttribute("data-search-form") || (form.querySelector && form.querySelector('input[name="q"]'))) return "search";
    var action = form.getAttribute("action") || "";
    if (action.indexOf("/_api/") === 0 || form.hasAttribute("data-inquiry-form") || form.hasAttribute("data-subscribe-form")) return "form";
    return String(form.getAttribute("method") || "").trim().toLowerCase() === "post" ? "form" : "lookup";
  };
  var showInlineFeedback = function (form, kind) {
    if (!form || !form.querySelector) return;
    var around = kind === "search" && form.parentElement ? form.parentElement.querySelector("[data-search-status]") : null;
    var status = around || form.querySelector(".form-status, [data-preview-form-status]");
    if (kind === "chat") {
      var box = form.closest("[data-buyer-chat-widget]");
      status = (box && box.querySelector(form.hasAttribute("data-chat-lead-form") ? "[data-lead-status]" : "[data-chat-status]")) || status;
    }
    if (!status && document.createElement && form.appendChild) {
      status = document.createElement("p");
      status.className = "form-status";
      status.setAttribute("data-preview-form-status", "true");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      form.appendChild(status);
    }
    if (!status) return;
    status.textContent = wordsFor(form, kind);
    status.setAttribute("data-state", "preview");
    status.setAttribute("data-preview-form-feedback", "true");
    paint(status);
  };
  var interceptFormSubmit = function (event, stopAll) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var method = String(form.getAttribute("method") || "").trim().toLowerCase();
    if (method === "dialog") return;
    var kind = kindOf(form);
    var question = kind === "chat" ? form.querySelector("[data-chat-input]") : null;
    var invalid = typeof form.checkValidity === "function" && !form.checkValidity();
    event.preventDefault();
    if (stopAll && event.stopImmediatePropagation) event.stopImmediatePropagation();
    if (invalid) {
      if (typeof form.reportValidity === "function") form.reportValidity();
      return;
    }
    if (question && !String(question.value || "").trim()) return;
    showInlineFeedback(form, kind);
    say({ kind: kind });
  };
  // the search page looks products up while they are typed, and the frame cannot load the index: it must not say "none"
  window.addEventListener("input", function (event) {
    var form = near(event, "form[data-search-form]");
    if (!form) return;
    event.stopImmediatePropagation();
    if (!String(event.target.value || "").trim()) return;
    showInlineFeedback(form, "search");
    say({ kind: "search" });
  }, true);
  // consent buttons only close the banner: nothing is stored and no analytics script is fetched
  window.addEventListener("click", function (event) {
    var button = near(event, "[data-consent-accept], [data-consent-reject]");
    if (!button) return;
    event.stopImmediatePropagation();
    var banner = button.closest("[data-cookie-consent-banner]");
    if (banner) banner.setAttribute("hidden", "");
  }, true);
  window.addEventListener("click", function (event) {
    var link = near(event, "a[href], area[href]");
    if (!link) return;
    var href = link.getAttribute("href");
    event.preventDefault();
    if (href.charAt(0) === "#") goTo(href.slice(1));
    else if (link.hasAttribute("download") || /\\.(pdf|zip|rar|7z|docx?|xlsx?|pptx?|csv|dwg|dxf|stp|step|igs)([?#]|$)/i.test(href)) say({ kind: "file" });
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
    if (form && form.getAttribute && kindOf(form) !== "lookup") interceptFormSubmit(event, true);
  }, true);
  // any other non-dialog form that the page itself does not answer
  window.addEventListener("submit", function (event) {
    if (event.defaultPrevented) return;
    interceptFormSubmit(event, false);
  });
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) say({ kind: "close" });
  });
  say({ kind: "ready", token: token });
  window.addEventListener("load", function () {
    say({ kind: "loaded", token: token });
    if (hash) goTo(hash.slice(1));
  });
`

/** The page with the bridge as its first script, so that it is there before anything can be clicked */
export function withPreviewBridge(html: string, hash = '', token = ''): string {
  const consent = html.includes('sp_buyer_consent') ? NO_COOKIES : ''
  const script = `<script>(function (hash) {var token = ${JSON.stringify(token)};${consent}var WORDS = ${JSON.stringify(WORDS)};${BRIDGE}})(${JSON.stringify(hash).replace(/</g, '\\u003c')})</script>`
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + script) : script + html
}
