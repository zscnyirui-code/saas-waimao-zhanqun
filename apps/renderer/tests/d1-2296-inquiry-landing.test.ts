// #2296, review round 1 (G2, G6): where `#inquiry` lands. It lands on the first inquiry form of the page, whatever block draws it, from the
// page itself and from another one, and the page carries that id once. The link of a page without a form leads to the same page with and
// without the script, and the distributor form speaks the language of its page. Checked on the files a real compile writes.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { type FactRecord, factRef } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { buildT01LightingCompileInput } from '../src/builtin-template-t01.ts'
import { buildT02ApplianceCompileInput } from '../src/builtin-template-t02.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

interface El {
  readonly textContent: string | null
  readonly tagName: string
  closest(sel: string): El | null
  contains(other: El): boolean
  getAttribute(name: string): string | null
  matches(sel: string): boolean
  querySelector(sel: string): El | null
  querySelectorAll(sel: string): Iterable<El>
  dispatchEvent(event: unknown): boolean
}
interface Doc extends El {
  getElementById(id: string): El | null
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, type: string): Doc }
    MouseEvent: new (type: string, init: Record<string, unknown>) => { defaultPrevented: boolean }
  }
}
const window = new Window({
  settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
})
const parse = (html: string) => new window.DOMParser().parseFromString(html, 'text/html')

const FACT_PRICE = '00000000-0000-4000-8000-000000002297'
/** a form the page itself shows; the lead form of the chat window is not one */
const FORM = 'form[data-inquiry-form]'
type Block = { readonly type: string; readonly props: Record<string, unknown> }
type Release = ReturnType<ReturnType<typeof createStaticSiteRenderer>['compileStaticSiteRelease']>
type Files = Release['files']

const registry = createStaticSiteRenderer().fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const TEXTS = { title: 'Talk to us', submitLabel: 'Send', consentText: 'I agree to be contacted.', successMessage: 'Received.' }
const consult = (variant: string) =>
  block('Consult', `consult-${variant}`, {
    _variant: variant,
    ...TEXTS,
    channels: [],
    salesReps: [],
    slots: variant === 'book-a-call' ? ['09:30 UTC'] : [],
    wizardSteps: variant === 'rfq-wizard' ? ['Details', 'Quantity'] : [],
  })
const distributor = (props: Record<string, unknown> = {}) =>
  block('GlobalTrade', 'distributor', {
    _variant: 'distributor-program',
    title: 'Become a distributor',
    regions: ['Europe'],
    checkpoints: [],
    configOptions: [],
    certificates: [],
    ...props,
  })
const inquiryForm = (id = 'ask-us') => block('InquiryForm', id, { ...TEXTS, extraFields: ['company'] })
const contactForm = (id = 'write-us') => block('ContactForm', id, { title: 'Write', submitLabel: 'Send', consentText: 'I agree.' })
const FORMS: readonly (readonly [string, Block])[] = [
  ['InquiryForm', inquiryForm()],
  ['ContactForm', contactForm()],
  ['InquiryCart', block('InquiryCart', 'basket', { title: 'Basket', emptyText: 'Empty', submitLabel: 'Send', consentText: 'I agree.' })],
  [
    'sample checkout',
    block('Purchase', 'sample', {
      _variant: 'sample-checkout',
      title: 'Order a sample',
      priceSummary: factRef(FACT_PRICE),
      options: [],
      terms: [],
      steps: [],
      paymentMethods: ['Wire Transfer'],
      hostedCheckoutUrl: 'https://checkout.example/sample',
    }),
  ],
  ['distributor program', distributor()],
  ...['modal', 'book-a-call', 'rfq-wizard', 'callback', 'sample-request'].map((variant) => [`Consult ${variant}`, consult(variant)] as const),
]
const ASK = block('Button', 'ask', { action: { label: 'Ask', link: { kind: 'inquiry' } } })
const text = (id: string, words: string) => block('RichText', id, { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: words }] }] } })
const section = (id: string, props: Record<string, unknown>) => block('Section', id, props)

