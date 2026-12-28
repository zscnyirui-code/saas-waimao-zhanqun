// @vitest-environment happy-dom
// Batch 32 walk: "Add evidence" must open the claim it was pressed on, evidence is uploaded on that form,
// and plan-estimate groups claims by the rule the server applies. Real pages, routes and migrations.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { OnboardingFactSwipeWorkbench } from '@/app/onboarding/fact-review/fact-swipe-workbench'
import { OnboardingPlanEstimateWorkbench } from '@/app/onboarding/plan-estimate/plan-estimate-workbench'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { FactReviewQueue } from '@/components/desktop/fact-review-queue'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import { readFactReviewDetails } from '@/server/merchant-fact-review'
import { callFactRoute, openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const compact = (id: string) => id.replaceAll('-', '')
const link = (id: string) => `a[href="/facts/adjudicate?fact=${compact(id)}"]`
const PDF = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'

describe('the way to add evidence', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let outsider: Workspace
  let storage = ''
  let host: HTMLDivElement
  let root: Root | null = null
  let n = 0

  const settle = (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        check()
      },
      { timeout: 8_000 },
    )
  const close = async () => {
    await act(async () => root?.unmount())
    root = null
    host?.remove()
  }
  const open = async (page: ReactElement, locale: 'en' | 'zh-CN' = 'en') => {
    await close()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, page)))
  }
  const find = <T extends HTMLElement>(selector: string): T => {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`missing on the page: ${selector}`)
    return el
  }
  const type = (value: string) =>
    act(async () => {
      const input = find<HTMLInputElement>('input[data-evidence-input]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const upload = async (file: File) => {
    const input = find<HTMLInputElement>('input[data-evidence-upload]')
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  }
  const openAdjudicate = async (requestedFactId?: string, locale: 'en' | 'zh-CN' = 'en') => {
    await open(
      h(FactAdjudicateWorkbench, {
        locale,
        specNames: { country_of_origin: 'Country of origin' },
        ...(requestedFactId ? { requestedFactId } : {}),
      }),
      locale,
    )
    await settle(() => expect(host.textContent).not.toContain('Synchronizing latest merchant facts snapshot'))
  }
  const selectedValue = () => host.querySelector('[data-source-card="source-a"]')?.textContent ?? ''
  const start = async () => {
    const ws = await env.workspace(`evidence-link-${++n}`)
    ctx.session = ws.OWNER
    return ws
  }

  beforeAll(async () => {
    storage = await mkdtemp(join(tmpdir(), 'b32-evidence-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', storage)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    outsider = await env.workspace('evidence-link-outsider')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input === '/api/onboarding/sources' && init?.method === 'POST') {
        const { POST } = await import('@/app/api/onboarding/sources/route')
        const origin = 'https://admin.neutral-host.test'
        return POST({
          url: `${origin}${input}`,
          method: 'POST',
          headers: new Headers({ origin, 'content-type': 'application/json' }),
          body: new Response(String(init.body)).body,
        } as unknown as Request)
      }
      return callFactRoute(input, init)
    })
  }, 180_000)
  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(storage, { recursive: true, force: true })
    await env?.tdb.close()
  })

  it('opens exactly the claim in the link, also an older draft of the same attribute', async () => {
    const ws = await start()
    await env.draft(ws, 'iso_9001', 'ISO 9001 certified', { risk: 'HIGH' })
    const ce = await env.draft(ws, 'x_ce', 'CE marked')
    const older = await env.draft(ws, 'country_of_origin', 'Malaysia')
    await env.draft(ws, 'country_of_origin', 'Vietnam')

    await openAdjudicate(compact(ce))
    await settle(() => expect(selectedValue()).toContain('CE marked'))
    await openAdjudicate(older)
    await settle(() => expect(selectedValue()).toContain('Malaysia'))
    expect(find('[data-comparison-panel]').textContent).toContain('Country of origin')
    expect(find('[data-comparison-panel]').textContent).not.toContain('country_of_origin')
  })

  it.each(['en', 'zh-CN'] as const)('%s: an unknown, foreign or confirmed claim selects nothing and says so', async (locale) => {
    const ws = await start()
    await env.draft(ws, 'iso_9001', 'ISO 9001 certified')
    const done = await env.confirmed(ws, 'country_of_origin', 'Malaysia')
    const theirs = await env.draft(outsider, 'fcc', `theirs ${locale}`)
    for (const [id, why] of [
      ['0123456789abcdef0123456789abcdef', 'unknown'],
      [theirs, 'unknown'],
      [done, 'confirmed'],
    ] as const) {
      await openAdjudicate(id, locale)
      await settle(() => expect(host.querySelector(`[data-linked-fact="${why}"]`)).not.toBeNull())
      expect(find('[data-comparison-panel]').getAttribute('data-comparison-panel')).toBe('empty')
      expect(host.querySelector('[data-conflict-item][aria-current]')).toBeNull()
    }
    // the merchant then picks from the queue, and the notice goes
    await act(async () => find<HTMLButtonElement>('[data-conflict-item]').click())
    expect(host.querySelector('[data-linked-fact]')).toBeNull()
    expect(selectedValue()).toContain('ISO 9001')
  })

  it('uploads on the form, selects the stored file and leaves it behind with its claim', async () => {
    const ws = await start()
    const iso = await env.draft(ws, 'iso_9001', 'ISO 9001 certified')
    await env.draft(ws, 'x_ce', 'CE marked')
    await openAdjudicate(iso)
    await settle(() => expect(host.querySelector('input[data-evidence-upload]')).not.toBeNull())
    expect(host.querySelector('a[href="/onboarding/resume-import"]')).toBeNull()
    expect(find('button[data-adjudicate-action="adopt-a"]').textContent).toBe('Confirm with this evidence')

    await type('ISO-2026-001')
    await upload(new File([PDF], 'iso-certificate.pdf', { type: 'application/pdf' }))
    await settle(() => {
      const select = find<HTMLSelectElement>('select[data-evidence-file]')
      expect(select.selectedOptions[0]?.textContent).toBe('iso-certificate.pdf')
    })

    const other = [...host.querySelectorAll<HTMLButtonElement>('[data-conflict-item]')].find((b) => !b.hasAttribute('aria-current'))
    await act(async () => other?.click())
    expect(find<HTMLSelectElement>('select[data-evidence-file]').value).toBe('')
    expect(find<HTMLInputElement>('input[data-evidence-input]').value).toBe('')
    expect(find<HTMLInputElement>('input[data-evidence-upload]').value).toBe('')
  })

  it.each([
    ['en', 'proof.xlsm', /macro/i],
    ['en', 'proof.pdf', /content does not match/i],
    ['zh-CN', 'proof.pdf', /内容与扩展名不符|扩展名/],
  ] as const)('%s: a refused upload (%s) gives its reason and selects nothing', async (locale, name, reason) => {
    const ws = await start()
    const iso = await env.draft(ws, 'iso_9001', 'ISO 9001 certified')
    await openAdjudicate(iso, locale)
    await settle(() => expect(host.querySelector('input[data-evidence-upload]')).not.toBeNull())
    await upload(new File([`not a pdf ${locale} ${name}`], name))
    await settle(() => expect(host.querySelector('[data-evidence-upload-error]')?.textContent ?? '').toMatch(reason))
    expect(find<HTMLSelectElement>('select[data-evidence-file]').value).toBe('')
  })

  it('links every "Add evidence" to its own claim', async () => {
    const ws = await start()
    const ce = await env.draft(ws, 'x_ce', 'CE marked')
    const iso = await env.draft(ws, 'iso_9001', 'ISO 9001 certified')
    const snapshot = await listMerchantFactsSnapshot(env.db, ws.OWNER, undefined, 'en')
    const reviewDetails = await readFactReviewDetails(env.db, ws.OWNER, 'en')

    await open(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Incoterms', liveEnabled: true, initialSnapshot: snapshot, reviewDetails }))
    await settle(() => {
      find(link(ce))
      find(link(iso))
    })
    await open(h(FactReviewQueue, { locale: 'en', snapshot, liveEnabled: true, busy: false }))
    await settle(() => expect(host.querySelector('a[href^="/facts/adjudicate?fact="]')).not.toBeNull())

    await open(h(MobileApprovalWorkbench, { locale: 'en', initialTab: 'facts', autoLoad: true }))
    await settle(() => find(`[data-fact-approval-card="${ce}"]`))
    await act(async () => find<HTMLButtonElement>(`[data-fact-approval-card="${ce}"] button[data-fact-action="confirm"]`).click())
    await settle(() => find(`[data-fact-approval-card="${ce}"] ${link(ce)}`))
  })

  it('the onboarding card keeps its ledger link and adds one to its own claim', async () => {
    const ws = await start()
    const ce = await env.draft(ws, 'x_ce', 'CE marked', { risk: 'HIGH' })
    await open(h(OnboardingFactSwipeWorkbench, { locale: 'en', workspaceId: ws.OWNER.tenantId }))
    await settle(() => find('[data-fact-swipe-card]'))
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-deck-action="confirm"]')?.click())
    await settle(() => find(link(ce)))
    expect(await env.status(ce)).toBe('DRAFT')
  })

  it.each(['en', 'zh-CN'] as const)('%s: plan-estimate lists claims that need evidence apart, and does not call the gate clear of them', async (locale) => {
    const ws = await start()
    const iso = await env.draft(ws, 'iso_9001', 'ISO 9001 certified')
    const origin = await env.draft(ws, 'country_of_origin', 'Vietnam', { risk: 'LOW' })
    await env.draft(ws, 'housing_color', 'Black', { risk: 'LOW' })
    await open(h(OnboardingPlanEstimateWorkbench, { locale, initialTheme: 'industrial' as never, price: null }), locale)
    await settle(() => expect(host.querySelector('[data-facts-state="ready"]')).not.toBeNull())
    const needs = find('[data-fact-risk-group="EVIDENCE"]')
    expect(needs.querySelector(link(iso))).not.toBeNull()
    expect(needs.querySelector(link(origin))).not.toBeNull()
    expect(needs.querySelector('button[data-fact-confirm-btn]')).toBeNull()
    expect(find('[data-fact-risk-group="STANDARD"]').querySelectorAll('button[data-fact-confirm-btn]')).toHaveLength(1)
    // setup still goes on: the gate is the one it was
    expect(find<HTMLButtonElement>('button[data-plan-estimate-action="proceed"]').disabled).toBe(false)
    expect(host.textContent).not.toContain(locale === 'en' ? '100% of high-risk' : '100% 的高风险')
    expect(host.textContent).not.toContain(locale === 'en' ? 'gate is clear' : '门禁已解除')
    expect(host.textContent).toMatch(locale === 'en' ? /need evidence before they can be used/i : /需要.*证据.*才能使用/)
  })
})
