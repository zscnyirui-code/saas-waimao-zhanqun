// The sections a merchant can add: what each is called in plain words, where it is listed, and the content it comes with.
//
// Every section starts with sample content that goes on the page and is published as it is. It says what holds for any
// shop ("tell us what you need"), or it names what goes there ("Your customer's review goes here"). It never passes for a
// fact about this shop: no name, certificate, figure, price or promise. Fields that take only a confirmed fact stay empty
// and `examples` has the block draw fixed words instead (example-content.ts in the renderer).
// A block's own `defaults` stay as they are: they are how the publish recognises an example nobody has touched.
import { EXAMPLE_REF, type ExampleDrawing, examplePicture, exampleProductPicture, exampleWord } from '@platform/renderer/example-content'
import { SAMPLE_QUESTIONS } from '@platform/renderer/unfilled-examples'
import type { BlockDefinition } from '@platform/sitespec'
import type { EditorMediaAsset } from './factual-photo-guard.ts'
import type { EditorLocale } from './fields.tsx'
import { TRADITIONAL } from './section-catalog-tw.ts'

type Props = Record<string, unknown>
type Words = readonly [en: string, zh: string]

export const SECTION_CATEGORIES = [
  ['top', 'Carousel and headline', '轮播与大图'],
  ['products', 'Products', '产品'],
  ['text', 'Text and pictures', '图文'],
  ['categories', 'Categories', '产品分类'],
  ['notice', 'Announcement', '公告'],
  ['contact', 'Support and inquiries', '客服与询盘'],
  ['company', 'About your company', '公司介绍'],
  ['layout', 'Side by side and spacing', '并排与留白'],
  ['more', 'More', '更多'],
] as const satisfies readonly (readonly [string, string, string])[]
export type SectionCategory = (typeof SECTION_CATEGORIES)[number][0]

/** What a section starts with that the merchant will want to replace */
export type SectionNeeds = 'pictures' | 'products' | 'own'

