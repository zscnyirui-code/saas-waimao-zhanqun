'use client'
// A section as buyers will see it, small. The markup is the canvas's own (renderBlock) and so is the stylesheet, in the
// shop's theme. It lives in a shadow root: the editor's styles stay out and the storefront's stay in, without a frame
// per picture. It is only looked at: nothing in it can be clicked, focused or read out.
import { type BlockRenderContext, renderBlock } from '@platform/renderer/block-html'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { scaleFontSizes } from '@platform/renderer/font-scale'
import { annotateBlockMotionHtml, MOTION_NO_PREF_CSS, motionPresetForBlock } from '@platform/renderer/motion-layer'
import { ROUND2_MOTION_CSS } from '@platform/renderer/round2-blocks-render'
import { buildCanvasCss } from '@platform/renderer/storefront-css'
import { localizeSystemLabels } from '@platform/renderer/system-labels'
import { localizeDefaultWording } from '@platform/renderer/unfilled-examples'
import type { PageData, Theme, ThemeOverrides } from '@platform/sitespec'
import { createUsePuck } from '@puckeditor/core'
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react'
import { defaultBaseTheme } from './block-preview.tsx'
import type { EditorLocale } from './fields.tsx'
import { DEMO_PICTURES, demoInstead, demoProducts, filledForThumbnail, sampleProps, sectionNeeds } from './section-catalog.ts'

/** What the thumbnails take from the site being edited; buildPuckConfig puts it in `config.root.metadata.site`. */
export interface ThumbnailSite {
  theme?: Theme
  overrides?: ThemeOverrides
  factValues?: Readonly<Record<string, string>>
}

export interface ThumbnailBlock {
  type: string
  props: Record<string, unknown>
}

export interface SectionThumbnailProps {
  type: string
  contentLocale: EditorLocale
  /** One of the section's looks; without it, the look it gets when added */
  look?: string
  /** The section's own content, for a choice of looks. What it leaves blank is filled in, so every look shows something. */
  content?: Record<string, unknown>
  /** Draws these blocks one below the other instead, for a saved combination */
  blocks?: readonly ThumbnailBlock[]
  /** Pixels; a taller section is cut off at the bottom */
  maxHeight?: number
}

const usePuck = createUsePuck()

/** The width a section is laid out at, as on a computer, before it is made small */
const PAGE_WIDTH = 1200
const MIN_HEIGHT = 40

// ---------------------------------------------------------------- drawing

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">${body}</svg>`)}`
const PICTURES: Readonly<Record<string, string>> = Object.fromEntries(
  [
    '<rect width="800" height="600" fill="#dbe7f3"/><circle cx="610" cy="160" r="70" fill="#f6d98a"/><path d="M0 600V430l190-160 170 140 150-110 290 230v70z" fill="#8fb0cc"/>',
    '<rect width="800" height="600" fill="#e9e4f4"/><rect x="250" y="180" width="300" height="270" rx="28" fill="#a996d4"/><rect x="310" y="120" width="180" height="70" rx="20" fill="#8571b8"/>',
    '<rect width="800" height="600" fill="#dff0e6"/><path d="M280 330h240l-60-170H340z" fill="#7fb898"/><rect x="386" y="330" width="28" height="120" fill="#5c9676"/><rect x="310" y="450" width="180" height="26" rx="13" fill="#5c9676"/>',
    '<rect width="800" height="600" fill="#f7e8da"/><path d="M200 230l200-90 200 90v210l-200 90-200-90z" fill="#d9a679"/><path d="M200 230l200 90 200-90M400 320v210" fill="none" stroke="#b98253" stroke-width="12"/>',
  ].map((body, n) => [DEMO_PICTURES[n] as string, svg(body)]),
)

const NO_WORDS = {
  basketAttachmentsTitle: '',
  basketAttachmentsHint: '',
  attachmentTypeError: '',
  attachmentSizeError: '',
  attachmentCountError: '',
  attachmentInfectedError: '',
  attachmentUnscannableError: '',
  attachmentUnavailableError: '',
  attachmentBusyError: '',
}

