// Lane "large pages", L5: a page loads the script parts of the blocks on it and no others. The locked tests of the site
// script stay true beside this: a page names at most one file /assets/site.<hash>.js, and what belongs to every page of a
// site (the forms and the links to them, the search, the language menu, the consent bar) may stay in that file.
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { DEFAULT_SITE_MOTION, type PageData, type SitePageInput, type SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import type { CompileInput } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { compileIncrementalSiteRelease } from '../src/incremental.ts'
import { createStaticSiteRenderer } from '../src/index.ts'
import type { CompiledReleaseArtifact } from '../src/types.ts'
import { libraryPart, type Part, pageOf, row, sectionOf } from './w2-large-page.ts'

const renderer = createStaticSiteRenderer()
const PHOTO = '00000000-0000-4000-8000-00000000e400'
const photo = { id: PHOTO, publicPath: '/assets/photo-1.webp', width: 800, height: 600, altText: 'Photo', contentSha256: 'a'.repeat(64) }

const gallery = (id: string, props: object = {}): Part => ({
  type: 'FactoryGallery',
  props: { ...libraryPart('FactoryGallery', 1, 'en', 0, [PHOTO]).props, id, ...props },
})
const look = (type: string, id: string, variant: string, more: object = {}): Part => {
  const part = libraryPart(type, 1, 'en', 0, [PHOTO])
  return { type, props: { ...part.props, id, _variant: variant, ...more } }
}
const plain = (type: string, id: string, more: object = {}): Part => {
  const part = libraryPart(type, 1, 'en', 0, [PHOTO])
  return { type, props: { ...part.props, id, ...more } }
}
const VIDEO = { provider: 'youtube', videoId: 'dQw4w9WgXcQ' }

/** One block of each kind that needs a script of its own, and the words only that part of the script says */
const KINDS: Record<string, { block: Part; says: string }> = {
  carousel: { block: gallery('b-carousel', { _variant: 'carousel' }), says: '[data-carousel-scroll]' },
  tabs: { block: plain('Tabs', 'b-tabs'), says: '[data-tab-list]' },
  video: { block: plain('Video', 'b-video', { video: VIDEO }), says: '[data-video-trigger]' },
  window: { block: look('Consult', 'b-window', 'modal'), says: '[data-dialog-open]' },
  subscribe: { block: plain('Subscribe', 'b-subscribe'), says: 'form[data-subscribe-form]' },
  filter: { block: look('Catalog', 'b-filter', 'filter-sidebar'), says: 'form[data-catalog-filter]' },
  basket: { block: plain('InquiryCart', 'b-basket'), says: '[data-inquiry-cart]' },
}
const OWN = Object.entries(KINDS).map(([kind, { says }]) => [kind, says] as const)
const FORM = 'form[data-inquiry-form]'

const uuid = (n: number) => `00000000-0000-4000-8000-${(0xe500 + n).toString(16).padStart(12, '0')}`
const extra = (n: number, route: string, en: PageData, zh: PageData = en): SitePageInput =>
  ({ id: uuid(n), type: 'CUSTOM', route, document: { schemaVersion: 1, locales: { en, 'zh-CN': zh } } }) as unknown as SitePageInput
const words = pageOf(...row(3))

/** The demo site with these pages beside its own; one language means that nothing in the frame of a page needs a script */
function site(pages: readonly SitePageInput[], { languages = 1, settings = {} }: { languages?: 1 | 2; settings?: Partial<SiteSettings> } = {}): CompileInput {
  const demo = buildDemoCompileInput()
  const locales = languages === 1 ? (['en'] as const) : (['en', 'zh-CN'] as const)
  return {
    ...demo,
    assets: new Map([...demo.assets, [photo.id, photo]]),
    site: { settings: { ...demo.site.settings, defaultLocale: 'en', locales: [...locales], ...settings }, pages: [...demo.site.pages, ...pages] },
  }
}
const everyKind = Object.values(KINDS).map(({ block }, n) => extra(n, `/kind-${n}`, pageOf(...row(2), block)))
const fileOf = (kind: string, language = '') => `${language}kind-${Object.keys(KINDS).indexOf(kind)}/index.html`

const html = (artifact: CompiledReleaseArtifact, path: string): string => {
  const content = artifact.files[path]?.content
  if (!content) throw new Error(`no page ${path}`)
  return content
}
/** The scripts a page names, each with its text; a name without a file is a broken page */
const scriptsOf = (artifact: CompiledReleaseArtifact, path: string) =>
  [...html(artifact, path).matchAll(/<script\b[^>]*\ssrc="\/([^"]+)"/g)].map(([, name]) => {
    const file = artifact.files[name as string]
    if (!file) throw new Error(`${path} names ${name}, which is not in the release`)
    return { name: name as string, text: file.content }
  })
