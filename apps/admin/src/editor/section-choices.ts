// What the big buttons on a selected section can set: its look, its columns and the space above and below it. Every choice
// is a setting the page already stores, so undo, saving and publishing need nothing new. Choices that would draw the same
// section are left out: a button that changes nothing teaches people not to press buttons.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { buildCanvasCss } from '@platform/renderer/storefront-css'
import { BLOCK_SPACES, type BlockSpace, blockStyleSchema, columnShares } from '@platform/sitespec'
import { defaultBaseTheme } from './block-preview.tsx'
import { COLUMN_PRESETS } from './columns-resize.tsx'
import type { EditorLocale } from './fields.tsx'
import { type SampleLocale, sampleProps } from './section-catalog.ts'
import { type ThumbnailSite, thumbnailBlock, thumbnailHtml } from './section-thumbnail.tsx'

type Props = Record<string, unknown>

export interface Choice {
  id: string
  /** The section's settings with this choice made */
  apply: (props: Props) => Props
}
export interface Choices<T extends Choice = Choice> {
  options: readonly T[]
  /** The id of the choice in use; null when it is none of them, such as columns dragged by hand */
  current: string | null
}

const set =
  (key: string, value: unknown) =>
  (props: Props): Props => ({ ...props, [key]: value })

// ---------------------------------------------------------------- looks

/** Sections without looks of their own, whose style is one of their settings */
const LOOK_SETTING: Readonly<Record<string, readonly [key: string, values: readonly string[]]>> = {
  Section: ['background', ['default', 'surface', 'primary']],
  Button: ['style', ['primary', 'secondary', 'accent']],
  Heading: ['align', ['start', 'center', 'end']],
  TextRow: ['align', ['start', 'center', 'end']],
  Icon: ['size', ['sm', 'md', 'lg']],
  // how the same content is laid out; absent is the first of them
  FeatureStrip: ['look', ['columns', 'rows', 'panel']],
  CtaBanner: ['look', ['stacked', 'button-beside', 'boxed']],
  FactoryStats: ['look', ['tiles', 'ribbon', 'ledger']],
  CertificateWall: ['look', ['plain-list', 'badges']],
  Testimonials: ['look', ['cards', 'lead-quote', 'quote-list']],
  CustomerLogos: ['look', ['plain-list', 'logo-tiles', 'logo-row']],
  CompanyTimeline: ['look', ['stacked', 'year-line', 'milestones']],
  AboutStory: ['look', ['stacked', 'picture-beside', 'summary-beside']],
  InquiryForm: ['look', ['stacked', 'two-columns', 'intro-beside']],
  Image: ['look', ['plain', 'wide', 'caption-beside']],
  SpecTable: ['look', ['table', 'two-columns', 'value-tiles']],
}

export interface Look extends Choice {
  /** What the thumbnail draws: one of the registry's looks, or a setting */
  look?: string
  content: Props
  /** Some of the words the merchant wrote are not shown in this look */
  hidesText: boolean
}

const classNames = new WeakMap<object, Set<string>>()
function styledClasses(site: ThumbnailSite): Set<string> {
  let known = classNames.get(site)
  if (!known) {
    known = new Set([...buildCanvasCss(site.theme ?? defaultBaseTheme(), site.overrides, '.x').matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1] as string))
    classNames.set(site, known)
  }
  return known
}

/** The markup without the class names that no rule of the stylesheet mentions: equal text is an equal picture */
function pictureOf(html: string, site: ThumbnailSite): string {
  const known = styledClasses(site)
  return html
    .replace(/ data-variant="[^"]*"/g, '')
    .replace(/ class="([^"]*)"/g, (_, names: string) => ` class="${names.split(' ').filter((n) => known.has(n))}"`)
}

/** Settings that are words of ours, not of the merchant */
const NOT_TEXT = new Set(['id', 'kind', 'type', 'icon', 'align', 'level', 'provider', 'network', 'look'])
function wordsOf(value: unknown): string[] {
  if (typeof value === 'string') return value.trim().length > 1 ? [value.replace(/\s+/g, ' ').trim()] : []
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, item]) => (key.startsWith('_') || NOT_TEXT.has(key) ? [] : wordsOf(item)))
}

