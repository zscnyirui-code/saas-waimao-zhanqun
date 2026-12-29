// @vitest-environment happy-dom
// Batch 49 review: shown words must not change what is read back, render the same on server and client, or hide a load error.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { extractCompanyTermFacts } from '@/app/content/company/company-story-tradeterms-model'
import { OnboardingIndustryConfirm } from '@/app/onboarding/onboarding-industry-confirm'
import { type OnboardingSessionSnapshot, OnboardingStep1Provider } from '@/app/onboarding/onboarding-step1-context'
import { SavedChoices } from '@/app/onboarding/wizard-saved'
import { ReaderTime } from '@/components/local-time'
import { shownFactValue } from '@/lib/fact-value-text'
import { readerTime } from '@/lib/local-time'
import { payoutReadyText } from '@/lib/payout-ready'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import type { SavedWizardState } from '@/server/onboarding-wizard'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

let root: Root | null = null
let host: HTMLDivElement

beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
})

describe('piece counts', () => {
  const session = { tenantId: '35000000-0000-4000-8000-000000000001', userId: '35000000-0000-4000-8000-000000000002' }
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'b49-moq', 'B49', 'B49', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [session.tenantId],
      )
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'moq@b49.test', 'o')", [session.userId])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
      await tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin) VALUES ($1, 'COMPANY', 'moq', '{"t":"number","n":200,"unit":"pcs"}', 'OWNER_INPUT')`,
        [session.tenantId],
      )
    })
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('reach the company page as stored, so saving unchanged terms proposes nothing', async () => {
    const snapshot = await listMerchantFactsSnapshot(tdb.db, session, undefined, 'zh-CN')
    expect(snapshot.items[0]?.valueDisplay).toBe('200 pcs')
    expect(extractCompanyTermFacts(snapshot)).toEqual({ moq: { n: 200, unit: 'pcs' } })
  })

  it('are worded in Chinese only where a Chinese screen draws them', () => {
    expect([shownFactValue('200 pcs', 'zh-CN'), shownFactValue('100–200 pcs', 'zh-CN'), shownFactValue('200 pcs', 'en')]).toEqual([
      '200 件',
      '100–200 件',
      '200 pcs',
    ])
    expect(shownFactValue('We pack 20 pcs', 'zh-CN')).toBe('We pack 20 pcs')
  })
})

it('the bank account waiting time is the same text on a server and a browser in different zones', () => {
  const zone = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  try {
    expect(payoutReadyText('en', 'USD', '2026-12-30T05:06:00.000Z', Date.parse('2026-12-29T00:00:00Z'))).toContain('2026-12-30 05:06 UTC')
  } finally {
    process.env.TZ = zone
  }
})

it('options that do not load say so, instead of asking for a choice', async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const initial = {
    id: '35000000-0000-4000-8000-000000000003',
    status: 'IN_PROGRESS',
    currentStep: 'INDUSTRY',
    completedSteps: [],
  } as OnboardingSessionSnapshot
  await act(async () =>
    root?.render(
      h(
        OnboardingStep1Provider,
        { initial } as Parameters<typeof OnboardingStep1Provider>[0],
        h(OnboardingIndustryConfirm, { locale: 'en', onContinue: () => {} }),
      ),
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]')?.click())
  expect(host.querySelector('[data-onboarding-confirm-alert]')?.getAttribute('data-onboarding-confirm-alert')).toBe('failed')
})

it('the business type is said to be final before it is chosen', () => {
  const saved = { industryCode: 'lighting', industryName: null, industrySaved: false, businessType: null, targetMarkets: [], siteLocales: [] }
  for (const [locale, words] of [
    ['en', 'cannot be changed'],
    ['zh-CN', '保存后不能更改'],
  ] as const)
    expect(renderToStaticMarkup(h(SavedChoices, { locale, saved: saved as unknown as SavedWizardState, missing: false, onAdopted: () => {} }))).toContain(words)
})

it('times are shown in the reader zone, the same UTC text on the server, and calendar dates stay', async () => {
  expect(readerTime('2026-12-30T20:06:00.000Z', 'Asia/Shanghai')).toBe('2026-12-31 04:06 GMT+8')
  expect(readerTime('Expires 2026-12-30 05:06 UTC · valid to 2026-12-30', 'Asia/Shanghai')).toBe('Expires 2026-12-30 13:06 GMT+8 · valid to 2026-12-30')
  expect(readerTime('2026/12/30 05:06 UTC', 'Asia/Shanghai')).toBe('2026-12-30 13:06 GMT+8')
  expect(readerTime('2026-12-30', 'America/New_York')).toBe('2026-12-30')
  const zone = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  try {
    const value = h(ReaderTime, { value: '2026-12-30 05:06 UTC' })
    expect(renderToStaticMarkup(value)).toBe('2026-12-30 05:06 UTC')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(value))
    expect(host.textContent).toBe('2026-12-30 13:06 GMT+8')
  } finally {
    process.env.TZ = zone
  }
})
