// /wallet/transfer（#138）：美元钱包的金额和文案不写成人民币；写接口会拒绝的角色按钮不开放。
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WalletGovernancePanel } from '../src/app/wallet/transfer/wallet-governance-panel'
import { normalizeMerchantWalletOverview } from '../src/app/wallet/usage-ledger/wallet-live-model'

const render = (props: Partial<Parameters<typeof WalletGovernancePanel>[0]>) =>
  renderToStaticMarkup(
    createElement(WalletGovernancePanel, { locale: 'en', walletCurrency: 'USD', initialBalanceCents: 99870, initialSpentCents: 130, ...props }),
  )

describe('wallet transfer page', () => {
  it('shows a USD wallet in USD, in both locales', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = render({ locale })
      expect(html).not.toMatch(/¥|CNY|人民币/)
    }
  })

  it('disables the write buttons for a read-only role', () => {
    const button = (html: string, action: string) => html.match(new RegExp(`<button[^>]*data-action="${action}"[^>]*>`))?.[0] ?? ''
    for (const action of ['submit-transfer-slip', 'save-budget']) {
      expect(button(render({ readOnly: true }), action)).toContain('disabled=""')
      expect(button(render({}), action)).not.toContain('disabled=""')
    }
    expect(render({ readOnly: true })).toContain('Read-only access')
  })
})

describe('workspace without a wallet', () => {
  it('asks for the currency before any write and shows no amount in CNY', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = render({ locale, walletCurrency: null, initialBalanceCents: 0, initialSpentCents: 0 })
      expect(html).not.toMatch(/¥|人民币/)
      expect(html).toContain('name="settlementCurrency"')
      for (const action of ['submit-transfer-slip', 'save-budget']) {
        expect(html.match(new RegExp(`<button[^>]*data-action="${action}"[^>]*>`))?.[0]).toContain('disabled=""')
      }
    }
  })
})

describe('usage ledger without a wallet', () => {
  it('keeps the no-wallet flag through normalisation', () => {
    const raw = { connected: true, currency: 'CNY', availableBalanceMinor: '0' }
    expect(normalizeMerchantWalletOverview({ ...raw, walletOpened: false }).walletOpened).toBe(false)
    expect(normalizeMerchantWalletOverview({ ...raw, walletOpened: true }).walletOpened).toBeUndefined()
  })
})
