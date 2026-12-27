// Wording the platform itself put into a generated draft (onboarding and compliance pages), in every language the
// renderer translates. A page shown in a language it has no draft for, or a draft generated with another language's
// wording, gets the matching one. Only the platform's own blocks and only its exact wording are replaced: anything
// the merchant wrote stays as written.
import type { SiteLocale } from '@platform/core'
import type { PageData, PageType } from '@platform/sitespec'

type Wording = Readonly<Record<'en' | 'zh-CN' | 'zh-TW' | 'ar', string>>
const w = (en: string, zhCN: string, zhTW: string, ar: string): Wording => ({ en, 'zh-CN': zhCN, 'zh-TW': zhTW, ar })

const BLOCKS: Readonly<Record<string, Readonly<Record<string, Wording>>>> = {
  'home-products': { title: w('Products', '产品', '產品', 'المنتجات') },
  'company-facts': { title: w('Company information', '公司信息', '公司資訊', 'معلومات الشركة') },
  'auto-home-inquiry': {
    title: w('Request a Quote', '获取报价', '索取報價', 'اطلب عرض سعر'),
    submitLabel: w('Send Inquiry', '发送询盘', '送出詢價', 'إرسال الاستفسار'),
    successMessage: w('Inquiry submitted.', '询盘已提交。', '詢價已送出。', 'تم إرسال الاستفسار.'),
    consentText: w('Used solely to reply to your inquiry.', '仅用于回复您的询盘。', '僅用於回覆您的詢價。', 'تُستخدم فقط للرد على استفسارك.'),
  },
  'auto-contact-inquiry': {
    title: w('Send Us an Inquiry', '发送商务询盘', '傳送商務詢價', 'أرسل لنا استفسارًا'),
    submitLabel: w('Submit Inquiry', '提交询盘', '送出詢價', 'إرسال الاستفسار'),
    successMessage: w('Thank you. Our team will respond shortly.', '感谢联系，我们将尽快回复。', '感謝聯絡，我們將盡快回覆。', 'شكرًا لك. سيرد فريقنا قريبًا.'),
    consentText: w(
      'By submitting you agree that we process your contact details to reply.',
      '提交即同意我们为回复本次询盘处理您的联系方式。',
      '送出即表示您同意我們為回覆本次詢價而處理您的聯絡方式。',
      'بإرسال النموذج، فإنك توافق على معالجتنا لبيانات الاتصال الخاصة بك للرد.',
    ),
  },
}

const PAGE_TITLES: Partial<Record<PageType, Wording>> = {
  HOME: w('Home', '首页', '首頁', 'الرئيسية'),
  ABOUT: w('Company', '公司介绍', '公司介紹', 'الشركة'),
  CONTACT: w('Contact Us', '联系我们', '聯絡我們', 'اتصل بنا'),
}

function translate(value: unknown, wording: Wording | undefined, locale: SiteLocale): unknown {
  const target = wording?.[locale as keyof Wording]
  return target && typeof value === 'string' && Object.values(wording ?? {}).includes(value) ? target : value
}

export function localizeSystemLabels(page: PageData, pageType: PageType, locale: SiteLocale): PageData {
  const title = translate(page.root.props.title, PAGE_TITLES[pageType], locale) as typeof page.root.props.title
  return {
    ...page,
    root: { ...page.root, props: { ...page.root.props, title } },
    content: page.content.map((block) => {
      const wording = BLOCKS[String(block.props.id)]
      if (!wording) return block
      const props = Object.fromEntries(Object.entries(block.props).map(([key, value]) => [key, translate(value, wording[key], locale)]))
      return { ...block, props: props as typeof block.props }
    }),
  }
}
