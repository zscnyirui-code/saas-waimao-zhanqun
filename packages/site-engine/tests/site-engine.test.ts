import { createAdapterSuite } from '@platform/adapters'
import { AppError, type FactRecord, factRef, type TrustLevel } from '@platform/core'
import { CORE_BLOCKS, createRegistry, type PageType } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type BoundDomainRecord, createSiteEngine, type EdgeHttpResponse, type SiteEngineDeps, type StorefrontServingState } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-site-engine-signing-secret'
const PLATFORM_ROOT_DOMAIN = 'sites.neutral-host.test'
const ADMIN_CONTROL_DOMAIN = 'admin.control-plane.test'
const REGISTRY = createRegistry(CORE_BLOCKS)

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PAGE_IDS = {
  home: uuid(0x101),
  contact: uuid(0x102),
  privacy: uuid(0x103),
  terms: uuid(0x104),
  notFound: uuid(0x105),
  product: uuid(0x106),
} as const

const PRODUCT_IDS = {
  highBay: uuid(0x401),
} as const

const FACT_IDS = {
  confirmedPhone: uuid(0x201),
  confirmedLumen: uuid(0x202),
  confirmedIpRating: uuid(0x203),
  draftEfficiency: uuid(0x204),
  expiredCertificate: uuid(0x205),
} as const

type TestPageEntry = {
  id: string
  type: PageType
  route: string
  document: {
    schemaVersion: 1
    locales: Record<
      string,
      {
        root: { props: { title: string; description?: string } }
        content: unknown[]
      }
    >
  }
}

type TestSiteSettings = {
  schemaVersion: 1
  theme: { id: string }
  defaultLocale: 'en'
  locales: ('en' | 'de' | 'fr')[]
  header: {
    logo: null
    nav: { label: Record<string, string>; link: unknown }[]
    languageSwitcher: boolean
    inquiryButton: { enabled: boolean; label: Record<string, string> }
  }
  footer: {
    columns: { title: Record<string, string>; links: { label: Record<string, string>; link: unknown }[] }[]
    legal: { privacyPageId: string; termsPageId: string }
    copyright: Record<string, string>
    social: unknown[]
    aiNotice: boolean
  }
  contact: {
    email?: unknown
    phone?: unknown
  }
  seo: {
    titleTemplate: Record<string, string>
    defaultDescription: Record<string, string>
  }
  analytics: Record<string, never>
}

function createHarness(opts?: { maxCustomDomainsPerTenant?: number }) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const deps: SiteEngineDeps = {
    edgeKv: suite.edgeKv,
    storage: suite.storage,
    customDomain: suite.customDomain,
    blockRegistry: REGISTRY,
    platformSiteRootDomain: PLATFORM_ROOT_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    signingSecret: TEST_SIGNING_SECRET,
    ...(opts?.maxCustomDomainsPerTenant !== undefined ? { maxCustomDomainsPerTenant: opts.maxCustomDomainsPerTenant } : {}),
  }
  const engine = createSiteEngine(deps)
  return { engine, suite }
}

function getHeader(headers: Readonly<Record<string, string>>, targetName: string): string | undefined {
  const target = targetName.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCodes: AppError['code'] | readonly AppError['code'][]): Promise<AppError> {
  const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes]
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  const appErr = caught as AppError
  expect(allowed).toContain(appErr.code)
  return appErr
}

