// A page made before today's samples holds sections with the texts they were created with, which the publish leaves out.
// The editor shows today's sample for each such section the merchant has not touched; it is stored only when the page is saved.
import type { SiteLocale } from '@platform/core'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { sampleProps } from '@platform/renderer/section-samples'
import { WHOLE_BLOCK } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { type AnyBlock, deepEqual, isBlockLike } from './tree.ts'

type Props = Record<string, unknown>

// beside the whole sections above, those of which the publish leaves out a part
const OLD_TYPES = new Set([
  ...WHOLE_BLOCK,
  'AboutStory',
  'FeatureStrip',
  'Faq',
  'Accordion',
  'Tabs',
  'CaseStudies',
  'OemProcess',
  'SocialFollow',
  'SocialFeed',
  'Heading',
  'TextRow',
  'StaticMap',
])

// how a section looks, never what it says: these stay as the merchant chose them. Every other difference is the merchant's own.
const LOOKS = ['id', '_v', '_variant', '_style', '_motion', '_devices', '_place', 'hidden', 'look', 'tone']
const SETTINGS: Readonly<Record<string, readonly string[]>> = {
  ArticleList: ['columns', 'limit', 'showDate'],
  RichText: ['width'],
  ComparisonTable: ['highlightRecommended', 'showUnitRow'],
}

// a field the merchant emptied is the merchant's doing: only a key that is not stored at all is the same as no key
const asStored = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const same = (a: unknown, b: unknown) => deepEqual(asStored(a), asStored(b))

/** The sample that takes the place of an untouched old starter, or null when the section stays as it is */
function sampleFor(block: AnyBlock, locale: SiteLocale): Props | null {
  const def = FULL_BLOCK_REGISTRY.get(block.type)
  if (!def || !OLD_TYPES.has(block.type)) return null
  const was = def.defaults as Props
  const looks = new Set([...LOOKS, ...(SETTINGS[block.type] ?? [])])
  const untouched = Object.keys({ ...was, ...block.props }).every((key) => looks.has(key) || same(block.props[key], was[key]))
  if (!untouched) return null
  const chosen = Object.entries(block.props).filter(([key, value]) => looks.has(key) && !same(value, was[key]))
  return { ...sampleProps(def, locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en'), ...Object.fromEntries(chosen) }
}

/** The page with today's sample in place of every untouched old starter, and which sections those are. Nothing is written into `page`. */
export function replaceOldStarters(page: PageData, locale: SiteLocale): { page: PageData; replaced: { id: string; type: string }[] } {
  const replaced: { id: string; type: string }[] = []
  const walk = (blocks: readonly AnyBlock[]): AnyBlock[] =>
    blocks.map((block) => {
      const sample = sampleFor(block, locale)
      if (sample) {
        replaced.push({ id: String(block.props.id), type: block.type })
        return { ...block, props: sample }
      }
      const slots = (FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).filter((slot) => Array.isArray(block.props[slot]))
      if (slots.length === 0) return block
      const inside = Object.fromEntries(slots.map((slot) => [slot, walk(block.props[slot] as AnyBlock[])]))
      return { ...block, props: { ...block.props, ...inside } }
    })
  const content = walk(page.content as unknown as AnyBlock[])
  return replaced.length ? { page: { ...page, content: content as unknown as PageData['content'] }, replaced } : { page, replaced }
}

/** How many of the sections that were filled in are still on the page with their sample, where a visitor would see them */
export function samplesShown(page: PageData, locale: SiteLocale, replaced: readonly { id: string }[]): number {
  const filled = new Set(replaced.map((one) => one.id))
  // Undo brings the old starter back: that is no sample
  for (const one of replaceOldStarters(page, locale).replaced) filled.delete(one.id)
  const count = (blocks: readonly unknown[]): number =>
    blocks.filter(isBlockLike).reduce((sum, block) => {
      if (block.props.hidden) return sum
      const inside = Object.values(block.props).reduce<number>((n, value) => n + (Array.isArray(value) ? count(value) : 0), 0)
      return sum + inside + (filled.has(String(block.props.id)) ? 1 : 0)
    }, 0)
  return count(page.content)
}