const codeOf = (artifact: CompiledReleaseArtifact, path: string) =>
  scriptsOf(artifact, path)
    .map((script) => script.text)
    .join('\n')
const namesOf = (artifact: CompiledReleaseArtifact, path: string) => scriptsOf(artifact, path).map((script) => script.name)
const said = (artifact: CompiledReleaseArtifact, path: string) => {
  const code = codeOf(artifact, path)
  return OWN.filter(([, says]) => code.includes(says)).map(([kind]) => kind)
}
const zipped = (text: string) => gzipSync(Buffer.from(text, 'utf8')).byteLength

/** Compiled by the first test that looks at it, so that a refusal is that test's failure */
function once(input: () => CompileInput): () => CompiledReleaseArtifact {
  let artifact: CompiledReleaseArtifact | undefined
  return () => {
    artifact ??= renderer.compileStaticSiteRelease(input())
    return artifact
  }
}

describe('a page without interactive blocks', () => {
  it('loads none of their code, not even the code for forms, when nothing around it needs a script either', () => {
    const artifact = renderer.compileStaticSiteRelease(site([...everyKind, extra(50, '/words', words)]))
    for (const path of ['words/index.html', 'privacy/index.html', 'terms/index.html']) {
      expect([path, said(artifact, path)]).toEqual([path, []])
      expect(codeOf(artifact, path)).not.toContain(FORM)
      expect(codeOf(artifact, path)).not.toContain('data-search-form')
    }
  })

  it('with a language menu in its frame it loads the menu, and still none of the blocks of other pages', () => {
    const artifact = renderer.compileStaticSiteRelease(site([...everyKind, extra(50, '/words', words)], { languages: 2 }))
    for (const path of ['words/index.html', 'zh-CN/words/index.html', 'privacy/index.html', 'inquiry/index.html']) {
      if (path === 'inquiry/index.html' && !artifact.files[path]) continue
      expect(codeOf(artifact, path)).toContain('[data-lang-select]')
      expect([path, said(artifact, path)]).toEqual([path, []])
    }
  })

  it('still moves: what its sections show on the way in is loaded as before', () => {
    const artifact = renderer.compileStaticSiteRelease(site([extra(50, '/words', pageOf(plain('FeatureStrip', 'f1'), plain('Faq', 'f2')))]))
    expect(html(artifact, 'words/index.html')).toContain('data-motion-preset=')
    expect(html(artifact, 'words/index.html')).toContain('<meta name="site-motion-layer"')
    expect(codeOf(artifact, 'words/index.html')).toContain('site-motion-layer')
  })

  it('on a site that switched motion off it names no script at all', () => {
    const artifact = renderer.compileStaticSiteRelease(
      site([...everyKind, extra(50, '/words', words)], { settings: { motion: { ...DEFAULT_SITE_MOTION, enabled: false } } }),
    )
    expect(namesOf(artifact, 'words/index.html')).toEqual([])
    expect(namesOf(artifact, 'index.html')).toHaveLength(1)
  })
})

