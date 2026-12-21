// C7-08 (C7-MARQUEE-STATIC-CONTROL):
// 独立锁定真实首屏编译产物（compileStaticSiteRelease 生成的 HTML 与首屏 site.<hash>.js）：
// 1. prefers-reduced-motion: reduce 时保持静止且零延迟动效包加载；
// 2. 隐藏原本无效的英文 Pause/Play 开关（不可点击、不可键盘聚焦），并提供准确三语（en / zh-CN / zh-TW）静态状态说明；
// 3. 保留轮播手动上下张切图与 70 KB / 120 KB 两级体积预算。

import vm from 'node:vm'
import type { PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer, MAX_COMPRESSED_SCRIPT_BYTES, MAX_DEFERRED_MOTION_BYTES } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const PAGE_IDS = {
  home: uuid(0x701),
  contact: uuid(0x702),
  privacy: uuid(0x703),
  terms: uuid(0x704),
  notFound: uuid(0x705),
} as const

const ASSET_IDS = {
  logo: uuid(0x711),
  slide1: uuid(0x712),
  slide2: uuid(0x713),
} as const

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

const richText = (id: string, text: string): Block => block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text }] }] }, width: 'normal' })

const inquiry = (id: string): Block =>
  block('InquiryForm', id, {
    title: 'Send Inquiry',
    extraFields: ['company'],
    submitLabel: 'Send',
    successMessage: 'Received.',
    consentText: 'I agree to inquiry processing.',
  })

function themeById(id: string): Theme {
  const found = renderer.builtinThemes.find((x) => x.id === id)
  if (!found) throw new Error(`内置主题 ${id} 不存在`)
  return found
}

function makePage(
  id: string,
  type: PageType,
  route: string,
  titles: Readonly<Record<'en' | 'zh-CN' | 'zh-TW', string>>,
  contentByLocale: Readonly<Record<'en' | 'zh-CN' | 'zh-TW', Block[]>>,
): SitePageInput & { document: PageDocument } {
  const locales: Record<string, PageData> = {}
  for (const loc of ['en', 'zh-CN', 'zh-TW'] as const) {
    locales[loc] = { root: { props: { title: titles[loc] } }, content: contentByLocale[loc] }
  }
  return { id, type, route, document: { schemaVersion: 1, locales } }
}

