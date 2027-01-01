// A published site states only what the merchant stated. A block still holding the example text it was created with (a
// promise nobody confirmed, or a placeholder) is left out of the published page, and so is a section that has nothing to
// show under its example heading. Headings and calls to action that claim nothing stay. The editor keeps the examples.
import type { SiteLocale } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import { localizeSystemLabels } from './system-labels.ts'

type Props = Record<string, unknown>
type Block = PageData['content'][number]

const defaultsOf = (type: string) => (FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}) as Props
const list = (value: unknown) => (Array.isArray(value) ? (value as Props[]) : [])

/** Nothing a visitor would read or see: the editor canvas hands over every optional field, empty */
const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === '' || (typeof value === 'object' && Object.values(value).every(isEmpty))

// the editor runs this in the browser, so no node:util. A missing value and an empty one are the same.
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || (isEmpty(a) && isEmpty(b))) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => same((a as Props)[key], (b as Props)[key]))
}

// how a block looks or behaves, and where it leads: none of it is the merchant saying something
const SETTINGS = new Set(['tone', 'columns', 'limit', 'showDate', 'width', 'highlightRecommended', 'showUnitRow', 'hostedCheckoutUrl'])

/** No words or media beyond what the block was created with */
function untouched(type: string, props: Props): boolean {
  const def = FULL_BLOCK_REGISTRY.get(type)
  const was = defaultsOf(type)
  // the announcement's link says nothing without its sentence, and the sentence is a promise
  if (type === 'Announcement') return same(props.text, was.text)
  // only the block's own fields: not its id, its variant, or what the canvas adds when it draws
  const fields = Object.keys((def?.props as { shape?: Props } | undefined)?.shape ?? was)
  return fields.every((key) => SETTINGS.has(key) || same(props[key], was[key]))
}

// sections that show nothing, or only examples, until the merchant adds to them
export const WHOLE_BLOCK = new Set([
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
    case 'Heading':
    case 'TextRow':
      return props.text === was.text ? null : props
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

/** A block the publish leaves out (`left`), or one with fields it does not publish as they are */
export type ExampleMark = { readonly id: string; readonly type: string; readonly left: boolean; readonly fields: readonly string[] }

function walk(blocks: readonly Block[], pageTitle: string, locale: SiteLocale, marks?: ExampleMark[]): Block[] {
  return blocks.flatMap((block) => {
    const own = block.props as Props
    let kept = published(block.type, own, pageTitle, locale)
    const props = { ...kept }
    if (kept && CONTAINERS.has(block.type)) {
      let had = 0
      let left = 0
      for (const key of CHILD_KEYS) {
        const children = props[key]
        if (!Array.isArray(children)) continue
        const stated = walk(children as Block[], pageTitle, locale, marks)
        had += children.length
        left += stated.length
        Object.assign(props, { [key]: stated })
      }
      // nothing but examples inside: the container would be an empty strip
      if (had && !left) kept = null
    }
    if (marks && !own.hidden) {
      const fields = kept && !CONTAINERS.has(block.type) ? Object.keys(kept).filter((key) => !same(kept?.[key], own[key])) : []
      if (!kept || fields.length) marks.push({ id: String(own.id), type: block.type, left: !kept, fields })
    }
    return kept ? [{ ...block, props: props as Block['props'] }] : []
  })
}

export function withoutUnfilledExamples(page: PageData, locale: SiteLocale): PageData {
  const copy = structuredClone(page)
  return { ...copy, content: walk(copy.content, String(copy.root.props.title ?? ''), locale) }
}

/** What `withoutUnfilledExamples` would leave out or rewrite in this page, for the editor and the publish notices */
export function exampleMarks(page: PageData, locale: SiteLocale): ExampleMark[] {
  // the publish compares after the platform's own wording is put in the page's language. Nothing is cloned: on the
  // editor canvas a container's slots are functions, and walk writes only into its own copies
  const copy = localizeSystemLabels(page, 'HOME', locale)
  const marks: ExampleMark[] = []
  walk(copy.content, String(copy.root.props.title ?? ''), locale, marks)
  return marks
}

// wording a block starts with that claims nothing: a Chinese page says it in Chinese until the merchant rewrites it
const PLAIN_WORDS: Readonly<Record<string, readonly [cn: string, tw: string]>> = {
  Home: ['首页', '首頁'],
  'Contact Us': ['联系我们', '聯絡我們'],
  'Contact us': ['联系我们', '聯絡我們'],
  'Send Message': ['发送留言', '傳送留言'],
  'Send us an inquiry': ['发送询盘', '傳送詢價'],
  'Send inquiry': ['发送询盘', '送出詢價'],
  'Send Request': ['提交需求', '提交需求'],
  'Need a quote?': ['需要报价？', '需要報價？'],
  'Get a quote': ['获取报价', '索取報價'],
  'Ready to start your project?': ['准备开始您的项目了吗？', '準備開始您的專案了嗎？'],
  'Get product news': ['订阅产品动态', '訂閱產品動態'],
  Subscribe: ['订阅', '訂閱'],
  'I agree to receive marketing emails. I can unsubscribe at any time.': ['我同意接收营销邮件，并可随时退订。', '我同意接收行銷郵件，並可隨時退訂。'],
  'By submitting this form you agree that we process your contact details to respond.': [
    '提交本表单即同意我们为回复您而处理您的联系方式。',
    '送出本表單即表示您同意我們為回覆您而處理您的聯絡方式。',
  ],
  'By submitting this form you agree that we process your details to answer your inquiry.': [
    '提交本表单即同意我们为回复询盘而处理您的信息。',
    '送出本表單即表示您同意我們為回覆詢價而處理您的資料。',
  ],
  Close: ['关闭', '關閉'],
  Open: ['打开', '打開'],
  'Quick Panel': ['快捷面板', '快捷面板'],
  'Chat on WhatsApp': ['通过 WhatsApp 联系', '透過 WhatsApp 聯絡'],
  Products: ['产品', '產品'],
  'Specs & files': ['规格与文件', '規格與檔案'],
  Contact: ['联系方式', '聯絡方式'],
}

/** Puts the wording a block was created with into the page's language; anything rewritten stays as written */
export function localizeDefaultWording(page: PageData, locale: SiteLocale): PageData {
  if (locale !== 'zh-CN' && locale !== 'zh-TW') return page
  const column = locale === 'zh-CN' ? 0 : 1
  const say = (value: unknown, was: unknown): unknown => {
    if (typeof value === 'string') return value === was ? (PLAIN_WORDS[value]?.[column] ?? value) : value
    if (Array.isArray(value)) return value.map((item, i) => say(item, list(was)[i]))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, say(item, (was as Props | undefined)?.[key])]))
  }
  const visit = (blocks: readonly Block[]): Block[] =>
    blocks.map((block) => {
      const props = say(block.props, defaultsOf(block.type)) as Props
      if (CONTAINERS.has(block.type)) {
        for (const key of CHILD_KEYS) if (Array.isArray(props[key])) Object.assign(props, { [key]: visit(props[key] as Block[]) })
      }
      return { ...block, props: props as Block['props'] }
    })
  return { ...page, content: visit(page.content) }
}

