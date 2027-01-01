// The steps of OemProcess are numbered by where they stand: a buyer reads 1, 2, 3 whatever number is stored with a step.
// The stored numbers stay as they are. Each look, each language, each container, and the steps left after the examples go.
import { type PageData, SITESPEC_SCHEMA_VERSION } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type BlockRenderContext, renderBlock } from '../src/block-html.ts'
import { type CompileInput, compileSinglePageForLocale, compileStaticSiteRelease, prepareCompilePlan } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { compileIncrementalSiteRelease } from '../src/index.ts'
import { draw, type Props, THEME, textOf } from './w2-styles-fixture.ts'

const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
type Locale = (typeof LOCALES)[number]
const LOOKS = ['numbered', 'vertical', 'cards', 'arrows'] as const

const WORDS: Record<Locale, { title: string; steps: readonly string[]; text: string }> = {
  en: { title: 'Your own design', steps: ['Drawing', 'Sample', 'Packing', 'Shipping'], text: 'We check it with you.' },
  'zh-CN': { title: '定制流程', steps: ['图纸', '样品', '包装', '发货'], text: '我们与您核对。' },
  'zh-TW': { title: '訂製流程', steps: ['圖面', '樣品', '包裝', '出貨'], text: '我們與您核對。' },
  ar: { title: 'تصميمك الخاص', steps: ['الرسم', 'العينة', 'التغليف', 'الشحن'], text: 'نراجعها معك.' },
}
/** The description a step is created with: a step that still has it is an example, and is not published */
const EXAMPLE = (FULL_BLOCK_REGISTRY.get('OemProcess')?.defaults as { steps: { description: string }[] }).steps[0]?.description as string