const textOf = (html: string): string => (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ')

const SAMPLE_LOCALES: readonly SampleLocale[] = ['en', 'zh-CN', 'zh-TW']
const samplesOf = new Map<string, readonly Props[]>()

/** The words the merchant wrote. Those a section was added with are ours, in whichever language, as long as they stand where we put them. */
function ownWords(type: string, props: Props): string[] {
  let samples = samplesOf.get(type)
  if (!samples) {
    const def = FULL_BLOCK_REGISTRY.get(type)
    samples = def ? [def.defaults as Props, ...SAMPLE_LOCALES.map((locale) => sampleProps(def, locale))] : []
    samplesOf.set(type, samples)
  }
  return [
    ...new Set(
      Object.keys(props).flatMap((key) => {
        const ours = new Set(samples.flatMap((sample) => wordsOf({ [key]: sample[key] })))
        return wordsOf({ [key]: props[key] }).filter((word) => !ours.has(word))
      }),
    ),
  ]
}

/** The looks of a section that differ from each other, those that show all of the merchant's words first. Null when it has only one. */
export function looksOf(type: string, props: Props, locale: EditorLocale, site: ThumbnailSite = {}): Choices<Look> | null {
  const variants = FULL_BLOCK_REGISTRY.get(type)?.variants ?? []
  const [key, values] = variants.length > 0 ? (['_variant', variants] as const) : (LOOK_SETTING[type] ?? ['', []])
  if (values.length < 2) return null
  const themed = key === '_variant' ? (site.theme?.blockVariants[type] ?? values[0]) : values[0]
  const chosen = typeof props[key] === 'string' ? (props[key] as string) : themed
  const words = ownWords(type, props)

  const drawn = values.map((value) => {
    const content = set(key, value)(props)
    const block = thumbnailBlock(type, locale, { content })
    let picture = value
    let shown: string[] = []
    try {
      if (block) picture = pictureOf(thumbnailHtml([block], locale, site), site)
      const own = textOf(thumbnailHtml([{ type, props: content }], locale, site))
      shown = words.filter((word) => own.includes(word))
    } catch {
      // a section that cannot be drawn keeps its button: the canvas says what is wrong with it
    }
    return { value, content, picture, shown }
  })
  // of the looks that draw the same, the one in use stays
  const distinct = drawn.filter((a, i) => {
    const same = drawn.filter((b) => b.picture === a.picture)
    return same.some((b) => b.value === chosen) ? a.value === chosen : drawn.indexOf(same[0] as typeof a) === i
  })
  if (distinct.length < 2) return null
  const all = new Set(distinct.flatMap((look) => look.shown))
  const options = distinct
    .map(({ value, content, shown }) => ({
      id: value,
      ...(key === '_variant' ? { look: value } : {}),
      content,
      hidesText: shown.length < all.size,
      apply: set(key, value),
      missing: all.size - shown.length,
    }))
    .sort((a, b) => a.missing - b.missing)
    .map(({ missing: _missing, ...look }) => look)
  return { options, current: chosen ?? null }
}

// ---------------------------------------------------------------- columns

/** Looks that place their cards in a way of their own, whatever number of columns is set */
const FIXED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ProductGrid: ['side-by-side'],
  CategoryGrid: ['sidebar'],
}

export interface ColumnChoice extends Choice {
  /** How wide each column is beside the others */
  shares: readonly number[]
}

/** The numbers of columns a section can have, or for columns side by side also their widths */
export function columnsOf(type: string, props: Props, site: ThumbnailSite = {}): Choices<ColumnChoice> | null {
  if (type === 'Columns') {
    const ratio = typeof props.ratio === 'string' ? props.ratio : '1:1'
    return {
      options: COLUMN_PRESETS.map((id) => ({ id, shares: columnShares(id), apply: set('ratio', id) })),
      current: COLUMN_PRESETS.includes(ratio) ? ratio : null,
    }
  }
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def || typeof props.columns !== 'number') return null
  const look = typeof props._variant === 'string' ? props._variant : site.theme?.blockVariants[type]
  if (look && FIXED_COLUMNS[type]?.includes(look)) return null
  const field = (def.props as { shape?: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }).shape?.columns
  const counts = [2, 3, 4].filter((n) => field?.safeParse(n).success)
  if (counts.length < 2) return null
  const picture = (n: number) => {
    const block = thumbnailBlock(type, 'en', { content: { ...props, columns: n } })
    return block ? pictureOf(thumbnailHtml([block], 'en', site), site) : ''
  }
  // some sections store a number that their looks do not use yet
  if (picture(counts[0] as number) === picture(counts[1] as number)) return null
  return {
    options: counts.map((n) => ({ id: String(n), shares: Array.from({ length: n }, () => 1), apply: set('columns', n) })),
    current: String(props.columns),
  }
}

