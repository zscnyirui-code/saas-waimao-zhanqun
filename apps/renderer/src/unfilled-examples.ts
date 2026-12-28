// A published site states only what the merchant stated. A block still holding the example text it was created with (a
// promise nobody confirmed, or a placeholder) is left out of the published page, and so is a section that has nothing to
// show under its example heading. Headings and calls to action that claim nothing stay. The editor keeps the examples.
import { isDeepStrictEqual } from 'node:util'
import type { SiteLocale } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'

type Props = Record<string, unknown>
type Block = PageData['content'][number]

const defaultsOf = (type: string) => (FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}) as Props
const list = (value: unknown) => (Array.isArray(value) ? (value as Props[]) : [])
const same = isDeepStrictEqual

/** Nothing but what the block was created with */
function untouched(type: string, props: Props): boolean {
  const { id: _id, _v, _variant, ...own } = props
  return same(own, defaultsOf(type))
}

// sections that show nothing, or only examples, until the merchant adds to them
const WHOLE_BLOCK = new Set([
  'Announcement',
  'ArticleList',
  'ArticleBody',
  'Catalog',
  'CompanyTimeline',
  'ComparisonTable',
  'DownloadList',
  'GlobalTrade',
  'Pricing',
  'Purchase',
  'RichText',
  'Showcase',
  'TeamGrid',
  'TradeShows',
  'Video',
])

/** The props to publish, or null to leave the block out. `keep` drops the entries of a list that are still examples. */
function keep(props: Props, key: string, isExample: (item: Props) => boolean): Props | null {
  const items = list(props[key])
  const own = items.filter((item) => !isExample(item))
  if (own.length === items.length) return props
  return own.length ? { ...props, [key]: own } : null
}

const SOCIAL_HOME = /^https:\/\/(www\.)?(linkedin|facebook|instagram|x|youtube|tiktok|pinterest)\.com\/?$/

const RECEIVED: Partial<Record<SiteLocale, string>> = {
  en: 'Thank you. We have received your inquiry.',
  'zh-CN': '感谢联系，我们已收到您的询盘。',
  'zh-TW': '感謝聯絡，我們已收到您的詢盤。',
}
const ABOUT_US: Partial<Record<SiteLocale, string>> = { en: 'About us', 'zh-CN': '关于我们', 'zh-TW': '關於我們' }
const SEND_REQUEST: Partial<Record<SiteLocale, string>> = { en: 'Send us a request', 'zh-CN': '提交需求', 'zh-TW': '提交需求' }
// the headline a template switch wrote before: the page's name followed by a claim about the company
const SOURCE_CLAIM = /\s*·\s*(Direct Export Manufacturing|源头工厂外贸直供)\s*$/

function published(type: string, props: Props, pageTitle: string, locale: SiteLocale): Props | null {
  if (WHOLE_BLOCK.has(type)) return untouched(type, props) ? null : props
  const was = defaultsOf(type)
  const word = (map: Partial<Record<SiteLocale, string>>) => map[locale] ?? (map.en as string)
  switch (type) {
    case 'Hero': {
      const headline = String(props.headline ?? '')
      if (headline === was.headline) return { ...props, headline: pageTitle }
      return SOURCE_CLAIM.test(headline) ? { ...props, headline: headline.replace(SOURCE_CLAIM, '') || pageTitle } : props
    }
    case 'PageHeader':
      return props.title === was.title ? { ...props, title: pageTitle } : props
    case 'InquiryForm':
      return props.successMessage === was.successMessage ? { ...props, successMessage: word(RECEIVED) } : props
    case 'Consult':
      return {
        ...props,
        ...(props.title === was.title ? { title: word(SEND_REQUEST) } : {}),
        ...(props.successMessage === was.successMessage ? { successMessage: word(RECEIVED) } : {}),
      }
    case 'FeatureStrip':
      return keep(props, 'items', (item) => list(was.items).some((example) => same(item, example)))
    case 'Faq': {
      const [example] = list(was.items)
      return keep(props, 'items', (item) => item.question === example?.question || same(item.answer, example?.answer))
    }
    case 'Accordion':
      return keep(props, 'items', (item) => same(item.body, list(was.items)[0]?.body))
    case 'Tabs':
      return keep(props, 'items', (item) => same(item.content, list(was.items)[0]?.content))
    case 'CaseStudies': {
      const [example] = list(was.items)
      return keep(props, 'items', (item) => item.title === example?.title || item.summary === example?.summary)
    }
    case 'OemProcess':
      return keep(props, 'steps', (step) => step.description === list(was.steps)[0]?.description)
    case 'SocialFollow':
      return keep(props, 'profiles', (profile) => SOCIAL_HOME.test(String(profile.url)))
    case 'SocialFeed':
      return keep(props, 'posts', (post) => SOCIAL_HOME.test(String(post.url)))
    case 'StaticMap':
      return props.address === was.address ? null : props
    case 'AboutStory': {
      const summary = props.summary === was.summary
      const story = same(props.story, was.story)
      if (summary && story) return null
      return {
        ...props,
        ...(props.title === was.title ? { title: word(ABOUT_US) } : {}),
        ...(summary ? { summary: '' } : {}),
        ...(story ? { story: { blocks: [] } } : {}),
      }
    }
    default:
      return props
  }
}

// the block lists a container block holds
const CHILD_KEYS = ['children', 'first', 'second', 'third', 'items'] as const
const CONTAINERS = new Set(['Section', 'Columns', 'Grid'])

function walk(blocks: readonly Block[], pageTitle: string, locale: SiteLocale): Block[] {
  return blocks.flatMap((block) => {
    const props = published(block.type, block.props as Props, pageTitle, locale)
    if (!props) return []
    if (CONTAINERS.has(block.type)) {
      for (const key of CHILD_KEYS) {
        if (Array.isArray(props[key])) Object.assign(props, { [key]: walk(props[key] as Block[], pageTitle, locale) })
      }
    }
    return [{ ...block, props: props as Block['props'] }]
  })
}

export function withoutUnfilledExamples(page: PageData, locale: SiteLocale): PageData {
  const copy = structuredClone(page)
  return { ...copy, content: walk(copy.content, String(copy.root.props.title ?? ''), locale) }
}

/**
 * The downloads page without the example questions it found in the site's blocks, or nothing when that leaves it empty:
 * then there is no page and no menu entry.
 */
export function statedDownloadsFaq<T extends { readonly faqs?: readonly { question: string; answer: string }[]; readonly downloads?: readonly unknown[] }>(
  page: T | undefined,
): T | undefined {
  if (!page) return undefined
  const [example] = list(defaultsOf('Faq').items)
  const faqs = (page.faqs ?? []).filter((faq) => faq.question !== example?.question && faq.answer !== 'Answer')
  if (faqs.length === (page.faqs ?? []).length) return page
  return faqs.length || page.downloads?.length ? { ...page, faqs } : undefined
}