type Stored = number | undefined
const oem = (locale: Locale, numbers: readonly Stored[], own: Props = {}): Props => ({
  title: WORDS[locale].title,
  layoutStyle: 'horizontal',
  showLeadTime: false,
  steps: numbers.map((stepNumber, n) => ({
    ...(stepNumber === undefined ? {} : { stepNumber }),
    title: WORDS[locale].steps[n],
    description: WORDS[locale].text,
  })),
  ...own,
})
/** What a buyer reads at the head of each step, one list for each section of steps */
const heads = (html: string): string[][] =>
  [...html.matchAll(/<section\b[^>]*\bblock-oem\b[\s\S]*?<\/section>/g)].map(([section]) =>
    [...section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(([, item = '']) => textOf(/<strong\b[^>]*>([\s\S]*?)<\/strong>/.exec(item)?.[1] ?? '')),
  )
const inOrder = (locale: Locale, count: number, from = 0) => WORDS[locale].steps.slice(from, from + count).map((title, n) => `${n + 1}. ${title}`)

const STORED: [what: string, numbers: Stored[]][] = [
  ['the first was deleted', [2, 3, 4]],
  ['one in the middle was deleted', [1, 3, 4]],
  ['two were swapped', [2, 1, 3]],
  ['all stand in reverse', [4, 3, 2, 1]],
  ['numbers are there twice', [1, 1, 20, 20]],
  ['one has none', [1, undefined, 3]],
  ['none has one', [undefined, undefined]],
  ['one step alone', [7]],
]

// ---------------------------------------------------------------- the block itself

describe.each(LOCALES)('in %s', (locale) => {
  describe.each(LOOKS)('the look %s', (look) => {
    it.each(STORED)('reads 1, 2, 3 when %s', (_what, numbers) => {
      const html = draw('OemProcess', { ...oem(locale, numbers), _variant: look }, locale as never)
      expect(heads(html)).toEqual([inOrder(locale, numbers.length)])
    })

    it('draws steps that were in order as before, to the byte', () => {
      const { title, steps, text } = WORDS[locale]
      const items = steps.map((step, n) => `<li><strong>${n + 1}. ${step}</strong><p>${text}</p></li>`).join('')
      const html = draw('OemProcess', { ...oem(locale, [1, 2, 3, 4]), _variant: look }, locale as never)
      const own = look === 'numbered' ? '' : ` oem-${look}`
      expect(html).toBe(`<section id="own" class="block-oem container${own}"><h2>${title}</h2><ol>${items}</ol></section>`)
    })
  })
})

it('the looks tested here are the looks the block has', () => {
  expect(FULL_BLOCK_REGISTRY.get('OemProcess')?.variants).toEqual([...LOOKS])
})

it('a block without a chosen look is numbered the same way', () => {
  expect(heads(draw('OemProcess', oem('en', [3, 1])))).toEqual([inOrder('en', 2)])
})

it('ten steps, the most there can be, end with 10', () => {
  const steps = Array.from({ length: 10 }, (_, n) => ({ stepNumber: 20 - n, title: `Part ${'abcdefghij'[n]}`, description: 'Words' }))
  expect(heads(draw('OemProcess', oem('en', [], { steps })))).toEqual([steps.map(({ title }, n) => `${n + 1}. ${title}`)])
})

it('the words of a step stay escaped beside its number', () => {
  const steps = [
    { stepNumber: 5, title: '<img src=x onerror=alert(1)> "A" & B', description: '<script>alert(2)</script>' },
    { stepNumber: 2, title: 'Plain', description: 'Words' },
  ]
  const html = draw('OemProcess', oem('en', [], { steps }))
  expect(html).toContain('<strong>1. &lt;img src=x onerror=alert(1)&gt; &quot;A&quot; &amp; B</strong>')
  expect(html).toContain('<p>&lt;script&gt;alert(2)&lt;/script&gt;</p>')
  expect(html).not.toMatch(/<(img|script)\b/)
  expect(html).toContain('<strong>2. Plain</strong>')
})

it('a number that is no number never reaches the page', () => {
  const steps = [
    { stepNumber: '<b>9</b>', title: 'First', description: 'Words' },
    { stepNumber: null, title: 'Second', description: 'Words' },
  ]
  const html = draw('OemProcess', oem('en', [], { steps }))
  expect(heads(html)).toEqual([['1. First', '2. Second']])
  expect(html).not.toMatch(/&lt;b&gt;|null/)
})

it('drawing writes nothing into the block it is given', () => {
  // drawn straight from the object: the helper above draws a copy
  const ctx = { settings: { defaultLocale: 'en' }, locale: 'en', theme: THEME } as unknown as BlockRenderContext
  const props = { ...oem('en', [3, 1, 1]), id: 'own', _v: 2 }
  const kept = structuredClone(props)
  const block = { type: 'OemProcess', props } as unknown as Parameters<typeof renderBlock>[0]
  expect(heads(renderBlock(block, ctx))).toEqual([inOrder('en', 3)])
  expect(props).toEqual(kept)
  // and the same with everything read-only
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    for (const inner of Object.values(Object.freeze(value))) freeze(inner)
  }
  freeze(block)
  expect(heads(renderBlock(block, ctx))).toEqual([inOrder('en', 3)])
})

// ---------------------------------------------------------------- the published site

type Section = { type: string; props: Props }
const section = (id: string, props: Props): Section => ({ type: 'OemProcess', props: { ...props, id, _v: 2 } })
const holder = (type: string, id: string, slots: Props): Section => ({
  type,
  props: { ...(FULL_BLOCK_REGISTRY.get(type)?.defaults as Props), ...slots, id, _v: FULL_BLOCK_REGISTRY.get(type)?.version },
})

/** The demo shop in four languages, with these sections on its home page */
function shop(make: (locale: Locale) => Section[]): CompileInput {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    const { locales } = page.document as { locales: Record<string, PageData> }
    const all: Record<string, PageData> = { ...locales, 'zh-TW': locales['zh-CN'] as PageData, ar: locales.en as PageData }
    const own = (locale: Locale): PageData => {
      const data = all[locale] as PageData
      return { ...data, content: [...make(locale), ...data.content.filter(({ type }) => type === 'InquiryForm')] as PageData['content'] }
    }
    const chosen = page.type === 'HOME' ? Object.fromEntries(LOCALES.map((locale) => [locale, own(locale)])) : all
    return { ...page, document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: chosen } }
  })
  return { ...demo, site: { settings: { ...demo.site.settings, locales: [...LOCALES] }, pages } } as CompileInput
}
const publish = (input: CompileInput) => compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
const home = ({ files }: ReturnType<typeof publish>, locale: Locale) => files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? ''

