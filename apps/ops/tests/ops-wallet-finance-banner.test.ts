// OPS /wallet-metering: finance confirms bank transfers on this page, so its banner must not say everything is read only.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WalletMeteringWorkbench } from '../src/app/wallet-metering/wallet-metering-workbench'

const render = (locale: 'en' | 'zh-CN', role: string) =>
  renderToStaticMarkup(h(WalletMeteringWorkbench, { locale, currentStaffId: 'staff', currentStaffRole: role }))

describe('wallet and metering banner by role', () => {
  it('tells finance what it can do and what it cannot', () => {
    const en = render('en', 'FINANCE_OPS')
    expect(en).toContain('data-readonly-guard="true"')
    expect(en).toContain('You can confirm bank transfers in the panel above')
    expect(en).not.toContain('Read-only auditor mode')
    const zh = render('zh-CN', 'FINANCE_OPS')
    expect(zh).toContain('您可以在上方面板确认银行转账到账')
    expect(zh).not.toContain('审计只读')
  })

  it('keeps the read-only wording for a reviewer', () => {
    expect(render('en', 'REVIEWER')).toContain('Read-only auditor mode active')
  })
})
