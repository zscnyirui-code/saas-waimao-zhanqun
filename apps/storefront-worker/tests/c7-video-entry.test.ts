// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-VIDEO-ENTRY 独立验收测试（J2-03 TDD 先行锁定）：
// C1-05/07、C7-01 R1：按 sitespec/primitives.ts 与组件规范核验：
// 1. Hero 视频（media.kind === 'video'）独立使用时保留首屏海报与行动按钮，不预载播放器/第三方脚本，键盘 Enter 可触发对应 YouTube 嵌入；
// 2. Video 正文区块独立使用时保留懒加载海报，点击或键盘 Space 可触发对应 Vimeo 嵌入；
// 3. Hero 视频、Video 正文视频与 GlobalTrade factory-tour 同页并列时互不串扰，各自触发对应视频并保留工厂参观原有行动入口；
// 4. 无视频（Hero kind=image/none、Video video=null）时不造播放入口，保留静态海报且不注入多余交互脚本。

import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

interface DomNode {
  readonly tagName: string
  querySelectorAll(selector: string): ArrayLike<DomNode>
  getAttribute(name: string): string | null
  readonly textContent: string | null
  click(): void
  dispatchEvent(event: Event): boolean
}

declare const DOMParser: {
  new (): { parseFromString(html: string, type: 'text/html'): DomNode }
}

declare const KeyboardEvent: {
  new (type: string, eventInitDict?: { key?: string; bubbles?: boolean; cancelable?: boolean }): Event
}

function all(parent: DomNode, selector: string): DomNode[] {
  return Array.from(parent.querySelectorAll(selector))
}

function only(parent: DomNode, selector: string): DomNode {
  const matches = all(parent, selector)
  const first = matches[0]
  if (matches.length !== 1 || !first) {
    throw new Error(`Expected exactly 1 ${selector}, got ${matches.length}`)
  }
  return first
}

const TENANT_ID = 'c7010000-0000-4000-8000-000000000701'

const POSTER_IDS = {
  heroPosterId: 'c7010000-0000-4000-8000-00000000b001',
  bodyPosterId: 'c7010000-0000-4000-8000-00000000b002',
  tourPosterId: 'c7010000-0000-4000-8000-00000000b003',
} as const

function buildPosterAssets(demo: CompileInput): CompileInput['assets'] {
  const map = new Map(demo.assets)
  map.set(POSTER_IDS.heroPosterId, {
    id: POSTER_IDS.heroPosterId,
    publicPath: '/media/hero-smt-poster.a11111111111.webp',
    width: 1280,
    height: 720,
    altText: 'SMT production line overview',
    contentSha256: 'a'.repeat(64),
  })
  map.set(POSTER_IDS.bodyPosterId, {
    id: POSTER_IDS.bodyPosterId,
    publicPath: '/media/body-ip66-poster.b22222222222.webp',
    width: 960,
    height: 540,
    altText: 'IP66 spray chamber poster',
    contentSha256: 'b'.repeat(64),
  })
  map.set(POSTER_IDS.tourPosterId, {
    id: POSTER_IDS.tourPosterId,
    publicPath: '/media/tour-audit-poster.c33333333333.webp',
    width: 960,
    height: 540,
    altText: 'Factory audit poster',
    contentSha256: 'c'.repeat(64),
  })
  return map
}

