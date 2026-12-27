import type { PageType } from '@platform/sitespec'

const NAMES: Record<PageType, readonly [zh: string, en: string]> = {
  HOME: ['首页', 'Home'],
  CATEGORY: ['产品分类', 'Category'],
  PRODUCT: ['产品页', 'Product'],
  ABOUT: ['关于我们', 'About'],
  FACTORY: ['工厂与产能', 'Factory'],
  OEM: ['定制服务', 'OEM / ODM'],
  DOWNLOADS: ['资料下载', 'Downloads'],
  CONTACT: ['联系我们', 'Contact'],
  FAQ: ['常见问题', 'FAQ'],
  ARTICLE_LIST: ['文章列表', 'Article list'],
  ARTICLE: ['文章', 'Article'],
  PRIVACY: ['隐私政策', 'Privacy policy'],
  TERMS: ['服务条款', 'Terms'],
  LEGAL: ['法律声明', 'Legal notice'],
  NOT_FOUND: ['找不到页面', 'Page not found'],
  CUSTOM: ['自定义页面', 'Custom page'],
}

/** A page's kind in the merchant's words. */
export const pageTypeName = (type: string, zh: boolean): string => NAMES[type as PageType]?.[zh ? 0 : 1] ?? type
