// Batch 33, lane K: a new merchant's walk through facts and products.
import { describe, expect, it } from 'vitest'
import { attributeKeyFor, CERTIFICATE_ATTRIBUTES } from '@/lib/fact-attributes'
import { classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import { knownSpecName, specNames } from '@/server/spec-names'

const kind = (key: string) => classifyHighRiskCategory({ attributeKey: key, riskLevel: 'LOW' })

describe('fact attributes by name', () => {
  it('names certificates properly on the public page, also under hand-typed keys', () => {
    for (const [key, name] of CERTIFICATE_ATTRIBUTES) {
      expect(knownSpecName(key, 'en')).toBe(name)
      expect(kind(key)).toBe('certification')
    }
    expect(knownSpecName('ce_certificate', 'en')).toBe('CE')
    expect(knownSpecName('x_rohs', 'zh-CN')).toBe('RoHS')
    expect(knownSpecName('cert_iso9001', 'ar')).toBe('ISO 9001')
  })

  it('turns a typed name into the key the evidence rule knows', () => {
    const known = specNames('en')
    expect(attributeKeyFor('CE', known)).toEqual({ key: 'cert_ce' })
    expect(attributeKeyFor('CE 认证', known)).toEqual({ key: 'cert_ce' })
    expect(attributeKeyFor('iso 9001', known)).toEqual({ key: 'cert_iso_9001' })
    expect(attributeKeyFor('Country of origin', known)).toEqual({ key: 'country_of_origin' })
    expect(attributeKeyFor('原产国', specNames('zh-CN'))).toEqual({ key: 'country_of_origin' })
    expect(attributeKeyFor('workshop_summary', known)).toEqual({ key: 'workshop_summary' })
    const own = attributeKeyFor('Salt spray certificate', known)
    expect(own).toEqual({ key: 'x_salt_spray_certificate', ownName: 'Salt spray certificate' })
    expect(kind(own.key)).toBe('certification')
    expect(kind(attributeKeyFor('耐盐雾认证', known).key)).toBe('certification')
    expect(kind(attributeKeyFor('产地证明', known).key)).toBe('origin')
    expect(attributeKeyFor('外壳工艺', known).key).toMatch(/^x_[a-z0-9]+$/)
    expect(attributeKeyFor('外壳工艺', known).key).not.toBe(attributeKeyFor('外壳颜色', known).key)
  })
})
