// What makes two demos different, as four rules that measure what is drawn, and how a demo's page is built from its data.
// Used by the demo tests and by the layout script that runs in Chromium. No test in here.
import { type BlockDefinition, type PageData, SITESPEC_SCHEMA_VERSION, type SitePageInput, type SiteSettings, type Theme } from '@platform/sitespec'
import { type SampleLocale, sampleProps } from '../../admin/src/editor/section-catalog.ts'
import type { SitePageKind } from '../src/builtin-site-templates.ts'
import type { CompileInput } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { starterCc0ById, starterCc0Label } from '../src/starter-cc0-media.ts'

// ---------------------------------------------------------------- the data the tests expect

export interface DemoBlock {
  readonly type: string
  readonly look?: string
  readonly props?: Readonly<Record<string, unknown>>
  readonly pictures?: readonly string[]
  readonly children?: Readonly<Record<string, readonly DemoBlock[]>>
}
export interface DemoPage {
  readonly kind: SitePageKind
  readonly blocks: readonly DemoBlock[]
}
export interface BuiltinDemo {
  readonly id: string
  readonly themeId: string
  readonly industry: string
  readonly name: { readonly en: string; readonly 'zh-CN': string }
  readonly pages: readonly DemoPage[]
}

export const DEMO_IDS = Array.from({ length: 20 }, (_, n) => `demo${n + 1}`)
export const DEMO_LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
export type DemoLocale = (typeof DEMO_LOCALES)[number]

/** Read when a test runs: until the demos exist every test says so by itself, and the checks of the rules still run. */
export async function loadDemos(): Promise<{
  demos: readonly BuiltinDemo[]
  themes: readonly Theme[]
  getBuiltinDemo: (id: string) => BuiltinDemo | undefined
}> {
  const [data, looks] = ['../src/builtin-demos.ts', '../src/builtin-demo-themes.ts']
  const { BUILTIN_DEMOS, getBuiltinDemo } = await import(/* @vite-ignore */ new URL(data as string, import.meta.url).href)
  const { DEMO_THEMES } = await import(/* @vite-ignore */ new URL(looks as string, import.meta.url).href)
  return { demos: BUILTIN_DEMOS, themes: DEMO_THEMES, getBuiltinDemo }
}

// ---------------------------------------------------------------- a page out of the data

export type Section = PageData['content'][number]
type Props = Record<string, unknown>

/** The looks a block offers: the declared ones, or the ones of its setting `look` */
export function looksOf(def: BlockDefinition): { readonly key: '_variant' | 'look'; readonly looks: readonly string[] } {
  if (def.variants?.length) return { key: '_variant', looks: def.variants }
  let field = (def.props.shape as Record<string, unknown>).look as { options?: readonly string[]; unwrap?: () => never } | undefined
  while (field && !field.options && field.unwrap) field = field.unwrap()
  return { key: 'look', looks: field?.options ?? [] }
}

const defOf = (type: string): BlockDefinition => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`unknown block type ${type}`)
  return def
}

export function buildBlocks(blocks: readonly DemoBlock[], locale: DemoLocale, idBase: string): Section[] {
  return blocks.map((block, n) => {
    const def = defOf(block.type)
    const id = `${idBase}-${n + 1}`
    const language: SampleLocale = locale === 'ar' ? 'en' : locale
    const pictures = (block.pictures ?? []).map((assetId) => {
      const item = starterCc0ById(assetId)
      if (!item) throw new Error(`${id}: ${assetId} is no starter picture`)
      return { assetId, alt: starterCc0Label(item, locale) }
    })
    const { _variant: _sampleLook, look: _sampleSetting, ...content } = sampleProps(def, language, pictures) as Props
    const { key, looks } = looksOf(def)
    if (block.look !== undefined && !looks.includes(block.look)) throw new Error(`${id}: ${block.type} has no look ${block.look}`)
    const children = Object.fromEntries(Object.entries(block.children ?? {}).map(([slot, inside]) => [slot, buildBlocks(inside, locale, `${id}-${slot}`)]))
    return {
      type: block.type,
      props: { ...withIds(def, content, id), ...block.props, ...children, ...(block.look ? { [key]: block.look } : {}), id, _v: def.version },
    } as unknown as Section
  })
}

/** The blocks a sample container brings along get ids, as they do when it is put on a page */
function withIds(def: BlockDefinition, content: Props, id: string): Props {
  const slots = (def.slots ?? []).flatMap((slot) => {
    const inside = content[slot]
    return Array.isArray(inside)
      ? [
          [
            slot,
            (inside as Section[]).map((child, n) => ({ ...child, props: { ...child.props, id: `${id}-${slot}-${n + 1}`, _v: defOf(child.type).version } })),
          ] as const,
        ]
      : []
  })
  return { ...content, ...Object.fromEntries(slots) }
}

