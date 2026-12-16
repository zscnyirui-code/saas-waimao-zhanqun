// TPL-T02-APPLIANCE-8P (UI-BY-07b) 独立验收测试（J2-03 TDD 锁定）：
// 覆盖买家站 T02 小家电（Home Appliances）8 页（Home / Collection / Model / About / Customization / Evidence / FAQ / Contact）
// 三语（en / zh-CN / zh-TW）内置模板、AF-55 型号与 productSku="AF-55" 询盘上下文透传、
// 桌面（2247:16880）与手机（2213:127891）双端条款预览页（FRZ09-UI-DESKTOP-TERMS 缺文案诚实兜底）、
// Tokens v2 零硬编码色值、>=44px 触控目标与既有 BUILTIN_SITE_TEMPLATES / T01 锁测向后兼容。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkContrast, themeSchema, validateSite } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import {
  ALL_BUILTIN_SITE_TEMPLATES,
  BUILTIN_SITE_TEMPLATES,
  buildT02ApplianceCompileInput,
  buildT02ApplianceSiteSpec,
  buildT02InquiryContext,
  buildT02ModelInquiryHref,
  FIGMA_LAYOUT_MAP,
  FULL_BUILTIN_SITE_TEMPLATES,
  findBuiltinSiteTemplate,
  findBuiltinSiteTemplatesForIndustry,
  getBuiltinSiteTemplate,
  getSiteTemplate,
  getSiteTemplatesForIndustry,
  getSiteTemplateTheme,
  renderT02TermsPreviewPage,
  resolveBuiltinSiteTemplate,
  resolveFigmaBlockType,
  SITE_PAGE_KINDS,
  T01_LIGHTING_TEMPLATE,
  T02_APPLIANCE_TEMPLATE,
  T02_BRAND_NAME,
  T02_BUYER_LOCALES,
  T02_DEFAULT_BASE_URL,
  T02_FLAGSHIP_MODEL,
  T02_FLAGSHIP_PRODUCT_SKU,
  T02_PAGE_ROLES,
  T02_PAGE_SPECS,
  T02_TEMPLATE_ID,
  T02_TERMS_PREVIEW_FIGMA_NODES,
  T02_THEME_ID,
} from '../src/builtin-site-templates.ts'
import { getBuiltinThemeById } from '../src/builtin-themes.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import {
  auditBuyerTemplateHtml,
  createStaticSiteRenderer,
  MAX_COMPRESSED_SCRIPT_BYTES,
  MAX_DEFERRED_MOTION_BYTES,
  T02_APPLIANCE_TEMPLATE as T02_FROM_INDEX,
} from '../src/index.ts'

const EXPECTED_ROLES = ['Home', 'Collection', 'Model', 'About', 'Customization', 'Evidence', 'FAQ', 'Contact'] as const
const EXPECTED_ROUTES = ['/', '/products', '/products/af-55', '/about', '/customization', '/evidence', '/faq', '/contact'] as const
const EXPECTED_FIGMA_NODES = ['113:255', '113:516', '113:673', '113:939', '113:1133', '113:1339', '113:1532', '113:1700'] as const

const SIMPLIFIED_RESIDUE_WORDS = [
  '小家电',
  '空气炸锅',
  '产品',
  '详情',
  '公司介绍',
  '定制',
  '认证',
  '证据',
  '问答',
  '资料',
  '联系',
  '询盘',
  '型号',
  '参数',
  '电压',
  '温控',
  '样品',
  '起订量',
  '质量',
  '检测报告',
  '隐私政策',
  '服务条款',
  '条款预览',
  '预览信息',
  '尚未提供已批准',
  '返回上一页',
  '采购',
  '报价',
] as const

const SIMPLIFIED_ONLY_CHAR_RE = /[电锅气产详绍证与据问资联询盘号规参压热风样订厂线实验积计测试质检报书隐权务条预页欧亚东业项购价护断]/u

function expectedHtmlFilePath(route: string, locale: 'en' | 'zh-CN' | 'zh-TW', defaultLocale = 'en'): string {
  const localized = locale === defaultLocale ? route : route === '/' ? `/${locale}` : `/${locale}${route}`
  const trimmed = localized.replace(/^\/+|\/+$/g, '')
  return trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
}

