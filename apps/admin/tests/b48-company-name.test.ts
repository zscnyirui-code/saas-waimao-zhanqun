// The company page is headed by one rule in both languages: a workspace name stands for the Chinese name only when
// it is Chinese; otherwise the legal name, as on quotes and mails (buyer-seller-name).
import { describe, expect, it } from 'vitest'
import { companyNameFor } from '@/server/company-names'
import { companyNames, outdatedNames } from '@/server/published-company-names'

const legal = 'Harbor Lighting Co., Ltd.'
const source = (display: string | null, legalNames: Record<string, string> = {}) => ({
  legal_name: legal,
  display_name_zh: display,
  legal_names: legalNames,
  short_names: {},
  field_visibility: {},
})
const published = (display: string, legalNames: Record<string, string> = {}) => ({
  workspace: { legal_name: legal, display_name_zh: display },
  legalNames,
  shortNames: {},
  shown: true,
  signUpLabels: new Set<string>(),
})

describe('the company name on pages', () => {
  it('uses the legal name in both languages when the workspace name is not Chinese', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      expect(companyNameFor(source('Harbor Tools'), locale)).toBe(legal)
      expect(companyNames(published('Harbor Tools'), locale).brand).toBe(legal)
    }
  })

  it('keeps a Chinese display name, or the Chinese legal name, for the Chinese page', () => {
    expect(companyNameFor(source('港湾照明'), 'zh-CN')).toBe('港湾照明')
    expect(companyNames(published('港湾照明'), 'zh-CN').brand).toBe('港湾照明')
    expect(companyNameFor(source('Harbor Tools', { 'zh-CN': '港湾照明有限公司' }), 'zh-CN')).toBe('港湾照明有限公司')
    expect(companyNames(published('Harbor Tools', { 'zh-CN': '港湾照明有限公司' }), 'zh-CN').brand).toBe('港湾照明有限公司')
    expect(companyNameFor(source('港湾照明'), 'en')).toBe(legal)
  })

  it('a heading setup wrote with the workspace name counts as out of date, so publishing replaces it', () => {
    expect(outdatedNames(published('Harbor Tools'), new Set(['Harbor Tools', legal]))).toEqual(['Harbor Tools'])
    expect(outdatedNames(published('港湾照明'), new Set(['港湾照明']))).toEqual([])
  })
})