function withFacts(value: unknown, facts: Readonly<Record<string, string>>): unknown {
  if (Array.isArray(value)) return value.map((item) => withFacts(item, facts))
  if (value === null || typeof value !== 'object') return value
  const id = (value as { $fact?: unknown }).$fact
  if (typeof id === 'string') return facts[id] ?? '…'
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withFacts(item, facts)]))
}

/** The storefront's markup for these blocks, with the motion each section has on the site named on it */
export function thumbnailHtml(blocks: readonly ThumbnailBlock[], locale: EditorLocale, site: ThumbnailSite = {}): string {
  const theme = site.theme ?? defaultBaseTheme()
  const words = locale === 'zh-CN' ? ['在线客服', '有问题可以在这里问我们。', '开始对话'] : ['Chat with us', 'Ask us your question here.', 'Start chat']
  const ctx: BlockRenderContext = {
    settings: { defaultLocale: locale, contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    locale,
    pagesById: new Map(),
    assets: new Map(),
    pictureUrl: (id) => PICTURES[id] ?? `/api/merchant/assets/${encodeURIComponent(id.replaceAll('-', ''))}/content`,
    publicProductsById: new Map(demoProducts(locale).map((product) => [product.id, product])),
    productSpecRows: () => [],
    certificateNames: () => (locale === 'zh-CN' ? ['证书名称', '证书名称', '证书名称'] : ['Certificate name', 'Certificate name', 'Certificate name']),
    siteInquiryHref: () => '#',
    attachmentCopy: NO_WORDS,
    basketAddLabel: '',
    chatCopy: { dialogTitle: words[0] as string, welcomeMessage: words[1] as string, launcherLabel: words[2] as string },
    theme,
    canonicalUrl: '',
    hasPageInquiryForm: false,
    inquiryAnchorAssigned: false,
    lcpAssigned: false,
  }
  const page = { root: { props: { title: '' } }, content: blocks } as unknown as PageData
  return localizeDefaultWording(localizeSystemLabels(page, 'HOME', locale), locale)
    .content.map((block) => {
      const props = withFacts(block.props, site.factValues ?? {}) as ThumbnailBlock['props']
      const html = renderBlock({ type: block.type, props } as unknown as Parameters<typeof renderBlock>[0], ctx)
      const look = typeof props._variant === 'string' ? props._variant : theme.blockVariants[block.type]
      return annotateBlockMotionHtml(html, motionPresetForBlock(block.type, look ?? FULL_BLOCK_REGISTRY.get(block.type)?.variants?.[0]))
    })
    .join('\n')
}

/** What a thumbnail draws for one section: its content as added, or the given content in one look */
export function thumbnailBlock(
  type: string,
  locale: EditorLocale,
  opts: { start?: Record<string, unknown>; look?: string; content?: Record<string, unknown> } = {},
): ThumbnailBlock | null {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) return null
  const start = opts.start ?? sampleProps(def, locale)
  const own = { ...(opts.content ?? start), ...(opts.look ? { _variant: opts.look } : {}) }
  // a section that starts empty shows what it looks like once filled in
  const drawn = !opts.content && sectionNeeds(type) === 'own' ? demoInstead(type, own, locale) : filledForThumbnail(def, own, locale)
  // hidden and per-device settings are about the page, not about the look
  const { hidden: _hidden, _devices, ...rest } = drawn
  return { type, props: { ...rest, id: 'thumbnail' } }
}

// ---------------------------------------------------------------- styles

const EXTRA_CSS = `
:host { display: block; }
.st-page { min-height: 0; -webkit-font-smoothing: antialiased; }
.st-page > * { margin-top: 0; }
.st-page .block-spacer { background: repeating-linear-gradient(135deg, var(--color-surface) 0 12px, var(--color-border) 12px 13px); min-height: 120px; }
.st-page :is(.block-inquiry-bar, .purchase-sticky-bar) { position: static; }
.st-page .block-atom { padding: 48px; font-size: 1.5em; }
.st-page :is(.block-section, .block-columns, .block-grid) .block-atom { padding: 0; font-size: 1em; }
`

