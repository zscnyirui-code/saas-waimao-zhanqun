// @vitest-environment happy-dom
// The words of the preview: readable on every theme, also the dark ones and a merchant's own colors; in the language of the
// page inside it and of the console around it. Pages from the real renderer; the contrast is computed, not looked at.
import { createRequire } from 'node:module'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { renderInquiryBasketPage } from '@platform/renderer/buyer-pages-templates'
import { listBuyerThemePresets } from '@platform/renderer/buyer-site-themes'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { ThemeOverrides } from '@platform/sitespec'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { PreviewFrame, previewCopy } from '@/app/editor/preview-frame'
import en from '@/app/editor/preview-messages/en.json'
import zhCN from '@/app/editor/preview-messages/zh-CN.json'
import { inlineAssets } from '@/editor/inline-assets'
import { withPreviewBridge } from '@/editor/preview-bridge'

type PageWindow = Window & typeof globalThis & { happyDOM: { abort(): Promise<void> } }
const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: { url: string; settings: Record<string, unknown> }) => PageWindow
}

const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
const FORMS = ['form[data-inquiry-form]', 'form[data-subscribe-form]', 'form[data-catalog-filter]', '.header-with-search form', 'form[data-chat-form]']

/** The demo home page with every kind of form on it, compiled with this theme, in every language */
function demo(themeId: string, overrides?: ThemeOverrides): (locale: string) => string {
  const input = buildDemoCompileInput()
  const theme = ALL_BUILTIN_THEMES.find((t) => t.id === themeId)
  if (!theme) throw new Error(`no theme ${themeId}`)
  const extra = [
    {
      type: 'Header',
      props: { id: 'x-header', _v: 1, _variant: 'with-search', brandName: 'Demo', sticky: false, showLanguageSwitcher: false, showSearch: true },
    },
    { type: 'ChatLauncher', props: { id: 'x-chat', _v: 1, position: 'floating' } },
    { type: 'Subscribe', props: { id: 'x-news', _v: 1, title: 'News', buttonLabel: 'Go', consentText: 'Yes.', successMessage: 'Done.' } },
    {
      type: 'Catalog',
      props: {
        id: 'x-catalog',
        _v: 1,
        _variant: 'filter-sidebar',
        filterGroups: [{ name: 'Finish', key: 'finish', options: ['Brass'] }],
        items: [{ id: '00000000-0000-4000-8000-00000000d901', name: 'Lamp', specSummary: 'Black' }],
        reviews: [],
        suggestions: [],
      },
    },
  ]
  const pages = input.site.pages.map((page) => {
    const doc = page.document as { schemaVersion: 1; locales: Record<string, { root: object; content: object[] }> }
    const locales = Object.fromEntries(
      LOCALES.map((locale) => {
        const own = doc.locales[locale] ?? doc.locales[locale === 'zh-TW' ? 'zh-CN' : 'en']
        return [locale, page.type === 'HOME' ? { ...own, content: [...(own?.content ?? []), ...extra] } : own]
      }),
    )
    return { ...page, document: { ...doc, locales } }
  })
  const settings = { ...input.site.settings, locales: [...LOCALES], theme: { id: themeId, ...(overrides ? { overrides } : {}) } }
  const files = compileStaticSiteRelease({ ...input, theme, site: { settings, pages } } as never, FULL_BLOCK_REGISTRY).files as Record<
    string,
    { content: string }
  >
  return (locale) => inlineAssets(files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? '', files)
}

function open(html: string): { window: PageWindow; asked: string[] } {
  const asked: string[] = []
  const window = new PageWindow({
    url: 'about:srcdoc',
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
      navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true, disableFallbackToSetURL: true },
    },
  })
  Object.defineProperty(window, 'fetch', {
    value: (input: unknown) => {
      asked.push(String(input))
      return Promise.reject(new TypeError('Failed to fetch'))
    },
  })
  Object.defineProperty(window, 'parent', { value: { postMessage: () => {} } })
  window.document.write(withPreviewBridge(html))
  window.document.close()
  return { window, asked }
}

/** Elements with words of their own that a person can see */
function speaking(window: PageWindow): Map<Element, string> {
  const out = new Map<Element, string>()
  for (const el of window.document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(el.tagName) || el.closest('[hidden], dialog:not([open])')) continue
    const own = [...el.childNodes]
      .map((node) => (node.nodeType === 3 ? node.textContent : ''))
      .join('')
      .trim()
    if (own) out.set(el, own)
  }
  return out
}

/** Fills the form in, sends it and gives back the elements that say something new */
async function saidAfterSending(window: PageWindow, selector: string): Promise<[Element, string][]> {
  const form = window.document.querySelector(selector) as HTMLFormElement | null
  if (!form) throw new Error(`the page has no ${selector}`)
  form.closest('dialog')?.setAttribute('open', '')
  const before = speaking(window)
  for (const field of form.querySelectorAll<HTMLInputElement>('input, textarea, select')) {
    if (field.type === 'checkbox') field.checked = true
    else if (field.type === 'email') field.value = 'buyer@example.test'
    else if (field.type !== 'hidden' && field.name !== 'website') field.value = 'Oslo'
  }
  ;(form.querySelector('button[type="submit"]') as HTMLButtonElement).click()
  await new Promise((done) => setTimeout(done, 20))
  return [...speaking(window)].filter(([el, words]) => before.get(el) !== words && !el.closest('.buyer-chat-msg-visitor'))
}

