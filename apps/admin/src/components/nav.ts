// 后台的信息架构（共用规范 5.4）。导航只在这里定义一处：桌面端的左侧导航和手机端的底部入口都读它。
import type { Messages } from '@platform/i18n'

export type NavKey = keyof Messages['nav']

/** 有图标的一级入口（图标见 nav-icons.tsx） */
export type NavIconKey =
  | 'home'
  | 'inquiries'
  | 'liveChat'
  | 'customers'
  | 'quotes'
  | 'site'
  | 'products'
  | 'facts'
  | 'assets'
  | 'marketing'
  | 'automation'
  | 'analytics'
  | 'wallet'
  | 'settings'
  | 'more'

export interface NavItem {
  key: NavKey
  icon?: NavIconKey
  href: string
  children?: NavItem[]
}

/** 桌面端左侧导航：14 项，与 Figma 统一侧栏 AppSidebar 一致（共用规范 5.4） */
export const DESKTOP_NAV: NavItem[] = [
  { key: 'home', icon: 'home', href: '/' },
  { key: 'inquiries', icon: 'inquiries', href: '/inquiries' },
  { key: 'liveChat', icon: 'liveChat', href: '/live-chat' },
  { key: 'customers', icon: 'customers', href: '/customers' },
  { key: 'quotes', icon: 'quotes', href: '/quotes' },
  {
    key: 'site',
    icon: 'site',
    href: '/site',
    children: [
      { key: 'sitePages', href: '/site/pages/live' },
      { key: 'siteTheme', href: '/site/theme' },
      { key: 'siteDomains', href: '/site/domains' },
      { key: 'siteReleases', href: '/site/releases' },
    ],
  },
  { key: 'products', icon: 'products', href: '/products' },
  { key: 'facts', icon: 'facts', href: '/facts' },
  { key: 'assets', icon: 'assets', href: '/assets' },
  {
    key: 'marketing',
    icon: 'marketing',
    href: '/marketing',
    children: [
      { key: 'marketingAccounts', href: '/marketing/accounts' },
      { key: 'marketingPlans', href: '/marketing/plans' },
      { key: 'marketingPosts', href: '/marketing/posts' },
      { key: 'marketingGrants', href: '/marketing/grants' },
    ],
  },
  { key: 'automation', icon: 'automation', href: '/automation' },
  { key: 'analytics', icon: 'analytics', href: '/analytics' },
  { key: 'wallet', icon: 'wallet', href: '/wallet' },
  { key: 'settings', icon: 'settings', href: '/settings', children: [{ key: 'helpCenter', href: '/help' }] },
]

/** 手机端底部五个入口：首页、询盘、网站、营销、更多 */
export const MOBILE_NAV: NavItem[] = [
  { key: 'home', icon: 'home', href: '/' },
  { key: 'inquiries', icon: 'inquiries', href: '/inquiries' },
  { key: 'site', icon: 'site', href: '/site' },
  { key: 'marketing', icon: 'marketing', href: '/marketing' },
  { key: 'more', icon: 'more', href: '/more' },
]

/** 当前路径是否落在某个导航入口下（首页只精确匹配） */
export function isCurrentPath(current: string, href: string): boolean {
  return href === '/' ? current === '/' : current === href || current.startsWith(`${href}/`)
}