describe('a page with an interactive block', () => {
  const releases = { 1: once(() => site(everyKind, { languages: 1 })), 2: once(() => site(everyKind, { languages: 2 })) }

  it.each(Object.keys(KINDS))('gets the code of its own block and of no other: %s', (kind) => {
    for (const [languages, prefix] of [
      [1, ''],
      [2, ''],
      [2, 'zh-CN/'],
    ] as const) {
      const artifact = releases[languages]()
      expect([prefix, said(artifact, fileOf(kind, prefix))]).toEqual([prefix, [kind]])
      expect(namesOf(artifact, fileOf(kind, prefix))).toHaveLength(1)
    }
  })

  it('finds the code for a block that stands deep inside others', () => {
    const inside = sectionOf('outer', [
      {
        type: 'Columns',
        props: { id: 'mid', _v: 1, ratio: '1:1', stackOrder: 'first', first: [sectionOf('inner', [KINDS.tabs?.block as Part])], second: [], third: [] },
      },
    ])
    const artifact = renderer.compileStaticSiteRelease(site([extra(60, '/deep', pageOf(inside))]))
    expect(said(artifact, 'deep/index.html')).toEqual(['tabs'])
  })

  it('each language of a page goes by its own blocks', () => {
    const page = extra(61, '/own', pageOf(...row(2), KINDS.tabs?.block as Part), words)
    const artifact = renderer.compileStaticSiteRelease(site([page], { languages: 2 }))
    expect([said(artifact, 'own/index.html'), said(artifact, 'zh-CN/own/index.html')]).toEqual([['tabs'], []])
  })

  it('has forms that are sent by the script, and consent that waits for an answer, on every page that shows them', () => {
    const analytics = { ga4MeasurementId: 'G-TEST123456' }
    const artifact = renderer.compileStaticSiteRelease(site([...everyKind, extra(50, '/words', words)], { settings: { analytics } }))
    for (const [path, { content }] of Object.entries(artifact.files)) {
      if (!path.endsWith('.html')) continue
      if (content.includes('data-inquiry-form=')) expect([path, codeOf(artifact, path).includes(FORM)]).toEqual([path, true])
      if (content.includes('data-cookie-consent-banner')) expect([path, codeOf(artifact, path).includes('G-TEST123456')]).toEqual([path, true])
    }
    expect(html(artifact, 'words/index.html')).toContain('data-cookie-consent-banner')
  })
})