function buildMarqueeAndCarouselSite() {
  const locales = ['en', 'zh-CN', 'zh-TW'] as const
  const theme = themeById('lighting-studio')
  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: [...locales],
    header: {
      logo: { assetId: ASSET_IDS.logo, alt: 'Acme Industrial' },
      nav: [
        { label: { en: 'Home', 'zh-CN': '首页', 'zh-TW': '首頁' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact', 'zh-CN': '联系', 'zh-TW': '聯絡' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Get a Quote', 'zh-CN': '获取报价', 'zh-TW': '取得報價' } },
    },
    footer: {
      columns: [{ title: { en: 'Company' }, links: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }] }],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Acme Lighting Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@acme-lighting.test' },
    seo: {
      titleTemplate: { en: '%s | Acme', 'zh-CN': '%s | 艾克美', 'zh-TW': '%s | 艾克美' },
      defaultDescription: { en: 'Industrial lighting', 'zh-CN': '工业照明', 'zh-TW': '工業照明' },
    },
    analytics: {},
  } as SiteSettings

  const homeBlocks = (headline: string, marqueeTitle: string): Block[] => [
    block('Hero', 'hero-1', {
      headline,
      align: 'start',
      media: {
        kind: 'carousel',
        images: [
          { assetId: ASSET_IDS.slide1, alt: 'Slide 1' },
          { assetId: ASSET_IDS.slide2, alt: 'Slide 2' },
        ],
      },
    }),
    block(
      'Showcase',
      'marquee-1',
      {
        title: marqueeTitle,
        logos: [{ name: 'Partner Alpha' }, { name: 'Partner Beta' }],
        awards: [],
        tabs: [],
      },
      'logo-marquee',
    ),
    inquiry('home-inq'),
  ]

  const simple = (id: string, text: string) => ({
    en: [richText(id, text)],
    'zh-CN': [richText(id, text)],
    'zh-TW': [richText(id, text)],
  })

  const mkAsset = (id: string, publicPath: string, width: number, height: number, altText: string) => ({
    id,
    publicPath,
    width,
    height,
    altText,
    contentSha256: id.replace(/-/g, '').padEnd(64, '0'),
  })

  const input: CompileInput = {
    tenantId: uuid(0xc7),
    releaseId: 'rel-c7-marquee-static',
    baseUrl: 'https://marquee.sites.neutral-host.test',
    trustLevel: 'T2',
    today: '2026-12-14',
    site: {
      settings,
      pages: [
        makePage(
          PAGE_IDS.home,
          'HOME',
          '/',
          { en: 'Home', 'zh-CN': '首页', 'zh-TW': '首頁' },
          {
            en: homeBlocks('Acme Lighting', 'Trusted Partners'),
            'zh-CN': homeBlocks('艾克美照明', '合作伙伴'),
            'zh-TW': homeBlocks('艾克美照明', '合作夥伴'),
          },
        ),
        makePage(
          PAGE_IDS.contact,
          'CONTACT',
          '/contact',
          { en: 'Contact', 'zh-CN': '联系', 'zh-TW': '聯絡' },
          {
            en: [richText('c-rt', 'Contact us.'), inquiry('c-inq')],
            'zh-CN': [richText('c-rt', '联系我们。'), inquiry('c-inq')],
            'zh-TW': [richText('c-rt', '聯絡我們。'), inquiry('c-inq')],
          },
        ),
        makePage(PAGE_IDS.privacy, 'PRIVACY', '/privacy', { en: 'Privacy', 'zh-CN': '隐私', 'zh-TW': '隱私' }, simple('p-rt', 'Privacy.')),
        makePage(PAGE_IDS.terms, 'TERMS', '/terms', { en: 'Terms', 'zh-CN': '条款', 'zh-TW': '條款' }, simple('t-rt', 'Terms.')),
        makePage(PAGE_IDS.notFound, 'NOT_FOUND', '/404', { en: '404', 'zh-CN': '404', 'zh-TW': '404' }, simple('nf-rt', 'Not found.')),
      ],
    },
    theme,
    confirmedFacts: new Map(),
    assets: new Map([
      [ASSET_IDS.logo, mkAsset(ASSET_IDS.logo, '/media/logo.webp', 200, 80, 'Acme logo')],
      [ASSET_IDS.slide1, mkAsset(ASSET_IDS.slide1, '/media/slide-1.webp', 1200, 600, 'Slide 1')],
      [ASSET_IDS.slide2, mkAsset(ASSET_IDS.slide2, '/media/slide-2.webp', 1200, 600, 'Slide 2')],
    ]),
  }

  return compileStaticSiteRelease(input, registry)
}

interface MockNode {
  readonly tagName: string
  parent: MockNode | null
  readonly children: MockNode[]
  hidden: boolean
  disabled: boolean
  src: string
  defer: boolean
  textContent: string
  className: string
  readonly classList: {
    contains: (cls: string) => boolean
    add: (cls: string) => void
    remove: (cls: string) => void
    toggle: (cls: string, force?: boolean) => boolean
  }
  getAttribute: (name: string) => string | null
  setAttribute: (name: string, value: string) => void
  appendChild: (child: MockNode) => MockNode
  addEventListener: (event: string, listener: (ev: { preventDefault: () => void }) => void) => void
  click: () => void
  matches: (selector: string) => boolean
  closest: (selector: string) => MockNode | null
  querySelectorAll: (selector: string) => MockNode[]
  querySelector: (selector: string) => MockNode | null
}

