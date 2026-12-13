// C1-MOTION 买家站动效层（Figma 127:254 Motion Spec 128:262 / Site Motion 128:254 / 8 动效预设 148:541）。
// 遵循 modern-web-guidance（motion / parallax-scroll-effects / dynamic-sibling-animations / animate-to-from-top-layer）：
//   - 所有位移、缩放、clip-path、scroll/view timeline 与 @view-transition 仅在 @media (prefers-reduced-motion: no-preference) 内生效
//   - 严禁全局 0.01ms 写法；减少动态效果时保持静态终态且不加载延迟动效脚本
//   - C7-08 两级预算：首屏交互脚本 <= 70 KB，首屏后延迟动效层 <= 120 KB，100% 自托管、零第三方脚本

export type MotionPresetId = 'fade-up' | 'stagger' | 'count-up' | 'marquee' | 'parallax' | 'reveal-mask' | 'page-transition' | 'hover-lift'

export interface MotionPresetSpec {
  readonly id: MotionPresetId
  readonly label: string
  readonly figmaNodeId: string
  readonly duration: string
  readonly reducedMotionFallback: string
}

export const MOTION_PRESETS: readonly MotionPresetSpec[] = Object.freeze([
  {
    id: 'fade-up',
    label: '01 Fade Up',
    figmaNodeId: '148:347',
    duration: '600ms',
    reducedMotionFallback: 'Shown at once, no movement',
  },
  {
    id: 'stagger',
    label: '02 Stagger',
    figmaNodeId: '148:369',
    duration: '60ms step (max 8 items)',
    reducedMotionFallback: 'All items shown together',
  },
  {
    id: 'count-up',
    label: '03 Count Up',
    figmaNodeId: '148:397',
    duration: '1200ms',
    reducedMotionFallback: 'Final verified number shown immediately',
  },
  {
    id: 'marquee',
    label: '04 Marquee',
    figmaNodeId: '148:419',
    duration: '30s linear',
    reducedMotionFallback: 'Static wrapped row',
  },
  {
    id: 'parallax',
    label: '05 Parallax',
    figmaNodeId: '148:450',
    duration: '40px scroll travel',
    reducedMotionFallback: 'Image fixed in place',
  },
  {
    id: 'reveal-mask',
    label: '06 Reveal Mask',
    figmaNodeId: '148:475',
    duration: '600ms',
    reducedMotionFallback: 'Shown at once',
  },
  {
    id: 'page-transition',
    label: '07 Page Transition',
    figmaNodeId: '148:497',
    duration: '280ms',
    reducedMotionFallback: 'Plain page load',
  },
  {
    id: 'hover-lift',
    label: '08 Hover Lift',
    figmaNodeId: '148:519',
    duration: '120ms',
    reducedMotionFallback: 'Border colour change only',
  },
])

/** Figma 128:262 & 148:541 全量 Site Motion :root 令牌 */
export const MOTION_ROOT_TOKENS: readonly string[] = [
  `  --motion-duration-press: 80ms;`,
  `  --motion-duration-hover: 120ms;`,
  `  --motion-duration-state: 200ms;`,
  `  --motion-duration-overlay: 320ms;`,
  `  --motion-duration-overlay-exit: 240ms;`,
  `  --motion-duration-slide: 480ms;`,
  `  --motion-duration-reveal: 600ms;`,
  `  --motion-duration-count: 1200ms;`,
  `  --motion-duration-marquee: 30s;`,
  `  --motion-duration-page: 280ms;`,
  `  --motion-stagger-step: 60ms;`,
  `  --motion-parallax-distance: 40px;`,
  `  --motion-modal-scale: 0.96;`,
  `  --motion-ease-standard: cubic-bezier(0.2, 0, 0, 1);`,
  `  --motion-ease-enter: cubic-bezier(0, 0, 0, 1);`,
  `  --motion-ease-exit: cubic-bezier(0.3, 0, 1, 1);`,
]

