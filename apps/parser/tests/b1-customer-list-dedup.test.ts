import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine, type UploadInspectionInput } from '../src/index.ts'

// Synthetic single-column product codes; no actual contacts or uploaded documents.
const tenant = 'dedup-fixture-tenant'
const otherTenant = 'dedup-other-fixture-tenant'
const csv = 'item,description\nA,synthetic\n'

function upload(fileName: string, overrides: Partial<UploadInspectionInput> = {}, text = csv): UploadInspectionInput {
  const bytes = new TextEncoder().encode(text)
  return {
    tenantId: tenant,
    fileName,
    declaredMime: 'text/csv',
    headerBytes: bytes,
    bodyTextOrBytes: text,
    sizeBytes: bytes.length,
    ...overrides,
  }
}

describe('R-099: classification follows known customer-list content within the same tenant', () => {
  it('keeps a subsequently uploaded exact copy personal even with ordinary metadata', () => {
    const engine = createIntakeParserEngine()
    const original = engine.inspectAndRegisterUpload(upload('customer-list.csv'))
    expect(original.dataLevel).toBe('PERSONAL')

    const copy = engine.inspectAndRegisterUpload(upload('product-catalog.csv', { alreadyPubliclyPublished: true }))
    expect(copy.id).not.toBe(original.id)
    expect(copy.deduplicatedOfFileId).toBe(original.id)
    expect(copy.dataLevel).toBe('PERSONAL')
    expect(() => engine.reclassifyToPublic({ tenantId: tenant, fileId: copy.id, merchantDoubleConfirmed: true })).toThrowError(
      expect.objectContaining({ code: 'forbidden' }),
    )
  })

  it('refuses future public reclassification of earlier aliases after explicit identification', () => {
    const engine = createIntakeParserEngine()
    const ordinary = engine.inspectAndRegisterUpload(upload('product-catalog.csv'))
    const identified = engine.inspectAndRegisterUpload(upload('unlabelled.csv', { categoryHint: 'CUSTOMER_LIST' }))
    const later = engine.inspectAndRegisterUpload(upload('product-catalog.csv', { alreadyPubliclyPublished: true }))

    expect(ordinary.dataLevel).toBe('INTERNAL')
    expect(identified.dataLevel).toBe('PERSONAL')
    expect(identified.deduplicatedOfFileId).toBe(ordinary.id)
    expect(later.deduplicatedOfFileId).toBe(ordinary.id)
    expect(() => engine.reclassifyToPublic({ tenantId: tenant, fileId: ordinary.id, merchantDoubleConfirmed: true })).toThrowError(
      expect.objectContaining({ code: 'forbidden' }),
    )
    expect(later.dataLevel).toBe('PERSONAL')
  })

  it('does not propagate the classification to a different tenant or different content', () => {
    const engine = createIntakeParserEngine()
    engine.inspectAndRegisterUpload(upload('customer-list.csv'))
    const other = engine.inspectAndRegisterUpload(upload('product-catalog.csv', { tenantId: otherTenant }))
    const different = engine.inspectAndRegisterUpload(upload('product-catalog.csv', {}, 'item,description\nB,unrelated\n'))

    expect(other).toMatchObject({ deduplicatedOfFileId: null, dataLevel: 'INTERNAL' })
    expect(different).toMatchObject({ deduplicatedOfFileId: null, dataLevel: 'INTERNAL' })
    expect(engine.reclassifyToPublic({ tenantId: otherTenant, fileId: other.id, merchantDoubleConfirmed: true }).dataLevel).toBe('PUBLIC')
    expect(engine.reclassifyToPublic({ tenantId: tenant, fileId: different.id, merchantDoubleConfirmed: true }).dataLevel).toBe('PUBLIC')
  })
})
