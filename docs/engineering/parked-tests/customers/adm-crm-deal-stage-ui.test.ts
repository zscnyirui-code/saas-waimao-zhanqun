// @vitest-environment happy-dom
// D4-02: "My open deals" lets the member move a named deal and close it as won or lost with the reason.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/customers/open-deals/en.json'
import { OpenDeals } from '@/app/customers/open-deals/open-deals'

const DEAL = 'd4020000-0000-4000-8000-000000000001'
const STAGE_URL = `/api/crm/deals/${DEAL}/stage`
let host: HTMLElement
let root: Root
let closed = false
let putStatus = 200
const puts: unknown[] = []

beforeEach(() => {
  closed = false
  putStatus = 200
  puts.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input === '/api/crm/deals/edit-baselines') {
      return Response.json({ items: closed ? [] : [{ id: DEAL, expectedNextFollowUpOn: null, expected: null }], nextCursor: null })
    }
    if (input !== STAGE_URL) throw new Error(`unexpected request ${input}`)
    if ((init?.method ?? 'GET') === 'GET') return Response.json({ id: DEAL, stage: 'NEGOTIATING' })
    expect(init?.method).toBe('PUT')
    puts.push(JSON.parse(String(init?.body)))
    if (putStatus !== 200) return Response.json({ code: 'conflict' }, { status: putStatus })
    closed = true
    return Response.json({ stage: 'LOST', changed: true })
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const click = async (button: HTMLElement | null | undefined) => {
  if (!button) throw new Error('control not found')
  await act(async () => button.click())
  await settle()
}
async function fill(selector: string, value: string, event: 'input' | 'change') {
  const field = host.querySelector<HTMLInputElement>(selector)
  if (!field) throw new Error(`no field ${selector}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event(event, { bubbles: true }))
  })
}
async function openForm() {
  await act(async () => root.render(createElement(OpenDeals, { t: en, labels: { [DEAL]: 'LED panels · Buyer' } })))
  await click(host.querySelector('button'))
  expect(host.textContent).toContain('LED panels · Buyer')
  await click(host.querySelector<HTMLButtonElement>('li [data-action="change-deal-stage"]'))
  expect(host.querySelector<HTMLSelectElement>('li select[name="stage"]')?.value).toBe('NEGOTIATING')
}
async function submitLost() {
  await fill('li select[name="stage"]', 'LOST', 'change')
  await fill('li [name="closeReason"]', 'Price too high', 'input')
  await click(host.querySelector<HTMLButtonElement>('li form button[type="submit"]'))
}

it('closes a deal as lost with the reason and takes it off the open list', async () => {
  await openForm()
  await submitLost()
  expect(puts).toEqual([{ expectedStage: 'NEGOTIATING', stage: 'LOST', closeReason: 'Price too high' }])
  expect(host.textContent).not.toContain('LED panels · Buyer')
})

it('keeps the deal listed and says so when the change is refused', async () => {
  await openForm()
  putStatus = 409
  await submitLost()
  expect(puts).toHaveLength(1)
  expect(host.textContent).toContain('LED panels · Buyer')
  expect(host.querySelector('li [role="alert"]')?.textContent?.trim()).toMatch(/\S/)
})