/** 减少动态效果下的静态/纯色回退规则（绝不含 transform/translate/scale） */
export const MOTION_STATIC_CSS: readonly string[] = [
  `.motion-preset-fade-up, .motion-preset-stagger, .motion-preset-reveal-mask, .motion-preset-parallax, .motion-preset-page-transition { opacity: 1; }`,
  `.motion-preset-count-up, [data-motion-preset="count-up"] { font-variant-numeric: tabular-nums; }`,
  `.motion-preset-marquee .marquee-track { display: flex; flex-wrap: wrap; gap: 1rem; }`,
  `.motion-preset-hover-lift .card:hover, [data-motion-preset="hover-lift"] .card:hover { border-color: var(--color-primary); }`,
]

/** 仅放入 @media (prefers-reduced-motion: no-preference) 内的 8 预设动效规则 */
export const MOTION_NO_PREF_CSS: readonly string[] = [
  `@view-transition { navigation: auto; }`,
  `::view-transition-old(root), ::view-transition-new(root) { animation-duration: var(--motion-duration-page); animation-timing-function: var(--motion-ease-standard); }`,
  `.motion-preset-page-transition, [data-motion-preset="page-transition"] { view-transition-name: site-shared-media; }`,
  `@keyframes motion-fade-up { from { opacity: 0; transform: translateY(var(--motion-reveal-distance)); } to { opacity: 1; transform: none; } }`,
  `@keyframes motion-marquee-loop { from { transform: translateX(0); } to { transform: translateX(-50%); } }`,
  `@keyframes motion-parallax-y { from { transform: translateY(calc(var(--motion-parallax-distance) * -0.5)); } to { transform: translateY(calc(var(--motion-parallax-distance) * 0.5)); } }`,
  `@keyframes motion-reveal-mask { from { clip-path: inset(0 0 100% 0); opacity: 0.01; } to { clip-path: inset(0 0 0 0); opacity: 1; } }`,
  `@supports ((animation-timeline: view()) and (animation-range: entry)) {
    .motion-preset-fade-up, [data-motion-preset="fade-up"] { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) both; animation-timeline: view(); animation-range: entry 0% cover 28%; }
  }`,
  `.motion-preset-fade-up[data-in-view="true"], [data-motion-preset="fade-up"][data-in-view="true"] { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) both; }`,
  `.motion-preset-stagger > *, [data-motion-preset="stagger"] > * { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) both; animation-delay: calc(var(--sibling-index, 0) * var(--motion-stagger-step)); }`,
  `.motion-preset-stagger > :nth-child(1), [data-motion-preset="stagger"] > :nth-child(1) { --sibling-index: 0; }`,
  `.motion-preset-stagger > :nth-child(2), [data-motion-preset="stagger"] > :nth-child(2) { --sibling-index: 1; }`,
  `.motion-preset-stagger > :nth-child(3), [data-motion-preset="stagger"] > :nth-child(3) { --sibling-index: 2; }`,
  `.motion-preset-stagger > :nth-child(4), [data-motion-preset="stagger"] > :nth-child(4) { --sibling-index: 3; }`,
  `.motion-preset-stagger > :nth-child(5), [data-motion-preset="stagger"] > :nth-child(5) { --sibling-index: 4; }`,
  `.motion-preset-stagger > :nth-child(6), [data-motion-preset="stagger"] > :nth-child(6) { --sibling-index: 5; }`,
  `.motion-preset-stagger > :nth-child(7), [data-motion-preset="stagger"] > :nth-child(7) { --sibling-index: 6; }`,
  `.motion-preset-stagger > :nth-child(8), [data-motion-preset="stagger"] > :nth-child(8) { --sibling-index: 7; }`,
  `.motion-preset-stagger > :nth-child(n+9), [data-motion-preset="stagger"] > :nth-child(n+9) { --sibling-index: 8; }`,
  `.motion-preset-marquee .marquee-track, [data-motion-preset="marquee"] .marquee-track { flex-wrap: nowrap; width: max-content; animation: motion-marquee-loop var(--motion-duration-marquee) linear infinite; }`,
  `.motion-preset-marquee:hover .marquee-track, .motion-preset-marquee:focus-within .marquee-track, .motion-preset-marquee [data-marquee-paused="true"] .marquee-track, [data-motion-preset="marquee"]:hover .marquee-track, [data-motion-preset="marquee"]:focus-within .marquee-track, [data-motion-preset="marquee"] [data-marquee-paused="true"] .marquee-track { animation-play-state: paused; }`,
  `@supports ((animation-timeline: scroll()) and (animation-range: entry)) {
    .motion-preset-parallax img, [data-motion-preset="parallax"] img { animation: motion-parallax-y linear both; animation-timeline: scroll(); animation-range: entry 0% exit 100%; }
  }`,
  `.motion-preset-reveal-mask, [data-motion-preset="reveal-mask"] { animation: motion-reveal-mask var(--motion-duration-reveal) ease-in-out both; }`,
  `.motion-preset-hover-lift .card, [data-motion-preset="hover-lift"] .card { transition-property: background-color, border-color, color, box-shadow, transform; transition-duration: var(--motion-duration-hover); transition-timing-function: var(--motion-ease-standard); }`,
  `.motion-preset-hover-lift .card:hover, [data-motion-preset="hover-lift"] .card:hover { transform: translateY(-2px); box-shadow: var(--shadow-card); }`,
  `.block-productgrid .card { transition-duration: var(--motion-duration-state); }`,
  `.block-productgrid .card:hover { transform: translateY(-6px); }`,
  `.block-productgrid .card img { transition: transform var(--motion-duration-state) var(--motion-ease-standard); }`,
  `.block-productgrid .card:hover img { transform: scale(1.05); }`,
]

