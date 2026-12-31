// Ready-made combinations of sections for the jobs an exporter's page has to do. A combination names sections, their looks
// and a few settings, never words: those are the section library's own samples, so a combination states nothing about a shop.

export type CombinationGroupId = 'opening' | 'products' | 'proof' | 'about' | 'process' | 'prices' | 'questions' | 'contact' | 'news' | 'closing'

type Words = Record<'en' | 'zh-CN' | 'zh-TW', string>

export interface BuiltinCombinationBlock {
  type: string
  /** one of the looks the block declares */
  variant?: string
  /** settings only */
  props?: Record<string, unknown>
}

export interface BuiltinCombination {
  id: string
  name: Words
  group: CombinationGroupId
  blocks: readonly BuiltinCombinationBlock[]
}

const words = (en: string, zhCN: string, zhTW: string): Words => ({ en, 'zh-CN': zhCN, 'zh-TW': zhTW })

export const COMBINATION_GROUPS: readonly { id: CombinationGroupId; name: Words }[] = [
  { id: 'opening', name: words('Opening the page', '页面开场', '頁面開場') },
  { id: 'products', name: words('Showing products', '产品展示', '產品展示') },
  { id: 'proof', name: words('Reasons to trust you', '建立信任', '建立信任') },
  { id: 'about', name: words('Your factory and people', '工厂与团队', '工廠與團隊') },
  { id: 'process', name: words('How an order works', '合作流程', '合作流程') },
  { id: 'prices', name: words('Prices and samples', '价格与样品', '價格與樣品') },
  { id: 'questions', name: words('Buyer questions', '买家问答', '買家問答') },
  { id: 'contact', name: words('Contact and inquiries', '联系与询盘', '聯絡與詢盤') },
  { id: 'news', name: words('News and trade shows', '动态与展会', '動態與展會') },
  { id: 'closing', name: words('End of the page', '页面收尾', '頁面收尾') },
]

const b = (type: string, variant?: string, props?: Record<string, unknown>): BuiltinCombinationBlock => ({
  type,
  ...(variant ? { variant } : {}),
  ...(props ? { props } : {}),
})

const combination = (id: string, group: CombinationGroupId, name: Words, ...blocks: BuiltinCombinationBlock[]): BuiltinCombination => ({
  id,
  group,
  name,
  blocks,
})