const SECTIONS: Readonly<Record<string, readonly [SectionCategory, en: string, zh: string, needs?: SectionNeeds]>> = {
  Hero: ['top', 'Carousel or big picture', '轮播大图'],
  PageHeader: ['top', 'Page title', '页面标题'],

  ProductGrid: ['products', 'Products', '产品列表', 'products'],
  RelatedProducts: ['products', 'Products you pick', '精选产品', 'products'],
  ProductGallery: ['products', 'Product pictures', '产品图片', 'pictures'],
  Catalog: ['products', 'Product list with filters', '可筛选的产品目录', 'own'],
  SpecTable: ['products', 'Product details table', '产品参数表', 'own'],
  VariantSelector: ['products', 'Colors and sizes', '颜色与规格', 'own'],
  ComparisonTable: ['products', 'Comparison', '对比表'],
  Purchase: ['products', 'Ask for a sample', '索取样品'],
  Pricing: ['products', 'Order options', '订购方式'],
  DownloadList: ['products', 'Files to download', '资料下载', 'own'],

  RichText: ['text', 'Text', '文字'],
  Image: ['text', 'Picture', '图片', 'pictures'],
  Video: ['text', 'Video', '视频', 'own'],
  Heading: ['text', 'Heading', '标题'],
  TextRow: ['text', 'One line of text', '一行文字'],
  Button: ['text', 'Button', '按钮'],
  Icon: ['text', 'Icon', '图标'],
  Accordion: ['text', 'Fold-out text', '折叠文字'],
  Tabs: ['text', 'Text in tabs', '标签页文字'],
  DataTable: ['text', 'Table', '表格'],
  ArticleBody: ['text', 'Article', '文章'],
  ArticleList: ['text', 'List of articles', '文章列表', 'own'],
  SocialFeed: ['text', 'Social media posts', '社媒动态', 'own'],

  CategoryGrid: ['categories', 'Product categories', '产品分类', 'products'],

  Announcement: ['notice', 'Announcement bar', '公告条'],
  OverlayPanel: ['notice', 'Pop-up window', '弹出窗口'],

  InquiryForm: ['contact', 'Inquiry form', '询盘表单'],
  ContactForm: ['contact', 'Contact form', '联系表单'],
  Consult: ['contact', 'Talk to us', '咨询我们'],
  CtaBanner: ['contact', 'Invitation to contact you', '联系邀请'],
  InquiryBar: ['contact', 'Inquiry bar at the bottom', '底部询盘条'],
  WhatsAppButton: ['contact', 'WhatsApp button', 'WhatsApp 按钮'],
  ChatLauncher: ['contact', 'Chat with visitors', '在线客服'],
  InquiryCart: ['contact', 'Inquiry list', '询盘清单'],
  Faq: ['contact', 'Questions and answers', '常见问题'],
  Subscribe: ['contact', 'Newsletter sign-up', '订阅动态'],
  SocialFollow: ['contact', 'Your social media pages', '社媒主页', 'own'],
  ShareBar: ['contact', 'Share buttons', '分享按钮'],

  FeatureStrip: ['company', 'Short highlights', '要点展示'],
  AboutStory: ['company', 'About us', '关于我们'],
  OemProcess: ['company', 'Custom orders, step by step', '定制步骤'],
  GlobalTrade: ['company', 'Export orders', '出口订单'],
  StaticMap: ['company', 'Where to find you', '公司位置'],
  Showcase: ['company', 'Highlights in tabs', '标签页亮点'],
  FactoryStats: ['company', 'Your numbers', '公司数字', 'own'],
  CertificateWall: ['company', 'Certificates', '证书', 'own'],
  FactoryGallery: ['company', 'Factory pictures', '工厂图片', 'own'],
  CompanyTimeline: ['company', 'Company history', '发展历程', 'own'],
  TeamGrid: ['company', 'Your team', '团队', 'own'],
  CustomerLogos: ['company', 'Customer logos', '客户标志', 'own'],
  Testimonials: ['company', 'What customers say', '客户评价', 'own'],
  CaseStudies: ['company', 'Customer stories', '客户案例', 'own'],
  TradeShows: ['company', 'Trade shows', '展会', 'own'],

  Columns: ['layout', 'Side by side', '左右并排'],
  Grid: ['layout', 'Several in a row', '多个并排'],
  Section: ['layout', 'Area with a background', '带底色的区域'],
  Spacer: ['layout', 'Empty space', '留白'],
  Divider: ['layout', 'Line', '分隔线'],

  Header: ['more', 'Extra top bar', '附加顶栏'],
  Footer: ['more', 'Extra bottom bar', '附加底栏'],
  Breadcrumb: ['more', 'Path to this page', '页面路径'],
  UtilityMessage: ['more', 'Short message with a button', '提示与按钮'],
  AiDisclosureBadge: ['more', 'Note about AI content', 'AI 内容说明'],
  LegalDocument: ['more', 'Legal text', '法律文本'],
  CookieNotice: ['more', 'Cookie note', 'Cookie 说明'],
}

/** Every type in the library, in the order it is listed */
export const SECTION_TYPES: readonly string[] = Object.keys(SECTIONS)

export const sectionCategory = (type: string): SectionCategory => SECTIONS[type]?.[0] ?? 'more'
export const sectionNeeds = (type: string): SectionNeeds | undefined => SECTIONS[type]?.[3]

/** The plain name of a section for the editor's own screens */
export function sectionName(type: string, locale: EditorLocale): string {
  const section = SECTIONS[type]
  return section ? section[locale === 'zh-CN' ? 2 : 1] : type
}

export const NEEDS_NOTE: Record<SectionNeeds, Record<EditorLocale, string>> = {
  pictures: { en: 'Comes with example pictures', 'zh-CN': '自带示例图片' },
  products: { en: 'Shows your products once you have some', 'zh-CN': '有产品后显示您的产品' },
  own: { en: 'Comes with examples to replace', 'zh-CN': '自带示例，之后换成您的内容' },
}

/** A picture of the merchant's library that a section can start with */
export interface SectionPicture {
  assetId: string
  alt: string
}

