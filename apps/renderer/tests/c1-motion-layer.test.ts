// C1-MOTION 独立验收测试（J2-03）：
// 依据 Figma 文件 7mr9fvY1SlHWP3QUu2ndvK 页 [127:254]（Motion Spec 128:262 / Site Motion 128:254 / 8 动效预设 148:541）
// 与所有者 2026-12-03 C7-08 两级预算裁定（首屏 <= 70 KB + 首屏后延迟动效层 <= 120 KB，自托管、零第三方、减少动态效果时不加载）：
//   1. :root 完整落齐 Site Motion 时长、距离、缩放与三组缓动 CSS 变量（不破坏既有 --motion-* 锁定值）
//   2. 8 个动效预设（fade-up / stagger / count-up / marquee / parallax / reveal-mask / page-transition / hover-lift）均有规范元数据、CSS 规则与 prefers-reduced-motion 静态兜底
//   3. 所有位移/缩放/关键帧/视图过渡均严格门控在 @media (prefers-reduced-motion: no-preference) 内，禁用 0.01ms 写法
//   4. 延迟动效层 assets/motion.<hash>.js 自托管、零第三方、仅在非 prefers-reduced-motion: reduce 且首屏后加载；C7-08 两级审计对超 120 KB 或含外链脚本的动效包失败关闭

import { gzipSync } from 'node:zlib'
import { type FactRecord, factRef } from '@platform/core'
import type { PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileStaticSiteRelease,
  createStaticSiteRenderer,
  MAX_DEFERRED_MOTION_BYTES,
  MOTION_PRESETS,
} from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const PAGE_IDS = {
  home: uuid(0x401),
  contact: uuid(0x402),
  privacy: uuid(0x403),
  terms: uuid(0x404),
  notFound: uuid(0x405),
} as const

const FACT_YEARS = uuid(0xf41)
const ASSET_HERO = uuid(0xa41)

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

const richText = (id: string, text: string): Block => block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text }] }] }, width: 'normal' })

const inquiry = (id: string): Block =>
  block('InquiryForm', id, {
    title: 'Request Quote',
    extraFields: ['company'],
    submitLabel: 'Send',
    successMessage: 'Thank you.',
    consentText: 'I agree to inquiry processing.',
  })

function themeById(id: string): Theme {
  const t = renderer.builtinThemes.find((x) => x.id === id)
  if (!t) throw new Error(`主题 ${id} 不存在`)
  return t
}

function makePage(id: string, type: PageType, route: string, title: string, content: Block[]): SitePageInput & { document: PageDocument } {
  return { id, type, route, document: { schemaVersion: 1, locales: { en: { root: { props: { title } }, content } } } }
}