function createMockNode(tagName: string, attrs: Readonly<Record<string, string>> = {}): MockNode {
  const attrMap = new Map<string, string>(Object.entries(attrs))
  const classSet = new Set<string>((attrs.class ?? '').split(/\s+/).filter(Boolean))
  const listeners = new Map<string, ((ev: { preventDefault: () => void }) => void)[]>()

  const matchesSingle = (part: string, self: MockNode): boolean => {
    const sel = part.trim()
    if (!sel) return false
    if (sel === 'script[src]') return self.tagName === 'script' && Boolean(self.src || self.getAttribute('src'))
    const metaMatch = /^meta\[name="([^"]+)"\]$/.exec(sel)
    if (metaMatch?.[1]) return self.tagName === 'meta' && self.getAttribute('name') === metaMatch[1]
    const attrValMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(sel)
    if (attrValMatch?.[1] && attrValMatch[2] !== undefined) return self.getAttribute(attrValMatch[1]) === attrValMatch[2]
    const attrOnlyMatch = /^\[([a-zA-Z0-9_-]+)\]$/.exec(sel)
    if (attrOnlyMatch?.[1]) return self.getAttribute(attrOnlyMatch[1]) !== null
    if (sel.startsWith('.')) return self.classList.contains(sel.slice(1))
    return self.tagName === sel.toLowerCase()
  }

  const node: MockNode = {
    tagName: tagName.toLowerCase(),
    parent: null,
    children: [],
    hidden: attrMap.has('hidden'),
    disabled: attrMap.has('disabled'),
    src: attrs.src ?? '',
    defer: false,
    textContent: '',
    get className() {
      return [...classSet].join(' ')
    },
    set className(val: string) {
      classSet.clear()
      for (const c of String(val).split(/\s+/).filter(Boolean)) classSet.add(c)
      attrMap.set('class', [...classSet].join(' '))
    },
    classList: {
      contains: (cls) => classSet.has(cls),
      add: (cls) => {
        classSet.add(cls)
        attrMap.set('class', [...classSet].join(' '))
      },
      remove: (cls) => {
        classSet.delete(cls)
        attrMap.set('class', [...classSet].join(' '))
      },
      toggle: (cls, force) => {
        const next = force === undefined ? !classSet.has(cls) : force
        if (next) classSet.add(cls)
        else classSet.delete(cls)
        attrMap.set('class', [...classSet].join(' '))
        return next
      },
    },
    getAttribute: (name) => (attrMap.has(name) ? (attrMap.get(name) ?? null) : null),
    setAttribute: (name, value) => {
      const str = String(value)
      attrMap.set(name, str)
      if (name === 'hidden') node.hidden = true
      if (name === 'disabled') node.disabled = true
      if (name === 'class') node.className = str
      if (name === 'src') node.src = str
    },
    appendChild: (child) => {
      child.parent = node
      node.children.push(child)
      return child
    },
    addEventListener: (event, listener) => {
      const arr = listeners.get(event) ?? []
      arr.push(listener)
      listeners.set(event, arr)
    },
    click: () => {
      if (node.disabled) return
      for (const fn of listeners.get('click') ?? []) fn({ preventDefault: () => {} })
    },
    matches: (selector) => selector.split(',').some((part) => matchesSingle(part, node)),
    closest: (selector) => {
      let cur: MockNode | null = node
      while (cur) {
        if (cur.matches(selector)) return cur
        cur = cur.parent
      }
      return null
    },
    querySelectorAll: (selector) => {
      const out: MockNode[] = []
      const walk = (cur: MockNode): void => {
        for (const ch of cur.children) {
          if (ch.matches(selector)) out.push(ch)
          walk(ch)
        }
      }
      walk(node)
      return out
    },
    querySelector: (selector) => node.querySelectorAll(selector)[0] ?? null,
  }
  return node
}

function buildHarnessFromCompiledHtml(pageHtml: string, reducedMotion: boolean) {
  const langMatch = /<html\b[^>]*\blang="([^"]+)"/.exec(pageHtml)
  const motionMetaMatch = /<meta\s+name="site-motion-layer"\s+content="([^"]+)"/.exec(pageHtml)
  expect(langMatch?.[1]).toBeTruthy()
  expect(motionMetaMatch?.[1]).toBeTruthy()
  expect(pageHtml).toContain('data-carousel="true"')
  expect(pageHtml).toContain('showcase-logo-marquee')
  expect(pageHtml).toContain('data-marquee-toggle="true"')

  const lang = langMatch?.[1] ?? 'en'
  const motionSrc = motionMetaMatch?.[1] ?? ''

  const root = createMockNode('html', { lang })
  const head = root.appendChild(createMockNode('head'))
  head.appendChild(createMockNode('meta', { name: 'site-motion-layer', content: motionSrc }))
  const body = root.appendChild(createMockNode('body'))

  const carousel = body.appendChild(createMockNode('div', { class: 'hero-media hero-carousel', 'data-carousel': 'true' }))
  const slide0 = carousel.appendChild(createMockNode('div', { class: 'carousel-slide is-active', 'data-slide-index': '0' }))
  const slide1 = carousel.appendChild(createMockNode('div', { class: 'carousel-slide', 'data-slide-index': '1' }))
  carousel.appendChild(createMockNode('button', { class: 'carousel-prev', type: 'button' }))
  const nextBtn = carousel.appendChild(createMockNode('button', { class: 'carousel-next', type: 'button' }))

  const marqueeSec = body.appendChild(
    createMockNode('section', {
      id: 'marquee-1',
      class: 'block-showcase showcase-logo-marquee motion-preset-marquee',
      'data-motion-preset': 'marquee',
    }),
  )
  const marqueeVp = marqueeSec.appendChild(createMockNode('div', { class: 'marquee-viewport', 'data-marquee-root': 'true' }))
  const marqueeControls = marqueeSec.appendChild(createMockNode('div', { class: 'marquee-controls' }))
  const toggleBtn = marqueeControls.appendChild(
    createMockNode('button', { type: 'button', class: 'btn btn-secondary marquee-toggle', 'data-marquee-toggle': 'true' }),
  )
  toggleBtn.textContent = 'Pause'

  const doc = {
    documentElement: { lang },
    readyState: 'complete',
    hidden: false,
    head,
    body,
    createElement: (tag: string) => createMockNode(tag),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    querySelector: (sel: string) => root.querySelector(sel),
    getElementById: () => null,
  }
  const win = {
    document: doc,
    addEventListener: () => {},
    matchMedia: (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce') ? reducedMotion : !reducedMotion,
      media: query,
    }),
  }

  return { doc, win, slide0, slide1, nextBtn, marqueeVp, toggleBtn }
}

