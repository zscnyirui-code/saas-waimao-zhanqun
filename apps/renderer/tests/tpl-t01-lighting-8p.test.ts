// TPL-T01-LIGHTING-8P (UI-BY-07a) 独立验收测试（J2-03 TDD 锁定）：
// 覆盖买家站 T01 灯饰照明 8 页（Home / Collection / Model / About / Customization / Evidence / FAQ / Contact）
// 三语（en / zh-CN / zh-TW）内置模板、DL-12 型号询盘上下文传递、既有 BUILTIN_SITE_TEMPLATES 8 模板向后兼容与 WCAG 2.2 AA 对比度。

import { checkContrast, themeSchema, validateSite } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import {
  ALL_BUILTIN_SITE_TEMPLATES,
  BUILTIN_SITE_TEMPLATES,
  buildT01LightingCompileInput,
  buildT01LightingSiteSpec,
  buildT01ModelInquiryHref,
  FIGMA_LAYOUT_MAP,
  findBuiltinSiteTemplate,
  getSiteTemplate,
  getSiteTemplatesForIndustry,
  getSiteTemplateTheme,
  resolveFigmaBlockType,
  SITE_PAGE_KINDS,
  T01_BUYER_LOCALES,
  T01_DEFAULT_BASE_URL,
  T01_FLAGSHIP_MODEL,
  T01_LIGHTING_TEMPLATE,
  T01_PAGE_ROLES,
  T01_PAGE_SPECS,
  T01_TEMPLATE_ID,
  T01_THEME_ID,
} from '../src/builtin-site-templates.ts'
import { getBuiltinThemeById } from '../src/builtin-themes.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer, MAX_COMPRESSED_SCRIPT_BYTES, MAX_DEFERRED_MOTION_BYTES } from '../src/index.ts'

const EXPECTED_ROLES = ['Home', 'Collection', 'Model', 'About', 'Customization', 'Evidence', 'FAQ', 'Contact'] as const
const EXPECTED_ROUTES = ['/', '/products', '/products/dl-12', '/about', '/customization', '/evidence', '/faq', '/contact'] as const
const EXPECTED_FIGMA_NODES = ['112:256', '112:581', '112:764', '112:1138', '112:1322', '112:1570', '112:1784', '112:1964'] as const

const SIMPLIFIED_RESIDUE_WORDS = [
  '灯饰',
  '筒灯',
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
  '驱动电源',
  '调光',
  '样品',
  '起订量',
  '质量',
  '检测报告',
  '隐私政策',
  '服务条款',
  '采购',
  '报价',
] as const

const SIMPLIFIED_ONLY_CHAR_RE = /[灯饰产详绍证与据问资联询盘号规参驱动电调压铸铝热样订厂线实验积计测试质检报书隐权务条页欧亚东业项购价]/u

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

