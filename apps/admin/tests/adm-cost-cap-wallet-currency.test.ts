// 成本上限页：钱包是美元时，表单与说明里不再写人民币；没有钱包时仍按人民币
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

import { formatMinorCents } from '@/app/wallet/cost-cap/wallet-cost-cap-model'
import { WalletCostCapWorkbench } from '@/app/wallet/cost-cap/wallet-cost-cap-workbench'

const render = (locale: 'en' | 'zh-CN', currency?: string) =>
  renderToStaticMarkup(createElement(WalletCostCapWorkbench, { locale, ...(currency ? { currency, initialBalanceCents: 99870 } : {}) }))

describe('cost cap page currency', () => {
  it.each(['en', 'zh-CN'] as const)('uses the wallet currency (%s)', (locale) => {
    const html = render(locale, 'USD')
    expect(html).toContain('USD')
    expect(html).not.toMatch(/CNY|人民币|¥/)
  })

  it('stays in CNY without a wallet and formats amounts in the given currency', () => {
    expect(render('en')).toContain('CNY')
    expect(formatMinorCents(180050, 'en', 'USD')).toBe('USD 1,800.50')
    expect(formatMinorCents(180050, 'en')).toBe('CNY 1,800.50')
  })
})
