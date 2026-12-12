import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const createService = () => createCatalogFactsService({ audit: { async record() {} } })

describe('B7-04 exact translation memory segments', () => {
  it('keeps whitespace-distinct source segments independent', () => {
    const service = createService()
    service.saveTranslationMemory('tenant-a', 'en', 'de', 'Power:', 'Leistung:')
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'de', 'Power: ')).toBeNull()

    service.saveTranslationMemory('tenant-a', 'en', 'de', 'Power: ', 'Leistung: ')
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'de', 'Power:')).toBe('Leistung:')
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'de', 'Power: ')).toBe('Leistung: ')
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'de', '\nPower:')).toBeNull()
  })

  it('returns the confirmed text verbatim, including nonbreaking spaces', () => {
    const service = createService()
    const target = '\u00a0Puissance :\n'
    service.saveTranslationMemory('tenant-a', 'en', 'fr', 'Power:', target)
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'fr', 'Power:')).toBe(target)
  })

  it('still rejects blank source or target segments without replacing valid memory', () => {
    const service = createService()
    service.saveTranslationMemory('tenant-a', 'en', 'de', 'Power:', 'Leistung:')
    expect(() => service.saveTranslationMemory('tenant-a', 'en', 'de', '\t', 'Leistung:')).toThrow(AppError)
    expect(() => service.saveTranslationMemory('tenant-a', 'en', 'de', 'Power:', '\u00a0')).toThrow(AppError)
    expect(() => service.lookupTranslationMemory('tenant-a', 'en', 'de', '\n')).toThrow(AppError)
    expect(service.lookupTranslationMemory('tenant-a', 'en', 'de', 'Power:')).toBe('Leistung:')
  })
})
