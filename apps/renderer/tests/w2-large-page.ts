// The 500-part page the tests of the lane "large pages" share. It is built from the blocks of the library with their own
// sample words, in turn and in all their looks, some of them nested. Every sentence carries the number of its part and its
// place in it, so that a lost text can be told from one that is only drawn somewhere else, and so can every link.
import { type BlockDefinition, type PageData, walkBlocks } from '@platform/sitespec'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { sampleProps } from '../src/section-samples.ts'

export const LARGE = 500
export type LargeLocale = 'en' | 'zh-CN'
export type Props = Record<string, unknown>
export type Part = { type: string; props: Props & { id: string } }

/** What the shell of a page, a chat window or a legal notice is made of stands on no page many times over */
const ONCE_OR_NEVER = new Set(['Header', 'Footer', 'Breadcrumb', 'CookieNotice', 'ChatLauncher', 'Section', 'Columns', 'Grid', 'InquiryForm', 'Hero'])

const LONGER: Record<LargeLocale, readonly string[]> = {
  en: [
    'Every batch is checked against the drawing you approved before it leaves the line, and the record travels with the goods.',
    'Send us the quantity, the finish and the port, and we answer with the price, the packing and the date we can ship.',
    'Samples are made on the same machines as the order, so what you test is what you receive later.',
    'We keep the tooling of every customer apart and use it for nobody else.',
  ],
  'zh-CN': [
    '每一批货在下线前都会对照您确认过的图纸检查，检查记录随货一起发出。',
    '把数量、表面处理和目的港告诉我们，我们会回复价格、包装方式和可以发货的日期。',
    '样品和大货使用同一批设备生产，您测试的就是以后收到的产品。',
    '每位客户的模具单独存放，不会用于其他客户的订单。',
  ],
}

const base36 = (n: number, width: number) => n.toString(36).padStart(width, '0')
/** Seven letters and digits nobody writes by chance; `x`/`u` tell a text from a link */
const mark = (kind: 'x' | 'u', part: number, place: number) => `${kind}${base36(part, 2)}qz${base36(place, 2)}`
export const MARK = /(?<![0-9a-z])[xu][0-9a-z]{2}qz[0-9a-z]{2}/g

/** The marks of a text, in the order they stand; a mark counts once */
export const marksIn = (text: string): Set<string> => new Set(text.match(MARK) ?? [])

type Path = readonly (string | number)[]
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((value, key) => (value as Record<string | number, unknown>)[key], root)
const put = (root: unknown, path: Path, value: unknown): void => {
  ;(at(root, path.slice(0, -1)) as Record<string | number, unknown>)[path[path.length - 1] as string | number] = value
}
function strings(value: unknown, path: Path, out: Path[]): void {
  if (typeof value === 'string') out.push(path)
  else if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) strings(child, [...path, Array.isArray(value) ? Number(key) : key], out)
}

interface Mould {
  type: string
  props: Props
  /** where a sentence or a link can carry a mark, and how much of the sentence is kept so that it still fits its field */
  places: { path: Path; keep: number | 'link' }[]
  /** where a link asks for an inquiry and may as well lead somewhere else */
  links: Path[]
}

const WORDS = /[a-z]{3}|[\u4e00-\u9fff]/i
const fits = (def: BlockDefinition, props: Props): boolean => {
  const { _variant, ...own } = props
  return def.props.safeParse(own).success
}

const moulds = new Map<string, Mould>()
function mouldOf(def: BlockDefinition, locale: LargeLocale, variant: string | undefined, pictures: readonly string[]): Mould {
  const key = [def.type, locale, variant, pictures.length].join('|')
  const known = moulds.get(key)
  if (known) return known
  const { _variant, ...props } = sampleProps(def, locale)
  let picture = 0
  const own = JSON.parse(JSON.stringify(props), (name, value) =>
    name === 'assetId' && pictures.length > 0 ? pictures[picture++ % pictures.length] : value,
  ) as Props
  for (const slot of def.slots ?? []) own[slot] = []
  const look = variant ?? (_variant as string | undefined)
  const found: Path[] = []
  strings(own, [], found)
  const places: Mould['places'] = []
  for (const path of found) {
    const name = path[path.length - 1]
    const text = at(own, path) as string
    if (name === 'assetId' || name === 'alt' || !WORDS.test(text)) continue
    const room = [' x00qz00', 'https://links.example/u00qz00']
    const attempt = (next: string): boolean => {
      put(own, path, next)
      const ok = fits(def, own)
      put(own, path, text)
      return ok
    }
    if (name === 'href') {
      if (attempt(room[1] as string)) places.push({ path, keep: 'link' })
      continue
    }
    for (const keep of [text.length, text.length - 8, 12, 4, 0]) {
      if (keep < 0 || keep > text.length) continue
      if (attempt(text.slice(0, keep) + room[0])) {
        places.push({ path, keep })
        break
      }
    }
  }
  const links = found.flatMap((path) => {
    const link = path.slice(0, -1)
    if (path.at(-1) !== 'kind' || at(own, path) !== 'inquiry') return []
    put(own, link, { kind: 'url', href: 'https://links.example/' })
    const ok = fits(def, own)
    put(own, link, { kind: 'inquiry' })
    return ok ? [link] : []
  })
  const mould = { type: def.type, props: look ? { ...own, _variant: look } : own, places, links }
  moulds.set(key, mould)
  return mould
}

