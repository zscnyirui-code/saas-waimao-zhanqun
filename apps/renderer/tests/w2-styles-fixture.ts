// What the tests of the section looks draw: every block with looks of its own, filled in, in English, Chinese and Arabic,
// and the looks each of them must offer. Also read by the layout test that runs in Chromium. No test in here.
import type { SiteLocale } from '@platform/core'
import type { ComponentData, PageData, SiteSettings, Theme } from '@platform/sitespec'
import { type BlockRenderContext, renderBlock } from '../src/block-html.ts'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { type CompileInput, compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

export type Props = Record<string, unknown>
export const LOCALES = ['en', 'zh-CN', 'ar'] as const
export type Locale = (typeof LOCALES)[number]

/** The looks of each block. The first is what the block draws today, and what it draws when nothing was chosen. */
export const LOOKS: Readonly<Record<string, readonly string[]>> = {
  // declared before, and drawn alike until now
  Header: ['classic', 'centered', 'split', 'mega-menu', 'transparent', 'with-search'],
  Footer: ['columns', 'compact', 'centered'],
  DownloadList: ['list', 'cards', 'gated'],
  ComparisonTable: ['products', 'us-vs-others'],
  FactoryGallery: ['grid', 'masonry', 'carousel', 'before-after'],
  TradeShows: ['list', 'next-up'],
  InquiryCart: ['drawer', 'page'],
  ArticleList: ['card-grid', 'featured', 'list', 'article'],
  TeamGrid: ['grid', 'sales-contacts', 'leader-quote'],
  StaticMap: ['map-card', 'offices'],
  OemProcess: ['numbered', 'vertical', 'cards', 'arrows'],
  ChatLauncher: ['launchers', 'floating', 'inline-card'],
  // new
  FeatureStrip: ['columns', 'rows', 'panel'],
  CtaBanner: ['stacked', 'button-beside', 'boxed'],
  FactoryStats: ['tiles', 'ribbon', 'ledger'],
  CertificateWall: ['plain-list', 'badges'],
  Testimonials: ['cards', 'lead-quote', 'quote-list'],
  CustomerLogos: ['plain-list', 'logo-tiles', 'logo-row'],
  CompanyTimeline: ['stacked', 'year-line', 'milestones'],
  AboutStory: ['stacked', 'picture-beside', 'summary-beside'],
  InquiryForm: ['stacked', 'two-columns', 'intro-beside'],
  Image: ['plain', 'wide', 'caption-beside'],
  SpecTable: ['table', 'two-columns', 'value-tiles'],
}
/** Blocks that had one look only. Where their choice is stored is not said here: see lookKey. */
export const NEW_LOOKS = [
  'FeatureStrip',
  'CtaBanner',
  'FactoryStats',
  'CertificateWall',
  'Testimonials',
  'CustomerLogos',
  'CompanyTimeline',
  'AboutStory',
  'InquiryForm',
  'Image',
  'SpecTable',
] as const

export const CASES = Object.entries(LOOKS).flatMap(([type, looks]) => looks.slice(1).map((look) => [type, look] as const))

const PICTURES = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-0000000e000${n}`)
/** Confirmed facts of the shop: the same in every language */
export const FACTS: Readonly<Record<string, string>> = {
  'f0000000-0000-4000-8000-000000000001': '48,000 m²',
  'f0000000-0000-4000-8000-000000000002': '320',
  'f0000000-0000-4000-8000-000000000003': '1998',
  'f0000000-0000-4000-8000-000000000004': 'ISO 9001:2015',
  'f0000000-0000-4000-8000-000000000005': 'IEC 60598-1',
  'f0000000-0000-4000-8000-000000000006': 'NL-4200-IP66-5000K-DALI2-CRI90',
  'f0000000-0000-4000-8000-000000000007': '220-240 V',
  'f0000000-0000-4000-8000-000000000008': '3.4 kg',
}
const fact = (n: number) => ({ $fact: `f0000000-0000-4000-8000-00000000000${n}` })

export function content(type: string, locale: Locale): Props {
  const w = (en: string, zh: string, ar: string) => (locale === 'en' ? en : locale === 'ar' ? ar : zh)
  const times = <T>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i + 1))
  const url = (path: string) => ({ kind: 'url', href: `https://example.com/${path}` })
  const picture = (n: number, en = 'Workshop', zh = '车间', ar = 'الورشة') => ({ assetId: PICTURES[(n - 1) % 4], alt: `${w(en, zh, ar)} ${n}` })
  const text = (...lines: string[]) => ({ blocks: lines.map((line) => ({ type: 'p', children: [{ text: line }] })) })
  const consent = w(
    'I agree that you process my details to answer my inquiry.',
    '我同意你们为回复询盘处理我的信息。',
    'أوافق على معالجة بياناتي للرد على استفساري.',
  )

  const all: Record<string, Props> = {
    Header: {
      brandName: w('Northlight Lighting', '诺光照明', 'نورثلايت للإضاءة'),
      sticky: true,
      showLanguageSwitcher: true,
      showSearch: false,
      ctaLabel: w('Ask for a quote', '索取报价', 'اطلب عرض سعر'),
      ctaLink: { kind: 'inquiry' },
    },
    Footer: {
      companySummary: w(
        'We make lamps for shops and warehouses and ship them by sea.',
        '我们为商店和仓库生产灯具，并安排海运。',
        'نصنع مصابيح للمتاجر والمستودعات ونشحنها بحرا.',
      ),
      showSocial: true,
      showLegalLinks: true,
      showReportLink: true,
    },
    DownloadList: {
      title: w('Files to download', '资料下载', 'ملفات للتنزيل'),
      items: times(4, (n) => ({
        title: `${w('Data sheet of the track light', '轨道灯规格书', 'ورقة بيانات مصباح المسار')} ${n}`,
        fileType: ['PDF', 'IES', 'CAD', 'ZIP'][n - 1],
        link: url(`file-${n}`),
      })),
    },
    ComparisonTable: {
      title: w('Which lamp fits', '选哪款灯', 'أي مصباح يناسبك'),
      columns: [w('Track light', '轨道灯', 'مصباح مسار'), w('Panel light', '面板灯', 'مصباح لوحي')],
      rows: times(4, (n) => ({
        feature: `${w('Feature', '特点', 'ميزة')} ${n}`,
        values: [`${w('Fits a rail', '适合轨道', 'يناسب السكة')} ${n}`, `${w('Fits a ceiling', '适合吊顶', 'يناسب السقف')} ${n}`],
      })),
      highlightRecommended: false,
      showUnitRow: true,
    },
    FactoryGallery: {
      title: w('Inside the factory', '走进工厂', 'داخل المصنع'),
      layout: 'grid',
      items: times(4, (n) => ({ image: picture(n), caption: `${w('Assembly line', '装配线', 'خط التجميع')} ${n}` })),
    },
    TradeShows: {
      title: w('Meet us', '展会上见', 'قابلنا'),
      events: times(3, (n) => ({
        name: `${w('Light and Building', '照明建筑展', 'معرض الإضاءة والبناء')} ${n}`,
        city: `${w('Frankfurt', '法兰克福', 'فرانكفورت')} ${n}`,
        dateRange: `2027-0${n}-10`,
        boothNumber: `B${n}7`,
      })),
    },
    InquiryCart: {
      title: w('Your inquiry list', '询盘清单', 'قائمة الاستفسار'),
      emptyText: w('Add products and ask about them together.', '加入产品，一起询价。', 'أضف منتجات واسأل عنها معا.'),
      submitLabel: w('Send the list', '发送清单', 'أرسل القائمة'),
      consentText: consent,
    },
    ArticleList: {
      title: w('Guides for buyers', '采购指南', 'أدلة للمشترين'),
      columns: 3,
      limit: 6,
      showDate: true,
      items: times(4, (n) => ({
        title: `${w('How to choose a beam angle', '怎样选光束角', 'كيف تختار زاوية الشعاع')} ${n}`,
        summary: `${w('What to look at before you order.', '下单前看什么。', 'ما يجب النظر إليه قبل الطلب.')} ${n}`,
        image: picture(n),
        link: url(`guide-${n}`),
      })),
    },
    TeamGrid: {
      title: w('Who you talk to', '谁为您服务', 'من تتحدث معه'),
      members: times(4, (n) => ({
        name: `${w('Mei Lin', '林梅', 'مي لين')} ${n}`,
        role: `${w('Export sales', '外贸销售', 'مبيعات التصدير')} ${n}`,
        bio: `${w('Answers in English and Spanish.', '可用英语和西班牙语沟通。', 'ترد بالإنجليزية والإسبانية.')} ${n}`,
        photo: picture(n),
      })),
    },
    StaticMap: {
      title: w('Where to find us', '我们在哪里', 'أين تجدنا'),
      address: w('Building 4, Harbour Road, Ningbo', '宁波市港口路 4 号楼', 'المبنى 4، طريق الميناء، نينغبو'),
      mapImage: picture(1, 'Map', '地图', 'خريطة'),
    },
    OemProcess: {
      title: w('Your own design', '定制流程', 'تصميمك الخاص'),
      layoutStyle: 'horizontal',
      showLeadTime: true,
      steps: times(4, (n) => ({
        stepNumber: n,
        title: `${w('Send a drawing', '发送图纸', 'أرسل رسما')} ${n}`,
        description: `${w('We check the size and the material.', '我们核对尺寸和材料。', 'نتحقق من المقاس والمادة.')} ${n}`,
      })),
    },
    ChatLauncher: {
      title: w('Ask us in the chat', '在线咨询', 'اسألنا في الدردشة'),
      intro: w('Type your question about a product here.', '在这里输入产品问题。', 'اكتب سؤالك عن المنتج هنا.'),
      buttonLabel: w('Start a chat', '开始对话', 'ابدأ الدردشة'),
    },
    FeatureStrip: {
      items: times(4, (n) => ({
        icon: ['factory', 'truck', 'ruler', 'package'][n - 1],
        title: `${w('Packed for sea freight', '适合海运包装', 'تغليف للشحن البحري')} ${n}`,
        text: `${w('Cartons on pallets, marked as you ask.', '纸箱上托盘，按要求贴唛头。', 'كراتين على منصات بالعلامة التي تطلبها.')} ${n}`,
      })),
    },
    CtaBanner: {
      headline: w('Have a project in mind?', '有项目计划？', 'هل لديك مشروع؟'),
      text: w('Send the drawing and the quantity, and ask for a quote.', '发送图纸和数量，索取报价。', 'أرسل الرسم والكمية واطلب عرض سعر.'),
      action: { label: w('Ask now', '立即咨询', 'اسأل الآن'), link: url('ask') },
    },
    FactoryStats: {
      title: w('In numbers', '用数字说话', 'بالأرقام'),
      items: times(3, (n) => ({ label: `${w('Figure of the factory', '工厂数字', 'رقم المصنع')} ${n}`, value: fact(n) })),
    },
    CertificateWall: { title: w('Certificates', '证书', 'الشهادات'), source: { kind: 'selected', certificates: [fact(4), fact(5)] }, showNumber: false },
    Testimonials: {
      title: w('What buyers say', '客户评价', 'ماذا يقول المشترون'),
      items: times(3, (n) => ({
        quote: `${w('The lamps arrived in good order and match the drawing.', '灯具完好送达，与图纸一致。', 'وصلت المصابيح سليمة ومطابقة للرسم.')} ${n}`,
        authorName: `${w('Ana Ruiz', '安娜', 'آنا رويز')} ${n}`,
        company: `${w('Ruiz Import', '鲁伊斯进口', 'رويز للاستيراد')} ${n}`,
        country: `${w('Spain', '西班牙', 'إسبانيا')} ${n}`,
        evidenceRef: `mail-${n}`,
      })),
    },
    CustomerLogos: {
      title: w('Who buys from us', '我们的客户', 'من يشتري منا'),
      items: times(5, (n) => ({
        partnerName: `${w('Harbour Stores', '港湾商店', 'متاجر الميناء')} ${n}`,
        logo: picture(n, 'Logo', '标志', 'شعار'),
        consentRef: `letter-${n}`,
      })),
    },
    CompanyTimeline: {
      title: w('Our history', '发展历程', 'تاريخنا'),
      milestones: times(4, (n) => ({
        year: `20${10 + n}`,
        headline: `${w('A new hall', '新厂房', 'قاعة جديدة')} ${n}`,
        detail: `${w('More room for the assembly.', '装配空间更大。', 'مساحة أكبر للتجميع.')} ${n}`,
      })),
    },
    AboutStory: {
      title: w('About us', '关于我们', 'من نحن'),
      summary: w('A family firm that makes lamps for shops.', '一家为商店生产灯具的家族企业。', 'شركة عائلية تصنع مصابيح للمتاجر.'),
      story: text(
        w('We began with one bench and a lathe.', '我们从一张工作台和一台车床开始。', 'بدأنا بطاولة عمل ومخرطة.'),
        w('Today we ship to buyers on four continents.', '今天我们向四大洲的客户发货。', 'اليوم نشحن إلى مشترين في أربع قارات.'),
      ),
      image: picture(2),
    },
    InquiryForm: {
      title: w('Send us an inquiry', '发送询盘', 'أرسل لنا استفسارا'),
      intro: w('Tell us the product, the quantity and the port.', '告诉我们产品、数量和港口。', 'أخبرنا بالمنتج والكمية والميناء.'),
      extraFields: ['company', 'phone', 'country', 'quantity', 'attachment'],
      submitLabel: w('Send inquiry', '提交询盘', 'أرسل الاستفسار'),
      successMessage: w('Thank you.', '谢谢。', 'شكرا لك.'),
      consentText: consent,
    },
    Image: { image: picture(1), caption: w('The assembly hall in spring', '春天的装配车间', 'قاعة التجميع في الربيع'), aspect: 'auto', link: url('hall') },
    SpecTable: {
      title: w('Product details', '产品参数', 'تفاصيل المنتج'),
      source: { kind: 'rows', rows: times(3, (n) => ({ label: `${w('Property', '参数', 'خاصية')} ${n}`, value: fact(n + 5) })) },
      striped: true,
    },
  }
  const props = all[type]
  if (!props) throw new Error(`no content for ${type}`)
  return props
}

