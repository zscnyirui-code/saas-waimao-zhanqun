// 后台的信息架构（共用规范 5.4）。导航只在这里定义一处：桌面端的左侧导航和手机端的底部入口都读它。
import type { Messages } from '@platform/i18n'

export type NavKey = keyof Messages['nav']

export interface NavItem {
  key: NavKey
  href: string
  children?: NavItem[]
}

/** 桌面端左侧导航 */
export const DESKTOP_NAV: NavItem[] = [
  { key: 'home', href: '/' },
  { key: 'inquiries', href: '/inquiries' },
  { key: 'customers', href: '/customers' },
  { key: 'quotes', href: '/quotes' },
  {
    key: 'site',
    href: '/site',
    children: [
      { key: 'sitePages', href: '/site/pages' },
      { key: 'siteTheme', href: '/site/theme' },
      { key: 'siteDomains', href: '/site/domains' },
      { key: 'siteReleases', href: '/site/releases' },
    ],
  },
  { key: 'products', href: '/products' },
  { key: 'facts', href: '/facts' },
  { key: 'assets', href: '/assets' },
  {
    key: 'marketing',
    href: '/marketing',
    children: [
      { key: 'marketingAccounts', href: '/marketing/accounts' },
      { key: 'marketingPlans', href: '/marketing/plans' },
      { key: 'marketingPosts', href: '/marketing/posts' },
      { key: 'marketingGrants', href: '/marketing/grants' },
    ],
  },
  { key: 'analytics', href: '/analytics' },
  { key: 'wallet', href: '/wallet' },
  { key: 'settings', href: '/settings' },
]

/** 手机端底部五个入口：首页、询盘、网站、营销、更多 */
export const MOBILE_NAV: NavItem[] = [
  { key: 'home', href: '/' },
  { key: 'inquiries', href: '/inquiries' },
  { key: 'site', href: '/site' },
  { key: 'marketing', href: '/marketing' },
  { key: 'more', href: '/more' },
]
