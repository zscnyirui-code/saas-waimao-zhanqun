// @vitest-environment happy-dom
// The public gallery of the twenty demos and the page of each one: real pictures, marked as samples, by trade, in both
// languages, with the way to sign up that the template pages already have.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { notFoundMock, localeState } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404')
  }),
  localeState: { current: 'en' as 'zh-CN' | 'en' },
}))
vi.mock('next/navigation', () => ({
  notFound: notFoundMock,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeState.current, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => h('span', null, 'LANG') }))

import * as detail from '@/app/templates/[slug]/page'
import TemplatesRoute from '@/app/templates/page'
import { parseMarketingJoinHandoff } from '@/components/join-handoff'
import { WwwTemplatesPage } from '@/components/www-templates-page'
import { type BuiltinDemo, DEMO_IDS, loadDemos } from '../../renderer/tests/w2-demos-rules'

const PUBLIC = join(__dirname, '../public')
const CJK = /[\u4e00-\u9fff]/
const SAMPLE = { en: 'Sample', 'zh-CN': '示例' } as const
const USE = { en: 'Use this design', 'zh-CN': '使用这个设计' } as const

let host: HTMLDivElement
let root: Root
let demos: readonly BuiltinDemo[]

beforeEach(async () => {
  ;({ demos } = await loadDemos())
  localeState.current = 'en'
  notFoundMock.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.unstubAllGlobals()
})

const show = async (node: ReactElement) => act(async () => root.render(node))
const gallery = (locale: string) => h(WwwTemplatesPage, { locale, adminUrl: 'https://admin.example.test', skipToContentLabel: 'skip', languageSwitcher: null })
const demoPage = async (slug: string) => detail.default({ params: Promise.resolve({ slug }) })
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-demo-card]')]
const shown = () =>
  cards()
    .filter((el) => !el.closest('[hidden]'))
    .map((el) => el.dataset.demoCard)
const press = async (el: Element | null) => act(async () => (el as HTMLElement).click())
const parse = (html: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box
}

describe('/templates', () => {
  it.each(['en', 'zh-CN'] as const)('%s: twenty demos with name, picture and the word that says it is a sample, without any script', async (locale) => {
    const page = parse(renderToStaticMarkup(gallery(locale)))
    const found = [...page.querySelectorAll<HTMLElement>('[data-demo-card]')]
    expect(found.map((el) => el.dataset.demoCard)).toEqual(DEMO_IDS)
    const pictures = new Set<string>()
    for (const [n, card] of found.entries()) {
      const demo = demos[n] as BuiltinDemo
      expect(card.closest('[hidden]'), demo.id).toBeNull()
      expect(card.dataset.industry).toBe(demo.industry)
      expect(card.textContent, demo.id).toContain(demo.name[locale])
      expect(card.textContent, demo.id).toContain(SAMPLE[locale])
      expect(card.querySelector(`a[href="/templates/${demo.id}"]`)?.className, demo.id).toContain('min-h-11')
      const img = card.querySelector('img')
      const file = join(PUBLIC, img?.getAttribute('src') ?? 'none')
      expect(img?.getAttribute('src'), demo.id).toMatch(/^\/[\w/-]+\.(?:webp|avif)$/)
      expect(existsSync(file), `${demo.id}: ${file}`).toBe(true)
      const bytes = readFileSync(file)
      expect(bytes.length, `${demo.id}: a picture of a page, not a placeholder`).toBeGreaterThan(4_000)
      expect(bytes.length, `${demo.id}: twenty of these are on one page`).toBeLessThan(150_000)
      pictures.add(createHash('sha256').update(bytes).digest('hex'))
      expect(img?.getAttribute('alt')?.trim(), demo.id).toBeTruthy()
      expect(Number(img?.getAttribute('width')) > 0 && Number(img?.getAttribute('height')) > 0, demo.id).toBe(true)
      if (n >= 4) expect(img?.getAttribute('loading'), demo.id).toBe('lazy')
    }
    expect(pictures.size).toBe(20)
    if (locale === 'en') expect(page.textContent).not.toMatch(CJK)
  })

  it('keeps the two templates that were there, with their pages', async () => {
    const page = parse(renderToStaticMarkup(await TemplatesRoute()))
    for (const slug of ['lighting', 'appliances']) {
      expect(page.querySelector(`article#${slug} a[href="/templates/${slug}"]`), slug).not.toBeNull()
      const old = parse(renderToStaticMarkup(await demoPage(slug)))
      expect(old.querySelector('iframe'), slug).toBeNull()
      expect(old.querySelector(`a[href="/join?template=${slug}"]`), slug).not.toBeNull()
    }
  })

  it('shows the two demos of a trade when it is chosen, and all of them again', async () => {
    await show(gallery('en'))
    const choice = (trade: string) => host.querySelector(`[data-demo-filter="${trade}"]`)
    const trades = [...new Set(demos.map((d) => d.industry))]
    expect([...host.querySelectorAll('[data-demo-filter]')].map((el) => el.getAttribute('data-demo-filter')).sort()).toEqual(['all', ...trades].sort())
    expect(choice('all')?.getAttribute('aria-pressed')).toBe('true')
    for (const trade of trades) {
      expect(choice(trade)?.tagName).toBe('BUTTON')
      expect(choice(trade)?.className, trade).toContain('min-h-11')
      await press(choice(trade))
      expect(shown(), trade).toEqual(demos.filter((d) => d.industry === trade).map((d) => d.id))
      expect([...host.querySelectorAll('[data-demo-filter][aria-pressed="true"]')]).toEqual([choice(trade)])
    }
    await press(choice('all'))
    expect(shown()).toEqual(DEMO_IDS)
  })
})