function release(content: { readonly HOME: readonly Block[]; readonly CONTACT: readonly Block[]; readonly ABOUT?: readonly Block[] }): Release {
  const demo = buildDemoCompileInput()
  const price: FactRecord = {
    id: FACT_PRICE,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'sample_price',
    value: { t: 'text', text: 'USD 45' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
  const about = { id: '00000000-0000-4000-8000-000000002298', type: 'ABOUT', route: '/about', document: {} }
  const pages = [...demo.site.pages, ...(content.ABOUT ? [about] : [])].map((page) => {
    const blocks = (content as Record<string, readonly Block[] | undefined>)[page.type]
    if (!blocks) return page
    const data = () => ({ root: { props: { title: page.type } }, content: structuredClone(blocks) })
    return { ...page, document: { schemaVersion: 1, locales: { en: data(), 'zh-CN': data() } } }
  }) as CompileInput['site']['pages']
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    confirmedFacts: new Map([...demo.confirmedFacts, [FACT_PRICE, price]]),
    site: { settings: demo.site.settings, pages },
  })
}

const fileOf = (path: string) => `${path === '/' ? '' : `${path.replace(/^\/|\/$/g, '')}/`}index.html`
function open(files: Files, path: string): Doc {
  const file = files[fileOf(path)]
  if (!file) throw new Error(`No published page at ${path}`)
  return parse(file.content)
}

/** Why `#inquiry` does not land at the first inquiry form of a page, or null when it does. */
function misses(doc: Doc): string | null {
  const targets = [...doc.querySelectorAll('[id="inquiry"]')]
  if (targets.length !== 1) return `${targets.length} elements have the id`
  const target = targets[0] as El
  const form = doc.querySelector(FORM)
  if (!form) return 'the page has no inquiry form'
  if (target.closest('dialog, [hidden]')) return 'the target is out of sight'
  if (doc.querySelector('[data-inquiry-fallback]')) return 'the extra line stands on a page that has a form'
  // on the section of that form, inside it, or on a section of the merchant around it
  if (target.closest('section') === form.closest('section') || (target.matches('section') && target.contains(form))) return null
  return `it lands on <${target.tagName.toLowerCase()} class="${target.getAttribute('class') ?? ''}">, not at the first form`
}

/** Where an inquiry link of a page leads without the script: a link to `#inquiry` ends at the line there, which links on. */
function unscripted(page: Doc, selector: string): string {
  const href = page.querySelector(selector)?.getAttribute('href') ?? 'no link'
  if (href !== '#inquiry' || page.querySelector(FORM)) return href
  return page.querySelector('#inquiry a')?.getAttribute('href') ?? 'nowhere'
}

