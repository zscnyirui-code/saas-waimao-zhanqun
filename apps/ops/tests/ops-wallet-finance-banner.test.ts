// OPS /wallet-metering: R-046 gives finance the manual credits and reversals, so its page is not read only.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WalletMeteringWorkbench } from '../src/app/wallet-metering/wallet-metering-workbench'

const render = (locale: 'en' | 'zh-CN', role: string) =>
  renderToStaticMarkup(h(WalletMeteringWorkbench, { locale, currentStaffId: 'staff', currentStaffRole: role }))

describe('wallet and metering banner by role', () => {
  it('lets finance work on the adjustment form, in both languages', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = render(locale, 'FINANCE_OPS')
      expect(html).not.toContain('data-readonly-guard')
      expect(html).toContain('data-wallet-adjustment-form')
    }
  })

  it('keeps the read-only wording for a reviewer', () => {
    expect(render('en', 'REVIEWER')).toContain('Read-only auditor mode active')
  })
})
