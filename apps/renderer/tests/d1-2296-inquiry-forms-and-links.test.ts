// #2296: inquiry links lead to a form on every published page without JavaScript, a call time is chosen by the buyer and not for them,
// and the sample, call and distributor forms speak the language of the page. Checked on the files a real compile writes.
import { createRequire } from 'node:module'
import { type FactRecord, factRef, type SiteLocale } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { siteChrome } from '../src/block-html.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

interface El {
  readonly textContent: string | null
  readonly children: Iterable<El>
  closest(sel: string): El | null
  getAttribute(name: string): string | null
  matches(sel: string): boolean
  querySelector(sel: string): El | null
  querySelectorAll(sel: string): Iterable<El>
}
interface Doc extends El {
  getElementById(id: string): El | null
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (opts?: Record<string, unknown>) => { DOMParser: new () => { parseFromString(html: string, type: string): Doc } }
}
const parser = new new Window({
  settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
}).DOMParser()
const parse = (html: string) => parser.parseFromString(html, 'text/html')

const FACT_PRICE = '00000000-0000-4000-8000-000000002296'
const CHECKOUT = 'https://checkout.example/sample'
const INQUIRY_FORM = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'
type Block = { readonly type: string; readonly props: Record<string, unknown> }
type Files = ReturnType<ReturnType<typeof createStaticSiteRenderer>['compileStaticSiteRelease']>['files']

const registry = createStaticSiteRenderer().fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const TEXTS = { title: 'Talk to us', submitLabel: 'Send', consentText: 'I agree to be contacted.', successMessage: 'Received.' }
const consult = (variant: string, props: Record<string, unknown> = {}) =>
  block('Consult', `consult-${variant}`, { _variant: variant, ...TEXTS, channels: [], salesReps: [], slots: [], wizardSteps: [], ...props })
const sampleCheckout = () =>
  block('Purchase', 'sample', {
    _variant: 'sample-checkout',
    title: 'Order a sample',
    priceSummary: factRef(FACT_PRICE),
    options: [],
    terms: [],
    steps: [],
    paymentMethods: ['Wire Transfer'],
    hostedCheckoutUrl: CHECKOUT,
  })
const distributor = () =>
  block('GlobalTrade', 'distributor', {
    _variant: 'distributor-program',
    title: 'Become a distributor',
    regions: ['Europe'],
    checkpoints: [],
    configOptions: [],
    certificates: [],
  })

/** The demo site is written in English and Simplified Chinese; for another language its own texts are taken over from English. */
function inEvery<T>(value: T, locales: readonly SiteLocale[]): T {
  if (Array.isArray(value)) return value.map((item) => inEvery(item, locales)) as T
  if (value === null || typeof value !== 'object') return value
  const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inEvery(item, locales)])) as Record<string, unknown>
  if (copy.en !== undefined) for (const locale of locales) copy[locale] ??= copy.en
  return copy as T
}

function publish(home: readonly Block[], contact: readonly Block[], locales: readonly SiteLocale[] = ['en', 'zh-CN']): Files {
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
  const document = (content: readonly Block[], title: string) => ({
    schemaVersion: 1,
    locales: Object.fromEntries(locales.map((locale) => [locale, { root: { props: { title } }, content: structuredClone(content) }])),
  })
  const pages = demo.site.pages.map((page) => {
    if (page.type === 'HOME') return { ...page, document: document(home, 'Home') }
    if (page.type === 'CONTACT') return { ...page, document: document(contact, 'Contact') }
    return inEvery(page, locales)
  }) as CompileInput['site']['pages']
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    confirmedFacts: new Map([...demo.confirmedFacts, [FACT_PRICE, price]]),
    site: {
      settings: {
        ...inEvery(demo.site.settings, locales),
        defaultLocale: locales[0] ?? 'en',
        locales: [...locales],
        contact: { ...demo.site.settings.contact, whatsapp: undefined },
      },
      pages,
    },
  }).files
}

const fileOf = (path: string) => `${path === '/' ? '' : `${path.replace(/^\/|\/$/g, '')}/`}index.html`
function open(files: Files, path: string): Doc {
  const file = files[fileOf(path)]
  if (!file) throw new Error(`No published page at ${path}`)
  return parse(file.content)
}