// On the site these start when a section scrolls into view or a buyer points at a card. Here they start with the pointer
// on the thumbnail, whose inside never sees the pointer.
const PLAY_CSS = `
.st-page [data-motion-preset] { animation-timeline: auto !important; }
@keyframes st-rise { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: none; } }
@keyframes st-lift { to { transform: translateY(-14px); } }
@keyframes st-zoom { to { transform: scale(1.06); } }
.st-page > :not([data-motion-preset]) { animation: st-rise 600ms cubic-bezier(0, 0, 0, 1) both; }
.st-page [data-motion-preset="hover-lift"] .card { animation: st-lift 700ms ease-in-out infinite alternate; }
.st-page [data-motion-preset="hover-lift"] .card:nth-child(even) { animation-delay: 250ms; }
.st-page [data-motion-preset="hover-lift"] .card img { animation: st-zoom 700ms ease-in-out infinite alternate; }
.st-page .carousel-slide.is-active { animation: st-rise 450ms cubic-bezier(0, 0, 0, 1) both; }
`

const motionCss = () =>
  `@media (prefers-reduced-motion: no-preference) {\n${[...ROUND2_MOTION_CSS, ...MOTION_NO_PREF_CSS]
    // about moving from page to page
    .filter((rule) => !rule.includes('view-transition'))
    .join('\n')}\n${PLAY_CSS}\n}`

const sheets = new Map<string, CSSStyleSheet>()
/** One stylesheet object for all the thumbnails that share it */
function sheetOf(css: string): CSSStyleSheet {
  let sheet = sheets.get(css)
  if (!sheet) {
    sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    // a theme being tried out leaves its stylesheet behind: keep the last few
    if (sheets.size > 8) sheets.delete(sheets.keys().next().value as string)
    sheets.set(css, sheet)
  }
  return sheet
}

function setStyles(root: ShadowRoot, styles: readonly string[]): void {
  try {
    root.adoptedStyleSheets = styles.map(sheetOf)
  } catch {
    // an older browser takes the same rules as elements
    for (const old of root.querySelectorAll('style')) old.remove()
    root.prepend(
      ...styles.map((css) => {
        const element = document.createElement('style')
        element.textContent = css
        return element
      }),
    )
  }
}

// ---------------------------------------------------------------- motion the site starts by script

const SLIDE_MS = 1100
const COUNT_MS = 900

/** Turns the slides and counts the numbers up until the returned function is called, which puts both back */
function playScripted(page: Element): () => void {
  const slides = [...page.querySelectorAll('.carousel-slide')]
  const show = (n: number) => {
    for (const [i, slide] of slides.entries()) slide.classList.toggle('is-active', i === n)
  }
  let at = 0
  const next = () => {
    at = (at + 1) % slides.length
    show(at)
  }
  const turn = slides.length > 1 ? setInterval(next, SLIDE_MS) : undefined

  const numbers = [...page.querySelectorAll('[data-motion-preset="count-up"] dd')].map((dd) => ({ dd, text: dd.textContent ?? '' }))
  const began = performance.now()
  let frame = 0
  const count = (now: number) => {
    const share = Math.min(1, (now - began) / COUNT_MS)
    for (const { dd, text } of numbers) {
      const target = Number(text)
      if (Number.isFinite(target)) dd.textContent = share < 1 ? String(Math.round(target * (1 - (1 - share) ** 3))) : text
    }
    if (share < 1) frame = requestAnimationFrame(count)
  }
  if (numbers.length > 0) frame = requestAnimationFrame(count)

  return () => {
    clearInterval(turn)
    cancelAnimationFrame(frame)
    if (slides.length > 1) show(0)
    for (const { dd, text } of numbers) dd.textContent = text
  }
}

