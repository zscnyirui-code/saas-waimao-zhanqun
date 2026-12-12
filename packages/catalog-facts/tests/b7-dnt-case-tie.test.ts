import { describe, expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

describe('B7-02 · protect exact terms alongside ordinary case-insensitive translations', () => {
  it.each(['ordinary-first', 'protected-first'])('restores independently of insertion order (%s)', (order) => {
    const service = createCatalogFactsService({ audit: { async record() {} } })
    const common = { tenantId: 'synthetic', sourceFactId: null }
    const ordinary = { ...common, termKey: 'us', translations: { es: 'nosotros' }, lockedDoNotTranslate: false }
    const protectedTerm = { ...common, termKey: 'US', translations: {}, lockedDoNotTranslate: true }
    for (const term of order === 'ordinary-first' ? [ordinary, protectedTerm] : [protectedTerm, ordinary]) {
      service.upsertGlossaryTerm(term)
    }
    service.upsertGlossaryTerm({ ...common, termKey: 'US market', translations: { es: 'mercado estadounidense' }, lockedDoNotTranslate: false })

    const guarded = service.applyGlossaryLocks('synthetic', 'es', 'US market / US / us / Us')
    expect(guarded.restore(guarded.protectedText)).toBe('mercado estadounidense / US / nosotros / nosotros')
  })
})
