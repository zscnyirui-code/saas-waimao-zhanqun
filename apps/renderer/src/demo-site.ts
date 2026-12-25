// FRZ-09 演示站点：渲染器与买家站点“能启动”的本机演示数据。
// 这里的公司、文案全是虚构的演示内容，不引用任何商户事实，也不代表任何真实企业。

import { type PageData, type PageType, SITESPEC_SCHEMA_VERSION, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import { BUILTIN_THEMES } from './builtin-themes.ts'
import type { CompileInput } from './compiler.ts'
import type { SiteSpec } from './types.ts'

export const DEMO_TENANT_ID = '00000000-0000-4000-8000-00000000d001'
export const DEMO_RELEASE_ID = 'rel-demo-frz09'
export const DEMO_HOSTNAME = 'demo.sites.platform.local'
/** 固定日期：同一输入编译两次得到完全一样的文件 */
export const DEMO_TODAY = '2026-12-01'

const PAGE_IDS: Readonly<Record<'HOME' | 'CONTACT' | 'PRIVACY' | 'TERMS' | 'NOT_FOUND', string>> = {
  HOME: '00000000-0000-4000-8000-00000000d101',
  CONTACT: '00000000-0000-4000-8000-00000000d102',
  PRIVACY: '00000000-0000-4000-8000-00000000d103',
  TERMS: '00000000-0000-4000-8000-00000000d104',
  NOT_FOUND: '00000000-0000-4000-8000-00000000d105',
}

const ROUTES: Readonly<Record<keyof typeof PAGE_IDS, string>> = {
  HOME: '/',
  CONTACT: '/contact',
  PRIVACY: '/privacy',
  TERMS: '/terms',
  NOT_FOUND: '/not-found',
}

function richText(id: string, title: string, description: string, text: string, noindex = false): PageData {
  return {
    root: { props: { title, description, ...(noindex ? { noindex: true } : {}) } },
    content: [
      {
        type: 'RichText',
        props: { id, _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } },
      },
    ],
  }
}

function inquiryForm(id: string, title: string, submitLabel: string, successMessage: string, consentText: string) {
  return { type: 'InquiryForm', props: { id, _v: 1, title, extraFields: ['company', 'country'], submitLabel, successMessage, consentText } }
}

const EN: Readonly<Record<keyof typeof PAGE_IDS, PageData>> = {
  HOME: {
    root: { props: { title: 'Home', description: 'Commercial LED lighting manufacturer for global B2B projects.' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'demo-home-hero',
          _v: 1,
          headline: 'Demo storefront (sample content)',
          subheadline: 'Explore commercial LED lighting solutions or send a direct project inquiry.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      inquiryForm(
        'demo-home-inquiry',
        'Send an inquiry',
        'Send inquiry',
        'Thank you. Your inquiry has been received.',
        'By submitting this form you agree that we process your contact details to reply.',
      ),
    ],
  },
  CONTACT: {
    root: { props: { title: 'Contact', description: 'Contact our export sales team for quotations and technical support.' } },
    content: [
      inquiryForm(
        'demo-contact-inquiry',
        'Contact us',
        'Submit inquiry',
        'Thank you. Your inquiry has been received.',
        'By submitting this form you agree that we process your contact details to reply.',
      ),
    ],
  },
  PRIVACY: richText(
    'demo-privacy',
    'Privacy Policy',
    'How business contact details are handled for trade inquiries.',
    'Demo content: business contact details are only used to answer inquiries.',
  ),
  TERMS: richText('demo-terms', 'Terms of Service', 'General trade quotation and supply terms.', 'Commercial quotations are subject to written confirmation.'),
  NOT_FOUND: richText('demo-404', 'Page not found', 'The requested page could not be found.', 'The page you requested could not be found.', true),
}

const ZH: Readonly<Record<keyof typeof PAGE_IDS, PageData>> = {
  HOME: {
    root: { props: { title: '首页', description: '面向全球工程项目的商用 LED 照明制造商。' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'demo-home-hero',
          _v: 1,
          headline: '商用 LED 照明工程解决方案',
          subheadline: '浏览商用 LED 照明方案，或直接提交项目询盘。',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      inquiryForm('demo-home-inquiry', '发送询盘', '发送询盘', '感谢联系，我们已收到您的询盘。', '提交即表示同意我们为回复询盘处理你的联系方式。'),
    ],
  },
  CONTACT: {
    root: { props: { title: '联系我们', description: '联系外贸销售团队获取报价与技术支持。' } },
    content: [inquiryForm('demo-contact-inquiry', '联系我们', '提交询盘', '感谢联系，我们已收到您的询盘。', '提交即表示同意我们为回复询盘处理你的联系方式。')],
  },
  PRIVACY: richText('demo-privacy', '隐私政策', '外贸询盘与商务联系方式处理说明。', '商务联系方式仅用于回复询盘与提供报价支持。'),
  TERMS: richText('demo-terms', '服务条款', '外贸报价与供货通用条款。', '商业报价以书面确认为准。'),
  NOT_FOUND: richText('demo-404', '页面不存在', '找不到你要的页面。', '找不到你要的页面。', true),
}

export function buildDemoSiteSpec(): SiteSpec {
  const types = Object.keys(PAGE_IDS) as (keyof typeof PAGE_IDS)[]
  const pages: SitePageInput[] = types.map((type) => ({
    id: PAGE_IDS[type],
    type: type as PageType,
    route: ROUTES[type],
    document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: { en: EN[type], 'zh-CN': ZH[type] } },
  }))
  const theme = BUILTIN_THEMES.find((t) => t.industry === 'lighting') ?? BUILTIN_THEMES[0]
  if (!theme) throw new Error('渲染器里没有内置主题')
  const settings: SiteSettings = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      name: { en: 'Northlight Lighting', 'zh-CN': '诺光照明' },
      logo: null,
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页' }, link: { kind: 'page', pageId: PAGE_IDS.HOME } },
        { label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'page', pageId: PAGE_IDS.CONTACT } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Inquire now', 'zh-CN': '立即询盘' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: PAGE_IDS.PRIVACY, termsPageId: PAGE_IDS.TERMS },
      copyright: { en: 'Northlight Lighting. All rights reserved.', 'zh-CN': '诺光照明。保留所有权利。' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'export@demo.example' },
    seo: {
      titleTemplate: { en: '%s · Northlight Lighting', 'zh-CN': '%s · 诺光照明' },
      defaultDescription: { en: 'Commercial LED lighting supplier for global projects.', 'zh-CN': '面向全球工程项目的商用 LED 照明供应商。' },
    },
    analytics: {},
  }
  return { settings, pages }
}

/** 演示站点的完整编译输入（没有事实引用，也没有素材） */
export function buildDemoCompileInput(): CompileInput {
  const site = buildDemoSiteSpec()
  const theme = BUILTIN_THEMES.find((t) => t.id === site.settings.theme.id)
  if (!theme) throw new Error('演示站点的主题不在内置主题里')
  return {
    tenantId: DEMO_TENANT_ID,
    releaseId: DEMO_RELEASE_ID,
    baseUrl: `https://${DEMO_HOSTNAME}`,
    trustLevel: 'T0',
    servingState: 'NORMAL',
    today: DEMO_TODAY,
    site,
    theme,
    confirmedFacts: new Map(),
    assets: new Map(),
  }
}
