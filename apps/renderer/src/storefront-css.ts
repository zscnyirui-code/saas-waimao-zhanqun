// The stylesheet of the merchant's site: theme variables, page shell and every block. The published pages and the editor
// canvas are both set in it. The editor runs this in the browser: no node modules here.
import { applyOverrides, type SiteSettings, type Theme, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { isDemoTheme } from './builtin-demo-themes.ts'
import { isMotionRule, MOTION_CHOSEN_CSS, MOTION_NO_PREF_CSS, MOTION_OFF_CSS, MOTION_ROOT_TOKENS, MOTION_STATIC_CSS, motionVariables } from './motion-layer.ts'
import { ROUND2_MOTION_CSS, ROUND2_STATIC_CSS } from './round2-blocks-render.ts'

/** The font stacks a site theme may name, on its own pages and on the generated ones. */
export const FONT_STACK: Record<string, string> = {
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  inter: '"Inter", system-ui, -apple-system, sans-serif',
  'noto-sans': '"Noto Sans", system-ui, sans-serif',
  'noto-serif': '"Noto Serif", Georgia, serif',
  'source-sans': '"Source Sans 3", system-ui, sans-serif',
  'ibm-plex-sans': '"IBM Plex Sans", system-ui, sans-serif',
  manrope: '"Manrope", system-ui, sans-serif',
}

const SHADOW_VALUE: Record<ThemeTokens['shadow'], string> = {
  none: 'none',
  soft: '0 4px 16px rgba(15, 23, 42, 0.08)',
  strong: '0 10px 30px rgba(15, 23, 42, 0.18)',
}

const SECTION_PADDING: Record<ThemeTokens['spacing']['section'], string> = {
  compact: '2rem',
  normal: '3.5rem',
  spacious: '5rem',
}

function themeVariables(theme: Theme, overrides: ThemeOverrides | undefined): string[] {
  const t = applyOverrides(theme.tokens, overrides)
  const c = t.color
  const headingFont = FONT_STACK[t.font.heading] ?? FONT_STACK.system
  const bodyFont = FONT_STACK[t.font.body] ?? FONT_STACK.system
  const pad = SECTION_PADDING[t.spacing.section]
  const shadow = SHADOW_VALUE[t.shadow]

  return [
    `  --color-primary: ${c.primary};`,
    `  --color-on-primary: ${c.onPrimary};`,
    `  --color-accent: ${c.accent};`,
    `  --color-on-accent: ${c.onAccent};`,
    `  --color-bg: ${c.background};`,
    `  --color-surface: ${c.surface};`,
    `  --color-text: ${c.text};`,
    `  --color-text-muted: ${c.textMuted};`,
    `  --color-border: ${c.border};`,
    `  --color-inverse-bg: ${c.text};`,
    `  --color-inverse-text: ${c.background};`,
    `  --color-danger: #dc2626;`,
    `  --font-heading: ${headingFont};`,
    `  --font-body: ${bodyFont};`,
    `  --font-size-base: ${t.font.baseSize}px;`,
    `  --font-scale: ${t.font.scale};`,
    `  --heading-weight: ${t.font.headingWeight};`,
    `  --radius-sm: ${t.radius.sm}px;`,
    `  --radius-md: ${t.radius.md}px;`,
    `  --radius-lg: ${t.radius.lg}px;`,
    `  --space-unit: ${t.spacing.unit}px;`,
    `  --section-pad: ${pad};`,
    `  --container-max: ${t.spacing.container}px;`,
    `  --shadow-card: ${shadow};`,
    `  --motion-press: 80ms;`,
    `  --motion-hover: 120ms;`,
    `  --motion-state: 200ms;`,
    `  --motion-overlay: 320ms;`,
    `  --motion-slide: 480ms;`,
    `  --motion-reveal-distance: 16px;`,
    `  --motion-ease: cubic-bezier(0.2, 0, 0, 1);`,
    ...MOTION_ROOT_TOKENS,
  ]
}

const SHELL_CSS: readonly string[] = [
  `*, *::before, *::after { box-sizing: border-box; }`,
  `body { margin: 0; font-family: var(--font-body); font-size: var(--font-size-base); line-height: 1.6; color: var(--color-text); background: var(--color-bg); }`,
  `h1, h2, h3, h4 { font-family: var(--font-heading); font-weight: var(--heading-weight); line-height: 1.25; margin: 0 0 0.75rem; }`,
  `img { max-width: 100%; height: auto; display: block; }`,
  `.container { width: 100%; max-width: var(--container-max); margin: 0 auto; padding-inline: 1rem; }`,
  `.site-header { background: var(--color-surface); border-bottom: 1px solid var(--color-border); padding-block: 1rem; }`,
  `.header-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }`,
  `.nav-list { list-style: none; display: flex; flex-wrap: wrap; gap: 1.25rem; margin: 0; padding: 0; }`,
  `.nav-list a { color: var(--color-text); text-decoration: none; font-weight: 500; }`,
  // Company name and language links sit on the header surface: theme text colour, never the browser's link blue
  `.brand-link, .lang-switcher a { color: var(--color-text); text-decoration: none; text-underline-offset: 0.2em; }`,
  `.brand-link { font-weight: 700; }`,
  // without a limit the logo shows at the size of the uploaded file and pushes the menu off the header
  `.brand-logo { inline-size: auto; block-size: auto; max-block-size: 3rem; max-inline-size: min(14rem, 100%); }`,
  `.lang-switcher a[aria-current="page"] { font-weight: 700; }`,
  `.brand-link:hover, .lang-switcher a:hover { text-decoration: underline; }`,
  `.brand-link:focus-visible, .lang-switcher a:focus-visible { outline-color: var(--color-text); }`,
  `.site-main > section, .site-main > :where(.inquiry-anchor) > section, .site-main > figure, .site-main > article { padding-block: var(--section-pad); }`,
  // the section around the first form only carries the id; the space is the form's own
  `.site-main > section.inquiry-anchor { padding-block: 0; }`,
  // no heading, figure, category or product in it yet: the padding above would leave a blank strip
  `.block-factory-stats:not(:has(h2, .stat-card)), :is(.block-categorygrid, .block-relatedproducts):not(:has(h2, .card)) { display: none; }`,
  `.btn { display: inline-flex; align-items: center; justify-content: center; min-block-size: 44px; padding: 0.65rem 1.25rem; border-radius: var(--radius-md); text-decoration: none; font-weight: 600; cursor: pointer; border: 1px solid transparent; }`,
  `.btn-primary { background: var(--color-primary); color: var(--color-on-primary); }`,
  `.btn-accent { background: var(--color-accent); color: var(--color-on-accent); }`,
  `.btn-secondary { background: var(--color-surface); color: var(--color-text); border-color: var(--color-border); }`,
  `.hero-carousel .carousel-slide { display: none; }`,
  `.hero-carousel .carousel-slide.is-active { display: block; }`,
  `.stats-grid, .grid-strip, .card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
  `.stat-card, .card { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 1rem; box-shadow: var(--shadow-card); }`,
  `table { width: 100%; border-collapse: collapse; margin-top: 1rem; }`,
  `th, td { border: 1px solid var(--color-border); padding: 0.65rem 0.85rem; text-align: start; }`,
  `.is-striped tbody tr:nth-child(even) { background: var(--color-surface); }`,
  `.form-field { display: flex; flex-direction: column; gap: 0.35rem; margin-bottom: 0.85rem; }`,
  `.form-field input, .form-field textarea { min-block-size: 44px; padding: 0.6rem 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }`,
  `.site-footer { background: var(--color-surface); border-top: 1px solid var(--color-border); padding-block: 2.5rem; margin-top: 2rem; color: var(--color-text-muted); }`,
  `.footer-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1.5rem; }`,
  `.site-footer a { color: var(--color-text); }`,
  // A link in running text takes that text's colour (readable on every theme), never the browser's link blue
  `.site-main :is(p, li, h1, h2, h3, h4, td, blockquote) a:not([class]) { color: inherit; text-decoration: underline; text-underline-offset: 0.2em; }`,
  // Right-to-left pages: Latin names and typed text keep their own direction; addresses and numbers stay left to right
  `[dir="rtl"] :is(.brand-link span, input, textarea) { unicode-bidi: plaintext; }`,
  `[dir="rtl"] :is(input[type="email"], input[type="tel"]) { direction: ltr; text-align: end; }`,
  `.inquiry-fallback { margin: 0; padding-block: 0.25rem; text-align: center; }`,
  `.inquiry-fallback a { display: inline-flex; align-items: center; min-block-size: 44px; min-inline-size: 44px; color: var(--color-text); text-decoration: underline; }`,
  `.cookie-consent-bar { position: fixed; inset-inline: 1rem; bottom: 1rem; z-index: 20; max-inline-size: 26rem; margin-inline-start: auto; background: color-mix(in srgb, var(--color-surface) 94%, transparent); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 0.6rem 0.85rem; box-shadow: var(--shadow-card); }`,
  `.cookie-consent-bar[hidden] { display: none; }`,
  `.cookie-consent-bar .container { padding-inline: 0; max-inline-size: none; }`,
  `.consent-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 0.75rem; }`,
  `.consent-text { margin: 0; font-size: 0.8125rem; line-height: 1.4; color: var(--color-text-muted); }`,
  `.consent-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }`,
  `.block-cookie-notice { font-size: 0.8125rem; color: var(--color-text-muted); padding-block: 0.45rem; border-top: 1px solid var(--color-border); }`,
]

/** A grid with a sized item, its own or in the section around a form; two selectors, as not every DOM reads one */
const SIZED_GRIDS = ['.grid-items:has(> [data-place])', '.grid-items:has(> .inquiry-anchor > [data-place])']

/** Roots that draw a box or a background of their own: what is inside them keeps its distance from the edge */
const BOXED_ROOTS = [
  '.bg-surface',
  '.bg-primary',
  '.block-announcement',
  '.header-classic',
  '.header-centered',
  '.header-split',
  '.header-mega-menu',
  '.header-with-search',
  '.page-header-banded',
  '.hero-full-bleed',
  '.hero-boxed',
  // looks whose container is itself the box
  '.cta-banner-boxed',
  '.cta-banner-button-beside',
  '.purchase-sticky-bar',
  '.subscribe-band',
]
  .map((look) => `:not(${look})`)
  .join('')

/**
 * The looks of the sections and of the site's own header and footer. Every rule here is scoped to the class (or
 * `data-layout`) of a look that was chosen: today's drawing, the first look of each block, has none.
 */
const LOOK_CSS: readonly string[] = [
  // ---- the site's header: centered, split
  // the menu takes a line of its own; the name stands above it, language and buttons share the line below
  `.site-header[data-layout="centered"] .header-inner { flex-wrap: wrap; justify-content: center; text-align: center; gap: 0.75rem 1rem; }`,
  `.site-header[data-layout="centered"] nav { flex: 0 0 100%; }`,
  `.site-header[data-layout="centered"] .nav-list { justify-content: center; }`,
  `.site-header[data-layout="split"] .header-inner { flex-direction: column; justify-content: center; text-align: center; gap: 0.75rem; }`,
  `.site-header[data-layout="split"] :is(.nav-list, .header-actions) { justify-content: center; }`,
  `.site-header[data-layout="split"] .header-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; }`,
  `@media (min-width: 64rem) { .site-header[data-layout="split"] .header-inner { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); } .site-header[data-layout="split"] .nav-list { justify-content: flex-start; text-align: start; } .site-header[data-layout="split"] .header-actions { justify-content: flex-end; } .site-header[data-layout="split"] .header-inner > * { grid-row: 1; min-inline-size: 0; overflow-wrap: anywhere; } .site-header[data-layout="split"] nav { grid-column: 1; } .site-header[data-layout="split"] .brand-link { grid-column: 2; } .site-header[data-layout="split"] .header-actions { grid-column: 3; } }`,
  // ---- the site's footer: compact (one row of links), centered
  `.site-footer[data-layout="compact"] { padding-block: 1.25rem; font-size: 0.875rem; }`,
  `.site-footer[data-layout="compact"] .footer-grid { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 2rem; }`,
  `.site-footer[data-layout="compact"] :is(.footer-col, .footer-legal) { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.75rem; }`,
  `.site-footer[data-layout="compact"] :is(h2, ul) { margin: 0; font-size: inherit; }`,
  `.site-footer[data-layout="compact"] ul { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; list-style: none; padding: 0; }`,
  `.site-footer[data-layout="compact"] .footer-bottom { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 1rem; }`,
  `.site-footer[data-layout="centered"] { text-align: center; }`,
  `.site-footer[data-layout="centered"] .footer-grid { display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-start; gap: 1.5rem 3rem; }`,
  `.site-footer[data-layout="centered"] ul { list-style: none; padding: 0; }`,
  // ---- Header section
  `.block-header.header-centered .header-inner { flex-direction: column; justify-content: center; text-align: center; }`,
  `.block-header.header-split .header-inner { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 12rem), calc(50% - 0.5rem)), 1fr)); }`,
  `.block-header.header-split .btn { justify-self: start; }`,
  `.block-header:is(.header-centered, .header-split) .header-brand { font-size: 1.25rem; overflow-wrap: anywhere; }`,
  // ---- Footer section
  `.block-footer.footer-compact { font-size: 0.875rem; }`,
  `.block-footer.footer-compact p { max-inline-size: 24rem; margin-block: 0.75rem; }`,
  `.block-footer.footer-centered { text-align: center; }`,
  `.block-footer.footer-centered p { max-inline-size: 40rem; margin-inline: auto; }`,
  // ---- DownloadList: cards, gated
  `:is(.downloads-cards, .downloads-gated) ul { list-style: none; padding: 0; margin-block: 1rem; }`,
  `:is(.downloads-cards, .downloads-gated) li a { display: flex; flex-wrap: wrap; align-items: center; align-content: center; gap: 0.25rem; min-block-size: 44px; overflow-wrap: anywhere; }`,
  `.downloads-cards ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr)); gap: 1rem; }`,
  `.downloads-cards li a { block-size: 100%; min-block-size: 6rem; padding: 1.25rem; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); box-shadow: var(--shadow-card); color: var(--color-text); font-weight: 600; text-decoration: none; }`,
  `.downloads-cards li a:hover { border-color: var(--color-primary); text-decoration: underline; }`,
  `.downloads-gated .downloads-ask { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1.5rem; padding: 1rem 1.25rem; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); }`,
  `.downloads-gated .downloads-ask p { margin: 0; flex: 1 1 16rem; }`,
  // ---- ComparisonTable: us-vs-others
  `.comparison-us-vs-others :is(th, td) { overflow-wrap: anywhere; min-inline-size: 5rem; }`,
  // equal columns, or long words squeeze the product columns into single letters
  `.comparison-us-vs-others { overflow-x: auto; }`,
  `.comparison-us-vs-others table { min-inline-size: 22rem; }`,
  `.comparison-us-vs-others tr > :nth-child(2) { background: var(--color-surface); border-inline: 3px solid var(--color-primary); font-weight: 600; }`,
  `.comparison-us-vs-others thead th:nth-child(2) { border-block-start: 3px solid var(--color-primary); font-size: 1.15em; }`,
  `.comparison-us-vs-others tbody tr:last-child > :nth-child(2) { border-block-end: 3px solid var(--color-primary); }`,
  `.comparison-us-vs-others thead th:nth-child(2) { inline-size: 40%; }`,
  // ---- FactoryGallery: masonry, carousel, before-after
  `:is(.gallery-masonry, .gallery-carousel, .gallery-before-after) figure { margin: 0; }`,
  `:is(.gallery-masonry, .gallery-carousel, .gallery-before-after) .gallery-img { inline-size: 100%; border-radius: var(--radius-md); }`,
  `:is(.gallery-masonry, .gallery-carousel, .gallery-before-after) figcaption { padding-block: 0.35rem; color: var(--color-text-muted); overflow-wrap: anywhere; }`,
  `.gallery-masonry .gallery-grid { columns: 2 16rem; column-gap: 1rem; }`,
  `.gallery-masonry .gallery-grid:has(> :nth-child(5)) { columns: 3 16rem; }`,
  `.gallery-masonry .gallery-grid:has(> :only-child) { columns: 1; max-inline-size: 40rem; }`,
  `.gallery-masonry figure { break-inside: avoid; margin-block-end: 1rem; }`,
  `.gallery-carousel .carousel-track { display: flex; gap: 1rem; overflow-x: auto; scroll-snap-type: x mandatory; overscroll-behavior-x: contain; }`,
  `.gallery-carousel .carousel-slide { flex: 0 0 100%; scroll-snap-align: start; }`,
  `.gallery-carousel .gallery-img { aspect-ratio: 16 / 9; object-fit: cover; }`,
  `.gallery-carousel .carousel-controls { display: flex; justify-content: center; gap: 1rem; margin-block-start: 0.75rem; }`,
  `.gallery-carousel :is(.carousel-prev, .carousel-next) { min-inline-size: 48px; min-block-size: 48px; border: 1px solid var(--color-border); border-radius: 999px; background: var(--color-surface); color: var(--color-text); font-size: 1.5rem; line-height: 1; cursor: pointer; touch-action: manipulation; }`,
  `@media (prefers-reduced-motion: no-preference) { .gallery-carousel .carousel-track { scroll-behavior: smooth; } }`,
  `@media (scripting: none) { .gallery-carousel .carousel-controls { display: none; } }`,
  `.gallery-before-after .gallery-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 18rem), calc(50% - 0.125rem)), 1fr)); gap: 2rem 0.25rem; }`,
  `.gallery-before-after .gallery-img { aspect-ratio: 4 / 3; object-fit: cover; }`,

  // ---- TradeShows: next-up
  `.trade-shows-next-up .trade-shows-list { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: 1rem; }`,
  `.trade-shows-next-up .trade-show-card { flex: 1 1 16rem; min-inline-size: 0; }`,
  `.trade-shows-next-up :is(h3, p) { overflow-wrap: anywhere; }`,
  `.trade-shows-next-up .trade-show-card:first-child { flex-basis: 100%; padding: clamp(0.5rem, 5%, 2rem); border: 2px solid var(--color-primary); }`,
  `.trade-shows-next-up .trade-show-card:first-child h3 { font-size: 2rem; }`,
  `.trade-shows-next-up .trade-show-card:first-child p { font-size: 1.2rem; }`,
  // ---- InquiryCart: page
  `.inquiry-cart-page .container { display: flex; flex-wrap: wrap; align-items: flex-start; column-gap: 3rem; }`,
  `.inquiry-cart-page .look-intro { flex: 2 1 16rem; min-inline-size: 0; }`,
  `.inquiry-cart-page form { flex: 3 1 22rem; min-inline-size: 0; }`,
  `.inquiry-cart-page h2 { overflow-wrap: anywhere; }`,
  // ---- ArticleList: featured, list, article
  `:is(.article-list-featured, .article-list-list, .article-list-article) .card-img { inline-size: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: var(--radius-sm); }`,
  `:is(.article-list-featured, .article-list-list, .article-list-article) .card-body { min-inline-size: 0; overflow-wrap: anywhere; }`,
  `:is(.article-list-featured, .article-list-list, .article-list-article) h3 a { color: var(--color-text); }`,
  `.article-list-featured .card-grid { display: flex; flex-wrap: wrap; }`,
  `.article-list-featured .card { flex: 1 1 16rem; min-inline-size: 0; }`,
  `.article-list-featured .card:first-child { flex-basis: 100%; }`,
  `.article-list-featured .card:first-child h3 { font-size: 1.75rem; }`,
  `.article-list-featured .card:first-child:has(> .card-img) { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 1.5rem; }`,
  `.article-list-featured .card:first-child > .card-img { flex: 3 1 18rem; min-inline-size: 0; }`,
  `.article-list-featured .card:first-child > .card-body { flex: 2 1 14rem; }`,
  `.article-list-list .card-grid { grid-template-columns: minmax(0, 1fr); }`,
  `.article-list-list .card:has(> .card-img) { display: flex; flex-direction: row; flex-wrap: wrap; align-items: flex-start; gap: 1rem; }`,
  `.article-list-list .card > .card-img { flex: 1 1 max(28%, 6rem); max-inline-size: max(28%, 6rem); min-inline-size: 0; }`,
  `.article-list-list .card:has(> .card-img) > .card-body { flex: 999 1 10rem; }`,
  `.article-list-list .card-img { aspect-ratio: 4 / 3; }`,
  `.article-list-article .container { max-inline-size: 44rem; }`,
  `.article-list-article .card-grid { grid-template-columns: minmax(0, 1fr); gap: 2.5rem; }`,
  `.article-list-article .card { background: none; border: 0; border-radius: 0; box-shadow: none; padding: 0; }`,
  `.article-list-article .card-img { margin-block-end: 1rem; }`,
  `.article-list-article h3 { font-size: 1.5rem; }`,
  // ---- TeamGrid: sales-contacts, leader-quote
  `:is(.team-grid-sales-contacts, .team-grid-leader-quote) .team-card { overflow-wrap: anywhere; }`,
  `:is(.team-grid-sales-contacts, .team-grid-leader-quote) .team-card :is(h3, p) { margin-block: 0 0.35rem; }`,
  `.team-grid-sales-contacts .card-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); }`,
  `.team-grid-sales-contacts .team-card:has(> .team-photo) { display: flex; flex-direction: row; flex-wrap: wrap; align-items: flex-start; gap: 0.75rem 1rem; }`,
  `.team-grid-sales-contacts .team-words { flex: 1 1 9rem; min-inline-size: 0; }`,
  `.team-grid-sales-contacts .team-card > .team-photo { flex: 0 0 6rem; inline-size: 6rem; min-inline-size: 0; max-inline-size: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-sm); }`,
  `.team-grid-leader-quote .team-photo { inline-size: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-sm); margin-block-end: 0.75rem; }`,
  `.team-grid-leader-quote .card-grid { display: flex; flex-wrap: wrap; }`,
  `.team-grid-leader-quote .team-card { flex: 1 1 14rem; min-inline-size: 0; }`,
  `.team-grid-leader-quote .team-card:first-child { flex-basis: 100%; padding: clamp(0.5rem, 4%, 1.5rem); }`,
  `.team-grid-leader-quote .team-card:first-child h3 { font-size: 1.5rem; }`,
  `.team-grid-leader-quote .team-card:first-child p:not(.team-role) { font-size: 1.35rem; font-style: italic; line-height: 1.45; padding-inline-start: 1rem; border-inline-start: 4px solid var(--color-primary); margin-block-start: 1rem; }`,
  `.team-grid-leader-quote .team-card:first-child:has(> .team-photo) { display: flex; flex-direction: row; flex-wrap: wrap; align-items: flex-start; column-gap: 2rem; }`,
  `.team-grid-leader-quote .team-card:first-child > .team-photo { flex: 0 1 16rem; inline-size: 16rem; min-inline-size: 0; margin: 0; }`,
  `.team-grid-leader-quote .team-words { flex: 1 1 16rem; min-inline-size: 0; }`,
  // ---- StaticMap: offices
  `.map-offices :is(h2, p) { overflow-wrap: anywhere; }`,
  `.map-offices .map-img { inline-size: 100%; border-radius: var(--radius-md); }`,
  `.map-offices:has(.map-img) { display: flex; flex-wrap: wrap; align-items: flex-start; column-gap: 2rem; }`,
  `.map-offices:has(.map-img) h2 { flex: 0 0 100%; }`,
  `.map-offices p { margin: 0; font-size: 1.15rem; flex: 1 1 14rem; min-inline-size: 0; }`,
  `.map-offices .map-img { flex: 2 1 20rem; min-inline-size: 0; }`,
  // ---- OemProcess: vertical, cards, arrows
  `:is(.oem-vertical, .oem-cards, .oem-arrows) ol { list-style: none; padding: 0; }`,
  `:is(.oem-vertical, .oem-cards, .oem-arrows) li { min-inline-size: 0; overflow-wrap: anywhere; }`,
  `:is(.oem-vertical, .oem-cards, .oem-arrows) li p { margin-block: 0.35rem 0; }`,
  `.oem-vertical li { position: relative; margin-inline-start: 0.5rem; padding-inline-start: 1.75rem; padding-block-end: 1.5rem; border-inline-start: 2px solid var(--color-border); }`,
  `.oem-vertical li:last-child { border-inline-start-color: transparent; padding-block-end: 0; }`,
  `.oem-vertical li::before { content: ""; position: absolute; inset-block-start: 0.35rem; inset-inline-start: -0.5rem; inline-size: 0.875rem; block-size: 0.875rem; border-radius: 50%; background: var(--color-primary); }`,
  `.oem-cards ol { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem; }`,
  `.oem-cards li { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); box-shadow: var(--shadow-card); padding: 1.25rem; }`,
  `.oem-arrows ol { display: flex; flex-direction: column; gap: 2rem; }`,
  `.oem-arrows li { position: relative; padding: 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }`,
  `.oem-arrows li:not(:last-child)::after { content: ""; position: absolute; inset-block-end: -1.25rem; inset-inline-start: calc(50% - 0.3rem); inline-size: 0.6rem; block-size: 0.6rem; border-inline-end: 2px solid var(--color-text); border-block-end: 2px solid var(--color-text); transform: rotate(45deg); }`,
  `[dir="rtl"] .oem-arrows li:not(:last-child)::after { transform: rotate(-45deg); }`,
  `.oem-arrows { container-type: inline-size; overflow-x: clip; }`,
  `@container (min-width: 52rem) { .oem-arrows ol { flex-direction: row; flex-wrap: wrap; } .oem-arrows li { flex: 1 1 12rem; } .oem-arrows li:not(:last-child)::after { inset-block: calc(50% - 0.3rem) auto; inset-inline: auto -1.25rem; border-block-end: 0; border-block-start: 2px solid var(--color-text); } [dir="rtl"] .oem-arrows li:not(:last-child)::after { transform: rotate(-45deg); } }`,
  // ---- on a coloured section: a box with its own ground keeps its own words, what has none takes the section's,
  // muted ones too: not every theme has a muted mix that can be read on its primary colour
  `.block-section.bg-primary :is(.downloads-cards, .downloads-gated, .comparison-us-vs-others, .article-list-article, .oem-vertical, .oem-cards, .oem-arrows, .feature-strip-rows, .feature-strip-panel, .cta-banner-button-beside, .cta-banner-boxed, .factory-stats-ribbon, .factory-stats-ledger, .certificate-wall-badges, .customer-logos-logo-tiles, .customer-logos-logo-row, .company-timeline-year-line, .company-timeline-milestones, .spec-table-two-columns, .spec-table-value-tiles, .about-picture-beside, .about-summary-beside, .gallery-masonry, .gallery-carousel, .gallery-before-after, .image-wide, .image-caption-beside, .map-offices, .chat-launcher-inline-card) { --color-text-muted: currentColor; }`,
  `.block-section.bg-primary .downloads-gated .downloads-ask, .block-section.bg-primary .comparison-us-vs-others tr > :nth-child(2), .block-section.bg-primary .feature-strip-panel .feature-item, .block-section.bg-primary .cta-banner-button-beside .container, .block-section.bg-primary .cta-banner-boxed .container, .block-section.bg-primary .certificate-wall-badges .cert-list li, .block-section.bg-primary .customer-logos-logo-tiles .partner-logo-item, .block-section.bg-primary .spec-table-value-tiles tr, .block-section.bg-primary .oem-cards li, .block-section.bg-primary .oem-arrows li, .block-section.bg-primary .chat-launcher-inline-card .chat-launcher-card, .block-section.bg-primary .downloads-cards li a { color: var(--color-text); --color-text-muted: currentColor; }`,
  // the stripes of a plain table have no words that can be read on it: none in this look
  `.block-section.bg-primary .spec-table-two-columns .is-striped tbody tr:nth-child(n) { background: none; }`,
  // cells and drawn lines without a ground take the section's colour; the primary colour cannot be seen on itself
  `.block-section.bg-primary :is(.comparison-us-vs-others, .spec-table-two-columns) :is(th, td) { color: inherit; }`,
  `.block-section.bg-primary .comparison-us-vs-others tr > :nth-child(2) { color: var(--color-text); }`,
  `.block-section.bg-primary .feature-strip-rows .feature-item > svg { color: inherit; }`,
  `.block-section.bg-primary .company-timeline-year-line .timeline-body { border-color: currentColor; }`,
  `.block-section.bg-primary .oem-vertical li::before { background: currentColor; }`,
  `.block-section.bg-primary .article-list-article .card, .block-section.bg-primary .factory-stats-ribbon .stat-card, .block-section.bg-primary .factory-stats-ledger .stat-card, .block-section.bg-primary .company-timeline-year-line .timeline-item { color: inherit; }`,
  // ---- ChatLauncher: floating (above the chat window's own button), inline-card
  `@media (min-width: 48rem) { .chat-launcher-floating, .site-main > section.chat-launcher-floating { position: fixed; inset-block-end: 5.5rem; inset-inline-end: 1.25rem; z-index: 15; inline-size: min(20rem, calc(100% - 2.5rem)); margin: 0; padding: 0; } }`,
  `@media (min-width: 48rem) { body:has(.chat-launcher-floating) .site-footer { padding-block-end: 21rem; } html:has(.chat-launcher-floating) { scroll-padding-block-end: min(21rem, 60dvh); } }`,
  `.block-chat-launcher.chat-launcher-floating .chat-launcher-card { flex-direction: column; align-items: stretch; gap: 0.75rem; padding: 1rem; max-block-size: min(15rem, calc(100dvh - 8rem)); overflow: auto; overflow-wrap: anywhere; }`,
  `.chat-launcher-floating h2 { font-size: 1.125rem; margin: 0; }`,
  `.chat-launcher-floating p { font-size: 0.875rem; }`,
  `.block-chat-launcher.chat-launcher-inline-card .chat-launcher-card { flex-direction: column; align-items: flex-start; max-inline-size: 26rem; margin-inline: auto; overflow-wrap: anywhere; }`,
  // ---- FeatureStrip: rows, panel
  `.feature-strip-rows .grid-strip { grid-template-columns: minmax(0, 1fr); gap: 0; }`,
  `.feature-strip-rows .feature-item { padding-block: 1rem; border-block-end: 1px solid var(--color-border); overflow-wrap: anywhere; }`,
  `.feature-strip-rows .feature-item :is(h3, p) { margin: 0; }`,
  `.feature-strip-rows .feature-item { display: flex; align-items: center; gap: 1rem; }`,
  `.feature-strip-rows .feature-item > svg { flex: none; }`,
  `.feature-strip-rows .feature-body { display: flex; flex-wrap: wrap; align-items: baseline; flex: 1; min-inline-size: 0; gap: 0.25rem 1.5rem; }`,
  `.feature-strip-rows .feature-body > h3 { flex: 1 1 12rem; }`,
  `.feature-strip-rows .feature-body > p { flex: 2 1 14rem; }`,

  `:is(.feature-strip-rows, .feature-strip-panel) .feature-item > svg { inline-size: 2rem; block-size: 2rem; color: var(--color-primary); }`,
  `.feature-strip-panel .feature-item > svg { margin: 0 auto 0.75rem; }`,
  `.feature-strip-panel .grid-strip { display: flex; flex-wrap: wrap; gap: 1px; inline-size: calc(100% - 2rem); max-inline-size: calc(var(--container-max) - 2rem); padding: 0; background: var(--color-border); border: 1px solid var(--color-border); border-radius: var(--radius-lg); overflow: hidden; }`,
  `.feature-strip-panel .feature-item { flex: 1 1 14rem; min-inline-size: 0; padding: 1.5rem; background: var(--color-surface); text-align: center; overflow-wrap: anywhere; }`,
  `.feature-strip-panel .feature-item :is(h3, p) { margin-block: 0 0.35rem; }`,
  // ---- CtaBanner: button-beside, boxed
  `:is(.cta-banner-button-beside, .cta-banner-boxed) :is(h2, p) { overflow-wrap: anywhere; }`,
  `.cta-banner-button-beside .container { inline-size: calc(100% - 2rem); max-inline-size: calc(var(--container-max) - 2rem); padding: 1.5rem clamp(0.5rem, 4%, 2rem); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); }`,
  `.cta-banner-button-beside .container { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 2rem; }`,
  `.cta-banner-button-beside .look-intro { flex: 1 1 18rem; min-inline-size: 0; }`,
  `.cta-banner-button-beside :is(h2, p) { margin-block: 0.25rem; }`,
  `.cta-banner-boxed .container { inline-size: calc(100% - 2rem); max-inline-size: 48rem; padding: 2rem clamp(0.5rem, 4%, 1.5rem); text-align: center; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); }`,
  // ---- FactoryStats: ribbon, ledger
  `:is(.factory-stats-ribbon, .factory-stats-ledger) .stat-card { background: none; border: 0; border-radius: 0; box-shadow: none; min-inline-size: 0; overflow-wrap: anywhere; }`,
  `:is(.factory-stats-ribbon, .factory-stats-ledger) dd { margin: 0; font-weight: 700; }`,
  `.factory-stats-ribbon .stats-grid { display: flex; flex-wrap: wrap; justify-content: center; gap: 1.5rem 2rem; text-align: center; }`,
  `.factory-stats-ribbon .stat-card { display: flex; flex-direction: column; justify-content: space-between; flex: 1 1 14rem; padding: 0; }`,
  `.factory-stats-ribbon dd { font-size: clamp(1.75rem, 5vw, 2.5rem); line-height: 1.15; }`,
  `.factory-stats-ledger .stats-grid { grid-template-columns: minmax(0, 1fr); gap: 0; max-inline-size: 44rem; }`,
  `.factory-stats-ledger .stat-card { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.25rem 1.5rem; padding: 0.85rem 0; border-block-end: 1px solid var(--color-border); }`,
  `.factory-stats-ledger dd { font-size: 1.5rem; margin-inline-start: auto; }`,
  // ---- CertificateWall: badges
  `.certificate-wall-badges .cert-list { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr)); gap: 1rem; }`,
  `.certificate-wall-badges .cert-list li { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.5rem; min-block-size: 6rem; padding: 1rem; text-align: center; font-weight: 600; background: var(--color-surface); border: 2px solid var(--color-border); border-radius: var(--radius-lg); overflow-wrap: anywhere; }`,
  // ---- Testimonials: lead-quote, quote-list
  `:is(.testimonials-lead-quote, .testimonials-quote-list) .testimonial-card { overflow-wrap: anywhere; }`,
  `:is(.testimonials-lead-quote, .testimonials-quote-list) blockquote { margin: 0; }`,
  // a Latin name keeps its own direction on a right-to-left page, so that it stands first
  `[dir="rtl"] :is(.testimonials-lead-quote, .testimonials-quote-list) .testimonial-author strong { unicode-bidi: isolate; }`,
  `.testimonials-lead-quote .card-grid { display: flex; flex-wrap: wrap; }`,
  `.testimonials-lead-quote .testimonial-card { flex: 1 1 18rem; min-inline-size: 0; }`,
  `.testimonials-lead-quote .testimonial-card:first-child { flex-basis: 100%; padding: clamp(0.5rem, 5%, 2rem); text-align: center; }`,
  `.testimonials-lead-quote .testimonial-card:first-child blockquote { font-size: 1.6rem; line-height: 1.4; max-inline-size: 48rem; margin-inline: auto; }`,
  `.testimonials-quote-list .card-grid { grid-template-columns: minmax(0, 1fr); }`,
  // behind a large first item the others take at most half of the row, so that a last one alone does not become a second lead
  `:is(.trade-shows-next-up .trade-show-card, .article-list-featured .card, .team-grid-leader-quote .team-card, .testimonials-lead-quote .testimonial-card):not(:first-child) { max-inline-size: max(calc(50% - 0.5rem), min(100%, 32rem)); }`,
  `.testimonials-quote-list .testimonial-card { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 0.75rem 2rem; }`,
  `.testimonials-quote-list blockquote { flex: 2 1 20rem; min-inline-size: 0; }`,
  `.testimonials-quote-list .testimonial-author { flex: 1 1 12rem; min-inline-size: 0; margin: 0; }`,
  // ---- CustomerLogos: logo-tiles, logo-row
  `:is(.customer-logos-logo-tiles, .customer-logos-logo-row) .partner-logos-grid { list-style: none; padding: 0; margin: 0; }`,
  `:is(.customer-logos-logo-tiles, .customer-logos-logo-row) .partner-logo-item { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.5rem; min-inline-size: 0; text-align: center; overflow-wrap: anywhere; }`,
  `:is(.customer-logos-logo-tiles, .customer-logos-logo-row) .partner-logo { inline-size: auto; object-fit: contain; }`,
  `.customer-logos-logo-tiles .partner-logos-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr)); gap: 1rem; }`,
  `.customer-logos-logo-tiles .partner-logo-item { min-block-size: 8rem; padding: 1rem; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); }`,
  `.customer-logos-logo-tiles .partner-logo { max-block-size: 4rem; max-inline-size: 100%; }`,
  `.customer-logos-logo-row .partner-logos-grid { display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-start; gap: 1.5rem 2.5rem; }`,
  `.customer-logos-logo-row .partner-logo-item { max-inline-size: 10rem; font-size: 0.875rem; color: var(--color-text-muted); }`,
  `.customer-logos-logo-row .partner-logo { max-block-size: 2.5rem; max-inline-size: 8rem; }`,
  // ---- CompanyTimeline: year-line, milestones
  `:is(.company-timeline-year-line, .company-timeline-milestones) .timeline-list { list-style: none; padding: 0; }`,
  `:is(.company-timeline-year-line, .company-timeline-milestones) .timeline-item { min-inline-size: 0; overflow-wrap: anywhere; }`,
  `:is(.company-timeline-year-line, .company-timeline-milestones) .timeline-year { font-size: 1.5rem; font-weight: 700; }`,
  `.company-timeline-year-line .timeline-item { display: flex; flex-direction: row; flex-wrap: wrap; column-gap: 1.25rem; background: none; border: 0; border-radius: 0; box-shadow: none; padding: 0; }`,
  `.company-timeline-year-line .timeline-year { flex: 0 0 5rem; text-align: end; }`,
  `.company-timeline-year-line .timeline-body { flex: 1 1 9rem; min-inline-size: 0; padding-inline-start: 1.25rem; padding-block-end: 1.5rem; border-inline-start: 3px solid var(--color-primary); }`,
  `.company-timeline-year-line .timeline-item :is(h3, p) { margin: 0; }`,
  `.company-timeline-year-line .timeline-item h3 { padding-block: 0.25rem; }`,
  `.company-timeline-milestones .timeline-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: 1rem; }`,
  `.company-timeline-milestones .timeline-item { display: flex; flex-direction: column; gap: 0.5rem; border-block-start: 4px solid var(--color-primary); }`,
  `.company-timeline-milestones .timeline-item :is(h3, p) { margin: 0; }`,
  // ---- AboutStory: picture-beside, summary-beside
  `:is(.about-picture-beside, .about-summary-beside) :is(h2, p) { overflow-wrap: anywhere; }`,
  `:is(.about-picture-beside, .about-summary-beside) .about-img { inline-size: 100%; border-radius: var(--radius-lg); }`,
  `:is(.about-picture-beside, .about-summary-beside) .look-cols { display: flex; flex-wrap: wrap; align-items: flex-start; column-gap: 3rem; }`,
  `.about-picture-beside .look-cols > * { flex: 1 1 20rem; min-inline-size: 0; }`,
  `.about-summary-beside .look-intro { flex: 2 1 16rem; min-inline-size: 0; }`,
  `.about-summary-beside .look-intro > .lead { font-size: 1.2rem; margin-block-start: 0; }`,
  `.about-summary-beside .look-main { flex: 3 1 20rem; min-inline-size: 0; }`,
  `.about-summary-beside .look-main > :first-child { margin-block-start: 0; }`,
  // ---- InquiryForm: two-columns, intro-beside
  `:is(.inquiry-form-two-columns, .inquiry-form-intro-beside) :is(h2, p, label) { overflow-wrap: anywhere; }`,
  `.inquiry-form-two-columns .container { max-inline-size: 56rem; }`,
  `.inquiry-form-two-columns form { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 16rem), calc(50% - 0.5rem)), 1fr)); column-gap: 1rem; align-items: end; }`,
  `.inquiry-form-two-columns form > * { grid-column: 1 / -1; min-inline-size: 0; }`,
  `.inquiry-form-two-columns form > .form-field:not(:has(textarea, input[type="file"])) { grid-column: auto; }`,
  `.inquiry-form-intro-beside .container { display: flex; flex-wrap: wrap; align-items: flex-start; column-gap: 3rem; }`,
  `.inquiry-form-intro-beside .look-intro { flex: 2 1 16rem; min-inline-size: 0; }`,
  `.inquiry-form-intro-beside .look-intro > p { margin-block-start: 0; }`,
  `.inquiry-form-intro-beside form { flex: 3 1 22rem; min-inline-size: 0; }`,
  // ---- Image: wide, caption-beside
  `:is(.image-wide, .image-caption-beside) .content-img { inline-size: 100%; }`,
  `:is(.image-wide, .image-caption-beside) figcaption { overflow-wrap: anywhere; color: var(--color-text-muted); }`,
  `.block-image.image-wide { max-inline-size: none; padding-inline: 0; }`,
  `.image-wide figcaption { padding: 0.5rem 1rem 0; text-align: center; }`,
  `.block-image.image-caption-beside:has(> figcaption) { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.75rem 1.5rem; }`,
  `.block-image.image-caption-beside:has(> figcaption) > :not(figcaption) { flex: 999 1 20rem; min-inline-size: 0; }`,
  `.block-image.image-caption-beside figcaption { flex: 1 1 14rem; min-inline-size: 0; }`,
  // ---- SpecTable: two-columns, value-tiles
  `:is(.spec-table-two-columns, .spec-table-value-tiles) .spec-table, :is(.spec-table-two-columns, .spec-table-value-tiles) tbody { display: block; border: 0; }`,
  `:is(.spec-table-two-columns, .spec-table-value-tiles) :is(th, td) { min-inline-size: 0; overflow-wrap: anywhere; border: 0; }`,
  `:is(.spec-table-two-columns, .spec-table-value-tiles) tr { border: 1px solid var(--color-border); }`,
  `.spec-table-two-columns tbody, .spec-table-two-columns .spec-table tbody { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 20rem), calc(50% - 1rem)), 1fr)); gap: 0 2rem; }`,
  `.spec-table-two-columns { container-type: inline-size; }`,
  `.spec-table-two-columns tr { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); border-width: 0 0 1px; }`,

  // the stripes run across both columns: every second line, not every second row
  `@container (min-width: 40rem) { .spec-table-two-columns .is-striped tbody tr:nth-child(n) { background: none; } .spec-table-two-columns .is-striped tbody tr:is(:nth-child(4n + 3), :nth-child(4n + 4)) { background: var(--color-surface); } }`,
  `.spec-table-value-tiles .spec-table tbody { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr)); gap: 1rem; }`,
  `.spec-table-value-tiles .spec-table tbody tr { display: flex; flex-direction: column; border-radius: var(--radius-md); padding: 0.5rem 0; background: var(--color-surface); }`,
  `.spec-table-value-tiles th { font-weight: 400; font-size: 0.875rem; color: var(--color-text-muted); }`,
  `.spec-table-value-tiles td { font-size: 1.2rem; font-weight: 700; }`,
  // ---- second review: what stands right on the primary colour
  // the plain bar and both launchers get the box ground, so their words keep the colours that are made for it
  `.block-section.bg-primary .block-header, .block-section.bg-primary .block-chat-launcher .chat-launcher-card { background: var(--color-surface); color: var(--color-text); --color-text-muted: currentColor; }`,
  `.block-section.bg-primary .block-header:not(:last-child) { margin-block-end: 1rem; }`,
  // the arrow stands between the boxes, on the section; the box's own text colour would be lost there
  `.block-section.bg-primary .oem-arrows li:not(:last-child)::after { border-color: var(--color-on-primary); }`,
  // text only: the button has the hero's own colour behind it, so it gets an edge
  `.hero-full-bleed:not(:has(.hero-media)) .btn-primary { border-color: var(--color-on-primary); }`,
  // the title says the number already
  `.block-oem li { list-style: none; }`,
  // every other step stands lower, so the arrows look is not the cards look
  `@container (min-width: 52rem) { .oem-arrows ol { align-items: flex-start; } .oem-arrows li:nth-child(even) { margin-block-start: 2.5rem; } }`,
  // the cookie notice takes the end side of the window; the card makes way for as long as it is there
  `@media (min-width: 48rem) { body:has(.cookie-consent-bar:not([hidden])) .chat-launcher-floating, body:has(.cookie-consent-bar:not([hidden])) .site-main > section.chat-launcher-floating { inset-inline: 1.25rem auto; inset-block-end: 1.25rem; inline-size: min(20rem, calc(100% - 29.5rem)); } }`,
]

/**
 * Items of a grid with more than one cell (`data-place="CxR"`), from a tablet up; a phone has one column in page order.
 * The canvas builds its rules with this too, as its own elements stand between the grid and the block: `sized` selects a
 * grid with such an item, `cell` the element that stands in the grid, `block` the block's root tag. `wrap` is what stands
 * in the grid around a sized block's root tag, `items` the root tag of every item of a sized grid.
 */
export function gridPlaceCss({
  sized,
  cell,
  block,
  wrap = [],
  items = [],
}: {
  sized: string
  cell: (mark: string) => readonly string[]
  block: readonly string[]
  wrap?: readonly string[]
  items?: readonly string[]
}): string[] {
  const root = `:is(${block.join(', ')})`
  const rules = [
    `${sized} { grid-auto-rows: minmax(6rem, auto); }`,
    // one rule for each selector: a browser without :has() drops only the rule it cannot read, and keeps the sizes
    ...[2, 3, 4].flatMap((n) => cell(`[data-place^="${n}x"]`).map((selector) => `${selector} { grid-column: span ${n}; }`)),
    ...[2, 3].flatMap((n) => cell(`[data-place$="x${n}"]`).map((selector) => `${selector} { grid-row: span ${n}; }`)),
    // the block's own tag keeps its own layout inside; only what stands around it hands the cells on
    ...(wrap.length ? [`${wrap.join(', ')} { display: flex; flex-direction: column; min-inline-size: 0; }`] : []),
    // all items start at the edge of their column: the page's 16 px at the sides go, also in a container inside a root
    // that draws nothing of its own
    ...(items.length
      ? [
          `${items.map((item) => `${item}.container`).join(', ')} { padding-inline: 0; }`,
          `${items.map((item) => `${item}${BOXED_ROOTS} > .container`).join(', ')} { padding-inline: 0; }`,
        ]
      : []),
    `${root} { flex: 1 0 auto; margin: 0; inline-size: auto; max-inline-size: none; min-inline-size: 0; justify-self: stretch; align-self: stretch; overflow-wrap: anywhere; }`,
    // a picture covers its cells: it asks for a height of its own, never more than it is wide, and is cropped to the rest
    `${root}.block-image { display: flex; flex-direction: column; padding: 0; container-type: inline-size; }`,
    `${root}.block-image > a { display: flex; flex-direction: column; flex: 1 1 auto; }`,
    `${root}.block-image img { flex: 1 1 0; block-size: 0; min-block-size: min(12rem, 100cqi); inline-size: 100%; object-fit: cover; }`,
  ]
  return [`@media (min-width: 48rem) { ${rules.join(' ')} }`]
}

const BLOCK_CSS: readonly string[] = [
  // 颜色类过渡可常开；位移、缩放类只在 no-preference 里
  `.btn, .card, .share-link, .social-link, .announcement-link { transition: background-color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease), color var(--motion-hover) var(--motion-ease), box-shadow var(--motion-hover) var(--motion-ease); }`,
  // 版式容器：区段的底色、宽度、留白，网格的列数与间隔，间距块的高度
  `.block-section.bg-surface { background: var(--color-surface); }`,
  `.block-section.bg-primary { background: var(--color-primary); color: var(--color-on-primary); --color-text-muted: color-mix(in srgb, currentColor 85%, transparent); }`,
  // what sits on the brand colour keeps readable: cards and answers keep their own surface and text, buttons get an edge
  `.block-section.bg-primary :is(.card, .stat-card, .block-accordion details, .block-faq details) { color: var(--color-text); }`,
  `.block-section.bg-primary :is(.block-consult, .block-overlay-panel) { color: inherit; }`,
  `.block-section.bg-primary .btn-primary { border-color: var(--color-on-primary); }`,
  `.block-section.pad-none { padding-block: 0; }`,
  `.block-section.pad-compact { padding-block: 1.25rem; }`,
  `.block-section.pad-normal { padding-block: var(--section-pad); }`,
  `.block-section.pad-spacious { padding-block: calc(var(--section-pad) * 1.35); }`,
  `.block-section.width-wide > .container { max-width: calc(var(--container-max) + 120px); }`,
  `.block-section.width-full > .container { max-width: none; padding-inline: 0.5rem; }`,
  `.block-grid, .block-spacer { inline-size: 100%; max-inline-size: var(--container-max); margin-inline: auto; padding-inline: 1rem; }`,
  `.block-grid { --grid-cols: 3; --grid-gap: 1rem; }`,
  `.block-grid.cols-2 { --grid-cols: 2; }`,
  `.block-grid.cols-4 { --grid-cols: 4; }`,
  `.block-grid[data-gap="sm"] { --grid-gap: 0.5rem; }`,
  `.block-grid[data-gap="lg"] { --grid-gap: 1.5rem; }`,
  `.grid-items { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--grid-gap); }`,
  `@media (min-width: 48rem) { .grid-items { grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr)); } }`,
  // the items of a grid that take more than one cell; after a form's anchor section it is that section that takes them
  ...gridPlaceCss({
    sized: SIZED_GRIDS.join(', '),
    cell: (mark) => [`.grid-items > ${mark}`, `.grid-items > .inquiry-anchor:has(> ${mark})`],
    block: ['.grid-items > [data-place]', '.grid-items > .inquiry-anchor > [data-place]'],
    wrap: ['.grid-items > .inquiry-anchor:has(> [data-place])'],
    items: SIZED_GRIDS.flatMap((grid) => [`${grid} > *`, `${grid} > .inquiry-anchor > *`]),
  }),
  // side by side from a tablet up; on a phone the columns stack, the first one last when the merchant chose so
  `.block-columns { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; align-items: start; inline-size: 100%; max-inline-size: var(--container-max); margin-inline: auto; padding: 1rem; }`,
  `:is(.block-section, .block-columns, .block-grid) .block-columns { padding-inline: 0; }`,
  `@media (min-width: 48rem) { .block-columns { grid-template-columns: var(--columns); } }`,
  `@media (max-width: 47.99rem) { .block-columns[data-stack-order="last"] > :first-child { order: 1; } }`,
  `.block-spacer { display: flex; align-items: center; block-size: 40px; }`,
  `.spacer-xs { block-size: 12px; }`,
  `.spacer-sm { block-size: 24px; }`,
  `.spacer-lg { block-size: 64px; }`,
  `.spacer-xl { block-size: 96px; }`,
  `.block-spacer hr { flex: 1; margin: 0; border: 0; border-block-start: 1px solid var(--color-border); }`,
  // Hero 三个变体
  `.hero-inner { display: grid; gap: 2rem; align-items: center; }`,
  `.hero-split .hero-inner { grid-template-columns: 1fr; }`,
  `.hero-split .hero-media img { border-radius: var(--radius-lg); width: 100%; object-fit: cover; }`,
  `.hero-full-bleed { position: relative; isolation: isolate; color: var(--color-on-primary); background: var(--color-primary); overflow: hidden; }`,
  `.hero-full-bleed .hero-inner { position: static; min-height: 28rem; align-content: center; }`,
  `.hero-full-bleed .hero-media:not(.video-placeholder) { position: absolute; inset: 0; z-index: -1; }`,
  `.hero-full-bleed .hero-media.video-placeholder { position: relative; z-index: 1; color: var(--color-text); }`,
  `.hero-full-bleed .hero-media img { width: 100%; height: 100%; object-fit: cover; }`,
  `.hero-full-bleed .hero-copy { position: relative; max-width: 40rem; padding-block: 3rem; text-shadow: 0 1px 8px rgba(0, 0, 0, 0.45); }`,
  `.hero-boxed .hero-inner { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); padding: 2rem; }`,
  `.hero-boxed .hero-media img { border-radius: var(--radius-md); width: 100%; }`,
  `.block-video .video-placeholder, .hero-media.video-placeholder { position: relative; border-radius: var(--radius-lg); overflow: hidden; border: 1px solid var(--color-border); background: var(--color-surface); }`,
  `.video-placeholder iframe { width: 100%; aspect-ratio: 16 / 9; border: 0; display: block; }`,
  `@media (min-width: 48rem) { .hero-split .hero-inner { grid-template-columns: 1fr 1fr; } .hero-split.align-end .hero-copy { order: 2; } }`,
  // ProductGrid 变体
  `.product-grid-image-top .card { display: flex; flex-direction: column; gap: 0.5rem; }`,
  `.product-grid-side-by-side .card-grid { grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); }`,
  `.product-grid-side-by-side .card { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 1rem; align-items: start; }`,
  `.product-grid-side-by-side .card-body:only-child { grid-column: 1 / -1; }`,
  `.product-grid-overlay .card { position: relative; padding: 0; overflow: hidden; color: #fff; }`,
  `.product-grid-overlay .card h3 { position: absolute; inset-inline: 0; bottom: 0; margin: 0; padding: 1.5rem 1rem 0.75rem; background: linear-gradient(transparent, rgba(0, 0, 0, 0.7)); }`,
  `.product-grid-overlay .card .card-body { position: relative; padding: 1rem; color: var(--color-text); }`,
  `.product-grid-overlay .card .card-body h3 { position: static; padding: 0; background: none; }`,
  `.card-body { display: flex; flex-direction: column; gap: 0.5rem; flex: 1; }`,
  `.card-summary { margin: 0; color: var(--color-text-muted); font-size: 0.92rem; }`,
  `.card-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: auto; padding-top: 0.35rem; }`,
  `@media (min-width: 56rem) { :is(.block-productgrid:not(.product-grid-side-by-side), .block-categorygrid:not(.product-grid-sidebar)) .card-grid.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); } :is(.block-productgrid:not(.product-grid-side-by-side), .block-categorygrid:not(.product-grid-sidebar)) .card-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); } :is(.block-productgrid:not(.product-grid-side-by-side), .block-categorygrid:not(.product-grid-sidebar)) .card-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); } }`,
  // 公告条
  `.block-announcement { padding-block: 0.5rem; font-size: 0.9rem; background: var(--color-primary); color: var(--color-on-primary); }`,
  `.block-announcement p { margin: 0; }`,
  `.block-announcement a { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 0.2em; }`,
  `.tone-promo { background: var(--color-accent); color: var(--color-on-accent); }`,
  `.tone-notice { background: var(--color-surface); color: var(--color-text); border-block: 1px solid var(--color-border); }`,
  `.announcement-inner { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; align-items: center; }`,
  `.announcement-bar .announcement-inner { justify-content: flex-start; }`,
  `.announcement-centered .announcement-inner { justify-content: center; text-align: center; }`,
  `.announcement-split .announcement-inner { justify-content: space-between; }`,
  // 页面标题区
  `.block-page-header { padding-block: var(--section-pad); }`,
  `.page-header-crumbs ol { display: flex; flex-wrap: wrap; gap: 0.5rem; list-style: none; margin: 0 0 0.75rem; padding: 0; font-size: 0.9rem; color: var(--color-text-muted); }`,
  `.page-header-crumbs li + li::before { content: "/"; margin-inline-end: 0.5rem; }`,
  `.page-header-crumbs a { color: inherit; }`,
  `.page-header-intro { max-width: 46rem; color: var(--color-text-muted); }`,
  `.page-header-simple { border-bottom: 1px solid var(--color-border); }`,
  `.page-header-banded { background: var(--color-surface); border-block: 1px solid var(--color-border); }`,
  `.page-header-image .page-header-inner { display: grid; gap: 1.5rem; align-items: center; }`,
  `.page-header-image .page-header-img { width: 100%; border-radius: var(--radius-lg); object-fit: cover; }`,
  `@media (min-width: 48rem) { .page-header-image .page-header-inner { grid-template-columns: 3fr 2fr; } }`,
  // 社媒关注与内容
  `.block-social-follow, .block-social-feed, .block-share-bar, .site-main > section.block-social-follow, .site-main > section.block-social-feed, .site-main > section.block-share-bar { padding-block: 1.5rem; }`,
  `.social-list, .share-list { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; padding: 0; }`,
  `.social-link, .share-link { display: inline-block; padding: 0.4rem 0.9rem; border: 1px solid var(--color-border); border-radius: 999px; color: var(--color-text); text-decoration: none; background: var(--color-surface); }`,
  `.social-link:hover, .share-link:hover { border-color: var(--color-primary); color: var(--color-primary); }`,
  `.social-follow-bar .social-list { justify-content: flex-start; }`,
  `.social-follow-icons .social-list { justify-content: center; }`,
  `.social-follow-icons .social-link { min-width: 2.75rem; min-height: 2.75rem; padding: 0 0.75rem; display: inline-grid; place-items: center; border-radius: 999px; font-size: 0.8rem; white-space: nowrap; }`,
  `.social-follow-cards .social-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }`,
  `.social-follow-cards .social-link { display: block; padding: 1rem; border-radius: var(--radius-md); box-shadow: var(--shadow-card); }`,
  `.social-posts { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
  `.social-feed-grid .social-posts { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }`,
  `.social-feed-carousel .social-posts { display: flex; gap: 1rem; overflow-x: auto; scroll-snap-type: x mandatory; padding-bottom: 0.5rem; }`,
  `.social-feed-carousel .social-post { flex: 0 0 min(80%, 260px); scroll-snap-align: start; }`,
  `.social-post { padding: 0; overflow: hidden; }`,
  `.social-post a { display: flex; flex-direction: column; gap: 0.5rem; color: var(--color-text); text-decoration: none; padding-bottom: 1rem; }`,
  `.social-cover { width: 100%; aspect-ratio: 1; object-fit: cover; }`,
  `.social-network { padding-inline: 1rem; font-size: 0.8rem; font-weight: 600; color: var(--color-text-muted); }`,
  `.social-caption { padding-inline: 1rem; }`,
  `.share-inner { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }`,
  `.share-label { font-weight: 600; }`,
  // 订阅
  `.block-subscribe { padding-block: var(--section-pad); }`,
  `.block-subscribe form { display: grid; gap: 0.5rem; max-width: 32rem; }`,
  `.form-consent { font-size: 0.85rem; color: var(--color-text-muted); }`,
  `.subscribe-band { background: var(--color-primary); color: var(--color-on-primary); }`,
  `.subscribe-band .form-consent { color: inherit; }`,
  `.subscribe-band .btn-primary { background: var(--color-on-primary); color: var(--color-primary); }`,
  `.subscribe-card .container > form, .subscribe-card .container { max-width: 36rem; }`,
  `.subscribe-card form { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 1.5rem; box-shadow: var(--shadow-card); }`,
  `.site-main > section.subscribe-inline { padding-block: 1.5rem; }`,
  `.subscribe-inline form { max-width: none; grid-template-columns: 1fr auto; align-items: end; }`,
  `.subscribe-inline .form-field { grid-column: 1; grid-row: 1; margin-bottom: 0; }`,
  `.subscribe-inline form > button[type="submit"] { grid-column: 2; grid-row: 1; }`,
  `.subscribe-inline .form-consent, .subscribe-inline .form-status { grid-column: 1 / -1; }`,
  // 价格与合作
  `.block-pricing { padding-block: var(--section-pad); }`,
  `.pricing-tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }`,
  `.pricing-price { font-size: 1.5rem; font-weight: 700; margin: 0.25rem 0 0.75rem; }`,
  `.pricing-features { padding-inline-start: 1.1rem; margin: 0 0 1rem; }`,
  `.pricing-note { margin-top: 1rem; font-size: 0.9rem; color: var(--color-text-muted); }`,
  `.pricing-cards .pricing-ladder { max-width: 36rem; }`,
  `.pricing-table .pricing-tiers { display: block; }`,
  `.pricing-table .pricing-tier { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1.5rem; margin-bottom: 0.75rem; }`,
  `.pricing-table .pricing-tier h3, .pricing-table .pricing-price { margin: 0; }`,
  // 客户案例
  `.block-case-studies { padding-block: var(--section-pad); }`,
  `.case-list { display: grid; gap: 1.5rem; }`,
  `.case-img { width: 100%; border-radius: var(--radius-md); object-fit: cover; }`,
  `.case-customer { color: var(--color-text-muted); font-size: 0.9rem; margin: 0 0 0.5rem; }`,
  `.case-results { display: flex; flex-wrap: wrap; gap: 1rem; margin: 1rem 0 0; }`,
  `.case-result dt { font-size: 0.8rem; color: var(--color-text-muted); }`,
  `.case-result dd { margin: 0; font-weight: 700; }`,
  `.case-studies-cards .case-list { grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }`,
  `.case-studies-alternating .case-item { display: grid; gap: 1rem; align-items: center; }`,
  `@media (min-width: 48rem) { .case-studies-alternating .case-item { grid-template-columns: 1fr 1fr; } .case-studies-alternating .case-item:nth-child(even) .case-img { order: 2; } }`,
  `.case-studies-featured .case-item:first-child { border-width: 2px; border-color: var(--color-primary); padding: 1.5rem; }`,
  `.case-studies-featured .case-list { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }`,
  `.case-studies-featured .case-item:first-child { grid-column: 1 / -1; }`,
  // 功能页提示
  `.block-utility, .site-main > section.block-utility { padding-block: calc(var(--section-pad) * 1.5); text-align: center; }`,
  `.block-utility .utility-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.75rem; margin-top: 1.5rem; }`,
  `.utility-search-results { text-align: start; }`,
  `.utility-search { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: end; max-width: 32rem; margin-top: 1rem; }`,
  `.utility-search label { flex-basis: 100%; font-weight: 600; }`,
  `.utility-search input { flex: 1 1 12rem; padding: 0.6rem 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }`,
  // 焦点可见
  `:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }`,
  // 主色底上的焦点框改用 on-primary，避免与背景同色看不见（WCAG 2.4.7）
  `.subscribe-band :focus-visible, .tone-info :focus-visible, .hero-full-bleed :focus-visible { outline-color: var(--color-on-primary); }`,
  ...ROUND2_STATIC_CSS,
  ...MOTION_STATIC_CSS,
  ...LOOK_CSS,
  // 位移、缩放类动效：默认静态，仅在用户未要求减少动效时启用
  `@media (prefers-reduced-motion: no-preference) {
  .card, .btn { transition-property: background-color, border-color, color, box-shadow, transform; transition-duration: var(--motion-hover); transition-timing-function: var(--motion-ease); }
  .card:hover { transform: translateY(-2px); }
  .btn:active { transform: scale(0.98); transition-duration: var(--motion-press); }
  .social-link:hover, .share-link:hover { transform: translateY(-1px); }
  @keyframes reveal-up { from { opacity: 0; transform: translateY(var(--motion-reveal-distance)); } to { opacity: 1; transform: none; } }
  .block-utility .container { animation: reveal-up var(--motion-slide) var(--motion-ease) both; }
  ${ROUND2_MOTION_CSS.join('\n  ')}
  ${MOTION_NO_PREF_CSS.join('\n  ')}
}`,
]

/**
 * A demo's headings follow its theme's scale, as the buyer pages do: h3, h2, h1 are one, two and three steps above the
 * text. A narrow page caps them (36, 30, 24 px on a phone), measured against the container, or the window where there is
 * none, so that a picture of the page in the editor is sized by the page it draws. Nothing for any other theme.
 */
function demoHeadingCss(theme: Theme): string[] {
  if (!isDemoTheme(theme)) return []
  const { baseSize, scale } = theme.tokens.font
  const sized = (size: string) => `font-size: calc(${size} * var(--block-font-scale, 1))`
  const step = (n: number, cap: number, share: number) => sized(`min(${Math.round(baseSize * scale ** n * 100) / 100}px, max(${cap}px, ${share}cqi))`)
  return [
    `h1 { ${step(3, 36, 7)}; }`,
    `h2 { ${step(2, 30, 6)}; }`,
    `h3 { ${step(1, 24, 5)}; }`,
    `h1, h2, h3 { overflow-wrap: break-word; }`,
    // the titles of the footer's columns are labels, not headlines
    `.site-footer h2 { font-size: 1.125em; }`,
    // these two looks set their card titles at 16 px, which is less than the text of most demos
    `:is(.product-grid-icon-list, .product-grid-sidebar) .card h3 { ${sized(`${baseSize}px`)}; }`,
  ]
}

export function buildThemeCss(theme: Theme, settings: SiteSettings, motionChosen = false): string {
  const { motion } = settings
  const moving = motionChosen ? [...BLOCK_CSS, `@media (prefers-reduced-motion: no-preference) {\n  ${MOTION_CHOSEN_CSS.join('\n  ')}\n}`] : BLOCK_CSS
  const rules = motion?.enabled === false ? [...BLOCK_CSS.filter((rule) => !isMotionRule(rule)), MOTION_OFF_CSS] : moving
  return [
    `:root {`,
    ...themeVariables(theme, settings.theme.overrides),
    ...motionVariables(motion),
    `}`,
    ...SHELL_CSS,
    ...rules,
    ...demoHeadingCss(theme),
  ].join('\n')
}

/**
 * The same stylesheet for the editor canvas, where `root` stands for the page: it takes the variables and the page's own
 * type and colours. Entry and loop animations are left out, because the canvas draws a block again on every keystroke.
 */
export function buildCanvasCss(theme: Theme, overrides: ThemeOverrides | undefined, root: string): string {
  const rules = [...SHELL_CSS, ...BLOCK_CSS].filter((rule) => !isMotionRule(rule))
  // the page of a demo is the container its headings are measured against, also in a picture laid out wider than the window
  const demo = isDemoTheme(theme) ? [...demoHeadingCss(theme), `${root} { container-type: inline-size; }`] : []
  return [`${root} {`, ...themeVariables(theme, overrides), `}`, ...rules.map((rule) => rule.replace(/^body \{/, `${root} {`)), ...demo].join('\n')
}

/** The chat section's look. On the site it comes with the chat window's own stylesheet, on the pages that have one. */
export const CHAT_LAUNCHER_CSS: readonly string[] = [
  '.block-chat-launcher .chat-launcher-card { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 1.5rem; box-shadow: var(--shadow-card); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }',
  '.block-chat-launcher .chat-launcher-copy { max-width: 40rem; }',
  '.block-chat-launcher .chat-launcher-copy p { margin: 0.35rem 0 0; color: var(--color-text-muted); }',
]

/** The canvas stylesheet with what a section brings in a stylesheet of its own: what the editor draws sections with */
export function buildEditorCss(theme: Theme, overrides: ThemeOverrides | undefined, root: string): string {
  return [buildCanvasCss(theme, overrides, root), ...CHAT_LAUNCHER_CSS].join('\n')
}
