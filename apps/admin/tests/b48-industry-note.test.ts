// Batch 48: step 1 says which industry catalogue the workspace really uses, and offers the change only to
// the member who can still make it.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SavedChoices } from '@/app/onboarding/wizard-saved'
import type { SavedWizardState } from '@/server/onboarding-wizard'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

const saved = {
  industryCode: 'small_appliance',
  industryName: { en: 'Small appliances', 'zh-CN': '小家电' },
  industrySaved: false,
  businessType: null,
  targetMarkets: [],
  siteLocales: [],
} as unknown as SavedWizardState

const note = (locale: 'en' | 'zh-CN', industryChangeable: boolean) =>
  renderToStaticMarkup(h(SavedChoices, { locale, saved, missing: false, onAdopted: () => {}, industryChangeable }))

describe('batch 48: the industry note on onboarding step 1', () => {
  it('names the catalogue in use and says where to change it, to a member who can', () => {
    for (const [locale, name, change] of [
      ['en', 'the Small appliances catalogue', 'You can change it below'],
      ['zh-CN', '“小家电”行业目录', '可在下方更改'],
    ] as const) {
      expect(note(locale, true)).toContain(name)
      expect(note(locale, true)).toContain(change)
      // another role, or a workspace with content
      expect(note(locale, false)).toContain(name)
      expect(note(locale, false)).not.toContain(change)
    }
    expect(note('en', false)).not.toContain('set at sign-up')
  })
})
