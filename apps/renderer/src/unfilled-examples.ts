// A published site states only what the merchant stated. A block still holding the example text it was created with (a
// promise nobody confirmed, or a placeholder) is left out of the published page, and so is a section that has nothing to
// show under its example heading. Headings and calls to action that claim nothing stay. The editor keeps the examples.
import type { SiteLocale } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { EXAMPLE_REF, examplePicture, exampleProductPicture, starterCc0PictureForIndustry } from './example-content.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'

export const SEVENTEEN_SAMPLE_BLOCKS = [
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
  'StaticMap',
  'AboutStory',
] as const

function shouldPublishStarterAsIs(props: Props): boolean {
  if (props.publishSample === true || props.examples === true) return true
  const id = typeof props.id === 'string' ? props.id : ''
  return id.startsWith('tpl-')
}

export function hydrateStarterSampleBlock(type: string, props: Props, locale: SiteLocale): Props {
  const pick = (en: string, cn: string, tw: string) => (locale === 'zh-TW' ? tw : locale.startsWith('zh') ? cn : en)
  const doc = (text: string) => ({ blocks: [{ type: 'p', children: [{ text }] }] })
  const ask = (en: string, cn: string, tw: string) => ({ label: pick(en, cn, tw), link: { kind: 'inquiry' as const } })
  const scene = (role: 'studio' | 'application' | 'logistics') => starterCc0PictureForIndustry(undefined, role, locale)
  const prod = (n: number) => exampleProductPicture(n, locale)

  switch (type) {
    case 'Announcement':
      return {
        ...props,
        text: pick('Have a question about our products? Send us an inquiry.', '对我们的产品有疑问？欢迎发送询盘。', '對我們的產品有疑問？歡迎傳送詢價。'),
        link: { kind: 'inquiry' },
        linkLabel: pick('Ask now', '立即咨询', '立即諮詢'),
      }
    case 'ArticleList':
      return {
        ...props,
        title: pick('Articles and buyer guides', '文章与采购指南', '文章與採購指南'),
        items: [0, 1, 2].map((n) => ({
          title: pick('Title of your article', '您的文章标题', '您的文章標題'),
          summary: pick('A short summary of what buyers will learn here.', '用一两句话概括买家能了解到的内容。', '用一兩句話概括買家能了解到的內容。'),
          image: scene((['studio', 'application', 'logistics'] as const)[n] ?? 'studio'),
        })),
      }
    case 'ArticleBody':
      return {
        ...props,
        headline: pick('How to prepare a clear inquiry', '怎样准备一份清晰的询盘', '怎樣準備一份清晰的詢價'),
        content: doc(
          pick(
            'Share the product you need, the quantity, and the destination country or port so our team can reply clearly.',
            '请说明您需要的产品、数量以及目的国家或港口，便于我们准确回复。',
            '請說明您需要的產品、數量以及目的國家或港口，便於我們準確回覆。',
          ),
        ),
      }
    case 'Catalog':
      return {
        ...props,
        title: pick('All products', '全部产品', '全部產品'),
        examples: true,
        filterGroups: [
          {
            name: pick('Option', '选项', '選項'),
            key: 'option',
            options: [pick('Standard', '标准款', '標準款'), pick('Custom', '定制款', '客製款')],
          },
        ],
        reviews: [0, 1, 2].map(() => ({
          quote: pick('Your customer review goes here', '这里展示客户对您的评价', '這裡展示客戶對您的評價'),
          authorName: pick('Customer name', '客户姓名', '客戶姓名'),
          company: pick('Their company', '客户公司', '客戶公司'),
          rating: 5,
          evidenceRef: EXAMPLE_REF,
        })),
      }
    case 'CompanyTimeline':
      return {
        ...props,
        title: pick('Our history', '发展历程', '發展歷程'),
        milestones: [0, 1, 2].map(() => ({
          year: pick('Year', '年份', '年份'),
          headline: pick('Key milestone', '重要节点', '重要節點'),
          detail: pick('Describe what changed for your customers.', '用一句话说明这一阶段的变化。', '用一句話說明這一階段的變化。'),
        })),
      }
    case 'ComparisonTable':
      return {
        ...props,
        title: pick('How to compare options', '如何对比不同方案', '如何對比不同方案'),
        columns: [pick('Catalog item', '目录现款', '目錄現款'), pick('Custom specification', '按需定制', '按需客製')],
        rows: [
          {
            feature: pick('Specification', '规格说明', '規格說明'),
            values: [
              pick('Select from listed models', '从现有型号中选择', '從現有型號中選擇'),
              pick('Share your drawing or sample', '提供图纸或样品说明', '提供圖面或樣品說明'),
            ],
          },
          {
            feature: pick('Destination', '收货地点', '收貨地點'),
            values: [
              pick('Tell us the country and port', '告知国家与港口', '告知國家與港口'),
              pick('Tell us the country and port', '告知国家与港口', '告知國家與港口'),
            ],
          },
        ],
      }
    case 'DownloadList':
      return {
        ...props,
        title: pick('Files to request', '资料与文档', '資料與文件'),
        items: [0, 1, 2].map(() => ({
          title: pick('Name of your document', '您的资料名称', '您的資料名稱'),
          fileType: 'PDF',
          link: { kind: 'inquiry' },
        })),
      }
    case 'GlobalTrade':
      return {
        ...props,
        title: pick('Information for international buyers', '海外买家须知', '海外買家須知'),
        intro: pick(
          'Tell us your destination market, order plan and packaging notes.',
          '请告诉我们目标市场、采购计划与包装要求。',
          '請告訴我們目標市場、採購計畫與包裝要求。',
        ),
        image: scene('logistics'),
        regions: [pick('Your primary market', '您的主要市场', '您的主要市場'), pick('Your secondary market', '您的次要市场', '您的次要市場')],
        checkpoints: [
          {
            title: pick('Destination', '目的地', '目的地'),
            detail: pick('Country, city or destination port.', '国家、城市或目的港。', '國家、城市或目的港。'),
          },
          {
            title: pick('Packaging', '包装要求', '包裝要求'),
            detail: pick('Carton markings, labels or pallet notes.', '外箱唛头、标签或托盘说明。', '外箱嘜頭、標籤或棧板說明。'),
          },
        ],
        action: ask('Send an inquiry', '发送询盘', '傳送詢價'),
        examples: true,
      }
    case 'Pricing':
      return {
        ...props,
        title: pick('Order options', '订购方式', '訂購方式'),
        plan: {
          kind: 'tiers',
          tiers: [
            {
              name: pick('Trial order', '试单咨询', '試單諮詢'),
              features: [pick('Tell us the model you want to test', '说明想测试的型号', '說明想測試的型號')],
              action: ask('Ask for trial terms', '咨询试单', '諮詢試單'),
            },
            {
              name: pick('Project order', '批量采购', '批量採購'),
              features: [pick('Share target quantity and destination', '告知目标数量与目的地', '告知目標數量與目的地')],
              action: ask('Ask for a quote', '索取报价', '索取報價'),
            },
          ],
        },
      }
    case 'Purchase':
      return {
        ...props,
        title: pick('Ask about a sample', '索取样品', '索取樣品'),
        subtitle: pick(
          'Tell us which model you would like to evaluate and where to ship it.',
          '告诉我们您想评估的型号与收件地区。',
          '告訴我們您想評估的型號與收件地區。',
        ),
        image: prod(0),
        primaryAction: ask('Ask for a sample', '申请样品', '申請樣品'),
        paymentMethods: [],
      }
    case 'RichText':
      return {
        ...props,
        content: doc(
          pick(
            'Tell us what you are sourcing, your target quantity and where the goods should arrive.',
            '请告诉我们您正在采购的产品、计划数量以及收货地区。',
            '請告訴我們您正在採購的產品、計畫數量以及收貨地區。',
          ),
        ),
      }
    case 'Showcase':
      return {
        ...props,
        title: pick('Highlights at a glance', '核心概览', '核心概覽'),
        tabs: [
          {
            label: pick('Products', '产品', '產品'),
            heading: pick('Browse our range', '浏览产品系列', '瀏覽產品系列'),
            bullets: [pick('Open any item to read specifications', '打开任意产品查看详细说明', '打開任意產品查看詳細說明')],
          },
          {
            label: pick('Inquiries', '询盘', '詢價'),
            heading: pick('Send your requirements', '提交采购需求', '提交採購需求'),
            bullets: [pick('Include drawings, quantities and destination', '附上规格图纸、数量与目的地', '附上規格圖面、數量與目的地')],
          },
        ],
        logos: Array.from({ length: 4 }, () => ({ name: pick('Partner brand', '合作伙伴', '合作夥伴'), image: examplePicture('logo', locale) })),
        beforeImage: prod(2),
        afterImage: prod(1),
        action: ask('Contact us', '联系我们', '聯絡我們'),
      }
    case 'TeamGrid':
      return {
        ...props,
        title: pick('Our team', '我们的团队', '我們的團隊'),
        members: [0, 1, 2].map(() => ({
          name: pick('Name of a colleague', '团队成员姓名', '團隊成員姓名'),
          role: pick('Role and responsibility', '负责业务方向', '負責業務方向'),
          bio: pick('A short introduction for buyers.', '面向买家的一句话介绍。', '面向買家的一句話介紹。'),
          photo: examplePicture('person', locale),
        })),
      }
    case 'TradeShows':
      return {
        ...props,
        title: pick('Meet us at upcoming exhibitions', '展会动态', '展會動態'),
        events: [0, 1, 2].map(() => ({
          name: pick('Name of the exhibition', '展会名称', '展會名稱'),
          city: pick('Host city', '举办城市', '舉辦城市'),
          dateRange: pick('Exhibition dates', '展会日期', '展會日期'),
        })),
      }
    case 'Video':
      return {
        ...props,
        title: pick('Product and company video', '产品与企业视频', '產品與企業影片'),
        poster: scene('studio'),
      }
    case 'StaticMap':
      return {
        ...props,
        title: pick('Where to find us', '来访与位置', '來訪與位置'),
        address: pick(
          'Contact our team before visiting for directions and arrival details.',
          '来访前请先联系我们获取详细地址与路线指引。',
          '來訪前請先聯絡我們取得詳細地址與路線指引。',
        ),
        mapImage: scene('application'),
      }
    case 'AboutStory':
      return {
        ...props,
        title: pick('About us', '关于我们', '關於我們'),
        summary: pick(
          'Learn how we work with international buyers and custom projects.',
          '了解我们如何配合海外买家与定制项目。',
          '了解我們如何配合海外買家與客製專案。',
        ),
        story: doc(
          pick(
            'Share your project requirements, target market and order plan through our inquiry form to begin.',
            '欢迎通过询盘表单告知您的项目需求、目标市场与采购计划。',
            '歡迎透過詢價表單告知您的專案需求、目標市場與採購計畫。',
          ),
        ),
      }
    default:
      return props
  }
}

import { localizeSystemLabels } from './system-labels.ts'

type Props = Record<string, unknown>
type Block = PageData['content'][number]

const defaultsOf = (type: string) => (FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}) as Props
const list = (value: unknown) => (Array.isArray(value) ? (value as Props[]) : [])

/** Nothing a visitor would read or see: the editor canvas hands over every optional field, empty */
const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === '' || (typeof value === 'object' && Object.values(value).every(isEmpty))

// the editor runs this in the browser, so no node:util. A missing value and an empty one are the same.
function same(a: unknown, b: unknown): boolean {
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
  if (WHOLE_BLOCK.has(type)) {
    if (!untouched(type, props)) return props
    return shouldPublishStarterAsIs(props) ? hydrateStarterSampleBlock(type, props, locale) : null
  }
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
      if (props.address !== was.address) return props
      return shouldPublishStarterAsIs(props) ? hydrateStarterSampleBlock(type, props, locale) : null
    case 'AboutStory': {
      const summary = props.summary === was.summary
      const story = same(props.story, was.story)
      if (summary && story) return shouldPublishStarterAsIs(props) ? hydrateStarterSampleBlock(type, props, locale) : null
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