const PICTURE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/**
 * Photos of the merchant's own products that buyers may already see. Nothing else is put on a page unasked: a scan or a
 * document can be in the library too, and a picture made with AI may not stand for a product.
 */
export function startingPictures(assets: readonly EditorMediaAsset[] | undefined): SectionPicture[] {
  return (assets ?? [])
    .filter(
      (asset) =>
        asset.publicReady === true &&
        Boolean(asset.skuCode) &&
        (asset.origin === 'UPLOADED' || asset.origin === 'MERCHANT_UPLOAD') &&
        PICTURE_ID.test(asset.assetId),
    )
    .slice(0, 6)
    .map((asset) => ({ assetId: asset.assetId, alt: (asset.alt ?? '').slice(0, 200) }))
}

/** The languages with samples. The page editor edits the first two; a site started from a template can also be in the third. */
export type SampleLocale = EditorLocale | 'zh-TW'
const inLanguage = (locale: SampleLocale, en: string, zh: string): string => (locale === 'en' ? en : locale === 'zh-TW' ? (TRADITIONAL[zh] ?? zh) : zh)

const INQUIRY = { kind: 'inquiry' } as const

/** Stand in the place of a category of the shop until it has one */
const EXAMPLE_CATEGORY_IDS = [1, 2, 3].map((n) => `00000000-0000-4000-8000-0000000ca00${n}`)
export const isExampleCategory = (item: unknown): boolean => EXAMPLE_CATEGORY_IDS.includes(String((item as { categoryId?: unknown } | null)?.categoryId))

/** The heading over the shop's categories */
const categoriesTitle = (locale: SampleLocale): string => inLanguage(locale, 'Product categories', '产品分类')

