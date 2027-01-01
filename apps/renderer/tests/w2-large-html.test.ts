// @vitest-environment happy-dom
// Lane "large pages", L4: the published page of 500 parts. All its words and links are in the HTML, every section is drawn as
// on a short page, and the page has no style a short one lacks: sections left undrawn until they come near broke jumps, Back,
// `#inquiry`, margins and the accessibility tree. Photos far down load late. One test compares two times taken in one run.
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildT01Assets, buildT01LightingCompileInput } from '../src/builtin-template-t01.ts'
import type { CompileInput } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import type { CompiledReleaseArtifact } from '../src/types.ts'
import { countParts, LARGE, LARGE_TYPES, type LargeLocale, largePage, libraryPart, marksIn, type Part, pageOf, row, sectionOf } from './w2-large-page.ts'
import { drawnLater, leftUndrawn, type Rule, rulesOf } from './w2-large-styles.ts'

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

  it('draws every section at once, on screen and in print', () => {
    const { sections, rules } = open(release(), 'index.html')
    expect(sections.length).toBeGreaterThan(250)
    for (const medium of ['screen', 'print'] as const) expect(sections.filter((section) => drawnLater(section, rules, medium)).length).toBe(0)
  })

  it('has no file that leaves anything undrawn: no page, no stylesheet, no script', () => {
    const files = Object.entries(release().files)
    expect(files.filter(([path]) => path.endsWith('.css')).length).toBeGreaterThan(0)
    expect(files.filter(([, file]) => /content-visibility|contentVisibility/.test(file.content)).map(([path]) => path)).toEqual([])
  })

  it('hides nothing from the search of the browser', () => {
    const { main } = open(release(), 'index.html')
    expect(main.querySelectorAll('[hidden="until-found"], main template').length).toBe(0)
  })

  it.each(LOCALES)('loads the photo at the top at once and every photo below it late (%s)', (locale) => {
    // a small logo of a partner is no photo; the budgets of every page leave those out too
    const photos = [...open(release(), FILE[locale]).main.querySelectorAll('img:not([data-brand-logo])')]
    const top = photos.filter((photo) => photo.closest('#part-0'))
    expect(top[0]?.getAttribute('fetchpriority')).toBe('high')
    expect(top[0]?.hasAttribute('loading')).toBe(false)
    const below = photos.filter((photo) => !photo.closest('#part-0'))
    expect(below.length).toBeGreaterThan(100)
    expect(below.filter((photo) => photo.getAttribute('loading') !== 'lazy').map((photo) => photo.outerHTML)).toEqual([])
    expect(below.filter((photo) => photo.getAttribute('fetchpriority') === 'high').length).toBe(0)
  })

  it('moves as it would on small pages', () => {
    const moving = (html: string) => (html.match(/\sdata-motion-preset="[^"]+"/g) ?? []).sort()
    const pieces = cut(pages.en, 90).flatMap((piece) => moving(written(fileOf(publish(same(piece)), 'index.html'))))
    expect(pieces.length).toBeGreaterThan(50)
    expect(moving(written(fileOf(release(), 'index.html')))).toEqual(pieces.sort())
  }, 60_000)
})

// Each page as a head, a middle and an end. The head and the end stand on every short page too, so that the first photo, the
// first motion and the place of `#inquiry` are the same there.
interface Shape {
  head: Part[]
  middle: Part[]
  end: Part[]
  /** how many blocks of the middle one short page takes */
  piece: number
}
const hero = () => libraryPart('Hero', 0, 'en', 0, pictures)
const mixed = (from: number, count: number, types: readonly string[] = LARGE_TYPES): Part[] =>
  Array.from({ length: count }, (_, n) => libraryPart(types[n % types.length] as string, from + n, 'en', Math.floor(n / types.length), pictures))
const SHAPES: Record<string, () => Shape> = {
  '500 parts side by side': () => ({ head: [hero(), libraryPart('InquiryForm', 1, 'en')], middle: mixed(2, 498), end: [], piece: 20 }),
  '500 parts in 36 sections': () => {
    const parts = mixed(3, 462)
    return {
      head: [sectionOf('room-0', [hero(), libraryPart('InquiryForm', 1, 'en')])],
      middle: Array.from({ length: 35 }, (_, n) =>
        sectionOf(`room-${n + 1}`, parts.slice(Math.floor((n * parts.length) / 35), Math.floor(((n + 1) * parts.length) / 35))),
      ),
      end: [],
      piece: 2,
    }
  },
  '500 parts with a named section, forms, a header and a footer among them': () => {
    const plain = ['RichText', 'Image', 'Faq', 'FeatureStrip', 'Heading', 'CtaBanner']
    const named = sectionOf('named', [libraryPart('Heading', 690, 'en')])
    named.props.anchor = 'delivery-times'
    return {
      head: [hero()],
      middle: [
        ...mixed(1, 200, plain),
        libraryPart('Header', 691, 'en'),
        named,
        libraryPart('Subscribe', 692, 'en'),
        libraryPart('Footer', 693, 'en'),
        ...mixed(201, 293, plain),
      ],
      end: [libraryPart('InquiryForm', 694, 'en')],
      piece: 20,
    }
  },
}

