// @vitest-environment happy-dom
// WWW-TEMPLATES-HELP-DETAIL-UI（UI-WW-04 / P1）独立验收测试（J2-03 TDD 先行）：
// 1. /templates/[slug] 动态模板详情页（lighting / appliances）：
//    - 静态/SSR 元数据查询（行业分类、示例免责声明徽标、页面区块结构、多语言与 RTL 就绪说明、Lighthouse/SEO 静态零追踪基线、预览亮点、/join?template=<slug> 主 CTA 与 /templates 返回入口）；
//    - generateStaticParams + generateMetadata（规范化 title、description、alternates.canonical）；
//    - 未知或畸形 slug 严格触发 Next.js notFound()，并提供独立 templates/[slug]/not-found.tsx 双语友好 404 边界（返回 /templates，零堆栈或内部 ID 泄漏）；
// 2. /help/[slug] 独立帮助文档详情页（domain-email / payments / social-push）：
//    - 结构化分步操作指南、分类徽标、预计阅读时长、页内目录锚点导航（<nav aria-label> -> 真实 section#id）、相关帮助文档交叉导航及返回 /help 与 /join CTA；
//    - domain-email 专页明确「连接网站不影响企业邮箱」红线（CNAME / TXT / MX / SPF / DKIM / DMARC 保护规则）；
//    - 未知或畸形 slug 严格触发 Next.js notFound()，并提供独立 help/[slug]/not-found.tsx 双语友好 404 边界（返回 /help，零堆栈或内部 ID 泄漏）；
// 3. UI/UX 守卫：Tokens v2 语义令牌（0 硬编码 hex/rgb/hsl）、全部交互控件 min-h-11（>=44px）、zh-CN/en 字典 100% 键集对齐且英文零中文残留、语义地标（<main>、<article>、可区分 <nav aria-label>、唯一 <h1>）。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const { notFoundMock, localeState } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    const err = new Error('NEXT_HTTP_ERROR_FALLBACK;404')
    ;(err as Error & { digest?: string }).digest = 'NEXT_HTTP_ERROR_FALLBACK;404'
    throw err
  }),
  localeState: { current: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('next/navigation', () => ({ notFound: notFoundMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.current,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeState.current === 'en' ? 'Skip to content' : '跳到正文') : key),
}))
vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('span', { 'data-test-lang': 'true' }, 'LANG'),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = resolve(HERE, '../src')

const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g
const FUNC_COLOR_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/g
const CJK_RE = /[\u4e00-\u9fff]/
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const FORBIDDEN_COPY_RE = /\b(?:99(?:\.\d+)?%|100%\s*(?:可用|在线|uptime))|原型|模拟|prototype/i

interface TemplateLayoutSection {
  readonly id: string
  readonly badge: string
  readonly title: string
  readonly detail: string
}

interface TemplatePreviewFeature {
  readonly id: string
  readonly title: string
  readonly detail: string
}

interface TemplateDetailRecord {
  readonly slug: string
  readonly sampleCode: string
  readonly industryCategory: string
  readonly disclaimerBadge: string
  readonly title: string
  readonly summary: string
  readonly joinHref: string
  readonly layoutSections: readonly TemplateLayoutSection[]
  readonly multilingualRtl: {
    readonly heading: string
    readonly localesSummary: string
    readonly rtlReadiness: string
    readonly currencyAndUnits: string
  }
  readonly seoReadiness: {
    readonly heading: string
    readonly staticArchitecture: string
    readonly structuredMetadata: string
    readonly mobileVitals: string
  }
  readonly livePreviewFeatures: readonly TemplatePreviewFeature[]
  readonly peerTemplate: {
    readonly slug: string
    readonly title: string
    readonly industryCategory: string
    readonly href: string
  }
}

interface HelpArticleSection {
  readonly anchorId: string
  readonly stepNumber: string
  readonly heading: string
  readonly body: string
  readonly checklist: readonly string[]
}

