// The compiled demo sites served under /templates/demoN/site: the same compiler merchants publish with, fed with the
// demo's sections, then pointed at this address. Built on first request and kept: the input is fixed data.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DEMO_THEMES } from '@platform/renderer/builtin-demo-themes'
import { BUILTIN_DEMOS, type BuiltinDemo, demoPageSections } from '@platform/renderer/builtin-demos'
import type { SitePageKind } from '@platform/renderer/builtin-site-templates'
import { type CompileInput, compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { STARTER_CC0_MEDIA } from '@platform/renderer/starter-cc0-media'
import { type PageData, SITESPEC_SCHEMA_VERSION, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import { dressDemoPage } from './demo-showcase.ts'

export interface DemoFile {
  readonly body: string | Uint8Array<ArrayBuffer>
  readonly type: string
}

const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
type Words = readonly [en: string, zh: string, zhTw: string, ar: string]
const words = ([en, zh, zhTw, ar]: Words) => ({ en, 'zh-CN': zh, 'zh-TW': zhTw, ar })

const PAGES: Readonly<Record<SitePageKind, { route: string; type: SitePageInput['type']; name: Words }>> = {
  home: { route: '/', type: 'HOME', name: ['Home', '首页', '首頁', 'الرئيسية'] },
  products: { route: '/products', type: 'CUSTOM', name: ['Products', '产品', '產品', 'المنتجات'] },
  product: { route: '/products/flagship', type: 'CUSTOM', name: ['Product', '产品详情', '產品詳情', 'المنتج'] },
  factory: { route: '/factory', type: 'FACTORY', name: ['Company', '企业介绍', '企業介紹', 'الشركة'] },
  oem: { route: '/oem', type: 'OEM', name: ['Custom orders', '定制', '客製', 'طلبات خاصة'] },
  certifications: { route: '/certifications', type: 'CUSTOM', name: ['Certifications', '质量认证', '品質認證', 'الشهادات'] },
  resources: { route: '/resources', type: 'FAQ', name: ['Questions', '常见问答', '常見問答', 'أسئلة'] },
  contact: { route: '/contact', type: 'CONTACT', name: ['Contact', '联系询盘', '聯絡詢價', 'اتصل بنا'] },
}

/** A menu short enough for a phone's first screen; the other pages stand in the footer */
const MENU: readonly SitePageKind[] = ['products', 'factory', 'oem', 'contact']
const MORE: readonly SitePageKind[] = ['home', 'certifications', 'resources']

const BRAND: Words = ['Your company', '您的公司', '您的公司', 'شركتك']

function compileInput(demo: BuiltinDemo): CompileInput {
  const theme = DEMO_THEMES.find((t) => t.id === demo.themeId)
  if (!theme) throw new Error(`${demo.id} has no theme`)
  const base = buildDemoCompileInput()
  const pages: SitePageInput[] = demo.pages.map(({ kind }, n) => ({
    id: `00000000-0000-4000-8000-0000000de0${String(n + 10)}`,
    type: PAGES[kind].type,
    route: PAGES[kind].route,
    document: {
      schemaVersion: SITESPEC_SCHEMA_VERSION,
      locales: Object.fromEntries(
        LOCALES.map((locale): [string, PageData] => [
          locale,
          {
            root: { props: { title: words(PAGES[kind].name)[locale] } },
            content: demoPageSections(demo, kind, locale),
          },
        ]),
      ),
    },
  }))
  // privacy, terms and "not found" are the sample shop's; its two extra languages read the nearest one it has
  const legal = base.site.pages
    .filter((p) => ['PRIVACY', 'TERMS', 'NOT_FOUND'].includes(p.type))
    .map((p) => {
      const document = p.document as { schemaVersion: number; locales: Record<string, PageData> }
      const { locales } = document
      return { ...p, document: { ...document, locales: { ...locales, 'zh-TW': locales['zh-CN'], ar: locales.en } } } as SitePageInput
    })
  const brand = words(BRAND)
  const link = (kind: SitePageKind) => ({
    label: words(PAGES[kind].name),
    link: { kind: 'page' as const, pageId: pages.find((p) => p.route === PAGES[kind].route)?.id as string },
  })
  const settings: SiteSettings = {
    ...base.site.settings,
    theme: { id: theme.id },
    locales: [...LOCALES],
    header: {
      ...base.site.settings.header,
      name: brand,
      nav: MENU.map(link),
      inquiryButton: { enabled: true, label: words(['Inquire now', '立即询盘', '立即詢價', 'أرسل استفسارا']) },
    },
    footer: {
      ...base.site.settings.footer,
      columns: [{ title: words(['More', '更多', '更多', 'المزيد']), links: MORE.map(link) }],
      copyright: brand,
    },
    contact: { email: 'sales@example.com' },
    seo: {
      titleTemplate: words(['%s · Your company', '%s · 您的公司', '%s · 您的公司', '%s · شركتك']),
      defaultDescription: words(['Sample website.', '示例网站。', '示例網站。', 'موقع نموذجي.']),
    },
  }
  return { ...base, theme, site: { settings, pages: [...pages, ...legal] } }
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every address of a compiled page stays below the demo's own, and nothing leads or posts anywhere else */
/** Said once on every page, above everything else: a demo opened by itself must not pass for a company's own site */
const SAMPLE_LINE: Words = [
  'Sample website: all words and pictures here are examples.',
  '示例网站：这里的文字和图片都是示例。',
  '示例網站：這裡的文字和圖片都是示例。',
  'موقع نموذجي: النصوص والصور هنا أمثلة فقط.',
]
const SAMPLE_STYLE = 'margin:0;padding:8px 16px;background:CanvasText;color:Canvas;font:500 13px/1.4 system-ui,sans-serif;text-align:center'

/** The other languages live below a folder of their own name */
const localeOf = (name: string) => LOCALES.find((l) => name.startsWith(`${l}/`)) ?? 'en'

/** `name` is the file in the release */
function withSampleLine(html: string, name: string): string {
  const locale = localeOf(name)
  const line = `<p data-demo-sample style="${SAMPLE_STYLE}">${words(SAMPLE_LINE)[locale]}</p>`
  if (!/<body\b[^>]*>/.test(html)) throw new Error(`demo page ${name} has no body`)
  return html.replace(/<body\b[^>]*>/, (body) => `${body}\n${line}`)
}

function atDemoAddress(html: string, base: string, origin: string): string {
  const address = (value: string): string => {
    const local = value.startsWith(origin) ? value.slice(origin.length) || '/' : value
    if (/^https?:|^\/\//.test(local) || local.startsWith('/_api/')) return '#'
    if (!local.startsWith('/')) return local
    return `${base}${local === '/' ? '' : local.replace(/^\/(?=[#?])/, '')}`
  }
  return html
    .replace(/<link\b[^>]*\srel="(?:canonical|alternate)"[^>]*>\n?/g, '')
    .replace(/<meta\b[^>]*\sproperty="og:url"[^>]*>\n?/g, '')
    .replace(/(\s(?:href|src|action|poster|content|data-basket-browse-href))="([^"]*)"/g, (_all, name: string, value: string) => `${name}="${address(value)}"`)
}

/** The starter photos the editor ships. They live with the admin app; the public site serves them below each demo. */
function starterPhoto(name: string): Uint8Array<ArrayBuffer> {
  const roots = ['../admin', 'apps/admin', '../../apps/admin']
  for (const root of roots) {
    try {
      return new Uint8Array(readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), root, 'public/starter-media/cc0', name)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new Error(`starter picture ${name} is missing`)
}

function build(demo: BuiltinDemo): ReadonlyMap<string, DemoFile> {
  const input = compileInput(demo)
  const release = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
  const base = `/templates/${demo.id}/site`
  const origin = input.baseUrl.replace(/\/$/, '')
  const files = new Map<string, DemoFile>()
  for (const [name, file] of Object.entries(release.files)) {
    const content = String(file.content)
    const body = name.endsWith('.html')
      ? withSampleLine(atDemoAddress(dressDemoPage(content, demo, localeOf(name)), base, origin), name)
      : name.endsWith('.css')
        ? content.replace(/url\((["']?)\/(?!\/)/g, `url($1${base}/`)
        : name.endsWith('.json')
          ? content.replace(new RegExp(escaped(origin), 'g'), base)
          : content
    files.set(name, { body, type: file.contentType })
  }
  for (const [name, file] of Object.entries(release.binaryFiles ?? {})) {
    files.set(name, { body: new Uint8Array(file.content), type: file.contentType })
  }
  const used = [...files.values()].map((f) => (typeof f.body === 'string' ? f.body : '')).join('\n')
  for (const item of STARTER_CC0_MEDIA) {
    if (used.includes(item.publicPath)) files.set(item.publicPath.slice(1), { body: starterPhoto(item.file), type: 'image/webp' })
  }
  return files
}

const built = new Map<string, ReadonlyMap<string, DemoFile>>()
/** A build that failed is not started again by every visitor: its error is kept this long */
const RETRY_AFTER_MS = 60_000
const failed = new Map<string, { readonly at: number; readonly error: unknown }>()

function buildOnce(demo: BuiltinDemo): ReadonlyMap<string, DemoFile> {
  const known = built.get(demo.id)
  if (known) return known
  const failure = failed.get(demo.id)
  if (failure && Date.now() - failure.at < RETRY_AFTER_MS) throw failure.error
  try {
    const files = build(demo)
    built.set(demo.id, files)
    failed.delete(demo.id)
    return files
  } catch (error) {
    console.error(`[www] demo site ${demo.id} could not be built`, error)
    failed.set(demo.id, { at: Date.now(), error })
    throw error
  }
}

/** The file at an address below /templates/demoN/site, or undefined when the demo or the file does not exist */
export function demoSiteFile(slug: string, segments: readonly string[]): DemoFile | undefined {
  const demo = BUILTIN_DEMOS.find((d) => d.id === slug)
  if (!demo) return undefined
  const files = buildOnce(demo)
  const name = segments.join('/')
  return files.get(name) ?? files.get(name ? `${name}/index.html` : 'index.html')
}
