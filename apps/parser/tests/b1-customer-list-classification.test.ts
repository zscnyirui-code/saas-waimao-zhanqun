import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine, type SourceFileCategory, type UploadInspectionInput } from '../src/index.ts'

// Isolated parser: the same two non-personal CSV cells are sufficient for every case.
const tenantId = 'sample-tenant'
const csv = 'item,description\nA,fixture\n'

function upload(fileName: string, overrides: Partial<UploadInspectionInput> = {}): UploadInspectionInput {
  return {
    tenantId,
    fileName,
    declaredMime: 'text/csv',
    headerBytes: new TextEncoder().encode(csv),
    bodyTextOrBytes: csv,
    sizeBytes: new TextEncoder().encode(csv).length,
    ...overrides,
  }
}

describe('B1-11 customer list classification in the public intake parser', () => {
  const explicitCategory: SourceFileCategory = 'CUSTOMER_LIST'

  it.each([false, true])('assigns the PERSONAL level to an explicitly classified list (previously published: %s)', (alreadyPubliclyPublished) => {
    const engine = createIntakeParserEngine()
    const file = engine.inspectAndRegisterUpload(upload('document.csv', { categoryHint: explicitCategory, alreadyPubliclyPublished }))
    expect(file).toMatchObject({ category: 'CUSTOMER_LIST', dataLevel: 'PERSONAL' })
  })

  it.each(['customer-list.csv', '客户名单.csv'])('recognizes the unambiguous file name %s without a category hint', (name) => {
    const engine = createIntakeParserEngine()
    const file = engine.inspectAndRegisterUpload(upload(name, { alreadyPubliclyPublished: true }))
    expect(file).toMatchObject({ category: 'CUSTOMER_LIST', dataLevel: 'PERSONAL' })
  })

  it('keeps the explicit customer list non-public after merchant confirmation', () => {
    const engine = createIntakeParserEngine()
    const file = engine.inspectAndRegisterUpload(upload('contacts.csv', { categoryHint: explicitCategory }))
    expect(() => engine.reclassifyToPublic({ tenantId, fileId: file.id, merchantDoubleConfirmed: true })).toThrowError(
      expect.objectContaining({ code: 'forbidden' }),
    )
  })

  it('keeps ordinary published product catalogs public', () => {
    const engine = createIntakeParserEngine()
    const file = engine.inspectAndRegisterUpload(upload('product-catalog.csv', { alreadyPubliclyPublished: true }))
    expect(file).toMatchObject({ category: 'PRODUCT_CATALOG', dataLevel: 'PUBLIC' })
  })

  it('preserves tenant isolation and the existing confirmation path on an ordinary catalog', () => {
    const engine = createIntakeParserEngine()
    const file = engine.inspectAndRegisterUpload(upload('product-catalog.csv'))
    expect(file.dataLevel).toBe('INTERNAL')
    expect(() => engine.reclassifyToPublic({ tenantId: 'another-sample-tenant', fileId: file.id, merchantDoubleConfirmed: true })).toThrowError(
      expect.objectContaining({ code: 'forbidden' }),
    )
    expect(engine.reclassifyToPublic({ tenantId, fileId: file.id, merchantDoubleConfirmed: true }).dataLevel).toBe('PUBLIC')
  })
})
