// #2296, review round 1 (G3): a buyer whose field is refused learns which one and what to do, in the language of the page, and keeps what
// was typed; and the fields of the page stop at the length the parser takes. The published scripts run against the published pages; the
// refusal is the text the real parser gives for the body the script sent.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { describe, expect, it, vi } from 'vitest'
import { type InquiryTransport, readInquiryFields } from '../src/inquiry-fields.ts'

interface DomEl {
  readonly tagName: string
  readonly textContent: string | null
  readonly hidden: boolean
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  closest(sel: string): DomEl | null
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}
interface DomWin {
  readonly document: DomEl & { write(html: string): void; createElement(tag: string): DomEl; getElementById(id: string): DomEl | null }
  readonly location: { readonly pathname: string }
  readonly localStorage: unknown
  readonly FormData: unknown
  readonly Event: new (type: string, init?: Record<string, unknown>) => unknown
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => DomWin }

const INQUIRY_FORM = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'
const BASE = 'https://refused-2296.sites.neutral-host.test'
const PAGES = ['/contact', '/inquiry', '/inquiry-basket', '/oem-odm']
const TEXTS = { submitLabel: 'Send', consentText: 'I agree to be contacted.', successMessage: 'Received.' }

function compile(turnstile: boolean): CompiledReleaseArtifact['files'] {
  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()
  const block = (type: string, id: string, props: Record<string, unknown>) => ({
    type,
    props: { ...(renderer.fullBlockRegistry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
  })
  const consult = (variant: string) =>
    block('Consult', `consult-${variant}`, { _variant: variant, title: 'Talk to us', ...TEXTS, channels: [], salesReps: [], slots: [], wizardSteps: [] })
  const content = [
    block('InquiryForm', 'all-fields', { title: 'Ask', ...TEXTS, extraFields: ['company', 'phone', 'country', 'quantity'] }),
    block('ContactForm', 'write', { title: 'Write', submitLabel: 'Send', consentText: 'I agree.', showPhone: true, showSubject: true }),
    block('InquiryCart', 'cart', { title: 'Basket', emptyText: 'Empty', submitLabel: 'Send', consentText: 'I agree.' }),
    block('GlobalTrade', 'distributor', {
      _variant: 'distributor-program',
      title: 'Become a distributor',
      regions: ['Europe'],
      checkpoints: [],
      configOptions: [],
      certificates: [],
    }),
    ...['callback', 'sample-request', 'rfq-wizard'].map(consult),
  ]
  const page = () => ({ root: { props: { title: 'Contact' } }, content: structuredClone(content) })
  return renderer.compileStaticSiteRelease({
    ...demo,
    baseUrl: BASE,
    ...(turnstile ? { turnstileSiteKey: '1x00000000000000000000AA' } : {}),
    site: {
      ...demo.site,
      pages: demo.site.pages.map((p) => (p.type === 'CONTACT' ? { ...p, document: { schemaVersion: 1, locales: { en: page(), 'zh-CN': page() } } } : p)),
    },
    buyerPages: {
      brandName: 'Synthetic Lighting',
      legalEntityName: 'Synthetic Lighting Ltd.',
      oemOdm: { industry: 'lighting', processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
    },
  }).files
}
const RELEASES = { plain: compile(false), 'with the human check': compile(true) } as const
type Kind = keyof typeof RELEASES

const htmlOf = (kind: Kind, path: string) => {
  const file = RELEASES[kind][`${path.replace(/^\//, '')}/index.html`]
  if (!file) throw new Error(`No published page ${path}`)
  return file.content
}
function open(kind: Kind, path: string) {
  const win = new Window({
    url: `${BASE}${path}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const html = htmlOf(kind, path)
  win.document.write(html)
  return { win, html, forms: [...win.document.querySelectorAll(INQUIRY_FORM)] }
}
const labelOf = (form: DomEl, field: DomEl) => {
  const id = field.getAttribute('id')
  const label = [...form.querySelectorAll('label')].find((one) => id && one.getAttribute('for') === id)
  return (label?.textContent ?? '').replace(/[*＊]/g, '').trim()
}

// ---- the length ---------------------------------------------------------------------------------------------------------------

/** The most characters the parser takes in a field, found by asking it. */
function limitOf(name: string): number {
  const takes = (length: number) => {
    try {
      // for a quantity only a number will do
      readInquiryFields({ [name]: name === 'quantity' ? '1'.padStart(length, '0') : 'x'.repeat(length) }, 'form')
      return true
    } catch {
      return false
    }
  }
  if (!takes(1)) throw new Error(`the parser does not know the field ${name}`)
  let [fits, over] = [1, 20_000]
  if (takes(over)) throw new Error(`the parser has no limit for ${name}`)
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2)
    if (takes(middle)) fits = middle
    else over = middle
  }
  return fits
}

describe('G3: the fields of the page stop at the length the parser takes', () => {
  it.each(PAGES.flatMap((path) => [path, `/zh-CN${path}`]))('%s', (path) => {
    const wrong: string[] = []
    let checked = 0
    for (const form of open('plain', path).forms) {
      for (const field of form.querySelectorAll('input[name], textarea[name]')) {
        const type = field.getAttribute('type') ?? 'text'
        const name = field.getAttribute('name') ?? ''
        // an OEM question is checked by the OEM test; the trap field is never filled by a person
        if (['checkbox', 'radio', 'file', 'hidden'].includes(type) || name === 'website' || field.getAttribute('data-spec') !== null) continue
        checked += 1
        const [has, limit] = [field.getAttribute('maxlength'), limitOf(name)]
        if (has !== String(limit)) wrong.push(`${field.getAttribute('id')} (${name}): maxlength ${has}, the parser takes ${limit}`)
      }
    }
    expect(checked).toBeGreaterThan(2)
    expect(wrong).toEqual([])
  })
})

// ---- the refusal --------------------------------------------------------------------------------------------------------------

const TYPED: Readonly<Record<string, string>> = {
  name: 'Clara Meyer',
  email: 'clara@buyer.example.test',
  phone: '+49 30 5550101',
  company: 'Lichtwerk GmbH',
  country: 'Germany',
  quantity: '250',
  subject: 'Sample request',
  message: 'Need photometric files.',
}

/** The parser's own words about the body a script sent, had `field` been too long in it. */
function refusal(body: unknown, field: string): string {
  let transport: InquiryTransport = 'json'
  let sent: Record<string, unknown>
  if (typeof body === 'string') sent = JSON.parse(body) as Record<string, unknown>
  else {
    transport = 'form'
    sent = Object.fromEntries(body as Iterable<[string, string]>)
  }
  const typed = TYPED[field] ?? ''
  const tooLong = Object.fromEntries(
    Object.entries(sent).map(([name, value]) => [name, typeof value === 'string' && value.startsWith(typed) ? 'x'.repeat(10_001) : value]),
  )
  try {
    readInquiryFields(tooLong, transport)
  } catch (error) {
    return (error as Error).message
  }
  throw new Error(`the parser takes a ${field} of any length`)
}

/** Sends form `index` of a page with its script, has the server refuse it, and answers what the buyer then finds on the page. */
async function refused(kind: Kind, path: string, index: number, field: string, message?: string) {
  const { win, html, forms } = open(kind, path)
  const form = forms[index]
  if (!form) throw new Error(`No form ${index} on ${path}`)
  const answers: string[] = []
  const globals: Record<string, unknown> = {
    document: win.document,
    location: win.location,
    localStorage: win.localStorage,
    navigator: {},
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    setTimeout,
    clearTimeout,
    fetch: async (_url: string, init: { body?: unknown } = {}) => {
      const text = message ?? refusal(init.body, field)
      answers.push(text)
      return Response.json({ code: 'invalid_input', message: text }, { status: 400 })
    },
    FormData: win.FormData,
    URLSearchParams,
    URL,
    crypto: globalThis.crypto,
  }
  globals.window = globals
  for (const [, attrs = '', inline = ''] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="(?:application\/(?:ld\+)?json|module)"/.test(attrs)) continue
    const src = /\bsrc="\/([^"]+)"/.exec(attrs)?.[1]
    const code = src ? (RELEASES[kind][src]?.content ?? '') : inline
    if (code.trim()) runInNewContext(code, globals, { timeout: 2000 })
  }
  for (const el of form.querySelectorAll('input[name], textarea[name]')) {
    const name = el.getAttribute('name') ?? ''
    if (name === 'consent') el.checked = true
    else if (TYPED[name] !== undefined) el.value = TYPED[name]
    else if (el.getAttribute('data-spec') !== null) el.value = 'an answer'
  }
  const token = win.document.createElement('input')
  token.type = 'hidden'
  token.name = 'cf-turnstile-response'
  token.value = 'test-turnstile-pass'
  form.appendChild(token)
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 3000 })
  // the script reads the answer in a few steps of its own
  await new Promise((done) => setTimeout(done, 30))

  const control = form.querySelector(`[name="${field}"]`)
  if (!control) throw new Error(`No ${field} in form ${index} on ${path}`)
  const clean = (el: DomEl | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const live = [...win.document.querySelectorAll('[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]')].map(clean).filter(Boolean)
  const marked = control.getAttribute('aria-invalid') === 'true'
  const ids = `${control.getAttribute('aria-describedby') ?? ''} ${control.getAttribute('aria-errormessage') ?? ''}`.split(/\s+/).filter(Boolean)
  return {
    label: labelOf(form, control),
    live: live.join(' | '),
    /** a text tied to the field that is marked as wrong */
    beside: marked
      ? ids
          .map((id) => clean(win.document.getElementById(id)))
          .join(' ')
          .trim()
      : '',
    value: control.value,
    formGone: form.hidden,
    answer: answers[0] ?? '',
  }
}

const CASES = (Object.keys(RELEASES) as Kind[]).flatMap((kind) =>
  PAGES.flatMap((page) =>
    ['', '/zh-CN'].flatMap((prefix) =>
      open(kind, `${prefix}${page}`).forms.flatMap((form, index) => {
        const names = new Set([...form.querySelectorAll('input[name], textarea[name]')].map((el) => el.getAttribute('name') ?? ''))
        const optional = ['phone', 'company', 'subject'].find((name) => names.has(name))
        return ['message', ...(optional ? [optional] : [])].map((field) => ({
          kind,
          path: `${prefix}${page}`,
          index,
          id: form.closest('section[id]')?.getAttribute('id') ?? 'its form',
          field,
          chinese: prefix !== '',
        }))
      }),
    ),
  ),
)

describe('G3: a refused field reaches the buyer', () => {
  it('covers the script of every page, with and without the human check', () => {
    expect(new Set(CASES.map(({ kind, path }) => `${kind} ${path}`)).size).toBe(PAGES.length * 2 * 2)
  })

  it.each(CASES)('$path ($kind), $id: $field', async ({ kind, path, index, field, chinese }) => {
    const seen = await refused(kind, path, index, field)
    // the answer of the server names the field, in English
    expect(seen.answer).toMatch(/exceeds maximum length of \d+ characters/)
    // what the page says when it knows nothing about the reason
    const generic = await refused(kind, path, index, field, 'Something else went wrong')

    expect(seen.label, 'the field has a label to name it by').not.toBe('')
    const named = seen.live.toLowerCase().includes(seen.label.toLowerCase())
    const told = seen.beside || (named ? seen.live : '')
    expect(told, `the page says "${seen.live}"`).not.toBe('')
    // more than the name of the field, and more than "please check"
    expect(told.length).toBeGreaterThan(seen.label.length + 3)
    expect([generic.live, generic.beside]).not.toContain(told)
    // in the language of the page, not the parser's sentence
    expect(told).not.toContain(seen.answer)
    if (chinese) {
      expect(told).toMatch(/\p{Script=Han}{2,}/u)
      expect(told).not.toMatch(/exceeds|maximum|characters|invalid/i)
    } else expect(told).not.toMatch(/\p{Script=Han}/u)
    // nothing the buyer typed is lost
    expect(seen.value).toBe(TYPED[field])
    expect(seen.formGone).toBe(false)
  })
})