describe('TPL-T01-LIGHTING-8P (UI-BY-07a) · T01 灯饰 8 页内置模板注册与向后兼容', () => {
  it('BUILTIN_SITE_TEMPLATES 保持既有 8 套（T03..T10），ALL_BUILTIN_SITE_TEMPLATES 包含 T01 + T03..T10 共 9 套且可通过 findBuiltinSiteTemplate 检索', () => {
    expect(BUILTIN_SITE_TEMPLATES).toHaveLength(8)
    expect(BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(['T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
    expect(getSiteTemplatesForIndustry('lighting')).toEqual([])
    expect(getSiteTemplate('T01')).toBeUndefined()

    expect(ALL_BUILTIN_SITE_TEMPLATES).toHaveLength(9)
    expect(ALL_BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(['T01', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
    expect(new Set(ALL_BUILTIN_SITE_TEMPLATES.map((t) => t.id)).size).toBe(9)

    expect(findBuiltinSiteTemplate('T01')).toBe(T01_LIGHTING_TEMPLATE)
    expect(findBuiltinSiteTemplate('T03')?.id).toBe('T03')
    expect(findBuiltinSiteTemplate('T99')).toBeUndefined()
  })

  it('T01_LIGHTING_TEMPLATE 绑定内置灯饰主题 lighting-studio，通过 themeSchema 与 WCAG 2.2 AA 4.5:1 对比度校验', () => {
    expect(T01_TEMPLATE_ID).toBe('T01')
    expect(T01_THEME_ID).toBe('lighting-studio')
    expect(T01_FLAGSHIP_MODEL).toBe('DL-12')
    expect(T01_BUYER_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(T01_PAGE_ROLES).toEqual(EXPECTED_ROLES)

    expect(T01_LIGHTING_TEMPLATE.id).toBe('T01')
    expect(T01_LIGHTING_TEMPLATE.industry).toBe('lighting')
    expect(T01_LIGHTING_TEMPLATE.name).toEqual({ 'zh-CN': '灯饰照明', en: 'Lighting' })
    expect(T01_LIGHTING_TEMPLATE.figmaThemeMode).toBe('Studio')
    expect(T01_LIGHTING_TEMPLATE.figmaLabelNodeId).toBe('112:255')
    expect(T01_LIGHTING_TEMPLATE.themeId).toBe('lighting-studio')
    expect(Object.isFrozen(T01_LIGHTING_TEMPLATE)).toBe(true)

    const theme = getSiteTemplateTheme(T01_LIGHTING_TEMPLATE)
    expect(theme).toBe(getBuiltinThemeById('lighting-studio'))
    expect(themeSchema.parse(theme).id).toBe('lighting-studio')
    expect(theme.industry).toBe('lighting')
    expect(checkContrast(theme.tokens)).toEqual([])

    const home = T01_LIGHTING_TEMPLATE.pages[0]
    expect(home).toBeDefined()
    const style = (name: string) => home?.blocks.find((b) => b.figma === name)?.figmaStyle ?? ''
    expect(theme.layout).toEqual({
      header: FIGMA_LAYOUT_MAP.header[style('Header')],
      hero: FIGMA_LAYOUT_MAP.hero[style('Hero')],
      productCard: FIGMA_LAYOUT_MAP.productCard[style('Products')],
      footer: FIGMA_LAYOUT_MAP.footer[style('Footer')],
    })
  })

  it('T01 严格包含 8 页（Home/Collection/Model/About/Customization/Evidence/FAQ/Contact），区块全部映射到已有注册表且符合页头页脚与询盘契约', () => {
    expect(T01_LIGHTING_TEMPLATE.pages).toHaveLength(8)
    expect(T01_LIGHTING_TEMPLATE.pages.map((p) => p.kind)).toEqual([...SITE_PAGE_KINDS])
    expect(T01_LIGHTING_TEMPLATE.pages.map((p) => p.figmaNodeId)).toEqual([...EXPECTED_FIGMA_NODES])

    expect(T01_PAGE_SPECS).toHaveLength(8)
    expect(T01_PAGE_SPECS.map((s) => s.role)).toEqual([...EXPECTED_ROLES])
    expect(T01_PAGE_SPECS.map((s) => s.kind)).toEqual([...SITE_PAGE_KINDS])
    expect(T01_PAGE_SPECS.map((s) => s.route)).toEqual([...EXPECTED_ROUTES])
    expect(T01_PAGE_SPECS.map((s) => s.figmaNodeId)).toEqual([...EXPECTED_FIGMA_NODES])

    const mobileNodeSet = new Set<string>()
    for (const spec of T01_PAGE_SPECS) {
      for (const locale of T01_BUYER_LOCALES) {
        const nodeId = spec.mobileFigmaNodeIds[locale]
        expect(nodeId).toMatch(/^\d+:\d+$/)
        mobileNodeSet.add(nodeId)
      }
    }
    expect(mobileNodeSet.size).toBe(24)

    const inquiryTypes = new Set(['InquiryForm', 'InquiryBar', 'CtaBanner', 'WhatsAppButton', 'ContactForm', 'Consult'])
    for (const p of T01_LIGHTING_TEMPLATE.pages) {
      for (const b of p.blocks) {
        expect(b.blockType).toBe(resolveFigmaBlockType(b.figma, b.figmaStyle))
        if (b.blockType !== null) {
          expect(FULL_BLOCK_REGISTRY.has(b.blockType), `T01/${p.kind}: ${b.figma}/${b.figmaStyle} -> ${b.blockType}`).toBe(true)
        }
      }
      const types = p.blocks.map((b) => b.blockType)
      const body = p.kind === 'home' ? types.slice(1) : types
      if (p.kind === 'home') expect(types[0]).toBe('Announcement')
      expect(body[0], `T01/${p.kind} header`).toBe('Header')
      expect(types.at(-1), `T01/${p.kind} footer`).toBe('Footer')
      expect(types.filter((t) => t === 'Footer')).toHaveLength(1)
      if (p.kind !== 'resources') {
        expect(
          types.some((t) => t !== null && inquiryTypes.has(t)),
          `T01/${p.kind} inquiry entry`,
        ).toBe(true)
      }
    }
  })
})

describe('TPL-T01-LIGHTING-8P (UI-BY-07a) · 三语（en/zh-CN/zh-TW）24 页静态编译、H1、导航链接与繁体纯净度', () => {
  const siteSpec = buildT01LightingSiteSpec()
  const compileInput = buildT01LightingCompileInput()
  const renderer = createStaticSiteRenderer()
  const artifact = renderer.compileStaticSiteRelease(compileInput)

  it('SiteSpec 通过 validateSite 零错误零缺译警告，主题 CSS 输出 lighting-studio 色板且 24 页全部通过性能与零第三方脚本预算审计', () => {
    const validation = validateSite({ settings: siteSpec.settings, pages: siteSpec.pages }, FULL_BLOCK_REGISTRY)
    expect(validation.ok, JSON.stringify(validation.issues)).toBe(true)
    expect(validation.issues).toEqual([])

    const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
    expect(css).toContain('--color-primary: #0b4f8a;')
    expect(css).toContain('--color-bg: #ffffff;')
    expect(css).toContain('--color-border: #cbd5e1;')
    expect(css).not.toMatch(/https?:\/\//i)
    expect(css).not.toContain('100vw')

    const sitemap = artifact.files['sitemap.xml']?.content ?? ''
    for (const spec of T01_PAGE_SPECS) {
      for (const locale of T01_BUYER_LOCALES) {
        const filePath = expectedHtmlFilePath(spec.route, locale)
        expect(artifact.files[filePath], `missing compiled HTML ${filePath}`).toBeDefined()
        const localizedPath = locale === 'en' ? spec.route : spec.route === '/' ? `/${locale}` : `/${locale}${spec.route}`
        expect(sitemap).toContain(`<loc>${T01_DEFAULT_BASE_URL}${localizedPath}</loc>`)

        const perf = renderer.auditCompiledReleasePerformance(artifact, filePath)
        expect(perf.withinBudget, `${filePath}: ${perf.violations.join('; ')}`).toBe(true)
        expect(perf.compressedScriptBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
        expect(perf.deferredMotionScriptBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
        expect(perf.thirdPartyScriptCount).toBe(0)
      }
    }
  })

  it('全部 24 张三语 HTML 页面均输出非空本地化 H1、完整语义地标、合法导航与页脚栏目链接、零“演示/demo/placeholder”文本与零外链图片', () => {
    for (const spec of T01_PAGE_SPECS) {
      const h1ByLocale: Record<string, string> = {}

      for (const locale of T01_BUYER_LOCALES) {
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

        // 校验顶栏导航、正文与页脚导航栏目不含指向 /_api/... 的 <a> 链接，且站内路由链接均可解析到真实编译文件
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
          } else if (href.startsWith(T01_DEFAULT_BASE_URL)) {
            const parsed = new URL(href)
            const trimmed = parsed.pathname.replace(/^\/+|\/+$/g, '')
            const targetFile = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
            expect(artifact.files[targetFile], `${filePath} broken same-origin URL ${href} -> ${targetFile}`).toBeDefined()
          }
        }

        // 无硬编码外部图片 URL，所有 <img> 均使用本地 /media/ 资源且具备宽高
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
      }

      expect(h1ByLocale.en).not.toBe(h1ByLocale['zh-CN'])
      expect(h1ByLocale['zh-CN']).not.toBe(h1ByLocale['zh-TW'])
      expect(h1ByLocale.en).not.toBe(h1ByLocale['zh-TW'])
    }
  })

  it('zh-TW 全部 8 页（及合规隐私/条款页）输出规范繁体中文，零简体字泄漏', () => {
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

  it('DL-12 旗舰型号上下文完整贯穿 Model (/products/dl-12) 与 Contact (/contact) 三语询盘链路', () => {
    for (const locale of T01_BUYER_LOCALES) {
      const modelFilePath = expectedHtmlFilePath('/products/dl-12', locale)
      const contactFilePath = expectedHtmlFilePath('/contact', locale)
      const modelHtml = artifact.files[modelFilePath]?.content ?? ''
      const contactHtml = artifact.files[contactFilePath]?.content ?? ''

      const expectedInquiryHref = buildT01ModelInquiryHref({
        baseUrl: T01_DEFAULT_BASE_URL,
        locale,
        defaultLocale: 'en',
        model: 'DL-12',
      })
      expect(expectedInquiryHref).toContain('?model=DL-12#inquiry')

      // Model 页携带 DL-12 H1、SKU 标识、已确认光学参数、指向 Contact 的 ?model=DL-12#inquiry CTA 以及页内 DL-12 询盘表单
      const modelH1 = extractH1Texts(modelHtml)[0] ?? ''
      expect(modelH1).toContain('DL-12')
      expect(modelHtml).toContain('SKU: DL-12')
      expect(modelHtml).toContain(`href="${expectedInquiryHref}"`)
      expect(modelHtml).toContain('12 W')
      expect(modelHtml).toContain('110 lm/W')
      expect(modelHtml).toContain('IP44')
      expect(modelHtml).toContain('action="/_api/inquiry"')
      expect(modelHtml).toContain('name="model"')

      // Contact 页具备 #inquiry 锚点、DL-12 询盘引导说明与 model 字段，承接 ?model=DL-12#inquiry 上下文
      expect(contactHtml).toContain('id="inquiry"')
      expect(contactHtml).toContain('action="/_api/inquiry"')
      expect(contactHtml).toContain('DL-12')
      expect(contactHtml).toContain('name="model"')
    }
  })
})