interface HelpArticleRelatedLink {
  readonly slug: string
  readonly categoryBadge: string
  readonly readingTimeLabel: string
  readonly title: string
  readonly summary: string
  readonly href: string
}

interface HelpArticleDetailRecord {
  readonly slug: string
  readonly categoryBadge: string
  readonly badgeTone: 'danger' | 'ok' | 'info'
  readonly readingTimeLabel: string
  readonly title: string
  readonly summary: string
  readonly guardrailNotice: string
  readonly tocItems: ReadonlyArray<{ readonly anchorId: string; readonly label: string }>
  readonly sections: readonly HelpArticleSection[]
  readonly relatedArticles: readonly HelpArticleRelatedLink[]
}

interface DetailPagesModelMod {
  readonly STATIC_TEMPLATE_SLUGS: readonly string[]
  readonly STATIC_HELP_ARTICLE_SLUGS: readonly string[]
  readonly isKnownTemplateSlug: (slug: string) => boolean
  readonly isKnownHelpArticleSlug: (slug: string) => boolean
  readonly buildTemplateJoinHref: (slug: string) => string
  readonly listTemplateDetails: (locale: string) => readonly TemplateDetailRecord[]
  readonly getTemplateDetailBySlug: (slug: string, locale: string) => TemplateDetailRecord | null
  readonly listHelpArticleDetails: (locale: string) => readonly HelpArticleDetailRecord[]
  readonly getHelpArticleBySlug: (slug: string, locale: string) => HelpArticleDetailRecord | null
}

interface DynamicSlugPageMod {
  readonly generateStaticParams: () => Array<{ slug: string }>
  readonly generateMetadata: (props: { params: Promise<{ slug: string }> }) => Promise<{
    title?: string
    description?: string
    alternates?: { canonical?: string }
  }>
  readonly default: (props: { params: Promise<{ slug: string }> }) => Promise<ReactElement>
}

interface NotFoundBoundaryMod {
  readonly default: () => Promise<ReactElement>
}

async function loadSrcModule<T>(relPath: string): Promise<T> {
  const abs = resolve(WWW_SRC, relPath)
  expect(existsSync(abs), `缺少目标源码文件 apps/www/src/${relPath}`).toBe(true)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFilesRecursive(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out.sort()
}

function flattenDictionary(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') {
          out[`${key}[${idx}]`] = item
        } else if (item && typeof item === 'object') {
          Object.assign(out, flattenDictionary(item as Record<string, unknown>, `${key}[${idx}]`))
        }
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenDictionary(v as Record<string, unknown>, key))
    }
  }
  return out
}

function parseMainDom(html: string): { doc: DocumentFragment; main: HTMLElement } {
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const main = tpl.content.querySelector<HTMLElement>('main#main')
  expect(main, '必须通过 WwwShell 渲染唯一 main#main 地标').not.toBeNull()
  if (!main) throw new Error('Missing main#main landmark')
  return { doc: tpl.content, main }
}

function assertSemanticLandmarksAndTouchTargets(html: string, locale: 'zh-CN' | 'en', options: { requireArticle: boolean }) {
  const { doc, main } = parseMainDom(html)

  expect(doc.querySelectorAll('main')).toHaveLength(1)
  expect(main.getAttribute('tabindex')).toBe('-1')
  expect(doc.querySelectorAll('h1')).toHaveLength(1)

  if (options.requireArticle) {
    expect(main.querySelector('article')).not.toBeNull()
  }

  // 所有页面级 <nav> 必须提供非空且互不重复的 aria-label
  const allNavs = Array.from(doc.querySelectorAll('nav'))
  expect(allNavs.length).toBeGreaterThanOrEqual(2)
  const seenLabels = new Set<string>()
  for (const nav of allNavs) {
    const label = (nav.getAttribute('aria-label') ?? '').trim()
    expect(label.length, '每个 <nav> 均须具备显式 aria-label').toBeGreaterThan(0)
    expect(seenLabels.has(label), `<nav aria-label="${label}"> 必须唯一可区分`).toBe(false)
    seenLabels.add(label)
  }

  // main 内全部交互控件（链接与按钮）均须满足 >=44px（min-h-11）触控目标
  const controls = Array.from(main.querySelectorAll<HTMLElement>('a[href], button'))
  expect(controls.length).toBeGreaterThan(0)
  for (const ctrl of controls) {
    expect(ctrl.className, `交互控件缺少 min-h-11: ${ctrl.outerHTML}`).toContain('min-h-11')
  }

  expect(html).not.toMatch(HEX_COLOR_RE)
  expect(html).not.toMatch(FUNC_COLOR_RE)
  expect(html).not.toMatch(UUID_RE)
  expect(html).not.toMatch(FORBIDDEN_COPY_RE)

  if (locale === 'en') {
    expect(main.textContent ?? '').not.toMatch(CJK_RE)
    expect(html).not.toMatch(CJK_RE)
  }
}