function buildStaticSingleLocaleSite(demo: CompileInput, homeBlocks: readonly unknown[]): CompileInput['site'] {
  const privacyPage = demo.site.pages.find((p) => p.id === demo.site.settings.footer.legal.privacyPageId)
  const termsPage = demo.site.pages.find((p) => p.id === demo.site.settings.footer.legal.termsPageId)
  const demoContact = demo.site.pages.find((p) => p.type === 'CONTACT')
  const demoNotFound = demo.site.pages.find((p) => p.type === 'NOT_FOUND')
  if (!privacyPage || !termsPage || !demoContact || !demoNotFound) {
    throw new Error('Demo site missing mandatory pages')
  }

  // 用单语言（关闭 languageSwitcher、清空统计 ID）且仅放静态 InquiryBar 满足 C1-06 询盘入口，不放表单，
  // 从而严格检验 Hero 视频 / Video 区块自身能否独立触发 hasVideoTrigger，以及无视频时整站是否保持零交互脚本。
  const homePage: CompileInput['site']['pages'][number] = {
    id: 'c7010000-0000-4000-8000-000000000101',
    route: '/',
    type: 'HOME',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'Industrial Lighting Video Showcase' } },
          content: [
            ...homeBlocks,
            {
              type: 'InquiryBar',
              props: {
                id: 'home-inquiry-bar',
                _v: 1,
                text: 'Need custom photometric data or IES files?',
                buttonLabel: 'Contact Engineering',
                showWhatsapp: false,
              },
            },
          ],
        },
      },
    },
  }

  const contactPage: CompileInput['site']['pages'][number] = {
    ...demoContact,
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'Contact Engineering' } },
          content: [
            {
              type: 'InquiryBar',
              props: {
                id: 'contact-inquiry-bar',
                _v: 1,
                text: 'Need custom photometric data or IES files?',
                buttonLabel: 'Contact Engineering',
                showWhatsapp: false,
              },
            },
          ],
        },
      },
    },
  }

  const singleLocaleCopy = (page: CompileInput['site']['pages'][number]): CompileInput['site']['pages'][number] => {
    const docRecord = typeof page.document === 'object' && page.document !== null ? (page.document as { locales?: Record<string, unknown> }) : {}
    return {
      ...page,
      document: {
        schemaVersion: 1,
        locales: {
          en: docRecord.locales?.en ?? {
            root: { props: { title: 'Page' } },
            content: [],
          },
        },
      },
    }
  }

  return {
    settings: {
      ...demo.site.settings,
      locales: ['en'],
      defaultLocale: 'en',
      header: {
        ...demo.site.settings.header,
        nav: [
          { label: { en: 'Home' }, link: { kind: 'page', pageId: homePage.id } },
          { label: { en: 'Contact' }, link: { kind: 'page', pageId: contactPage.id } },
        ],
        languageSwitcher: false,
        inquiryButton: { enabled: false, label: { en: 'Get a Quote' } },
      },
      footer: {
        ...demo.site.settings.footer,
        columns: [
          {
            title: { en: 'Company' },
            links: [{ label: { en: 'Home' }, link: { kind: 'page', pageId: homePage.id } }],
          },
        ],
      },
      analytics: {},
    },
    pages: [homePage, contactPage, singleLocaleCopy(privacyPage), singleLocaleCopy(termsPage), singleLocaleCopy(demoNotFound)],
  }
}

