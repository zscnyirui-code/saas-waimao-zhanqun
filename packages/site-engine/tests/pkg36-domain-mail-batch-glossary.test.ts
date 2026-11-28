import { AppError, factRef } from '@platform/core'
import { CORE_BLOCKS, createRegistry, type PageType } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createDomainHealthAndBatchPatchSuite } from '../src/index.ts'

const REGISTRY = createRegistry(CORE_BLOCKS)

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PAGE_IDS = {
  home: uuid(0x101),
  contact: uuid(0x102),
  privacy: uuid(0x103),
  terms: uuid(0x104),
  notFound: uuid(0x105),
} as const

const FACT_IDS = {
  confirmedPhone: uuid(0x201),
} as const

function makeRichText(text: string) {
  return { blocks: [{ type: 'p', children: [{ text }] }] }
}

function makeBaselineSite() {
  const settings = {
    schemaVersion: 1 as const,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en' as const,
    locales: ['en', 'de'] as const,
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', de: 'Startseite' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', de: 'Kontakt' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: {
        enabled: true,
        label: { en: 'Get a quote', de: 'Angebot anfordern' },
      },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', de: 'Unternehmen' },
          links: [{ label: { en: 'Contact', de: 'Kontakt' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Lumina Industrial Co., Ltd.', de: 'Lumina Industrial GmbH' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@lumina-co.com',
      phone: factRef(FACT_IDS.confirmedPhone),
    },
    seo: {
      titleTemplate: { en: '%s | Lumina Lighting', de: '%s | Lumina Beleuchtung' },
      defaultDescription: {
        en: 'Industrial LED luminaire manufacturer.',
        de: 'Hersteller von industriellen LED-Leuchten.',
      },
    },
    analytics: {},
  }

  const pages: Array<{
    id: string
    type: PageType
    route: string
    document: {
      schemaVersion: 1
      locales: Record<
        string,
        {
          root: { props: { title: string; description?: string } }
          content: Array<Record<string, unknown>>
        }
      >
    }
  }> = [
    {
      id: PAGE_IDS.home,
      type: 'HOME',
      route: '/',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Home' } },
            content: [
              {
                type: 'Hero',
                props: {
                  id: 'hero-home-en',
                  _v: 1,
                  headline: 'Commercial LED Lighting Manufacturer',
                  subheadline: 'Engineered luminaires for warehouses and factories.',
                  media: { kind: 'none' },
                  align: 'start',
                },
              },
            ],
          },
          de: {
            root: { props: { title: 'Startseite' } },
            content: [
              {
                type: 'Hero',
                props: {
                  id: 'hero-home-de',
                  _v: 1,
                  headline: 'Hersteller kommerzieller LED-Beleuchtung',
                  subheadline: 'Entwickelt fuer Lagerhallen und Fabriken.',
                  media: { kind: 'none' },
                  align: 'start',
                },
              },
            ],
          },
        },
      },
    },
    {
      id: PAGE_IDS.contact,
      type: 'CONTACT',
      route: '/contact',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Contact Us' } },
            content: [
              {
                type: 'InquiryForm',
                props: {
                  id: 'inq-form-en',
                  _v: 1,
                  title: 'Send us an inquiry',
                  extraFields: ['company', 'country'],
                  submitLabel: 'Send inquiry',
                  successMessage: 'Thank you. We will reply within one business day.',
                  consentText: 'By submitting this form you agree that we process your details.',
                },
              },
            ],
          },
          de: {
            root: { props: { title: 'Kontakt' } },
            content: [
              {
                type: 'InquiryForm',
                props: {
                  id: 'inq-form-de',
                  _v: 1,
                  title: 'Anfrage senden',
                  extraFields: ['company', 'country'],
                  submitLabel: 'Anfrage absenden',
                  successMessage: 'Vielen Dank.',
                  consentText: 'Mit dem Absenden stimmen Sie der Verarbeitung zu.',
                },
              },
            ],
          },
        },
      },
    },
    {
      id: PAGE_IDS.privacy,
      type: 'PRIVACY',
      route: '/privacy',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Privacy Policy' } },
            content: [{ type: 'RichText', props: { id: 'privacy-en', _v: 1, content: makeRichText('Original privacy notice.'), width: 'normal' } }],
          },
          de: {
            root: { props: { title: 'Datenschutz' } },
            content: [{ type: 'RichText', props: { id: 'privacy-de', _v: 1, content: makeRichText('Datenschutzhinweis.'), width: 'normal' } }],
          },
        },
      },
    },
    {
      id: PAGE_IDS.terms,
      type: 'TERMS',
      route: '/terms',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Terms of Use' } },
            content: [{ type: 'RichText', props: { id: 'terms-en', _v: 1, content: makeRichText('Original terms notice.'), width: 'normal' } }],
          },
          de: {
            root: { props: { title: 'Nutzungsbedingungen' } },
            content: [{ type: 'RichText', props: { id: 'terms-de', _v: 1, content: makeRichText('Nutzungsbedingungen.'), width: 'normal' } }],
          },
        },
      },
    },
    {
      id: PAGE_IDS.notFound,
      type: 'NOT_FOUND',
      route: '/404',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Page Not Found' } },
            content: [{ type: 'RichText', props: { id: 'notfound-en', _v: 1, content: makeRichText('Requested page not found.'), width: 'normal' } }],
          },
          de: {
            root: { props: { title: 'Seite nicht gefunden' } },
            content: [{ type: 'RichText', props: { id: 'notfound-de', _v: 1, content: makeRichText('Seite nicht gefunden.'), width: 'normal' } }],
          },
        },
      },
    },
  ]

  return { settings, pages }
}

