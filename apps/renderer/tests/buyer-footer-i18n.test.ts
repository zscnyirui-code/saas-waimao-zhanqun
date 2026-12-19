// BUYER-FOOTER-I18N (UI-BY-04 收尾) 独立验收测试（TDD 先行，J2-03 锁定）。
// 覆盖：站点编译器页脚 (.footer-legal) 的标题与三项合规链接（Legal / Privacy Policy / Terms of Use / Report this site）
// 在 en、zh-CN、zh-TW、ar 及全部 SiteLocale 下按页面语言输出，文案与 buyer-pages-templates.ts 对齐，
// 隐私与条款链接严格解析到同语种路由（含自定义路由与非英文默认语言），举报链接指向 #1265 GET /_api/report 表单页且保持 en 零漂移。

import { SITE_LOCALES, type SiteLocale } from '@platform/core'
import { type PageData, pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { renderBuyerReportFormHtml } from '../src/buyer-report-entry.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  renderPrivacyCookieDsarPage,
} from '../src/index.ts'

const renderer = createStaticSiteRenderer()

interface FooterLegalLink {
  readonly href: string
  readonly rel: string
  readonly text: string
}

function readAttr(tag: string, name: string): string {
  return tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'))?.[1] ?? ''
}

function parseFooterLegal(html: string): {
  readonly heading: string
  readonly links: readonly FooterLegalLink[]
  readonly aiNotice: string | null
  readonly rawFooter: string
} {
  const rawFooter = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i)?.[1]
  if (!rawFooter) throw new Error('Missing <footer> in compiled HTML')
  const legalSection = rawFooter.match(/<div class="footer-legal">([\s\S]*?)<\/div>(?=<\/div><div class="container footer-bottom">)/i)?.[1]
  if (!legalSection) throw new Error('Missing .footer-legal block in compiled footer')

  const heading = legalSection.match(/<h2>([\s\S]*?)<\/h2>/i)?.[1]?.trim() ?? ''
  const listHtml = legalSection.match(/<ul>([\s\S]*?)<\/ul>/i)?.[1] ?? ''
  const links: FooterLegalLink[] = [...listHtml.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)].map(([, openTag = '', body = '']) => ({
    href: readAttr(openTag, 'href'),
    rel: readAttr(openTag, 'rel'),
    text: body.replace(/<[^>]+>/g, '').trim(),
  }))
  const aiNotice = rawFooter.match(/<p class="ai-notice">([\s\S]*?)<\/p>/i)?.[1]?.trim() ?? null

  return { heading, links, aiNotice, rawFooter }
}

function htmlAtRoute(artifact: CompiledReleaseArtifact, route: string): string {
  const trimmed = route.replace(/^\/+|\/+$/g, '')
  const fileKey = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
  const entry = artifact.files[fileKey]
  if (!entry) throw new Error(`Missing compiled HTML at route "${route}" (file "${fileKey}")`)
  return entry.content
}

function buildMultilingualInput(options?: {
  readonly locales?: readonly SiteLocale[]
  readonly defaultLocale?: SiteLocale
  readonly privacyRoute?: string
  readonly termsRoute?: string
  readonly aiNotice?: boolean
  readonly homeTitleOverride?: string
}): CompileInput {
  const base = buildDemoCompileInput()
  const locales = options?.locales ?? (['en', 'zh-CN', 'zh-TW', 'ar'] as const)
  const defaultLocale = options?.defaultLocale ?? 'en'
  const privacyRoute = options?.privacyRoute ?? '/privacy'
  const termsRoute = options?.termsRoute ?? '/terms'

  const pages = base.site.pages.map((page) => {
    const parsedDoc = pageDocumentSchema.parse(page.document)
    const fallbackEn = parsedDoc.locales.en
    const fallbackZh = parsedDoc.locales['zh-CN']
    if (!fallbackEn || !fallbackZh) throw new Error('Missing base demo page locales')

    const nextLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const loc of locales) {
      const seed = loc === 'zh-CN' || loc === 'zh-TW' ? structuredClone(fallbackZh) : structuredClone(fallbackEn)
      if (page.type === 'HOME' && options?.homeTitleOverride && loc === defaultLocale) {
        seed.root.props.title = options.homeTitleOverride
      }
      nextLocales[loc] = seed
    }

    let route = page.route
    if (page.id === base.site.settings.footer.legal.privacyPageId) route = privacyRoute
    if (page.id === base.site.settings.footer.legal.termsPageId) route = termsRoute

    return {
      ...page,
      route,
      document: {
        schemaVersion: parsedDoc.schemaVersion,
        locales: nextLocales,
      },
    }
  })

  return {
    ...base,
    site: {
      settings: {
        ...base.site.settings,
        defaultLocale,
        locales: [...locales],
        footer: {
          ...base.site.settings.footer,
          aiNotice: options?.aiNotice ?? false,
        },
      },
      pages,
    },
  }
}

