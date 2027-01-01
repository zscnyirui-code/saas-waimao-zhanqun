// @vitest-environment happy-dom
// Lane "large pages", L4: the published page of 500 parts. All its words and links are in the HTML; sections further down
// are drawn when they come near the window, with CSS alone; what would break by that is left out of it; small pages have none
// of it. Elements are counted, no time is measured.
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildT01Assets, buildT01LightingCompileInput } from '../src/builtin-template-t01.ts'
import type { CompileInput } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import type { CompiledReleaseArtifact } from '../src/types.ts'
import { countParts, LARGE, type LargeLocale, largePage, libraryPart, marksIn, type Part, pageOf, row, sectionOf } from './w2-large-page.ts'
import { drawnLater, type Rule, rulesOf, styled } from './w2-large-styles.ts'

const renderer = createStaticSiteRenderer()
const LOCALES: readonly LargeLocale[] = ['en', 'zh-CN']
const FILE = { en: 'index.html', 'zh-CN': 'zh-CN/index.html' } as const
const pictures = [...buildT01Assets().keys()]

/** The lighting template in two languages with this as its home page */
function siteWith(home: Record<LargeLocale, PageData>): CompileInput {
  const input = buildT01LightingCompileInput()
  const settings = { ...input.site.settings, locales: [...LOCALES], defaultLocale: 'en' as const }
  const pages = input.site.pages.map((page) => (page.type === 'HOME' ? { ...page, document: { ...(page.document as object), locales: home } } : page))
  return { ...input, site: { settings, pages } }
}
const publish = (home: Record<LargeLocale, PageData>) => renderer.compileStaticSiteRelease(siteWith(home))
const same = (page: PageData) => ({ en: page, 'zh-CN': page })

/** What a reader, a search engine or a browser without scripts finds in the page */
const written = (html: string) =>
  (/<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '').replace(/<(script|template|noscript)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '')
const fileOf = (artifact: CompiledReleaseArtifact, path: string) => {
  const content = artifact.files[path]?.content
  if (!content) throw new Error(`no file ${path}`)
  return content
}
function open(artifact: CompiledReleaseArtifact, path: string): { sections: Element[]; main: Element; rules: Rule[]; doc: Document } {
  const html = fileOf(artifact, path)
  // the sheets are read from the release; nothing is fetched and nothing runs
  const doc = new DOMParser().parseFromString(html.replace(/<link\b[^>]*>|<script\b[\s\S]*?<\/script>/g, ''), 'text/html')
  const main = doc.querySelector('main')
  if (!main) throw new Error('no main')
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)">/g)].map(([, href]) => fileOf(artifact, href as string))
  if (sheets.length === 0) throw new Error('no stylesheet')
  const rules = rulesOf([...sheets, ...[...doc.querySelectorAll('style')].map((style) => style.textContent ?? '')].join('\n'))
  return { doc, main, rules, sections: [...main.children] }
}

/** The page cut into pages of at most `size` parts, which the renderer has always drawn whole */
function cut(page: PageData, size: number): PageData[] {
  const out: PageData[] = []
  let held: PageData['content'] = []
  for (const block of page.content) {
    if (countParts({ ...page, content: [...held, block] }).total > size) {
      out.push({ ...page, content: held })
      held = []
    }
    held = [...held, block]
  }
  return [...out, { ...page, content: held }]
}

