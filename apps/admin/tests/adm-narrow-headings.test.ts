// 390px: a heading block beside buttons must keep a minimum basis, or its text is squeezed to one or two characters per line.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('heading blocks beside actions wrap instead of being squeezed', () => {
  it.each([
    'settings/security/page.tsx',
    'settings/switch-org/page.tsx',
    'settings/switch-org/org-switch-workbench.tsx',
    'onboarding/fact-review/fact-swipe-review-deck.tsx',
    'products/variants/page.tsx',
  ])('%s', (file) => {
    expect(readFileSync(new URL(`../src/app/${file}`, import.meta.url), 'utf8')).toContain('min-w-0 flex-[1_1_16rem]')
  })
})