describe('BUYER-FOOTER-I18N · 买家站页脚合规栏多语言文案与 #1265 GET 举报入口闭环', () => {
  it('en / zh-CN / zh-TW / ar 页脚输出对应语言的 Legal 标题、隐私政策、条款与举报链接，解析自定义隐私/条款路由且零简体或英文残留', () => {
    const input = buildMultilingualInput({
      locales: ['en', 'zh-CN', 'zh-TW', 'ar'],
      defaultLocale: 'en',
      privacyRoute: '/data-privacy',
      termsRoute: '/buyer-agreement',
    })
    const artifact = renderer.compileStaticSiteRelease(input)

    const enFooter = parseFooterLegal(htmlAtRoute(artifact, '/'))
    expect(enFooter.heading).toBe('Legal')
    expect(enFooter.links).toEqual([
      { href: '/data-privacy', rel: '', text: 'Privacy Policy' },
      { href: '/buyer-agreement', rel: '', text: 'Terms of Use' },
      { href: '/_api/report', rel: 'nofollow', text: 'Report this site' },
    ])

    const zhCnFooter = parseFooterLegal(htmlAtRoute(artifact, '/zh-CN'))
    expect(zhCnFooter.heading).toBe('法律')
    expect(zhCnFooter.links).toEqual([
      { href: '/zh-CN/data-privacy', rel: '', text: '隐私政策' },
      { href: '/zh-CN/buyer-agreement', rel: '', text: '条款' },
      { href: '/_api/report', rel: 'nofollow', text: '举报此网站' },
    ])
    expect(zhCnFooter.rawFooter).not.toContain('<h2>Legal</h2>')
    expect(zhCnFooter.rawFooter).not.toContain('>Privacy Policy<')
    expect(zhCnFooter.rawFooter).not.toContain('>Terms of Use<')
    expect(zhCnFooter.rawFooter).not.toContain('>Report this site<')

    const zhTwFooter = parseFooterLegal(htmlAtRoute(artifact, '/zh-TW'))
    expect(zhTwFooter.heading).toBe('法律')
    expect(zhTwFooter.links).toEqual([
      { href: '/zh-TW/data-privacy', rel: '', text: '隱私權政策' },
      { href: '/zh-TW/buyer-agreement', rel: '', text: '條款' },
      { href: '/_api/report', rel: 'nofollow', text: '檢舉此網站' },
    ])
    for (const simplifiedOrEnglish of ['隐私政策', '条款', '举报此网站', '<h2>Legal</h2>', 'Privacy Policy', 'Terms of Use', 'Report this site']) {
      expect(zhTwFooter.rawFooter, `unexpected residue in zh-TW footer: ${simplifiedOrEnglish}`).not.toContain(simplifiedOrEnglish)
    }

    const arFooter = parseFooterLegal(htmlAtRoute(artifact, '/ar'))
    expect(arFooter.heading).toBe('قانوني')
    expect(arFooter.links).toEqual([
      { href: '/ar/data-privacy', rel: '', text: 'سياسة الخصوصية' },
      { href: '/ar/buyer-agreement', rel: '', text: 'شروط الاستخدام' },
      { href: '/_api/report', rel: 'nofollow', text: 'الإبلاغ عن هذا الموقع' },
    ])
  })

  it('页脚隐私政策与举报文案严格对齐 buyer-pages-templates.ts，且举报 href 对齐 #1265 GET /_api/report 静态表单页', () => {
    const locales = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
    const input = buildMultilingualInput({
      locales,
      defaultLocale: 'en',
    })
    const artifact = renderer.compileStaticSiteRelease({
      ...input,
      buyerPages: {
        brandName: 'Northlight Lighting',
        legalEntityName: 'Northlight Lighting Co., Ltd.',
        privacyCenter: {
          controllerName: 'Northlight Lighting Co., Ltd.',
          processorName: 'Platform Host',
          subProcessors: [],
        },
      },
    })

    for (const locale of locales) {
      const routePrefix = locale === 'en' ? '' : `/${locale}`
      const compiledFooter = parseFooterLegal(htmlAtRoute(artifact, routePrefix || '/'))

      const tplPage = renderPrivacyCookieDsarPage({
        locale,
        themePreset: 'warm-architectural',
        brandName: 'Northlight Lighting',
        legalEntityName: 'Northlight Lighting Co., Ltd.',
        controllerName: 'Northlight Lighting Co., Ltd.',
        processorName: 'Platform Host',
        subProcessors: [],
        reportSiteHref: '/_api/report',
      })
      const tplFooterLinks = [
        ...(tplPage.html.match(/<div class="bt-footer-links">([\s\S]*?)<\/div>/i)?.[1] ?? '').matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi),
      ].map(([, openTag = '', body = '']) => ({
        href: readAttr(openTag, 'href'),
        text: body.replace(/<[^>]+>/g, '').trim(),
      }))

      const tplPrivacy = tplFooterLinks.find((l) => l.href === '/privacy')
      const tplReport = tplFooterLinks.find((l) => l.href === '/_api/report')
      expect(compiledFooter.links[0]?.text, `${locale} privacy label parity`).toBe(tplPrivacy?.text)
      expect(compiledFooter.links[2]?.text, `${locale} report label parity`).toBe(tplReport?.text)
      expect(compiledFooter.links[2]?.href, `${locale} report GET form href`).toBe('/_api/report')

      // 买家模板页在发布产物中也指向同一 /_api/report GET 表单端点
      const buyerPrivacyCenterHtml = htmlAtRoute(artifact, `${routePrefix}/privacy-center`)
      expect(buyerPrivacyCenterHtml).toContain('href="/_api/report"')
    }

    // 核验 #1265 GET /_api/report 表单生成器产出的无脚本 HTML5 表单与页脚举报链接完全契合
    const reportFormHtml = renderBuyerReportFormHtml({
      canonicalSiteUrl: 'https://demo.sites.platform.local/',
      submissionId: '00000000-0000-4000-8000-000000009999',
    })
    expect(reportFormHtml).toContain('<form method="post" action="/_api/report" data-buyer-report-form="true">')
    expect(reportFormHtml).toContain('<meta name="robots" content="noindex, nofollow" />')
    expect(reportFormHtml).not.toMatch(/<script\b/i)
  })

  it('非英文默认语言（defaultLocale=zh-CN）、站点外壳询盘页 (/inquiry) 与增量重编译均保持各语种页脚与 AI 披露文案正确', () => {
    const baseInput = buildMultilingualInput({
      locales: ['zh-CN', 'en', 'zh-TW'],
      defaultLocale: 'zh-CN',
      aiNotice: true,
    })
    const baseline = renderer.compileStaticSiteRelease(baseInput)

    // 1. 默认语言为 zh-CN 时，根路径 / 输出简中页脚与简中无前缀法律路由；/en 输出英文页脚与 /en/* 路由
    const rootZhFooter = parseFooterLegal(htmlAtRoute(baseline, '/'))
    expect(rootZhFooter.heading).toBe('法律')
    expect(rootZhFooter.links).toEqual([
      { href: '/privacy', rel: '', text: '隐私政策' },
      { href: '/terms', rel: '', text: '条款' },
      { href: '/_api/report', rel: 'nofollow', text: '举报此网站' },
    ])
    expect(rootZhFooter.aiNotice).toBe('部分视觉素材可能由 AI 辅助生成。')

    const prefixedEnFooter = parseFooterLegal(htmlAtRoute(baseline, '/en'))
    expect(prefixedEnFooter.heading).toBe('Legal')
    expect(prefixedEnFooter.links).toEqual([
      { href: '/en/privacy', rel: '', text: 'Privacy Policy' },
      { href: '/en/terms', rel: '', text: 'Terms of Use' },
      { href: '/_api/report', rel: 'nofollow', text: 'Report this site' },
    ])
    expect(prefixedEnFooter.aiNotice).toBe('Some visual materials may be AI-assisted.')

    const prefixedTwFooter = parseFooterLegal(htmlAtRoute(baseline, '/zh-TW'))
    expect(prefixedTwFooter.heading).toBe('法律')
    expect(prefixedTwFooter.aiNotice).toBe('部分視覺素材可能由 AI 輔助生成。')

    // 2. renderSiteShellDocument 生成的三步询盘页 (/inquiry, /en/inquiry, /zh-TW/inquiry) 同步输出对应语种页脚
    expect(parseFooterLegal(htmlAtRoute(baseline, '/inquiry')).links.map((l) => l.text)).toEqual(['隐私政策', '条款', '举报此网站'])
    expect(parseFooterLegal(htmlAtRoute(baseline, '/en/inquiry')).links.map((l) => l.text)).toEqual(['Privacy Policy', 'Terms of Use', 'Report this site'])
    expect(parseFooterLegal(htmlAtRoute(baseline, '/zh-TW/inquiry')).links.map((l) => l.text)).toEqual(['隱私權政策', '條款', '檢舉此網站'])

    // 3. 增量编译单页变更时，重编译页面页脚保持本地化文案不回退英文
    const updatedInput = buildMultilingualInput({
      locales: ['zh-CN', 'en', 'zh-TW'],
      defaultLocale: 'zh-CN',
      aiNotice: true,
      homeTitleOverride: '更新后的商用照明首页',
    })
    const inc = compileIncrementalSiteRelease(baseline, baseInput, updatedInput, renderer.fullBlockRegistry)
    expect(inc.mode).toBe('INCREMENTAL')
    expect(parseFooterLegal(htmlAtRoute(inc.artifact, '/')).links.map((l) => l.text)).toEqual(['隐私政策', '条款', '举报此网站'])
  })

  it('全部 15 个受支持 SiteLocale 均提供非空本地化页脚合规文案，非英语站点绝不回退英文 Privacy Policy / Terms of Use / Report this site', () => {
    const input = buildMultilingualInput({
      locales: SITE_LOCALES,
      defaultLocale: 'en',
    })
    const artifact = renderer.compileStaticSiteRelease(input)

    for (const locale of SITE_LOCALES) {
      const route = locale === 'en' ? '/' : `/${locale}`
      const footer = parseFooterLegal(htmlAtRoute(artifact, route))
      expect(footer.heading.length, `${locale} heading non-empty`).toBeGreaterThan(0)
      expect(footer.links).toHaveLength(3)
      expect(footer.links[2]?.href).toBe('/_api/report')
      expect(footer.links[2]?.rel).toBe('nofollow')

      if (locale !== 'en') {
        expect(footer.links[0]?.text, `${locale} privacy localized`).not.toBe('Privacy Policy')
        expect(footer.links[1]?.text, `${locale} terms localized`).not.toBe('Terms of Use')
        expect(footer.links[2]?.text, `${locale} report localized`).not.toBe('Report this site')
      }
    }
  })
})