function makeBaselineSettings(opts?: { inquiryButtonEnabled?: boolean }): TestSiteSettings {
  return {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'de', 'fr'],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home', de: 'Startseite', fr: 'Accueil' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', de: 'Kontakt', fr: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: {
        enabled: opts?.inquiryButtonEnabled ?? true,
        label: { en: 'Get a quote', de: 'Angebot anfordern', fr: 'Demander un devis' },
      },
    },
    footer: {
      columns: [
        {
          title: { en: 'Company', de: 'Unternehmen', fr: 'Entreprise' },
          links: [{ label: { en: 'Contact', de: 'Kontakt', fr: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
        },
      ],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Lumina Industrial Co., Ltd.', de: 'Lumina Industrial GmbH', fr: 'Lumina Industrial SAS' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@lumina-co.com',
      phone: factRef(FACT_IDS.confirmedPhone),
    },
    seo: {
      titleTemplate: { en: '%s | Lumina Lighting', de: '%s | Lumina Beleuchtung', fr: '%s | Lumina Eclairage' },
      defaultDescription: {
        en: 'Industrial LED luminaire manufacturer.',
        de: 'Hersteller von industriellen LED-Leuchten.',
        fr: 'Fabricant de luminaires LED industriels.',
      },
    },
    analytics: {},
  }
}

function makeRichText(text: string) {
  return { blocks: [{ type: 'p', children: [{ text }] }] }
}

function makeBaselinePages(): TestPageEntry[] {
  return [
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
          fr: {
            root: { props: { title: 'Accueil' } },
            content: [
              {
                type: 'Hero',
                props: {
                  id: 'hero-home-fr',
                  _v: 1,
                  headline: 'Fabricant d eclairage LED commercial',
                  subheadline: 'Luminaires concus pour entrepots et usines.',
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
                  consentText: 'By submitting this form you agree that we process your details to answer your inquiry.',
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
                  successMessage: 'Vielen Dank. Wir antworten innerhalb eines Werktags.',
                  consentText: 'Mit dem Absenden stimmen Sie der Verarbeitung Ihrer Angaben zu.',
                },
              },
            ],
          },
          fr: {
            root: { props: { title: 'Contact' } },
            content: [
              {
                type: 'InquiryForm',
                props: {
                  id: 'inq-form-fr',
                  _v: 1,
                  title: 'Envoyer une demande',
                  extraFields: ['company', 'country'],
                  submitLabel: 'Envoyer',
                  successMessage: 'Merci. Nous repondrons sous un jour ouvrable.',
                  consentText: 'En soumettant ce formulaire, vous acceptez le traitement de vos donnees.',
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
            content: [{ type: 'RichText', props: { id: 'privacy-en', _v: 1, content: makeRichText('Privacy notice template.'), width: 'normal' } }],
          },
          de: {
            root: { props: { title: 'Datenschutz' } },
            content: [{ type: 'RichText', props: { id: 'privacy-de', _v: 1, content: makeRichText('Datenschutzhinweis.'), width: 'normal' } }],
          },
          fr: {
            root: { props: { title: 'Confidentialite' } },
            content: [{ type: 'RichText', props: { id: 'privacy-fr', _v: 1, content: makeRichText('Politique de confidentialite.'), width: 'normal' } }],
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
            content: [{ type: 'RichText', props: { id: 'terms-en', _v: 1, content: makeRichText('Terms template.'), width: 'normal' } }],
          },
          de: {
            root: { props: { title: 'Nutzungsbedingungen' } },
            content: [{ type: 'RichText', props: { id: 'terms-de', _v: 1, content: makeRichText('Nutzungsbedingungen.'), width: 'normal' } }],
          },
          fr: {
            root: { props: { title: 'Conditions d utilisation' } },
            content: [{ type: 'RichText', props: { id: 'terms-fr', _v: 1, content: makeRichText('Conditions d utilisation.'), width: 'normal' } }],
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
          fr: {
            root: { props: { title: 'Page introuvable' } },
            content: [{ type: 'RichText', props: { id: 'notfound-fr', _v: 1, content: makeRichText('Page introuvable.'), width: 'normal' } }],
          },
        },
      },
    },
  ]
}

describe('@platform/site-engine C2/C4/C5/C7/C8/C9/C10 独立 TDD 验收测试', () => {
  describe('C8-01 平台子域名校验与品牌同形异义字防仿冒拦截', () => {
    it('放行合规子域名并标准化为小写，allocatePlatformSubdomain 返回完整平台子域', () => {
      const { engine } = createHarness()

      const check1 = engine.validatePlatformSubdomain('lumina-lighting')
      expect(check1).toEqual({ allowed: true, normalizedLabel: 'lumina-lighting' })
      expect(check1.reasonCode).toBeUndefined()

      const check2 = engine.validatePlatformSubdomain('  Apex-Power01 ')
      expect(check2.allowed).toBe(true)
      expect(check2.normalizedLabel).toBe('apex-power01')

      const fqdn = engine.allocatePlatformSubdomain('tenant-lumina', 'Lumina-Lighting')
      expect(fqdn).toBe(`lumina-lighting.${PLATFORM_ROOT_DOMAIN}`)
    })

    it('拒绝过短、过长或空标签并返回 invalid_length', () => {
      const { engine } = createHarness()

      for (const badLength of ['', 'a', 'ab', 'a'.repeat(64)]) {
        const res = engine.validatePlatformSubdomain(badLength)
        expect(res.allowed).toBe(false)
        expect(res.reasonCode).toBe('invalid_length')
      }
    })

    it('拒绝连字符开头/结尾与非法字符并返回 invalid_chars', () => {
      const { engine } = createHarness()

      for (const badChars of ['-lumina', 'lumina-', 'lumina_light', 'lumina.light', 'lumina light', 'lumina!23']) {
        const res = engine.validatePlatformSubdomain(badChars)
        expect(res.allowed).toBe(false)
        expect(res.reasonCode).toBe('invalid_chars')
      }
    })

    it('拦截全部系统保留词并返回 reserved_word（含大小写变体）', () => {
      const { engine } = createHarness()

      const reservedWords = ['admin', 'api', 'www', 'ops', 'mail', 'billing', 'support', 'cdn', 'static', 'ADMIN', 'Api']
      for (const word of reservedWords) {
        const res = engine.validatePlatformSubdomain(word)
        expect(res.allowed).toBe(false)
        expect(res.reasonCode).toBe('reserved_word')
      }
    })

    it('拦截知名品牌及西里尔同形字/数字仿冒（pаypal, paypa1, g00gle, amaz0n, philips-official, dyson）并返回 brand_impersonation', async () => {
      const { engine } = createHarness()

      const spoofedLabels = [
        'apple',
        'dyson',
        'philips-official',
        'p\u0430ypal', // Cyrillic 'а' (U+0430)
        'paypa1',
        'g00gle',
        'amaz0n',
      ]

      for (const label of spoofedLabels) {
        const res = engine.validatePlatformSubdomain(label)
        expect(res.allowed).toBe(false)
        expect(res.reasonCode).toBe('brand_impersonation')
        await expectAppError(() => engine.allocatePlatformSubdomain('tenant-spoof', label), ['validation_failed', 'invalid_input', 'forbidden'])
      }
    })
  })

  describe('C8-02..08/10..12 自定义域名 T1 门槛、TXT 先验、MX 保护与孤儿 CNAME 清扫', () => {
    it('T0 租户请求绑定自定义域名时抛 AppError(trust_level_required)', async () => {
      const { engine } = createHarness()

      await expectAppError(
        () =>
          engine.requestCustomDomain({
            tenantId: 'tenant-t0',
            trustLevel: 'T0',
            hostname: 'www.lumina-t0.com',
          }),
        'trust_level_required',
      )
    })

    it('安全浏览命中风险的域名请求抛 AppError(validation_failed)', async () => {
      const { engine } = createHarness()

      await expectAppError(
        () =>
          engine.requestCustomDomain({
            tenantId: 'tenant-t1',
            trustLevel: 'T1',
            hostname: 'www.phish-risk.com',
            safeBrowsingFlagged: true,
          }),
        'validation_failed',
      )
    })

    it('超出 maxCustomDomainsPerTenant 上限时抛 AppError(precondition_failed)', async () => {
      const { engine } = createHarness({ maxCustomDomainsPerTenant: 3 })

      await engine.requestCustomDomain({ tenantId: 'tenant-quota', trustLevel: 'T1', hostname: 'www.quota-1.com' })
      await engine.requestCustomDomain({ tenantId: 'tenant-quota', trustLevel: 'T1', hostname: 'shop.quota-2.com' })
      await engine.requestCustomDomain({ tenantId: 'tenant-quota', trustLevel: 'T1', hostname: 'trade.quota-3.com' })

      await expectAppError(
        () => engine.requestCustomDomain({ tenantId: 'tenant-quota', trustLevel: 'T1', hostname: 'extra.quota-4.com' }),
        'precondition_failed',
      )
    })

    it('requestCustomDomain 返回的 dnsSetupGuideNote 明确包含不修改/不删除既有邮件 MX 记录的指引（C8-12）', async () => {
      const { engine } = createHarness()

      const bound = await engine.requestCustomDomain({
        tenantId: 'tenant-mx',
        trustLevel: 'T1',
        hostname: 'www.lumina-mx.com',
      })

      expect(bound.hostname).toBe('www.lumina-mx.com')
      expect(bound.txtVerified).toBe(false)
      expect(bound.sslStatus).toBe('PENDING_TXT')
      expect(bound.txtRecordName.length).toBeGreaterThan(0)
      expect(bound.txtRecordValue.length).toBeGreaterThan(0)
      expect(bound.dnsSetupGuideNote).toMatch(/MX/i)
      expect(bound.dnsSetupGuideNote).toMatch(/不要(?:修改|删除|改动)|勿(?:修改|删除|改动)|保留.*MX|do not (?:modify|delete|remove)/i)
    })

    it('TXT 验证通过前边缘 KV 不切流量；匹配激活后设为 ACTIVE，makePrimary=true 触发旧域与平台子域 301 跳转首选主域', async () => {
      const { engine, suite } = createHarness()
      const tenantId = 'tenant-primary'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-primary')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-01',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': { content: '<!doctype html><html><body>Lumina Home</body></html>', contentType: 'text/html; charset=utf-8' },
          'products/led-panel/index.html': { content: '<!doctype html><html><body>LED Panel</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      const primaryRecord = await engine.requestCustomDomain({
        tenantId,
        trustLevel: 'T1',
        hostname: 'www.lumina-co.com',
      })
      const secondaryRecord = await engine.requestCustomDomain({
        tenantId,
        trustLevel: 'T1',
        hostname: 'shop.lumina-co.com',
      })

      // TXT 验证前 edgeKv 不应绑定自定义域名
      expect(await suite.edgeKv.resolveHost('www.lumina-co.com')).toBeNull()
      expect(await suite.edgeKv.resolveHost('shop.lumina-co.com')).toBeNull()

      // 错误 TXT 不能激活流量
      let wrongResult: BoundDomainRecord | null = null
      let wrongThrew = false
      try {
        wrongResult = await engine.verifyDomainTxtAndActivate({
          tenantId,
          hostname: 'www.lumina-co.com',
          observedTxtValues: ['wrong-txt-record-value'],
          makePrimary: true,
        })
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        wrongThrew = true
      }
      if (!wrongThrew && wrongResult) {
        expect(wrongResult.txtVerified).toBe(false)
        expect(wrongResult.sslStatus).not.toBe('ACTIVE')
      }
      expect(await suite.edgeKv.resolveHost('www.lumina-co.com')).toBeNull()

      // 先激活次域名（非主域）
      const activeSecondary = await engine.verifyDomainTxtAndActivate({
        tenantId,
        hostname: 'shop.lumina-co.com',
        observedTxtValues: [secondaryRecord.txtRecordValue],
        makePrimary: false,
      })
      expect(activeSecondary.txtVerified).toBe(true)
      expect(activeSecondary.sslStatus).toBe('ACTIVE')

      // 匹配 TXT 并设首选主域
      const activePrimary = await engine.verifyDomainTxtAndActivate({
        tenantId,
        hostname: 'www.lumina-co.com',
        observedTxtValues: ['unrelated-txt', primaryRecord.txtRecordValue],
        makePrimary: true,
      })
      expect(activePrimary.txtVerified).toBe(true)
      expect(activePrimary.sslStatus).toBe('ACTIVE')
      expect(activePrimary.isPrimary).toBe(true)

      const pointer = await suite.edgeKv.resolveHost('www.lumina-co.com')
      expect(pointer).not.toBeNull()
      expect(pointer?.tenantId).toBe(tenantId)
      expect(pointer?.releaseId).toBe('rel-01')

      // 平台子域和旧自定义域请求自动 301 跳转到首选主域
      const subRedirect = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/products/led-panel',
      })
      expect(subRedirect.status).toBe(301)
      expect(getHeader(subRedirect.headers, 'location')).toBe('https://www.lumina-co.com/products/led-panel')

      const secRedirect = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: 'shop.lumina-co.com',
        pathname: '/products/led-panel',
      })
      expect(secRedirect.status).toBe(301)
      expect(getHeader(secRedirect.headers, 'location')).toBe('https://www.lumina-co.com/products/led-panel')

      // 首选主域正常 200 返回内容
      const primaryRes = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: 'www.lumina-co.com',
        pathname: '/',
      })
      expect(primaryRes.status).toBe(200)
      expect(primaryRes.body).toContain('Lumina Home')
    })

    it('sweepDanglingDomains 自动从 edgeKv 解绑已删除/不活跃租户域名并列出孤儿 CNAME，且不影响活跃租户', async () => {
      const { engine, suite } = createHarness()

      // 活跃租户
      const activeTenant = 'tenant-active-1'
      engine.allocatePlatformSubdomain(activeTenant, 'active-brand')
      await engine.publishStaticRelease({
        tenantId: activeTenant,
        releaseId: 'rel-active-1',
        trustLevel: 'T1',
        files: { 'index.html': { content: '<html>Active</html>', contentType: 'text/html' } },
      })
      const activeCustom = await engine.requestCustomDomain({
        tenantId: activeTenant,
        trustLevel: 'T1',
        hostname: 'www.active-brand.com',
      })
      await engine.verifyDomainTxtAndActivate({
        tenantId: activeTenant,
        hostname: 'www.active-brand.com',
        observedTxtValues: [activeCustom.txtRecordValue],
        makePrimary: true,
      })

      // 待删除/失活租户
      const deletedTenant = 'tenant-deleted-2'
      const orphanSub = engine.allocatePlatformSubdomain(deletedTenant, 'orphan-brand')
      await engine.publishStaticRelease({
        tenantId: deletedTenant,
        releaseId: 'rel-orphan-1',
        trustLevel: 'T1',
        files: { 'index.html': { content: '<html>Orphan</html>', contentType: 'text/html' } },
      })
      const orphanCustom = await engine.requestCustomDomain({
        tenantId: deletedTenant,
        trustLevel: 'T1',
        hostname: 'www.orphan-shop.com',
      })
      await engine.verifyDomainTxtAndActivate({
        tenantId: deletedTenant,
        hostname: 'www.orphan-shop.com',
        observedTxtValues: [orphanCustom.txtRecordValue],
        makePrimary: true,
      })

      expect(await suite.edgeKv.resolveHost('www.orphan-shop.com')).not.toBeNull()
      expect(await suite.edgeKv.resolveHost(orphanSub)).not.toBeNull()

      const sweepRes = await engine.sweepDanglingDomains(new Set([activeTenant]), [
        'www.active-brand.com',
        'www.orphan-shop.com',
        'stale-cname.dangling-external.com',
      ])

      expect(sweepRes.unboundHostnames).toContain('www.orphan-shop.com')
      expect(sweepRes.unboundHostnames).toContain('stale-cname.dangling-external.com')
      expect(sweepRes.unboundHostnames).not.toContain('www.active-brand.com')

      // 失活租户路由已从 edgeKv 清除，活跃租户保持完好
      expect(await suite.edgeKv.resolveHost('www.orphan-shop.com')).toBeNull()
      expect(await suite.edgeKv.resolveHost(orphanSub)).toBeNull()
      const activeResolved = await suite.edgeKv.resolveHost('www.active-brand.com')
      expect(activeResolved?.tenantId).toBe(activeTenant)
    })
  })

  describe('C4 对话改站受限补丁 + C5 多语言过期追踪 + C9-05 反关键词×城市批量造页', () => {
    it('合法修改源语言文案时返回新站点副本而不修改原对象，并把该页已存在译文语言列入 staleLocalesForPage（C5）', () => {
      const { engine } = createHarness()
      const settings = makeBaselineSettings()
      const pages = makeBaselinePages()
      const site = { settings, pages }

      const result = engine.applySafeConversationPatch({
        site,
        pageId: PAGE_IDS.home,
        locale: 'en',
        operations: [
          {
            op: 'replace',
            path: '/content/0/props/headline',
            value: 'High-Efficiency Industrial LED Luminaires',
          },
        ],
      })

      expect([...result.staleLocalesForPage].sort()).toEqual(['de', 'fr'])

      const updatedHome = result.updatedSite.pages.find((p) => p.id === PAGE_IDS.home) as TestPageEntry | undefined
      const updatedHero = updatedHome?.document.locales.en?.content[0] as { props: { headline: string } } | undefined
      expect(updatedHero?.props.headline).toBe('High-Efficiency Industrial LED Luminaires')

      // 原对象不可变
      const origHero = pages[0]?.document.locales.en?.content[0] as { props: { headline: string } } | undefined
      expect(origHero?.props.headline).toBe('Commercial LED Lighting Manufacturer')
    })

    it('修改非源语言译文或空补丁时不会把源语言标为过期', () => {
      const { engine } = createHarness()
      const site = { settings: makeBaselineSettings(), pages: makeBaselinePages() }

      const deResult = engine.applySafeConversationPatch({
        site,
        pageId: PAGE_IDS.home,
        locale: 'de',
        operations: [
          {
            op: 'replace',
            path: '/content/0/props/headline',
            value: 'Hocheffiziente Industrie-LED-Leuchten',
          },
        ],
      })
      expect(deResult.staleLocalesForPage).toEqual([])

      const noopResult = engine.applySafeConversationPatch({
        site,
        pageId: PAGE_IDS.home,
        locale: 'en',
        operations: [],
      })
      expect(noopResult.staleLocalesForPage).toEqual([])
    })

    it('禁止删除全站唯一的询盘入口区块，抛 AppError(validation_failed)', async () => {
      const { engine } = createHarness()
      // 关掉页头询盘按钮后，CONTACT 页的 InquiryForm 是全站唯一询盘入口
      const site = {
        settings: makeBaselineSettings({ inquiryButtonEnabled: false }),
        pages: makeBaselinePages(),
      }

      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.contact,
            locale: 'en',
            operations: [{ op: 'remove', path: '/content/0' }],
          }),
        'validation_failed',
      )
    })

    it('禁止对话补丁篡改或删除页头、页脚、法律链接或缺失必需页面', async () => {
      const { engine } = createHarness()
      const site = { settings: makeBaselineSettings(), pages: makeBaselinePages() }

      // 企图通过补丁路径越权修改页头/页脚/法律链接
      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [{ op: 'remove', path: '/settings/footer/legal' }],
          }),
        'validation_failed',
      )

      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [{ op: 'remove', path: '/settings/header' }],
          }),
        'validation_failed',
      )

      // 缺失必需页面（如缺少 PRIVACY 页）的站点应拒绝应用补丁
      const incompleteSite = {
        settings: makeBaselineSettings(),
        pages: makeBaselinePages().filter((p) => p.type !== 'PRIVACY'),
      }
      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site: incompleteSite,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [{ op: 'replace', path: '/content/0/props/headline', value: 'Updated Headline' }],
          }),
        'validation_failed',
      )
    })

    it('禁止对话补丁注入 <script> 标签或未在白名单的第三方嵌入组件', async () => {
      const { engine } = createHarness()
      const site = { settings: makeBaselineSettings(), pages: makeBaselinePages() }

      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [
              {
                op: 'replace',
                path: '/content/0/props/headline',
                value: 'Best LED <script>alert(1)</script>',
              },
            ],
          }),
        'validation_failed',
      )

      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [
              {
                op: 'add',
                path: '/content/-',
                value: {
                  type: 'Video',
                  props: {
                    id: 'bad-embed-1',
                    _v: 1,
                    title: 'Unauthorized Embed',
                    video: { provider: 'third-party-widget', videoId: '123456' },
                  },
                },
              },
            ],
          }),
        'validation_failed',
      )

      await expectAppError(
        () =>
          engine.applySafeConversationPatch({
            site,
            pageId: PAGE_IDS.home,
            locale: 'en',
            operations: [
              {
                op: 'add',
                path: '/content/-',
                value: {
                  type: 'CustomHtmlScript',
                  props: { id: 'raw-html-1', _v: 1, html: '<iframe src="https://evil.example"></iframe>' },
                },
              },
            ],
          }),
        'validation_failed',
      )
    })

    it('detectProgrammaticDoorwayAbuse 识别“关键词 × 城市”批量造页并放行正常产品与分类路由', () => {
      const { engine } = createHarness()

      const cities = ['berlin', 'munich', 'hamburg', 'frankfurt', 'cologne', 'stuttgart', 'dusseldorf', 'leipzig', 'dresden', 'bremen', 'hanover', 'nuremberg']
      const doorwayPages = cities.map((city) => ({
        route: `/led-light-in-${city}`,
        title: `Industrial LED Light in ${city.charAt(0).toUpperCase()}${city.slice(1)}`,
      }))

      const abuseRes = engine.detectProgrammaticDoorwayAbuse(doorwayPages)
      expect(abuseRes.abusive).toBe(true)
      expect(abuseRes.matchedPattern).toBeTruthy()

      const normalPages = [
        { route: '/', title: 'Lumina Industrial Lighting' },
        { route: '/about', title: 'About Our Factory' },
        { route: '/categories/high-bay-lights', title: 'High Bay LED Lights' },
        { route: '/categories/street-lights', title: 'Outdoor LED Street Lights' },
        { route: '/products/ufo-high-bay-150w', title: 'UFO High Bay 150W' },
        { route: '/products/linear-tri-proof-40w', title: 'Linear Tri-Proof 40W' },
        { route: '/products/floodlight-200w', title: 'Industrial Floodlight 200W' },
        { route: '/contact', title: 'Contact Sales' },
      ]

      const normalRes = engine.detectProgrammaticDoorwayAbuse(normalPages)
      expect(normalRes.abusive).toBe(false)
    })
  })

  describe('C9-01..04 结构化数据 JSON-LD、sitemap.xml 与 T0 robots.txt', () => {
    const sampleFacts: readonly FactRecord[] = [
      {
        id: FACT_IDS.confirmedLumen,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'luminous_flux',
        value: { t: 'number', n: 15000, unit: 'lm' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: '2028-06-01',
      },
      {
        id: FACT_IDS.confirmedIpRating,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'ip_rating',
        value: { t: 'text', text: 'IP65' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
      {
        id: FACT_IDS.draftEfficiency,
        subjectType: 'PRODUCT',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'draft_efficacy',
        value: { t: 'number', n: 999, unit: 'lm/W' },
        status: 'DRAFT',
        riskLevel: 'HIGH',
        validUntil: null,
      },
      {
        id: FACT_IDS.expiredCertificate,
        subjectType: 'CERTIFICATE',
        subjectId: PRODUCT_IDS.highBay,
        attributeKey: 'legacy_cert',
        value: { t: 'text', text: 'EXPIRED-CERT-999' },
        status: 'EXPIRED',
        riskLevel: 'HIGH',
        validUntil: '2024-01-01',
      },
    ]

    it('buildProductJsonLd 仅写入已确认事实，绝不输出虚构 aggregateRating/review，且隐藏价格时不输出 offers.price', () => {
      const { engine } = createHarness()

      const jsonLd = engine.buildProductJsonLd({
        slug: 'ufo-high-bay-150w',
        name: 'UFO High Bay 150W',
        description: 'Die-cast aluminum industrial luminaire.',
        confirmedFacts: sampleFacts,
        publicPrice: null,
      })

      expect(jsonLd['@context']).toBe('https://schema.org')
      expect(jsonLd['@type']).toBe('Product')
      expect(jsonLd.name).toBe('UFO High Bay 150W')
      expect('aggregateRating' in jsonLd).toBe(false)
      expect('review' in jsonLd).toBe(false)

      const serialized = JSON.stringify(jsonLd)
      expect(serialized).not.toContain('aggregateRating')
      expect(serialized).not.toContain('"review"')
      expect(serialized).toContain('15000')
      expect(serialized).toContain('IP65')
      // 未确认与已过期事实不得进入结构化数据
      expect(serialized).not.toContain('999')
      expect(serialized).not.toContain('draft_efficacy')
      expect(serialized).not.toContain('EXPIRED-CERT-999')

      const offers = jsonLd.offers as Record<string, unknown> | undefined
      expect(offers?.price).toBeUndefined()
    })

    it('buildProductJsonLd 在公开价格时输出合法 Schema.org Product + Offer 且仍无虚构评分', () => {
      const { engine } = createHarness()

      const jsonLd = engine.buildProductJsonLd({
        slug: 'ufo-high-bay-150w',
        name: 'UFO High Bay 150W',
        description: 'Die-cast aluminum industrial luminaire.',
        confirmedFacts: sampleFacts,
        publicPrice: { amountMajor: '128.50', currency: 'USD' },
      })

      expect('aggregateRating' in jsonLd).toBe(false)
      expect('review' in jsonLd).toBe(false)

      const rawOffers = jsonLd.offers
      const offer = (Array.isArray(rawOffers) ? rawOffers[0] : rawOffers) as Record<string, unknown> | undefined
      expect(offer).toBeDefined()
      expect(offer?.['@type']).toBe('Offer')
      expect(offer?.priceCurrency).toBe('USD')
      expect(String(offer?.price)).toBe('128.50')
    })

    it('buildSitemapXml 输出包含规范 URL 与 lastmod 的合法站点地图 XML', () => {
      const { engine } = createHarness()

      const xml = engine.buildSitemapXml('https://www.lumina-co.com/', [
        { path: '/', lastModDate: '2026-11-27' },
        { path: '/products/ufo-high-bay-150w', lastModDate: '2026-11-26' },
      ])

      expect(xml).toContain('<urlset')
      expect(xml).toContain('http://www.sitemaps.org/schemas/sitemap/0.9')
      expect(xml).toContain('<loc>https://www.lumina-co.com/</loc>')
      expect(xml).toContain('<loc>https://www.lumina-co.com/products/ufo-high-bay-150w</loc>')
      expect(xml).toContain('<lastmod>2026-11-26</lastmod>')
    })

    it('buildRobotsTxt 对 T0 或 SUBDOMAIN_ONLY_NOINDEX 一律输出 Disallow: /，对 T1+ NORMAL 输出 Allow: / 与 Sitemap', () => {
      const { engine } = createHarness()

      const cases: Array<{ trustLevel: TrustLevel; servingState: StorefrontServingState; allow: boolean }> = [
        { trustLevel: 'T0', servingState: 'NORMAL', allow: false },
        { trustLevel: 'T0', servingState: 'SUBDOMAIN_ONLY_NOINDEX', allow: false },
        { trustLevel: 'T1', servingState: 'SUBDOMAIN_ONLY_NOINDEX', allow: false },
        { trustLevel: 'T1', servingState: 'FROZEN_ABUSE', allow: false },
        { trustLevel: 'T1', servingState: 'OFFLINE', allow: false },
        { trustLevel: 'T1', servingState: 'NORMAL', allow: true },
        { trustLevel: 'T2', servingState: 'NORMAL', allow: true },
      ]

      for (const item of cases) {
        const txt = engine.buildRobotsTxt({
          baseUrl: 'https://www.lumina-co.com/',
          trustLevel: item.trustLevel,
          servingState: item.servingState,
        })
        expect(txt).toContain('User-agent: *')
        if (item.allow) {
          expect(txt).toContain('Allow: /')
          expect(txt).not.toContain('Disallow: /')
          expect(txt).toContain('Sitemap: https://www.lumina-co.com/sitemap.xml')
        } else {
          expect(txt).toContain('Disallow: /')
          expect(txt).not.toContain('Allow: /')
        }
      }
    })
  })

  describe('C7 边缘静态发布、域隔离、安全响应头、Cookie 隔离、冻结中性页与签名预览', () => {
    it('publishStaticRelease 将资源写入 storage 的 releases/<tenantId>/<releaseId>/ 并更新 edgeKv，照常响应静态页面与资源', async () => {
      const { engine, suite } = createHarness()
      const tenantId = 'tenant-c7-pub'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-c7')

      const published = await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-20261127',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': {
            content: '<!doctype html><html><head><title>Lumina</title></head><body><h1>Lumina Industrial</h1></body></html>',
            contentType: 'text/html; charset=utf-8',
          },
          'assets/site.a1b2c3d4.css': { content: 'body{margin:0;color:#111}', contentType: 'text/css; charset=utf-8' },
          '404.html': { content: '<!doctype html><html><body><h1>Not Found</h1></body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      expect(published.storagePrefix).toMatch(new RegExp(`^releases/${tenantId}/rel-20261127/?$`))
      const prefix = published.storagePrefix.replace(/\/+$/, '')

      const htmlObj = await suite.storage.getObject({ tenantId, path: `${prefix}/index.html` })
      expect(htmlObj).not.toBeNull()
      expect(new TextDecoder().decode(htmlObj?.body)).toContain('Lumina Industrial')

      const cssObj = await suite.storage.getObject({ tenantId, path: `${prefix}/assets/site.a1b2c3d4.css` })
      expect(cssObj).not.toBeNull()
      expect(cssObj?.meta.contentType).toContain('text/css')

      const kvPointer = await suite.edgeKv.resolveHost(subdomain)
      expect(kvPointer).not.toBeNull()
      expect(kvPointer?.tenantId).toBe(tenantId)
      expect(kvPointer?.releaseId).toBe('rel-20261127')

      const htmlRes = await engine.handleStorefrontRequest({ method: 'GET', hostname: subdomain, pathname: '/' })
      expect(htmlRes.status).toBe(200)
      expect(htmlRes.body).toContain('Lumina Industrial')

      const cssRes = await engine.handleStorefrontRequest({ method: 'GET', hostname: subdomain, pathname: '/assets/site.a1b2c3d4.css' })
      expect(cssRes.status).toBe(200)
      expect(getHeader(cssRes.headers, 'content-type')).toContain('text/css')
      expect(cssRes.body).toContain('body{margin:0;color:#111}')

      const missingRes = await engine.handleStorefrontRequest({ method: 'GET', hostname: subdomain, pathname: '/nonexistent-route' })
      expect(missingRes.status).toBe(404)
    })

    it('严禁后台域托管：请求 hostname 为 adminControlPlaneDomain 时立即返回 403 或 421', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-admin-iso'
      engine.allocatePlatformSubdomain(tenantId, 'lumina-iso')
      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-iso-1',
        trustLevel: 'T1',
        files: { 'index.html': { content: '<html>Storefront</html>', contentType: 'text/html' } },
      })

      for (const host of [ADMIN_CONTROL_DOMAIN, ADMIN_CONTROL_DOMAIN.toUpperCase()]) {
        const res = await engine.handleStorefrontRequest({
          method: 'GET',
          hostname: host,
          pathname: '/',
        })
        expect([403, 421]).toContain(res.status)
        expect(res.body).not.toContain('Storefront')
      }
    })

    it('携带后台 Cookie 访问买家站时返回完整 C7 安全响应头，且绝不下发 Set-Cookie 或回显任何 Cookie', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-sec'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-sec')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-sec-1',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': { content: '<!doctype html><html><body>Secure Storefront</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      const res: EdgeHttpResponse = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/',
        headers: {
          Cookie: 'admin_session=test-admin-session-token; other=1',
        },
      })

      expect(res.status).toBe(200)
      expect(getHeader(res.headers, 'content-security-policy')).toBeTruthy()
      expect(getHeader(res.headers, 'strict-transport-security')).toMatch(/max-age=\d+/i)
      expect(getHeader(res.headers, 'x-content-type-options')?.toLowerCase()).toBe('nosniff')
      expect(getHeader(res.headers, 'referrer-policy')).toBeTruthy()
      expect(getHeader(res.headers, 'permissions-policy')).toBeTruthy()

      expect(getHeader(res.headers, 'set-cookie')).toBeUndefined()
      expect(res.body).not.toContain('admin_session')
      expect(res.body).not.toContain('test-admin-session-token')
      expect(res.body).not.toContain('other=1')
    })

    it('T0 站点响应头必带 X-Robots-Tag: noindex, nofollow', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-t0'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-t0')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-t0-1',
        trustLevel: 'T0',
        files: {
          'index.html': { content: '<!doctype html><html><body>T0 Site</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      const res = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/',
      })

      expect(res.status).toBe(200)
      const xRobots = getHeader(res.headers, 'x-robots-tag')?.toLowerCase() ?? ''
      expect(xRobots).toContain('noindex')
      expect(xRobots).toContain('nofollow')
    })

    it('合法签名预览令牌访问草稿版本带 X-Robots-Tag: noindex, nofollow；伪造、过期或跨租户预览令牌返回 403', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-preview'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-preview')
      const baseNowMs = Date.parse('2026-11-27T12:00:00.000Z')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-draft-v1',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': { content: '<!doctype html><html><body>Draft Release V1</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })
      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-live-v2',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': { content: '<!doctype html><html><body>Live Release V2</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      const token = engine.createSignedPreviewToken({
        tenantId,
        releaseId: 'rel-draft-v1',
        expiresAtMs: baseNowMs + 60_000,
      })

      const previewRes = await engine.handleStorefrontRequest(
        {
          method: 'GET',
          hostname: subdomain,
          pathname: '/',
          query: { preview: token },
        },
        baseNowMs + 10_000,
      )
      expect(previewRes.status).toBe(200)
      expect(previewRes.body).toContain('Draft Release V1')
      const xRobots = getHeader(previewRes.headers, 'x-robots-tag')?.toLowerCase() ?? ''
      expect(xRobots).toContain('noindex')
      expect(xRobots).toContain('nofollow')

      // 过期令牌返回 403
      const expiredRes = await engine.handleStorefrontRequest(
        {
          method: 'GET',
          hostname: subdomain,
          pathname: '/',
          query: { preview: token },
        },
        baseNowMs + 60_001,
      )
      expect(expiredRes.status).toBe(403)

      // 伪造或篡改令牌返回 403
      const tamperedRes = await engine.handleStorefrontRequest(
        {
          method: 'GET',
          hostname: subdomain,
          pathname: '/',
          query: { preview: `${token}tampered` },
        },
        baseNowMs + 10_000,
      )
      expect(tamperedRes.status).toBe(403)

      // 跨租户令牌返回 403
      const otherTenantToken = engine.createSignedPreviewToken({
        tenantId: 'tenant-other',
        releaseId: 'rel-draft-v1',
        expiresAtMs: baseNowMs + 60_000,
      })
      const crossTenantRes = await engine.handleStorefrontRequest(
        {
          method: 'GET',
          hostname: subdomain,
          pathname: '/',
          query: { preview: otherTenantToken },
        },
        baseNowMs + 10_000,
      )
      expect(crossTenantRes.status).toBe(403)
    })

    it('setServingState 为 FROZEN_ABUSE 时返回中性停用状态页（451 或 403）且不暴露内部封禁细节，恢复 NORMAL 后可正常访问', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-freeze'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-freeze')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-freeze-1',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: {
          'index.html': { content: '<!doctype html><html><body>Lumina Storefront Body</body></html>', contentType: 'text/html; charset=utf-8' },
        },
      })

      engine.setServingState(tenantId, 'FROZEN_ABUSE')

      const frozenRes = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/',
      })
      expect([403, 451]).toContain(frozenRes.status)
      expect(frozenRes.body.length).toBeGreaterThan(0)
      expect(frozenRes.body).not.toContain('Lumina Storefront Body')
      expect(frozenRes.body).not.toContain('FROZEN_ABUSE')
      expect(frozenRes.body).not.toContain(tenantId)

      engine.setServingState(tenantId, 'NORMAL')
      const restoredRes = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/',
      })
      expect(restoredRes.status).toBe(200)
      expect(restoredRes.body).toContain('Lumina Storefront Body')
    })

    it('命中 release redirectMap 的旧路径返回 301 重定向，未绑定域名返回 404', async () => {
      const { engine } = createHarness()
      const tenantId = 'tenant-c7-redirect'
      const subdomain = engine.allocatePlatformSubdomain(tenantId, 'lumina-redirect')

      await engine.publishStaticRelease({
        tenantId,
        releaseId: 'rel-redir-1',
        trustLevel: 'T1',
        servingState: 'NORMAL',
        redirectMap: {
          '/old-catalog': '/products/ufo-high-bay-150w',
          '/legacy.html': '/about',
        },
        files: {
          'index.html': { content: '<html>Home</html>', contentType: 'text/html' },
        },
      })

      const redirRes = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: subdomain,
        pathname: '/old-catalog',
      })
      expect(redirRes.status).toBe(301)
      expect(getHeader(redirRes.headers, 'location')).toMatch(/\/products\/ufo-high-bay-150w$/)

      const unknownHostRes = await engine.handleStorefrontRequest({
        method: 'GET',
        hostname: 'unbound-host.example.com',
        pathname: '/',
      })
      expect(unknownHostRes.status).toBe(404)
    })
  })
})
