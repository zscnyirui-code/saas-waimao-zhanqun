// B4-04/13 (#1087). Synthetic catalogue estimates, not a physical loading plan.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type PackagingAndLogisticsSpec } from '../src/index.ts'

const tenantId = 'fixture-cartons',
  editor = 'fixture-editor'

function fixture() {
  const audit = {
    async record() {
      /* This fixture has no external sink. */
    },
  }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-14T08:00:00Z') })
  function product(modelCode: string) {
    const { id } = catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [{ sku: modelCode + '-01', attributes: {} }] })
    return {
      set: (spec: PackagingAndLogisticsSpec) => studio.setProductPackagingAndLogistics(tenantId, id, spec),
      save: () => studio.saveProductVersionSnapshot(tenantId, editor, id),
      versions: () => studio.listProductVersions(tenantId, id),
      restore: (version: number) => studio.restoreProductVersion(tenantId, editor, id, version),
    }
  }
  return product
}

function carton(cartonHeightCm: number, pcsPerCarton: number, cartonGrossWeightKg: number): PackagingAndLogisticsSpec {
  return {
    unitLengthCm: 9,
    unitWidthCm: 9,
    unitHeightCm: 3,
    netWeightKg: 1.4,
    grossWeightKg: 1.5,
    cartonLengthCm: 50,
    cartonWidthCm: 40,
    cartonHeightCm,
    pcsPerCarton,
    cartonGrossWeightKg,
  }
}

// Independently calculated in cm³ against 28, 58, 68 million cm³ and 28,000 / 26,500 / 26,500 kg.
// Count whole cartons first, before multiplying by pieces per carton.
const examples = [
  { label: '20GP fits 400 cartons of 70000 cm³', spec: carton(35, 4, 12), cbm: 0.07, cartons: [400, 828, 971] },
  { label: '40GP fits 1000 cartons of 58000 cm³', spec: carton(29, 5, 10), cbm: 0.058, cartons: [482, 1000, 1172] },
  { label: '40HQ fits 1000 cartons of 68000 cm³', spec: carton(34, 8, 16), cbm: 0.068, cartons: [411, 852, 1000] },
  { label: '70000.2 cm³ is too large for carton 400 despite the same displayed CBM', spec: carton(35.0001, 4, 12), cbm: 0.07, cartons: [399, 828, 971] },
  { label: 'payload limits all three sizes to complete cartons', spec: carton(10, 6, 30), cbm: 0.02, cartons: [933, 883, 883] },
  { label: 'volume limits the 20GP while payload limits both larger containers', spec: carton(33, 6, 32), cbm: 0.066, cartons: [424, 828, 828] },
] as const

for (const {
  label,
  spec,
  cbm,
  cartons: [small, large, high],
} of examples) {
  it(label, () => {
    const item = fixture()('L-001')
    const estimate = item.set({ ...spec })
    const snapshot = item.save()
    expect(snapshot.packaging).toStrictEqual(spec)
    expect(item.versions()).toStrictEqual([snapshot])
    expect(estimate).toStrictEqual({
      cartonCbm: cbm,
      estimatedUnits20GP: small * spec.pcsPerCarton,
      estimatedUnits40GP: large * spec.pcsPerCarton,
      estimatedUnits40HQ: high * spec.pcsPerCarton,
    })
  })
}

it('recomputes the exact 40HQ fit when only the height changes on the same product', () => {
  const item = fixture()('L-002')
  item.set(carton(35, 4, 12))
  const first = item.save()
  const estimate = item.set(carton(34, 4, 12))
  const second = item.save()
  expect(item.versions()).toStrictEqual([first, second])
  expect(estimate).toStrictEqual({ cartonCbm: 0.068, estimatedUnits20GP: 1644, estimatedUnits40GP: 3408, estimatedUnits40HQ: 4000 })
})

it('restoring and saving again preserves optional HS text, history and the other product', () => {
  const product = fixture(),
    a = product('L-003'),
    b = product('L-004')
  const original = { ...carton(35, 4, 12), hsCode: '00012345' },
    revised = carton(34, 4, 12),
    other = carton(29, 5, 10)
  a.set({ ...original })
  const first = a.save()
  b.set({ ...other })
  const control = b.save()
  a.set({ ...revised })
  const second = a.save()
  expect(first.packaging).toStrictEqual(original)
  expect(second.packaging).toStrictEqual(revised)
  expect(a.restore(first.version)).toStrictEqual(first)
  const third = a.save()
  expect(third.packaging).toStrictEqual(original)
  expect(third.product).toStrictEqual(first.product)
  expect(a.versions()).toStrictEqual([first, second, third])
  expect(b.versions()).toStrictEqual([control])
  const stillCurrent = b.save()
  expect(stillCurrent.packaging).toStrictEqual(other)
  expect(stillCurrent.product).toStrictEqual(control.product)
})
