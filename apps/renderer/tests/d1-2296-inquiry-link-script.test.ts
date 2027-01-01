// #2296: with the page script an #inquiry link goes straight to the form; the line the page carries for buyers without a
// script (id="inquiry") must not stop that. The published script is run against the published page.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

interface El {
  getAttribute(name: string): string | null
  closest(sel: string): El | null
  querySelector(sel: string): El | null
  dispatchEvent(event: unknown): boolean
  scrollIntoView?: () => void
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

const registry = createStaticSiteRenderer().fullBlockRegistry
const block = (type: string, id: string, props: Record<string, unknown> = {}) => ({
  type,
  props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const BUTTON = block('Button', 'ask', { action: { label: 'Ask', link: { kind: 'inquiry' } } })
const CART = block('InquiryCart', 'cart', { title: 'Basket', emptyText: 'Empty', submitLabel: 'Send', consentText: 'I agree.' })
const FORM = block('InquiryForm', 'form', { title: 'Ask', submitLabel: 'Send', consentText: 'I agree.', successMessage: 'OK' })

function open(home: readonly unknown[]) {
  const demo = buildDemoCompileInput()
  const page = { root: { props: { title: 'Home' } }, content: [...home] }
  const pages = demo.site.pages.map((p) =>
    p.type === 'HOME' ? { ...p, document: { schemaVersion: 1, locales: { en: page } } } : p,
  ) as CompileInput['site']['pages']
  const release = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    site: { settings: { ...demo.site.settings, defaultLocale: 'en', locales: ['en'] }, pages },
  })
  const window = new Window({
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const document = new window.DOMParser().parseFromString(release.files['index.html']?.content ?? '', 'text/html')
  const assign = vi.fn()
  const js = release.files[release.hashedInteractiveJsPath ?? '']?.content ?? ''
  runInNewContext(js, { document, window: { location: { pathname: '/', assign } }, fetch: () => Promise.reject(new Error('no network')) }, { timeout: 1000 })
  const click = (selector: string) => {
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
    const link = document.querySelector(selector)
    if (!link) throw new Error(`No link ${selector}`)
    link.dispatchEvent(event)
    return event
  }
  return { document, assign, click }
}

describe('the script of an #inquiry link', () => {
  it('a page without a form: goes to the page that has one', () => {
    const page = open([BUTTON])
    expect(page.document.getElementById('inquiry')?.getAttribute('data-inquiry-fallback')).toBe('true')
    expect(page.click('main a[href="#inquiry"]').defaultPrevented).toBe(true)
    expect(page.assign.mock.calls).toEqual([['/contact#inquiry']])
  })

  it('a page whose form has an id of its own: the browser does it, too', () => {
    const page = open([BUTTON, CART])
    expect(page.click('main a[href="#inquiry"]').defaultPrevented).toBe(false)
    expect(page.assign).not.toHaveBeenCalled()
    expect(page.document.getElementById('cart')?.closest('#inquiry')).toBeTruthy()
    // without the script the browser lands at that form itself: the id stands around it, once, and no extra line is added
    expect(page.document.getElementById('inquiry')?.querySelector('form[data-inquiry-form]')).toBeTruthy()
    expect(page.document.querySelector('[data-inquiry-fallback]')).toBeNull()
  })

  it('a page with the anchor itself: the browser does it', () => {
    const page = open([BUTTON, FORM])
    expect(page.document.getElementById('inquiry')?.getAttribute('data-inquiry-fallback')).toBeNull()
    expect(page.click('main a[href="#inquiry"]').defaultPrevented).toBe(false)
    expect(page.assign).not.toHaveBeenCalled()
  })
})