describe.each(Object.keys(SHAPES))('a page of %s', (name) => {
  const { head, middle, end, piece } = (SHAPES[name] as () => Shape)()
  const page = pageOf(...head, ...middle, ...end)
  const publishOne = (content: Part[]) => publish(same(pageOf(...content)))
  const mainOf = (artifact: CompiledReleaseArtifact) => /<main\b[^>]*>([\s\S]*)<\/main>/.exec(fileOf(artifact, 'index.html'))?.[1] ?? ''
  let built: CompiledReleaseArtifact | undefined
  const long = (): CompiledReleaseArtifact => {
    built ??= publish(same(page))
    return built
  }

  it('is a page of 500 parts', () => {
    expect(countParts(page).total).toBe(LARGE)
    if (name.includes('36')) expect(page.content).toHaveLength(36)
  })

  it('leaves nothing undrawn, in the page or in a stylesheet', () => {
    const files = Object.entries(long().files).filter(([path]) => /\.(css|html)$/.test(path))
    expect(files.length).toBeGreaterThan(1)
    expect(files.flatMap(([path, file]) => leftUndrawn(file.content).map((style) => `${path} ${style}`))).toEqual([])
  })

  it('has no style of its own that a page of 5 parts lacks', () => {
    const short = publishOne([hero(), libraryPart('RichText', 1, 'en'), libraryPart('Image', 2, 'en', 0, pictures), ...end, ...row(2)].slice(0, 5))
    const shell = (artifact: CompiledReleaseArtifact) => {
      const html = fileOf(artifact, 'index.html')
      const around = html.replace(/(<main\b[^>]*>)[\s\S]*<\/main>/, '$1')
      return {
        styles: html.match(/<style\b[\s\S]*?<\/style>/g) ?? [],
        sheets: [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="\/([^"]+)"[^>]*>/g)].map(([, href]) => fileOf(artifact, href as string)),
        // the page, its body and its main part, with their classes and style attributes
        frame: (around.match(/<(html|body|main)\b[^>]*>/g) ?? []).map((tag) => tag.replace(/ itemscope itemtype="[^"]*"/, '')),
      }
    }
    expect(shell(short).sheets).toHaveLength(1)
    expect(shell(long()).styles).toEqual(shell(short).styles)
    expect(shell(long()).frame).toEqual(shell(short).frame)
    expect(shell(long()).sheets.map((sheet, n) => sheet === shell(short).sheets[n])).toEqual([true])
  })

  it('has its sections byte for byte as the same sections stand on short pages', () => {
    const before = mainOf(publishOne([...head, ...row(1, 'cut'), ...end])).split(/<h3 id="cut-0"[\s\S]*?<\/h3>/) as [string, string]
    expect(before).toHaveLength(2)
    const expected: string[] = []
    for (let from = 0; from < middle.length; from += piece) {
      const main = mainOf(publishOne([...head, ...middle.slice(from, from + piece), ...end]))
      expect([main.startsWith(before[0]), main.endsWith(before[1])]).toEqual([true, true])
      expected.push(main.slice(before[0].length, main.length - before[1].length))
    }
    const wanted = (before[0] + expected.join('\n') + before[1]).split('\n')
    const found = mainOf(long()).split('\n')
    expect(found.flatMap((line, n) => (line === wanted[n] ? [] : [[line.slice(0, 200), wanted[n]?.slice(0, 200)]])).slice(0, 5)).toEqual([])
    expect(found.length).toBe(wanted.length)
  }, 60_000)
})

it('250 named sections with grids of 48 products take at most about twice the time of the same page without names', () => {
  const ids = Array.from({ length: 48 }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
  const products = ids.map((id, n) => ({
    id,
    name: `Lamp ${n}`,
    summary: 'IP65',
    detailHref: '/products/dl-12',
    image: { assetId: pictures[n % pictures.length] as string },
  }))
  const siteOf = (named: boolean) => {
    const sections = Array.from({ length: 250 }, (_, n) => {
      const grid = { source: { kind: 'manual', productIds: ids }, columns: 4, limit: 48, showInquiryButton: true }
      const section = sectionOf(`room-${n}`, [{ type: 'ProductGrid', props: { id: `grid-${n}`, _v: 1, ...grid } }])
      if (named) section.props.anchor = `place-${n}`
      return section
    })
    expect(countParts(pageOf(...sections)).total).toBe(LARGE)
    return { ...siteWith(same(pageOf(...sections))), products }
  }
  const sites = { plain: siteOf(false), named: siteOf(true) }
  const best = { plain: Number.POSITIVE_INFINITY, named: Number.POSITIVE_INFINITY }
  // in turn and five times, so that a busy moment of the machine meets both. Names that cost nothing give about 1; a search
  // through the page for every name gave about 3
  for (let run = 0; run < 5; run++) {
    for (const kind of ['plain', 'named'] as const) {
      const start = performance.now()
      const html = fileOf(renderer.compileStaticSiteRelease(sites[kind]), 'index.html')
      best[kind] = Math.min(best[kind], performance.now() - start)
      expect(html.match(/data-product-id="/g)).toHaveLength(250 * 48)
      expect(html.match(/ id="place-\d+"/g) ?? []).toHaveLength(kind === 'named' ? 250 : 0)
    }
  }
  expect(best.named / best.plain, `named ${Math.round(best.named)} ms, plain ${Math.round(best.plain)} ms`).toBeLessThan(2)
}, 120_000)

describe('a long page with sections that broke when they were not drawn at once', () => {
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

  it('draws the plain sections between them at once too', () => {
    const plain = page().sections.filter((section) => /^(before-[2-5]\d|between-)/.test(section.id || section.firstElementChild?.id || ''))
    expect(plain.length).toBeGreaterThan(150)
    expect(lateOnes(plain)).toEqual([])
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
      expect([path, [...main.querySelectorAll('*')].filter((element) => drawnLater(element, rules)).length]).toEqual([path, 0])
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
