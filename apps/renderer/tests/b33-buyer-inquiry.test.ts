// What a buyer sees around an inquiry: a confirmation in place of the sent form, the site's own look on the
// generated pages, and a way to send drawings from the product and contact forms.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { renderInquiryBasketPage } from '../src/buyer-pages-templates.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

interface El {
  value: string
  checked: boolean
  hidden: boolean
  textContent: string
  getAttribute(name: string): string | null
  dispatchEvent(ev: unknown): boolean
  querySelector(sel: string): El | null
}
interface Win {
  document: { body: { innerHTML: string }; activeElement: El | null; querySelector(sel: string): El | null }
  location: unknown
  history: unknown
  localStorage: { setItem(k: string, v: string): void; getItem(k: string): string | null }
  Event: new (type: string, init?: Record<string, unknown>) => unknown
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => Win }

describe('b33 a sent inquiry', () => {
  it.each(['en', 'zh-CN', 'zh-TW', 'ar'] as const)('%s: the confirmation with the reference takes the place of the form', async (locale) => {
    const page = renderInquiryBasketPage({ locale, themePreset: 'industrial-catalog', brandName: 'Acme', legalEntityName: 'Acme', items: [] })
    const win = new Window({ url: 'https://acme.example/inquiry-basket' })
    win.document.body.innerHTML = /<body>([\s\S]*?)<script>/.exec(page.html)?.[1] ?? ''
    const storeKey = 'bt:inquiry-basket:v1:https://acme.example:Acme'
    win.localStorage.setItem(storeKey, JSON.stringify([{ sku: 'A-1', name: 'Lamp', quantity: 2, unitLabel: 'pcs' }]))
    runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(page.html)?.[1] ?? '', {
      window: win,
      document: win.document,
      location: win.location,
      history: win.history,
      localStorage: win.localStorage,
      FormData,
      URLSearchParams,
      crypto,
      fetch: async () => ({ ok: true, status: 202, json: async () => ({ receiptRef: 'INQ-0123456789ABCDEF' }) }),
      setTimeout,
      clearTimeout,
    })
    const el = (sel: string): El => {
      const found = win.document.querySelector(sel)
      if (!found) throw new Error(`missing ${sel}`)
      return found
    }
    el('#rfq-name').value = 'Bert'
    el('#rfq-email').value = 'bert@buyer.example'
    el('#rfq-notes').value = 'Please quote'
    el('form[data-basket-form] [name="consent"]').checked = true
    el('form[data-basket-form]').dispatchEvent(new win.Event('submit', { cancelable: true }))
    await new Promise((done) => setTimeout(done, 20))

    const done = el('[data-inquiry-done]')
    expect(done.textContent).toContain('INQ-0123456789ABCDEF')
    expect(done.getAttribute('tabindex')).toBe('-1')
    expect(win.document.activeElement).toBe(done)
    expect(el('form[data-basket-form]').hidden).toBe(true)
    expect(JSON.parse(win.localStorage.getItem(storeKey) ?? 'null')).toEqual([])
  })
})