/** 按区块角色映射 Figma 148:541 动效预设（FactoryStats 仅对已核实事实数字启用 count-up） */
export function motionPresetForBlock(blockType: string, variant?: string): MotionPresetId | null {
  switch (blockType) {
    case 'FactoryStats':
      return 'count-up'
    case 'FeatureStrip':
    case 'CertificateWall':
    case 'CustomerLogos':
    case 'Testimonials':
    case 'TeamGrid':
      return 'stagger'
    case 'ProductGrid':
    case 'CategoryGrid':
    case 'RelatedProducts':
    case 'CaseStudies':
    case 'Pricing':
      return 'hover-lift'
    case 'Hero':
    case 'PageHeader':
      return 'reveal-mask'
    case 'ProductGallery':
    case 'FactoryGallery':
      return 'parallax'
    case 'Showcase':
      return variant === 'logo-marquee' ? 'marquee' : 'fade-up'
    case 'RichText':
    case 'AboutStory':
    case 'OemProcess':
    case 'CompanyTimeline':
    case 'Faq':
    case 'InquiryForm':
    case 'ContactForm':
    case 'Subscribe':
    case 'Purchase':
    case 'Consult':
    case 'Catalog':
    case 'GlobalTrade':
      return 'fade-up'
    default:
      return null
  }
}

/** 将 data-motion-preset 与 motion-preset-<id> 注入区块根标签（不破坏既有 id/class） */
export function annotateBlockMotionHtml(html: string, preset: MotionPresetId | null): string {
  if (!preset || !html.startsWith('<')) return html
  const closeIdx = html.indexOf('>')
  if (closeIdx < 0) return html
  const openTag = html.slice(0, closeIdx)
  if (openTag.includes('data-motion-preset=')) return html
  const clsName = `motion-preset-${preset}`
  let nextOpen = openTag
  if (/\bclass="([^"]*)"/.test(nextOpen)) {
    nextOpen = nextOpen.replace(/\bclass="([^"]*)"/, (_m, existing: string) => `class="${existing} ${clsName}"`)
  } else {
    nextOpen = `${nextOpen} class="${clsName}"`
  }
  return `${nextOpen} data-motion-preset="${preset}"${html.slice(closeIdx)}`
}

