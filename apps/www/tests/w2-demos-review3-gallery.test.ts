// @vitest-environment happy-dom
// The public gallery tells the truth: about what "Use this design" does, in a badge that can be read, with pictures of the
// demos as they are now.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COLOR_TOKENS } from '@platform/design-tokens'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const { localeState } = vi.hoisted(() => ({ localeState: { current: 'en' } }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('404')
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeState.current, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

import TemplateDetailRoute from '@/app/templates/[slug]/page'
import { WwwTemplatesPage } from '@/components/www-templates-page'
import { demoSiteFile } from '@/server/demo-site'
import panelEn from '../../admin/src/app/editor/template-start/en.json'
import panelZh from '../../admin/src/app/editor/template-start/zh-CN.json'
import windowEn from '../../admin/src/app/editor/window-messages/en.json'
import windowZh from '../../admin/src/app/editor/window-messages/zh-CN.json'
import { DEMO_IDS } from '../../renderer/tests/w2-demos-rules'

const LANGUAGES = ['en', 'zh-CN'] as const
type Language = (typeof LANGUAGES)[number]
const parse = (html: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box
}
const detail = async (slug: string, locale: Language) => {
  localeState.current = locale
  return parse(renderToStaticMarkup(await TemplateDetailRoute({ params: Promise.resolve({ slug }) })))
}
const gallery = (locale: Language) =>
  parse(
    renderToStaticMarkup(h(WwwTemplatesPage, { locale, adminUrl: 'https://admin.example.test', skipToContentLabel: 'skip', languageSwitcher: null } as never)),
  )

// ---------------------------------------------------------------- what "Use this design" does

describe('the words by "Use this design"', () => {
  const USE = { en: 'Use this design', 'zh-CN': '使用这个设计' } as const
  /** The names on the editor's own button and heading */
  const NAMES = { en: [windowEn.templates, panelEn.demos], 'zh-CN': [windowZh.templates, panelZh.demos] } as const
  /** Sign-up is not told which demo it was: the new site has no design of the gallery's */
  const PROMISE = {
    en: /\b(?:site|website|shop|store)\b(?![^.]*\b(?:not|never)\b|[^.]*n[’']t\b)[^.]*\b(?:starts?|begins?|opens?|comes?|set up|built)\b[^.]*\b(?:with|from|in|on)\b[^.]*\bthis design\b/i,
    'zh-CN': /(?:网站|店铺)(?![^。]*不)[^。]*(?:从|以|用)这(?:个|套)设计[^。]*(?:开始|起步|建|生成)/,
  } as const
  const AFTER = { en: /\b(?:after|once|when)\b[^.]*\b(?:sign(?:ed|ing)?[ -]?up|signup|account|regist)/i, 'zh-CN': /注册[^。]*(?:后|之后|完成)|开户后/ } as const
  const EDITOR = { en: /\beditor\b/i, 'zh-CN': /编辑器/ } as const

  it('the names are the ones the editor shows today (guard)', () => {
    expect(NAMES).toEqual({ en: ['Templates', 'Demos'], 'zh-CN': ['模板', '示例网站'] })
  })

  it('a promise is recognised (guard)', () => {
    expect('Your site starts with this design and these kinds of photos.').toMatch(PROMISE.en)
    expect('您的网站从这套设计和这类照片开始，示例名称会换成您自己的产品和文字。').toMatch(PROMISE['zh-CN'])
    expect('A new site does not start with this design.').not.toMatch(PROMISE.en)
    expect('新网站不会从这套设计开始。').not.toMatch(PROMISE['zh-CN'])
  })

  it.each(LANGUAGES)('%s: say that the design is chosen in the editor after sign-up, and do not promise that the site starts with it', async (locale) => {
    for (const id of DEMO_IDS) {
      const page = await detail(id, locale)
      const use = [...page.querySelectorAll('a')].find((a) => a.textContent?.trim() === USE[locale])
      expect(use, id).toBeDefined()
      const beside = [...(use?.parentElement?.querySelectorAll('p') ?? [])].map((p) => p.textContent?.trim() ?? '')
      for (const line of beside) expect(line, `${id}: nothing hands the design on`).not.toMatch(PROMISE[locale])

      const [templates, demos] = NAMES[locale]
      const telling = beside.filter((line) => line.includes(templates) && line.includes(demos) && EDITOR[locale].test(line))
      expect(telling, `${id}: one line by the button names the editor, ${templates} and ${demos}`).toHaveLength(1)
      expect(telling[0], id).toMatch(AFTER[locale])
      // in the order they are pressed
      expect(telling[0]?.indexOf(templates), id).toBeLessThan(telling[0]?.lastIndexOf(demos) as number)
      if (locale === 'en') expect(telling[0]).not.toMatch(/\p{Script=Han}/u)
    }
  })
})

// ---------------------------------------------------------------- the badge

type Colour = readonly [r: number, g: number, b: number, a: number]

function colourOf(value: string): Colour {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1]
  if (hex) return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).concat(1) as unknown as Colour
  const rgb = /^rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*[/,]\s*([\d.]+))?\)$/.exec(value)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)]
  throw new Error(`cannot read the colour ${value}`)
}
/** The colour a class such as `bg-warn-soft`, `text-ink` or `bg-[#fff7ed]` stands for; sizes and the like are none */
function classColour(el: Element, kind: 'bg' | 'text'): Colour | undefined {
  const found = el.className.split(/\s+/).flatMap((name): Colour[] => {
    if (!name.startsWith(`${kind}-`)) return []
    const value = name.slice(kind.length + 1)
    const own = /^\[(#[0-9a-f]{6})\]$/i.exec(value)?.[1]
    if (own) return [colourOf(own)]
    const token = (COLOR_TOKENS as Record<string, string>)[`--color-${value}`]
    if (token) return [colourOf(token)]
    if (/^(?:xs|sm|base|lg|xl|\d?xl|\[\d+px\]|left|center|right|start|end|balance|pretty|wrap|nowrap)$/.test(value)) return []
    throw new Error(`${name} is no colour of the design tokens: this test cannot tell its contrast`)
  })
  expect(found.length, `${el.className}: one ${kind} colour`).toBeLessThanOrEqual(1)
  return found[0]
}
const over = (top: Colour, under: Colour): Colour =>
  [...[0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])), 1] as unknown as Colour
