import { describe, expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const makeService = () => createCatalogFactsService({ audit: { async record() {} } })
const tenant = 'sample-catalog'
const source = '产品规格'
const target = '產品規格'
const invalidPairs = [
  ['xx', 'zh-TW'],
  ['zh-CN', 'xx'],
  ['zh-CN', 'zh-CN'],
] as const

describe('B7-04 translation memory site language pairs', () => {
  it('allows different supported variants and keeps directions independent', () => {
    const service = makeService()
    service.saveTranslationMemory(tenant, 'zh-CN', 'zh-TW', source, target)
    expect(service.lookupTranslationMemory(tenant, 'zh-CN', 'zh-TW', source)).toBe(target)
    expect(service.lookupTranslationMemory(tenant, 'zh-TW', 'zh-CN', source)).toBeNull()
  })

  it.each(invalidPairs)('rejects saving %s → %s without changing a confirmed segment', (from, to) => {
    const service = makeService()
    service.saveTranslationMemory(tenant, 'zh-CN', 'zh-TW', source, target)
    expect(() => service.saveTranslationMemory(tenant, from, to, source, 'different text')).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
    expect(service.lookupTranslationMemory(tenant, 'zh-CN', 'zh-TW', source)).toBe(target)
  })

  it.each(invalidPairs)('rejects looking up %s → %s rather than returning a cache miss', (from, to) => {
    const service = makeService()
    expect(() => service.lookupTranslationMemory(tenant, from, to, source)).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
  })
})