function samples(locale: SampleLocale, pictures: readonly SectionPicture[]): Readonly<Record<string, Props>> {
  const w = (...[en, zh]: Words) => inLanguage(locale, en, zh)
  const p = (...words: Words) => ({ type: 'p', children: [{ text: w(...words) }] })
  const h = (...words: Words) => ({ type: 'h', level: 3, children: [{ text: w(...words) }] })
  const ul = (...items: Words[]) => ({ type: 'ul', items: items.map((words) => [{ text: w(...words) }]) })
  const doc = (...blocks: object[]) => ({ blocks })
  const ask = (...words: Words) => ({ label: w(...words), link: INQUIRY })
  const heading = (level: 'h2' | 'h3', ...words: Words) => ({ type: 'Heading', props: { text: w(...words), level, align: 'start' } })
  const line = (icon: string, ...words: Words) => ({ type: 'TextRow', props: { text: w(...words), icon, align: 'start' } })

  const consent = w('By submitting this form you agree that we process your contact details to respond.', '提交本表单即同意我们为回复您而处理您的联系方式。')
  const received = w('Thank you. We have received your message.', '感谢联系，我们已收到您的留言。')
  const [first, second] = pictures
  const asked = SAMPLE_QUESTIONS[locale]
  const plain = (text: string) => doc({ type: 'p', children: [{ text }] })
  const drawn = (drawing: ExampleDrawing) => examplePicture(drawing, locale)
  const product = (n: number) => exampleProductPicture(n, locale)
  const three = <T>(make: (n: number) => T): T[] => [0, 1, 2].map(make)
  const color = w('Color', '颜色')
  const colors = [w('First color', '第一种颜色'), w('Second color', '第二种颜色'), w('Third color', '第三种颜色')]
  const said = {
    quote: w('Your customer’s review goes here', '这里放客户对您的评价'),
    authorName: w('Customer name', '客户姓名'),
    company: w('Their company', '客户公司'),
  }

  return {
    Hero: {
      headline: w('Tell us what you are looking for', '告诉我们您在找什么'),
      subheadline: w('Browse our products, or send us your drawing, quantity and questions.', '浏览我们的产品，或把图纸、数量和问题发给我们。'),
      primaryAction: ask('Send an inquiry', '发送询盘'),
      media:
        first && !second
          ? { kind: 'image', image: first }
          : { kind: 'carousel', images: first ? pictures.slice(0, 4) : [drawn('evening'), drawn('harbor'), drawn('hall')] },
    },
    PageHeader: {
      title: w('Welcome', '欢迎'),
      intro: w('Look around, and ask us anything you would like to know.', '随意看看，想了解什么都可以问我们。'),
      image: first ?? drawn('landscape'),
    },

    ProductGrid: { title: w('Our products', '我们的产品'), examples: true },
    RelatedProducts: { title: w('You may also like', '您可能还喜欢'), examples: true },
    ProductGallery: { title: w('Product pictures', '产品图片'), images: first ? [...pictures] : three(product), examples: true },
    Catalog: {
      title: w('All products', '全部产品'),
      examples: true,
      filterGroups: [{ name: color, key: 'color', options: colors.slice(0, 2) }],
      reviews: three(() => ({ ...said, rating: 5, evidenceRef: EXAMPLE_REF })),
      currentPage: 1,
      totalPages: 3,
      suggestions: [w('Another word', '换个词')],
      emptyAction: ask('Contact us', '联系我们'),
    },
    SpecTable: { title: w('Product details', '产品参数'), examples: true },
    VariantSelector: {
      title: w('Choose a color', '选择颜色'),
      attributeLabel: color,
      options: colors.map((label, n) => ({ code: `color-${'abc'[n]}`, label })),
    },
    DownloadList: {
      title: w('Files to download', '资料下载'),
      items: three(() => ({ title: w('Name of your file', '您的文件名称'), fileType: 'PDF', link: INQUIRY })),
    },
    ComparisonTable: {
      title: w('What to send us', '需要提供的信息'),
      columns: [w('A product from this site', '本站产品'), w('A custom product', '定制产品')],
      rows: [
        { feature: w('Product', '产品'), values: [w('Name or model', '名称或型号'), w('Drawing or photo', '图纸或照片')] },
        { feature: w('Quantity', '数量'), values: [w('How many you need', '需要多少'), w('How many you plan to order', '计划订多少')] },
        { feature: w('Delivery', '交货'), values: [w('Country and city', '国家和城市'), w('Country and city', '国家和城市')] },
      ],
    },
    Purchase: {
      title: w('Ask about a sample', '咨询样品'),
      subtitle: w('Tell us which product you want to try and where to send it.', '告诉我们想试哪款产品、寄到哪里。'),
      terms: [
        { title: w('Product', '产品'), detail: w('Tell us the product, color and size.', '告诉我们产品、颜色和尺寸。') },
        { title: w('Address', '地址'), detail: w('Tell us the country and city.', '告诉我们国家和城市。') },
      ],
      steps: [
        { label: w('Choose a product', '选择产品'), status: 'upcoming' },
        { label: w('Send your request', '提交需求'), status: 'upcoming' },
      ],
      paymentMethods: [],
      paymentSafetyNote: undefined,
      primaryAction: ask('Ask for a sample', '索取样品'),
      image: product(0),
      options: [{ label: color, values: colors.slice(0, 2) }],
    },
    Pricing: {
      title: w('How would you like to order?', '您想怎样订购？'),
      plan: {
        kind: 'tiers',
        tiers: [
          {
            name: w('A few pieces', '少量'),
            features: [w('Tell us the product', '告诉我们产品'), w('Ask for the current price', '询问当前价格')],
            action: ask('Ask for a price', '询问价格'),
          },
          {
            name: w('A larger quantity', '批量'),
            features: [w('Tell us the quantity', '告诉我们数量'), w('Ask for a quote', '索取报价')],
            action: ask('Ask for a quote', '索取报价'),
          },
        ],
      },
    },

    RichText: {
      content: doc(
        h('Looking for something in particular?', '在找特定的产品？'),
        p(
          'Tell us what you need it for, how many you need and where it should go. A photo or a drawing helps too.',
          '告诉我们用途、数量和目的地。附上照片或图纸会更清楚。',
        ),
      ),
    },
    Image: { image: first ?? drawn('landscape'), aspect: '4:3' },
    Video: { title: w('Your video', '您的视频'), poster: drawn('landscape') },
    Heading: { text: w('Have a look around', '欢迎浏览') },
    TextRow: { text: w('Send us your questions with the inquiry form.', '有问题请通过询盘表单告诉我们。') },
    Button: { action: ask('Contact us', '联系我们') },
    Accordion: {
      title: w('Before you write to us', '联系我们之前'),
      items: asked.foldOut.map(({ question, answer }, n) => ({ heading: question, body: plain(answer), ...(n === 0 ? { defaultOpen: true } : {}) })),
    },
    Tabs: {
      title: w('How can we help?', '需要什么帮助？'),
      items: [
        {
          label: w('Find a product', '找产品'),
          content: doc(p('Tell us the model, or describe what it should do.', '告诉我们型号，或描述它的用途。')),
        },
        { label: w('Ask for a quote', '索取报价'), content: doc(p('Tell us the quantity and the destination.', '告诉我们数量和目的地。')) },
        { label: w('Something else', '其他问题'), content: doc(p('Write to us with the inquiry form.', '请通过询盘表单给我们留言。')) },
      ],
    },
    DataTable: {
      title: w('What to put in your inquiry', '询盘里写什么'),
      headers: [w('Tell us', '请告诉我们'), w('For example', '例如')],
      rows: [
        [w('Product', '产品'), w('Name, model or a photo', '名称、型号或照片')],
        [w('Quantity', '数量'), w('Pieces or cartons', '件数或箱数')],
        [w('Destination', '目的地'), w('Country and city or port', '国家、城市或港口')],
      ],
    },
    ArticleBody: {
      headline: w('How to write a clear inquiry', '怎样写清楚一份询盘'),
      content: doc(
        p('A few details make it easier to understand what you need.', '写清几个细节，更容易说明您的需求。'),
        ul(
          ['The product, or a photo of something similar', '产品名称，或类似产品的照片'],
          ['How many you need', '需要的数量'],
          ['The country and city it goes to', '要送达的国家和城市'],
          ['Anything special, such as a color, a size or packaging', '特殊要求，例如颜色、尺寸或包装'],
        ),
      ),
    },

    ArticleList: {
      title: w('Articles', '文章'),
      items: three((n) => ({
        title: w('Title of your article', '您的文章标题'),
        summary: w('What it is about, in a sentence or two.', '用一两句话说明内容。'),
        image: [drawn('landscape'), product(1), product(2)][n],
      })),
    },
    SocialFeed: {
      title: w('Latest posts', '最新动态'),
      posts: three((n) => ({
        network: 'instagram',
        url: 'https://example.com/your-post',
        caption: w('Text of your post', '您的帖子文字'),
        cover: [product(0), drawn('landscape'), product(1)][n],
      })),
    },

    CategoryGrid: {
      title: categoriesTitle(locale),
      items: EXAMPLE_CATEGORY_IDS.map((categoryId, n) => ({ categoryId, name: w('Category name', '分类名称'), image: product(n) })),
    },

    Announcement: {
      text: w('Have a question? Send us a message.', '有问题？给我们留言。'),
      link: INQUIRY,
      linkLabel: w('Ask now', '立即咨询'),
    },
    OverlayPanel: {
      title: w('How can we help?', '需要什么帮助？'),
      triggerLabel: w('Need help?', '需要帮助？'),
      closeLabel: w('Close', '关闭'),
      items: [{ label: w('Send an inquiry', '发送询盘'), link: INQUIRY, image: drawn('landscape') }],
      currencies: [],
    },

    InquiryForm: {
      title: w('Send us an inquiry', '发送询盘'),
      submitLabel: w('Send inquiry', '发送询盘'),
      successMessage: w('Thank you. We have received your inquiry.', '感谢联系，我们已收到您的询盘。'),
      consentText: w(
        'By submitting this form you agree that we process your details to answer your inquiry.',
        '提交本表单即同意我们为回复询盘而处理您的信息。',
      ),
    },
    ContactForm: { title: w('Contact us', '联系我们'), submitLabel: w('Send message', '发送留言'), consentText: consent },
    Consult: {
      title: w('Talk to us', '咨询我们'),
      submitLabel: w('Write to us', '给我们留言'),
      consentText: consent,
      successMessage: received,
      wizardSteps: [w('Products', '产品'), w('Details', '细节'), w('Contact', '联系方式')],
      salesReps: three(() => ({
        name: w('Name of a colleague', '同事姓名'),
        region: w('Their region', '负责地区'),
        languages: w('Languages they speak', '会说的语言'),
        hours: w('When to reach them', '方便联系的时间'),
        photo: drawn('person'),
      })),
      slots: [w('Morning', '上午'), w('Afternoon', '下午')],
    },
    CtaBanner: {
      headline: w('Have a project in mind?', '有项目计划？'),
      text: w('Tell us what you need and ask for a quote.', '告诉我们您的需求，索取报价。'),
      action: ask('Contact us', '联系我们'),
    },
    InquiryBar: { text: w('Need a quote?', '需要报价？'), buttonLabel: w('Ask for a quote', '获取报价') },
    WhatsAppButton: { label: w('Chat on WhatsApp', '通过 WhatsApp 联系') },
    ChatLauncher: {
      title: w('Ask our AI assistant', '问问我们的 AI 助手'),
      intro: w('Type your question about a product or an order here.', '在这里输入您关于产品或订单的问题。'),
      buttonLabel: w('Start a chat', '开始对话'),
    },
    InquiryCart: {
      title: w('Your inquiry list', '询盘清单'),
      emptyText: w('Add products to ask about them together.', '加入产品，一起询价。'),
      submitLabel: w('Ask for a quote', '获取报价'),
      consentText: consent,
    },
    Faq: {
      title: w('Questions and answers', '常见问题'),
      items: asked.list.map(({ question, answer }) => ({ question, answer: plain(answer) })),
    },
    Subscribe: {
      title: w('Get product news', '订阅产品动态'),
      buttonLabel: w('Subscribe', '订阅'),
      consentText: w('I agree to receive marketing emails. I can unsubscribe at any time.', '我同意接收营销邮件，并可随时退订。'),
      successMessage: w('Thanks for subscribing.', '感谢订阅。'),
    },
    SocialFollow: {
      title: w('Follow us', '关注我们'),
      profiles: ['linkedin', 'facebook', 'youtube'].map((network) => ({ network, url: 'https://example.com/your-page' })),
    },
    ShareBar: { label: w('Share this page', '分享本页') },

    FeatureStrip: {
      items: [
        { icon: 'lightbulb', title: w('Share your idea', '说说您的想法'), text: w('Tell us what the product is for.', '告诉我们产品的用途。') },
        { icon: 'ruler', title: w('Give the details', '提供细节'), text: w('Size, color, quantity and destination.', '尺寸、颜色、数量和目的地。') },
        { icon: 'package', title: w('Ask for a quote', '索取报价'), text: w('Send everything in one inquiry.', '在一份询盘里一起发送。') },
      ],
    },
    AboutStory: {
      title: w('About us', '关于我们'),
      summary: w('Get to know us, see our products and ask us anything.', '了解我们，看看产品，有问题随时问。'),
      story: doc(
        p(
          'Tell us about your project: what you need, how many, and where it should go. The inquiry form is the easiest way to start.',
          '说说您的项目：需要什么、要多少、送到哪里。从询盘表单开始最方便。',
        ),
      ),
    },
    OemProcess: {
      title: w('How to start a custom order', '怎样开始定制'),
      showLeadTime: false,
      steps: [
        {
          stepNumber: 1,
          title: w('Describe the product', '描述产品'),
          description: w('Tell us what it is for and what it should look like.', '告诉我们它的用途和外观。'),
        },
        {
          stepNumber: 2,
          title: w('Add the details', '补充细节'),
          description: w('Size, material, color, quantity and packaging.', '尺寸、材料、颜色、数量和包装。'),
        },
        {
          stepNumber: 3,
          title: w('Ask for a quote', '索取报价'),
          description: w('Send it all with the inquiry form.', '通过询盘表单一起发送。'),
        },
      ],
    },
    GlobalTrade: {
      _variant: 'packaging-shipping',
      // over regions, certificates, a factory picture or a list of steps, depending on the look
      title: w('For buyers abroad', '写给海外买家'),
      intro: w('What you can look at here, and what to tell us.', '您可以在这里了解什么，需要告诉我们什么。'),
      checkpoints: [
        { title: w('Destination', '目的地'), detail: w('The country, and the city or port.', '国家，以及城市或港口。') },
        { title: w('Quantity', '数量'), detail: w('How many you need now, and how many later.', '现在需要多少，以后需要多少。') },
        { title: w('Packaging', '包装'), detail: w('Any label, box or marking you need.', '需要的标签、包装盒或唛头。') },
      ],
      action: ask('Send an inquiry', '发送询盘'),
      image: drawn('landscape'),
      regions: [w('Your first market', '您的第一个市场'), w('Your second market', '您的第二个市场'), w('Your third market', '您的第三个市场')],
      configOptions: [{ label: color, choices: colors.slice(0, 2) }],
      consentText: consent,
      examples: true,
    },
    StaticMap: {
      title: w('Visit us', '来访'),
      address: w('Write to us before you come, and ask for the address and directions.', '来访前请先联系我们，询问地址和路线。'),
    },
    Showcase: {
      _variant: 'tabs',
      title: w('Find your way around', '快速了解'),
      tabs: [
        {
          label: w('Products', '产品'),
          heading: w('See what we offer', '看看我们的产品'),
          bullets: [w('Open a product to read its details', '打开产品查看详情'), w('Ask about any product you like', '对任何产品都可以咨询')],
        },
        {
          label: w('Contact', '联系'),
          heading: w('Write to us', '给我们留言'),
          bullets: [w('Use the inquiry form on this site', '使用本站的询盘表单')],
        },
      ],
      logos: Array.from({ length: 6 }, () => ({ name: w('Brand name', '品牌名称'), image: drawn('logo') })),
      beforeImage: product(2),
      afterImage: product(1),
      beforeLabel: w('Before', '之前'),
      afterLabel: w('After', '之后'),
      eventDateIso: w('Date of your event', '您的活动日期'),
      eventLocation: w('Where it takes place', '活动地点'),
      awards: three(() => ({ year: w('Year', '年份'), title: w('Name of the award', '奖项名称'), issuer: w('Who gave it', '颁奖方') })),
      quote: said.quote,
      author: said.authorName,
      action: ask('Contact us', '联系我们'),
    },
    FactoryStats: { title: w('In numbers', '用数字说话'), examples: true },
    CertificateWall: { title: w('Our certificates', '我们的证书'), examples: true },
    FactoryGallery: {
      title: w('Our factory', '我们的工厂'),
      examples: true,
      items: three((n) => ({ image: [drawn('landscape'), product(2), product(0)][n], caption: w('What this picture shows', '这张图片展示什么') })),
    },
    CompanyTimeline: {
      title: w('Our history', '发展历程'),
      milestones: three(() => ({
        year: w('Year', '年份'),
        headline: w('What happened', '发生了什么'),
        detail: w('Why it mattered, in one line.', '用一句话说明为什么重要。'),
      })),
    },
    TeamGrid: {
      title: w('Our team', '我们的团队'),
      members: three(() => ({
        name: w('Name of a colleague', '同事姓名'),
        role: w('What they do', '负责什么'),
        bio: w('One line about them.', '一句话介绍。'),
        photo: drawn('person'),
      })),
    },
    CustomerLogos: {
      title: w('Our customers', '我们的客户'),
      examples: true,
      items: Array.from({ length: 4 }, () => ({ partnerName: w('Customer name', '客户名称'), logo: drawn('logo'), consentRef: EXAMPLE_REF })),
    },
    Testimonials: { title: w('What customers say', '客户评价'), items: three(() => ({ ...said, evidenceRef: EXAMPLE_REF })) },
    CaseStudies: {
      title: w('Customer stories', '客户案例'),
      items: three((n) => ({
        title: w('Name of the project', '项目名称'),
        summary: w('What the customer needed, and what you made for them.', '客户需要什么，您为他们做了什么。'),
        image: product(n),
        results: [],
      })),
    },
    TradeShows: {
      title: w('Meet us at a trade show', '展会上见'),
      events: three(() => ({ name: w('Name of the trade show', '展会名称'), city: w('City', '城市'), dateRange: w('Dates', '日期') })),
    },

    Columns: {
      first: [heading('h3', 'Looking for a product?', '在找产品？'), line('none', 'Have a look at our products.', '看看我们的产品。')],
      second: [heading('h3', 'Need something else?', '需要别的？'), line('none', 'Describe it to us in an inquiry.', '在询盘里描述给我们。')],
    },
    Grid: {
      items: [
        line('box', 'Choose a product', '选择产品'),
        line('ruler', 'Tell us the details', '告诉我们细节'),
        line('handshake', 'Ask for a quote', '索取报价'),
      ],
    },
    Section: {
      background: 'surface',
      children: [
        heading('h2', 'Have a question?', '有问题？'),
        line('none', 'Write to us about any product on this site.', '本站任何产品都可以咨询我们。'),
        { type: 'Button', props: { action: ask('Contact us', '联系我们'), style: 'primary', align: 'start' } },
      ],
    },

    Header: { brandName: w('Home', '首页') },
    Footer: { companySummary: w('Have a question? Send us an inquiry.', '有问题？给我们发询盘。') },
    Breadcrumb: { homeLabel: w('Home', '首页') },
    UtilityMessage: {
      kind: 'thank-you',
      title: w('Thank you for visiting', '感谢来访'),
      text: w('Look at our products, or send us a question.', '看看我们的产品，或向我们提问。'),
      actions: [ask('Contact us', '联系我们')],
    },
    AiDisclosureBadge: { label: w('Some content on this page may have been made with AI.', '本页部分内容可能由 AI 辅助制作。') },
    LegalDocument: {
      title: w('Legal information', '法律信息'),
      templateDisclaimer: w('This page is general information and not legal advice.', '本页为一般信息，不构成法律意见。'),
      body: doc(p('If you have a question about this site or your details, please contact us.', '对本站或您的信息有疑问，请联系我们。')),
    },
    CookieNotice: {
      message: w('We use essential cookies and only load analytics after your consent.', '我们使用必要的 Cookie，经您同意后才加载统计分析。'),
      acceptLabel: w('Accept', '接受'),
      rejectLabel: w('Decline', '拒绝'),
    },
  }
}

