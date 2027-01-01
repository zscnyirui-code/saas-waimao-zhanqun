// The stylesheet of the merchant's site: theme variables, page shell and every block. The published pages and the editor
// canvas are both set in it. The editor runs this in the browser: no node modules here.
import { applyOverrides, type SiteSettings, type Theme, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { isMotionRule, MOTION_NO_PREF_CSS, MOTION_OFF_CSS, MOTION_ROOT_TOKENS, MOTION_STATIC_CSS, motionVariables } from './motion-layer.ts'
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

export function buildThemeCss(theme: Theme, settings: SiteSettings): string {
  const { motion } = settings
  const rules = motion?.enabled === false ? [...BLOCK_CSS.filter((rule) => !isMotionRule(rule)), MOTION_OFF_CSS] : BLOCK_CSS
  return [`:root {`, ...themeVariables(theme, settings.theme.overrides), ...motionVariables(motion), `}`, ...SHELL_CSS, ...rules].join('\n')
}

/**
 * The same stylesheet for the editor canvas, where `root` stands for the page: it takes the variables and the page's own
 * type and colours. Entry and loop animations are left out, because the canvas draws a block again on every keystroke.
 */
export function buildCanvasCss(theme: Theme, overrides: ThemeOverrides | undefined, root: string): string {
  const rules = [...SHELL_CSS, ...BLOCK_CSS].filter((rule) => !isMotionRule(rule))
  return [`${root} {`, ...themeVariables(theme, overrides), `}`, ...rules.map((rule) => rule.replace(/^body \{/, `${root} {`))].join('\n')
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