// ---------------------------------------------------------------- contrast, by the formula of WCAG 2

type Rgba = [number, number, number, number]
function color(value: string, vars: (name: string) => string): Rgba {
  const v = value.trim().toLowerCase()
  if (v === '' || v === 'transparent') return [0, 0, 0, 0]
  if (v === 'white') return [255, 255, 255, 1]
  if (v === 'black') return [0, 0, 0, 1]
  const named = /^var\((--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(v)
  if (named) return color(vars(named[1] as string) || (named[2] ?? ''), vars)
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)?.[1]
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
    const at = (i: number) => Number.parseInt(full.slice(i, i + 2), 16)
    return [at(0), at(2), at(4), full.length === 8 ? at(6) / 255 : 1]
  }
  const rgb = /^rgba?\(([^)]+)\)$/
    .exec(v)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
  if (rgb && rgb.length >= 3) {
    const alpha = rgb[3] ?? '1'
    return [Number(rgb[0]), Number(rgb[1]), Number(rgb[2]), alpha.endsWith('%') ? Number.parseFloat(alpha) / 100 : Number(alpha)]
  }
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+?)\s*\)$/.exec(v)
  if (mix) {
    const [a, b, part] = [color(mix[1] as string, vars), color(mix[3] as string, vars), Number(mix[2]) / 100]
    const alpha = a[3] * part + b[3] * (1 - part)
    const channel = (i: 0 | 1 | 2) => (alpha === 0 ? 0 : (a[i] * a[3] * part + b[i] * b[3] * (1 - part)) / alpha)
    return [channel(0), channel(1), channel(2), alpha]
  }
  throw new Error(`this test cannot work out the color "${value}": use a plain color or a color of the theme`)
}
const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
]
const light = (c: Rgba) => {
  const [r, g, b] = [c[0], c[1], c[2]].map((n) => (n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgba, b: Rgba) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)

function contrastOf(window: PageWindow, el: Element): number {
  const css = [...window.document.querySelectorAll('style')].map((style) => style.textContent).join('\n')
  const vars = (name: string) => new RegExp(`${name}:\\s*([^;}]+)`).exec(css)?.[1]?.trim() ?? ''
  const layers: Rgba[] = []
  let words: Rgba | null = null
  for (let at: Element | null = el; at; at = at.parentElement) {
    const style = window.getComputedStyle(at)
    const inline = (at as HTMLElement).style
    if (Number(style.opacity || '1') < 1) throw new Error('words of the preview are drawn half through')
    const own = inline?.color && inline.color !== 'inherit' ? inline.color : ''
    if (!words && (own || style.color) && (own || at === el || at === window.document.body)) words = color(own || style.color, vars)
    const layer = color(inline?.backgroundColor || style.backgroundColor, vars)
    layers.push(layer)
    if (layer[3] === 1) break
  }
  const under = layers.reduceRight<Rgba>((ground, layer) => over(layer, ground), [255, 255, 255, 1])
  if (!words) throw new Error('no color of the words found')
  return contrast(over(words, under), under)
}

describe('on every theme the answer of a form has a contrast of 4.5 to 1 or more', () => {
  it('the formula is the one of WCAG', () => {
    const plain = () => ''
    expect(contrast(color('#000', plain), color('#fff', plain))).toBeCloseTo(21, 5)
    expect(contrast(color('#767676', plain), color('white', plain))).toBeCloseTo(4.54, 2)
  })

  const own: ThemeOverrides[] = [
    { color: { background: '#000000', surface: '#0a0a0a', text: '#ffffff', textMuted: '#d4d4d4' } },
    { color: { background: '#fff7ed', surface: '#ffffff', text: '#111827', textMuted: '#4b5563' } },
  ]
  const cases: [string, string, ThemeOverrides | undefined][] = [
    ...ALL_BUILTIN_THEMES.map((theme): [string, string, undefined] => [theme.id, theme.id, undefined]),
    ...own.map((overrides): [string, string, ThemeOverrides] => [`own colors on ${overrides.color?.background}`, 'lighting-industrial', overrides]),
  ]
  it.each(cases)('%s', async (_name, themeId, overrides) => {
    const html = demo(themeId, overrides)('en')
    const measured: Record<string, number> = {}
    for (const selector of FORMS) {
      const { window } = open(html)
      const said = await saidAfterSending(window, selector)
      for (const [el, words] of said) measured[`${selector}: ${words.slice(0, 60)}`] = Math.round(contrastOf(window, el) * 100) / 100
      if (selector === 'form[data-inquiry-form]') expect(said.length, 'the inquiry form answers').toBeGreaterThan(0)
      await window.happyDOM.abort()
    }
    expect(Object.entries(measured).filter(([, ratio]) => ratio < 4.5)).toEqual([])
  })

  it.each(listBuyerThemePresets().map((preset) => preset.id))('the basket page in %s', async (themePreset) => {
    const { html } = renderInquiryBasketPage({
      locale: 'en',
      themePreset,
      brandName: 'Demo',
      legalEntityName: 'Demo Ltd',
      // as a published site has it
      formAction: '/_api/inquiry',
      items: [{ sku: 'A-1', name: 'Lamp', specSummary: '', moq: 0, quantity: 1 }],
    } as never)
    const { window } = open(html)
    const said = await saidAfterSending(window, 'form[data-basket-form]')
    expect(said.map(([, words]) => words).join()).toMatch(/preview/i)
    expect(said.map(([el, words]) => [words, contrastOf(window, el) >= 4.5])).toEqual(said.map(([, words]) => [words, true]))
    await window.happyDOM.abort()
  })
})

describe('in the language of the page', () => {
  const SCRIPT: Record<(typeof LOCALES)[number], RegExp> = { en: /[a-z]{3}/i, 'zh-CN': /\p{Script=Han}/u, 'zh-TW': /\p{Script=Han}/u, ar: /\p{Script=Arabic}/u }
  const pages = demo('lighting-industrial')
  const asIs = (words: string) => words.replace(/\bAI\b/g, '')

  it.each(LOCALES.flatMap((locale) => FORMS.map((form) => [locale, form] as const)))('%s, %s', async (locale, selector) => {
    const { window, asked } = open(pages(locale))
    const said = await saidAfterSending(window, selector)
    if (selector === 'form[data-inquiry-form]' || selector === 'form[data-subscribe-form]') expect(said.length).toBeGreaterThan(0)
    for (const [, words] of said) {
      expect(words).toMatch(SCRIPT[locale])
      if (locale === 'zh-CN' || locale === 'zh-TW') expect(asIs(words)).not.toMatch(/[a-z]{4,}/i)
      // characters that only Simplified or only Traditional Chinese has
      if (locale === 'zh-TW') expect(words).not.toMatch(/[预览发网询实单选过会们这个为]/u)
      if (locale === 'zh-CN') expect(words).not.toMatch(/[預覽發網詢實單選過會們這個為]/u)
    }
    // the page's own words for a broken connection are not for a preview
    const widget = window.document.querySelector('[data-buyer-chat-widget]')
    const broken = [widget?.getAttribute('data-msg-network'), widget?.getAttribute('data-msg-lead-network'), 'Network error']
    expect(said.map(([, words]) => words).filter((words) => broken.includes(words))).toEqual([])
    expect(asked).toEqual([])
    await window.happyDOM.abort()
  })
})

describe('in the language of the console', () => {
  it('both files have the same messages with the same gaps, all filled in, each in its language', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort())
    const gaps = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(en[key].trim(), key).not.toBe('')
      expect(gaps(zhCN[key]), key).toEqual(gaps(en[key]))
      expect(en[key], key).not.toMatch(/\p{Script=Han}/u)
      expect(zhCN[key], key).toMatch(/\p{Script=Han}/u)
      expect(zhCN[key].replace(/\{\w+\}|\bAI\b/g, ''), key).not.toMatch(/[a-z]{3,}/i)
    }
  })

  it('there are words for chat, for looking something up and for a file, apart from the ones for an inquiry', () => {
    const about = (words: typeof en, topic: RegExp, live: RegExp) => Object.values(words).filter((text) => topic.test(text) && live.test(text))
    expect(about(en, /\bfiles?\b/i, /\b(live|publish\w*)\b/i)).not.toEqual([])
    expect(about(zhCN, /文件/, /发布/)).not.toEqual([])
    for (const text of [...about(en, /\b(chat|files?|search|filters?)\b/i, /\b(live|publish\w*)\b/i)]) expect(text).not.toMatch(/inquir/i)
  })

  it.each([
    [false, /device/i],
    [true, /^[^a-z]*(设备|屏幕|尺寸)[^a-z]*$/i],
  ] as const)('zh = %s: the group of device buttons has its name in that language', async (zh, name) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const props = { zh, title: 'Preview', html: '<p>Home</p>', source: null, stale: false, refreshing: false, onRefresh: () => {}, onClose: () => {} }
    await act(async () => root.render(h(PreviewFrame, props)))
    const group = host.querySelector('[data-preview-device]')?.closest('fieldset, [role="group"], [role="radiogroup"], [role="toolbar"]')
    const label = group?.querySelector('legend')?.textContent ?? group?.getAttribute('aria-label') ?? ''
    const buttons = [...host.querySelectorAll('[data-preview-device]')].map((button) => button.textContent)
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    expect(label).toMatch(name)
    expect(buttons).toEqual([previewCopy(zh).desktop, previewCopy(zh).tablet, previewCopy(zh).phone])
  })
})