export const pageOf = (demo: BuiltinDemo, kind: SitePageKind): DemoPage => {
  const page = demo.pages.find((p) => p.kind === kind)
  if (!page) throw new Error(`${demo.id} has no page ${kind}`)
  return page
}

const ROUTES: Record<SitePageKind, readonly [route: string, type: SitePageInput['type'], en: string, zh: string]> = {
  home: ['/', 'HOME', 'Home', '首页'],
  products: ['/products', 'CUSTOM', 'Products', '产品'],
  product: ['/products/flagship', 'CUSTOM', 'Product', '产品详情'],
  factory: ['/factory', 'FACTORY', 'Company', '企业介绍'],
  certifications: ['/certifications', 'CUSTOM', 'Certifications', '质量认证'],
  oem: ['/oem', 'OEM', 'Custom orders', '定制'],
  resources: ['/resources', 'FAQ', 'Questions', '常见问答'],
  contact: ['/contact', 'CONTACT', 'Contact', '联系询盘'],
}
export const DEMO_ROUTES = Object.fromEntries(Object.entries(ROUTES).map(([kind, [route]]) => [kind, route])) as Record<SitePageKind, string>

export function buildPage(demo: BuiltinDemo, kind: SitePageKind, locale: DemoLocale): PageData {
  const [, , en, zh] = ROUTES[kind]
  return { root: { props: { title: locale.startsWith('zh') ? zh : en } }, content: buildBlocks(pageOf(demo, kind).blocks, locale, `${demo.id}-${kind}`) }
}

/** A whole site to compile: the demo's eight pages in four languages, with the legal pages of the compiler's own sample site */
export function demoCompileInput(demo: BuiltinDemo, theme: Theme): CompileInput {
  const base = buildDemoCompileInput()
  const pages: SitePageInput[] = demo.pages.map(({ kind }, n) => ({
    id: `00000000-0000-4000-8000-0000000de0${String(n + 10)}`,
    type: ROUTES[kind][1],
    route: ROUTES[kind][0],
    document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: Object.fromEntries(DEMO_LOCALES.map((l) => [l, buildPage(demo, kind, l)])) },
  }))
  const legal = base.site.pages
    .filter((p) => ['PRIVACY', 'TERMS', 'NOT_FOUND'].includes(p.type))
    .map((p) => {
      const document = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      const { locales } = document
      return { ...p, document: { ...document, locales: { ...locales, 'zh-TW': locales['zh-CN'], ar: locales.en } } } as SitePageInput
    })
  const settings: SiteSettings = {
    ...base.site.settings,
    theme: { id: theme.id },
    locales: [...DEMO_LOCALES],
    header: {
      ...base.site.settings.header,
      nav: demo.pages
        .filter(({ kind }) => kind !== 'product')
        .slice(0, 6)
        .map(({ kind }) => ({
          label: { en: ROUTES[kind][2], 'zh-CN': ROUTES[kind][3] },
          link: { kind: 'page' as const, pageId: pages.find((p) => p.route === ROUTES[kind][0])?.id as string },
        })),
    },
  }
  return { ...base, theme, site: { settings, pages: [...pages, ...legal] } }
}

// ---------------------------------------------------------------- what is looked at

/** A block and everything inside it, containers first */
export function flat(content: readonly Section[]): Section[] {
  return content.flatMap((block) => [
    block,
    ...(FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).flatMap((slot) => {
      const inside = (block.props as Props)[slot]
      return Array.isArray(inside) ? flat(inside as Section[]) : []
    }),
  ])
}

/** The look that is drawn: the stored one, else the theme's for this block, else the block's first */
export function drawnLook(block: Section, theme: Theme): string {
  const { key, looks } = looksOf(defOf(block.type))
  const stored = (block.props as Props)[key]
  if (typeof stored === 'string' && looks.includes(stored)) return stored
  const fromTheme = key === '_variant' ? theme.blockVariants[block.type] : undefined
  return fromTheme && looks.includes(fromTheme) ? fromTheme : (looks[0] ?? '')
}

export interface Home {
  readonly id: string
  readonly theme: Theme
  readonly content: readonly Section[]
}

// ---------------------------------------------------------------- rule 1: the order of the sections