describe('b33 the built site', () => {
  const demo = buildDemoCompileInput()
  const plain = demo
  // the merchant chose "Files (drawings, photos)" on the demo's inquiry forms
  const pages = JSON.parse(JSON.stringify(plain.site.pages).replaceAll('"extraFields":[', '"extraFields":["attachment",')) as typeof plain.site.pages
  const formsOf = (files: Record<string, { content?: unknown }>) =>
    Object.entries(files)
      .filter(([path]) => path.endsWith('.html'))
      .flatMap(([, f]) => (f.content as string).match(/<form[^>]*data-inquiry-form[\s\S]*?<\/form>/g) ?? [])
  const logoId = '00000000-0000-4000-8000-00000000b330'
  const built = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    buyerPages: { basket: { items: [] }, quoteCheckoutEntry: { enabled: true } },
    assets: new Map([
      ...(demo.assets ?? []),
      [logoId, { id: logoId, publicPath: '/assets/brand/logo.abc.png', width: 160, height: 48, altText: '', contentSha256: 'a'.repeat(64) }],
    ]),
    site: {
      ...demo.site,
      pages,
      settings: {
        ...demo.site.settings,
        header: { ...demo.site.settings.header, logo: { assetId: logoId, alt: 'Acme' } },
        theme: { ...demo.site.settings.theme, overrides: { color: { primary: '#7a1f5c' } } },
      },
    },
  } as never)
  const file = (path: string) => built.files[path]?.content as string

  it('gives the basket page the site logo and colours', () => {
    const basket = file('inquiry-basket/index.html')
    expect(basket).toMatch(/<a class="bt-brand" href="\/"[^>]*><img [^>]*logo\.abc\.png/)
    expect(basket).toContain('--bt-primary: #7a1f5c;')
  })

  it('gives the basket and quote pages the site fonts', () => {
    const home = file('index.html')
    const css = home.includes('--font-heading:') ? home : (Object.entries(built.files).find(([path]) => /assets\/.*\.css$/.test(path))?.[1].content as string)
    const stack = (name: string) => new RegExp(`--font-${name}: ([^;]+);`).exec(css)?.[1]
    expect(stack('heading')).toBeTruthy()
    const pages = Object.keys(built.files).filter((path) => /(^|\/)(inquiry-basket|quote|quote\/checkout)\/index\.html$/.test(path))
    expect(pages.length).toBeGreaterThanOrEqual(3)
    for (const path of pages) {
      const look = file(path).slice(file(path).lastIndexOf('<style>:root'))
      expect(look).toContain(`--bt-font-heading: ${stack('heading')};`)
      expect(look).toContain(`--bt-font-body: ${stack('body')};`)
    }
  })

  it('lets the inquiry forms take drawings when the merchant chose files, and only then', () => {
    const forms = formsOf(built.files)
    expect(forms.length).toBeGreaterThan(0)
    for (const form of forms) {
      expect(form).toMatch(/<input [^>]*name="attachments" type="file"/)
      expect(form).not.toContain('name="attachment"')
      expect(form).not.toMatch(/type="file"[^>]* required/)
    }
    const off = formsOf(createStaticSiteRenderer().compileStaticSiteRelease(plain).files)
    expect(off.length).toBeGreaterThan(0)
    for (const form of off) expect(form).not.toContain('type="file"')
  })

  it('keeps a saved file field optional and shows the merchant wording', () => {
    const compiled = createStaticSiteRenderer().compileStaticSiteRelease({
      ...plain,
      inquiryForm: {
        fields: [{ key: 'attachment', labelEn: 'Your drawing', labelZh: '图纸', required: true }],
        postSubmitMessageEn: 'Thanks.',
        postSubmitMessageZh: '谢谢。',
      },
    })
    for (const form of formsOf(compiled.files)) {
      expect(form).toMatch(/-files">(Your drawing|图纸)<\/label>/)
      expect(form).not.toMatch(/type="file"[^>]* required/)
    }
  })

  it('sends a chosen drawing the way the basket page does, and nothing extra without one', async () => {
    const html = Object.entries(built.files)
      .filter(([path]) => path.endsWith('.html'))
      .map(([, f]) => f.content as string)
      .find((page) => /<form[^>]*data-inquiry-form/.test(page)) as string
    const script = Object.entries(built.files).find(([path]) => /assets\/site\..*\.js$/.test(path))?.[1].content as string
    for (const chosen of [[new File(['%PDF-1'], 'drawing.pdf')], []]) {
      const sent: { headers: Record<string, string>; body: FormData }[] = []
      const win = new Window({ url: 'https://acme.example/contact' })
      win.document.body.innerHTML = /<form[^>]*data-inquiry-form[\s\S]*?<\/form>/.exec(html)?.[0] ?? ''
      let submit: ((ev: unknown) => void) | undefined
      const fields = new FormData()
      for (const [k, v] of Object.entries({ name: 'Bert', email: 'bert@buyer.example', message: 'Quote', consent: 'on', 'cf-turnstile-response': 't' }))
        fields.append(k, v)
      fields.append('attachments', new File([], ''))
      const form = {
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          if (type === 'submit') submit = fn
        },
        querySelector: (sel: string) => (sel === 'input[type="file"]' ? { files: chosen, getAttribute: () => '' } : null),
        getAttribute: () => null,
        closest: () => null,
      }
      runInNewContext(script, {
        window: {},
        document: {
          querySelectorAll: (sel: string) => (sel === 'form[data-inquiry-form]' ? [form] : []),
          querySelector: () => null,
          documentElement: win.document.querySelector('html'),
          addEventListener: () => {},
        },
        location: { pathname: '/contact' },
        FormData: class extends FormData {
          constructor(source?: unknown) {
            super()
            if (source === form) for (const [k, v] of fields) this.append(k, v)
          }
        },
        crypto,
        fetch: async (_url: string, init: { headers: Record<string, string>; body: FormData }) => {
          sent.push(init)
          return { ok: false, status: 500, text: async () => '' }
        },
        setTimeout,
        clearTimeout,
      })
      submit?.({ preventDefault: () => {} })
      await new Promise((done) => setTimeout(done, 10))
      const [request] = sent
      if (chosen.length === 0) {
        expect(request?.headers['X-Inquiry-Attachments']).toBeUndefined()
        expect(request?.body.has('attachments')).toBe(false)
        continue
      }
      expect(request?.headers['X-Inquiry-Attachments']).toBe('1')
      expect((request?.body.getAll('attachments') as File[]).map((f) => f.name)).toEqual(['drawing.pdf'])
      const payload = JSON.parse(String(request?.body.get('payload')))
      expect(payload).toMatchObject({ name: 'Bert', email: 'bert@buyer.example', message: 'Quote', consent: true, landingPath: '/contact' })
      expect(payload.idempotencyKey.length).toBeGreaterThan(7)
    }
  })
})

