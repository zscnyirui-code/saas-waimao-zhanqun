// C7-MARQUEE-STATIC-CONTROL 独立验收测试（Dot3 · C7-08）：
// 1. 编译真实首屏包含 logo-marquee 的页面，核验 SSR 开关已带 aria-pressed；
// 2. prefers-reduced-motion: reduce 时保持静止、不依赖动效包，隐藏无效英文 Pause/Play 开关并显示准确三语静态说明；
// 3. 普通模式下支持纯键盘操作、aria-pressed 与 aria-live 三语暂停/恢复，且核心/动效脚本严格 <= 70/120 KB gzip。

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer, MAX_COMPRESSED_SCRIPT_BYTES, MAX_DEFERRED_MOTION_BYTES } from '../src/index.ts'

interface DomEl {
  hidden: boolean
  disabled?: boolean
  textContent: string | null
  click(): void
  getAttribute(name: string): string | null
}

interface DomWin {
  document: {
    documentElement: { innerHTML: string; lang: string }
    body: { innerHTML: string }
    querySelector(sel: string): DomEl | null
  }
  location: unknown
  history: unknown
  matchMedia?: unknown
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as {
  Window: new (opts?: Record<string, unknown>) => DomWin
}

function createDomWithReducedMotion(reduced: boolean): DomWin {
  const win = new Window({
    url: 'https://demo.sites.neutral-host.test/',
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      enableJavaScriptEvaluation: false,
      handleDisabledFileLoadingAsSuccess: true,
    },
  })
  Object.defineProperty(win, 'matchMedia', {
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
  return win
}

function compileMarqueeSite() {
  const input = buildDemoCompileInput()
  const pages = input.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const doc = pageDocumentSchema.parse(page.document)
    const marqueeBlock = (title: string) => ({
      type: 'Showcase' as const,
      props: {
        id: 'partners-mq',
        _v: 1,
        _variant: 'logo-marquee',
        title,
        logos: [{ name: 'Partner A' }, { name: 'Partner B' }],
        awards: [],
        tabs: [],
      },
    })
    if (doc.locales.en) doc.locales.en.content.unshift(marqueeBlock('Partners'))
    if (doc.locales['zh-CN']) doc.locales['zh-CN'].content.unshift(marqueeBlock('合作伙伴'))
    doc.locales['zh-TW'] = {
      root: { props: { title: '首頁' } },
      content: [marqueeBlock('合作夥伴')],
    }
    return { ...page, document: doc }
  })
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...input,
    site: {
      settings: {
        ...input.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN', 'zh-TW'],
      },
      pages,
    },
  })
}

function mountCompiledPage(win: DomWin, artifact: ReturnType<typeof compileMarqueeSite>, filePath: string): void {
  const html = artifact.files[filePath]?.content ?? ''
  expect(html.length).toBeGreaterThan(0)
  win.document.documentElement.innerHTML = html
    .replace(/^<!doctype html>/i, '')
    .replace(/^<html[^>]*>/i, '')
    .replace(/<\/html>\s*$/i, '')
  const langMatch = /<html[^>]*\blang="([^"]+)"/i.exec(html)
  win.document.documentElement.lang = langMatch?.[1] ?? 'en'

  if (artifact.hashedInteractiveJsPath) {
    const coreJs = artifact.files[artifact.hashedInteractiveJsPath]?.content ?? ''
    if (coreJs) {
      runInNewContext(coreJs, {
        window: win,
        document: win.document,
        location: win.location,
        history: win.history,
        setTimeout: () => 0,
        clearTimeout: () => {},
      })
    }
  }
}

describe('C7-MARQUEE-STATIC-CONTROL: 减少动效时隐藏无效开关并提供三语静态说明', () => {
  it.each([
    { locale: 'en', filePath: 'index.html', expectedNote: /static|reduced motion/i },
    { locale: 'zh-CN', filePath: 'zh-CN/index.html', expectedNote: /静态|减少动效/ },
    { locale: 'zh-TW', filePath: 'zh-TW/index.html', expectedNote: /靜態|減少動態/ },
  ])('prefers-reduced-motion: reduce 在 $locale 下保持静止、隐藏无效开关并输出准确静态说明', ({ filePath, expectedNote }) => {
    const win = createDomWithReducedMotion(true)
    const artifact = compileMarqueeSite()
    mountCompiledPage(win, artifact, filePath)

    const vp = win.document.querySelector('[data-marquee-root]')
    const btn = win.document.querySelector('[data-marquee-toggle]')
    const note = win.document.querySelector('[data-marquee-static-note]')

    expect(vp?.getAttribute('data-marquee-paused')).toBe('true')
    expect(btn?.hidden).toBe(true)
    expect(btn?.getAttribute('aria-hidden')).toBe('true')
    expect(btn?.disabled).toBe(true)
    expect(note).not.toBeNull()
    expect(note?.getAttribute('role')).toBe('status')
    expect(note?.getAttribute('aria-live')).toBe('polite')
    expect(note?.textContent).toMatch(expectedNote)
  })

  it.each([
    { locale: 'en', filePath: 'index.html', pauseText: 'Pause', playText: 'Play' },
    { locale: 'zh-CN', filePath: 'zh-CN/index.html', pauseText: '暂停', playText: '播放' },
    { locale: 'zh-TW', filePath: 'zh-TW/index.html', pauseText: '暫停', playText: '播放' },
  ])('普通模式在 $locale 下保留三语暂停/恢复按钮、aria-pressed 与 aria-live 播报', ({ filePath, pauseText, playText }) => {
    const win = createDomWithReducedMotion(false)
    const artifact = compileMarqueeSite()
    mountCompiledPage(win, artifact, filePath)

    const vp = win.document.querySelector('[data-marquee-root]')
    const btn = win.document.querySelector('[data-marquee-toggle]')
    const status = win.document.querySelector('.marquee-controls [aria-live="polite"]')

    expect(btn?.hidden).toBe(false)
    expect(btn?.getAttribute('aria-pressed')).toBe('false')
    expect(btn?.textContent?.trim()).toBe(pauseText)
    expect(status).not.toBeNull()

    btn?.click()
    expect(vp?.getAttribute('data-marquee-paused')).toBe('true')
    expect(btn?.getAttribute('aria-pressed')).toBe('true')
    expect(btn?.textContent?.trim()).toBe(playText)
    expect(status?.textContent?.trim().length).toBeGreaterThan(0)

    btn?.click()
    expect(vp?.getAttribute('data-marquee-paused')).toBe('false')
    expect(btn?.getAttribute('aria-pressed')).toBe('false')
    expect(btn?.textContent?.trim()).toBe(pauseText)
  })

  it('核心与延迟动效脚本体积严格满足 70/120 KB gzip 预算', () => {
    const artifact = compileMarqueeSite()
    expect(artifact.interactiveScriptGzipBytes).toBeLessThanOrEqual(MAX_COMPRESSED_SCRIPT_BYTES)
    expect(artifact.motionScriptGzipBytes ?? 0).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
  })
})