describe('G2: #inquiry lands at the first inquiry form', () => {
  it.each(FORMS)('on a page whose form is %s, under a link on the page and from another page', (_name, form) => {
    const { files } = release({ HOME: [ASK, text('about', 'We make lamps.')], CONTACT: [ASK, text('intro', 'Write to us.'), form] })
    for (const [home, contact] of [
      ['/', '/contact'],
      ['/zh-CN/', '/zh-CN/contact'],
    ] as const) {
      const page = open(files, contact)
      expect(page.querySelector('main a.btn')?.getAttribute('href')).toBe('#inquiry')
      expect(misses(page), contact).toBeNull()
      // an address the merchant gave the block still leads there
      if (form.type !== 'InquiryForm') expect(page.getElementById(String(form.props.id))?.querySelector(FORM), 'the id of the block itself').toBeTruthy()
      const start = open(files, home)
      for (const link of ['header a.btn-primary', 'main a.btn']) expect(unscripted(start, link), `${home} ${link}`).toBe(`${contact}#inquiry`)
    }
  })

  it.each([
    ['a contact form before an inquiry form', [contactForm(), inquiryForm()]],
    ['an inquiry form before a contact form', [inquiryForm(), contactForm()]],
    ['a distributor form before two inquiry forms', [distributor(), inquiryForm('one'), inquiryForm('two')]],
    ['two contact forms', [contactForm('first'), contactForm('second')]],
    ['forms side by side', [block('Columns', 'cols', { ratio: '1:1', first: [contactForm()], second: [inquiryForm()], third: [] })]],
    ['a form with the id of its own set to inquiry', [contactForm('inquiry'), inquiryForm()]],
    ['a second form with the id inquiry', [contactForm(), contactForm('inquiry')]],
    [
      'another block with the id inquiry',
      [block('CtaBanner', 'inquiry', { headline: 'Hello', action: { label: 'Ask', link: { kind: 'inquiry' } } }), contactForm()],
    ],
  ] as const)('with %s', (_name, blocks) => {
    const { files } = release({ HOME: [ASK, ...blocks], CONTACT: [inquiryForm()] })
    expect(misses(open(files, '/'))).toBeNull()
  })

  it.each([
    ['around a contact form', [section('s', { anchor: 'inquiry', children: [text('t', 'Before you write'), contactForm()] })]],
    ['around an inquiry form', [section('s', { anchor: 'inquiry', children: [inquiryForm()] })]],
    ['on a text above a contact form', [section('s', { anchor: 'inquiry', children: [text('t', 'How to ask')] }), contactForm()]],
    ['on a text below an inquiry form', [inquiryForm(), section('s', { anchor: 'inquiry', children: [text('t', 'How to ask')] })]],
  ] as const)('with an anchor "inquiry" of the merchant %s', (_name, blocks) => {
    const { files } = release({ HOME: [ASK, ...blocks], CONTACT: [inquiryForm()] })
    expect(misses(open(files, '/'))).toBeNull()
  })

  it.each([1, 2])('a page without a form keeps the anchor of the merchant, once, when it was set %i times', (times) => {
    const anchors = Array.from({ length: times }, (_, i) => section(`s${i}`, { anchor: 'inquiry', children: [text(`t${i}`, `How to ask ${i}`)] }))
    const page = open(release({ HOME: anchors, CONTACT: [inquiryForm()] }).files, '/')
    const targets = [...page.querySelectorAll('[id="inquiry"]')]
    expect(targets).toHaveLength(1)
    expect(targets[0]?.textContent).toContain('How to ask 0')
  })

  it.each([
    ['the demo site', buildDemoCompileInput],
    ['template T01', buildT01LightingCompileInput],
    ['template T02', buildT02ApplianceCompileInput],
  ])('on every published page of %s', (_name, build) => {
    const { files } = createStaticSiteRenderer().compileStaticSiteRelease(build())
    const wrong: string[] = []
    let withForm = 0
    for (const [path, file] of Object.entries(files)) {
      if (!path.endsWith('.html')) continue
      const page = parse(file.content)
      if (page.querySelector(FORM)) {
        withForm += 1
        const why = misses(page)
        if (why) wrong.push(`${path}: ${why}`)
      } else if ([...page.querySelectorAll('[id="inquiry"]')].length > 1) wrong.push(`${path}: the id stands there more than once`)
    }
    expect(wrong).toEqual([])
    expect(withForm).toBeGreaterThan(1)
  })
})