describe('WWW-TEMPLATES-HELP-DETAIL-UI · ① 独占文件完备性、RSC 纯模型、Tokens v2 与中英字典 100% 对齐', () => {
  const requiredFiles = [
    'app/templates/[slug]/page.tsx',
    'app/templates/[slug]/not-found.tsx',
    'app/help/[slug]/page.tsx',
    'app/help/[slug]/not-found.tsx',
    'components/detail-pages/detail-pages-model.ts',
    'components/detail-pages/template-detail-view.tsx',
    'components/detail-pages/help-article-detail-view.tsx',
    'components/detail-pages/messages.zh-CN.json',
    'components/detail-pages/messages.en.json',
  ] as const

  it('所有目标动态路由、not-found 边界与 detail-pages 模块文件存在，且 0 硬编码 hex/rgb/hsl 色值', () => {
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(WWW_SRC, rel)), `缺少文件 apps/www/src/${rel}`).toBe(true)
    }

    const detailFiles = [
      ...collectFilesRecursive(resolve(WWW_SRC, 'app/templates/[slug]')),
      ...collectFilesRecursive(resolve(WWW_SRC, 'app/help/[slug]')),
      ...collectFilesRecursive(resolve(WWW_SRC, 'components/detail-pages')),
    ]
    expect(detailFiles.length).toBeGreaterThanOrEqual(requiredFiles.length)

    for (const abs of detailFiles) {
      const content = readFileSync(abs, 'utf8')
      expect(content.match(HEX_COLOR_RE) ?? [], `${abs} 禁止硬编码 hex 色值`).toEqual([])
      expect(content.match(FUNC_COLOR_RE) ?? [], `${abs} 禁止硬编码 rgb/hsl 色值`).toEqual([])
    }

    const modelSrc = readFileSync(resolve(WWW_SRC, 'components/detail-pages/detail-pages-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
  })

  it('detail-pages/messages.{zh-CN,en}.json 键集 100% 对齐、无空串、英文零中文残留且无违规词', () => {
    const zhPath = resolve(WWW_SRC, 'components/detail-pages/messages.zh-CN.json')
    const enPath = resolve(WWW_SRC, 'components/detail-pages/messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenDictionary(JSON.parse(readFileSync(zhPath, 'utf8')) as Record<string, unknown>)
    const enFlat = flattenDictionary(JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, unknown>)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空文案: ${key}`).not.toBe('')
      expect(val, `zh-CN 含禁止字样: ${key}`).not.toMatch(FORBIDDEN_COPY_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(CJK_RE)
      expect(val, `en 含禁止字样: ${key}`).not.toMatch(FORBIDDEN_COPY_RE)
    }
  })

  it('detail-pages-model 严格白名单校验 slug 并构造安全的 /join?template=<slug> 入驻链接', async () => {
    const model = await loadSrcModule<DetailPagesModelMod>('components/detail-pages/detail-pages-model.ts')

    expect(model.STATIC_TEMPLATE_SLUGS).toEqual(['lighting', 'appliances'])
    expect(model.STATIC_HELP_ARTICLE_SLUGS).toEqual(['domain-email', 'payments', 'social-push'])

    for (const slug of model.STATIC_TEMPLATE_SLUGS) {
      expect(model.isKnownTemplateSlug(slug)).toBe(true)
      expect(model.buildTemplateJoinHref(slug)).toBe(`/join?template=${slug}`)
      expect(model.getTemplateDetailBySlug(slug, 'zh-CN')?.joinHref).toBe(`/join?template=${slug}`)
      expect(model.getTemplateDetailBySlug(slug, 'en')?.joinHref).toBe(`/join?template=${slug}`)
    }

    for (const slug of model.STATIC_HELP_ARTICLE_SLUGS) {
      expect(model.isKnownHelpArticleSlug(slug)).toBe(true)
      expect(model.getHelpArticleBySlug(slug, 'zh-CN')).not.toBeNull()
      expect(model.getHelpArticleBySlug(slug, 'en')).not.toBeNull()
    }

    const malformedSlugs = [
      '',
      '   ',
      'unknown-slug',
      'LIGHTING',
      'DOMAIN-EMAIL',
      '../secret',
      '..%2Fsecret',
      'lighting/extra',
      '<script>alert(1)</script>',
      'lighting?evil=1',
    ]
    for (const bad of malformedSlugs) {
      expect(model.isKnownTemplateSlug(bad), `非法模板 slug 必须拒绝: ${bad}`).toBe(false)
      expect(model.getTemplateDetailBySlug(bad, 'zh-CN')).toBeNull()
      expect(model.buildTemplateJoinHref(bad)).toBe('/join')

      expect(model.isKnownHelpArticleSlug(bad), `非法帮助文档 slug 必须拒绝: ${bad}`).toBe(false)
      expect(model.getHelpArticleBySlug(bad, 'zh-CN')).toBeNull()
    }
  })
})

describe('WWW-TEMPLATES-HELP-DETAIL-UI · ② /templates/[slug] 动态模板详情页与 404 边界', () => {
  it.each([
    { locale: 'zh-CN' as const, slug: 'lighting' },
    { locale: 'en' as const, slug: 'lighting' },
    { locale: 'zh-CN' as const, slug: 'appliances' },
    { locale: 'en' as const, slug: 'appliances' },
  ])('$locale · /templates/$slug 渲染行业元数据、区块结构、多语言/RTL、Lighthouse/SEO 基线与 /join?template=$slug CTA', async ({ locale, slug }) => {
    localeState.current = locale
    const model = await loadSrcModule<DetailPagesModelMod>('components/detail-pages/detail-pages-model.ts')
    const pageMod = await loadSrcModule<DynamicSlugPageMod>('app/templates/[slug]/page.tsx')

    expect(pageMod.generateStaticParams()).toEqual([{ slug: 'lighting' }, { slug: 'appliances' }])

    const expected = model.getTemplateDetailBySlug(slug, locale)
    expect(expected).not.toBeNull()
    if (!expected) return

    const meta = await pageMod.generateMetadata({ params: Promise.resolve({ slug }) })
    expect(meta.title).toContain(expected.title)
    expect(meta.description).toBe(expected.summary)
    expect(meta.alternates?.canonical).toBe(`/templates/${slug}`)

    const element = await pageMod.default({ params: Promise.resolve({ slug }) })
    const html = renderToStaticMarkup(element)

    assertSemanticLandmarksAndTouchTargets(html, locale, { requireArticle: true })

    const { main } = parseMainDom(html)
    expect(html).toContain('href="/templates" aria-current="page"')
    expect(main.querySelector('h1')?.textContent).toBe(expected.title)
    expect(main.textContent).toContain(expected.industryCategory)
    expect(main.textContent).toContain(expected.disclaimerBadge)
    expect(main.textContent).toContain(expected.sampleCode)

    // 布局区块、多语言/RTL 支持、SEO/静态性能基线、实时预览能力均完整呈现
    expect(expected.layoutSections.length).toBeGreaterThanOrEqual(4)
    for (const sec of expected.layoutSections) {
      expect(main.textContent).toContain(sec.title)
    }
    expect(main.textContent).toContain(expected.multilingualRtl.heading)
    expect(main.textContent).toContain('RTL')
    expect(main.textContent).toContain(expected.seoReadiness.heading)
    expect(expected.livePreviewFeatures.length).toBeGreaterThanOrEqual(3)
    for (const feat of expected.livePreviewFeatures) {
      expect(main.textContent).toContain(feat.title)
    }

    // 主 CTA 精确指向 /join?template=<slug>，并包含返回 /templates 与兄弟模板切换链接
    const joinLinks = Array.from(main.querySelectorAll<HTMLAnchorElement>(`a[href="/join?template=${slug}"]`))
    expect(joinLinks.length).toBeGreaterThanOrEqual(1)
    expect(main.querySelector('a[href="/templates"]')).not.toBeNull()
    expect(main.querySelector(`a[href="${expected.peerTemplate.href}"]`)).not.toBeNull()

    // 面包屑导航满足 <nav aria-label> > <ol> > <li> > <a> 与当前页 aria-current="page"
    const currentCrumb = main.querySelector(`nav ol li a[href="/templates/${slug}"][aria-current="page"]`)
    expect(currentCrumb).not.toBeNull()
  })

  it('/templates/[slug] 对未知或畸形 slug 在 generateMetadata 与页面渲染中均严格调用 notFound()', async () => {
    localeState.current = 'zh-CN'
    const pageMod = await loadSrcModule<DynamicSlugPageMod>('app/templates/[slug]/page.tsx')

    for (const invalidSlug of ['unknown-template', '../secret', '<script>', 'LIGHTING', '   ']) {
      notFoundMock.mockClear()
      await expect(pageMod.generateMetadata({ params: Promise.resolve({ slug: invalidSlug }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)

      notFoundMock.mockClear()
      await expect(pageMod.default({ params: Promise.resolve({ slug: invalidSlug }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · /templates/[slug]/not-found.tsx 渲染双语友好 404 边界并链回 /templates', async (locale) => {
    localeState.current = locale
    const nfMod = await loadSrcModule<NotFoundBoundaryMod>('app/templates/[slug]/not-found.tsx')
    const element = await nfMod.default()
    const html = renderToStaticMarkup(element)

    assertSemanticLandmarksAndTouchTargets(html, locale, { requireArticle: false })

    const { main } = parseMainDom(html)
    expect(main.querySelector('a[href="/templates"]')).not.toBeNull()
    expect(html).not.toMatch(/Error:|at\s+\w+\s*\(/i)
  })
})

describe('WWW-TEMPLATES-HELP-DETAIL-UI · ③ /help/[slug] 独立帮助文档详情页与 404 边界', () => {
  it.each([
    { locale: 'zh-CN' as const, slug: 'domain-email' },
    { locale: 'en' as const, slug: 'domain-email' },
    { locale: 'zh-CN' as const, slug: 'payments' },
    { locale: 'en' as const, slug: 'payments' },
    { locale: 'zh-CN' as const, slug: 'social-push' },
    { locale: 'en' as const, slug: 'social-push' },
  ])('$locale · /help/$slug 渲染分类徽标、阅读时长、TOC 目录锚点、分步章节、相关文档与 /help / /join CTA', async ({ locale, slug }) => {
    localeState.current = locale
    const model = await loadSrcModule<DetailPagesModelMod>('components/detail-pages/detail-pages-model.ts')
    const pageMod = await loadSrcModule<DynamicSlugPageMod>('app/help/[slug]/page.tsx')

    expect(pageMod.generateStaticParams()).toEqual([{ slug: 'domain-email' }, { slug: 'payments' }, { slug: 'social-push' }])

    const expected = model.getHelpArticleBySlug(slug, locale)
    expect(expected).not.toBeNull()
    if (!expected) return

    const meta = await pageMod.generateMetadata({ params: Promise.resolve({ slug }) })
    expect(meta.title).toContain(expected.title)
    expect(meta.description).toBe(expected.summary)
    expect(meta.alternates?.canonical).toBe(`/help/${slug}`)

    const element = await pageMod.default({ params: Promise.resolve({ slug }) })
    const html = renderToStaticMarkup(element)

    assertSemanticLandmarksAndTouchTargets(html, locale, { requireArticle: true })

    const { main } = parseMainDom(html)
    expect(html).toContain('href="/help" aria-current="page"')
    expect(main.querySelector('h1')?.textContent).toBe(expected.title)
    expect(main.textContent).toContain(expected.categoryBadge)
    expect(main.textContent).toContain(expected.readingTimeLabel)
    expect(main.textContent).toContain(expected.guardrailNotice)

    // TOC 目录导航中的每个 #anchorId 必须指向正文真实存在的 section#anchorId
    expect(expected.tocItems.length).toBeGreaterThanOrEqual(3)
    expect(expected.sections.length).toBe(expected.tocItems.length)
    for (const item of expected.tocItems) {
      const tocLink = main.querySelector(`nav a[href="#${item.anchorId}"]`)
      expect(tocLink, `缺少目录锚点链接 #${item.anchorId}`).not.toBeNull()
      const targetSection = main.querySelector(`#${item.anchorId}`)
      expect(targetSection, `缺少锚点目标章节 #${item.anchorId}`).not.toBeNull()
    }

    // domain-email 专页验证 UI-WW-04「连接网站不影响企业邮箱」核心红线关键词
    if (slug === 'domain-email') {
      expect(main.textContent).toContain('CNAME')
      expect(main.textContent).toContain('TXT')
      expect(main.textContent).toContain('MX')
      expect(main.textContent).toContain('SPF')
      expect(main.textContent).toContain('DKIM')
      expect(main.textContent).toContain('DMARC')
    }

    // 相关文档导航指向其余两篇真实 /help/<slug> 文档，且底部提供 /help 与 /join CTA
    expect(expected.relatedArticles.length).toBe(2)
    for (const rel of expected.relatedArticles) {
      expect(rel.slug).not.toBe(slug)
      expect(main.querySelector(`nav a[href="/help/${rel.slug}"]`)).not.toBeNull()
    }
    expect(main.querySelector('a[href="/help"]')).not.toBeNull()
    expect(main.querySelector('a[href="/join"]')).not.toBeNull()

    // 面包屑导航当前页 aria-current="page"
    const currentCrumb = main.querySelector(`nav ol li a[href="/help/${slug}"][aria-current="page"]`)
    expect(currentCrumb).not.toBeNull()
  })

  it('/help/[slug] 对未知或畸形 slug 在 generateMetadata 与页面渲染中均严格调用 notFound()', async () => {
    localeState.current = 'zh-CN'
    const pageMod = await loadSrcModule<DynamicSlugPageMod>('app/help/[slug]/page.tsx')

    for (const invalidSlug of ['unknown-article', '../etc/passwd', '<script>', 'DOMAIN-EMAIL', '   ']) {
      notFoundMock.mockClear()
      await expect(pageMod.generateMetadata({ params: Promise.resolve({ slug: invalidSlug }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)

      notFoundMock.mockClear()
      await expect(pageMod.default({ params: Promise.resolve({ slug: invalidSlug }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · /help/[slug]/not-found.tsx 渲染双语友好 404 边界并链回 /help', async (locale) => {
    localeState.current = locale
    const nfMod = await loadSrcModule<NotFoundBoundaryMod>('app/help/[slug]/not-found.tsx')
    const element = await nfMod.default()
    const html = renderToStaticMarkup(element)

    assertSemanticLandmarksAndTouchTargets(html, locale, { requireArticle: false })

    const { main } = parseMainDom(html)
    expect(main.querySelector('a[href="/help"]')).not.toBeNull()
    expect(html).not.toMatch(/Error:|at\s+\w+\s*\(/i)
  })
})
