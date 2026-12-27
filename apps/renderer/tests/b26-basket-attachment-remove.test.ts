// The basket page's attachment picker: the chosen files are listed with a remove button each,
// and the file messages follow the current selection instead of waiting for the next submit.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { renderInquiryBasketPage } from '../src/buyer-pages-templates.ts'

interface El {
  value: string
  files: ArrayLike<{ name: string }> & Iterable<{ name: string }>
  textContent: string
  checked: boolean
  className: string
  click(): void
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): El | null
  querySelectorAll(sel: string): Iterable<El>
}

interface Win {
  document: { body: { innerHTML: string }; activeElement: El | null; querySelector(sel: string): El | null; querySelectorAll(sel: string): Iterable<El> }
  location: unknown
  history: unknown
  localStorage: unknown
  Event: new (type: string, init?: Record<string, unknown>) => unknown
  DataTransfer: new () => { items: { add(file: unknown): void }; files: El['files'] }
  File: new (parts: unknown[], name: string) => unknown
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as { Window: new (opts?: Record<string, unknown>) => Win }

type Locale = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

function open(locale: Locale = 'en', reply?: { status: number; body: unknown }) {
  const page = renderInquiryBasketPage({ locale, themePreset: 'industrial-catalog', brandName: 'Acme', legalEntityName: 'Acme Co., Ltd.', items: [] })
  const win = new Window({ url: 'https://acme.example/inquiry-basket' })
  win.document.body.innerHTML = /<body>([\s\S]*?)<script>/.exec(page.html)?.[1] ?? ''
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(page.html)?.[1] ?? '', {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    localStorage: win.localStorage,
    Event: win.Event,
    DataTransfer: win.DataTransfer,
    FormData,
    URLSearchParams,
    crypto,
    fetch: async () => ({ ok: false, status: reply?.status ?? 500, json: async () => reply?.body }),
    setTimeout,
    clearTimeout,
  })
  const el = (sel: string): El => {
    const found = win.document.querySelector(sel)
    if (!found) throw new Error(`missing ${sel}`)
    return found
  }
  const picker = el('[data-inquiry-files]')
  const pick = (...files: Array<[string, number]>) => {
    const dt = new win.DataTransfer()
    for (const [name, size] of files) dt.items.add(new win.File([new Uint8Array(size)], name))
    picker.files = dt.files
    picker.dispatchEvent(new win.Event('change', { bubbles: true }))
  }
  const rows = () => [...win.document.querySelectorAll('[data-inquiry-file-list] li')]
  const buttons = () => [...win.document.querySelectorAll('[data-inquiry-file-list] button')]
  const chosen = () => [...picker.files].map((f) => f.name)
  return {
    win,
    el,
    picker,
    pick,
    rows,
    buttons,
    chosen,
    status: () => el('#basket-live-status').textContent,
    fileError: () => el('#rfq-attachments-error').textContent,
  }
}

const MB = 1024 * 1024

