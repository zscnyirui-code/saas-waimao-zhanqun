// @vitest-environment happy-dom
// #23 /customers, D4-01: "Add customer" also takes the company, country and phone the contact record holds.
// What the form sends is read with the parser the import route uses.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AddCustomerForm } from '@/app/customers/add-customer'
import { parseBuyerContactImport } from '@/server/buyer-contact-csv'

let host: HTMLElement
let root: Root
const sent: unknown[] = []

beforeEach(() => {
  sent.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    expect(input).toBe('/api/crm/contacts/import')
    sent.push(JSON.parse(String(init?.body)))
    // "Already exists" keeps the form on the page; a saved contact reloads it.
    return Response.json({ imported: 0, skipped: 1 })
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function save(locale: string, values: Record<string, string>) {
  await act(async () => root.render(createElement(AddCustomerForm, { locale })))
  for (const [name, value] of Object.entries(values)) {
    const field = host.querySelector<HTMLInputElement>(`form [name="${name}"]`)
    expect(field, `the form has no ${name} field`).not.toBeNull()
    if (!field) return
    expect(field.closest('label')?.textContent?.trim() || field.getAttribute('aria-label')).toMatch(/\S/)
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
  }
  await act(async () => {
    host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

it.each(['en', 'zh-CN'])('%s: saves company, country and phone with the contact', async (locale) => {
  await save(locale, { name: 'Clara "CH" Hoffmann', email: 'clara@zeta.test', company: 'Zeta, GmbH', country: 'DE', phone: '+49 30 1234567' })
  expect(sent).toHaveLength(1)
  expect(parseBuyerContactImport(sent[0])?.contacts).toEqual([
    { email: 'clara@zeta.test', name: 'Clara "CH" Hoffmann', company: 'Zeta, GmbH', country: 'DE', phone: '+49301234567' },
  ])
})

it('leaves the new fields optional', async () => {
  await save('en', { name: 'Noor', email: 'noor@beta.test' })
  for (const name of ['company', 'country', 'phone']) {
    expect(host.querySelector<HTMLInputElement>(`form [name="${name}"]`)?.required, name).toBe(false)
  }
  expect(parseBuyerContactImport(sent[0])?.contacts).toEqual([{ email: 'noor@beta.test', name: 'Noor', company: null, country: null, phone: null }])
})