describe('b33 the fixed bottom button on the inquiry basket', () => {
  it('sends the form instead of reloading the page, and goes once the inquiry is sent', async () => {
    const page = renderInquiryBasketPage({ locale: 'en', themePreset: 'industrial-catalog', brandName: 'Acme', legalEntityName: 'Acme', items: [] })
    const win = new Window({ url: 'https://acme.example/inquiry-basket' })
    win.document.body.innerHTML = /<body>([\s\S]*?)<script>/.exec(page.html)?.[1] ?? ''
    const sent: string[] = []
    runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(page.html)?.[1] ?? '', {
      window: win,
      document: win.document,
      location: win.location,
      history: win.history,
      localStorage: win.localStorage,
      FormData,
      URLSearchParams,
      crypto,
      fetch: async (_url: string, init: { body: string }) => {
        sent.push(init.body)
        return { ok: true, status: 202, json: async () => ({ receiptRef: 'INQ-0123456789ABCDEF' }) }
      },
      setTimeout,
      clearTimeout,
    })
    const bar = () => win.document.querySelector('[data-mobile-sticky-bar]')
    expect(bar()?.querySelector('a[href$="/inquiry-basket"]')).toBeNull()
    const button = bar()?.querySelector('button[type="submit"]') as El
    const form = win.document.querySelector('form[data-basket-form]') as El
    expect(button.getAttribute('form')).toBe(form.getAttribute('id'))
    const field = (sel: string) => win.document.querySelector(sel) as El
    field('#rfq-name').value = 'Bert'
    field('#rfq-email').value = 'bert@buyer.example'
    field('#rfq-notes').value = 'Please quote'
    field('form[data-basket-form] [name="consent"]').checked = true
    ;(button as unknown as { click(): void }).click()
    await new Promise((done) => setTimeout(done, 20))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('Please quote')
    expect(bar()?.querySelector('button[type="submit"]')).toBeNull()
  })
})