const longestCommonOrder = (a: readonly string[], b: readonly string[]): number => {
  let row = new Array<number>(b.length + 1).fill(0)
  for (const x of a) {
    const next = [0]
    for (let j = 1; j <= b.length; j++) next[j] = x === b[j - 1] ? (row[j - 1] as number) + 1 : Math.max(row[j] as number, next[j - 1] as number)
    row = next
  }
  return row[b.length] as number
}
export const MAX_SAME_ORDER = 0.75
/** A page that is the other one with a section more or less still has the other one's order: the part both walk through in step counts. */
export function sameOrder(a: Home, b: Home): string | null {
  const [x, y] = [a, b].map((home) => home.content.map((block) => block.type)) as [string[], string[]]
  const share = longestCommonOrder(x, y) / Math.min(x.length, y.length)
  return share < MAX_SAME_ORDER ? null : `${Math.round(share * 100)} % of the shorter page runs in the same order`
}

// ---------------------------------------------------------------- rule 2: the colours

function oklab(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
/** 0 is the same colour, about 0.02 is just visible side by side, black to white is 1 */
export function colourDistance(a: string, b: string): number {
  const [x, y] = [oklab(a), oklab(b)]
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}
export const lightness = (hex: string): number => oklab(hex)[0]

export const MIN_COLOURS = { primary: 0.05, accent: 0.05, paper: 0.02, together: 0.25 } as const
/** Buttons, accent and paper each differ to the eye, and the four together by far more than a shade */
export function sameColours(a: Theme, b: Theme): string | null {
  const [x, y] = [a.tokens.color, b.tokens.color]
  const primary = colourDistance(x.primary, y.primary)
  const accent = colourDistance(x.accent, y.accent)
  const paper = colourDistance(x.background, y.background) + colourDistance(x.surface, y.surface)
  const found = { primary, accent, paper, together: primary + accent + paper }
  const near = Object.entries(MIN_COLOURS).filter(([part, least]) => found[part as keyof typeof found] < least)
  return near.length === 0 ? null : near.map(([part, least]) => `${part} ${found[part as keyof typeof found].toFixed(3)} < ${least}`).join(', ')
}

// ---------------------------------------------------------------- rule 3: the first screen

const LEADING = new Set(['Announcement', 'Breadcrumb'])
export function firstScreen({ theme, content }: Home): readonly string[] {
  const name = (block: Section | undefined) => (block ? `${block.type}:${drawnLook(block, theme)}` : '')
  const at = content.findIndex((block) => !LEADING.has(block.type))
  const opening = content[at]
  const { align = '', media, image, columns = '', ratio = '', layout = '' } = (opening?.props ?? {}) as Props
  const picture = (media as { kind?: string } | undefined)?.kind ?? (image ? 'image' : 'none')
  const inside = opening ? flat([opening]).slice(1).map(name) : []
  return [
    name(content.slice(0, at).find((block) => block.type === 'Announcement')) || 'no announcement',
    theme.layout.header,
    name(opening),
    [align, picture, columns, ratio, layout, ...inside].join('/'),
    name(content[at + 1]),
  ]
}
export const MIN_FIRST_SCREEN_PARTS = 2
export function sameFirstScreen(a: Home, b: Home): string | null {
  const [x, y] = [firstScreen(a), firstScreen(b)]
  const apart = x.filter((part, n) => part !== y[n]).length
  return apart >= MIN_FIRST_SCREEN_PARTS ? null : `first screens differ in ${apart} of 5 parts: ${x.join(' | ')}`
}

// ---------------------------------------------------------------- rule 4: sections in the same look

/** Small pieces that would thin out the count without anybody seeing a difference */
const PLAIN = new Set(['Heading', 'TextRow', 'Button', 'Icon', 'Spacer', 'Divider'])
export const sectionLooks = ({ theme, content }: Home): ReadonlySet<string> =>
  new Set(
    flat(content)
      .filter((block) => !PLAIN.has(block.type))
      .map((block) => `${block.type}:${drawnLook(block, theme)}`),
  )
export function sameSections(a: Home, b: Home): string | null {
  const [x, y] = [sectionLooks(a), sectionLooks(b)]
  const shared = [...x].filter((look) => y.has(look))
  return shared.length <= Math.min(x.size, y.size) / 2
    ? null
    : `${shared.length} of ${Math.min(x.size, y.size)} sections in the same look: ${shared.join(', ')}`
}

// ---------------------------------------------------------------- all together

export const RULES = {
  order: sameOrder,
  colours: (a: Home, b: Home) => sameColours(a.theme, b.theme),
  firstScreen: sameFirstScreen,
  sections: sameSections,
} as const
export type Rule = keyof typeof RULES

/** Every pair a rule finds too alike, as a line that says which and why */
export function tooAlike(homes: readonly Home[], rule: Rule): string[] {
  return homes.flatMap((a, n) =>
    homes.slice(n + 1).flatMap((b) => {
      const why = RULES[rule](a, b)
      return why ? [`${a.id} / ${b.id}: ${why}`] : []
    }),
  )
}