describe('a published page of 500 parts in two languages', () => {
  const pages = { en: largePage({ locale: 'en', pictures }), 'zh-CN': largePage({ locale: 'zh-CN', pictures }) }
  let built: CompiledReleaseArtifact | undefined
  const release = (): CompiledReleaseArtifact => {
    built ??= publish(pages)
    return built
  }

  it.each(LOCALES)(
    'has every text and every link that its parts have on small pages (%s)',
    (locale) => {
      expect(countParts(pages[locale]).total).toBe(LARGE)
      const pieces = cut(pages[locale], 90)
      const expected = new Set<string>()
      for (const piece of pieces) for (const mark of marksIn(written(fileOf(publish(same(piece)), 'index.html')))) expected.add(mark)
      // every part that has words of its own shows some; the others are spaces, lines, pictures and the containers themselves
      const parts = (marks: Iterable<string>) => [...new Set([...marks].map((mark) => mark.slice(1, 3)))].sort()
      expect(parts(expected).length).toBeGreaterThan(380)
      expect(parts(expected)).toEqual(parts(marksIn(JSON.stringify(pages[locale]))))
      expect([...expected].filter((mark) => mark.startsWith('u')).length).toBeGreaterThan(100)
      const found = marksIn(written(fileOf(release(), FILE[locale])))
      expect([...expected].filter((mark) => !found.has(mark))).toEqual([])
    },
    60_000,
  )

  it.each(LOCALES)('keeps within the budgets of every page: pictures sized and lazy, scripts small (%s)', (locale) => {
    expect(renderer.auditCompiledReleasePerformance(release(), FILE[locale]).violations).toEqual([])
  })

  it('leaves most sections undrawn until they come near the window, and keeps a remembered size for them', () => {
    const { sections, rules } = open(release(), 'index.html')
    expect(sections.length).toBeGreaterThan(250)
    const later = sections.filter((section) => drawnLater(section, rules))
    expect(later.length).toBeGreaterThan(sections.length * 0.6)
    const sizes = later.map((section) => styled(drawnLater(section, rules) as Element, rules, /^contain-intrinsic-(size|height|block-size)$/))
    // `auto` remembers the size once drawn; the length stands in before that
    expect([...new Set(sizes)].filter((size) => !/\bauto\b.*\d/.test(size ?? ''))).toEqual([])
  })

  it('draws the first sections at once', () => {
    const { sections, rules } = open(release(), 'index.html')
    expect(sections.slice(0, 4).map((section) => drawnLater(section, rules))).toEqual([null, null, null, null])
  })

  it('prints every section', () => {
    const { sections, rules } = open(release(), 'index.html')
    expect(sections.some((section) => drawnLater(section, rules, 'screen'))).toBe(true)
    expect(sections.filter((section) => drawnLater(section, rules, 'print')).length).toBe(0)
  })

  it('hides nothing from the search of the browser', () => {
    const { main, rules } = open(release(), 'index.html')
    expect(rules.filter((rule) => rule.values.get('content-visibility')?.startsWith('hidden'))).toEqual([])
    expect(main.querySelectorAll('[hidden="until-found"], main template').length).toBe(0)
  })

  it('moves as it would on small pages', () => {
    const moving = (html: string) => (html.match(/\sdata-motion-preset="[^"]+"/g) ?? []).sort()
    const pieces = cut(pages.en, 90).flatMap((piece) => moving(written(fileOf(publish(same(piece)), 'index.html'))))
    expect(pieces.length).toBeGreaterThan(50)
    expect(moving(written(fileOf(release(), 'index.html')))).toEqual(pieces.sort())
  }, 60_000)
})

describe('a long page with sections that must be drawn at once', () => {
  // far below the first screens, each of them between plain sections
  const special: Part[] = [
    libraryPart('InquiryForm', 1, 'en'),
    libraryPart('ContactForm', 2, 'en'),
    ...[0, 1, 2].map((look) => libraryPart('Subscribe', 10 + look, 'en', look)),
    ...[0, 1, 2, 3, 4, 5, 6].map((look) => libraryPart('OverlayPanel', 20 + look, 'en', look)),
    ...[0, 1, 2, 3, 4, 5, 6].map((look) => libraryPart('Consult', 30 + look, 'en', look)),
    ...[0, 1, 2, 3, 4, 5].map((look) => libraryPart('Purchase', 40 + look, 'en', look)),
    // the merchant named this section so that links can lead to it
    { ...sectionOf('named', [{ type: 'Heading', props: { id: 'the-words', _v: 1, text: 'Target', level: 'h2', align: 'start' } }]) },
  ]
  ;(special.at(-1) as Part).props.anchor = 'delivery-times'
  // the first one leads to the inquiry form
  const content = [libraryPart('CtaBanner', 0, 'en'), ...row(60, 'before'), ...special.flatMap((part, n) => [part, ...row(8, `between-${n}`)])]
  let opened: ReturnType<typeof open> | undefined
  const page = (): ReturnType<typeof open> => {
    opened ??= open(publish(same(pageOf(...content))), 'index.html')
    return opened
  }
  const inPage = (selector: string) => [...page().main.querySelectorAll(selector)]
  const lateOnes = (elements: Element[]) => elements.filter((element) => drawnLater(element, page().rules)).map((element) => element.outerHTML.slice(0, 120))

  it('still leaves the plain sections between them for later', () => {
    const plain = page().sections.filter((section) => /^(before-[2-5]\d|between-)/.test(section.id || section.firstElementChild?.id || ''))
    expect(plain.length).toBeGreaterThan(150)
    expect(plain.filter((section) => drawnLater(section, page().rules)).length).toBeGreaterThan(plain.length * 0.9)
  })

  it('draws the sections with forms, so that a mistake is shown where it was made', () => {
    expect(inPage('form').length).toBeGreaterThan(4)
    expect(lateOnes(inPage('form'))).toEqual([])
  })

  it('draws the sections that hold a window or a pop-up: undrawn, they could not be opened', () => {
    expect(inPage('dialog, [popover]').length).toBeGreaterThan(1)
    expect(lateOnes(inPage('dialog, [popover]'))).toEqual([])
  })

  it('draws the sections with parts that stick to the window or stand fixed in it', () => {
    const fixed = (element: Element) =>
      page().rules.some((rule) => /^(sticky|fixed|-webkit-sticky)/.test(rule.values.get('position') ?? '') && element.matches(rule.selector))
    const found = inPage('*').filter(fixed)
    expect(found.length).toBeGreaterThan(0)
    expect(lateOnes(found)).toEqual([])
  })

  it('draws the sections a link can lead to: the inquiry form, and every section the merchant named', () => {
    const inquiry = page().doc.getElementById('inquiry')
    expect(inPage('a[href="#inquiry"]').length).toBeGreaterThan(0)
    expect(page().main.contains(inquiry)).toBe(true)
    const named = page().doc.getElementById('delivery-times')
    expect(named?.textContent).toBe('Target')
    expect(lateOnes([inquiry, named] as Element[])).toEqual([])
  })
})

describe('a small page stays as it is', () => {
  it('no page of a template leaves a section for later', () => {
    const artifact = renderer.compileStaticSiteRelease(buildT01LightingCompileInput())
    const pages = Object.keys(artifact.files).filter((path) => path.endsWith('.html') && artifact.files[path]?.content.includes('class="site-main"'))
    expect(pages.length).toBeGreaterThan(20)
    for (const path of pages) {
      const { main, rules } = open(artifact, path)
      expect([path, [...main.querySelectorAll('*')].filter((element) => styled(element, rules, /^content-visibility$/) !== undefined).length]).toEqual([
        path,
        0,
      ])
    }
  }, 60_000)

  it('the sections of the demo home page are written as before', () => {
    const html = fileOf(renderer.compileStaticSiteRelease(buildDemoCompileInput()), 'index.html')
    expect(html.match(/<main\b[^>]*>/)?.[0]).toBe('<main id="main-content" class="site-main">')
    const { sections } = open(renderer.compileStaticSiteRelease(buildDemoCompileInput()), 'index.html')
    expect(sections.map((section) => (section.cloneNode(false) as Element).outerHTML)).toEqual([
      '<section id="demo-home-hero" class="block-hero hero-full-bleed align-start" data-motion-preset="reveal-mask"></section>',
      '<section id="inquiry" class="block-inquiry-form" data-block-id="demo-home-inquiry" data-motion-preset="fade-up"></section>',
    ])
  })
})
