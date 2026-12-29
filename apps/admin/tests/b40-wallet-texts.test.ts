// @vitest-environment happy-dom
// Batch 40: before a wallet exists no page shows a currency sign for money the workspace does not have, the transfer
// page says when no currency can be used and offers VND like the others.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { OnboardingFirstFundWorkbench } from '@/app/onboarding/first-fund/first-fund-workbench'
import verificationZh from '@/app/settings/verification/messages.zh-CN.json'
import { VerificationTiersTable } from '@/app/settings/verification/verification-tiers-table'
import { tiersWithCertificate } from '@/app/settings/verification/verification-workbench'
import { validateScheduledWindow } from '@/app/site/releases/release-schedule'
import { ScheduledPublishPanel } from '@/app/site/releases/scheduled-publish-panel'
import { WalletTopupWorkbench } from '@/app/wallet/topup/wallet-topup-workbench'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'
import { TransferSlipWorkbench } from '@/app/wallet/transfer-slip/transfer-slip-workbench'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'

const CODES = ['USD', 'CNY', 'MYR', 'SGD', 'VND']
/** what the server lists before the wallet exists: priced everywhere, a bank account only in `accounts` */
const options = (accounts: string[]) =>
  CODES.map((code) => ({ code, receivable: accounts.includes(code), priced: true, bankBlocked: !accounts.includes(code) }))

const summary = { walletOpened: false, currency: null, availableMicros: null, bankAccountConfigured: false }

let root: Root | null = null

async function mount(element: ReturnType<typeof h>, accounts: string[]) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('/first-fund')) return Response.json({}, { status: 404 })
    if (String(url).includes('/currency-options')) return Response.json({ walletOpened: false, currencyOptions: options(accounts) })
    return Response.json(String(url).includes('/summary') ? summary : { items: [] })
  })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(element))
  await act(async () => new Promise((done) => setTimeout(done, 20)))
  return host
}
const click = (host: Element, selector: string) => act(async () => (host.querySelector(selector) as HTMLElement).click())

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const signs = /¥|\b(CNY|USD|MYR|SGD|VND)\s?\d/
const nothingUsable = () => options([]).map((o) => ({ ...o, priced: false }))
const metric = (host: Element, selector: string) => host.querySelector(selector)?.textContent ?? ''

describe('batch 40 wallet pages before a wallet exists', () => {
  it('the transfer page advises and lists VND like the other three', async () => {
    const host = await mount(h(WalletGovernancePanel, { locale: 'zh-CN', walletCurrency: null, currencyOptions: nothingUsable() } as never) as never, [])
    expect(host.textContent).toContain('没有既能收款又能使用的币种')
    expect([...(host.querySelector<HTMLSelectElement>('select[name="settlementCurrency"]')?.options ?? [])].map((o) => o.value)).toContain('VND')
  })

  it('first-fund shows no currency sign before one is chosen', async () => {
    const host = await mount(
      h(OnboardingFirstFundWorkbench, { locale: 'zh-CN', initialCurrency: 'CNY', currencyOptions: nothingUsable(), undecided: true } as never) as never,
      [],
    )
    expect(metric(host, '[data-available-balance-minor]')).toBe('0.00')
    expect(host.querySelector('[data-currency-lock-warning]')?.textContent).not.toMatch(signs)
    expect(host.querySelector('[data-transfer-input="amount"]')?.closest('form')?.textContent).not.toMatch(signs)
  })

  it('the top-up page and its dialog show none either', async () => {
    const host = await mount(h(WalletTopupWorkbench, { locale: 'zh-CN' } as never) as never, [])
    expect(metric(host, '[data-wallet-metric="available-balance"]')).toBe('0.00')
    await click(host, '[data-action="open-bank-transfer"]')
    expect(host.querySelector('[data-topup-form="bank_transfer"]')?.textContent).not.toMatch(/¥|\(CNY\)/)
    expect(host.querySelector('[data-tier-minor]')).toBeNull()
  })
})

describe('batch 40 wallet overview before a wallet exists', () => {
  it('shows its zeros without a currency sign', () => {
    const overview = {
      currency: 'USD',
      unopened: true,
      availableMicros: '0',
      spentMicros: '0',
      monthlyCapMicros: null,
      autoTopupEnabled: false,
      invoiceCountThisMonth: 0,
      entries: [],
      monthUsage: [],
      taskPrices: [],
    }
    const html = renderToStaticMarkup(h(OpsWalletWorkbench, { locale: 'en', defaultTab: 'overview', overview } as never))
    expect(html).toContain('0.00')
    expect(html).not.toMatch(/USD\s?0\.00/)
  })
})

describe('batch 40 texts that have to be true', () => {
  it('the slip page without a wallet says there is no wallet and no price list, not that services are unconnected', async () => {
    const host = await mount(
      h(TransferSlipWorkbench, {
        locale: 'zh-CN',
        accountSummary: { workspaceShortRef: 'ORG-1', accountShortRef: 'ACT-1', actorRole: 'owner' },
        priceListPublished: false,
      } as never) as never,
      [],
    )
    expect(host.textContent).toContain('本工作区还没有钱包')
    expect(host.textContent).toContain('平台尚未公布价目表')
    expect(host.textContent).not.toMatch(/尚未连接|暂未连接|待连接账本/)
  })

  it.each([
    [false, '平台尚未接入证书服务'],
    [true, 'DNS 记录正确后自动签发 HTTPS 证书'],
  ])('the level table and the transfer page say the same about certificates (service connected: %s)', async (certificateService, sentence) => {
    for (const element of [
      h(VerificationTiersTable, { copy: tiersWithCertificate(verificationZh.tiers, certificateService, 'zh-CN'), currentTier: 'T1' } as never),
      h(WalletGovernancePanel, { locale: 'zh-CN', walletCurrency: 'CNY', certificateService } as never),
    ]) {
      // as the server renders it, before anything is loaded
      const html = renderToStaticMarkup(element as never)
      expect(html).toContain(sentence)
      expect(html).not.toContain(certificateService ? '平台尚未接入证书服务' : '自动签发')
    }
  })

  it('scheduled publish says the five minute minimum at the field and starts with a time that is accepted', async () => {
    const view = { canManage: true, runnerAlive: true, runnerLastRunAt: null, timeZone: 'Asia/Kuala_Lumpur', items: [] }
    const host = await mount(h(ScheduledPublishPanel, { lang: 'zh-CN', initialView: view } as never) as never, [])
    const date = host.querySelector<HTMLInputElement>('[data-scheduled-create] input[name="date"]')?.value ?? ''
    const time = host.querySelector<HTMLInputElement>('[data-scheduled-create] input[name="time"]')?.value ?? ''
    expect(validateScheduledWindow({ date, time, timeZone: view.timeZone })).toMatchObject({ ok: true })
    expect(host.querySelector('[data-scheduled-create]')?.textContent).toContain('至少比现在晚 5 分钟')
  })
})