export const BUILTIN_COMBINATIONS: readonly BuiltinCombination[] = [
  combination(
    'welcome-with-photo',
    'opening',
    words('Welcome, a photo and three points', '欢迎语、配图和三个要点', '歡迎語、配圖與三個要點'),
    b('PageHeader', 'image'),
    b('FeatureStrip'),
  ),
  combination(
    'notice-side-photo-categories',
    'opening',
    words('Notice, side photo and categories', '公告、图文开场和分类', '公告、圖文開場與分類'),
    b('Announcement', 'bar'),
    b('Hero', 'split', { align: 'start' }),
    b('CategoryGrid', 'icon-list'),
  ),
  combination(
    'framed-welcome-logos',
    'opening',
    words('Framed headline and customer logos', '框式标题和客户标志', '框式標題與客戶標誌'),
    b('Hero', 'boxed', { align: 'center' }),
    b('CustomerLogos'),
  ),

  combination(
    'categories-then-products',
    'products',
    words('Categories, then products', '先看分类再看产品', '先看分類再看產品'),
    b('CategoryGrid', 'large', { columns: 3 }),
    b('ProductGrid', 'image-top', { columns: 4 }),
  ),
  combination(
    'big-product-photos',
    'products',
    words('Large product photos and a button', '产品大图和按钮', '產品大圖與按鈕'),
    b('ProductGrid', 'overlay', { columns: 2 }),
    b('Button', undefined, { align: 'center' }),
  ),
  combination(
    'one-product-closely',
    'products',
    words('One product in detail', '单款产品详情', '單款產品詳情'),
    b('ProductGallery', undefined, { layout: 'carousel' }),
    b('VariantSelector'),
    b('SpecTable', undefined, { striped: true }),
    b('DownloadList', 'list'),
  ),

  combination(
    'numbers-and-certificates',
    'proof',
    words('Your numbers and certificates', '公司数字和证书', '公司數字與證書'),
    b('FactoryStats'),
    b('CertificateWall'),
  ),
  combination('buyers-say', 'proof', words('What buyers say, with their logos', '客户评价和标志', '客戶評價與標誌'), b('Testimonials'), b('CustomerLogos')),
  combination(
    'customer-stories',
    'proof',
    words('Customer stories and an invitation', '客户案例和联系邀请', '客戶案例與聯絡邀請'),
    b('CaseStudies', 'featured'),
    b('CtaBanner'),
  ),

  combination(
    'company-story',
    'about',
    words('Our story, history and team', '公司故事、历程和团队', '公司故事、歷程與團隊'),
    b('AboutStory'),
    b('CompanyTimeline'),
    b('TeamGrid', 'grid'),
  ),
  combination(
    'factory-visit',
    'about',
    words('A walk through the factory', '带买家看工厂', '帶買家看工廠'),
    b('GlobalTrade', 'factory-tour'),
    b('FactoryGallery', 'masonry'),
  ),
  combination(
    'word-from-the-boss',
    'about',
    words('A word from the boss, with video', '负责人寄语和视频', '負責人寄語與影片'),
    b('TeamGrid', 'leader-quote'),
    b('Video'),
  ),

  combination(
    'custom-order-steps',
    'process',
    words('Custom orders, step by step', '定制订单步骤', '客製訂單步驟'),
    b('OemProcess', 'arrows', { layoutStyle: 'horizontal' }),
    b('ComparisonTable', 'products'),
    b('CtaBanner'),
  ),
  combination(
    'packing-and-shipping',
    'process',
    words('Packing, shipping and what to send', '包装运输和所需资料', '包裝運輸與所需資料'),
    b('GlobalTrade', 'packaging-shipping'),
    b('DataTable', undefined, { striped: true }),
    b('Accordion'),
  ),

  combination(
    'order-sizes-and-terms',
    'prices',
    words('Order sizes and trade terms', '订购数量和贸易条款', '訂購數量與貿易條款'),
    b('Pricing', 'cards'),
    b('Purchase', 'trade-terms'),
  ),
  combination(
    'ask-for-a-sample',
    'prices',
    words('Sample request with a form', '样品申请和表单', '樣品申請與表單'),
    b('Purchase', 'buy-box'),
    b('InquiryForm'),
  ),

  combination('questions-then-write', 'questions', words('Common questions, then write to us', '常见问题和留言', '常見問題與留言'), b('Faq'), b('ContactForm')),
  combination(
    'help-by-topic',
    'questions',
    words('Help sorted by topic', '按主题解答', '依主題解答'),
    b('Tabs'),
    b('Accordion'),
    b('Button', undefined, { align: 'start' }),
  ),

  combination(
    'contact-page',
    'contact',
    words('Contact page with your address', '联系页面与地址', '聯絡頁面與地址'),
    b('PageHeader', 'simple'),
    b('ContactForm'),
    b('StaticMap', 'offices'),
  ),
  combination(
    'inquiry-and-whatsapp',
    'contact',
    words('Inquiry form with WhatsApp', '询盘表单和 WhatsApp', '詢盤表單與 WhatsApp'),
    b('FeatureStrip'),
    b('InquiryForm'),
    b('WhatsAppButton', undefined, { position: 'inline' }),
  ),

  combination(
    'articles-and-posts',
    'news',
    words('Latest articles and posts', '最新文章和动态', '最新文章與動態'),
    b('ArticleList', 'card-grid', { columns: 3, limit: 3 }),
    b('SocialFeed', 'grid'),
    b('Subscribe', 'band'),
  ),
  combination(
    'next-trade-show',
    'news',
    words('Next trade show and news', '下一场展会和消息', '下一場展會與消息'),
    b('TradeShows', 'next-up'),
    b('ArticleList', 'featured'),
  ),

  combination(
    'closing-invitation',
    'closing',
    words('Invitation and your social pages', '联系邀请和社媒', '聯絡邀請與社群'),
    b('CtaBanner'),
    b('SocialFollow', 'cards'),
  ),
  combination(
    'stay-in-touch',
    'closing',
    words('Newsletter sign-up and sharing', '订阅和分享', '訂閱與分享'),
    b('Divider', undefined, { style: 'subtle', spacing: 'lg' }),
    b('Subscribe', 'card'),
    b('ShareBar'),
  ),
]