/** One part of the library: part number `n` of a page, in the look `look` of its kind */
export function libraryPart(type: string, n: number, locale: LargeLocale, look = 0, pictures: readonly string[] = [], wordy = false): Part {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`no block ${type}`)
  const looks = def.variants ?? []
  const mould = mouldOf(def, locale, looks[look % Math.max(1, looks.length)], pictures)
  const props = structuredClone(mould.props)
  for (const [place, { path, keep }] of mould.places.entries()) {
    const text = at(props, path) as string
    put(props, path, keep === 'link' ? `https://links.example/${mark('u', n, place)}` : `${text.slice(0, keep)} ${mark('x', n, place)}`.trim())
  }
  // in the samples nearly every link asks for an inquiry, so every other one is given a place of its own to lead to
  for (const [place, path] of mould.links.entries()) {
    if ((n + place) % 2 === 0) put(props, path, { kind: 'url', href: `https://links.example/${mark('u', n, 90 + place)}` })
  }
  const longer = LONGER[locale]
  let place = 40
  for (const [name, value] of Object.entries(props)) {
    const blocks = (value as { blocks?: unknown } | null)?.blocks
    if (!Array.isArray(blocks)) continue
    const more = Array.from({ length: wordy ? 24 : 4 + (n % 4) }, (_, k) => ({
      type: 'p',
      children: [{ text: `${longer[(n + k) % longer.length]} ${mark('x', n, place++)}` }],
    }))
    const link = { kind: 'url', href: `https://links.example/${mark('u', n, 80)}` }
    const onward = { type: 'p', children: [{ text: locale === 'en' ? 'Read the full terms' : '阅读完整条款', link }] }
    props[name] = { ...(value as object), blocks: [...blocks, ...more, onward] }
  }
  return { type, props: { ...props, id: `part-${n}`, _v: def.version } }
}

/** The kinds a large page is made of, in the order of the library */
export const LARGE_TYPES: readonly string[] = FULL_BLOCK_REGISTRY.list()
  .map((def) => def.type)
  .filter((type) => !ONCE_OR_NEVER.has(type))

export interface LargePageOptions {
  locale?: LargeLocale
  /** how many parts, nested ones counted */
  parts?: number
  types?: readonly string[]
  /** ids of pictures the site has; without them the pictures of the samples stay */
  pictures?: readonly string[]
  title?: string
  /** texts as long as a merchant who writes a lot makes them */
  wordy?: boolean
}

/** A page of exactly `parts` parts: a headline first, an inquiry form last, every seventh section a container of up to eight */
export function largePage({
  locale = 'en',
  parts = LARGE,
  types = LARGE_TYPES,
  pictures = [],
  title = 'Large page',
  wordy = false,
}: LargePageOptions = {}): PageData {
  let n = 0
  let kind = 0
  const part = (type: string, look = 0) => libraryPart(type, n++, locale, look, pictures, wordy)
  const next = () => {
    // running text is what most of a long page is
    if (n % 3 === 2) return part('RichText')
    const turn = kind++
    return part(types[turn % types.length] as string, Math.floor(turn / types.length))
  }
  const content: Part[] = [part('Hero')]
  for (let section = 1; n < parts - 1; section++) {
    const left = parts - 1 - n
    if (section % 7 !== 0 || left < 9) {
      content.push(next())
      continue
    }
    const shape = Math.floor(section / 7) % 3
    const outer = part(['Section', 'Grid', 'Columns'][shape] as string)
    if (shape === 0) {
      // three levels below the first: a section in which columns hold a grid of parts
      const columns = part('Columns')
      const grid = part('Grid')
      grid.props.items = [part('Heading'), part('TextRow')]
      columns.props.first = [grid]
      columns.props.second = [next()]
      outer.props.children = [part('Heading'), columns]
    } else if (shape === 1) outer.props.items = [next(), next(), next(), part('Icon')]
    else {
      outer.props.first = [part('Heading'), next()]
      outer.props.second = [part('Image'), part('Button')]
    }
    content.push(outer)
  }
  content.push(part('InquiryForm'))
  return { root: { props: { title, description: title } }, content } as unknown as PageData
}

export const slotsOf = (type: string): readonly string[] => FULL_BLOCK_REGISTRY.get(type)?.slots ?? []

export function countParts(page: PageData): { total: number; deepest: number; types: Set<string> } {
  const out = { total: 0, deepest: 0, types: new Set<string>() }
  walkBlocks(page, slotsOf, ({ block, depth }) => {
    out.total++
    out.deepest = Math.max(out.deepest, depth)
    out.types.add(block.type)
  })
  return out
}

/** `count` small parts next to each other */
export const row = (count: number, prefix = 'flat'): Part[] =>
  Array.from({ length: count }, (_, n) => ({ type: 'Heading', props: { id: `${prefix}-${n}`, _v: 1, text: `Heading ${n}`, level: 'h3', align: 'start' } }))

export const pageOf = (...content: object[]): PageData => ({ root: { props: { title: 'Page' } }, content }) as unknown as PageData

export const sectionOf = (id: string, children: readonly object[]): Part => ({
  type: 'Section',
  props: { id, _v: 1, background: 'default', width: 'container', padding: 'normal', children },
})

/** A chain of `levels` containers, one in the other, with one small part at the bottom: `levels` + 1 parts */
export const nest = (levels: number): Part => {
  let inner: Part = { type: 'Heading', props: { id: 'bottom', _v: 1, text: 'Bottom', level: 'h3', align: 'start' } }
  for (let level = levels; level > 0; level--) inner = sectionOf(`level-${level}`, [inner])
  return inner
}

export const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')