function stripScriptsStylesAndTags(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripNonCopyForZhTwAudit(html: string): string {
  const withoutAssets = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<div class="lang-switcher"[\s\S]*?<\/div>/gi, ' ')
    .replace(/<nav class="t02-terms-lang"[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<link\b[^>]*>/gi, ' ')
  return withoutAssets
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractH1Texts(html: string): string[] {
  const matches = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
  return matches.map((m) => (m[1] ?? '').replace(/<[^>]+>/g, '').trim()).filter((t) => t.length > 0)
}

function extractAnchorHrefs(fragment: string): string[] {
  return [...fragment.matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>/gi)].map((m) => m[1] ?? '')
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

describe('TPL-T02-APPLIANCE-8P (UI-BY-07b) · T02 小家电 8 页内置模板注册、查找函数与向后兼容', () => {
  it('保持 BUILTIN_SITE_TEMPLATES 为 8 套（兼容 buyer-rtl-theme-qa 锁测）与 ALL_BUILTIN_SITE_TEMPLATES 兼容 T01 锁测，同时 FULL_BUILTIN_SITE_TEMPLATES 注册完整 10 套且查找函数全面支持 T02', () => {
    expect(BUILTIN_SITE_TEMPLATES).toHaveLength(8)
    expect(BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(['T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
    expect(getSiteTemplatesForIndustry('small_appliance')).toEqual([])
    expect(getSiteTemplate('T02')).toBeUndefined()

    expect(ALL_BUILTIN_SITE_TEMPLATES).toHaveLength(9)
    expect(FULL_BUILTIN_SITE_TEMPLATES).toHaveLength(10)
    expect(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
    expect(new Set(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id)).size).toBe(10)

    expect(findBuiltinSiteTemplate('T01')).toBe(T01_LIGHTING_TEMPLATE)
    expect(findBuiltinSiteTemplate('T02')).toBe(T02_APPLIANCE_TEMPLATE)
    expect(getBuiltinSiteTemplate('T02')).toBe(T02_APPLIANCE_TEMPLATE)
    expect(resolveBuiltinSiteTemplate('T02')).toBe(T02_APPLIANCE_TEMPLATE)
    expect(T02_FROM_INDEX).toBe(T02_APPLIANCE_TEMPLATE)

    expect(getBuiltinSiteTemplate('T03')?.id).toBe('T03')
    expect(resolveBuiltinSiteTemplate('T10')?.id).toBe('T10')
    expect(findBuiltinSiteTemplate('T99')).toBeUndefined()
    expect(getBuiltinSiteTemplate('T99')).toBeUndefined()
    expect(resolveBuiltinSiteTemplate('T99')).toBeUndefined()

    expect(findBuiltinSiteTemplatesForIndustry('small_appliance')).toEqual([T02_APPLIANCE_TEMPLATE])
    expect(findBuiltinSiteTemplatesForIndustry('lighting')).toEqual([T01_LIGHTING_TEMPLATE])
  })

  it('T02_APPLIANCE_TEMPLATE 绑定内置小家电主题 appliance-minimal（Fresh 模式），通过 themeSchema、WCAG 2.2 AA 4.5:1 与 Tokens v2 零硬编码色值校验', () => {
    expect(T02_TEMPLATE_ID).toBe('T02')
    expect(T02_THEME_ID).toBe('appliance-minimal')
    expect(T02_FLAGSHIP_MODEL).toBe('AF-55')
    expect(T02_FLAGSHIP_PRODUCT_SKU).toBe('AF-55')
    expect(T02_BRAND_NAME).toBe('BRIGHTWAY APPLIANCES')
    expect(T02_BUYER_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(T02_PAGE_ROLES).toEqual(EXPECTED_ROLES)
    expect(T02_TERMS_PREVIEW_FIGMA_NODES).toEqual({ desktop: '2247:16880', mobile: '2213:127891' })

    expect(T02_APPLIANCE_TEMPLATE.id).toBe('T02')
    expect(T02_APPLIANCE_TEMPLATE.industry).toBe('small_appliance')
    expect(T02_APPLIANCE_TEMPLATE.name).toEqual({ 'zh-CN': '小家电', en: 'Home Appliances' })
    expect(T02_APPLIANCE_TEMPLATE.figmaThemeMode).toBe('Fresh')
    expect(T02_APPLIANCE_TEMPLATE.figmaLabelNodeId).toBe('113:254')
    expect(T02_APPLIANCE_TEMPLATE.themeId).toBe('appliance-minimal')
    expect(Object.isFrozen(T02_APPLIANCE_TEMPLATE)).toBe(true)

    const theme = getSiteTemplateTheme(T02_APPLIANCE_TEMPLATE)
    expect(theme).toBe(getBuiltinThemeById('appliance-minimal'))
    expect(themeSchema.parse(theme).id).toBe('appliance-minimal')
    expect(theme.industry).toBe('small_appliance')
    expect(checkContrast(theme.tokens)).toEqual([])

    const home = T02_APPLIANCE_TEMPLATE.pages[0]
    expect(home).toBeDefined()
    const style = (name: string) => home?.blocks.find((b) => b.figma === name)?.figmaStyle ?? ''
    expect(theme.layout).toEqual({
      header: FIGMA_LAYOUT_MAP.header[style('Header')],
      hero: FIGMA_LAYOUT_MAP.hero[style('Hero')],
      productCard: FIGMA_LAYOUT_MAP.productCard[style('Products')],
      footer: FIGMA_LAYOUT_MAP.footer[style('Footer')],
    })

    // Tokens v2 红线：builtin-template-t02.ts 源码零硬编码十六进制色值
    const thisDir = path.dirname(fileURLToPath(import.meta.url))
    const t02Source = fs.readFileSync(path.resolve(thisDir, '../src/builtin-template-t02.ts'), 'utf8')
    expect(t02Source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('T02 严格包含 8 页（Home/Collection/Model/About/Customization/Evidence/FAQ/Contact），区块全部映射到已有注册表且符合页头页脚与询盘契约', () => {
    expect(T02_APPLIANCE_TEMPLATE.pages).toHaveLength(8)
    expect(T02_APPLIANCE_TEMPLATE.pages.map((p) => p.kind)).toEqual([...SITE_PAGE_KINDS])
    expect(T02_APPLIANCE_TEMPLATE.pages.map((p) => p.figmaNodeId)).toEqual([...EXPECTED_FIGMA_NODES])

    expect(T02_PAGE_SPECS).toHaveLength(8)
    expect(T02_PAGE_SPECS.map((s) => s.role)).toEqual([...EXPECTED_ROLES])
    expect(T02_PAGE_SPECS.map((s) => s.kind)).toEqual([...SITE_PAGE_KINDS])
    expect(T02_PAGE_SPECS.map((s) => s.route)).toEqual([...EXPECTED_ROUTES])
    expect(T02_PAGE_SPECS.map((s) => s.figmaNodeId)).toEqual([...EXPECTED_FIGMA_NODES])

    const mobileNodeSet = new Set<string>()
    for (const spec of T02_PAGE_SPECS) {
      for (const locale of T02_BUYER_LOCALES) {
        const nodeId = spec.mobileFigmaNodeIds[locale]
        expect(nodeId).toMatch(/^\d+:\d+$/)
        mobileNodeSet.add(nodeId)
      }
    }
    expect(mobileNodeSet.size).toBe(24)

    const inquiryTypes = new Set(['InquiryForm', 'InquiryBar', 'CtaBanner', 'WhatsAppButton', 'ContactForm', 'Consult'])
    for (const p of T02_APPLIANCE_TEMPLATE.pages) {
      for (const b of p.blocks) {
        expect(b.blockType).toBe(resolveFigmaBlockType(b.figma, b.figmaStyle))
        if (b.blockType !== null) {
          expect(FULL_BLOCK_REGISTRY.has(b.blockType), `T02/${p.kind}: ${b.figma}/${b.figmaStyle} -> ${b.blockType}`).toBe(true)
        }
      }
      const types = p.blocks.map((b) => b.blockType)
      const body = p.kind === 'home' ? types.slice(1) : types
      if (p.kind === 'home') expect(types[0]).toBe('Announcement')
      expect(body[0], `T02/${p.kind} header`).toBe('Header')
      expect(types.at(-1), `T02/${p.kind} footer`).toBe('Footer')
      expect(types.filter((t) => t === 'Footer')).toHaveLength(1)
      if (p.kind !== 'resources') {
        expect(
          types.some((t) => t !== null && inquiryTypes.has(t)),
          `T02/${p.kind} inquiry entry`,
        ).toBe(true)
      }
    }
  })
})

describe('TPL-T02-APPLIANCE-8P (UI-BY-07b) · 三语（en/zh-CN/zh-TW）24 页静态编译、小家电合规声明、AF-55 询盘透传与繁体纯净度', () => {
  const siteSpec = buildT02ApplianceSiteSpec()
  const compileInput = buildT02ApplianceCompileInput()
  const renderer = createStaticSiteRenderer()
  const artifact = renderer.compileStaticSiteRelease(compileInput)

  it('SiteSpec 通过 validateSite 零错误零缺译警告，主题 CSS 输出 appliance-minimal 色板且 24 页全部通过性能与零第三方脚本预算审计', () => {
    const validation = validateSite({ settings: siteSpec.settings, pages: siteSpec.pages }, FULL_BLOCK_REGISTRY)
    expect(validation.ok, JSON.stringify(validation.issues)).toBe(true)
    expect(validation.issues).toEqual([])

    const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
    expect(css).toContain('--color-primary: #0f766e;')
    expect(css).toContain('--color-bg: #ffffff;')
    expect(css).toContain('--color-surface: #f1f5f9;')
    expect(css).toContain('--color-border: #cbd5e1;')
    expect(css).not.toMatch(/https?:\/\//i)
    expect(css).not.toContain('100vw')

    const sitemap = artifact.files['sitemap.xml']?.content ?? ''
    for (const spec of T02_PAGE_SPECS) {
      for (const locale of T02_BUYER_LOCALES) {
        const filePath = expectedHtmlFilePath(spec.route, locale)
        expect(artifact.files[filePath], `missing compiled HTML ${filePath}`).toBeDefined()
        const localizedPath = locale === 'en' ? spec.route : spec.route === '/' ? `/${locale}` : `/${locale}${spec.route}`
        expect(sitemap).toContain(`<loc>${T02_DEFAULT_BASE_URL}${localizedPath}</loc>`)

        const perf = renderer.auditCompiledReleasePerformance(artifact, filePath)
        expect(perf.withinBudget, `${filePath}: ${perf.violations.join('; ')}`).toBe(true)
        expect(perf.compressedScriptBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
        expect(perf.deferredMotionScriptBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
        expect(perf.thirdPartyScriptCount).toBe(0)
      }
    }
  })

  it('全部 24 张三语 HTML 页面均输出非空本地化 H1、完整语义地标、合法导航链接、零“演示/demo/placeholder”文本与零小家电禁用违规声明', () => {
    for (const spec of T02_PAGE_SPECS) {
      const h1ByLocale: Record<string, string> = {}

      for (const locale of T02_BUYER_LOCALES) {
        const filePath = expectedHtmlFilePath(spec.route, locale)
        const html = artifact.files[filePath]?.content ?? ''

        expect(html).toContain(`<html lang="${locale}">`)
        expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
        expect(html).toContain('<header class="site-header"')
        expect(html).toContain('<nav aria-label="Primary navigation">')
        expect(html).toContain('<main id="main-content" class="site-main"')
        expect(html).toContain('<footer class="site-footer"')

        const h1s = extractH1Texts(html)
        expect(h1s.length, `${filePath} should have >= 1 non-empty <h1>`).toBeGreaterThanOrEqual(1)
        expect(h1s[0]).toBe(spec.headings[locale])
        h1ByLocale[locale] = h1s[0] ?? ''

        const headerMatch = /<header class="site-header"[\s\S]*?<\/header>/i.exec(html)?.[0] ?? ''
        const mainMatch = /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? ''
        const footerColsMatches = [...html.matchAll(/<div class="footer-col\b[^>]*>[\s\S]*?<\/div>/gi)].map((m) => m[0])
        expect(footerColsMatches.length).toBeGreaterThanOrEqual(3)

        const navAndContentHrefs = [
          ...extractAnchorHrefs(headerMatch),
          ...extractAnchorHrefs(mainMatch),
          ...footerColsMatches.flatMap((col) => extractAnchorHrefs(col)),
        ]
        expect(navAndContentHrefs.length).toBeGreaterThanOrEqual(10)

        for (const href of navAndContentHrefs) {
          expect(href, `${filePath} unexpected /_api/ anchor link: ${href}`).not.toMatch(/^\/_api\//)
          if (href.startsWith('/') && !href.startsWith('//')) {
            const cleanPath = (href.split('#')[0] ?? '').split('?')[0] ?? '/'
            const trimmed = cleanPath.replace(/^\/+|\/+$/g, '')
            const targetFile = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
            expect(artifact.files[targetFile], `${filePath} broken internal link ${href} -> ${targetFile}`).toBeDefined()
          } else if (href.startsWith(T02_DEFAULT_BASE_URL)) {
            const parsed = new URL(href.replace(/&amp;/g, '&'))
            const trimmed = parsed.pathname.replace(/^\/+|\/+$/g, '')
            const targetFile = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
            expect(artifact.files[targetFile], `${filePath} broken same-origin URL ${href} -> ${targetFile}`).toBeDefined()
          }
        }

        const imgTags = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
        expect(imgTags.length).toBeGreaterThanOrEqual(1)
        for (const tag of imgTags) {
          expect(tag).toMatch(/\bsrc="\/media\/[^"]+"/)
          expect(tag).not.toMatch(/\bsrc="https?:\/\//i)
          expect(tag).toMatch(/\bwidth="\d+"/)
          expect(tag).toMatch(/\bheight="\d+"/)
        }

        const visibleText = stripScriptsStylesAndTags(html)
        expect(visibleText).not.toMatch(/演示|模拟|\bdemo\b|\bplaceholder\b/i)
        // B6-05 小家电合规红线：严禁写 FDA approved、整机 UL Recognized 或“某机构颁发 CE”
        expect(visibleText).not.toMatch(/\bFDA\s*(?:approved|certified|cleared)\b|美国\s*FDA\s*(?:批准|认证)/i)
        expect(visibleText).not.toMatch(/UL\s*Recognized/i)
        expect(visibleText).not.toMatch(/CE\s*(?:certificate|certification|cert\.?)\s*(?:issued|granted|awarded)\s*by/i)
      }

      expect(h1ByLocale.en).not.toBe(h1ByLocale['zh-CN'])
      expect(h1ByLocale['zh-CN']).not.toBe(h1ByLocale['zh-TW'])
      expect(h1ByLocale.en).not.toBe(h1ByLocale['zh-TW'])
    }
  })

  it('zh-TW 全部 8 页（及隐私与条款预览兜底页）输出规范繁体中文，零简体字泄漏', () => {
    const zhTwRoutes = [...EXPECTED_ROUTES, '/privacy', '/terms']
    for (const route of zhTwRoutes) {
      const filePath = expectedHtmlFilePath(route, 'zh-TW')
      const html = artifact.files[filePath]?.content ?? ''
      expect(html.length).toBeGreaterThan(200)

      const copyOnly = stripNonCopyForZhTwAudit(html)
      for (const word of SIMPLIFIED_RESIDUE_WORDS) {
        expect(copyOnly, `${filePath} contains Simplified Chinese word "${word}"`).not.toContain(word)
      }
      const leakedChar = SIMPLIFIED_ONLY_CHAR_RE.exec(copyOnly)
      expect(leakedChar, `${filePath} leaked Simplified character "${leakedChar?.[0] ?? ''}" in: ${copyOnly}`).toBeNull()
    }
  })

  it('AF-55 型号与 productSku="AF-55" 询盘上下文完整贯穿 Model (/products/af-55) 与 Contact (/contact) 三语询盘链路', () => {
    for (const locale of T02_BUYER_LOCALES) {
      const ctx = buildT02InquiryContext({ baseUrl: T02_DEFAULT_BASE_URL, locale, defaultLocale: 'en' })
      expect(ctx.productSku).toBe('AF-55')
      expect(ctx.model).toBe('AF-55')
      expect(ctx.brandName).toBe('BRIGHTWAY APPLIANCES')
      expect(ctx.href).toContain('productSku=AF-55')
      expect(ctx.href).toContain('model=AF-55')
      expect(ctx.href).toContain('#inquiry')

      const expectedInquiryHref = buildT02ModelInquiryHref({
        baseUrl: T02_DEFAULT_BASE_URL,
        locale,
        defaultLocale: 'en',
        productSku: 'AF-55',
      })
      expect(expectedInquiryHref).toBe(ctx.href)

      const modelFilePath = expectedHtmlFilePath('/products/af-55', locale)
      const contactFilePath = expectedHtmlFilePath('/contact', locale)
      const modelHtml = artifact.files[modelFilePath]?.content ?? ''
      const contactHtml = artifact.files[contactFilePath]?.content ?? ''

      const modelH1 = extractH1Texts(modelHtml)[0] ?? ''
      expect(modelH1).toContain('AF-55')
      expect(modelHtml).toContain('SKU: AF-55')
      expect(modelHtml).toContain(`href="${escapeHtmlAttr(expectedInquiryHref)}"`)
      expect(modelHtml).toContain('1,500 W')
      expect(modelHtml).toContain('5.5 L')
      expect(modelHtml).toContain('LFGB')
      expect(modelHtml).toContain('action="/_api/inquiry"')
      expect(modelHtml).toContain('name="productSku"')
      expect(modelHtml).toContain('name="model"')

      expect(contactHtml).toContain('id="inquiry"')
      expect(contactHtml).toContain('action="/_api/inquiry"')
      expect(contactHtml).toContain('AF-55')
      expect(contactHtml).toContain('name="productSku"')
      expect(contactHtml).toContain('name="model"')
    }
  })
})

describe('TPL-T02-APPLIANCE-8P (UI-BY-07b / FRZ09-UI-DESKTOP-TERMS) · 桌面与手机双端条款预览页与缺文案诚实兜底状态', () => {
  const renderer = createStaticSiteRenderer()
  const artifact = renderer.compileStaticSiteRelease(buildT02ApplianceCompileInput())

  it('静态编译站点的 /terms 页在未传获批正文时默认输出 FRZ09-UI-DESKTOP-TERMS 诚实缺文案预览态（noindex、保留 BRIGHTWAY APPLIANCES 与 AF-55、零伪造法务条款）', () => {
    const enTerms = artifact.files[expectedHtmlFilePath('/terms', 'en')]?.content ?? ''
    const zhCnTerms = artifact.files[expectedHtmlFilePath('/terms', 'zh-CN')]?.content ?? ''
    const zhTwTerms = artifact.files[expectedHtmlFilePath('/terms', 'zh-TW')]?.content ?? ''

    for (const html of [enTerms, zhCnTerms, zhTwTerms]) {
      expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(html).toContain('BRIGHTWAY APPLIANCES')
      expect(html).toContain('AF-55')
      expect(html).not.toMatch(/lorem ipsum|governing law|arbitration|force majeure|indemnif/i)
    }

    expect(enTerms).toContain('has not provided approved terms')
    expect(enTerms).toContain('Preview Information')
    expect(zhCnTerms).toContain('商家尚未提供已批准的条款正文，此处仅为预览')
    expect(zhCnTerms).toContain('预览信息')
    expect(zhTwTerms).toContain('商家尚未提供已核准的條款正文，此處僅為預覽')
    expect(zhTwTerms).toContain('預覽資訊')
  })

  it('renderT02TermsPreviewPage 支持 desktop (2247:16880) 与 mobile (2213:127891) × 三语，满足 >=44px 触控目标、返回原进入页、Tokens v2 与 auditBuyerTemplateHtml 审计', () => {
    const viewports = ['desktop', 'mobile'] as const
    const originsByLocale = {
      en: '/',
      'zh-CN': '/zh-CN/contact',
      'zh-TW': '/zh-TW/contact',
    } as const
    const expectedBackLabels = {
      en: 'Back to previous page',
      'zh-CN': '返回上一页',
      'zh-TW': '返回上一頁',
    } as const

    for (const viewport of viewports) {
      for (const locale of T02_BUYER_LOCALES) {
        const originHref = originsByLocale[locale]
        const doc = renderT02TermsPreviewPage({
          viewport,
          locale,
          returnHref: originHref,
        })

        expect(doc.viewport).toBe(viewport)
        expect(doc.locale).toBe(locale)
        expect(doc.figmaNodeId).toBe(viewport === 'desktop' ? '2247:16880' : '2213:127891')
        expect(doc.hasApprovedTerms).toBe(false)
        expect(doc.productSku).toBe('AF-55')
        expect(doc.returnHref).toBe(originHref)

        const audit = auditBuyerTemplateHtml(doc.html)
        expect(audit.passed, `${viewport}/${locale}: ${audit.violations.join('; ')}`).toBe(true)
        expect(audit.thirdPartyScriptCount).toBe(0)
        expect(audit.externalResourceCount).toBe(0)

        expect(doc.html).toContain(`<html lang="${locale}">`)
        expect(doc.html).toContain(`data-viewport="${viewport}"`)
        expect(doc.html).toContain(`data-figma-node="${doc.figmaNodeId}"`)
        expect(doc.html).toContain('data-product-sku="AF-55"')
        expect(doc.html).toContain('<meta name="robots" content="noindex, nofollow">')
        expect(doc.html).toContain('BRIGHTWAY APPLIANCES')
        expect(doc.html).toContain('AF-55')
        expect(doc.html).toContain(`href="${originHref}"`)
        expect(doc.html).toContain(expectedBackLabels[locale])
        expect(doc.html).toContain('min-block-size: 44px')
        expect(doc.html).toContain('min-inline-size: 44px')
        expect(doc.html).toContain('var(--color-primary)')
        expect(doc.html).toContain('var(--color-surface)')
        expect(doc.html).not.toMatch(/style="[^"]*#[0-9a-fA-F]{3,8}/i)
        expect(doc.html).not.toMatch(/lorem ipsum|governing law|arbitration|force majeure|indemnif/i)

        if (locale === 'zh-TW') {
          expect(doc.html).toContain('商家尚未提供已核准的條款正文，此處僅為預覽')
          expect(doc.html).toContain('預覽資訊')
          const copyOnly = stripNonCopyForZhTwAudit(doc.html)
          for (const word of SIMPLIFIED_RESIDUE_WORDS) {
            expect(copyOnly, `terms-preview ${viewport}/zh-TW contains Simplified word "${word}"`).not.toContain(word)
          }
          const leakedChar = SIMPLIFIED_ONLY_CHAR_RE.exec(copyOnly)
          expect(leakedChar, `terms-preview ${viewport}/zh-TW leaked "${leakedChar?.[0] ?? ''}" in: ${copyOnly}`).toBeNull()
        }
      }
    }
  })

  it('renderT02TermsPreviewPage 拦截跨站与 /_api/ 非法返回地址，并在传入商家获批条款正文时安全转义输出真实正文', () => {
    const blockedExternal = renderT02TermsPreviewPage({
      viewport: 'desktop',
      locale: 'zh-TW',
      returnHref: 'https://evil.example.org/phish',
    })
    expect(blockedExternal.returnHref).toBe('/zh-TW')
    expect(blockedExternal.html).not.toContain('evil.example.org')

    const blockedApi = renderT02TermsPreviewPage({
      viewport: 'mobile',
      locale: 'en',
      returnHref: '/_api/report',
    })
    expect(blockedApi.returnHref).toBe('/')
    expect(blockedApi.html).not.toContain('/_api/report')

    const approved = renderT02TermsPreviewPage({
      viewport: 'desktop',
      locale: 'en',
      returnHref: '/products/af-55',
      approvedTermsText: 'Delivery schedule follows confirmed Proforma Invoice <script>alert(1)</script>.',
    })
    expect(approved.hasApprovedTerms).toBe(true)
    expect(approved.returnHref).toBe('/products/af-55')
    expect(approved.html).toContain('Delivery schedule follows confirmed Proforma Invoice &lt;script&gt;alert(1)&lt;/script&gt;.')
    expect(approved.html).not.toContain('<script>alert(1)</script>')
    expect(approved.html).not.toContain('has not provided approved terms')
  })
})
