// @vitest-environment happy-dom
// Batch 49: one business-type control on step 1, options that load without being asked for, language names.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OnboardingFirstFundWorkbench } from '@/app/onboarding/first-fund/first-fund-workbench'
import { OnboardingIndustryConfirm } from '@/app/onboarding/onboarding-industry-confirm'
import { OnboardingMarketsConfirm } from '@/app/onboarding/onboarding-markets-confirm'
import { type OnboardingSessionSnapshot, OnboardingStep1Provider } from '@/app/onboarding/onboarding-step1-context'
import { localTime } from '@/lib/local-time'
import { merchantFactValue } from '@/server/pages'
import en from '../../../packages/i18n/messages/en.json'
import zh from '../../../packages/i18n/messages/zh-CN.json'

let root: Root | null = null
let host: HTMLDivElement
const session = (currentStep: string, completedSteps: string[]) =>
  ({ id: '34000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentStep, completedSteps }) as OnboardingSessionSnapshot
const render = async (initial: OnboardingSessionSnapshot, child: ReactNode) => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(h(OnboardingStep1Provider, { initial } as Parameters<typeof OnboardingStep1Provider>[0], child)))
}

beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
})

describe('step 1 once the industry and business type are stored', () => {
  const panel = () => h(OnboardingIndustryConfirm, { locale: 'zh-CN', onContinue: () => {}, stored: true })

  it('offers no second business-type control, only the way on', async () => {
    await render(session('MARKETS', ['INDUSTRY']), panel())
    expect(host.querySelector('input[name="onboarding-business-type"]')).toBeNull()
    expect(host.querySelector('[data-onboarding-confirm-action="submit"]')).toBeNull()
    expect(host.querySelector('[data-onboarding-confirm-action="load-packs"]')).toBeNull()
    expect(host.querySelector('[data-onboarding-confirm-action="continue"]')).toBeTruthy()
  })

  it('shows nothing when the progress is already further on', async () => {
    await render(session('UPLOAD', ['INDUSTRY', 'MARKETS']), panel())
    expect(host.textContent).toBe('')
  })
})

it('saving before the options are loaded loads them', async () => {
  const fetch = vi.fn(async () => Response.json({ packs: [{ code: 'lighting', names: { en: 'Lighting', 'zh-CN': '灯饰' } }], nextCursor: null }))
  vi.stubGlobal('fetch', fetch)
  await render(session('INDUSTRY', []), h(OnboardingIndustryConfirm, { locale: 'zh-CN', onContinue: () => {} }))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]')?.click())
  expect(host.querySelector('input[name="onboarding-published-industry"]')).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('the default language is chosen by name', async () => {
  await render(
    session('MARKETS', ['INDUSTRY']),
    h(OnboardingMarketsConfirm, {
      locale: 'zh-CN',
      onContinue: () => {},
      stored: { targetMarkets: ['US'], siteLocales: ['en', 'zh-CN'] },
      onStored: () => {},
      onRefused: () => {},
    }),
  )
  expect([...host.querySelectorAll('[data-onboarding-default-locale] option')].map((o) => o.textContent)).toEqual(['英语 (en)', '简体中文 (zh-CN)'])
})

it('the home card that counts quotes says it counts quotes, not money', () => {
  expect([zh.home.statQuoted, en.home.statQuoted]).toEqual(['报价单数', 'Quotes'])
})

it('first-fund opened from the wallet leads back to the wallet, not into the wizard', async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  await render(session('MARKETS', []), h(OnboardingFirstFundWorkbench, { locale: 'zh-CN', initialCurrency: 'CNY', fromWallet: true }))
  const links = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '')
  expect(links).toContain('/wallet/transfer')
  expect(links.filter((href) => href.startsWith('/onboarding'))).toEqual([])
  expect(host.textContent).not.toContain('步骤 5')
})

it('a moment is shown in the reader’s zone, with the zone named', () => {
  expect(localTime('2026-12-30T05:06:00.000Z', 'Asia/Shanghai')).toBe('2026-12-30 13:06 GMT+8')
  expect(localTime('2026-12-30T05:06:00.000Z', 'UTC')).toBe('2026-12-30 05:06 UTC')
})

it('a Chinese admin screen counts pieces in Chinese; an English one does not change', () => {
  const moq = { t: 'number', n: 200, unit: 'pcs' }
  expect([merchantFactValue(moq, 'zh-CN'), merchantFactValue(moq, 'en')]).toEqual(['200 件', '200 pcs'])
})
