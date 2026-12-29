// @vitest-environment happy-dom
// Batch 49 review 2: the day filter, the column labels and the piece counts agree with what is drawn.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SourceComparisonPanel } from '@/app/facts/adjudicate/source-comparison-panel'
import { FactRiskReviewPanel } from '@/app/onboarding/plan-estimate/fact-risk-review-panel'
import planZh from '@/app/onboarding/plan-estimate/messages.zh-CN.json'
import { OpsWalletWorkbench, type WalletOverview } from '@/components/desktop/ops-wallet-workbench'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/wallet' }))

describe('the wallet ledger day filter', () => {
  const zone = process.env.TZ
  let root: Root
  let host: HTMLDivElement
  beforeAll(() => {
    process.env.TZ = 'Asia/Shanghai'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T21:00:00Z'))
  })
  afterAll(async () => {
    await act(async () => root?.unmount())
    host?.remove()
    vi.useRealTimers()
    process.env.TZ = zone
  })

  it('finds an entry by the day its row shows', async () => {
    const entry = { id: 'e1', at: '2026-12-30T20:06:00.000Z', kind: 'USAGE', amountMicros: '-1', balanceMicros: '1', taskKey: null, sandbox: false }
    const overview = { currency: 'USD', availableMicros: '1', spentMicros: '1', entries: [entry] } as unknown as WalletOverview
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(h(OpsWalletWorkbench, { locale: 'en', overview })))
    const rows = () => host.querySelectorAll('tr[data-ledger-kind]')
    expect(rows()[0]?.textContent).toContain('2026-12-31 04:06')
    const pick = async (day: string) => {
      await act(async () => host.querySelector<HTMLButtonElement>('[data-slot="date-picker-trigger"]')?.click())
      await act(async () => document.querySelector<HTMLButtonElement>(`button[data-date="${day}"]`)?.click())
    }
    await pick('2026-12-31')
    expect(rows()).toHaveLength(1)
    await pick('2026-12-30')
    expect(rows()).toHaveLength(0)
  })
})

it('labels above times in the reader zone do not say UTC', () => {
  const keys: Record<string, readonly string[]> = {
    'settings/audit': ['colTimeUtc', 'receiptRequestedAtLabel', 'utcNotice', 'emptyInitialBody'],
    'settings/members-audit': ['colTime'],
    'settings/ownership': ['coolingUntilLabel', 'noAccessEndedAtLabel', 'requestAtLabel'],
    'settings/privacy-dsar': ['createdAt', 'createdAtLabel', 'updatedAtLabel', 'recoveryDeadlineLabel', 'dueAtLabel', 'expiresAtLabel'],
    'settings/referral': ['colBoundAt', 'colPaidAt'],
    'wallet/transfer': ['submittedAtLabel'],
  }
  const saysUtc: string[] = []
  const walk = (value: unknown, wanted: readonly string[], at: string) => {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (typeof inner === 'object' && inner !== null) walk(inner, wanted, `${at}.${key}`)
      else if (wanted.includes(key) && /[(（]UTC[)）]|按 UTC|in UTC/.test(String(inner))) saysUtc.push(`${at}.${key}`)
    }
  }
  for (const [screen, wanted] of Object.entries(keys))
    for (const locale of ['en', 'zh-CN'])
      walk(JSON.parse(readFileSync(join(import.meta.dirname, `../src/app/${screen}/messages.${locale}.json`), 'utf8')), wanted, `${screen}.${locale}`)
  expect(saysUtc).toEqual([])
})

it('a Chinese screen words piece counts where it draws them', () => {
  const fact = { id: 'f1', attributeKey: 'moq', valueDisplay: '200 pcs', subjectType: 'COMPANY', status: 'DRAFT' }
  const risk = { id: 'f1', displayRef: 'FACT-01', attributeLabel: 'MOQ', valueDisplay: '200 pcs', riskTier: 'high', sourceLabel: null }
  const comparison = renderToStaticMarkup(
    h(SourceComparisonPanel, {
      locale: 'zh-CN',
      copy: JSON.parse(readFileSync(join(import.meta.dirname, '../src/app/facts/adjudicate/messages.zh-CN.json'), 'utf8')),
      attributeName: 'MOQ',
      files: [],
      group: {
        id: 'g',
        key: 'g',
        subjectType: 'COMPANY',
        subjectLabel: 'Co',
        attributeKey: 'moq',
        riskLevel: 'LOW',
        sourceA: fact,
        sourceB: null,
        baselines: [fact],
        candidates: [fact],
        hasValueConflict: false,
      },
    } as never),
  )
  const review = renderToStaticMarkup(
    h(FactRiskReviewPanel, {
      locale: 'zh-CN',
      copy: planZh,
      phase: 'ready',
      grouped: { pendingHighRisk: [risk], pendingEvidence: [risk], pendingStandardRisk: [risk], pendingHighRiskCount: 1 },
      initialHighRiskTotal: 1,
      confirmingDisplayRef: null,
      confirmSuccessNotice: null,
      confirmError: null,
      onConfirmFact: () => {},
      onRetryLoad: () => {},
    } as never),
  )
  for (const html of [comparison, review]) {
    expect(html).toContain('200 件')
    expect(html).not.toContain('200 pcs')
  }
})