describe('G6: the link of a page without a form', () => {
  /** Clicks it with the page script; answers where the script goes, or the link itself when the script leaves it to the browser. */
  function clicked(site: Release, path: string): string {
    const page = open(site.files, path)
    const assign = vi.fn()
    const js = site.files[site.hashedInteractiveJsPath ?? '']?.content ?? ''
    runInNewContext(
      js,
      { document: page, window: { location: { pathname: path, assign } }, fetch: () => Promise.reject(new Error('no network')) },
      { timeout: 1000 },
    )
    const link = page.querySelector('main a.btn')
    if (!link) throw new Error(`No link on ${path}`)
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(event)
    return event.defaultPrevented ? String(assign.mock.calls[0]?.[0]) : unscripted(page, 'main a.btn')
  }
  const words = [text('words', 'No form here.')]
  it.each([
    ['the contact page', { CONTACT: [contactForm()], ABOUT: words }, 'contact#inquiry'],
    ['another page than contact', { CONTACT: words, ABOUT: [contactForm()] }, 'about#inquiry'],
    ['no page', { CONTACT: words, ABOUT: words }, 'inquiry'],
  ] as const)('leads to the same place with and without the script when the form is on %s', (_name, others, end) => {
    const site = release({ HOME: [ASK, ...words], ...others })
    for (const [path, prefix] of [
      ['/', '/'],
      ['/zh-CN/', '/zh-CN/'],
    ] as const) {
      const page = open(site.files, path)
      expect(unscripted(page, 'main a.btn'), `${path} without the script`).toBe(`${prefix}${end}`)
      expect(clicked(site, path), `${path} with the script`).toBe(`${prefix}${end}`)
      // what the script would use for any other #inquiry link of the page
      const told = page.querySelector('meta[name="inquiry-fallback"]')?.getAttribute('content')
      if (told != null) expect(told, `${path}, the target the page tells its script`).toBe(`${prefix}${end}`)
    }
  })
})

describe('G6: the distributor form speaks the language of the page', () => {
  const shown = (path: string, props?: Record<string, unknown>) => {
    const form = open(release({ HOME: [distributor(props)], CONTACT: [inquiryForm()] }).files, path).querySelector(`.block-global-trade ${FORM}`)
    return {
      consent: form?.querySelector('.form-consent')?.textContent?.trim() ?? '',
      submit: form?.querySelector('button[type="submit"]')?.textContent?.trim() ?? '',
    }
  }

  it('Chinese on a Chinese page, English on an English one', () => {
    for (const words of Object.values(shown('/zh-CN/'))) {
      expect(words).toMatch(/\p{Script=Han}{2,}/u)
      expect(words).not.toMatch(/[A-Za-z]{3,}/)
    }
    for (const words of Object.values(shown('/'))) expect(words).toMatch(/^[\x20-\x7e’]{4,}$/)
  })

  it('traditional Chinese and Arabic too', () => {
    for (const [locale, script] of [
      ['zh-TW', /\p{Script=Han}{2,}/u],
      ['ar', /\p{Script=Arabic}{2,}/u],
    ] as const) {
      const input = structuredClone(buildDemoCompileInput().site)
      const every = <T>(value: T): T => {
        if (Array.isArray(value)) return value.map(every) as T
        if (value === null || typeof value !== 'object') return value
        const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, every(item)])) as Record<string, unknown>
        if (copy.en !== undefined) copy[locale] ??= copy.en
        return copy as T
      }
      const page = { root: { props: { title: 'Home' } }, content: [distributor()] }
      const site = {
        settings: { ...every(input.settings), defaultLocale: locale, locales: [locale] },
        pages: every(input.pages).map((p) => (p.type === 'HOME' ? { ...p, document: { schemaVersion: 1, locales: { [locale]: page } } } : p)),
      } as CompileInput['site']
      const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...buildDemoCompileInput(), site })
      const form = open(files, '/').querySelector(`.block-global-trade ${FORM}`)
      for (const part of ['.form-consent', 'button[type="submit"]']) {
        const words = form?.querySelector(part)?.textContent?.trim() ?? ''
        expect(words, `${locale} ${part}`).toMatch(script)
        expect(words, `${locale} ${part}`).not.toMatch(/[A-Za-z]{3,}/)
      }
    }
  })

  it('a consent text of the merchant stays as it is', () => {
    expect(shown('/zh-CN/', { consentText: 'My own consent words.' }).consent).toBe('My own consent words.')
  })
})
