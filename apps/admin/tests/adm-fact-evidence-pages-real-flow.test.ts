// @vitest-environment happy-dom
// B2-05, B2-06 on the pages: evidence is picked, stored and shown again; no page confirms such a fact without it.
// Real page components, real routes, real migrations.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/facts',
  useSearchParams: () => new URLSearchParams(),
}))

import { FactAdjudicateWorkbench } from '@/app/facts/adjudicate/fact-adjudicate-workbench'
import { IntakeParseWorkbench } from '@/app/facts/intake-parse/intake-parse-workbench'
import { OnboardingFactSwipeWorkbench } from '@/app/onboarding/fact-review/fact-swipe-workbench'
import { OnboardingPlanEstimateWorkbench } from '@/app/onboarding/plan-estimate/plan-estimate-workbench'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import { readFactReviewDetails } from '@/server/merchant-fact-review'
import { callFactRoute, openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

type Locale = 'en' | 'zh-CN'
const REF = 'CO-VN-2026-88901'
const NOT_CHECKED = { en: /not (yet )?(been )?checked/i, 'zh-CN': /(未|尚未|还没有)(经过?)?(核验|检查|核对)/ } as const
const EVIDENCE_STEP = 'a[href^="/facts/adjudicate"]'
// two onboarding pages have a locked link to /facts, which leads on to the evidence step
const TOWARDS_EVIDENCE = 'a[href^="/facts"]'

describe('evidence on the fact pages', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let outsider: Workspace
  let host: HTMLDivElement
  let root: Root | null = null
  let n = 0
  let posts: string[] = []

  const settle = (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        check()
      },
      { timeout: 5_000 },
    )
  const close = async () => {
    await act(async () => root?.unmount())
    root = null
    host?.remove()
  }
  /** Opens a page, closing the one before: the second open of a page is a reload. */
  const open = async (locale: Locale, page: ReactElement) => {
    await close()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const props = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: page }
    await act(async () => root?.render(h(NextIntlClientProvider, props)))
  }
  const find = <T extends HTMLElement>(selector: string, within: ParentNode = document): T => {
    const el = within.querySelector<T>(selector)
    if (!el) throw new Error(`missing on the page: ${selector}`)
    return el
  }
  const click = (selector: string, within?: ParentNode) => act(async () => find(selector, within).click())
  const type = (value: string) =>
    act(async () => {
      const input = find<HTMLInputElement>('input[data-evidence-input]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const pick = (fileId: string) =>
    act(async () => {
      const select = find<HTMLSelectElement>('select[data-evidence-file]')
      select.value = fileId
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  const choices = () => [...find('select[data-evidence-file]').querySelectorAll('option')].map((o) => o.value).filter(Boolean)
  const usable = (button: HTMLButtonElement | null | undefined) => Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true')

  const openAdjudicate = async (locale: Locale) => {
    await open(locale, h(FactAdjudicateWorkbench, { locale }))
    await settle(() => expect(host.textContent).not.toContain('Synchronizing latest merchant facts snapshot'))
  }
  const openLedger = async (locale: Locale) => {
    if (!ctx.session) throw new Error('no session')
    const snapshot = await listMerchantFactsSnapshot(env.db, ctx.session, undefined, locale)
    const reviewDetails = await readFactReviewDetails(env.db, ctx.session, locale)
    await open(locale, h(FactsDesktopWorkbench, { locale, incotermsTitle: 'Incoterms', liveEnabled: true, initialSnapshot: snapshot, reviewDetails }))
  }
  const ledgerRow = (attributeKey: string) => {
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find((tr) => tr.textContent?.includes(attributeKey))
    if (!row) throw new Error(`no ledger row for ${attributeKey}`)
    return row
  }
  const start = async () => {
    const ws = await env.workspace(`evidence-page-${++n}`)
    ctx.session = ws.OWNER
    posts = []
    return ws
  }

  beforeAll(async () => {
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    outsider = await env.workspace('evidence-page-outsider')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(input)
      return callFactRoute(input, init)
    })
  }, 180_000)
  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it.each([
    ['en', 'country_of_origin', 'Made in Vietnam', REF, 'ORIGIN_PROOF'],
    ['zh-CN', 'country_of_origin', '越南制造', REF, 'ORIGIN_PROOF'],
    ['en', 'certificate_no', 'TUV-CE-2026-5509', 'TUV-CE-2026-5509', null],
  ] as const)('%s: %s is adopted with a file and a number, both are stored and shown after a reload', async (locale, key, value, reference, kind) => {
    const ws = await start()
    const fileId = await env.file(ws, 'proof-2026.pdf')
    const rejected = await env.file(ws, 'infected.pdf', 'REJECTED')
    const foreign = await env.file(outsider, `theirs-${n}.pdf`)
    const factId = await env.draft(ws, key, value)

    await openAdjudicate(locale)
    await settle(() => expect(choices()).toEqual([fileId]))
    expect(choices()).not.toContain(rejected)
    expect(choices()).not.toContain(foreign)

    // the number alone is not evidence
    await type(reference)
    await click('button[data-adjudicate-action="adopt-a"]')
    expect(host.querySelector('dialog[data-adjudicate-dialog="confirm"][open]')).toBeNull()
    expect(find('select[data-evidence-file]').getAttribute('aria-invalid')).toBe('true')
    expect(find('[data-evidence-error="true"]').getAttribute('role')).toBe('alert')
    expect(posts).toEqual([])

    await pick(fileId)
    await click('button[data-adjudicate-action="adopt-a"]')
    expect(find('dialog[data-adjudicate-dialog="confirm"][open]').textContent).toContain('proof-2026.pdf')
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(host.querySelector('[data-adjudicate-receipt]')).not.toBeNull())

    const rows = await env.evidence(factId)
    expect(rows).toMatchObject([{ source_file_id: fileId, note: reference, check_status: 'PENDING', created_by: ws.OWNER.userId }])
    if (kind) expect(rows[0]?.kind).toBe(kind)
    expect(await env.status(factId)).toBe('CONFIRMED')

    const told = find('[data-receipt-evidence]').textContent ?? ''
    expect(told).toContain(String(rows[0]?.note))
    expect(told).toContain('proof-2026.pdf')
    expect(told).toMatch(NOT_CHECKED[locale])
    expect(told).not.toMatch(/verified|已核验|已验证|核验通过/i)

    // reload: the ledger page reads it from the database
    await openLedger(locale)
    await click('button[value="confirmed"], [data-slot="segmented-control-item"]:nth-of-type(2)')
    const stored = find('[data-fact-evidence]', ledgerRow(key)).textContent ?? ''
    expect(stored).toContain(reference)
    expect(stored).toContain('proof-2026.pdf')
    expect(stored).toMatch(NOT_CHECKED[locale])

    // and so does this page when a newer value competes with it
    await env.draft(ws, key, 'another value')
    await openAdjudicate(locale)
    await settle(() => expect(find('[data-source-card="source-b"]').textContent).toContain(reference))
    expect(find('[data-source-card="source-b"]').textContent).toMatch(NOT_CHECKED[locale])
  })

  it('attaches the evidence to the value that was chosen, not to the one it competes with', async () => {
    const ws = await start()
    const fileId = await env.file(ws, 'co.pdf')
    const older = await env.draft(ws, 'country_of_origin', 'Malaysia')
    const newer = await env.draft(ws, 'country_of_origin', 'Vietnam')
    await openAdjudicate('en')
    await settle(() => expect(choices()).toEqual([fileId]))
    expect(find('[data-source-card="source-b"]').textContent).toContain('Malaysia')
    await type(REF)
    await pick(fileId)
    await click('button[data-adjudicate-action="adopt-b"]')
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(host.querySelector('[data-adjudicate-receipt]')).not.toBeNull())
    expect([await env.status(older), await env.status(newer)]).toEqual(['CONFIRMED', 'REJECTED'])
    expect(await env.evidence(older)).toMatchObject([{ source_file_id: fileId, note: REF }])
    expect(await env.evidence(newer)).toEqual([])
  })

  it('does not name a typed number in the receipt when nothing was stored', async () => {
    const ws = await start()
    await env.confirmed(ws, 'country_of_origin', 'Malaysia')
    await env.draft(ws, 'country_of_origin', 'Vietnam')
    await openAdjudicate('en')
    await type(REF)
    await click('button[data-adjudicate-action="adopt-b"]') // keep the confirmed value: no new confirmation
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(host.querySelector('[data-adjudicate-receipt]')).not.toBeNull())
    expect(find('[data-adjudicate-receipt]').textContent).not.toContain(REF)

    // an ordinary fact is confirmed without a file; the optional number is not claimed either
    const ordinary = await env.draft(ws, 'workshop_summary', '6 lines')
    await openAdjudicate('en')
    await settle(() => expect(host.querySelector('[data-conflict-item]')).not.toBeNull())
    await type('WS-2026-01')
    await click('button[data-adjudicate-action="adopt-a"]')
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(host.querySelector('[data-adjudicate-receipt]')).not.toBeNull())
    expect(await env.status(ordinary)).toBe('CONFIRMED')
    expect(find('[data-adjudicate-receipt]').textContent).not.toContain('WS-2026-01')
    expect(await env.evidenceTotal(ws)).toBe(0)
  })

  it('shows an error and no receipt when the file is refused after it was picked', async () => {
    const ws = await start()
    const fileId = await env.file(ws, 'co.pdf', 'PENDING')
    const factId = await env.draft(ws, 'country_of_origin', 'Vietnam')
    await openAdjudicate('en')
    await settle(() => expect(choices()).toEqual([fileId]))
    await type(REF)
    await pick(fileId)
    await env.sql("UPDATE source_file SET scan_status = 'REJECTED', scan_reason = 'virus found: Test-Signature' WHERE id = $1", [fileId])
    await click('button[data-adjudicate-action="adopt-a"]')
    await click('button[data-dialog-submit="confirm"]')
    await settle(() => expect(host.querySelector('[data-adjudicate-error]')).not.toBeNull())
    expect(find('[data-adjudicate-error]').textContent).toMatch(/file/i)
    expect(host.querySelector('[data-adjudicate-receipt]')).toBeNull()
    expect(await env.status(factId)).toBe('DRAFT')
    expect(await env.evidence(factId)).toEqual([])
  })

  it('stores one row on a double click', async () => {
    const ws = await start()
    const fileId = await env.file(ws, 'co.pdf')
    const factId = await env.draft(ws, 'country_of_origin', 'Vietnam')
    await openAdjudicate('en')
    await settle(() => expect(choices()).toEqual([fileId]))
    await type(REF)
    await pick(fileId)
    await click('button[data-adjudicate-action="adopt-a"]')
    const submit = find<HTMLButtonElement>('button[data-dialog-submit="confirm"]')
    await act(async () => {
      submit.click()
      submit.click()
    })
    await settle(() => expect(host.querySelector('[data-adjudicate-receipt]')).not.toBeNull())
    expect(await env.evidence(factId)).toHaveLength(1)
    expect(await env.confirmations(factId)).toBe(1)
  })

  it.each(['en', 'zh-CN'] as const)('%s: /facts sends facts that need evidence to the evidence step and confirms ordinary ones', async (locale) => {
    const ws = await start()
    await env.draft(ws, 'country_of_origin', 'Vietnam')
    await env.draft(ws, 'certificate_no', 'TUV-1')
    const ordinary = await env.draft(ws, 'workshop_summary', '6 lines')
    await openLedger(locale)
    for (const key of ['country_of_origin', 'certificate_no']) {
      const row = ledgerRow(key)
      expect([key, usable(row.querySelector<HTMLButtonElement>('button[data-fact-live-action="confirm"]'))]).toEqual([key, false])
      expect(row.querySelector(EVIDENCE_STEP), key).not.toBeNull()
      const queue = find('[data-fact-review-queue]')
      const item = [...queue.querySelectorAll<HTMLButtonElement>('[data-fact-queue-item]')].find((b) => b.textContent?.includes(key))
      await act(async () => item?.click())
      expect([key, usable(queue.querySelector<HTMLButtonElement>('[data-fact-queue-action="open-confirm"]'))]).toEqual([key, false])
      expect(find('[role="alert"]', queue).querySelector(EVIDENCE_STEP), key).not.toBeNull()
    }
    await click('button[data-fact-live-action="confirm"]', ledgerRow('workshop_summary'))
    await settle(() => expect(posts).toEqual([`/api/merchant/facts/${ordinary}/confirm`]))
    await vi.waitFor(async () => expect(await env.status(ordinary)).toBe('CONFIRMED'))
  })

  describe('the other pages that confirm facts', () => {
    // each presses confirm on the origin claim if the page lets it, and returns the place where the page explains itself
    const pages: readonly { name: string; press: (value: string, factId: string) => Promise<() => ParentNode | null>; page: () => ReactElement }[] = [
      {
        name: 'phone cards',
        page: () => h(MobileApprovalWorkbench, { locale: 'en', initialTab: 'facts', autoLoad: true }),
        press: async (_value, factId) => {
          const card = () => host.querySelector(`[data-fact-approval-card="${factId}"]`)
          await settle(() => expect(card()).not.toBeNull())
          const button = card()?.querySelector<HTMLButtonElement>('button[data-fact-action="confirm"]')
          await act(async () => button?.click())
          return card
        },
      },
      {
        name: 'onboarding fact review',
        page: () => h(OnboardingFactSwipeWorkbench, { locale: 'en', workspaceId: ctx.session?.tenantId ?? '' }),
        press: async (value) => {
          const deck = () => find('[data-fact-review-card="swipe-deck"]')
          await settle(() => expect(host.querySelector('[data-fact-swipe-card]')).not.toBeNull())
          for (let i = 0; i < 3 && !find('[data-fact-swipe-card]').textContent?.includes(value); i++) await click('button[data-deck-action="skip"]')
          expect(find('[data-fact-swipe-card]').textContent).toContain(value)
          if (value === 'Made in Vietnam') expect(find('[data-fact-swipe-card]').getAttribute('data-evidence-status')).not.toBe('verified')
          await click('button[data-deck-action="confirm"]')
          return deck
        },
      },
      {
        name: 'onboarding estimate',
        page: () => h(OnboardingPlanEstimateWorkbench, { locale: 'en', initialTheme: 'industrial' as never, price: null }),
        press: async (value) => {
          const row = () => [...host.querySelectorAll('[data-fact-row]')].find((r) => r.textContent?.includes(value))
          await settle(() => expect(row()).toBeDefined())
          await act(async () => row()?.querySelector<HTMLButtonElement>('button[data-fact-confirm-btn]')?.click())
          return () => host.querySelector('[data-fact-confirm-error]') ?? row() ?? null
        },
      },
    ]

    it.each(pages)('$name: explains the evidence step, keeps the draft, and still confirms an ordinary fact', async ({ page, press }) => {
      const ws = await start()
      const ordinary = await env.draft(ws, 'workshop_summary', 'Six assembly lines')
      // read from an uploaded file: having a source is not the same as having evidence
      const origin = await env.draft(ws, 'country_of_origin', 'Made in Vietnam', { sourceFileId: await env.file(ws, 'brochure.pdf') })
      await open('en', page())
      const place = await press('Made in Vietnam', origin)
      await settle(() => expect(place()?.querySelector(TOWARDS_EVIDENCE)).not.toBeNull())
      expect(await env.status(origin)).toBe('DRAFT')
      expect(await env.evidenceTotal(ws)).toBe(0)

      await open('en', page())
      await press('Six assembly lines', ordinary)
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(await env.status(ordinary)).toBe('CONFIRMED')
      })
    })

    it('bulk confirm: ordinary facts go through, the origin claim stays with a way to the evidence step', async () => {
      const ws = await start()
      const first = await env.draft(ws, 'workshop_summary', 'Six assembly lines')
      const origin = await env.draft(ws, 'country_of_origin', 'Made in Vietnam')
      const last = await env.draft(ws, 'housing_material', 'Aluminium')
      await open('en', h(IntakeParseWorkbench, { locale: 'en' }))
      await settle(() => expect(host.querySelectorAll('[data-candidate-row]')).toHaveLength(3))
      for (const box of host.querySelectorAll<HTMLInputElement>('input[data-candidate-checkbox]')) if (!box.disabled) await act(async () => box.click())
      await click('button[data-action="batch-confirm-selected"]')
      await vi.waitFor(async () => {
        await act(async () => {})
        expect([await env.status(first), await env.status(last)]).toEqual(['CONFIRMED', 'CONFIRMED'])
      })
      expect(await env.status(origin)).toBe('DRAFT')
      const row = [...host.querySelectorAll('[data-candidate-row]')].find((r) => r.textContent?.includes('Made in Vietnam'))
      expect(row?.getAttribute('data-candidate-status')).toBe('pending')
      expect(host.querySelector(EVIDENCE_STEP)).not.toBeNull()
    })
  })
})