/** Follows a link the way a browser without JavaScript does; answers why it does not end at an inquiry form, or null when it does. */
function deadEnd(files: Files, from: string, href: string, hops = 0): string | null {
  const url = new URL(href, `https://site.test${from}`)
  if (url.origin !== 'https://site.test') return `leaves the site: ${href}`
  if (!files[fileOf(url.pathname)]) return `${from} -> ${href}: no such page`
  const page = open(files, url.pathname)
  if (url.pathname !== from) return page.querySelector(INQUIRY_FORM) ? null : `${from} -> ${href}: that page has no inquiry form`
  // the same page: the browser only scrolls, so the target must be there and hold the form or the way to it
  const target = page.getElementById(url.hash.slice(1))
  if (!target) return `${from} -> ${href}: nothing on this page has that id`
  if (target.querySelector(INQUIRY_FORM)) return null
  const onward = [...(target.matches('a[href]') ? [target] : []), ...target.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? '')
  if (hops > 0 || onward.length === 0) return `${from} -> ${href}: the target has neither a form nor a link to one`
  const ends = onward.map((next) => deadEnd(files, from, next, hops + 1))
  return ends.includes(null) ? null : (ends[0] ?? 'dead end')
}

const inquiry = { kind: 'inquiry' }
/** Everything that asks the buyer to inquire and is not a form itself: [name, block, how its link is found]. */
const ASKING: readonly (readonly [string, Block, string])[] = [
  ['InquiryBar', block('InquiryBar', 'bar', { text: 'Need a custom version?', buttonLabel: 'Ask' }), '.block-inquiry-bar a'],
  ['Button', block('Button', 'button', { action: { label: 'Ask', link: inquiry }, style: 'primary', align: 'start' }), 'main a.btn'],
  ['Hero', block('Hero', 'hero', { headline: 'Lamps', media: { kind: 'none' }, align: 'start', primaryAction: { label: 'Ask', link: inquiry } }), 'main a.btn'],
  ['WhatsApp without a number', block('WhatsAppButton', 'wa', { label: 'Chat', position: 'inline' }), 'main a[href]'],
  [
    'Compare tray',
    block('Catalog', 'tray', { _variant: 'compare-tray', title: 'Compare', items: [{ id: FACT_PRICE, name: 'HB-150' }] }),
    '.compare-tray-bar a',
  ],
  [
    'Sales contact without a link',
    consult('regional-sales', { salesReps: [{ name: 'Alex', region: 'EMEA', languages: 'EN', hours: '08:00-17:00' }] }),
    '.sales-rep-card a',
  ],
  ['Contact dock without channels', consult('contact-dock'), '.contact-dock-list a'],
]
const CONTACT_TEXT = block('RichText', 'about', { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'Write to us.' }] }] } })
const CONTACT_FORM = block('InquiryForm', 'contact-form', { ...TEXTS, extraFields: ['company'] })

