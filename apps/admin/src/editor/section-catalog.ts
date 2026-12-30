// The sections a merchant can add: what each is called in plain words, where it is listed, and the content it comes with.
//
// Two kinds of content, never mixed up:
// - Samples go on the page. They publish as they are, so they only say what holds for any shop ("tell us what you need")
//   and never state a fact about this one: no certificate, customer, figure, price or delivery promise.
// - Demos are drawn in the library's thumbnails and nowhere else. They fill what only the merchant can supply.
// A block's own `defaults` stay as they are: they are how the publish recognises an example nobody has touched.
import type { BlockDefinition } from '@platform/sitespec'
import type { EditorMediaAsset } from './factual-photo-guard.ts'
import type { EditorLocale } from './fields.tsx'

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

/** What a section still needs from the merchant before buyers see it */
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
  pictures: { en: 'Choose your pictures after adding', 'zh-CN': '加入后选择您的图片' },
  products: { en: 'Shows your own products', 'zh-CN': '显示您自己的产品' },
  own: { en: 'Buyers see it once you fill it in', 'zh-CN': '填写后买家才会看到' },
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

const INQUIRY = { kind: 'inquiry' } as const

/** The heading over the shop's categories. It comes with them: on its own it would stand over nothing. */
export const categoriesTitle = (locale: EditorLocale): string => (locale === 'zh-CN' ? '产品分类' : 'Product categories')

