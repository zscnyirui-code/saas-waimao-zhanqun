// Every look of a section is another layout of the same content: nothing of it is lost, and a page on which nobody chose a
// look stays exactly as it was. What the looks measure on a screen is checked in Chromium (w2/styles/layout.mjs).
import { createHash } from 'node:crypto'
import type { Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { ALL_BUILTIN_THEMES } from '../src/builtin-themes.ts'
import { annotateBlockMotionHtml, motionPresetForBlock } from '../src/motion-layer.ts'
import { buildCanvasCss, CHAT_LAUNCHER_CSS } from '../src/storefront-css.ts'
import baseline from './w2-styles-baseline.json' with { type: 'json' }
import {
  attributes,
  CASES,
  content,
  controls,
  count,
  draw,
  LOCALES,
  LOOKS,
  lookKey,
  publish,
  resolved,
  siteFooter,
  siteHeader,
  THEME,
  textOf,
  themeWithLayout,
  withLook,
  wordsOf,
} from './w2-styles-fixture.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
const headings = (html: string) => [...html.matchAll(/<h([1-6])\b/g)].map((m) => m[1]).sort()
/** What a reader does not see until they do something */
const closed = (html: string) =>
  (html.match(/<details(?![^>]* open)|<dialog|<[^>]+ (?:hidden|inert|popover|aria-hidden="true")[\s=>]|display:\s*none|visibility:\s*hidden/g) ?? []).length

// ---------------------------------------------------------------- nothing changes by itself

describe('a page on which nobody chose a look', () => {
  it.each(Object.keys(LOOKS))('%s is drawn byte for byte as before', (type) => {
    const before = (baseline.markup as Record<string, Record<string, string>>)[type]
    expect(draw(type, content(type, 'en'))).toBe(before?.en)
    for (const locale of ['zh-CN', 'ar'] as const) expect(sha(draw(type, content(type, locale), locale)), locale).toBe(before?.[locale])
  })

  it.each(Object.entries(LOOKS))('%s: choosing the first look by name is the same as choosing none', (type, looks) => {
    expect(draw(type, withLook(type, content(type, 'en'), looks[0] as string))).toBe(baseline.markup[type as keyof typeof baseline.markup].en)
  })

  it('has every rule of the stylesheet it had, unchanged and in the same order', () => {
    const missing = (rules: readonly string[], before: readonly string[]) => {
      let at = 0
      for (const rule of rules) if (sha(rule) === before[at]) at++
      return before.length - at
    }
    expect(missing(buildCanvasCss(THEME, undefined, '.page').split('\n'), baseline.rules)).toBe(0)
    expect(missing(CHAT_LAUNCHER_CSS, baseline.chat)).toBe(0)
  })

  it.each(LOCALES)('has the same header and footer in the layouts classic and columns (%s)', (locale) => {
    const html = publish([], themeWithLayout({ header: 'classic', footer: 'columns' })).html(locale)
    expect(siteHeader(html)).toBe(baseline.shell[locale].header)
    expect(siteFooter(html)).toBe(baseline.shell[locale].footer)
  })
})

// ---------------------------------------------------------------- nothing gets lost

describe('another look', () => {
  it.each(CASES)('%s %s keeps every word, link, picture and field, in English, Chinese and Arabic', (type, look) => {
    for (const locale of LOCALES) {
      const props = content(type, locale)
      const [plain, html] = [draw(type, props, locale), draw(type, withLook(type, props, look), locale)]
      const [before, now] = [textOf(plain), textOf(html)]
      // each of the merchant's words once: a second copy would be read out twice
      const words = wordsOf(resolved(props)).filter((word) => before.includes(word))
      expect(words.length, locale).toBeGreaterThan(0)
      expect(
        words.filter((word) => count(now, word) !== count(before, word)),
        `${locale}: words lost or doubled`,
      ).toEqual([])

      const now_ = { links: attributes(html, 'href'), pictures: attributes(html, 'src'), fields: controls(html), alts: attributes(html, 'alt') }
      expect(now_.links, `${locale}: links`).toEqual(expect.arrayContaining(attributes(plain, 'href')))
      expect(now_.pictures, `${locale}: pictures`).toEqual(attributes(plain, 'src'))
      expect(now_.alts, `${locale}: alternative texts`).toEqual(attributes(plain, 'alt'))
      expect(now_.fields, `${locale}: fields`).toEqual(expect.arrayContaining(controls(plain)))
      expect(headings(html), `${locale}: headings`).toEqual(headings(plain))
      expect(closed(html), `${locale}: hidden parts`).toBeLessThanOrEqual(closed(plain))
      // the id that links on the page lead to
      expect(attributes(html, 'id'), `${locale}: ids`).toEqual(expect.arrayContaining(attributes(plain, 'id')))
      expect(new Set(attributes(html, 'id')).size, `${locale}: ids stay unique`).toBe(attributes(html, 'id').length)
    }
  })

  it.each(['InquiryForm', 'InquiryCart'])('%s asks for the same consent and the same required fields', (type) => {
    for (const look of LOOKS[type]?.slice(1) ?? []) {
      for (const locale of LOCALES) {
        const props = content(type, locale)
        const html = draw(type, withLook(type, props, look), locale)
        const form = /<form[\s\S]*<\/form>/.exec(html)?.[0] ?? ''
        const required = controls(form)
          .filter((field) => field.endsWith('required'))
          .map((field) => field.split(' ')[1])
        expect(required, `${look} ${locale}`).toEqual(expect.arrayContaining(['consent', 'email', 'message', 'name']))
        expect(textOf(form), `${look} ${locale}`).toContain(props.consentText as string)
        expect(form).toContain('action="/_api/inquiry" data-inquiry-form="true"')
        // every field keeps its own label
        for (const id of [...form.matchAll(/<(?:input|textarea)[^>]* id="([^"]+)"/g)].map((m) => m[1]))
          expect(form, `${look} ${locale}`).toContain(`<label for="${id}">`)
      }
    }
  })

  it.each(CASES)('%s %s moves the way the block moves', (type, look) => {
    const preset = motionPresetForBlock(type, look)
    expect(preset).toBe(motionPresetForBlock(type))
    const html = annotateBlockMotionHtml(draw(type, withLook(type, content(type, 'en'), look)), preset)
    if (preset) expect(html).toMatch(new RegExp(`^<[^>]* data-motion-preset="${preset}"`))
  })

  it.each(CASES)('%s %s has a rule of its own in the stylesheet that is published with it', (type, look) => {
    const { css, html } = publish([{ type, props: withLook(type, content(type, 'en'), look) }])
    const names = (markup: string) => new Set(attributes(markup, 'class').flatMap((value) => value.split(' ')))
    const start = html('en').indexOf('id="own-0"')
    expect(start === -1 && type !== 'InquiryForm', 'the section is on the page').toBe(false)
    const plain = names(draw(type, content(type, 'en')))
    const own = [...names(draw(type, withLook(type, content(type, 'en'), look)))].filter((name) => !plain.has(name))
    expect(own.length, 'a class that only this look has').toBeGreaterThan(0)
    expect(
      own.filter((name) => new RegExp(`\\.${name}(?![\\w-])[^{}]*\\{[^}]`).test(css)),
      `no rule for ${own}`,
    ).not.toEqual([])
  })

  it.each(Object.keys(LOOKS))('%s: a look that does not exist is refused, not published as something else', (type) => {
    const props = { ...content(type, 'en'), [lookKey(type)]: 'no-such-look' }
    let error: unknown
    try {
      publish([{ type, props }])
    } catch (caught) {
      error = caught
    }
    expect((error as { code?: string } | undefined)?.code).toBe('validation_failed')
  })
})

// ---------------------------------------------------------------- looks that promise something

describe('DownloadList gated', () => {
  it.each(LOCALES)('asks for an inquiry and says so, and does not claim that the files are locked (%s)', (locale) => {
    const props = content('DownloadList', locale)
    const [plain, html] = [draw('DownloadList', props, locale), draw('DownloadList', withLook('DownloadList', props, 'gated'), locale)]
    expect(attributes(html, 'href').filter((href) => href === '#inquiry').length).toBeGreaterThan(
      attributes(plain, 'href').filter((href) => href === '#inquiry').length,
    )
    let said = textOf(html)
    for (const word of wordsOf(props)) said = said.replaceAll(word, '')
    expect(said).toMatch({ en: /inquir/i, 'zh-CN': /询盘|询价/, ar: /استفسار/ }[locale])
    expect(said).not.toMatch(/protect|locked|unlock|members|password|restricted|sign in|log in|受保护|锁定|解锁|会员|密码|登录|محمي|مقفل|كلمة المرور/i)
  })
})

describe('FactoryGallery carousel', () => {
  const html = (locale: (typeof LOCALES)[number]) => draw('FactoryGallery', withLook('FactoryGallery', content('FactoryGallery', locale), 'carousel'), locale)
  it('has a button back and one forward, named in the language of the page', () => {
    const names = LOCALES.map((locale) =>
      [...html(locale).matchAll(/<button\b[^>]*class="[^"]*carousel-(?:prev|next)[^"]*"[^>]*>/g)].map(([tag]) => {
        expect(tag).toContain('type="button"')
        return / aria-label="([^"]+)"/.exec(tag)?.[1] ?? ''
      }),
    )
    for (const [n, own] of names.entries()) {
      expect(own.filter(Boolean), LOCALES[n]).toHaveLength(2)
      expect(new Set(own).size, LOCALES[n]).toBe(2)
    }
    expect(names[1]?.join('')).toMatch(/\p{Script=Han}/u)
    expect(names[2]?.join('')).toMatch(/\p{Script=Arabic}/u)
  })
  it('brings the script of the carousel to the published page, and the other looks do not', () => {
    const script = (look: string) => {
      const site = publish([{ type: 'FactoryGallery', props: withLook('FactoryGallery', content('FactoryGallery', 'en'), look) }])
      return `${site.html('en')}${site.scripts}`.includes('.querySelectorAll(".carousel-slide")')
    }
    expect(['grid', 'masonry', 'before-after', 'carousel'].map(script)).toEqual([false, false, false, true])
  })
})

