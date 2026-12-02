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
    root: { props: { title: 'Home', description: 'Demo storefront rendered locally. Sample content only.' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'demo-home-hero',
          _v: 1,
          headline: 'Demo storefront (sample content)',
          subheadline: 'This site is generated from built-in demo data to show that the buyer site starts locally.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      inquiryForm(
        'demo-home-inquiry',
        'Send a test inquiry',
        'Send inquiry',
        'Thank you. This is a demo site.',
        'By submitting this form you agree that we process your contact details to reply.',
      ),
    ],
  },
  CONTACT: {
    root: { props: { title: 'Contact', description: 'Contact form of the demo storefront.' } },
    content: [
      inquiryForm(
        'demo-contact-inquiry',
        'Contact us',
        'Submit inquiry',
        'Thank you. This is a demo site.',
        'By submitting this form you agree that we process your contact details to reply.',
      ),
    ],
  },
  PRIVACY: richText('demo-privacy', 'Privacy Policy', 'Demo privacy policy.', 'Demo content: business contact details are only used to answer inquiries.'),
  TERMS: richText('demo-terms', 'Terms of Service', 'Demo terms of service.', 'Demo content: quotations are subject to written confirmation.'),
  NOT_FOUND: richText('demo-404', 'Page not found', 'The requested page could not be found.', 'The page you requested could not be found.', true),
}

const ZH: Readonly<Record<keyof typeof PAGE_IDS, PageData>> = {
  HOME: {
    root: { props: { title: '首页', description: '本机渲染的演示站点，内容仅为示例。' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'demo-home-hero',
          _v: 1,
          headline: '演示站点（示例内容）',
          subheadline: '本站由内置演示数据生成，用来说明买家站点能在本机启动。',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      inquiryForm('demo-home-inquiry', '发一条测试询盘', '发送询盘', '谢谢。这是演示站点。', '提交即表示同意我们为回复询盘处理你的联系方式。'),
    ],
  },
  CONTACT: {
    root: { props: { title: '联系我们', description: '演示站点的联系表单。' } },
    content: [inquiryForm('demo-contact-inquiry', '联系我们', '提交询盘', '谢谢。这是演示站点。', '提交即表示同意我们为回复询盘处理你的联系方式。')],
  },
  PRIVACY: richText('demo-privacy', '隐私政策', '演示隐私政策。', '演示内容：商务联系方式只用于回复询盘。'),
  TERMS: richText('demo-terms', '服务条款', '演示服务条款。', '演示内容：报价以书面确认为准。'),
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
      copyright: { en: 'Demo content. All rights reserved.', 'zh-CN': '演示内容，保留所有权利。' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'export@demo.example' },
    seo: {
      titleTemplate: { en: '%s · Demo Lighting Co.', 'zh-CN': '%s · 演示灯饰公司' },
      defaultDescription: { en: 'Demo storefront rendered locally.', 'zh-CN': '本机渲染的演示站点。' },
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