describe('C7-MARQUEE-STATIC-CONTROL 减弱动效时跑马灯三语静态提示与零动效包验收', () => {
  it.each([
    { locale: 'en', htmlPath: 'index.html', expectedNote: 'Static display (reduced motion)' },
    { locale: 'zh-CN', htmlPath: 'zh-CN/index.html', expectedNote: '已按减弱动效偏好保持静止展示' },
    { locale: 'zh-TW', htmlPath: 'zh-TW/index.html', expectedNote: '已依減弱動效偏好保持靜止展示' },
  ])('$locale 减弱动效时：零动效包加载、隐藏无效英文开关、展示三语静态说明，并保留轮播手动切图', ({ locale, htmlPath, expectedNote }) => {
    const artifact = buildMarqueeAndCarouselSite()
    expect(artifact.interactiveScriptGzipBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
    expect(artifact.motionScriptGzipBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)

    const pageHtml = artifact.files[htmlPath]?.content ?? ''
    const entryJs = artifact.hashedInteractiveJsPath ? (artifact.files[artifact.hashedInteractiveJsPath]?.content ?? '') : ''
    expect(pageHtml.length).toBeGreaterThan(0)
    expect(entryJs.length).toBeGreaterThan(0)

    const { doc, win, slide0, slide1, nextBtn, marqueeVp, toggleBtn } = buildHarnessFromCompiledHtml(pageHtml, true)
    expect(doc.documentElement.lang).toBe(locale)

    vm.runInNewContext(entryJs, { window: win, document: doc, setTimeout })

    // 1. 严格零延迟动效脚本注入（C7-08）
    const injectedMotionScripts = doc.querySelectorAll('script[src]').filter((s) => (s.src || s.getAttribute('src') || '').includes('/assets/motion.'))
    expect(injectedMotionScripts).toHaveLength(0)

    // 2. 无效英文 Pause/Play 开关已隐藏、禁用且移出键盘焦点序
    expect(toggleBtn.hidden).toBe(true)
    expect(toggleBtn.disabled).toBe(true)
    expect(toggleBtn.getAttribute('aria-hidden')).toBe('true')
    expect(toggleBtn.getAttribute('tabindex')).toBe('-1')

    // 3. 跑马灯容器保持静止并呈现准确三语静态说明（含读屏 role="status"）
    expect(marqueeVp.getAttribute('data-marquee-paused')).toBe('true')
    const staticNote = doc.querySelector('[data-marquee-static-note="true"]')
    expect(staticNote).not.toBeNull()
    expect(staticNote?.getAttribute('role')).toBe('status')
    expect(staticNote?.getAttribute('aria-live')).toBe('polite')
    expect(staticNote?.textContent.trim()).toBe(expectedNote)

    // 4. 轮播手动下一张切图仍正常工作
    expect(slide0.classList.contains('is-active')).toBe(true)
    nextBtn.click()
    expect(slide1.classList.contains('is-active')).toBe(true)
  })
})