// what a template switch itself writes on the inquiry form
const STARTER_FORM_TITLES = new Set(['Request a Quote', '获取报价与工程方案'])

/** Whether the merchant has put any words or media of their own on the page */
export function hasMerchantContent(page: PageData): boolean {
  const wrote = (blocks: readonly Block[]): boolean =>
    blocks.some((block) => {
      const props = block.props as Props
      if (props.hidden) return false
      if (CONTAINERS.has(block.type)) return CHILD_KEYS.some((key) => Array.isArray(props[key]) && wrote(props[key] as Block[]))
      // a heading that repeats the page's name, and the form the page has to have, say nothing of the merchant's own
      if (block.type === 'PageHeader' && props.title === page.root.props.title) return false
      if (block.type === 'Hero' && props.headline === page.root.props.title) return false
      if (block.type === 'InquiryForm') return !STARTER_FORM_TITLES.has(String(props.title)) && !same(props.title, defaultsOf(block.type).title)
      return !untouched(block.type, props)
    })
  return wrote(page.content)
}

/** Questions the page editor starts a list of questions with, worded so that they can stand on a site as they are. */
export const SAMPLE_QUESTIONS = {
  en: {
    list: [
      { question: 'How do I ask for a quote?', answer: 'Fill in the inquiry form with the product, the quantity and the destination.' },
      { question: 'I have a drawing or a photo. What do I do with it?', answer: 'Mention it in your inquiry, with a short description.' },
    ],
    foldOut: [
      { question: 'What should I tell you?', answer: 'The product, the quantity and the country it goes to.' },
      { question: 'Can I ask about a product I do not see here?', answer: 'Yes. Describe it in the inquiry form, or add a photo link.' },
    ],
  },
  'zh-CN': {
    list: [
      { question: '怎样索取报价？', answer: '在询盘表单里填写产品、数量和目的地。' },
      { question: '有图纸或照片怎么办？', answer: '请在询盘里说明，并简单描述。' },
    ],
    foldOut: [
      { question: '需要告诉你们什么？', answer: '产品、数量和要送达的国家。' },
      { question: '这里没有的产品可以问吗？', answer: '可以。请在询盘表单里描述它，或附上图片链接。' },
    ],
  },
  'zh-TW': {
    list: [
      { question: '怎麼索取報價？', answer: '在詢價表單裡填寫產品、數量和目的地。' },
      { question: '有圖面或照片怎麼辦？', answer: '請在詢價裡說明，並簡單描述。' },
    ],
    foldOut: [
      { question: '需要告訴你們什麼？', answer: '產品、數量和要送達的國家。' },
      { question: '這裡沒有的產品可以問嗎？', answer: '可以。請在詢價表單裡描述它，或附上圖片連結。' },
    ],
  },
} as const
const SAMPLES = Object.values(SAMPLE_QUESTIONS).flatMap(({ list: asked, foldOut }) => [...asked, ...foldOut])

/**
 * The downloads page without the example questions it found in the site's blocks, or nothing when that leaves it empty:
 * then there is no page and no menu entry. The questions the editor starts with stay where the merchant put them, and make
 * no second page either.
 */
export function statedDownloadsFaq<T extends { readonly faqs?: readonly { question: string; answer: string }[]; readonly downloads?: readonly unknown[] }>(
  page: T | undefined,
): T | undefined {
  if (!page) return undefined
  const [example] = list(defaultsOf('Faq').items)
  const started = (faq: { question: string; answer: string }) => SAMPLES.some((s) => s.question === faq.question && s.answer === faq.answer)
  const faqs = (page.faqs ?? []).filter((faq) => faq.question !== example?.question && faq.answer !== 'Answer' && !started(faq))
  if (faqs.length === (page.faqs ?? []).length) return page
  return faqs.length || page.downloads?.length ? { ...page, faqs } : undefined
}
