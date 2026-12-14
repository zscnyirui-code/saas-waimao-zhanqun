// @vitest-environment happy-dom
/// <reference lib="dom" />
// C7-08 (C7-MARQUEE-STATIC-CONTROL):
// 独立锁定真实首屏编译产物（compileStaticSiteRelease 生成的 HTML 与首屏 site.<hash>.js）：
// 1. prefers-reduced-motion: reduce 时保持静止且零延迟动效包加载；
// 2. 隐藏原本无效的英文 Pause/Play 开关（不可点击、不可键盘聚焦），并提供准确三语（en / zh-CN / zh-TW）静态状态说明；
// 3. 保留轮播手动上下张切图、普通动效模式下三语暂停/恢复与 70 KB / 120 KB 两级体积预算。

import { coreRegistry, DEFAULT_THEME, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compileStaticSiteRelease, MAX_DEFERRED_MOTION_BYTES, MAX_FIRST_PAINT_JS_BYTES } from '../src/index.ts'
import type { RenderAssetMeta } from '../src/types.ts'

function stubReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce') ? reduced : !reduced,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

function buildMarqueeAndCarouselSite() {
  const settings: SiteSettings = {
    locales: ['en', 'zh-CN', 'zh-TW'],
    defaultLocale: 'en',
    header: {
      logo: { assetId: 'asset-logo', alt: 'Acme Industrial' },
      nav: [{ label: { en: 'Home', 'zh-CN': '首页', 'zh-TW': '首頁' }, link: { kind: 'page', pageId: 'home' } }],
      languageSwitcher: true,
      inquiryButton: { enabled: false, label: { en: 'Quote' } },
    },
    footer: {
      columns: [],
      social: [],
      legal: { privacyPageId: 'privacy', termsPageId: 'terms' },
      copyright: { en: '© Acme Industrial' },
      aiNotice: false,
    },
    contact: { email: 'sales@acme.example.test' },
    seo: {
      titleTemplate: { en: '%s | Acme', 'zh-CN': '%s | 艾克美', 'zh-TW': '%s | 艾克美' },
      defaultDescription: { en: 'Industrial lighting', 'zh-CN': '工业照明', 'zh-TW': '工業照明' },
    },
    analytics: {},
    theme: { themeId: DEFAULT_THEME.id, overrides: {} },
  }

  const makePageContent = (headline: string, marqueeTitle: string) => ({
    root: { props: { title: headline } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-1',
          headline,
          media: {
            kind: 'carousel',
            images: [
              { assetId: 'asset-slide-1', alt: 'Slide 1' },
              { assetId: 'asset-slide-2', alt: 'Slide 2' },
            ],
          },
        },
      },
      {
        type: 'Showcase',
        props: {
          id: 'marquee-1',
          _variant: 'logo-marquee',
          title: marqueeTitle,
          items: [
            { title: 'Partner Alpha', image: { assetId: 'asset-logo', alt: 'Alpha' } },
            { title: 'Partner Beta', image: { assetId: 'asset-logo', alt: 'Beta' } },
          ],
        },
      },
    ],
  })

  const pages: SitePageInput[] = [
    {
      id: 'home',
      route: '/',
      type: 'HOME',
      document: {
        locales: {
          en: makePageContent('Acme Lighting', 'Trusted Partners'),
          'zh-CN': makePageContent('艾克美照明', '合作伙伴'),
          'zh-TW': makePageContent('艾克美照明', '合作夥伴'),
        },
      },
    },
    {
      id: 'privacy',
      route: '/privacy',
      type: 'LEGAL',
      document: {
        locales: {
          en: { root: { props: { title: 'Privacy' } }, content: [] },
          'zh-CN': { root: { props: { title: '隐私政策' } }, content: [] },
          'zh-TW': { root: { props: { title: '隱私權政策' } }, content: [] },
        },
      },
    },
    {
      id: 'terms',
      route: '/terms',
      type: 'LEGAL',
      document: {
        locales: {
          en: { root: { props: { title: 'Terms' } }, content: [] },
          'zh-CN': { root: { props: { title: '使用条款' } }, content: [] },
          'zh-TW': { root: { props: { title: '使用條款' } }, content: [] },
        },
      },
    },
  ]

  const assets = new Map<string, RenderAssetMeta>([
    ['asset-logo', { assetId: 'asset-logo', publicPath: '/media/logo.webp', width: 200, height: 80, altText: 'Acme' }],
    ['asset-slide-1', { assetId: 'asset-slide-1', publicPath: '/media/slide-1.webp', width: 1200, height: 600, altText: 'Slide 1' }],
    ['asset-slide-2', { assetId: 'asset-slide-2', publicPath: '/media/slide-2.webp', width: 1200, height: 600, altText: 'Slide 2' }],
  ])

  return compileStaticSiteRelease(
    {
      tenantId: 'tenant-c7-marquee-static',
      releaseId: 'rel-c7-marquee-1',
      baseUrl: 'https://acme.sites.neutral-host.test',
      trustLevel: 'T1',
      today: '2026-12-14',
      site: { settings, pages },
      theme: DEFAULT_THEME,
      confirmedFacts: new Map(),
      assets,
    },
    coreRegistry,
  )
}