describe('/templates/demoN', () => {
  it.each(DEMO_IDS)('%s has its name, says it is a sample, shows the real site in a frame and leads to sign-up', async (id) => {
    const demo = demos.find((d) => d.id === id) as BuiltinDemo
    for (const locale of ['en', 'zh-CN'] as const) {
      localeState.current = locale
      const page = parse(renderToStaticMarkup(await demoPage(id)))
      expect(page.querySelectorAll('h1')).toHaveLength(1)
      expect(page.querySelector('h1')?.textContent).toContain(demo.name[locale])
      expect(page.querySelector('main')?.textContent).toContain(SAMPLE[locale])
      const frames = [...page.querySelectorAll('iframe')]
      expect(frames).toHaveLength(1)
      const src = new URL(frames[0]?.getAttribute('src') as string, 'https://www.example.test')
      expect(src.origin).toBe('https://www.example.test')
      expect(src.pathname.replace(/\/$/, '')).toBe(`/templates/${id}/site${locale === 'en' ? '' : '/zh-CN'}`)
      expect(frames[0]?.hasAttribute('data-demo-frame')).toBe(true)
      expect(frames[0]?.getAttribute('title')).toContain(demo.name[locale])

      const use = [...page.querySelectorAll('a')].filter((a) => a.textContent?.trim() === USE[locale])
      expect(use.length).toBeGreaterThan(0)
      for (const link of use) {
        const href = link.getAttribute('href') as string
        expect(href).toMatch(/^\/join(?:\?|$)/)
        // sign-up knows two trades. The others arrive without one rather than with a wrong one.
        const known: Record<string, string> = { lighting: 'lighting', small_appliance: 'appliances' }
        expect(parseMarketingJoinHandoff(href.split('?')[1] ?? '').industry, href).toBe(known[demo.industry])
      }
      if (locale === 'en') expect(page.querySelector('main')?.textContent).not.toMatch(CJK)
    }
  })

  it('switches the frame between the window of a computer and of a phone', async () => {
    await show(await demoPage('demo1'))
    const frame = () => host.querySelector('iframe') as HTMLIFrameElement
    const width = () => Number.parseInt(frame().getAttribute('width') ?? frame().style.width, 10)
    const device = (name: string) => host.querySelector(`[data-demo-device="${name}"]`)
    await press(device('desktop'))
    expect(width()).toBeGreaterThanOrEqual(1200)
    const src = frame().getAttribute('src')
    await press(device('phone'))
    expect(width()).toBe(390)
    expect(frame().getAttribute('src')).toBe(src)
    expect(device('phone')?.getAttribute('aria-pressed')).toBe('true')
    expect(device('desktop')?.getAttribute('aria-pressed')).toBe('false')
    for (const name of ['desktop', 'phone']) expect(device(name)?.className).toContain('min-h-11')
  })

  it('is kept out of search engines, unlike the gallery and the two old pages', async () => {
    const robots = async (slug: string) => {
      const meta = (await detail.generateMetadata({ params: Promise.resolve({ slug }) })) as { title?: string; robots?: { index?: boolean } | string }
      expect(meta.title).toBeTruthy()
      return typeof meta.robots === 'string' ? /noindex/.test(meta.robots) : meta.robots?.index === false
    }
    for (const id of DEMO_IDS) expect(await robots(id), id).toBe(true)
    for (const slug of ['lighting', 'appliances']) expect(await robots(slug), slug).toBe(false)
  })

  it('answers "not found" for a demo that does not exist, in the head and in the page', async () => {
    for (const slug of ['demo0', 'demo21', 'demo01', 'Demo1', 'demo', 'demo1 ', '../demo1', 'demo1/site', 'constructor']) {
      notFoundMock.mockClear()
      await expect(detail.generateMetadata({ params: Promise.resolve({ slug }) }), slug).rejects.toThrow(/404/)
      await expect(demoPage(slug), slug).rejects.toThrow(/404/)
      expect(notFoundMock, slug).toHaveBeenCalledTimes(2)
    }
  })
})
