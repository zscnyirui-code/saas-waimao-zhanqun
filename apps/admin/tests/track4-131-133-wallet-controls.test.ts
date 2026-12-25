import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

describe('track4 wallet controls', () => {
  it('#131 the live page does not offer to start an example task', () => {
    expect(read('app/wallet/budget-overrun/page.tsx')).toContain('showEstimatePreview={false}')
    expect(read('app/wallet/budget-overrun/wallet-budget-overrun-workbench.tsx')).toContain('{showEstimatePreview ? (')
  })

  it('#133 the budget drawer leads to the page that saves the budget', () => {
    expect(read('components/desktop/ops-wallet-workbench.tsx')).toContain('href="/wallet/budget-invoice"')
  })
})