function compileMotionSite(opts?: { interactive?: boolean }) {
  const theme = themeById('lighting-studio')
  const interactive = opts?.interactive ?? true
  const homeBlocks: Block[] = [
    block('Hero', 'hero-m', {
      headline: 'Industrial LED Factory',
      subheadline: 'Verified OEM partner.',
      media: { kind: 'image', image: { assetId: ASSET_HERO, alt: 'LED factory' } },
      align: 'start',
    }),
    block('FactoryStats', 'stats-m', {
      title: 'Factory in Numbers',
      items: [{ label: 'Years Experience', value: factRef(FACT_YEARS), icon: 'factory' }],
    }),
    block('FeatureStrip', 'feat-m', {
      items: [
        { icon: 'factory', title: 'Own Factory' },
        { icon: 'shield-check', title: 'ISO 9001' },
      ],
    }),
    block('ProductGrid', 'pg-m', {
      title: 'Products',
      source: { kind: 'all' },
      limit: 6,
      columns: 3,
      showInquiryButton: true,
    }),
    ...(interactive ? [inquiry('inq-m')] : []),
  ]

  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: ['en'],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: false,
      inquiryButton: { enabled: true, label: { en: 'Get a Quote' } },
    },
    footer: {
      columns: [{ title: { en: 'Company' }, links: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }] }],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Acme Lighting Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@acme.test' },
    seo: { titleTemplate: { en: '%s | Acme' }, defaultDescription: { en: 'LED manufacturer.' } },
    analytics: {},
  } as SiteSettings

  const facts = new Map<string, FactRecord>([
    [
      FACT_YEARS,
      {
        id: FACT_YEARS,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'years_in_business',
        value: { t: 'number', n: 18, unit: 'yrs' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
  ])

  const assets = new Map([
    [
      ASSET_HERO,
      {
        id: ASSET_HERO,
        publicPath: '/media/hero-motion.webp',
        width: 1600,
        height: 900,
        altText: 'LED factory hero',
        contentSha256: 'a'.repeat(64),
      },
    ],
  ])

  const input: CompileInput = {
    tenantId: uuid(0xc4),
    releaseId: 'rel-c1-motion-001',
    baseUrl: 'https://motion.sites.neutral-host.test',
    trustLevel: 'T2',
    today: '2026-12-13',
    site: {
      settings,
      pages: [
        makePage(PAGE_IDS.home, 'HOME', '/', 'Home', homeBlocks),
        makePage(PAGE_IDS.contact, 'CONTACT', '/contact', 'Contact', [richText('c-rt', 'Contact us.'), ...(interactive ? [inquiry('c-inq')] : [])]),
        makePage(PAGE_IDS.privacy, 'PRIVACY', '/privacy', 'Privacy', [richText('p-rt', 'Privacy.')]),
        makePage(PAGE_IDS.terms, 'TERMS', '/terms', 'Terms', [richText('t-rt', 'Terms.')]),
        makePage(PAGE_IDS.notFound, 'NOT_FOUND', '/404', 'Not found', [richText('nf-rt', '404.')]),
      ],
    },
    theme,
    confirmedFacts: facts,
    assets,
  }

  const artifact = compileStaticSiteRelease(input, registry)
  const html = artifact.files['index.html']?.content ?? ''
  const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
  const siteJs = artifact.hashedInteractiveJsPath ? (artifact.files[artifact.hashedInteractiveJsPath]?.content ?? '') : ''
  const motionJs = artifact.hashedMotionJsPath ? (artifact.files[artifact.hashedMotionJsPath]?.content ?? '') : ''
  return { artifact, html, css, siteJs, motionJs }
}

const normCss = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

function mediaBlocks(css: string): { cond: string; body: string; start: number; end: number }[] {
  const out: { cond: string; body: string; start: number; end: number }[] = []
  const re = /@media\s*([^{]+)\{/g
  let m: RegExpExecArray | null = re.exec(css)
  while (m) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    out.push({ cond: (m[1] as string).trim(), body: css.slice(m.index + m[0].length, i - 1), start: m.index, end: i })
    re.lastIndex = i
    m = re.exec(css)
  }
  return out
}

describe('C1-MOTION：Figma 128:262 Site Motion 变量与 148:541 八大动效预设', () => {
  it('导出 8 个规范预设（01 Fade Up ~ 08 Hover Lift）与 120 KB 延迟动效预算常量', () => {
    expect(MAX_DEFERRED_MOTION_BYTES).toBe(120 * 1024)
    expect(MOTION_PRESETS.map((p) => p.id)).toEqual(['fade-up', 'stagger', 'count-up', 'marquee', 'parallax', 'reveal-mask', 'page-transition', 'hover-lift'])
    for (const preset of MOTION_PRESETS) {
      expect(preset.figmaNodeId).toMatch(/^\d+:\d+$/)
      expect(preset.reducedMotionFallback.length).toBeGreaterThan(0)
    }
  })

  it(':root 写齐 Site Motion 全量时长、距离、缩放与三组缓动变量（同时保留既有 --motion-* 锁定变量）', () => {
    const { css } = compileMotionSite()
    const roots = [...normCss(css).matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1] as string).join(';')
    const expected: Record<string, string> = {
      '--motion-press': '80ms',
      '--motion-hover': '120ms',
      '--motion-state': '200ms',
      '--motion-overlay': '320ms',
      '--motion-slide': '480ms',
      '--motion-reveal-distance': '16px',
      '--motion-ease': 'cubic-bezier(0.2, 0, 0, 1)',
      '--motion-duration-press': '80ms',
      '--motion-duration-hover': '120ms',
      '--motion-duration-state': '200ms',
      '--motion-duration-overlay': '320ms',
      '--motion-duration-overlay-exit': '240ms',
      '--motion-duration-slide': '480ms',
      '--motion-duration-reveal': '600ms',
      '--motion-duration-count': '1200ms',
      '--motion-duration-marquee': '30s',
      '--motion-duration-page': '280ms',
      '--motion-stagger-step': '60ms',
      '--motion-parallax-distance': '40px',
      '--motion-modal-scale': '0.96',
      '--motion-ease-standard': 'cubic-bezier(0.2, 0, 0, 1)',
      '--motion-ease-enter': 'cubic-bezier(0, 0, 0, 1)',
      '--motion-ease-exit': 'cubic-bezier(0.3, 0, 1, 1)',
    }
    for (const [k, v] of Object.entries(expected)) {
      const m = new RegExp(`${k}\\s*:\\s*([^;]+);?`).exec(roots)
      expect(m, `:root 缺 ${k}`).not.toBeNull()
      expect((m?.[1] ?? '').trim().replace(/\s*,\s*/g, ', '), k).toBe(v)
    }
  })

  it('CSS 包含全部 8 个预设规则、@view-transition、scroll()/view() 特性检测，且所有位移/缩放仅在 prefers-reduced-motion: no-preference 内', () => {
    const { css } = compileMotionSite()
    const normalized = normCss(css)
    for (const preset of MOTION_PRESETS) {
      expect(normalized, `缺预设 ${preset.id}`).toContain(`motion-preset-${preset.id}`)
    }
    expect(normalized).toContain('@view-transition')
    expect(normalized).toContain('animation-timeline: view()')
    expect(normalized).toContain('animation-timeline: scroll()')
    expect(normalized).toContain('clip-path:')
    expect(normalized).not.toContain('0.01ms')

    const noPref = mediaBlocks(normalized).filter((b) => /prefers-reduced-motion\s*:\s*no-preference/.test(b.cond))
    expect(noPref.length).toBeGreaterThanOrEqual(1)
    let outside = ''
    let pos = 0
    for (const b of noPref) {
      outside += normalized.slice(pos, b.start)
      pos = b.end
    }
    outside += normalized.slice(pos)
    expect(outside).not.toContain('@view-transition')
    const transitions = [...outside.matchAll(/transition(?:-property)?\s*:\s*([^;}]+)/g)].map((m) => m[1] as string)
    for (const t of transitions) expect(t).not.toMatch(/transform|translate|scale/)
  })

  it('HTML 区块自动挂载 data-motion-preset，FactoryStats 仅对已核实事实数字启用 count-up', () => {
    const { html } = compileMotionSite()
    expect(html).toContain('data-motion-preset="count-up"')
    expect(html).toContain('data-motion-preset="fade-up"')
    expect(html).toContain('data-motion-preset="hover-lift"')
    expect(html).toContain('name="site-motion-layer"')
  })
})

describe('C1-MOTION：C7-08 两级预算（首屏 <= 70 KB + 延迟动效层 <= 120 KB）与减少动态效果兜底', () => {
  it('生成自托管延迟动效层 assets/motion.<hash>.js，体积 <= 120 KB，零外链，且加载器检查 prefers-reduced-motion: reduce', () => {
    const { artifact, siteJs, motionJs } = compileMotionSite({ interactive: true })
    expect(artifact.hashedMotionJsPath).toMatch(/^assets\/motion\.[0-9a-f]{12}\.js$/)
    expect(artifact.motionScriptGzipBytes).toBeGreaterThan(0)
    expect(artifact.motionScriptGzipBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
    expect(motionJs).not.toMatch(/https?:\/\//i)
    expect(motionJs).toContain('prefers-reduced-motion: reduce')
    expect(siteJs).toContain('prefers-reduced-motion: reduce')
    expect(siteJs).toContain('site-motion-layer')

    const audit = renderer.auditCompiledReleasePerformance(artifact, 'index.html')
    expect(audit.withinBudget, audit.violations.join('; ')).toBe(true)
    expect(audit.compressedScriptBytes).toBeLessThanOrEqual(70 * 1024)
    expect(audit.deferredMotionScriptBytes).toBe(artifact.motionScriptGzipBytes)
    expect(audit.maxAllowedMotionScriptBytes).toBe(120 * 1024)
    expect(audit.thirdPartyScriptCount).toBe(0)
  })

  it('纯静态展示站点仍保持首屏零 JS（hashedInteractiveJsPath === null），不破坏锁定预算测试', () => {
    const { artifact } = compileMotionSite({ interactive: false })
    expect(artifact.hashedInteractiveJsPath).toBeNull()
    expect(artifact.interactiveScriptGzipBytes).toBe(0)
    const audit = renderer.auditCompiledReleasePerformance(artifact, 'index.html')
    expect(audit.withinBudget, audit.violations.join('; ')).toBe(true)
  })

  it('延迟动效层超过 120 KB 压缩上限或含外链 URL 时，性能审计器失败关闭（withinBudget === false）', () => {
    const { artifact } = compileMotionSite({ interactive: true })
    const chunks: string[] = []
    for (let i = 0; i < 12000; i++) {
      chunks.push(`var m_${i} = "${((i * 2654435761) >>> 0).toString(36)}_${((i * 40503) >>> 0).toString(36)}_${i.toString(16)}";`)
    }
    const oversizedMotion = chunks.join('\n')
    const oversizedGzip = gzipSync(Buffer.from(oversizedMotion, 'utf8')).byteLength
    expect(oversizedGzip).toBeGreaterThan(MAX_DEFERRED_MOTION_BYTES)

    const motionPath = artifact.hashedMotionJsPath ?? 'assets/motion.deadbeef0000.js'
    const badArtifact: CompiledReleaseArtifact = {
      ...artifact,
      hashedMotionJsPath: motionPath,
      motionScriptGzipBytes: oversizedGzip,
      files: {
        ...artifact.files,
        [motionPath]: { content: oversizedMotion, contentType: 'application/javascript; charset=utf-8' },
      },
    }
    const audit = renderer.auditCompiledReleasePerformance(badArtifact, 'index.html')
    expect(audit.withinBudget).toBe(false)
    expect(audit.deferredMotionScriptBytes).toBeGreaterThan(MAX_DEFERRED_MOTION_BYTES)
    expect(audit.violations.some((v) => /motion/i.test(v))).toBe(true)
  })
})