// ---------------------------------------------------------------- space

/** Drawn over the page or fixed to the edge of the window: there is no space above or below them to change */
const FLOATING = new Set(['InquiryBar', 'CookieNotice', 'ChatLauncher', 'WhatsAppButton'])

/** What a section keeps free above and below by itself, as the storefront's stylesheet has it, when it is not 'medium' */
const OWN_SPACE: Readonly<Record<string, BlockSpace>> = {
  Header: 'small',
  Announcement: 'small',
  Columns: 'small',
  ShareBar: 'small',
  SocialFollow: 'small',
  SocialFeed: 'small',
  UtilityMessage: 'large',
  Footer: 'none',
  Breadcrumb: 'none',
  Divider: 'none',
  AiDisclosureBadge: 'none',
  Heading: 'none',
  Button: 'none',
  Icon: 'none',
  TextRow: 'none',
}
/** The space these keep inside another section; the others that are not listed above lose theirs there */
const SPACE_INSIDE: Readonly<Record<string, BlockSpace>> = {
  PageHeader: 'medium',
  Subscribe: 'medium',
  Pricing: 'medium',
  CaseStudies: 'medium',
  Purchase: 'medium',
  Consult: 'medium',
  Catalog: 'medium',
  GlobalTrade: 'medium',
  Showcase: 'medium',
  OverlayPanel: 'small',
}

export function ownSpace(type: string, props: Props, inside: boolean): BlockSpace {
  if (type === 'Subscribe' && props._variant === 'inline' && !inside) return 'small'
  if (type === 'Purchase' && props._variant === 'sticky-bar' && inside) return 'small'
  return OWN_SPACE[type] ?? (inside ? (SPACE_INSIDE[type] ?? 'none') : 'medium')
}

export type SpaceSize = 'tiny' | BlockSpace | 'huge'
export interface SpaceChoice extends Choice {
  size: SpaceSize
}
export interface SpaceGroup extends Choices<SpaceChoice> {
  about: 'around' | 'between' | 'height'
}

const steps = (key: string, values: readonly (readonly [value: string, size: SpaceSize])[], props: Props): Choices<SpaceChoice> => ({
  options: values.map(([value, size]) => ({ id: value, size, apply: set(key, value) })),
  current: typeof props[key] === 'string' ? (props[key] as string) : null,
})

function around(type: string, props: Props, inside: boolean): Choices<SpaceChoice> {
  const own = ownSpace(type, props, inside)
  const parsed = blockStyleSchema.safeParse(props._style)
  return {
    options: BLOCK_SPACES.map((space) => ({
      id: space,
      size: space,
      apply: (before) => {
        const { _style, ...rest } = before
        const { space: _space, ...style } = (_style ?? {}) as Props
        // what the section does by itself is not stored, so it keeps following the theme
        const next = space === own ? style : { ...style, space }
        return Object.keys(next).length > 0 ? { ...rest, _style: next } : rest
      },
    })),
    current: (parsed.success ? parsed.data.space : undefined) ?? own,
  }
}

/** The steps of space a section can have. `inside` is whether it stands in another section. */
export function spacesOf(type: string, props: Props, inside: boolean): SpaceGroup[] {
  if (FLOATING.has(type)) return []
  if (type === 'Spacer') {
    const sizes = [
      ['xs', 'tiny'],
      ['sm', 'small'],
      ['md', 'medium'],
      ['lg', 'large'],
      ['xl', 'huge'],
    ] as const
    return [{ about: 'height', ...steps('size', sizes, props) }]
  }
  if (type === 'Section') {
    const pads = [
      ['none', 'none'],
      ['compact', 'small'],
      ['normal', 'medium'],
      ['spacious', 'large'],
    ] as const
    return [{ about: 'around', ...steps('padding', pads, props) }]
  }
  const own: SpaceGroup = { about: 'around', ...around(type, props, inside) }
  if (type !== 'Grid') return [own]
  const gaps = [
    ['sm', 'small'],
    ['md', 'medium'],
    ['lg', 'large'],
  ] as const
  return [own, { about: 'between', ...steps('gap', gaps, props) }]
}