function samples(locale: EditorLocale, pictures: readonly SectionPicture[]): Readonly<Record<string, Props>> {
  const w = (...[en, zh]: Words) => (locale === 'zh-CN' ? zh : en)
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

  return {
    Hero: {
      headline: w('Tell us what you are looking for', '告诉我们您在找什么'),
      subheadline: w('Browse our products, or send us your drawing, quantity and questions.', '浏览我们的产品，或把图纸、数量和问题发给我们。'),
      primaryAction: ask('Send an inquiry', '发送询盘'),
      media: first ? (second ? { kind: 'carousel', images: pictures.slice(0, 4) } : { kind: 'image', image: first }) : { kind: 'none' },
    },
    PageHeader: {
      title: w('Welcome', '欢迎'),
      intro: w('Look around, and ask us anything you would like to know.', '随意看看，想了解什么都可以问我们。'),
      ...(first ? { image: first } : {}),
    },

    ProductGrid: { title: w('Our products', '我们的产品') },
    RelatedProducts: { title: w('You may also like', '您可能还喜欢') },
    ...(first ? { ProductGallery: { title: w('Product pictures', '产品图片'), images: [...pictures] }, Image: { image: first, aspect: '4:3' } } : {}),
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
    Heading: { text: w('Have a look around', '欢迎浏览') },
    TextRow: { text: w('Send us your questions with the inquiry form.', '有问题请通过询盘表单告诉我们。') },
    Button: { action: ask('Contact us', '联系我们') },
    Accordion: {
      title: w('Before you write to us', '联系我们之前'),
      items: [
        {
          heading: w('What should I tell you?', '需要告诉你们什么？'),
          body: doc(p('The product, the quantity and the country it goes to.', '产品、数量和要送达的国家。')),
          defaultOpen: true,
        },
        {
          heading: w('Can I ask about a product I do not see here?', '这里没有的产品可以问吗？'),
          body: doc(p('Yes. Describe it in the inquiry form, or add a photo link.', '可以。请在询盘表单里描述它，或附上图片链接。')),
        },
      ],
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

    Announcement: {
      text: w('Have a question? Send us a message.', '有问题？给我们留言。'),
      link: INQUIRY,
      linkLabel: w('Ask now', '立即咨询'),
    },
    OverlayPanel: {
      title: w('How can we help?', '需要什么帮助？'),
      triggerLabel: w('Need help?', '需要帮助？'),
      closeLabel: w('Close', '关闭'),
      items: [{ label: w('Send an inquiry', '发送询盘'), link: INQUIRY }],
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
    },
    CtaBanner: {
      headline: w('Have a project in mind?', '有项目计划？'),
      text: w('Tell us what you need and ask for a quote.', '告诉我们您的需求，索取报价。'),
      action: ask('Contact us', '联系我们'),
    },
    InquiryBar: { text: w('Need a quote?', '需要报价？'), buttonLabel: w('Ask for a quote', '获取报价') },
    WhatsAppButton: { label: w('Chat on WhatsApp', '通过 WhatsApp 联系') },
    InquiryCart: {
      title: w('Your inquiry list', '询盘清单'),
      emptyText: w('Add products to ask about them together.', '加入产品，一起询价。'),
      submitLabel: w('Ask for a quote', '获取报价'),
      consentText: consent,
    },
    Faq: {
      title: w('Questions and answers', '常见问题'),
      items: [
        {
          question: w('How do I ask for a quote?', '怎样索取报价？'),
          answer: doc(p('Fill in the inquiry form with the product, the quantity and the destination.', '在询盘表单里填写产品、数量和目的地。')),
        },
        {
          question: w('I have a drawing or a photo. What do I do with it?', '有图纸或照片怎么办？'),
          answer: doc(p('Mention it in your inquiry, with a short description.', '请在询盘里说明，并简单描述。')),
        },
      ],
    },
    Subscribe: {
      title: w('Get product news', '订阅产品动态'),
      buttonLabel: w('Subscribe', '订阅'),
      consentText: w('I agree to receive marketing emails. I can unsubscribe at any time.', '我同意接收营销邮件，并可随时退订。'),
      successMessage: w('Thanks for subscribing.', '感谢订阅。'),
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
      title: w('Planning an export order', '计划出口订单'),
      intro: w('These details help us understand your order.', '这些信息有助于我们了解您的订单。'),
      checkpoints: [
        { title: w('Destination', '目的地'), detail: w('The country, and the city or port.', '国家，以及城市或港口。') },
        { title: w('Quantity', '数量'), detail: w('How many you need now, and how many later.', '现在需要多少，以后需要多少。') },
        { title: w('Packaging', '包装'), detail: w('Any label, box or marking you need.', '需要的标签、包装盒或唛头。') },
      ],
      action: ask('Send an inquiry', '发送询盘'),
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
export function sampleProps(def: BlockDefinition, locale: EditorLocale, pictures: readonly SectionPicture[] = []): Props {
  const own = samples(locale, pictures)[def.type] ?? {}
  const merged = { ...structuredClone(def.defaults as Props), ...structuredClone(own) }
  // a sample drops an optional default by naming it undefined
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined))
}

// ---------------------------------------------------------------- thumbnails only

/** Pictures drawn for the thumbnails. They are not in anybody's library. */
export const DEMO_PICTURES = ['demo-picture-1', 'demo-picture-2', 'demo-picture-3', 'demo-picture-4'] as const

const picture = (n: number) => ({ assetId: DEMO_PICTURES[n % DEMO_PICTURES.length] as string, alt: '' })
const three = <T>(make: (n: number) => T): T[] => [0, 1, 2].map(make)

/** Stand-ins for what a merchant supplies. They read as placeholders, and are only ever drawn in a thumbnail. */
export function demoProps(type: string, locale: EditorLocale): Props {
  const w = (...[en, zh]: Words) => (locale === 'zh-CN' ? zh : en)
  const name = w('Product name', '产品名称')
  const detail = w('One line about it', '一句话介绍')
  const items = three((n) => ({ id: `demo-${n}`, name, specSummary: detail, image: picture(n), link: INQUIRY }))
  switch (type) {
    case 'Hero':
      return { media: { kind: 'carousel', images: three(picture) } }
    case 'PageHeader':
      return { image: picture(0) }
    case 'RelatedProducts':
      return { productIds: DEMO_PRODUCT_IDS.slice(0, 3) }
    case 'CategoryGrid':
      return { title: categoriesTitle(locale), items: three((n) => ({ categoryId: `demo-${n}`, name: w('Category', '分类'), image: picture(n) })) }
    case 'ProductGallery':
      return { images: three(picture) }
    case 'Image':
      return { image: picture(1) }
    case 'Video':
      return { video: { provider: 'youtube', videoId: 'aaaaaaaaaaa' }, poster: picture(2) }
    case 'SpecTable':
      return {
        source: {
          kind: 'rows',
          rows: three((n) => ({ label: [w('Size', '尺寸'), w('Material', '材料'), w('Weight', '重量')][n], value: w('Your value', '您的数据') })),
        },
      }
    case 'VariantSelector':
      return {
        attributeLabel: w('Color', '颜色'),
        options: [w('White', '白色'), w('Black', '黑色'), w('Silver', '银色')].map((label) => ({ code: label, label })),
      }
    case 'DownloadList':
      return { title: w('Files to download', '资料下载'), items: three(() => ({ title: w('File name', '文件名称'), fileType: 'PDF', link: INQUIRY })) }
    case 'Catalog':
      return {
        title: w('All products', '全部产品'),
        items,
        filterGroups: [{ name: w('Color', '颜色'), key: 'color', options: [w('White', '白色'), w('Black', '黑色')] }],
        suggestions: [w('Another word', '换个词')],
        emptyAction: { label: w('Contact us', '联系我们'), link: INQUIRY },
        currentPage: 1,
        totalPages: 3,
        reviews: three(() => ({
          authorName: w('Customer name', '客户姓名'),
          company: w('Company', '公司'),
          rating: 5,
          quote: w('What this customer told you', '客户对您说的话'),
        })),
      }
    case 'ArticleList':
      return { title: w('Articles', '文章') }
    case 'SocialFeed':
      return {
        title: w('Latest posts', '最新动态'),
        posts: three((n) => ({ network: 'instagram', url: '#', caption: w('Text of your post', '帖子文字'), cover: picture(n) })),
      }
    case 'SocialFollow':
      return {
        title: w('Follow us', '关注我们'),
        profiles: [
          { network: 'linkedin', url: '#' },
          { network: 'facebook', url: '#' },
          { network: 'youtube', url: '#' },
        ],
      }
    case 'Purchase':
      return { image: picture(0), options: [{ label: w('Color', '颜色'), values: [w('White', '白色'), w('Black', '黑色')] }] }
    case 'Pricing':
      return {}
    case 'Consult':
      return {
        channels: [
          { kind: 'whatsapp', label: 'WhatsApp', href: '#' },
          { kind: 'email', label: w('Email', '邮箱'), href: '#' },
          { kind: 'phone', label: w('Phone', '电话'), href: '#' },
        ],
        salesReps: three((n) => ({
          name: w('Name', '姓名'),
          region: w('Region', '地区'),
          languages: w('Languages', '语言'),
          hours: w('Hours', '时间'),
          photo: picture(n),
        })),
        slots: [w('Morning', '上午'), w('Afternoon', '下午')],
      }
    case 'FactoryStats':
      return {
        title: w('In numbers', '数字'),
        items: ['25', '1200', '40'].map((value) => ({ label: w('Your number', '您的数字'), value })),
      }
    case 'CertificateWall':
      return { title: w('Certificates', '证书') }
    case 'FactoryGallery':
      return { title: w('Our factory', '我们的工厂'), items: three((n) => ({ image: picture(n), caption: w('Picture text', '图片说明') })) }
    case 'CompanyTimeline':
      return {
        title: w('Our history', '发展历程'),
        milestones: three(() => ({ year: w('Year', '年份'), headline: w('What happened', '大事记'), detail })),
      }
    case 'TeamGrid':
      return { title: w('Our team', '我们的团队'), members: three((n) => ({ name: w('Name', '姓名'), role: w('Role', '职位'), photo: picture(n) })) }
    case 'CustomerLogos':
      return { title: w('Customers', '客户'), items: three(() => ({ partnerName: w('Customer', '客户') })) }
    case 'Testimonials':
      return {
        title: w('What customers say', '客户评价'),
        items: three(() => ({
          quote: w('What this customer told you', '客户对您说的话'),
          authorName: w('Customer name', '客户姓名'),
          company: w('Company', '公司'),
        })),
      }
    case 'CaseStudies':
      return {
        title: w('Customer stories', '客户案例'),
        items: three((n) => ({
          title: w('Project', '项目'),
          summary: w('What you made for this customer', '您为客户做了什么'),
          image: picture(n),
          results: [],
        })),
      }
    case 'TradeShows':
      return {
        title: w('Meet us', '与我们见面'),
        events: three(() => ({ name: w('Trade show', '展会'), city: w('City', '城市'), dateRange: w('Dates', '日期') })),
      }
    case 'GlobalTrade':
      return {
        image: picture(3),
        regions: three(() => w('Region', '地区')),
        configOptions: [{ label: w('Color', '颜色'), choices: [w('White', '白色'), w('Black', '黑色')] }],
        certificates: three(() => ({ name: w('Certificate', '证书'), issuer: w('Issued by', '发证机构'), number: w('Number', '编号'), verifyUrl: '#' })),
      }
    case 'Showcase':
      return {
        logos: Array.from({ length: 6 }, () => ({ name: w('Brand', '品牌') })),
        beforeImage: picture(0),
        afterImage: picture(1),
        beforeLabel: w('Before', '之前'),
        afterLabel: w('After', '之后'),
        eventLocation: w('City', '城市'),
        awards: three(() => ({ year: w('Year', '年份'), title: w('Award', '奖项'), issuer: w('Given by', '颁奖方') })),
        videoPoster: picture(2),
        quote: w('What this customer told you', '客户对您说的话'),
        author: w('Customer name', '客户姓名'),
      }
    default:
      return {}
  }
}

export const DEMO_PRODUCT_IDS = ['demo-product-1', 'demo-product-2', 'demo-product-3', 'demo-product-4'] as const

/** Products for the thumbnails of the sections that show the merchant's own */
export const demoProducts = (locale: EditorLocale) =>
  DEMO_PRODUCT_IDS.map((id, n) => ({
    id,
    sku: id,
    name: locale === 'zh-CN' ? '产品名称' : 'Product name',
    summary: locale === 'zh-CN' ? '一句话介绍' : 'One line about it',
    image: picture(n),
    detailHref: '#',
  }))

const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' && (value as { kind?: unknown }).kind === 'none')

const fill = (props: Props, from: Props): Props => ({ ...props, ...Object.fromEntries(Object.entries(from).filter(([key]) => isBlank(props[key]))) })

/** The content a thumbnail draws: what the section holds, with a stand-in for every part that is still empty */
export function filledForThumbnail(def: BlockDefinition, props: Props, locale: EditorLocale): Props {
  const { type } = def
  const own = { ...props }
  // which products these are is only known on the site: any will do to show the look
  if (type === 'ProductGrid') own.source = { kind: 'all' }
  if (type === 'RelatedProducts') own.productIds = []
  if (type === 'SpecTable' && (own.source as { kind?: unknown } | undefined)?.kind !== 'rows') own.source = undefined
  return fill(fill(own, demoProps(type, locale)), sampleProps(def, locale))
}

/** The stand-ins in place of the example texts a section starts with, for one that has nothing of its own to show yet */
export const demoInstead = (type: string, props: Props, locale: EditorLocale): Props => ({ ...props, ...demoProps(type, locale) })