/** Facts in place of the references to them */
export function resolved<T>(value: T): T {
  if (Array.isArray(value)) return value.map(resolved) as T
  if (value === null || typeof value !== 'object') return value
  const id = (value as { $fact?: string }).$fact
  if (id) return FACTS[id] as T
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolved(item)])) as T
}

/**
 * The setting that holds a block's look: `_variant` for the looks of the registry, or a setting of the block that takes
 * exactly these names. (A locked test fixes the number of looks in the registry, so the new ones may need the second.)
 */
export function lookKey(type: string): string {
  const def = FULL_BLOCK_REGISTRY.get(type)
  const looks = LOOKS[type] ?? []
  if (looks.every((look) => def?.variants?.includes(look))) return '_variant'
  const shape = (def?.props as unknown as { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }).shape
  const key = Object.keys(shape).find((name) => looks.every((look) => shape[name]?.safeParse(look).success) && !shape[name]?.safeParse('no-such-look').success)
  if (!key) throw new Error(`${type} has no setting for its looks ${looks.join(', ')}`)
  return key
}
export const withLook = (type: string, props: Props, look: string): Props => ({ ...props, [lookKey(type)]: look })

export const THEME = ALL_BUILTIN_THEMES[0] as Theme

const EMPTY_COPY = Object.fromEntries(
  [
    'basketAttachmentsTitle',
    'basketAttachmentsHint',
    'attachmentTypeError',
    'attachmentSizeError',
    'attachmentCountError',
    'attachmentInfectedError',
    'attachmentUnscannableError',
    'attachmentUnavailableError',
    'attachmentBusyError',
  ].map((key) => [key, key === 'basketAttachmentsTitle' ? 'Drawings' : '']),
) as unknown as BlockRenderContext['attachmentCopy']