describe('links that ask for an inquiry, without JavaScript', () => {
  for (const [site, contact] of [
    ['the only inquiry element of the site is this one', CONTACT_TEXT],
    ['the contact page has the form', CONTACT_FORM],
  ] as const) {
    it.each(ASKING)(`${site}: %s leads to a form in every language`, (_name, asking, selector) => {
      const files = publish([asking], [contact])
      for (const path of ['/', '/zh-CN/']) {
        const link = open(files, path).querySelector(selector)
        const href = link?.getAttribute('href')
        expect(href, `${path} has the link`).toBeTruthy()
        expect(deadEnd(files, path, href ?? '')).toBeNull()
        // a Chinese page does not send its buyer to the English form
        if (path === '/zh-CN/' && href?.startsWith('/')) expect(href).toMatch(/^\/zh-CN\//)
      }
    })
  }

  it.each([
    ['an inquiry form', CONTACT_FORM],
    ['a sample order', sampleCheckout()],
    ['a distributor application', distributor()],
    ['a basket form', block('InquiryCart', 'cart', { title: 'Basket', emptyText: 'Empty', submitLabel: 'Send', consentText: 'I agree.' })],
    ['a contact form', block('ContactForm', 'write', { title: 'Write', submitLabel: 'Send', consentText: 'I agree.' })],
    ['a call-back form', consult('callback')],
  ])('on a page whose form is %s, the bar above it reaches a form', (_name, form) => {
    const files = publish([ASKING[0]?.[1] as Block, form], [CONTACT_FORM])
    const href = open(files, '/').querySelector('.block-inquiry-bar a')?.getAttribute('href') ?? ''
    expect(deadEnd(files, '/', href)).toBeNull()
  })
})

const formIn = (doc: Doc, sectionClass: string) => {
  const form = doc.querySelector(`${sectionClass} ${INQUIRY_FORM}`)
  if (!form) throw new Error(`No inquiry form in ${sectionClass}`)
  return form
}
const labelOf = (form: El, name: string) => {
  const field = form.querySelector(`[name="${name}"]`)
  const id = field?.getAttribute('id')
  return [...form.querySelectorAll('label')].find((l) => id && l.getAttribute('for') === id)?.textContent?.trim() ?? ''
}

describe('book a call', () => {
  const files = publish([consult('book-a-call', { slots: ['09:30 UTC', '15:00 UTC', '18:00 UTC'] })], [CONTACT_FORM])

  it('offers every time, chooses none, and does not send without a choice', () => {
    const radios = [...formIn(open(files, '/'), '.consult-book-a-call').querySelectorAll('input[type="radio"][name="slot"]')]
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(['09:30 UTC', '15:00 UTC', '18:00 UTC'])
    expect(radios.map((r) => r.getAttribute('checked'))).toEqual([null, null, null])
    // one required radio makes the whole group required
    expect(radios.some((r) => r.getAttribute('required') !== null)).toBe(true)
  })

  it('without times to offer the form has no time field at all, so that it can still be sent', () => {
    const form = formIn(open(publish([consult('book-a-call')], [CONTACT_FORM]), '/'), '.consult-book-a-call')
    expect(form.querySelector('[name="slot"]')).toBeNull()
    expect(form.querySelector('fieldset')).toBeNull()
  })
})

describe('sample order', () => {
  it('the link to the outside checkout does not look like the button that sends the form', () => {
    const doc = open(publish([sampleCheckout()], [CONTACT_FORM]), '/')
    const form = formIn(doc, '.purchase-sample-checkout')
    const link = doc.querySelector(`.purchase-sample-checkout a[href="${CHECKOUT}"]`)
    expect(link).toBeTruthy()
    const filled = /\bbtn-(primary|accent)\b/.test(link?.getAttribute('class') ?? '')
    expect(filled && link?.closest('form') !== null).toBe(false)
    expect([...form.querySelectorAll('button[type="submit"]')]).toHaveLength(1)
  })
})

describe('the words of the forms', () => {
  const home = () => [sampleCheckout(), consult('book-a-call', { slots: ['09:30 UTC'] }), consult('sample-request'), distributor()]
  const words = (doc: Doc) => {
    const sample = formIn(doc, '.purchase-sample-checkout')
    const call = formIn(doc, '.consult-book-a-call')
    return {
      address: labelOf(sample, 'address'),
      sampleConsent: sample.querySelector('.form-consent')?.textContent?.trim() ?? '',
      sampleSubmit: sample.querySelector('button[type="submit"]')?.textContent?.trim() ?? '',
      slot: call.querySelector('legend')?.textContent?.trim() ?? '',
      companyOfDistributor: labelOf(formIn(doc, '.block-global-trade'), 'company'),
      companyOfSampleRequest: labelOf(formIn(doc, '.consult-sample-request'), 'company'),
    }
  }

  it('are English on an English page', () => {
    const files = publish(home(), [CONTACT_FORM], ['en'])
    expect(words(open(files, '/'))).toMatchObject({
      address: 'Shipping address',
      slot: 'Preferred time slot',
      companyOfDistributor: 'Company',
      sampleConsent: expect.stringMatching(/^[\x20-\x7e’]{20,}$/),
      sampleSubmit: expect.stringMatching(/^[\x20-\x7e’]{4,}$/),
    })
  })

  it.each([
    ['zh-CN', /\p{Script=Han}/u],
    ['zh-TW', /\p{Script=Han}/u],
    ['ar', /\p{Script=Arabic}/u],
  ] as const)('are in the language of a %s page, with no English left', (locale, script) => {
    const files = publish(home(), [CONTACT_FORM], [locale])
    const shown = words(open(files, '/'))
    const wrong = Object.entries(shown).filter(([, text]) => !script.test(text) || /[A-Za-z]{3,}/.test(text))
    expect(wrong).toEqual([])
    expect(shown.companyOfDistributor).toContain(siteChrome(locale).company)
    expect(shown.companyOfSampleRequest).toContain(siteChrome(locale).company)
  })

  it('traditional and simplified Chinese pages differ where the scripts do', () => {
    const simplified = words(open(publish(home(), [CONTACT_FORM], ['zh-CN']), '/'))
    const traditional = words(open(publish(home(), [CONTACT_FORM], ['zh-TW']), '/'))
    expect(Object.values(simplified).join('')).not.toBe(Object.values(traditional).join(''))
    // letters that exist in one script only and are common in these sentences
    expect(Object.values(traditional).join('')).not.toMatch(/[货时间样个处请发联资]/u)
    expect(Object.values(simplified).join('')).not.toMatch(/[貨時間樣個處請發聯資]/u)
  })
})