describe('b26 basket attachments: remove a chosen file', () => {
  it('lists each chosen file and removes exactly the one asked for, keeping the keyboard in place', () => {
    const page = open()
    page.pick(['drawing.pdf', 10], ['<img src=x>.step', 10])
    expect(page.rows().map((r) => r.querySelector('bdi')?.textContent)).toEqual(['drawing.pdf', '<img src=x>.step'])
    expect(page.buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['Remove drawing.pdf', 'Remove <img src=x>.step'])
    expect(page.buttons().map((b) => [b.getAttribute('type'), b.className.includes('bt-btn')])).toEqual([
      ['button', true],
      ['button', true],
    ])

    page.buttons()[0]?.click()
    expect(page.chosen()).toEqual(['<img src=x>.step'])
    expect(page.rows()).toHaveLength(1)
    expect(page.win.document.activeElement).toBe(page.buttons()[0])
    expect(page.el('[data-inquiry-files-announce]').textContent).toBe('drawing.pdf removed.')
    expect(page.el('[data-inquiry-files-announce]').getAttribute('role')).toBe('status')

    page.buttons()[0]?.click()
    expect(page.chosen()).toEqual([])
    expect(page.rows()).toHaveLength(0)
    expect(page.win.document.activeElement).toBe(page.picker)
  })

  it('shows count, size and type faults under the picker as soon as the selection changes', () => {
    const page = open()
    expect(page.picker.getAttribute('aria-describedby')).toBe('rfq-attachments-error')
    expect(page.el('#rfq-attachments-error').getAttribute('role')).toBe('alert')
    expect(page.picker.getAttribute('aria-invalid')).toBeNull()
    page.pick(['a.pdf', 1], ['b.pdf', 1], ['c.pdf', 1], ['d.pdf', 1])
    expect(page.fileError()).toBe('Attach at most 3 files.')
    expect(page.picker.getAttribute('aria-invalid')).toBe('true')
    expect(page.status()).toBe('')
    page.buttons()[3]?.click()
    expect(page.fileError()).toBe('')
    expect(page.picker.getAttribute('aria-invalid')).toBeNull()
    page.pick(['big.pdf', 5 * MB + 1])
    expect(page.fileError()).toContain('The files are too large')
    page.pick(['macro.exe', 1])
    expect(page.fileError()).toContain('This file type is not accepted')
    page.pick(['Photo.JPG', 1], ['part.stp', 1])
    expect(page.fileError()).toBe('')
  })

  const fill = (page: ReturnType<typeof open>) => {
    page.el('[name="name"]').value = 'Ann'
    page.el('[name="email"]').value = 'ann@example.com'
    page.el('[name="message"]').value = 'Quote please'
    page.el('[name="consent"]').checked = true
  }
  const send = (page: ReturnType<typeof open>) => page.el('form[data-basket-form]').dispatchEvent(new page.win.Event('submit', { cancelable: true }))
  const watchScroll = (page: ReturnType<typeof open>) => {
    const seen: unknown[] = []
    Object.assign(page.el('#rfq-attachments-error'), { scrollIntoView: (how: unknown) => seen.push(how) })
    return seen
  }

  it('takes the buyer back to the picker when sending finds a file fault', () => {
    const page = open()
    const scrolled = watchScroll(page)
    page.pick(['macro.exe', 1])
    fill(page)
    send(page)
    expect(page.fileError()).toContain('This file type is not accepted')
    expect(page.status()).toBe('')
    expect(page.win.document.activeElement).toBe(page.picker)
    expect(scrolled).toHaveLength(1)
  })

  it('puts a server file refusal under the picker, goes there, and drops it once the files change', async () => {
    const page = open('en', { status: 503, body: { code: 'attachment_unavailable' } })
    const scrolled = watchScroll(page)
    page.pick(['a.pdf', 1])
    send(page)
    const incomplete = page.status()
    expect(incomplete).not.toBe('')
    page.pick(['b.pdf', 1])
    expect(page.status()).toBe(incomplete)

    fill(page)
    send(page)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(page.fileError()).toContain('Files cannot be accepted right now')
    expect(page.status()).toBe('')
    expect(page.win.document.activeElement).toBe(page.picker)
    expect(scrolled).toHaveLength(1)
    page.buttons()[0]?.click()
    expect(page.fileError()).toBe('')
  })

  it('keeps other server refusals by the send button', async () => {
    const page = open('en', { status: 429, body: { code: 'rate_limited' } })
    page.pick(['a.pdf', 1])
    fill(page)
    send(page)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(page.status()).not.toBe('')
    expect(page.fileError()).toBe('')
    expect(page.picker.getAttribute('aria-invalid')).toBeNull()
  })

  it('labels the button in every storefront language', () => {
    const labels = (['en', 'zh-CN', 'zh-TW', 'ar'] as const).map((locale) => {
      const page = open(locale)
      page.pick(['a.pdf', 1])
      const button = page.buttons()[0]
      button?.click()
      expect(page.el('[data-inquiry-files-announce]').textContent).toContain('a.pdf')
      return button?.textContent
    })
    expect(labels).toEqual(['Remove', '移除', '移除', 'إزالة'])
  })
})