describe('C7-MARQUEE-STATIC-CONTROL 减弱动效时跑马灯三语静态提示与零动效包验收', () => {
  beforeEach(() => {
    document.documentElement.innerHTML = '<head></head><body></body>'
    document.documentElement.lang = 'en'
  })

  afterEach(() => {
    document.documentElement.innerHTML = '<head></head><body></body>'
  })

  it.each([
    { locale: 'en', htmlPath: 'index.html', expectedNote: 'Static display (reduced motion)' },
    { locale: 'zh-CN', htmlPath: 'zh-CN/index.html', expectedNote: '已按减弱动效偏好保持静止展示' },
    { locale: 'zh-TW', htmlPath: 'zh-TW/index.html', expectedNote: '已依減弱動效偏好保持靜止展示' },
  ])('$locale 减弱动效时：零动效包加载、隐藏无效英文开关、展示三语静态说明，并保留轮播手动切图', ({ locale, htmlPath, expectedNote }) => {
    const artifact = buildMarqueeAndCarouselSite()
    expect(artifact.interactiveScriptGzipBytes).toBeLessThanOrEqual(MAX_FIRST_PAINT_JS_BYTES)
    expect(artifact.motionScriptGzipBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)

    const pageHtml = artifact.files[htmlPath]?.content
    const entryJs = artifact.hashedInteractiveJsPath ? artifact.files[artifact.hashedInteractiveJsPath]?.content : undefined
    expect(pageHtml).toBeTruthy()
    expect(entryJs).toBeTruthy()

    document.open()
    document.write(pageHtml as string)
    document.close()
    expect(document.documentElement.lang).toBe(locale)

    stubReducedMotion(true)
    new Function(entryJs as string)()

    // 1. 严格零延迟动效脚本注入（C7-08）
    const injectedMotionScripts = Array.from(document.querySelectorAll('script[src]')).filter((s) => (s.getAttribute('src') ?? '').includes('/assets/motion.'))
    expect(injectedMotionScripts).toHaveLength(0)

    // 2. 无效英文 Pause/Play 开关已隐藏、禁用且移出键盘焦点序
    const toggleBtn = document.querySelector<HTMLButtonElement>('[data-marquee-toggle]')
    expect(toggleBtn).not.toBeNull()
    expect(toggleBtn?.hidden).toBe(true)
    expect(toggleBtn?.disabled).toBe(true)
    expect(toggleBtn?.getAttribute('aria-hidden')).toBe('true')
    expect(toggleBtn?.getAttribute('tabindex')).toBe('-1')

    // 3. 跑马灯容器保持静止并呈现准确三语静态说明（含读屏 role="status"）
    const marqueeVp = document.querySelector<HTMLElement>('[data-marquee-root]')
    expect(marqueeVp?.getAttribute('data-marquee-paused')).toBe('true')
    const staticNote = document.querySelector<HTMLElement>('[data-marquee-static-note="true"]')
    expect(staticNote).not.toBeNull()
    expect(staticNote?.getAttribute('role')).toBe('status')
    expect(staticNote?.getAttribute('aria-live')).toBe('polite')
    expect(staticNote?.textContent?.trim()).toBe(expectedNote)

    // 4. 轮播手动下一张切图仍正常工作
    const slides = document.querySelectorAll('.carousel-slide')
    expect(slides[0]?.classList.contains('is-active')).toBe(true)
    document.querySelector<HTMLButtonElement>('.carousel-next')?.click()
    expect(slides[1]?.classList.contains('is-active')).toBe(true)
  })
})
