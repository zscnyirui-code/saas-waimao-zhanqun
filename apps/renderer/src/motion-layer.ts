// C1-MOTION 买家站动效层（Figma 127:254 Motion Spec 128:262 / Site Motion 128:254 / 8 动效预设 148:541）。
// 遵循 modern-web-guidance（motion / parallax-scroll-effects / dynamic-sibling-animations / animate-to-from-top-layer）：
//   - 所有位移、缩放、clip-path、scroll/view timeline 与 @view-transition 仅在 @media (prefers-reduced-motion: no-preference) 内生效
//   - 严禁全局 0.01ms 写法；减少动态效果时保持静态终态且不加载延迟动效脚本
//   - C7-08 两级预算：首屏交互脚本 <= 70 KB，首屏后延迟动效层 <= 120 KB，100% 自托管、零第三方脚本

import { DEFAULT_SITE_MOTION, type SiteMotion } from '@platform/sitespec'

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
  `  --motion-duration-dwell: 5000ms;`,
  `  --motion-reveal-travel: 20rem;`,
  `  --motion-reveal-scale: 1;`,
  `  --motion-zoom: 1.05;`,
  `  --motion-lift: 6px;`,
]

interface MotionTheme {
  /** milliseconds at normal speed */
  readonly hover: number
  readonly state: number
  readonly slide: number
  readonly reveal: number
  readonly count: number
  readonly page: number
  readonly step: number
  /** how long a picture of a carousel stands still */
  readonly dwell: number
  /** seconds a scrolling line takes for MARQUEE_REFERENCE_PX */
  readonly marquee: number
  /** rem the page scrolls while a section comes in */
  readonly travel: number
  /** px */
  readonly distance: number
  readonly parallax: number
  readonly lift: number
  readonly scale: number
  readonly zoom: number
  readonly ease: string
  readonly enter: string
}