const luminance = (c: Colour) => {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const v = (c[i] as number) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Colour, b: Colour) => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
/** What is behind the words of an element, all the half-transparent layers laid over each other */
function behind(el: Element): Colour {
  const layers: Colour[] = []
  for (let at: Element | null = el; at; at = at.parentElement) {
    const colour = classColour(at, 'bg')
    if (colour) layers.push(colour)
    if (colour?.[3] === 1) break
  }
  expect(layers.at(-1)?.[3], 'something opaque is behind the badge').toBe(1)
  return layers.reverse().reduce((under, top) => over(top, under))
}
const inkOf = (el: Element): Colour => {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const colour = classColour(at, 'text')
    if (colour) return colour
  }
  throw new Error('the badge has no colour of its own')
}

describe('the "Sample" badge', () => {
  const SAMPLE = { en: 'Sample', 'zh-CN': '示例' } as const
  const ratioOf = (badge: Element) => {
    const ground = behind(badge)
    return contrast(over(inkOf(badge), ground), ground)
  }
  const badges = (page: Element, locale: Language) =>
    [...page.querySelectorAll('span, p, strong, small')].filter((el) => el.children.length === 0 && el.textContent?.trim() === SAMPLE[locale])

  it('measures as a browser does (guard)', () => {
    expect(contrast(colourOf('#000000'), colourOf('#ffffff'))).toBeCloseTo(21, 5)
    expect(contrast(colourOf('#767676'), colourOf('#ffffff'))).toBeCloseTo(4.54, 2)
    const page = parse('<div class="bg-surface"><span class="bg-brand text-on-brand">x</span></div>')
    expect(ratioOf(page.querySelector('span') as Element)).toBeGreaterThan(4.5)
  })

  it.each(LANGUAGES)('%s: can be read on every card of the gallery', (locale) => {
    const found = [...gallery(locale).querySelectorAll('[data-demo-card]')].flatMap((card) => badges(card, locale))
    expect(found).toHaveLength(20)
    for (const badge of found) expect(ratioOf(badge), badge.className).toBeGreaterThanOrEqual(4.5)
  })

  it.each(LANGUAGES)('%s: can be read on the page of a demo', async (locale) => {
    for (const id of DEMO_IDS) {
      const found = badges((await detail(id, locale)).querySelector('main') as Element, locale)
      expect(found, id).toHaveLength(1)
      for (const badge of found) expect(ratioOf(badge), `${id}: ${badge.className}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})

// ---------------------------------------------------------------- the pictures

/**
 * apps/www/scripts/demo-pictures.mjs has to write apps/www/scripts/demo-pictures.json beside the pictures it makes, one entry
 * for each demo:
 *
 *   { "demo1": { "page": "<sha256>", "picture": "<sha256>" }, … "demo20": { … } }
 *
 * page     SHA-256, in hex, of the home page the picture was taken of, as demoSiteFile(id, []) answers with it: the body of the
 *          page, then the body of every style sheet it links to, in the order of the links, fed to one hash one after the other.
 *          The photos need no line of their own: their files do not change under a name.
 * picture  SHA-256, in hex, of the bytes of public/demo-pictures/<id>.webp.
 *
 * The first says that the demo is still the one in the picture, the second that the picture is the one it was recorded with.
 * When this fails, run the script again; never write the file by hand.
 */
describe('the pictures of the gallery', () => {
  const RECORD = join(__dirname, '../scripts/demo-pictures.json')
  const sha256 = (...parts: readonly (string | Uint8Array)[]) => {
    const hash = createHash('sha256')
    for (const part of parts) hash.update(part)
    return hash.digest('hex')
  }
  const read = (): Record<string, { page?: string; picture?: string }> => {
    expect(existsSync(RECORD), 'demo-pictures.mjs writes scripts/demo-pictures.json').toBe(true)
    return JSON.parse(readFileSync(RECORD, 'utf8'))
  }
  function pageOf(id: string): string {
    const html = String(demoSiteFile(id, [])?.body)
    const sheets = [...html.matchAll(/<link\b[^>]*\srel="stylesheet"[^>]*>/g)].map(([link]) => {
      const name = (/\shref="([^"]*)"/.exec(link)?.[1] ?? '').replace(`/templates/${id}/site/`, '')
      const body = demoSiteFile(id, name.split('/'))?.body
      if (body === undefined) throw new Error(`${id} links to ${name}, which is not there`)
      return body
    })
    expect(sheets.length, id).toBeGreaterThan(0)
    return sha256(html, ...sheets)
  }

  it('are recorded for the twenty demos and no other', () => {
    expect(Object.keys(read()).sort()).toEqual([...DEMO_IDS].sort())
  })

  it.each(DEMO_IDS)('%s was not changed after its picture was made', (id) => {
    expect(read()[id]?.page, `${id} looks different now: run node apps/www/scripts/demo-pictures.mjs`).toBe(pageOf(id))
  })

  it.each(DEMO_IDS)('%s has the picture that was recorded', (id) => {
    expect(read()[id]?.picture, id).toBe(sha256(readFileSync(join(__dirname, `../public/demo-pictures/${id}.webp`))))
  })
})
