// An Arabic + English site whose product text, company name and contact details were not translated.
import { type FactRecord, factRef } from '@platform/core'
import type { PageData, PageType, SiteSettings } from '@platform/sitespec'
import { BUILTIN_THEMES } from '../src/builtin-themes.ts'
import type { CompileInput } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const HOME = uuid(0x461)
const PRODUCT = uuid(0x462)
const CONTACT = uuid(0x463)
const FACT = { size: uuid(0x4f1), phone: uuid(0x4f2), sku: uuid(0x4f3) } as const

export const COMPANY = 'Lumen Bright Trading Co., Ltd.'
export const SUMMARY = 'LED Panel Light 600×600 for offices and warehouses.'
export const PHONE = '+86 755 8800 9911'
export const SIZE = '600 × 600 × 12 mm'
export const EMAIL = 'sales@lumenbright.example'
export const ARABIC_WITH_TOKENS = `اتصل بنا على ${PHONE} أو ${EMAIL}. الطراز LP-600/40W.`
export const ARABIC_STARTING_LATIN = 'CE و ENEC شهادات معتمدة.'

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>): Block => ({ type, props: { id, _v: 1, ...props } }) as Block

const fact = (id: string, text: string): FactRecord => ({
  id,
  subjectType: 'PRODUCT',
  subjectId: null,
  attributeKey: `attr_${id.slice(-3)}`,
  value: { t: 'text', text },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: null,
})

export function site(locales: readonly ('en' | 'ar')[] = ['en', 'ar']): CompileInput {
  const doc = (content: (locale: string) => Block[], title: string) => ({
    schemaVersion: 1 as const,
    locales: Object.fromEntries(locales.map((l) => [l, { root: { props: { title, description: SUMMARY } }, content: content(l) }])),
  })
  const settings = {
    schemaVersion: 1,
    theme: { id: BUILTIN_THEMES[0]?.id },
    defaultLocale: 'en',
    locales: [...locales],
    header: {
      logo: null,
      nav: [{ label: { en: 'Home', ar: 'الرئيسية' }, link: { kind: 'page', pageId: HOME } }],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get Quote', ar: 'اطلب عرض سعر' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: uuid(0x470), termsPageId: uuid(0x471) },
      copyright: { en: COMPANY, ar: COMPANY },
      social: [],
      aiNotice: true,
    },
    contact: { email: EMAIL, phone: PHONE, address: 'No. 88 Export Ave, Shenzhen, China.' },
    seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Lighting exporter.' } },
    analytics: {},
  } as unknown as SiteSettings

  return {
    tenantId: uuid(0x4d),
    releaseId: 'rel-b46-rtl',
    baseUrl: 'https://b46.sites.neutral-host.test',
    trustLevel: 'T2',
    today: '2026-12-29',
    theme: BUILTIN_THEMES[0] as CompileInput['theme'],
    confirmedFacts: new Map([
      [FACT.size, fact(FACT.size, SIZE)],
      [FACT.phone, fact(FACT.phone, PHONE)],
      [FACT.sku, fact(FACT.sku, 'LP-600/40W')],
    ]),
    assets: new Map(),
    products: [{ id: uuid(0x4a1), sku: 'LP-600/40W', name: 'LED Panel Light 600×600', summary: SUMMARY, detailHref: '/products/panel' }],
    site: {
      settings,
      pages: [
        {
          id: HOME,
          type: 'HOME' as PageType,
          route: '/',
          document: doc(
            (l) => [
              block('Announcement', 'h', { text: SUMMARY, tone: 'info' }),
              block('ProductGrid', 'g', {
                title: l === 'ar' ? 'المنتجات' : 'Products',
                source: { kind: 'all' },
                limit: 6,
                columns: 3,
                showInquiryButton: true,
              }),
              block('RichText', 'r', {
                width: 'normal',
                content: {
                  blocks: [
                    { type: 'p', children: [{ text: ARABIC_WITH_TOKENS }] },
                    { type: 'p', children: [{ text: ARABIC_STARTING_LATIN }] },
                    { type: 'p', children: [{ text: `${COMPANY} ships A & B series, 2 < 3.` }] },
                  ],
                },
              }),
              block('InquiryForm', 'q', {
                title: l === 'ar' ? 'اطلب عرض سعر' : 'Ask',
                extraFields: ['company', 'phone'],
                submitLabel: 'Send',
                successMessage: 'OK',
                consentText: 'Used to reply only.',
              }),
            ],
            'LED panels',
          ),
        },
        {
          id: PRODUCT,
          type: 'CUSTOM' as PageType,
          route: '/products/panel',
          document: doc(
            (l) => [
              block('Breadcrumb', 'c', { homeLabel: l === 'ar' ? 'الرئيسية' : 'Home', items: [{ label: 'LED Panels (600 mm)' }, { label: 'LP-600/40W' }] }),
              block('SpecTable', 's', {
                title: l === 'ar' ? 'المواصفات' : 'Specs',
                striped: true,
                source: {
                  kind: 'rows',
                  rows: [
                    { label: 'Size (L × W × H)', value: factRef(FACT.size) },
                    { label: 'Phone', value: factRef(FACT.phone) },
                    { label: 'SKU', value: factRef(FACT.sku) },
                  ],
                },
              }),
            ],
            'LED Panel Light 600×600',
          ),
        },
        {
          id: CONTACT,
          type: 'CONTACT' as PageType,
          route: '/contact',
          document: doc(
            () => [
              block('InquiryForm', 'ci', {
                title: 'Contact',
                extraFields: ['phone'],
                submitLabel: 'Send',
                successMessage: 'OK',
                consentText: 'Used to reply only.',
              }),
            ],
            'Contact',
          ),
        },
        ...(['PRIVACY', 'TERMS', 'NOT_FOUND'] as const).map((type, i) => ({
          id: uuid(0x470 + i),
          type: type as PageType,
          route: ['/privacy', '/terms', '/404'][i] as string,
          document: doc(() => [block('RichText', `x${i}`, { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: SUMMARY }] }] } })], type),
        })),
      ],
    },
  }
}