// ---------------------------------------------------------------- the site's own header and footer

describe('the header and footer of the site', () => {
  const LAYOUTS = [
    ['header', 'classic', 'centered', siteHeader],
    ['header', 'classic', 'split', siteHeader],
    ['footer', 'columns', 'compact', siteFooter],
    ['footer', 'columns', 'centered', siteFooter],
  ] as const
  const site = (part: 'header' | 'footer', layout: string) => publish([], themeWithLayout({ [part]: layout } as Partial<Theme['layout']>))

  it.each(LAYOUTS)('%s: against %s, %s keeps the same words, links and marks', (part, plain, layout, cut) => {
    const [before, now] = [site(part, plain), site(part, layout)]
    for (const locale of LOCALES) {
      const [a, b] = [cut(before.html(locale)), cut(now.html(locale))]
      expect(b).toContain(`data-layout="${layout}"`)
      expect(textOf(b).split(' ').sort(), locale).toEqual(textOf(a).split(' ').sort())
      for (const name of ['href', 'aria-label', 'aria-current', 'rel']) expect(attributes(b, name), `${locale} ${name}`).toEqual(attributes(a, name))
    }
  })

  it.each(LAYOUTS)('%s: %s has no rule for its layout, %s has', (part, plain, layout) => {
    const { css } = site(part, layout)
    const rule = (name: string) => new RegExp(`\\.site-${part}\\[data-layout="?${name}"?\\][^{}]*\\{[^}]`).test(css)
    expect([rule(plain), rule(layout)]).toEqual([false, true])
  })

  it('every one of the 14 themes says which layout it has', () => {
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    for (const theme of ALL_BUILTIN_THEMES) {
      const html = publish([], theme).html('en')
      expect(siteHeader(html), theme.id).toContain(`data-layout="${theme.layout.header}"`)
      expect(siteFooter(html), theme.id).toContain(`data-layout="${theme.layout.footer}"`)
    }
  })
})
