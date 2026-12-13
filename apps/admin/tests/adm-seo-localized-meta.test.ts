// @vitest-environment happy-dom
// C9-01 / C5-09 · S02 本地态：后台显示语言与编辑语种独立。仅合成表单输入，未连接翻译、保存或发布服务。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/seo/messages/en.json'
import zh from '@/app/seo/messages/zh-CN.json'
import { SeoWorkbench } from '@/app/seo/seo-workbench'

const languages = { en: 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', es: 'Español' }
type Locale = keyof typeof languages
type Slot = keyof typeof en.pages.pageNames
const samples: Record<Slot, [string, string]> = {
  home: ['Industrial Manufacturer | Direct B2B Supply', 'Review verified factory specifications, compliance documents, and direct OEM inquiry channels.'],
  products: ['Product Catalog | Verified Specifications', 'Browse product specifications backed by confirmed factory facts and downloadable technical sheets.'],
  quality: ['Quality Control & Certifications', 'Inspect documented quality processes and verified compliance certificates.'],
  oem: ['OEM & ODM Customization', 'Submit project drawings, MOQ expectations, and delivery targets for engineering review.'],
  contact: ['Contact & Direct Inquiry', 'Reach our export sales engineering team with your model list and destination port.'],
}
const slots = Object.keys(samples) as Slot[]
const locales = Object.keys(languages) as Locale[]
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
const form = () => get<HTMLFormElement>('[data-seo-form="page-meta"]')
const title = () => get<HTMLInputElement>('[data-seo-field="title"]')
const desc = () => get<HTMLTextAreaElement>('#seo-page-desc')
const slug = () => get<HTMLInputElement>('[data-seo-field="slug"]')
const preview = () => get('[data-seo-preview="serp"]')
const saved = () => host.querySelector('[data-seo-status="page-saved"]')
function textButton(scope: Element, text: string) {
  const btn = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent === text)
  if (!btn) throw Error('Missing ' + text)
  return btn
}
async function click(btn: HTMLButtonElement) {
  expect(btn.disabled).toBe(false)
  await act(async () => btn.click())
}
async function choose(locale: Locale) {
  const btn = textButton(form(), languages[locale])
  await click(btn)
  expect(btn.getAttribute('aria-pressed')).toBe('true')
}
async function change(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw Error('Missing native setter')
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function edit(t: string, d: string) {
  await change(title(), t)
  await change(desc(), d)
}
async function submit() {
  await click(get<HTMLButtonElement>('[data-seo-form="page-meta"] button[type=submit]'))
}
for (const ui of ['zh-CN', 'en'] as const) {
  const copy = ui === 'en' ? en.pages : zh.pages
  async function mount() {
    const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM.setViewport({ width: ui === 'en' ? 1440 : 390, height: 900 })
    await act(async () => root.render(h(SeoWorkbench, { locale: ui, initialTab: 'pages' })))
    expect(textButton(form(), 'English').getAttribute('aria-pressed')).toBe('true')
  }
  function currentSlot(slot: Slot) {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-seo-panel=pages] aside button')).find(
      (b) => b.querySelector('span')?.textContent === copy.pageNames[slot],
    )
    if (!button) throw Error('Missing slot: ' + slot)
    return button
  }
  async function pick(slot: Slot) {
    await click(currentSlot(slot))
    expect(currentSlot(slot).getAttribute('aria-pressed')).toBe('true')
  }
  function content(lang: Locale, t: string, d: string) {
    expect([title().value, desc().value]).toEqual([t, d])
    const paragraphs = Array.from(preview().querySelectorAll('p'), (p) => p.textContent)
    expect(paragraphs[0]).toContain('› ' + lang)
    expect(paragraphs.slice(1, 3)).toEqual([t || '—', d || '—'])
    const social = Array.from(host.querySelectorAll('[data-seo-panel=pages] section')).find((s) => s.querySelector('h2')?.textContent === copy.shareTitle)
    expect(Array.from(social?.querySelectorAll('p') ?? [], (p) => p.textContent)).toContain(t || '—')
  }
  it(ui + ' · 仍为五槽位、四种既有编辑语种；各槽位原英文示例与两个预览不变', async () => {
    await mount()
    expect(Array.from(form().querySelectorAll('button[aria-pressed]'), (b) => b.textContent)).toEqual(Object.values(languages))
    expect(host.querySelectorAll('[data-seo-panel=pages] aside button')).toHaveLength(5)
    for (const slot of slots) {
      await pick(slot)
      content('en', ...samples[slot])
    }
  })
  it.each(['zh-CN', 'zh-TW', 'es'] as const)(ui + ' · 尚未填写 %s 时，不能把英文示例当作译文', async (lang) => {
    await mount()
    await choose(lang)
    expect.soft(preview().textContent).not.toContain(samples.products[0])
    expect.soft(preview().textContent).not.toContain(samples.products[1])
    content(lang, '', '')
    expect(form().querySelector('[role=alert]')).toBeNull()
    expect(saved()).toBeNull()
  })
  it(ui + ' · 交错编辑全部页面和语种，切回后表单、搜索预览与分享标题对应原文，保留空白', async () => {
    await mount()
    const drafts = slots.flatMap((slot) =>
      locales.map((lang) => ({ slot, lang, t: '  ' + languages[lang] + ' · ' + slot + '  ', d: slot + ' / ' + lang + ' · α\n示例 & muestra' })),
    )
    for (const { slot, lang, t, d } of drafts) {
      await pick(slot)
      await choose(lang)
      await edit(t, d)
      content(lang, t, d)
    }
    await click(get('#seo-tab-redirects'))
    expect(get('[data-seo-panel=redirects]')).toBeTruthy()
    await click(get('#seo-tab-pages'))
    for (const { slot, lang, t, d } of drafts.reverse()) {
      await choose(lang)
      await pick(slot)
      content(lang, t, d)
    }
  })
  it(ui + ' · 切换编辑语种不带走错误；原语种无效草稿仍需校验，可手动修正', async () => {
    await mount()
    await choose('zh-CN')
    await edit('   ', '说明')
    await submit()
    expect(title().getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-seo-error=title][role=alert]').textContent).toBe(copy.titleError)
    expect(saved()).toBeNull()
    await choose('en')
    expect.soft(title().getAttribute('aria-invalid')).toBe('false')
    expect.soft(form().querySelector('[role=alert]')).toBeNull()
    content('en', ...samples.products)
    await choose('zh-CN')
    content('zh-CN', '   ', '说明')
    await submit()
    expect(get('[data-seo-error=title]').textContent).toBe(copy.titleError)
    await change(title(), '示例产品')
    await submit()
    expect(saved()?.textContent).toBe(copy.savedStatus)
    expect(form().querySelector('[role=alert]')).toBeNull()
  })
  it(ui + ' · 已保存提示只属于刚提交的槽位与语种，改动或换语种后不冒用', async () => {
    await mount()
    await edit('Catalog sample', 'Local text')
    await submit()
    expect(saved()?.getAttribute('role')).toBe('status')
    expect(saved()?.textContent).toBe(copy.savedStatus)
    await choose('es')
    expect.soft(saved()).toBeNull()
    await submit()
    expect.soft(saved()).toBeNull()
    expect.soft(title().getAttribute('aria-invalid')).toBe('true')
    await edit('Catálogo', 'Texto de muestra')
    await submit()
    expect(saved()?.textContent).toBe(copy.savedStatus)
    await change(desc(), 'Texto nuevo')
    expect(saved()).toBeNull()
    await submit()
    await pick('contact')
    expect(saved()).toBeNull()
    expect(form().querySelector('[role=alert]')).toBeNull()
    await pick('products')
    content('es', 'Catálogo', 'Texto nuevo')
  })
  it(ui + ' · 恢复默认只重置当前语种文案，不擦除同页其他语种', async () => {
    await mount()
    await edit('Custom EN', 'Edited example')
    await choose('zh-TW')
    await edit('原稿', '保留這份內容')
    await choose('es')
    await edit('Muestra', 'Texto')
    await click(textButton(form(), copy.resetDraft))
    content('es', '', '')
    await choose('en')
    content('en', 'Custom EN', 'Edited example')
    await click(textButton(form(), copy.resetDraft))
    content('en', ...samples.products)
    await choose('zh-TW')
    content('zh-TW', '原稿', '保留這份內容')
  })
  it(ui + ' · 路径、索引、结构化输出与公开参考价继续按页面共享，不随语言复制或影响别页', async () => {
    await mount()
    const flags = () => Array.from(form().querySelectorAll<HTMLInputElement>('input[type=checkbox]'))
    const state = () => [slug().value, ...flags().map((f) => f.checked)]
    expect(state()).toEqual(['/products', true, true, false])
    await change(slug(), '/catalog/sample')
    for (const flag of flags()) await act(async () => flag.click())
    await choose('zh-TW')
    expect(state()).toEqual(['/catalog/sample', false, false, true])
    expect(currentSlot('products').textContent).toContain('/catalog/sample')
    expect(preview().textContent).toContain('› zh-TW › catalog › sample')
    await pick('quality')
    expect(state()).toEqual(['/quality', true, true, false])
    await pick('products')
    await choose('en')
    expect(state()).toEqual(['/catalog/sample', false, false, true])
  })
  it(ui + ' · 原校验仍拒绝超过 60 字符的标题和非法路径；允许 60/160 的本地预览', async () => {
    await mount()
    await edit('T'.repeat(61), 'D'.repeat(160))
    await change(slug(), 'invalid')
    await submit()
    expect(get('[data-seo-error=title][role=alert]').textContent).toBe(copy.titleError)
    expect(get('[data-seo-error=slug][role=alert]').textContent).toBe(copy.slugError)
    expect(saved()).toBeNull()
    await change(title(), 'T'.repeat(60))
    await change(slug(), '/checked')
    await submit()
    expect(saved()?.textContent).toBe(copy.savedStatus)
    expect(form().querySelector('[role=alert]')).toBeNull()
    content('en', 'T'.repeat(60), 'D'.repeat(160))
  })
}