describe('the published page', () => {
  it('numbers the steps of every look by their order, in every language, and starts again in each section', () => {
    const site = publish(shop((locale) => LOOKS.map((look, n) => section(`oem-${look}`, { ...oem(locale, STORED[n]?.[1] as number[]), _variant: look }))))
    for (const locale of LOCALES) expect(heads(home(site, locale)), locale).toEqual(LOOKS.map((_, n) => inOrder(locale, STORED[n]?.[1].length as number)))
  })

  it('the preview of a page reads the same', () => {
    const input = shop((locale) => [section('oem', oem(locale, [3, 1, 4]))])
    const plan = prepareCompilePlan(input, FULL_BLOCK_REGISTRY)
    const page = input.site.pages.find(({ type }) => type === 'HOME') as (typeof input.site.pages)[number]
    for (const locale of LOCALES) {
      const html = compileSinglePageForLocale(input, plan, plan.validatedSettings, locale, page)?.html ?? ''
      expect(heads(html), locale).toEqual([inOrder(locale, 3)])
    }
  })

  it('publishing again after a step was moved gives the same page as a fresh start', () => {
    const before = shop((locale) => [section('oem', oem(locale, [1, 2, 3]))])
    const after = shop((locale) => {
      const { steps, ...rest } = oem(locale, [1, 2, 3]) as Props & { steps: unknown[] }
      return [section('oem', { ...rest, steps: [steps[1], steps[0], steps[2]] })]
    })
    const next = compileIncrementalSiteRelease(publish(before), before, after, FULL_BLOCK_REGISTRY)
    for (const locale of LOCALES) {
      const [a, b, c] = WORDS[locale].steps
      expect(heads(home(next.artifact, locale)), locale).toEqual([[`1. ${b}`, `2. ${a}`, `3. ${c}`]])
    }
    expect(next.artifact.files).toEqual(publish(after).files)
  })

  it.each([
    ['Section', (one: Section[]) => ({ children: one })],
    ['Columns', (one: Section[]) => ({ first: one.slice(0, 1), second: one.slice(1) })],
    ['Grid', (one: Section[]) => ({ columns: 2, items: one })],
  ] as const)('two lists of steps inside a %s each start with 1', (type, slots) => {
    const site = publish(shop((locale) => [holder(type, 'holder', slots([section('a', oem(locale, [2, 3, 4])), section('b', oem(locale, [2, 1]))]))]))
    for (const locale of LOCALES) expect(heads(home(site, locale)), locale).toEqual([inOrder(locale, 3), inOrder(locale, 2)])
  })

  it.each([
    ['the first', [0]],
    ['the middle one', [1]],
    ['the first and the third', [0, 2]],
  ] as const)('the steps that are left read 1, 2 when %s is still an example and not published', (_what, examples) => {
    const made = (locale: Locale, id: string) => {
      const props = oem(locale, [1, 2, 3, 4]) as Props & { steps: Props[] }
      return section(id, {
        ...props,
        steps: props.steps.map((step, n) => ((examples as readonly number[]).includes(n) ? { ...step, description: EXAMPLE } : step)),
      })
    }
    const site = publish(shop((locale) => [made(locale, 'open'), holder('Section', 'holder', { children: [made(locale, 'inside')] })]))
    for (const locale of LOCALES) {
      const left = WORDS[locale].steps.filter((_, n) => !(examples as readonly number[]).includes(n)).map((title, n) => `${n + 1}. ${title}`)
      expect(heads(home(site, locale)), locale).toEqual([left, left])
      expect(home(site, locale)).not.toContain(EXAMPLE)
    }
  })

  it('nothing that is stored changes by publishing it', () => {
    const numbers = [4, 2, 2, 9]
    const input = shop((locale) => [section('oem', oem(locale, numbers)), holder('Section', 'holder', { children: [section('in', oem(locale, numbers))] })])
    const before = structuredClone(input.site)
    const site = publish(input)
    expect(input.site).toEqual(before)
    // and it is the page that counts, not the data
    expect(heads(home(site, 'en'))).toEqual([inOrder('en', 4), inOrder('en', 4)])
  })
})