async function publishAndLoadHome(
  homeBlocks: readonly unknown[],
  releaseId: string,
): Promise<{
  readonly html: string
  readonly doc: DomNode
  readonly scripts: readonly string[]
  readonly runInteractiveScripts: () => Promise<void>
}> {
  const runtime = createPlatformBackendRuntime()
  const host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, `video-${releaseId}`)
  const baseUrl = `https://${host}`
  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()

  const artifact = renderer.compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_ID,
    releaseId,
    baseUrl,
    trustLevel: 'T1',
    today: '2026-12-14',
    enableStorefrontChat: false,
    buyerPages: undefined,
    assets: buildPosterAssets(demo),
    site: buildStaticSingleLocaleSite(demo, homeBlocks),
  })

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_ID,
    releaseId,
    trustLevel: 'T1',
    servingState: 'NORMAL',
    files: artifact.files,
  })

  const worker = createStorefrontWorker({ runtime })
  const res = await worker.fetch(new Request(`${baseUrl}/`))
  expect(res.status).toBe(200)
  const html = await res.text()
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const scripts = all(doc, 'script[src]').map((el) => el.getAttribute('src') ?? '')

  const runInteractiveScripts = async (): Promise<void> => {
    for (const src of scripts) {
      expect(src.startsWith('/assets/')).toBe(true)
      const jsRes = await worker.fetch(new Request(`${baseUrl}${src}`))
      expect(jsRes.status).toBe(200)
      const jsCode = await jsRes.text()
      runInNewContext(
        jsCode,
        {
          document: doc,
          window: { document: doc },
          HTMLButtonElement: { prototype: {} },
        },
        { timeout: 1000 },
      )
    }
  }

  return { html, doc, scripts, runInteractiveScripts }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('C7-VIDEO-ENTRY 买家主视觉 Hero 视频与正文 Video 点击/键盘播放控件', () => {
  it('1. Hero 视频独立使用：保留首屏海报与行动按钮、零预载第三方播放器，单独产出交互脚本并支持键盘 Enter 触发对应 YouTube 视频', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network fetch')
    })
    vi.stubGlobal('fetch', externalFetch)

    const { heroPosterId } = POSTER_IDS

    const { html, doc, scripts, runInteractiveScripts } = await publishAndLoadHome(
      [
        {
          type: 'Hero',
          props: {
            id: 'hero-video-only',
            _v: 1,
            headline: 'Automated SMT & Photometric Lab',
            subheadline: 'Watch our 150W high-bay aging line in operation.',
            media: {
              kind: 'video',
              video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' },
              poster: { assetId: heroPosterId, alt: 'SMT production line overview' },
            },
            primaryAction: {
              label: 'Download Catalog',
              link: { kind: 'url', href: 'https://downloads.northlight.example.test/catalog.pdf' },
            },
            align: 'start',
          },
        },
      ],
      'rel-hero-only',
    )

    // 初始 HTML 不预载播放器，不引第三方脚本
    expect(html).not.toMatch(/<iframe\b|youtube\.com|youtube-nocookie\.com|vimeo\.com/i)
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toMatch(/^\/assets\/site\.[0-9a-f]{12}\.js$/)

    const heroSection = only(doc, '#hero-video-only')
    const posterImg = only(heroSection, 'img.hero-poster')
    expect(posterImg.getAttribute('alt')).toBe('SMT production line overview')
    expect(posterImg.getAttribute('fetchpriority')).toBe('high')
    expect(posterImg.getAttribute('loading')).toBeNull()

    const ctaLink = only(heroSection, '.hero-actions a')
    expect(ctaLink.textContent).toBe('Download Catalog')

    const triggerBtn = only(heroSection, '.video-placeholder button[data-video-trigger="true"]')
    expect(triggerBtn.tagName.toUpperCase()).toBe('BUTTON')
    expect(triggerBtn.getAttribute('type')).toBe('button')
    expect(triggerBtn.getAttribute('aria-label')).toContain('Automated SMT & Photometric Lab')

    await runInteractiveScripts()

    // 使用键盘 Enter 触发播放
    triggerBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    const iframe = only(heroSection, '.video-placeholder iframe')
    expect(iframe.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1')
    expect(iframe.getAttribute('title')).toContain('Automated SMT & Photometric Lab')
    expect(all(heroSection, 'button[data-video-trigger="true"]')).toHaveLength(0)
    expect(only(heroSection, '.hero-actions a').textContent).toBe('Download Catalog')
    expect(externalFetch).not.toHaveBeenCalled()
  })

  it('2. Video 正文区块独立使用：保留懒加载海报、零预载第三方播放器，支持点击触发对应 Vimeo 视频', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const { bodyPosterId } = POSTER_IDS

    const { html, doc, scripts, runInteractiveScripts } = await publishAndLoadHome(
      [
        {
          type: 'Video',
          props: {
            id: 'body-video-only',
            _v: 1,
            title: 'IP66 Waterproof Spray Testing',
            video: { provider: 'vimeo', videoId: '76979871' },
            poster: { assetId: bodyPosterId, alt: 'IP66 spray chamber poster' },
          },
        },
      ],
      'rel-video-only',
    )

    expect(html).not.toMatch(/<iframe\b|youtube\.com|youtube-nocookie\.com|vimeo\.com/i)
    expect(scripts).toHaveLength(1)

    const videoSection = only(doc, '#body-video-only')
    const posterImg = only(videoSection, 'img.video-poster')
    expect(posterImg.getAttribute('alt')).toBe('IP66 spray chamber poster')
    expect(posterImg.getAttribute('loading')).toBe('lazy')

    const triggerBtn = only(videoSection, '.video-placeholder button[data-video-trigger="true"]')
    expect(triggerBtn.getAttribute('type')).toBe('button')
    expect(triggerBtn.getAttribute('aria-label')).toContain('IP66 Waterproof Spray Testing')

    await runInteractiveScripts()
    triggerBtn.click()

    const iframe = only(videoSection, '.video-placeholder iframe')
    expect(iframe.getAttribute('src')).toBe('https://player.vimeo.com/video/76979871?autoplay=1')
    expect(iframe.getAttribute('title')).toContain('IP66 Waterproof Spray Testing')
    expect(all(videoSection, 'button[data-video-trigger="true"]')).toHaveLength(0)
  })

  it('3. Hero 视频、Video 正文视频与 GlobalTrade 工厂参观同页并列：互不串扰触发各自视频，并完整保留海报与工厂参观预约入口', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const { heroPosterId, bodyPosterId, tourPosterId } = POSTER_IDS

    const { html, doc, runInteractiveScripts } = await publishAndLoadHome(
      [
        {
          type: 'Hero',
          props: {
            id: 'coexist-hero',
            _v: 1,
            headline: 'Die-Casting Foundry Walkthrough',
            media: {
              kind: 'video',
              video: { provider: 'youtube', videoId: 'A1b2C3d4E5f' },
              poster: { assetId: heroPosterId, alt: 'Foundry hero poster' },
            },
            align: 'start',
          },
        },
        {
          type: 'Video',
          props: {
            id: 'coexist-body-video',
            _v: 1,
            title: 'Goniophotometer Darkroom Calibration',
            video: { provider: 'vimeo', videoId: '123456789' },
            poster: { assetId: bodyPosterId, alt: 'Darkroom calibration poster' },
          },
        },
        {
          type: 'GlobalTrade',
          props: {
            id: 'coexist-factory-tour',
            _v: 1,
            _variant: 'factory-tour',
            title: 'Live Video Factory Audit',
            regions: [],
            checkpoints: [],
            configOptions: [],
            certificates: [],
            video: { provider: 'youtube', videoId: 'Z9y8X7w6V5u' },
            videoPoster: { assetId: tourPosterId, alt: 'Factory audit poster' },
            action: {
              label: 'Book Live Audit',
              link: { kind: 'url', href: 'https://calendly.northlight.example.test/audit' },
            },
          },
        },
      ],
      'rel-coexist',
    )

    expect(html).not.toMatch(/<iframe\b|youtube\.com|youtube-nocookie\.com|vimeo\.com/i)

    const heroSec = only(doc, '#coexist-hero')
    const bodySec = only(doc, '#coexist-body-video')
    const tourSec = only(doc, '#coexist-factory-tour')

    const heroBtn = only(heroSec, 'button[data-video-trigger="true"]')
    const bodyBtn = only(bodySec, 'button[data-video-trigger="true"]')
    const tourBtn = only(tourSec, 'button[data-video-trigger="true"]')

    // 三个播放控件的无障碍名称必须可区分
    const ariaLabels = new Set([heroBtn.getAttribute('aria-label'), bodyBtn.getAttribute('aria-label'), tourBtn.getAttribute('aria-label')])
    expect(ariaLabels.size).toBe(3)

    await runInteractiveScripts()

    // 第一步：键盘空格键触发中间正文 Video，Hero 与 FactoryTour 不受影响
    bodyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    bodyBtn.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }))

    expect(only(bodySec, 'iframe').getAttribute('src')).toBe('https://player.vimeo.com/video/123456789?autoplay=1')
    expect(all(heroSec, 'iframe')).toHaveLength(0)
    expect(only(heroSec, 'img.hero-poster').getAttribute('alt')).toBe('Foundry hero poster')
    expect(all(tourSec, 'iframe')).toHaveLength(0)
    expect(only(tourSec, 'img.video-poster').getAttribute('alt')).toBe('Factory audit poster')

    // 第二步：点击触发 Hero 视频，FactoryTour 仍保留海报与未触发按钮
    heroBtn.click()
    expect(only(heroSec, 'iframe').getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/A1b2C3d4E5f?autoplay=1')
    expect(all(tourSec, 'iframe')).toHaveLength(0)

    // 第三步：点击触发 FactoryTour 视频，原有预约行动链接仍完好保留
    tourBtn.click()
    expect(only(tourSec, 'iframe').getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/Z9y8X7w6V5u?autoplay=1')
    const tourActionLink = only(tourSec, '.factory-tour-wrap > a')
    expect(tourActionLink.textContent).toBe('Book Live Audit')
    expect(tourActionLink.getAttribute('href')).toBe('https://calendly.northlight.example.test/audit')
  })

  it('4. 无视频不造入口：Hero 非视频与 Video(video: null) 均不生成播放按钮、不注入多余交互脚本，且保留已配置静态海报', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const { heroPosterId, bodyPosterId } = POSTER_IDS

    const { doc, scripts } = await publishAndLoadHome(
      [
        {
          type: 'Hero',
          props: {
            id: 'hero-static-image',
            _v: 1,
            headline: 'Precision Optical Reflectors',
            media: {
              kind: 'image',
              image: { assetId: heroPosterId, alt: 'Optical reflector hero image' },
            },
            align: 'start',
          },
        },
        {
          type: 'Video',
          props: {
            id: 'video-null-with-poster',
            _v: 1,
            title: 'Upcoming Line Overview',
            video: null,
            poster: { assetId: bodyPosterId, alt: 'Upcoming overview poster' },
          },
        },
        {
          type: 'Video',
          props: {
            id: 'video-null-empty',
            _v: 1,
            title: 'Placeholder Section',
            video: null,
          },
        },
      ],
      'rel-no-video',
    )

    expect(all(doc, '[data-video-trigger]')).toHaveLength(0)
    expect(all(doc, 'iframe')).toHaveLength(0)
    expect(scripts).toHaveLength(0)

    expect(only(doc, '#hero-static-image img.hero-img').getAttribute('alt')).toBe('Optical reflector hero image')
    expect(only(doc, '#video-null-with-poster img.video-poster').getAttribute('alt')).toBe('Upcoming overview poster')
    expect(all(doc, '#video-null-with-poster [data-video-id]')).toHaveLength(0)
    expect(all(doc, '#video-null-empty [data-video-id]')).toHaveLength(0)
  })
})