/** One block as the page draws it, without the page around it */
export function draw(type: string, props: Props, locale: Locale = 'en', theme: Theme = THEME): string {
  const ctx: BlockRenderContext = {
    settings: {
      defaultLocale: 'en',
      contact: {},
      header: {
        inquiryButton: { enabled: true, label: {} },
        nav: [
          {
            label: { en: 'Products', 'zh-CN': '产品', ar: 'المنتجات' },
            children: [{ label: { en: 'Track lights', 'zh-CN': '轨道灯', ar: 'مصابيح المسار' }, link: { kind: 'url', href: 'https://example.com/track' } }],
          },
          { label: { en: 'Contact', 'zh-CN': '联系', ar: 'اتصل' }, link: { kind: 'url', href: 'https://example.com/contact' } },
        ],
      },
    } as unknown as BlockRenderContext['settings'],
    locale: locale as SiteLocale,
    pagesById: new Map(),
    assets: new Map(),
    publicProductsById: new Map(),
    productSpecRows: () => [],
    certificateNames: () => [],
    siteInquiryHref: () => '/contact',
    attachmentCopy: EMPTY_COPY,
    basketAddLabel: '',
    chatCopy: { dialogTitle: 'Chat', welcomeMessage: 'Ask here.', launcherLabel: 'Chat' },
    theme,
    canonicalUrl: 'https://example.com/',
    hasPageInquiryForm: true,
    inquiryAnchorAssigned: false,
    lcpAssigned: false,
  }
  const def = FULL_BLOCK_REGISTRY.get(type)
  return renderBlock({ type, props: { ...resolved(props), id: 'own', _v: def?.version } } as unknown as ComponentData, ctx)
}