function expectAppErrorSync(fn: () => unknown): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  return caught as AppError
}

function readEnglishBlockProp(pages: readonly Record<string, unknown>[], pageId: string, propKey: string): unknown {
  const page = pages.find((p) => p.id === pageId) as { document: { locales: { en: { content: Array<{ props: Record<string, unknown> }> } } } } | undefined
  return page?.document.locales.en.content[0]?.props[propKey]
}

describe('PKG-36 跨页批量改站回退、域名健康、旧域 301、企业邮箱 DNS 与术语反向扫描（J2-03 验收）', () => {
  it('C4-05 stageMultiPagePatchBatch 生成多页变更摘要且暂不污染原站点，commitMultiPagePatchBatch 一次性应用多页修改', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })
    const site = makeBaselineSite()
    const snapshotBeforeStage = structuredClone(site)

    const preview = suite.stageMultiPagePatchBatch({
      tenantId: 'tenant-batch-site-01',
      site,
      locale: 'en',
      perPagePatches: [
        {
          pageId: PAGE_IDS.home,
          summary: 'Upgrade hero headline to IP66 Tri-Proof series',
          operations: [{ op: 'replace', path: '/content/0/props/headline', value: 'IP66 Tri-Proof Industrial LED Manufacturer' }],
        },
        {
          pageId: PAGE_IDS.terms,
          summary: 'Update warranty clause in terms of use',
          operations: [{ op: 'replace', path: '/content/0/props/content', value: makeRichText('Updated 5-year warranty terms.') }],
        },
      ],
    })

    expect(preview.applied).toBe(false)
    expect(preview.tenantId).toBe('tenant-batch-site-01')
    expect(preview.affectedPages).toEqual([
      {
        pageId: PAGE_IDS.home,
        route: '/',
        summary: 'Upgrade hero headline to IP66 Tri-Proof series',
      },
      {
        pageId: PAGE_IDS.terms,
        route: '/terms',
        summary: 'Update warranty clause in terms of use',
      },
    ])

    // 预览阶段绝不污染原入参站点
    expect(site).toEqual(snapshotBeforeStage)

    const committed = suite.commitMultiPagePatchBatch('tenant-batch-site-01', preview.batchId)
    expect(readEnglishBlockProp(committed.pages, PAGE_IDS.home, 'headline')).toBe('IP66 Tri-Proof Industrial LED Manufacturer')
    expect(readEnglishBlockProp(committed.pages, PAGE_IDS.terms, 'content')).toEqual(makeRichText('Updated 5-year warranty terms.'))
  })

  it('C4-05 rollbackMultiPagePatchBatch 将涉及的全部页面一键精确回退至批处理前原状，且拦截跨租户越权操作', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })
    const originalSite = makeBaselineSite()

    const preview = suite.stageMultiPagePatchBatch({
      tenantId: 'tenant-batch-site-02',
      site: originalSite,
      locale: 'en',
      perPagePatches: [
        {
          pageId: PAGE_IDS.home,
          summary: 'Change home headline',
          operations: [{ op: 'replace', path: '/content/0/props/headline', value: 'Temporary Campaign Headline' }],
        },
        {
          pageId: PAGE_IDS.privacy,
          summary: 'Change privacy notice',
          operations: [{ op: 'replace', path: '/content/0/props/content', value: makeRichText('Temporary privacy text.') }],
        },
      ],
    })

    // 跨租户越权提交必须拦截
    expectAppErrorSync(() => suite.commitMultiPagePatchBatch('other-tenant', preview.batchId))

    suite.commitMultiPagePatchBatch('tenant-batch-site-02', preview.batchId)

    // 跨租户越权回退必须拦截
    expectAppErrorSync(() => suite.rollbackMultiPagePatchBatch('other-tenant', preview.batchId))

    const rolledBack = suite.rollbackMultiPagePatchBatch('tenant-batch-site-02', preview.batchId)
    expect(rolledBack).toEqual(originalSite)
  })

  it('C8-07 域名健康监测：CNAME 匹配、SSL 剩余充足且 HTTPS 可达时判定 healthy === true', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const result = suite.evaluateDomainHealth({
      tenantId: 'tenant-dom-01',
      hostname: 'www.lumina-co.com',
      expectedTargetCname: 'edge.neutral-host.test',
      observedCname: 'edge.neutral-host.test.',
      sslDaysRemaining: 45,
      httpsReachable: true,
    })

    expect(result).toEqual({
      healthy: true,
      alerts: [],
    })
  })

  it('C8-07 域名健康监测：准确识别 DNS_DRIFT_DETECTED、SSL_EXPIRING_SOON（<14 天）与 HTTPS_UNREACHABLE', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const unhealthy = suite.evaluateDomainHealth({
      tenantId: 'tenant-dom-02',
      hostname: 'www.lumina-co.com',
      expectedTargetCname: 'edge.neutral-host.test',
      observedCname: 'parked.registrar-dns.example',
      sslDaysRemaining: 13,
      httpsReachable: false,
    })

    expect(unhealthy.healthy).toBe(false)
    expect(unhealthy.alerts).toEqual(expect.arrayContaining(['DNS_DRIFT_DETECTED', 'SSL_EXPIRING_SOON', 'HTTPS_UNREACHABLE']))

    const sslOnly = suite.evaluateDomainHealth({
      tenantId: 'tenant-dom-02',
      hostname: 'www.lumina-co.com',
      expectedTargetCname: 'edge.neutral-host.test',
      observedCname: 'edge.neutral-host.test',
      sslDaysRemaining: 7,
      httpsReachable: true,
    })
    expect(sslOnly.healthy).toBe(false)
    expect(sslOnly.alerts).toEqual(['SSL_EXPIRING_SOON'])
  })

  it('C8-09 旧域路径批量 301 重定向映射：自动匹配同 slug 与近似产品路径生成规范化映射表', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const redirectMap = suite.buildLegacyDomainRedirectMap({
      legacyPaths: ['/index.html', '/contact-us.html', '/products/ufo-high-bay-150w.html', '/privacy-policy/'],
      targetRoutes: ['/', '/contact', '/products/ufo-high-bay-150w', '/privacy', '/terms'],
    })

    expect(redirectMap['/index.html']).toBe('/')
    expect(redirectMap['/contact-us.html']).toBe('/contact')
    expect(redirectMap['/products/ufo-high-bay-150w.html']).toBe('/products/ufo-high-bay-150w')
    expect(redirectMap['/privacy-policy']).toBe('/privacy')
  })

  it('C8-12 / C8-13 营销发信（MARKETING）未配置独立发信子域或与根域相同时抛 AppError 拦截', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    expectAppErrorSync(() =>
      suite.planAndVerifyCorporateEmailDns({
        rootDomain: 'lumina-co.com',
        provider: 'GOOGLE_WORKSPACE',
        purpose: 'MARKETING',
        platformFallbackSenderDomain: 'send.neutral-mail.test',
      }),
    )

    expectAppErrorSync(() =>
      suite.planAndVerifyCorporateEmailDns({
        rootDomain: 'lumina-co.com',
        provider: 'GOOGLE_WORKSPACE',
        purpose: 'MARKETING',
        sendingSubdomain: 'lumina-co.com',
        platformFallbackSenderDomain: 'send.neutral-mail.test',
      }),
    )

    const validMarketingPlan = suite.planAndVerifyCorporateEmailDns({
      rootDomain: 'lumina-co.com',
      provider: 'GOOGLE_WORKSPACE',
      purpose: 'MARKETING',
      sendingSubdomain: 'news.lumina-co.com',
      platformFallbackSenderDomain: 'send.neutral-mail.test',
    })
    expect(validMarketingPlan.effectiveSenderDomain).toBe('news.lumina-co.com')
  })

  it('C8-12 / C8-13 企业邮箱生成标准 SPF/DKIM/DMARC 指引，TXT 未验通时自动回退 PLATFORM_FALLBACK_SENDER', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const plan = suite.planAndVerifyCorporateEmailDns({
      rootDomain: 'lumina-co.com',
      provider: 'GOOGLE_WORKSPACE',
      purpose: 'TRANSACTIONAL',
      observedTxtRecords: [],
      platformFallbackSenderDomain: 'send.neutral-mail.test',
    })

    const serializedRecords = JSON.stringify(plan.requiredRecords)
    expect(serializedRecords).toContain('v=spf1')
    expect(serializedRecords.toLowerCase()).toContain('dkim')
    expect(serializedRecords).toContain('v=DMARC1')
    expect(plan.dnsVerified).toBe(false)
    expect(plan.effectiveSendingMode).toBe('PLATFORM_FALLBACK_SENDER')
  })

  it('C8-12 / C8-13 企业邮箱 DNS TXT 记录全部验证通过后切换为 CUSTOM_DOMAIN_AUTHENTICATED', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const initialPlan = suite.planAndVerifyCorporateEmailDns({
      rootDomain: 'lumina-co.com',
      provider: 'MICROSOFT_365',
      purpose: 'STAFF_MAILBOX',
      observedTxtRecords: [],
      platformFallbackSenderDomain: 'send.neutral-mail.test',
    })

    const requiredTxtValues = initialPlan.requiredRecords.filter((record) => record.type === 'TXT').map((record) => record.value)
    expect(requiredTxtValues.length).toBeGreaterThan(0)

    const verifiedPlan = suite.planAndVerifyCorporateEmailDns({
      rootDomain: 'lumina-co.com',
      provider: 'MICROSOFT_365',
      purpose: 'STAFF_MAILBOX',
      observedTxtRecords: requiredTxtValues,
      platformFallbackSenderDomain: 'send.neutral-mail.test',
    })

    expect(verifiedPlan.dnsVerified).toBe(true)
    expect(verifiedPlan.effectiveSendingMode).toBe('CUSTOM_DOMAIN_AUTHENTICATED')
  })

  it('B7-05 术语词条修改后反向扫描全站已发布页面与社媒帖，精准返回旧译文出现页面、次数及帖子 ID', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })

    const scanResult = suite.scanStaleGlossaryUsagesAcrossContent({
      previousTranslation: 'waterproof lamp',
      updatedTranslation: 'IP66 Tri-Proof Luminaire',
      locale: 'en',
      publishedPages: [
        {
          pageId: PAGE_IDS.home,
          route: '/',
          renderedTextByLocale: {
            en: 'Leading Waterproof Lamp factory. Choose our waterproof lamp for harsh cold-storage warehouses.',
            de: 'Fuehrende Fabrik fuer wasserdichte Lampen.',
          },
        },
        {
          pageId: PAGE_IDS.contact,
          route: '/contact',
          renderedTextByLocale: {
            en: 'Contact our sales engineers for OEM luminaire quotes.',
            de: 'Kontaktieren Sie uns fuer waterproof lamp Muster.',
          },
        },
        {
          pageId: PAGE_IDS.terms,
          route: '/terms',
          renderedTextByLocale: {
            en: '5-year warranty applies to every Industrial Waterproof Lamp order.',
          },
        },
      ],
      socialPosts: [
        {
          postId: 'post-en-hit-01',
          locale: 'en',
          captionText: 'New generation waterproof lamp ready for shipment to Rotterdam! #LED',
        },
        {
          postId: 'post-en-clean-02',
          locale: 'en',
          captionText: 'Visit our booth at Light + Building Frankfurt.',
        },
        {
          postId: 'post-de-other-locale-03',
          locale: 'de',
          captionText: 'Unsere waterproof lamp Serie auf der Messe.',
        },
      ],
    })

    expect(scanResult.affectedPages).toEqual([
      { pageId: PAGE_IDS.home, route: '/', occurrences: 2 },
      { pageId: PAGE_IDS.terms, route: '/terms', occurrences: 1 },
    ])
    expect(scanResult.affectedSocialPostIds).toEqual(['post-en-hit-01'])
  })
})