/** Quiet is what the stylesheet says by itself (MOTION_ROOT_TOKENS), so a site that never chose is compiled without a line more. */
const MOTION_THEMES: Readonly<Record<SiteMotion['theme'], MotionTheme>> = Object.freeze({
  quiet: {
    hover: 120,
    state: 200,
    slide: 480,
    reveal: 600,
    count: 1200,
    page: 280,
    step: 60,
    dwell: 5000,
    marquee: 30,
    travel: 20,
    distance: 16,
    parallax: 40,
    lift: 6,
    scale: 1,
    zoom: 1.05,
    ease: 'cubic-bezier(0.2, 0, 0, 1)',
    enter: 'cubic-bezier(0, 0, 0, 1)',
  },
  lively: {
    hover: 160,
    state: 280,
    slide: 420,
    reveal: 520,
    count: 1000,
    page: 240,
    step: 90,
    dwell: 4000,
    marquee: 22,
    travel: 14,
    distance: 36,
    parallax: 56,
    lift: 10,
    scale: 0.94,
    zoom: 1.1,
    ease: 'cubic-bezier(0.34, 1.4, 0.64, 1)',
    enter: 'cubic-bezier(0.34, 1.4, 0.64, 1)',
  },
  premium: {
    hover: 320,
    state: 640,
    slide: 900,
    reveal: 1000,
    count: 2000,
    page: 420,
    step: 120,
    dwell: 7000,
    marquee: 42,
    travel: 26,
    distance: 48,
    parallax: 64,
    lift: 4,
    scale: 1,
    zoom: 1.07,
    ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
    enter: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
})
const SPEED_FACTOR: Readonly<Record<SiteMotion['speed'], number>> = Object.freeze({ slow: 1.5, normal: 1, fast: 0.65 })
/** A scrolling line keeps one pace however long it is: the theme's time is for this many pixels. */
export const MARQUEE_REFERENCE_PX = 1800

/** The theme's numbers at the chosen speed. Speed changes how long things take, never how far they go. */
export function motionValues(motion: SiteMotion = DEFAULT_SITE_MOTION): MotionTheme {
  const theme = MOTION_THEMES[motion.theme]
  const paced = (n: number) => Math.round(n * SPEED_FACTOR[motion.speed] * 10) / 10
  const paces = ['hover', 'state', 'slide', 'reveal', 'count', 'page', 'step', 'dwell', 'marquee', 'travel'] as const
  const set = { ...theme, ...Object.fromEntries(paces.map((key) => [key, paced(theme[key])])) }
  // a picture stays long enough to be looked at, however fast the rest is
  return { ...set, dwell: Math.max(set.dwell, 3000) }
}

/** The variables a site's own choice changes; none for the default, whose stylesheet stays as it is. */
export function motionVariables(motion: SiteMotion = DEFAULT_SITE_MOTION): string[] {
  if (motion.theme === DEFAULT_SITE_MOTION.theme && motion.speed === DEFAULT_SITE_MOTION.speed) return []
  const v = motionValues(motion)
  const values: Record<string, string> = {
    hover: `${v.hover}ms`,
    state: `${v.state}ms`,
    slide: `${v.slide}ms`,
    'reveal-distance': `${v.distance}px`,
    ease: v.ease,
    'duration-hover': `${v.hover}ms`,
    'duration-state': `${v.state}ms`,
    'duration-slide': `${v.slide}ms`,
    'duration-reveal': `${v.reveal}ms`,
    'duration-count': `${v.count}ms`,
    'duration-marquee': `${v.marquee}s`,
    'duration-page': `${v.page}ms`,
    'duration-dwell': `${v.dwell}ms`,
    'stagger-step': `${v.step}ms`,
    'parallax-distance': `${v.parallax}px`,
    'ease-standard': v.ease,
    'ease-enter': v.enter,
    'reveal-travel': `${v.travel}rem`,
    'reveal-scale': String(v.scale),
    zoom: String(v.zoom),
    lift: `${v.lift}px`,
  }
  return Object.entries(values).map(([name, value]) => `  --motion-${name}: ${value};`)
}

/** The rules that move something. Left out where nothing may move by itself: the editor canvas, and a site that switched animation off. */
export const isMotionRule = (rule: string): boolean => rule.startsWith('@media (prefers-reduced-motion: no-preference)')

/** What a site with animation switched off gets in their place: a scrolling line stands still, so its pause button goes. */
export const MOTION_OFF_CSS = `.marquee-controls { display: none; }`

/** 减少动态效果下的静态/纯色回退规则（绝不含 transform/translate/scale） */
export const MOTION_STATIC_CSS: readonly string[] = [
  `.motion-preset-fade-up, .motion-preset-stagger, .motion-preset-reveal-mask, .motion-preset-parallax, .motion-preset-page-transition { opacity: 1; }`,
  `.motion-preset-count-up, [data-motion-preset="count-up"] { font-variant-numeric: tabular-nums; }`,
  `.motion-preset-marquee .marquee-track, [data-motion-preset="marquee"] .marquee-track { display: flex; flex-wrap: wrap; gap: var(--marquee-gap, 1rem); }`,
  `.motion-live-status { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }`,
  `.motion-preset-hover-lift .card:hover, [data-motion-preset="hover-lift"] .card:hover { border-color: var(--color-primary); }`,
  // paper does not scroll, so nothing may wait for it
  `@media print { [data-motion-preset], [data-motion-preset] * { animation: none !important; } }`,
  `.announcement-viewport { --marquee-gap: 0px; flex: 1; min-inline-size: 0; overflow: hidden; }`,
  `.announcement-text { display: inline-flex; flex: none; align-items: center; gap: 1rem; padding-inline-end: 4rem; white-space: nowrap; }`,
  // as large as a finger needs, without making the bar higher
  `.announcement-toggle { display: block; min-block-size: 44px; min-inline-size: 44px; margin-block: -0.65rem; padding-inline: 0.5rem; border: 0; background: none; color: inherit; font: inherit; font-size: 0.8rem; text-decoration: underline; text-underline-offset: 0.2em; cursor: pointer; }`,
]

/** The movements themselves, for the stylesheet here and for the editor's player (motion-play.ts), so both show the same. */
export const MOTION_KEYFRAMES = Object.freeze({
  'motion-fade-up': [
    { opacity: '0', transform: 'translateY(var(--motion-reveal-distance)) scale(var(--motion-reveal-scale, 1))' },
    { opacity: '1', transform: 'none' },
  ],
  'motion-reveal-mask': [
    { clipPath: 'inset(0 0 100% 0)', opacity: '0.01' },
    { clipPath: 'inset(0 0 0 0)', opacity: '1' },
  ],
} as const)

function keyframesCss(name: keyof typeof MOTION_KEYFRAMES): string {
  const [from, to] = MOTION_KEYFRAMES[name].map((frame) =>
    Object.entries(frame)
      .map(([key, value]) => `${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value};`)
      .join(' '),
  )
  return `@keyframes ${name} { from { ${from} } to { ${to} } }`
}

/** Sections whose parts come in one after another; the others come in as a whole. */
const PARTED = ':is([data-motion-preset="stagger"], [data-motion-preset="hover-lift"], [data-motion-preset="count-up"], [data-motion-preset="parallax"])'
const ROW_CLASSES = [
  ...['.card-grid', '.grid-strip', '.stats-grid', '.cert-list', '.partner-logos-grid'],
  ...['.social-posts', '.pricing-tiers', '.case-list', '.gallery-grid', '.trade-shows-list'],
]
const ROWS = `:is(${ROW_CLASSES.join(', ')})`
/** The parts: the heading, and what stands in a row or grid. */
export const MOTION_PARTS = `:is(h2, ${ROWS} > *)`
/** The same parts as a plain list, for the players */
export const MOTION_PART_LIST = ['h2', ...ROW_CLASSES.map((row) => `${row} > *`)].join(', ')
/** The row that scrolls when a section is told to */
export const MOTION_ROW_LIST = ROW_CLASSES.join(', ')

/**
 * Added to the stylesheet of a site on which a section chose: that section is moved by the motion script, not by the rules
 * above. Nothing here hides anything, so without the script it stands still in full view.
 */
/** The page's first section comes in by the stylesheet, with the first paint: the script would come after it was seen. */
const FIRST = '[data-motion-first][data-motion-chosen]'
const LINE = '[data-motion-chosen][data-motion-preset="marquee"]'
/** A line that was told to move otherwise, or not at all, stands: of a section's own choice, or of a kind that runs by itself */
const STOPPED = ':is([data-motion-chosen], .block-announcement, .showcase-logo-marquee)[data-motion-preset]:not([data-motion-preset="marquee"])'
const COMES_IN = 'var(--motion-duration-reveal) var(--motion-ease-enter) backwards'
export const MOTION_CHOSEN_CSS: readonly string[] = [
  `[data-motion-chosen][data-motion-chosen]:not([data-motion-preset="marquee"]), [data-motion-chosen][data-motion-chosen] > *, [data-motion-chosen][data-motion-chosen] :is(h2, ${ROWS} > *, img) { animation: none; }`,
  `${FIRST}:is([data-motion-preset="fade-up"], [data-motion-preset="page-transition"]) { animation: motion-fade-up ${COMES_IN}; }`,
  `${FIRST}[data-motion-preset="reveal-mask"] { animation: motion-reveal-mask var(--motion-duration-reveal) ease-in-out backwards; }`,
  `${FIRST}:is([data-motion-preset="stagger"], [data-motion-preset="hover-lift"], [data-motion-preset="count-up"]) :is(h2, ${ROWS} > *) { animation: motion-fade-up ${COMES_IN}; animation-delay: calc(var(--motion-turn, 0) * var(--motion-stagger-step)); }`,
  `[data-motion-chosen][data-motion-preset="hover-lift"] .card:hover { transform: translateY(calc(var(--motion-lift) * -2)); }`,
  `${STOPPED} .marquee-controls { display: none; }`,
  `${STOPPED} .marquee-track { animation: none; flex-wrap: wrap; width: auto; }`,
  // A row that becomes a line has its shape, and the room for its button, before the script comes: nothing jumps then.
  // Without scripting there is no line, and the row is drawn as ever.
  `@media screen and (scripting: enabled) {
    ${LINE} ${ROWS} { display: flex !important; flex-wrap: nowrap !important; align-items: stretch; gap: 1.5rem; overflow-x: auto; scrollbar-width: none; margin-block: 0 3.5rem !important; }
    ${LINE} ${ROWS}:not(.container) { max-inline-size: none !important; }
    ${LINE} ${ROWS} > * { flex: none; min-inline-size: 12rem; max-inline-size: 18rem; }
  }`,
  `.motion-box, .motion-line { min-inline-size: 0; }`,
  `.motion-line { --marquee-gap: 1.5rem; overflow: hidden; }`,
  `${LINE} .motion-line > .marquee-track { display: flex !important; flex-wrap: nowrap !important; align-items: stretch; gap: var(--marquee-gap); overflow: visible; max-inline-size: none !important; margin: 0 !important; }`,
  `${LINE} .motion-line > .marquee-track.container { padding-inline: 0; }`,
  `.motion-line > .marquee-track > * { flex: none; min-inline-size: 12rem; max-inline-size: 18rem; }`,
  `.motion-box > .marquee-controls { position: static; display: flex; justify-content: flex-end; align-items: center; block-size: 3rem; margin: 0.5rem 0 0; padding-block: 0; }`,
  `.motion-box > .marquee-controls > button { margin: 0; }`,
  `[dir="rtl"] .motion-line > .marquee-track { animation-name: motion-marquee-loop-rtl; }`,
  `.motion-frame { display: block; overflow: hidden; overflow: clip; }`,
]

/** 仅放入 @media (prefers-reduced-motion: no-preference) 内的 8 预设动效规则 */
export const MOTION_NO_PREF_CSS: readonly string[] = [
  `@view-transition { navigation: auto; }`,
  `::view-transition-old(root), ::view-transition-new(root) { animation-duration: var(--motion-duration-page); animation-timing-function: var(--motion-ease-standard); }`,
  `.motion-preset-page-transition, [data-motion-preset="page-transition"] { view-transition-name: site-shared-media; }`,
  keyframesCss('motion-fade-up'),
  `@keyframes motion-marquee-loop { from { transform: translateX(0); } to { transform: translateX(calc(-50% - var(--marquee-gap, 1rem) / 2)); } }`,
  `@keyframes motion-parallax-y { from { transform: translateY(calc(var(--motion-parallax-distance) * -0.5)); } to { transform: translateY(calc(var(--motion-parallax-distance) * 0.5)); } }`,
  keyframesCss('motion-reveal-mask'),
  `@supports ((animation-timeline: view()) and (animation-range: entry)) {
    .motion-preset-fade-up, [data-motion-preset="fade-up"] { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) both; animation-timeline: view(); animation-range: entry 0% entry min(100%, var(--motion-reveal-travel)); }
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
  `.motion-preset-marquee .marquee-track, [data-motion-preset="marquee"] .marquee-track, [data-marquee-root][data-motion-user-play="true"] .marquee-track { flex-wrap: nowrap; width: max-content; animation: motion-marquee-loop var(--motion-duration-marquee) linear infinite; }`,
  // on the line only: with the pointer or focus still on the button, "Play" has to start it again
  `.motion-preset-marquee [data-marquee-root]:is(:hover, :focus-within, [data-marquee-paused="true"]) .marquee-track, [data-motion-preset="marquee"] [data-marquee-root]:is(:hover, :focus-within, [data-marquee-paused="true"]) .marquee-track { animation-play-state: paused; }`,
  `@supports ((animation-timeline: scroll()) and (animation-range: entry)) {
    .motion-preset-parallax img, [data-motion-preset="parallax"] img { animation: motion-parallax-y linear both; animation-timeline: scroll(); animation-range: entry 0% exit 100%; }
  }`,
  `.motion-preset-reveal-mask, [data-motion-preset="reveal-mask"] { animation: motion-reveal-mask var(--motion-duration-reveal) ease-in-out both; }`,
  `.motion-preset-hover-lift .card, [data-motion-preset="hover-lift"] .card { transition-property: background-color, border-color, color, box-shadow, transform; transition-duration: var(--motion-duration-hover); transition-timing-function: var(--motion-ease-standard); }`,
  `.motion-preset-hover-lift .card:hover, [data-motion-preset="hover-lift"] .card:hover { transform: translateY(-2px); box-shadow: var(--shadow-card); }`,
  // as wide as the page already: growing past its own size would let the page scroll sideways
  `[data-motion-preset="fade-up"] { --motion-reveal-scale: 1; }`,
  // The parts come in one after another. Their entrance keeps no hold on them once it is over (backwards, not both): it
  // would stop a card from rising under the pointer.
  `${PARTED} ${ROWS} > :nth-child(4n + 2) { --motion-turn: 1; }`,
  `${PARTED} ${ROWS} > :nth-child(4n + 3) { --motion-turn: 2; }`,
  `${PARTED} ${ROWS} > :nth-child(4n + 4) { --motion-turn: 3; }`,
  `@supports ((animation-timeline: view()) and (animation-range: entry)) {
    ${PARTED} ${MOTION_PARTS} { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) backwards; animation-timeline: view(); animation-range: entry calc(var(--motion-turn, 0) * 8%) entry min(100%, calc(var(--motion-turn, 0) * 8% + var(--motion-reveal-travel))); }
  }`,
  `${PARTED}[data-in-view="true"] ${MOTION_PARTS} { animation: motion-fade-up var(--motion-duration-reveal) var(--motion-ease-enter) backwards; animation-delay: calc(var(--motion-turn, 0) * var(--motion-stagger-step)); }`,
  // A card rises, and its picture grows inside its own frame
  `${PARTED} .card { transition-duration: var(--motion-duration-state); }`,
  `:is(${PARTED}, .block-catalog) .card:hover { transform: translateY(calc(var(--motion-lift) * -1)); }`,
  `.card :is(.card-img, .case-img, .social-cover) { clip-path: inset(0 round var(--picture-radius, 0px)); transition: transform var(--motion-duration-state) var(--motion-ease-standard), clip-path var(--motion-duration-state) var(--motion-ease-standard); }`,
  `.card:hover :is(.card-img, .case-img, .social-cover) { transform: scale(var(--motion-zoom)); clip-path: inset(calc((1 - 1 / var(--motion-zoom)) * 50%) round var(--picture-radius, 0px)); }`,
  `.case-img { --picture-radius: var(--radius-md); }`,
  `:is(.product-grid-large, .product-grid-icon-list, .product-grid-sidebar) .card-img { --picture-radius: var(--radius-sm); }`,
  // A carousel slides: the picture that leaves is drawn over its place until it is gone (data-leaving is set by the motion script)
  `.hero-carousel .carousel-track { position: relative; overflow: hidden; overflow: clip; }`,
  `.hero-carousel .carousel-slide[data-leaving="true"] { display: block; position: absolute; inset-block-start: 0; inset-inline: 0; }`,
  // A scrolling line is filled up by the motion script, so that it has no gap; without the script it stands still in one piece
  `.showcase-logo-marquee .marquee-viewport { scrollbar-width: none; }`,
  `@keyframes motion-marquee-loop-rtl { from { transform: translateX(0); } to { transform: translateX(calc(50% + var(--marquee-gap, 1rem) / 2)); } }`,
  `[dir="rtl"] :is(.block-announcement, .showcase-logo-marquee) [data-marquee-root] .marquee-track { animation-name: motion-marquee-loop-rtl; }`,
  // reached with the keyboard, a link stands where it is in the text, so that it can be seen
  `[data-motion-preset="marquee"] [data-marquee-root] .marquee-track[data-still="true"] { animation: none; }`,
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
    case 'SocialFeed':
    case 'TradeShows':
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
    case 'Announcement':
      return 'marquee'
    case 'Showcase':
      return variant === 'logo-marquee' ? 'marquee' : 'fade-up'
    // these move with what is inside them
    case 'Section':
    case 'Columns':
    case 'Grid':
    // the first thing a buyer looks for stands still, and so does what has nothing to show or moves by itself
    case 'Header':
    case 'Spacer':
    case 'Divider':
    case 'CookieNotice':
    case 'UtilityMessage':
      return null
    default:
      return 'fade-up'
  }
}

export type ChosenMotion = MotionPresetId | 'none'

/** Sections that have no motion to choose */
const NEVER_MOVES: ReadonlySet<string> = new Set(['Header', 'Spacer', 'Divider', 'CookieNotice', 'UtilityMessage'])
/** Sections that hold other sections */
export const MOTION_CONTAINERS: ReadonlySet<string> = new Set(['Section', 'Columns', 'Grid'])
/** The list a section draws in a row or grid; null where that list comes from the shop's records */
const ROW_OF: Readonly<Record<string, string | null>> = Object.freeze({
  FeatureStrip: 'items',
  CertificateWall: null,
  CustomerLogos: 'items',
  Testimonials: 'items',
  TeamGrid: 'members',
  SocialFeed: 'posts',
  TradeShows: 'events',
  ProductGrid: null,
  CategoryGrid: 'items',
  RelatedProducts: 'productIds',
  CaseStudies: 'items',
  Pricing: null,
  FactoryStats: 'items',
  FactoryGallery: 'items',
  ProductGallery: 'images',
  ArticleList: 'items',
})
const WITH_CARDS: ReadonlySet<string> = new Set([
  ...['ProductGrid', 'CategoryGrid', 'RelatedProducts', 'CaseStudies', 'Pricing'],
  ...['Testimonials', 'TeamGrid', 'TradeShows', 'SocialFeed', 'ArticleList'],
])
const SCROLLING_ROWS: ReadonlySet<string> = new Set(['CustomerLogos', 'CertificateWall', 'FeatureStrip'])

const listed = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

function hasPicture(type: string, look: string | undefined, props: Record<string, unknown>): boolean {
  switch (type) {
    case 'Hero': {
      const kind = (props.media as { kind?: unknown } | undefined)?.kind
      return kind === 'image' || kind === 'carousel'
    }
    case 'PageHeader':
      return look === 'image' && Boolean(props.image)
    case 'Image':
      return Boolean(props.image)
    case 'ProductGallery':
      return props.examples === true || listed(props.images).length > 0
    case 'FactoryGallery':
      return props.examples === true || listed(props.items).length > 0
    default:
      return false
  }
}

/** A figure above zero, or a confirmed fact that will be one */
const hasFigure = (props: Record<string, unknown>): boolean =>
  listed(props.items).some((item) => {
    const value = (item as { value?: unknown } | null)?.value
    return typeof value === 'string' ? /[1-9]/.test(value) : Boolean(value && typeof value === 'object' && '$fact' in value)
  })

/** Whether a section of this kind has a motion to choose at all */
export const canChooseMotion = (type: string): boolean => !NEVER_MOVES.has(type)

/** The motions that would show something on this section, by its stored props; `none` is always possible and not listed. */
export function offeredMotions(type: string, look: string | undefined, props: Record<string, unknown>): readonly MotionPresetId[] {
  if (NEVER_MOVES.has(type)) return []
  // a bar that is always in the window never arrives: only the change of pages shows anything on it
  if (type === 'Purchase' && look === 'sticky-bar') return ['page-transition']
  // What a section holds moves by itself: a motion of the box around it would play on top, so it can only stand still.
  if (MOTION_CONTAINERS.has(type)) return []
  const list = Object.hasOwn(ROW_OF, type) ? ROW_OF[type] : undefined
  const row = list === null ? props.limit !== 1 : list !== undefined && (props.examples === true || listed(props[list]).length >= 2)
  const ownLine = motionPresetForBlock(type, look) === 'marquee'
  const can: Record<MotionPresetId, boolean> = {
    'fade-up': true,
    stagger: row,
    'count-up': type === 'FactoryStats' && hasFigure(props),
    marquee: ownLine || (row && SCROLLING_ROWS.has(type)),
    parallax: hasPicture(type, look, props),
    'reveal-mask': true,
    'page-transition': true,
    'hover-lift': WITH_CARDS.has(type) && (list === null || props.examples === true || listed(props[list ?? '']).length > 0),
  }
  return MOTION_PRESETS.map((preset) => preset.id).filter((id) => can[id])
}

/** What one page has said so far about motion; the compiler reads `chosen` afterwards. */
export interface MotionPageState {
  /** The published page: a section that chose its motion is told apart, for the motion script to play it */
  mark?: boolean
  chosen?: boolean
  /** A section has been drawn: no later one is the first of the page */
  begun?: boolean
  carried?: boolean
  still?: boolean
}

/** The motion a section has on the page, and whether it is one the merchant chose. */
export function resolveBlockMotion(
  type: string,
  look: string | undefined,
  props: Record<string, unknown>,
  page: MotionPageState,
): { preset: ChosenMotion | null; chosen: boolean } {
  const own = motionPresetForBlock(type, look)
  const wanted = props._motion as ChosenMotion | undefined
  if (wanted === 'none' && !NEVER_MOVES.has(type)) return { preset: 'none', chosen: false }
  // inside a section that was told to stand still, only a choice of its own moves
  if (wanted === undefined || wanted === 'none') return { preset: page.still && own ? 'none' : own, chosen: false }
  if (!offeredMotions(type, look, props).includes(wanted)) return { preset: page.still && own ? 'none' : own, chosen: false }
  // one section of a page carries the change of pages: two of the same name would cancel it
  if (wanted === 'page-transition') {
    if (page.carried) return { preset: own, chosen: false }
    page.carried = true
  }
  return { preset: wanted, chosen: true }
}

/** One picture of a movement. The compiler of a package without the browser types reads this file too. */
type MotionFrame = Record<string, string>

/** One movement of a chosen motion: what moves (the section, its parts, its cards), how, and how long after the one before. */
export interface MotionStep {
  readonly of: 'root' | 'parts' | 'cards'
  readonly frames: MotionFrame[]
  readonly duration: number
  readonly delay: number
  readonly step: number
  readonly easing: string
  readonly rise?: boolean
}

/** As many turns as parts take one after another; the ones after them come with the last */
export const MOTION_TURNS = 8

/** Which turn a part takes. A card that rises after coming in waits for its own arrival, which the heading put one later. */
export const motionTurn = (index: number, rise?: boolean): number => Math.min(index + (rise ? 1 : 0), MOTION_TURNS - 1)

/** How far a picture travels each way, as a share of its height; it is drawn larger by twice that, so no edge shows */
export const parallaxShare = (motion: SiteMotion): number => Math.min(0.095, Math.max(0.06, motionValues(motion).parallax / 400))

/** The movements of a chosen motion, the same in the editor and on the published page. Marquee and parallax have their own. */
export function chosenMotionSteps(preset: MotionPresetId, motion: SiteMotion = DEFAULT_SITE_MOTION): MotionStep[] {
  const v = motionValues(motion)
  const far = Math.max(v.distance * 2, 32)
  // a long section is there soon: parts come in briskly, and eight turns at most, the last of them early enough
  const quick = Math.min(v.reveal, 900)
  const apart = Math.min(Math.max(v.step * 2, 120), Math.floor(Math.min(850, 1600 - quick) / (MOTION_TURNS - 1)))
  const seen = { opacity: '1', transform: 'none' }
  const rising = [{ opacity: '0', transform: `translateY(${far}px)` }, seen]
  const move = (of: MotionStep['of'], frames: MotionFrame[], step = 0, duration = v.reveal): MotionStep => ({
    ...{ of, frames, duration, delay: 0, step, easing: v.enter },
  })
  switch (preset) {
    case 'stagger':
    case 'count-up':
      return [move('parts', rising, apart, quick)]
    case 'hover-lift':
      return [
        move('parts', rising, apart, quick),
        {
          ...{ of: 'cards', frames: [{ transform: 'none' }, { transform: `translateY(${-v.lift * 2}px)` }], rise: true },
          // a short bob, each card as soon as it has arrived, so that the whole wave is over soon
          ...{ duration: 250, delay: quick, step: apart, easing: v.ease },
        },
      ]
    case 'reveal-mask':
      return [
        move(
          'root',
          MOTION_KEYFRAMES['motion-reveal-mask'].map((frame) => ({ ...frame })),
          0,
          Math.min(1500, Math.max(v.reveal * 1.5, 800)),
        ),
      ]
    case 'page-transition':
      // no overshoot: growing past its own size would let the page scroll sideways
      return [{ ...move('root', [{ opacity: '0', transform: 'scale(0.94)' }, seen]), easing: 'cubic-bezier(0.2, 0, 0, 1)' }]
    case 'fade-up':
      return [move('root', rising)]
    default:
      return []
  }
}

/** 将 data-motion-preset 注入区块根标签（id 与 class 原样保留） */
export function annotateBlockMotionHtml(html: string, preset: ChosenMotion | null, chosen = false, first = false): string {
  if (!preset || !html.startsWith('<')) return html
  const closeIdx = html.indexOf('>')
  if (closeIdx < 0 || html.slice(0, closeIdx).includes('data-motion-preset=')) return html
  return `${html.slice(0, closeIdx)} data-motion-preset="${preset}"${chosen ? ' data-motion-chosen' : ''}${chosen && first ? ' data-motion-first' : ''}${html.slice(closeIdx)}`
}

/** 轮播/跑马灯暂停播放控制的三语文案（en / zh-CN / zh-TW） */
export const MOTION_CONTROL_COPY = Object.freeze({
  en: {
    pause: 'Pause',
    play: 'Play',
    pauseLabel: 'Pause auto-scrolling',
    playLabel: 'Play auto-scrolling',
    pausedMsg: 'Auto-scrolling paused',
    playingMsg: 'Auto-scrolling playing',
  },
  'zh-CN': {
    pause: '暂停',
    play: '播放',
    pauseLabel: '暂停自动轮播',
    playLabel: '恢复自动轮播',
    pausedMsg: '已暂停自动轮播',
    playingMsg: '已恢复自动轮播',
  },
  'zh-TW': {
    pause: '暫停',
    play: '播放',
    pauseLabel: '暫停自動輪播',
    playLabel: '恢復自動輪播',
    pausedMsg: '已暫停自動輪播',
    playingMsg: '已恢復自動輪播',
  },
})

/** What one figure does: from zero up to what it says, once */
function countFigure(chosen: boolean): string[] {
  return [
    '            if (dd.getAttribute("data-counted") === "true") return;',
    '            dd.setAttribute("data-counted", "true");',
    '            var raw = (dd.textContent || "").trim();',
    '            var m = /^([^0-9-]*)([0-9][0-9,.]*)(.*)$/.exec(raw);',
    '            if (!m) return;',
    '            var numStr = m[2].replace(/,/g, "");',
    '            var target = Number(numStr);',
    '            if (!Number.isFinite(target) || target <= 0) return;',
    '            var decimals = numStr.indexOf(".") >= 0 ? numStr.split(".")[1].length : 0;',
    '            var start = performance.now();',
    '            var dur = pace("count", 1200);',
    '            function step(now) {',
    chosen ? '              var p = calm ? 1 : Math.min(1, (now - start) / dur);' : '              var p = Math.min(1, (now - start) / dur);',
    '              var eased = 1 - Math.pow(1 - p, 3);',
    '              var cur = target * eased;',
    '              dd.textContent = p >= 1 ? raw : m[1] + cur.toFixed(decimals) + m[3];',
    '              if (p < 1) requestAnimationFrame(step);',
    '            }',
    '            requestAnimationFrame(step);',
  ]
}

/**
 * The part of the motion script for sections that chose their motion: each plays once, when it comes into view, and stays.
 * Nothing is hidden before that; what a movement hides it hides only while it runs.
 */
function chosenPlayer(motion: SiteMotion): string[] {
  const steps = Object.fromEntries(
    (['fade-up', 'stagger', 'count-up', 'reveal-mask', 'page-transition', 'hover-lift'] as const).map((id) => [id, chosenMotionSteps(id, motion)]),
  )
  const share = parallaxShare(motion)
  return [
    // what the buyer has in front of them when the script arrives has been seen: it is not taken away to come in again
    '  function seenAlready(entry) {',
    '    var box = entry.boundingClientRect;',
    '    return entry.isIntersecting || (box.top < innerHeight && box.bottom > 0);',
    '  }',
    // less motion asked for while the page is open
    '  var calm = false;',
    '  function countUp(dd) {',
    ...countFigure(true),
    '  }',
    '  if (!reducedMotion && "IntersectionObserver" in window && typeof Element.prototype.animate === "function") (function () {',
    `    var STEPS = ${JSON.stringify(steps)};`,
    '    var running = [];',
    // what of a section can be seen: words, pictures and fields, not the empty room around them
    '    function content(sec) {',
    '      return Array.prototype.filter.call(sec.querySelectorAll("*"), function (node) {',
    '        if (node.closest("script, style, template, dialog, [hidden], [popover], details:not([open]) > :not(summary)")) return false;',
    '        if (node.matches("img, svg, video, canvas, iframe, input, select, textarea, button")) return true;',
    '        return Array.prototype.some.call(node.childNodes, function (child) { return child.nodeType === 3 && /\\S/.test(child.nodeValue); });',
    '      });',
    '    }',
    '    function sized(el) {',
    '      var box = el.getBoundingClientRect();',
    '      return box.width > 0 && box.height > 0;',
    '    }',
    '    function inView(el, end) {',
    '      var box = el.getBoundingClientRect();',
    '      return sized(el) && box.top < end && box.bottom > 0;',
    '    }',
    // `parts`: those of the section that come in now; null where the section comes in as a whole
    '    function play(sec, parts) {',
    '      var preset = sec.getAttribute("data-motion-preset");',
    '      (STEPS[preset] || []).forEach(function (step) {',
    '        var list = step.of === "root" ? [sec] : parts || [sec];',
    '        if (step.of === "cards") list = list.reduce(function (cards, part) {',
    '          return cards.concat(part.matches(".card") ? [part] : Array.prototype.slice.call(part.querySelectorAll(".card")));',
    '        }, []);',
    '        list.forEach(function (el, i) {',
    `          var turn = Math.min(i + (step.rise ? 1 : 0), ${MOTION_TURNS - 1});`,
    '          var timing = { duration: step.duration, delay: step.delay + turn * step.step, easing: step.easing, fill: "backwards" };',
    '          if (step.rise) { timing.iterations = 2; timing.direction = "alternate"; timing.fill = "none"; }',
    '          running.push(el.animate(step.frames, timing));',
    '        });',
    '      });',
    '      if (preset === "count-up") (parts || [sec]).forEach(function (part) {',
    '        (part.matches("dd") ? [part] : part.querySelectorAll("dd")).forEach(countUp);',
    '      });',
    '    }',
    // what is watched for a section: itself, and what of it has still to come in
    '    var watched = new Map();',
    '    var opened = false;',
    '    function drop(state, el) {',
    '      seen.unobserve(el);',
    '      watched.delete(el);',
    '      if (el !== state.sec) state.left.splice(state.left.indexOf(el), 1);',
    '    }',
    '    function done(state) {',
    '      state.left.slice().forEach(function (el) { drop(state, el); });',
    '      drop(state, state.sec);',
    '    }',
    '    var seen = new IntersectionObserver(function (entries) {',
    '      var first = !opened;',
    '      opened = true;',
    '      var told = new Map();',
    '      entries.forEach(function (entry) {',
    '        var state = watched.get(entry.target);',
    '        if (!state) return;',
    '        if (!told.has(state)) told.set(state, { sec: null, hits: [] });',
    '        if (entry.target === state.sec) told.get(state).sec = entry;',
    '        else if (entry.isIntersecting) told.get(state).hits.push(entry.target);',
    '      });',
    '      told.forEach(function (now, state) {',
    '        var end = first ? innerHeight : innerHeight * 0.95;',
    '        var reached = Boolean(now.sec) && (first ? seenAlready(now.sec) : now.sec.isIntersecting);',
    // A section that comes in as a whole and was not in the window starts at its edge: its own background must not be seen
    // and then taken away. Only one that was in the window already waits for what it holds.
    '        if (first && !state.parted && !reached) state.left.slice().forEach(function (el) { drop(state, el); });',
    // where nothing in it has a size of its own, the section itself is all there is to go by
    '        var measured = state.left.some(sized);',
    '        var due = state.left.filter(function (el) {',
    '          if (!first && now.hits.indexOf(el) >= 0) return true;',
    '          return measured ? reached && inView(el, end) : reached;',
    '        });',
    '        var whole = !state.parted && (due.length > 0 || (!measured && reached));',
    // the first call tells what is on screen already: that has been read, so it is let be
    '        if (state.parted) {',
    '          due.forEach(function (el) { drop(state, el); });',
    '          if (!state.left.length) done(state);',
    '          if (!first && due.length) play(state.sec, due);',
    '        } else if (whole) {',
    '          done(state);',
    '          if (!first) play(state.sec, null);',
    '        }',
    '      });',
    '    }, { rootMargin: "0px 0px -5% 0px" });',
    '    function watch(sec) {',
    `      var parts = /^(stagger|hover-lift|count-up)$/.test(sec.getAttribute("data-motion-preset")) ? Array.prototype.slice.call(sec.querySelectorAll(${JSON.stringify(MOTION_PART_LIST)})) : [];`,
    '      var state = { sec: sec, parted: parts.length > 0, left: parts.length ? parts : content(sec) };',
    '      [sec].concat(state.left).forEach(function (el) {',
    '        watched.set(el, state);',
    '        seen.observe(el);',
    '      });',
    '    }',
    '    var pictures = [];',
    '    var lines = [];',
    '    document.querySelectorAll("[data-motion-chosen]").forEach(function (sec) {',
    '      var preset = sec.getAttribute("data-motion-preset");',
    '      if (preset === "parallax") {',
    '        sec.querySelectorAll("img").forEach(function (img) {',
    '          var whole = img.parentElement.tagName === "PICTURE" ? img.parentElement : img;',
    '          var frame = whole.parentElement;',
    // a frame of its own where something stands beside the picture, so that it cannot move over it
    '          if (frame.children.length > 1) {',
    '            frame = document.createElement("span");',
    '            frame.className = "motion-frame";',
    '            whole.parentNode.insertBefore(frame, whole);',
    '            frame.appendChild(whole);',
    '          } else frame.style.overflow = "clip";',
    '          pictures.push({ img: img, frame: frame });',
    '        });',
    '      } else if (preset === "marquee") {',
    `        var row = sec.querySelector("[data-marquee-root]") ? null : sec.querySelector(${JSON.stringify(MOTION_ROW_LIST)});`,
    '        if (!row || sec.matches(".block-announcement")) return;',
    // the box takes the place of the row in the page; the line in it is what pauses under the pointer, so the button is beside it
    '        var box = document.createElement("div");',
    '        box.className = row.classList.contains("container") ? "motion-box container" : "motion-box";',
    '        var line = document.createElement("div");',
    '        line.className = "motion-line";',
    '        line.setAttribute("data-marquee-root", "true");',
    '        row.parentNode.insertBefore(box, row);',
    '        box.appendChild(line);',
    '        line.appendChild(row);',
    '        row.classList.add("marquee-track");',
    '        var controls = document.createElement("div");',
    '        controls.className = "marquee-controls";',
    '        box.appendChild(controls);',
    '        var button = document.createElement("button");',
    '        button.type = "button";',
    '        button.className = "btn btn-secondary marquee-toggle";',
    '        button.setAttribute("data-marquee-toggle", "true");',
    '        controls.appendChild(button);',
    '        lines.push({ sec: sec, box: box, row: row });',
    // the first section of the page has come in already, by the stylesheet
    '      } else if (!sec.hasAttribute("data-motion-first")) watch(sec);',
    '    });',
    // a picture drifts inside its frame as the page goes by, grown by as much as it travels so that no edge shows
    '    var waiting = false;',
    '    function drift() {',
    '      waiting = false;',
    '      if (calm) return;',
    '      pictures.forEach(function (picture) {',
    '        var box = picture.frame.getBoundingClientRect();',
    '        var height = picture.img.offsetHeight;',
    '        if (!height || box.bottom < 0 || box.top > innerHeight) return;',
    '        var at = Math.min(1, Math.max(0, (innerHeight - box.top) / (innerHeight + box.height)));',
    `        picture.img.style.translate = "0 " + ((at - 0.5) * 2 * ${share} * height).toFixed(1) + "px";`,
    `        picture.img.style.scale = "${(1 + 2 * share).toFixed(3)}";`,
    '      });',
    '    }',
    '    if (pictures.length) {',
    '      var later = function () { if (!waiting) { waiting = true; requestAnimationFrame(drift); } };',
    '      addEventListener("scroll", later, { passive: true });',
    '      addEventListener("resize", later);',
    '      drift();',
    '    }',
    // paper does not scroll, so nothing may wait for it
    '    function finish() { running.splice(0).forEach(function (a) { a.cancel(); }); }',
    '    addEventListener("beforeprint", finish);',
    // For good, until the page is loaded again: everything ends where it belongs, and nothing starts after it
    '    function rest() {',
    '      if (calm) return;',
    '      calm = true;',
    '      seen.disconnect();',
    '      if (countIo) countIo.disconnect();',
    '      finish();',
    // or it would start again when more motion is allowed
    '      document.querySelectorAll("[data-motion-first]").forEach(function (sec) { sec.removeAttribute("data-motion-first"); });',
    '      pictures.forEach(function (picture) { picture.img.style.translate = ""; picture.img.style.scale = ""; });',
    '      document.querySelectorAll("[data-copy]").forEach(function (node) { node.remove(); });',
    '      lines.forEach(function (line) {',
    '        line.box.parentNode.insertBefore(line.row, line.box);',
    '        line.box.remove();',
    '        line.row.classList.remove("marquee-track");',
    '        line.row.style.animationDuration = "";',
    '        line.sec.removeAttribute("data-motion-chosen");',
    '      });',
    '    }',
    '    var less = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");',
    '    var heard = function (event) { if (event.matches) rest(); };',
    '    if (less && less.addEventListener) less.addEventListener("change", heard);',
    '    else if (less && less.addListener) less.addListener(heard);',
    '  })();',
  ]
}

/** 首屏后延迟加载的自托管动效脚本（<= 120 KB，零第三方 URL；prefers-reduced-motion: reduce 时禁用自动动效，轮播/跑马灯默认静止并支持手动恢复） */
export function buildDeferredMotionJs(chosen?: SiteMotion): string {
  const copyJson = JSON.stringify(MOTION_CONTROL_COPY)
  return [
    '(function () {',
    '  "use strict";',
    '  if (typeof window === "undefined") return;',
    '  var reducedMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);',
    `  var COPY_MAP = ${copyJson};`,
    '  function resolveCopy() {',
    '    var lang = (document.documentElement && document.documentElement.lang) || "en";',
    '    if (/^zh-(tw|hk|mo|hant)/i.test(lang)) return COPY_MAP["zh-TW"];',
    '    if (/^zh/i.test(lang)) return COPY_MAP["zh-CN"];',
    '    return COPY_MAP.en;',
    '  }',
    '  var copy = resolveCopy();',
    ...(chosen ? chosenPlayer(chosen) : []),
    '  function ensureLiveStatus(container) {',
    '    var existing = container.querySelector("[data-motion-status]");',
    '    if (existing) return existing;',
    '    var node = document.createElement("span");',
    '    node.className = "motion-live-status";',
    '    node.setAttribute("data-motion-status", "true");',
    '    node.setAttribute("aria-live", "polite");',
    '    node.setAttribute("aria-atomic", "true");',
    '    container.appendChild(node);',
    '    return node;',
    '  }',
    // the site's motion theme sets the paces as variables of the stylesheet
    '  function pace(name, fallback) {',
    '    var raw = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement).getPropertyValue("--motion-duration-" + name) : "";',
    '    var m = /^\\s*([0-9.]+)(ms|s)\\s*$/.exec(raw || "");',
    '    return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : fallback;',
    '  }',
    // A line of a few names or words is repeated until it fills its place twice, so that it scrolls without a gap. The copies
    // can be clicked like the first, but the keyboard and a screen reader meet the line once.
    '  function fillTrack(view, track) {',
    '    track.querySelectorAll("[data-copy]").forEach(function (node) { node.remove(); });',
    '    var width = track.scrollWidth;',
    '    if (!width || !view.clientWidth) return;',
    '    var own = Array.prototype.slice.call(track.children);',
    '    var half = Math.ceil(view.clientWidth / width);',
    '    for (var i = 1; i < half * 2; i++) {',
    '      own.forEach(function (node) {',
    '        var copy = node.cloneNode(true);',
    '        copy.setAttribute("data-copy", "true");',
    '        copy.setAttribute("aria-hidden", "true");',
    '        copy.querySelectorAll("a, button").forEach(function (link) { link.setAttribute("tabindex", "-1"); });',
    '        track.appendChild(copy);',
    '      });',
    '    }',
    `    track.style.animationDuration = Math.round((pace("marquee", 30000) * half * width) / ${MARQUEE_REFERENCE_PX}) + "ms";`,
    '  }',
    '  function runTrack(view, track) {',
    '    var filledFor = view.clientWidth;',
    '    fillTrack(view, track);',
    '    if (typeof ResizeObserver === "function") new ResizeObserver(function () {',
    '      if (view.clientWidth === filledFor) return;',
    '      filledFor = view.clientWidth;',
    '      fillTrack(view, track);',
    '    }).observe(view);',
    '    view.addEventListener("focusin", function (event) {',
    '      if (!event.target.matches(":focus-visible")) return;',
    '      track.setAttribute("data-still", "true");',
    '      if (event.target.scrollIntoView) event.target.scrollIntoView({ block: "nearest", inline: "nearest" });',
    '    });',
    '    view.addEventListener("focusout", function () {',
    '      track.removeAttribute("data-still");',
    '      view.scrollLeft = 0;',
    '    });',
    '  }',
    '  if (!reducedMotion) {',
    '    var supportsViewTimeline = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("(animation-timeline: view()) and (animation-range: entry)");',
    '    if ("IntersectionObserver" in window) {',
    '      if (!supportsViewTimeline) {',
    // the first call tells what is on screen already: that has been read, so it does not come in again
    '        var opened = false;',
    '        var revealIo = new IntersectionObserver(function (entries) {',
    '          entries.forEach(function (entry) {',
    '            if (!entry.isIntersecting) return;',
    '            if (opened) entry.target.setAttribute("data-in-view", "true");',
    '            revealIo.unobserve(entry.target);',
    '          });',
    '          opened = true;',
    '        });',
    '        document.querySelectorAll("[data-motion-preset]").forEach(function (el) { revealIo.observe(el); });',
    '      }',
    '      var countIo = new IntersectionObserver(function (entries) {',
    '        entries.forEach(function (entry) {',
    '          if (!entry.isIntersecting) return;',
    '          var el = entry.target;',
    '          countIo.unobserve(el);',
    ...(chosen
      ? ['          el.querySelectorAll("dd").forEach(countUp);']
      : ['          el.querySelectorAll("dd").forEach(function (dd) {', ...countFigure(false), '          });']),
    '        });',
    '      }, { threshold: 0.25 });',
    // a section that chose counts when its figures come in, by the player above
    chosen
      ? '      document.querySelectorAll("[data-motion-preset=\\"count-up\\"]:not([data-motion-chosen])").forEach(function (el) { countIo.observe(el); });'
      : '      document.querySelectorAll("[data-motion-preset=\\"count-up\\"]").forEach(function (el) { countIo.observe(el); });',
    '    }',
    '  }',
    '  document.querySelectorAll("[data-carousel]").forEach(function (root) {',
    '    if (root.getAttribute("data-carousel-motion-bound") === "true") return;',
    '    var nextBtn = root.querySelector(".carousel-next");',
    '    if (!nextBtn) return;',
    '    root.setAttribute("data-carousel-motion-bound", "true");',
    '    var controls = root.querySelector(".carousel-controls");',
    '    if (!controls) {',
    '      controls = document.createElement("div");',
    '      controls.className = "carousel-controls";',
    '      root.appendChild(controls);',
    '    }',
    '    var toggleBtn = root.querySelector("[data-carousel-toggle]");',
    '    if (!toggleBtn) {',
    '      toggleBtn = document.createElement("button");',
    '      toggleBtn.type = "button";',
    '      toggleBtn.className = "carousel-toggle";',
    '      toggleBtn.setAttribute("data-carousel-toggle", "true");',
    '      controls.appendChild(toggleBtn);',
    '    }',
    '    var liveStatus = ensureLiveStatus(root);',
    '    var userPaused = reducedMotion;',
    '    var hoverOrFocusPaused = false;',
    '    function syncCarousel(announce) {',
    '      root.setAttribute("data-carousel-paused", userPaused ? "true" : "false");',
    '      if (!userPaused) root.setAttribute("data-motion-user-play", "true");',
    '      else root.removeAttribute("data-motion-user-play");',
    '      toggleBtn.setAttribute("aria-pressed", userPaused ? "true" : "false");',
    '      toggleBtn.setAttribute("aria-label", userPaused ? copy.playLabel : copy.pauseLabel);',
    '      toggleBtn.textContent = userPaused ? copy.play : copy.pause;',
    '      if (announce) liveStatus.textContent = userPaused ? copy.pausedMsg : copy.playingMsg;',
    '    }',
    '    syncCarousel(false);',
    '    toggleBtn.addEventListener("click", function () {',
    '      userPaused = !userPaused;',
    '      syncCarousel(true);',
    '    });',
    '    root.addEventListener("mouseenter", function () { hoverOrFocusPaused = true; });',
    '    root.addEventListener("mouseleave", function () { hoverOrFocusPaused = false; });',
    '    root.addEventListener("focusin", function () { hoverOrFocusPaused = true; });',
    '    root.addEventListener("focusout", function () { hoverOrFocusPaused = false; });',
    '    setInterval(function () { if (!userPaused && !hoverOrFocusPaused && !document.hidden) nextBtn.click(); }, pace("dwell", 3000));',
    // The site script has shown the next picture by the time the click gets here: slide it in, and the one before out
    '    var shown = root.querySelector(".carousel-slide.is-active");',
    '    root.addEventListener("click", function (event) {',
    '      var next = root.querySelector(".carousel-slide.is-active");',
    '      if (!next || next === shown) return;',
    '      var before = shown;',
    '      shown = next;',
    '      if (reducedMotion || !before || typeof next.animate !== "function") return;',
    '      var back = Boolean(event.target.closest && event.target.closest(".carousel-prev"));',
    '      var from = back !== (document.documentElement.dir === "rtl") ? -100 : 100;',
    '      var timing = { duration: pace("slide", 480), easing: "cubic-bezier(0.2, 0, 0, 1)" };',
    '      next.removeAttribute("data-leaving");',
    '      before.setAttribute("data-leaving", "true");',
    '      next.animate([{ transform: "translateX(" + from + "%)" }, { transform: "none" }], timing);',
    '      before.animate([{ transform: "none" }, { transform: "translateX(" + -from + "%)" }], timing).onfinish = function () { before.removeAttribute("data-leaving"); };',
    '    });',
    '  });',
    // An announcement is one line of text in the page; here it gets the scrolling line and the pause button that goes with it
    chosen
      ? `  if (!reducedMotion) document.querySelectorAll('.block-announcement[data-motion-preset="marquee"]').forEach(function (sec) {`
      : '  if (!reducedMotion) document.querySelectorAll(".block-announcement[data-motion-preset]").forEach(function (sec) {',
    '    var inner = sec.querySelector(".announcement-inner");',
    '    if (!inner || !inner.firstElementChild || sec.querySelector("[data-marquee-root]")) return;',
    // the page below must not jump when a text of two lines becomes one line
    '    if (inner.offsetHeight) inner.style.minBlockSize = inner.offsetHeight + "px";',
    '    var view = document.createElement("div");',
    '    view.className = "announcement-viewport";',
    '    view.setAttribute("data-marquee-root", "true");',
    '    var track = document.createElement("div");',
    '    track.className = "marquee-track";',
    '    var text = document.createElement("div");',
    '    text.className = "announcement-text";',
    '    var focused = inner.contains(document.activeElement) ? document.activeElement : null;',
    '    while (inner.firstChild) text.appendChild(inner.firstChild);',
    '    track.appendChild(text);',
    '    view.appendChild(track);',
    '    inner.appendChild(view);',
    '    var controls = document.createElement("div");',
    '    controls.className = "marquee-controls";',
    '    var toggle = document.createElement("button");',
    '    toggle.type = "button";',
    '    toggle.className = "announcement-toggle";',
    '    toggle.setAttribute("data-marquee-toggle", "true");',
    '    controls.appendChild(toggle);',
    '    inner.appendChild(controls);',
    '    if (focused) focused.focus();',
    '  });',
    '  document.querySelectorAll("[data-motion-preset=\\"marquee\\"], .motion-preset-marquee, .showcase-logo-marquee").forEach(function (sec) {',
    '    if (sec.getAttribute("data-marquee-motion-bound") === "true") return;',
    // a section told to move otherwise, or not at all, keeps its line still
    ...(chosen ? ['    if ((sec.getAttribute("data-motion-preset") || "marquee") !== "marquee") return;'] : []),
    '    sec.setAttribute("data-marquee-motion-bound", "true");',
    '    var vp = sec.querySelector("[data-marquee-root]") || sec;',
    '    var existingBtn = sec.querySelector("[data-marquee-toggle]");',
    '    var toggleBtn;',
    '    if (existingBtn && existingBtn.parentNode) {',
    '      toggleBtn = existingBtn.cloneNode(true);',
    '      existingBtn.parentNode.replaceChild(toggleBtn, existingBtn);',
    '    } else {',
    '      var controls = sec.querySelector(".marquee-controls");',
    '      if (!controls) {',
    '        controls = document.createElement("div");',
    '        controls.className = "marquee-controls";',
    '        sec.appendChild(controls);',
    '      }',
    '      toggleBtn = document.createElement("button");',
    '      toggleBtn.type = "button";',
    '      toggleBtn.className = "btn btn-secondary marquee-toggle";',
    '      toggleBtn.setAttribute("data-marquee-toggle", "true");',
    '      controls.appendChild(toggleBtn);',
    '    }',
    '    var liveStatus = ensureLiveStatus(sec);',
    '    var paused = reducedMotion || vp.getAttribute("data-marquee-paused") === "true";',
    '    function syncMarquee(announce) {',
    '      vp.setAttribute("data-marquee-paused", paused ? "true" : "false");',
    '      if (!paused) vp.setAttribute("data-motion-user-play", "true");',
    '      else vp.removeAttribute("data-motion-user-play");',
    '      toggleBtn.setAttribute("aria-pressed", paused ? "true" : "false");',
    '      toggleBtn.setAttribute("aria-label", paused ? copy.playLabel : copy.pauseLabel);',
    '      toggleBtn.textContent = paused ? copy.play : copy.pause;',
    '      if (announce) liveStatus.textContent = paused ? copy.pausedMsg : copy.playingMsg;',
    '    }',
    '    syncMarquee(false);',
    '    var line = sec.querySelector(".marquee-track");',
    '    if (line && !reducedMotion) runTrack(vp, line);',
    '    toggleBtn.addEventListener("click", function () {',
    '      paused = !paused;',
    '      syncMarquee(true);',
    '    });',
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