/** 首屏后延迟加载的自托管动效脚本（<= 120 KB，零第三方 URL，prefers-reduced-motion: reduce 时立即退出） */
export function buildDeferredMotionJs(): string {
  return [
    '(function () {',
    '  "use strict";',
    '  if (typeof window === "undefined" || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;',
    '  var supportsViewTimeline = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("(animation-timeline: view()) and (animation-range: entry)");',
    '  if ("IntersectionObserver" in window) {',
    '    if (!supportsViewTimeline) {',
    '      var revealIo = new IntersectionObserver(function (entries) {',
    '        entries.forEach(function (entry) {',
    '          if (!entry.isIntersecting) return;',
    '          entry.target.setAttribute("data-in-view", "true");',
    '          revealIo.unobserve(entry.target);',
    '        });',
    '      }, { threshold: 0.12 });',
    '      document.querySelectorAll("[data-motion-preset=\\"fade-up\\"]").forEach(function (el) { revealIo.observe(el); });',
    '    }',
    '    var countIo = new IntersectionObserver(function (entries) {',
    '      entries.forEach(function (entry) {',
    '        if (!entry.isIntersecting) return;',
    '        var el = entry.target;',
    '        countIo.unobserve(el);',
    '        el.querySelectorAll("dd").forEach(function (dd) {',
    '          if (dd.getAttribute("data-counted") === "true") return;',
    '          dd.setAttribute("data-counted", "true");',
    '          var raw = (dd.textContent || "").trim();',
    '          var m = /^([^0-9-]*)([0-9][0-9,.]*)(.*)$/.exec(raw);',
    '          if (!m) return;',
    '          var numStr = m[2].replace(/,/g, "");',
    '          var target = Number(numStr);',
    '          if (!Number.isFinite(target) || target <= 0) return;',
    '          var decimals = numStr.indexOf(".") >= 0 ? numStr.split(".")[1].length : 0;',
    '          var start = performance.now();',
    '          var dur = 1200;',
    '          function step(now) {',
    '            var p = Math.min(1, (now - start) / dur);',
    '            var eased = 1 - Math.pow(1 - p, 3);',
    '            var cur = target * eased;',
    '            dd.textContent = p >= 1 ? raw : m[1] + cur.toFixed(decimals) + m[3];',
    '            if (p < 1) requestAnimationFrame(step);',
    '          }',
    '          requestAnimationFrame(step);',
    '        });',
    '      });',
    '    }, { threshold: 0.25 });',
    '    document.querySelectorAll("[data-motion-preset=\\"count-up\\"]").forEach(function (el) { countIo.observe(el); });',
    '  }',
    '  document.querySelectorAll("[data-carousel]").forEach(function (root) {',
    '    var nextBtn = root.querySelector(".carousel-next");',
    '    if (!nextBtn) return;',
    '    var paused = false;',
    '    root.addEventListener("mouseenter", function () { paused = true; });',
    '    root.addEventListener("mouseleave", function () { paused = false; });',
    '    root.addEventListener("focusin", function () { paused = true; });',
    '    root.addEventListener("focusout", function () { paused = false; });',
    '    setInterval(function () { if (!paused && !document.hidden) nextBtn.click(); }, 3000);',
    '  });',
    '})();',
  ].join('\n')
}

/** 嵌入首屏 site.<hash>.js 的轻量延迟加载钩子：不阻塞 LCP，reduced-motion 时绝不加载 */
export const MOTION_LOADER_SNIPPET: readonly string[] = [
  '  (function () {',
  '    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;',
  '    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;',
  '    var meta = document.querySelector("meta[name=\\"site-motion-layer\\"]");',
  '    var src = meta && meta.getAttribute("content");',
  '    if (!src || src.charAt(0) !== "/") return;',
  '    function loadMotion() {',
  '      if (!document.body) return;',
  '      var s = document.createElement("script");',
  '      s.src = src;',
  '      s.defer = true;',
  '      document.body.appendChild(s);',
  '    }',
  '    var schedule = function () {',
  '      if (typeof requestIdleCallback === "function") requestIdleCallback(loadMotion, { timeout: 1500 });',
  '      else setTimeout(loadMotion, 0);',
  '    };',
  '    if (document.readyState === "complete") schedule();',
  '    else window.addEventListener("load", schedule, { once: true });',
  '  })();',
]
