// @vitest-environment happy-dom
// B2-07 /onboarding/fact-review: a card marked with "Skip & Flag" is still marked after the page is opened again.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OnboardingFactSwipeWorkbench } from '@/app/onboarding/fact-review/fact-swipe-workbench'
import en from '@/app/onboarding/fact-review/messages.en.json'

const uid = (n: number) => `9c000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fact = (n: number, key: string, status: 'DRAFT' | 'CONFIRMED' = 'DRAFT') => ({
  id: uid(n),
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: null,
  attributeKey: key,
  valueDisplay: `value ${n}`,
  riskLevel: 'LOW',
  status,
  effectiveStatus: status === 'DRAFT' ? 'pending' : 'confirmed',
  effectiveExpired: false,
  validUntil: null,
  updatedAtIso: '2031-01-09T00:00:00.000Z',
})
type Fact = ReturnType<typeof fact>

let ledger: Fact[]
let host: HTMLDivElement
let root: Root | null
beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const confirmed = /^\/api\/merchant\/facts\/([^/]+)\/confirm$/.exec(input)?.[1]
      if (confirmed && init?.method === 'POST') {
        ledger = ledger.map((f) => (f.id === confirmed ? { ...f, status: 'CONFIRMED', effectiveStatus: 'confirmed' } : f))
        return Response.json({ fact: ledger.find((f) => f.id === confirmed) })
      }
      if (input !== '/api/merchant/facts') throw new Error(`Unexpected request: ${input}`)
      const pending = ledger.filter((f) => f.status === 'DRAFT').length
      return Response.json({ utcToday: '2031-01-10', counts: { pending, confirmed: ledger.length - pending, expired: 0, rejected: 0 }, items: ledger })
    }),
  )
  host = document.createElement('div')
  document.body.append(host)
  root = null
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

/** Leaves the page and opens it again: component state is gone, only what was kept remains. */
async function open() {
  await act(async () => root?.unmount())
  root = createRoot(host)
  await act(async () => root?.render(h(OnboardingFactSwipeWorkbench, { locale: 'en' })))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}
const deck = () => {
  const el = host.querySelector<HTMLElement>('[data-fact-review-card="swipe-deck"]')
  if (!el) throw new Error('Missing deck')
  return el
}
const flaggedCount = () => deck().getAttribute('data-deck-flagged-count')
const press = async (action: string) => {
  const button = deck().querySelector<HTMLButtonElement>(`button[data-deck-action="${action}"]`)
  if (!button || button.disabled) throw new Error(`Button not available: ${action}`)
  await act(async () => button.click())
}
/** The active card's value and whether it carries the "flagged" badge. */
const card = () => {
  const el = deck().querySelector('[data-fact-swipe-card]')
  return { value: el?.querySelector('[data-fact-value]')?.textContent, flagged: el?.textContent?.includes(en.deck.flaggedBadge) }
}

it('keeps the mark on the same fact after a reload, also when new facts moved its position', async () => {
  ledger = [fact(1, 'employee_count'), fact(2, 'workshop_summary')]
  await open()
  expect(flaggedCount()).toBe('0')
  await press('skip')
  expect(flaggedCount()).toBe('1')

  // a newly read fact is listed first, so every position number shifts
  ledger = [fact(3, 'export_markets'), ...ledger]
  await open()
  expect(flaggedCount()).toBe('1')
  expect(card()).toEqual({ value: 'value 3', flagged: false })
  await press('skip')
  expect(card()).toEqual({ value: 'value 1', flagged: true })
})

it('drops the mark when the fact is decided, here or on another page', async () => {
  ledger = [fact(1, 'employee_count'), fact(2, 'workshop_summary')]
  await open()
  await press('skip')
  await press('skip')
  expect(flaggedCount()).toBe('2')
  await open()
  expect(flaggedCount()).toBe('2')

  await press('confirm')
  expect(flaggedCount()).toBe('1')
  await open()
  expect(flaggedCount()).toBe('1')

  ledger = ledger.map((f) => ({ ...f, status: 'CONFIRMED', effectiveStatus: 'confirmed' }))
  await open()
  expect(flaggedCount()).toBe('0')
})

it("does not show one workspace's marks in another workspace", async () => {
  const mine = [fact(1, 'employee_count')]
  ledger = mine
  await open()
  await press('skip')
  ledger = [fact(21, 'employee_count')]
  await open()
  expect(flaggedCount()).toBe('0')
  expect(card()).toEqual({ value: 'value 21', flagged: false })
  ledger = mine
  await open()
  expect(flaggedCount()).toBe('1')
})
