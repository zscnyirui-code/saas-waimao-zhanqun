// Each demo through the real compiler, as a site in four languages: every page is there, in its language and direction, in its
// own theme, with one form, the chosen motion, and no link that leads nowhere or to somebody else.
import type { Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { SITE_PAGE_KINDS } from '../src/builtin-site-templates.ts'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { type BuiltinDemo, buildPage, DEMO_IDS, DEMO_LOCALES, DEMO_ROUTES, type DemoLocale, demoCompileInput, flat, loadDemos } from './w2-demos-rules.ts'

const SAMPLE_WORDS: Record<DemoLocale, RegExp> = { en: /inquiry/i, 'zh-CN': /询盘/, 'zh-TW': /詢價|詢盤/, ar: /inquiry/i }

const fileOf = (kind: (typeof SITE_PAGE_KINDS)[number], locale: DemoLocale) =>
  [locale === 'en' ? '' : locale, DEMO_ROUTES[kind].slice(1), 'index.html'].filter(Boolean).join('/')

describe.each(DEMO_IDS)('%s compiled', (demoId) => {
  const compiled = async () => {
    const { demos, themes } = await loadDemos()
    const demo = demos.find((d) => d.id === demoId) as BuiltinDemo
    const theme = themes.find((t) => t.id === demo.themeId) as Theme
    return { demo, theme, files: compileStaticSiteRelease(demoCompileInput(demo, theme), FULL_BLOCK_REGISTRY).files }
  }

  it('is a whole site in four languages', async () => {
    const { demo, theme, files } = await compiled()
    const names = new Set(Object.keys(files))
    const css = Object.entries(files)
      .filter(([name]) => name.endsWith('.css'))
      .map(([, file]) => file.content)
      .join('\n')
    for (const color of [theme.tokens.color.primary, theme.tokens.color.background]) expect(css.toLowerCase()).toContain(color.toLowerCase())

    for (const locale of DEMO_LOCALES) {
      for (const kind of SITE_PAGE_KINDS) {
        const where = `${demoId} ${kind} ${locale}`
        const html = String(files[fileOf(kind, locale)]?.content ?? '')
        expect(html, where).toMatch(new RegExp(`<html[^>]*\\slang="${locale}"`))
        expect(/<html[^>]*\sdir="rtl"/.test(html), where).toBe(locale === 'ar')
        expect(html.match(/<h1[\s>]/g) ?? [], where).toHaveLength(1)
        const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
        if (kind === 'contact') expect(main, where).toMatch(SAMPLE_WORDS[locale])
        if (locale === 'zh-TW') expect(main, where).not.toMatch(/询盘|产品/)

        const page = buildPage(demo, kind, locale)
        for (const block of flat(page.content)) {
          const motion = (block.props as Record<string, unknown>)._motion
          if (motion === undefined) continue
          // a motion the section cannot carry falls back to its own: a demo must not ask for one
          // the first form of a page carries the id the inquiry links lead to
          const id = main.includes(` id="${block.props.id}"`) ? block.props.id : 'inquiry'
          const root = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(main)?.[0] ?? ''
          const drawn = /data-motion-preset="([^"]*)"/.exec(root)?.[1]
          expect(drawn ?? 'none', `${where} ${block.type}`).toBe(motion)
        }

        for (const [, address] of html.matchAll(/\s(?:href|src)="([^"]*)"/g) as Iterable<[string, string]>) {
          // example.com is the samples' own stand-in for a page of the merchant's
          if (/^(?:#|\?|data:|mailto:|tel:|https:\/\/example\.com\/|\/_api\/|\/starter-media\/cc0\/)/.test(address)) continue
          // a share button hands this page's own address to the network it is named after
          if (address.startsWith('https://') && address.includes(encodeURIComponent('https://demo.sites.platform.local/'))) continue
          const path = address.replace(/^https:\/\/demo\.sites\.platform\.local/, '').replace(/[?#].*$/, '')
          expect(path, `${where}: ${address} leads away from the demo`).toMatch(/^\/(?!\/)/)
          const file = path.replace(/^\/|\/$/g, '')
          expect(names.has(file) || names.has(file ? `${file}/index.html` : 'index.html'), `${where}: ${address} leads nowhere`).toBe(true)
        }
      }
    }
  }, 60_000)
})