/** A pointer that only passes over does not start anything */
const HOVER_MS = 150

// ---------------------------------------------------------------- the thumbnail

/**
 * Give it the width it should have; it takes its height from the section. It plays the section's motion while the pointer
 * or the keyboard is on the button around it, or on itself when there is none. Only inside Puck: it reads the shop's
 * theme from Puck's config.
 */
export function SectionThumbnail({ type, contentLocale, look, content, blocks, maxHeight = 168 }: SectionThumbnailProps): ReactElement {
  const config = usePuck((s) => s.config)
  const site = (config.root?.metadata as { site?: ThumbnailSite } | undefined)?.site
  const start = config.components[type]?.defaultProps as Record<string, unknown> | undefined

  const box = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const [size, setSize] = useState({ scale: 0.2, height: MIN_HEIGHT * 2 })

  const html = useMemo(() => {
    if (!seen) return ''
    const drawn = blocks ?? [thumbnailBlock(type, contentLocale, { ...(start ? { start } : {}), look, content })]
    return thumbnailHtml(
      drawn.filter((block) => block !== null),
      contentLocale,
      site,
    )
  }, [seen, blocks, type, contentLocale, start, look, content, site])
  const css = useMemo(
    () => (seen ? `${scaleFontSizes(buildCanvasCss(site?.theme ?? defaultBaseTheme(), site?.overrides, '.st-page'))}\n${EXTRA_CSS}` : ''),
    [seen, site?.theme, site?.overrides],
  )

  // drawn when it is about to be seen: the library holds many of them
  useEffect(() => {
    const element = box.current
    if (!element) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setSeen(true), { rootMargin: '240px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const element = host.current
    const outer = box.current
    if (!element || !outer || !css) return
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
    const page = document.createElement('div')
    page.className = 'st-page site-main'
    page.innerHTML = html
    root.replaceChildren(page)
    setStyles(root, [css])

    const measure = () => {
      const scale = outer.clientWidth / PAGE_WIDTH || 0.2
      const height = Math.min(maxHeight, Math.max(MIN_HEIGHT, Math.round(page.offsetHeight * scale)))
      setSize((was) => (was.scale === scale && was.height === height ? was : { scale, height }))
    }
    measure()
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resized?.observe(outer)
    resized?.observe(page)

    const target = outer.closest<HTMLElement>('button, a, [role="button"]') ?? outer
    let stop: (() => void) | undefined
    let wait: ReturnType<typeof setTimeout> | undefined
    const play = () => {
      clearTimeout(wait)
      wait = setTimeout(() => {
        if (stop || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
        // putting the rules in is what starts the animations, each time from the beginning
        setStyles(root, [css, motionCss()])
        const back = playScripted(page)
        outer.dataset.playing = 'true'
        stop = () => {
          back()
          setStyles(root, [css])
          delete outer.dataset.playing
        }
      }, HOVER_MS)
    }
    const rest = () => {
      clearTimeout(wait)
      stop?.()
      stop = undefined
    }
    target.addEventListener('pointerenter', play)
    target.addEventListener('pointerleave', rest)
    target.addEventListener('focusin', play)
    target.addEventListener('focusout', rest)
    return () => {
      rest()
      resized?.disconnect()
      target.removeEventListener('pointerenter', play)
      target.removeEventListener('pointerleave', rest)
      target.removeEventListener('focusin', play)
      target.removeEventListener('focusout', rest)
    }
  }, [html, css, maxHeight])

  return (
    <div
      ref={box}
      aria-hidden="true"
      inert
      data-section-thumbnail={type}
      data-look={look}
      className="relative w-full overflow-hidden bg-surface"
      style={{ height: size.height }}
    >
      <div
        ref={host}
        style={{ position: 'absolute', insetInlineStart: 0, top: 0, width: PAGE_WIDTH, transform: `scale(${size.scale})`, transformOrigin: '0 0' }}
      />
    </div>
  )
}