/** What a section holds when it is put on a page. Without a sample of its own it starts from the block's defaults. */
export function sampleProps(def: BlockDefinition, locale: SampleLocale, pictures: readonly SectionPicture[] = []): Props {
  const own = samples(locale, pictures)[def.type] ?? {}
  const merged = { ...structuredClone(def.defaults as Props), ...structuredClone(own) }
  // a sample drops an optional default by naming it undefined
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined))
}

// ---------------------------------------------------------------- thumbnails only

/** Products for the thumbnails of the sections that show the merchant's own */
export const demoProducts = (locale: EditorLocale) =>
  [0, 1, 2, 3].map((n) => ({
    id: `demo-product-${n}`,
    sku: `demo-product-${n}`,
    name: exampleWord('product', locale),
    summary: exampleWord('productText', locale),
    image: exampleProductPicture(n, locale),
    detailHref: '#',
  }))

const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' && (value as { kind?: unknown }).kind === 'none')

/** The content a thumbnail draws: what the section holds, with the sample for every part that is still empty */
export function filledForThumbnail(def: BlockDefinition, props: Props, locale: EditorLocale): Props {
  const own = { ...props }
  // which products these are is only known on the site: any will do to show the look
  if (def.type === 'ProductGrid') own.source = { kind: 'all' }
  if (def.type === 'RelatedProducts') own.productIds = []
  if (def.type === 'SpecTable' && (own.source as { kind?: unknown } | undefined)?.kind !== 'rows') own.source = undefined
  return { ...own, ...Object.fromEntries(Object.entries(sampleProps(def, locale)).filter(([key]) => isBlank(own[key]))) }
}