/** The whole site as it is published, with these blocks on its home page and a full menu and footer */
export function publish(blocks: readonly { type: string; props: Props }[], theme: Theme = THEME) {
  const demo = buildDemoCompileInput()
  const words = (en: string, zh: string, ar: string) => ({ en, 'zh-CN': zh, ar })
  const link = (path: string) => ({ kind: 'url', href: `https://example.com/${path}` })
  const { header, footer } = demo.site.settings
  const settings = {
    ...demo.site.settings,
    theme: { id: theme.id },
    locales: [...LOCALES],
    header: {
      ...header,
      name: words('Northlight Lighting', '诺光照明', 'نورثلايت للإضاءة'),
      nav: [1, 2, 3, 4].map((n) => ({ label: words(`Lamps ${n}`, `灯具 ${n}`, `مصابيح ${n}`), link: link(`menu-${n}`) })),
      inquiryButton: { enabled: true, label: words('Inquire now', '立即询盘', 'استفسر الآن') },
    },
    footer: {
      ...footer,
      columns: [1, 2, 3].map((n) => ({
        title: words(`Column ${n}`, `栏目 ${n}`, `عمود ${n}`),
        links: [1, 2].map((m) => ({ label: words(`Page ${n}${m}`, `页面 ${n}${m}`, `صفحة ${n}${m}`), link: link(`foot-${n}${m}`) })),
      })),
      copyright: words('Northlight. All rights reserved.', '诺光照明。保留所有权利。', 'نورثلايت. جميع الحقوق محفوظة.'),
      social: [{ platform: 'linkedin', url: 'https://www.linkedin.com/company/example' }],
      aiNotice: true,
    },
  } as unknown as SiteSettings
  const pages = structuredClone(demo.site.pages) as typeof demo.site.pages
  for (const page of pages) {
    const { locales } = page.document as { locales: Record<string, PageData> }
    locales.ar = structuredClone(locales.en) as PageData
    if (page.type !== 'HOME') continue
    for (const locale of LOCALES) {
      const own = blocks.map(({ type, props }, n) => ({ type, props: { ...props, id: `own-${n}`, _v: FULL_BLOCK_REGISTRY.get(type)?.version } }))
      const data = locales[locale] as PageData
      locales[locale] = { ...data, content: [...own, ...data.content.filter((b) => b.type === 'InquiryForm')] as PageData['content'] }
    }
  }
  const confirmedFacts = new Map(
    Object.entries(FACTS).map(([id, value]) => [
      id,
      {
        id,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'figure',
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
        value: { t: 'text', text: value },
      },
    ]),
  )
  const input = { ...demo, theme, confirmedFacts, site: { ...demo.site, settings, pages } } as unknown as CompileInput
  const { files } = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
  const find = (pattern: RegExp) =>
    Object.entries(files)
      .filter(([path]) => pattern.test(path))
      .map(([, file]) => file.content)
      .join('\n')
  const html = (locale: Locale) => files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? ''
  return { files, html, css: find(/^assets\/.*\.css$/), scripts: find(/^assets\/.*\.js$/) }
}
export const themeWithLayout = (layout: Partial<Theme['layout']>, theme: Theme = THEME): Theme => ({ ...theme, layout: { ...theme.layout, ...layout } })
export const siteHeader = (html: string): string => /<header class="site-header"[\s\S]*?<\/header>/.exec(html)?.[0] ?? ''
export const siteFooter = (html: string): string => /<footer class="site-footer"[\s\S]*?<\/footer>/.exec(html)?.[0] ?? ''