describe('files that can be kept', () => {
  const tabs = KINDS.tabs?.block as Part
  const video = KINDS.video?.block as Part
  const shared = once(() =>
    site(
      [
        extra(70, '/tabs-a', pageOf(...row(2), tabs)),
        extra(71, '/tabs-b', pageOf(tabs, ...row(9, 'other'), { ...tabs, props: { ...tabs.props, id: 'again' } })),
        extra(72, '/both-a', pageOf(tabs, video)),
        extra(73, '/both-b', pageOf(video, ...row(4), tabs)),
        extra(74, '/words-a', words),
        extra(75, '/words-b', pageOf(...row(7, 'more'))),
      ],
      { languages: 2 },
    ),
  )
  const name = (path: string) => namesOf(shared(), `${path}/index.html`)

  it('pages with the same needs name the same file, whatever else is on them, in either order and language', () => {
    for (const kind of ['tabs', 'both', 'words']) {
      expect(name(`${kind}-a`)).toHaveLength(1)
      expect([name(`${kind}-b`), name(`zh-CN/${kind}-a`), name(`zh-CN/${kind}-b`)]).toEqual([name(`${kind}-a`), name(`${kind}-a`), name(`${kind}-a`)])
    }
    expect(new Set([...name('tabs-a'), ...name('both-a'), ...name('words-a')]).size).toBe(3)
  })

  it('the name of a file is the hash of its text, and no file lies in the release that no page names', () => {
    const named = new Set<string>()
    for (const path of Object.keys(shared().files)) {
      if (!path.endsWith('.html')) continue
      for (const script of scriptsOf(shared(), path)) {
        named.add(script.name)
        if (script.name.startsWith('assets/site.'))
          expect(script.name).toBe(`assets/site.${createHash('sha256').update(script.text).digest('hex').slice(0, 12)}.js`)
      }
    }
    // one may: the file the artifact itself names, which the locked tests read
    const files = Object.keys(shared().files).filter((path) => /^assets\/site\..*\.js$/.test(path) && !named.has(path))
    expect(files.filter((path) => path !== shared().hashedInteractiveJsPath)).toEqual([])
  })

  it('another block on one page leaves the file of the others as it was', () => {
    const before = renderer.compileStaticSiteRelease(site([extra(70, '/one', pageOf(tabs)), extra(71, '/two', pageOf(tabs))]))
    const after = renderer.compileStaticSiteRelease(site([extra(70, '/one', pageOf(tabs)), extra(71, '/two', pageOf(tabs, video))]))
    expect(namesOf(after, 'one/index.html')).toEqual(namesOf(before, 'one/index.html'))
    expect(namesOf(after, 'two/index.html')).not.toEqual(namesOf(before, 'two/index.html'))
  })

  it('a release made from the last one is the same as one made anew, when a page gains or loses its only such block', () => {
    const one = site([extra(70, '/one', pageOf(tabs)), extra(71, '/two', pageOf(video)), extra(72, '/three', words)], { languages: 2 })
    const two = site([extra(70, '/one', words), extra(71, '/two', pageOf(video)), extra(72, '/three', pageOf(tabs, ...row(2)))], { languages: 2 })
    for (const [from, to] of [
      [one, two],
      [two, one],
    ] as const) {
      const anew = renderer.compileStaticSiteRelease(to)
      const made = compileIncrementalSiteRelease(renderer.compileStaticSiteRelease(from), from, to, renderer.fullBlockRegistry)
      expect(made.artifact).toEqual(anew)
      // and nothing a page names is missing
      for (const path of Object.keys(made.artifact.files)) if (path.endsWith('.html')) scriptsOf(made.artifact, path)
    }
  })
})

describe('the script budget', () => {
  const release = once(() => site([...everyKind, extra(50, '/words', words), extra(51, '/all', pageOf(...Object.values(KINDS).map(({ block }) => block)))]))

  it('counts what each page loads, not what the site has', () => {
    for (const path of ['words/index.html', 'all/index.html', 'index.html', fileOf('tabs'), fileOf('video')]) {
      const loads = scriptsOf(release(), path).reduce((sum, script) => sum + zipped(script.text), 0)
      expect([path, renderer.auditCompiledReleasePerformance(release(), path).compressedScriptBytes]).toEqual([path, loads])
    }
    const bytes = (path: string) => renderer.auditCompiledReleasePerformance(release(), path).compressedScriptBytes
    expect(bytes('words/index.html')).toBeLessThan(bytes(fileOf('tabs')))
    expect(bytes(fileOf('tabs'))).toBeLessThan(bytes('all/index.html'))
  })

  it('holds for a page with every interactive block, and refuses the page whose own file is too large', () => {
    expect(said(release(), 'all/index.html').sort()).toEqual(Object.keys(KINDS).sort())
    const all = renderer.auditCompiledReleasePerformance(release(), 'all/index.html')
    expect(all.compressedScriptBytes).toBeLessThanOrEqual(70 * 1024)
    expect(all.violations.filter((violation) => /script/i.test(violation))).toEqual([])

    const [name] = namesOf(release(), fileOf('video'))
    const noise = Array.from({ length: 2600 }, (_, n) => createHash('sha256').update(`chunk-${n}`).digest('base64')).join('\n')
    const heavy = { ...release(), files: { ...release().files, [name as string]: { content: noise, contentType: 'application/javascript; charset=utf-8' } } }
    const over = renderer.auditCompiledReleasePerformance(heavy, fileOf('video'))
    expect(over.withinBudget).toBe(false)
    expect(over.violations.join()).toMatch(/Compressed script bytes \(\d+\) exceed budget \(71680\)/)
    expect(renderer.auditCompiledReleasePerformance(heavy, fileOf('tabs')).violations.join()).not.toMatch(/exceed budget/)
  })
})