// ---------------------------------------------------------------- reading markup without a browser

const unescaped = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name] as string)
/** The words of the markup, tags left out (their text is not glued together) */
export const textOf = (html: string): string =>
  unescaped(html.replace(/<[^>]*>/g, ' '))
    .replace(/[\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
export const attributes = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, 'g'))].map((m) => unescaped(m[1] as string)).sort()
/** Every field and button of a form with what makes it work */
export const controls = (html: string): string[] =>
  [...html.matchAll(/<(input|textarea|select|button)\b([^>]*)>/g)]
    .map(([, tag, attrs = '']) =>
      [tag, /\bname="([^"]*)"/.exec(attrs)?.[1], /\btype="([^"]*)"/.exec(attrs)?.[1], / required\b/.test(attrs) ? 'required' : ''].join(' '),
    )
    .sort()
/** The words that stand in the content, each once */
export function wordsOf(value: unknown, key = ''): string[] {
  if (typeof value === 'string')
    return [
      'icon',
      'kind',
      'type',
      'href',
      'assetId',
      'alt',
      'aspect',
      'layout',
      'layoutStyle',
      'successMessage',
      'evidenceRef',
      'consentRef',
      'extraFields',
    ].includes(key) || value === ''
      ? []
      : [value]
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([name, item]) => wordsOf(item, Array.isArray(value) ? key : name))
}
export const count = (text: string, part: string): number => text.split(part).length - 1
