// B4-04 (#1087): catalogue estimates use the entered decimal dimensions and weights,
// not a rounded cubic-metre display or a tolerance around the last whole carton.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function estimate(cartonLengthCm: number, cartonWidthCm: number, cartonHeightCm: number, cartonGrossWeightKg = 12) {
  const audit = {
    async record() {
      /* Local fixture only. */
    },
  }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-14T08:00:00Z') })
  const tenantId = 'fixture-decimal-cartons'
  const { id } = catalogFacts.upsertProduct({ tenantId, modelCode: 'L-005', categoryCode: 'lighting', variants: [{ sku: 'L-005-01', attributes: {} }] })
  const spec = {
    unitLengthCm: 17,
    unitWidthCm: 17,
    unitHeightCm: 17,
    netWeightKg: 7,
    grossWeightKg: 7.5,
    pcsPerCarton: 1,
    cartonLengthCm,
    cartonWidthCm,
    cartonHeightCm,
    cartonGrossWeightKg,
  }
  const result = studio.setProductPackagingAndLogistics(tenantId, id, spec)
  expect(studio.saveProductVersionSnapshot(tenantId, 'fixture-editor', id).packaging).toStrictEqual(spec)
  return result
}

// 25.6 × 28 × 62.5 = 44,800 cm³ in either orientation; 625 cartons exactly fill 28 m³.
const exact = { cartonCbm: 0.0448, estimatedUnits20GP: 625, estimatedUnits40GP: 1294, estimatedUnits40HQ: 1517 }
it('one-decimal dimensions fit the final carton', () => {
  expect(estimate(25.6, 28, 62.5)).toStrictEqual(exact)
})
it('rotating the same carton preserves all three estimates', () => {
  expect(estimate(28, 62.5, 25.6)).toStrictEqual(exact)
})

// 50 × 62.5 × 44.8 = 140,000 cm³. A strictly larger decimal height cannot fit 200.
const boundary = { cartonCbm: 0.14, estimatedUnits20GP: 200, estimatedUnits40GP: 414, estimatedUnits40HQ: 485 }
it('200 exact cartons fit at the second decimal boundary', () => {
  expect(estimate(50, 62.5, 44.8)).toStrictEqual(boundary)
})
it('a positive excess is not rounded up to a whole extra carton', () => {
  expect(estimate(50, 62.5, 44.800000000000004)).toStrictEqual({ ...boundary, estimatedUnits20GP: 199 })
})
it('an exact decimal volume does not override a smaller payload limit', () => {
  expect(estimate(25.6, 28, 62.5, 50)).toStrictEqual({ cartonCbm: 0.0448, estimatedUnits20GP: 560, estimatedUnits40GP: 530, estimatedUnits40HQ: 530 })
})

// A 20 cm cube allows 3500 cartons by volume. 3125 × 8.96 kg exactly uses 28,000 kg.
const payload = { cartonCbm: 0.008, estimatedUnits20GP: 3125, estimatedUnits40GP: 2957, estimatedUnits40HQ: 2957 }
it('decimal carton weights can exactly fill the 20GP payload', () => {
  expect(estimate(20, 20, 20, 8.96)).toStrictEqual(payload)
})
it('a strictly heavier carton stays below the exact payload count', () => {
  expect(estimate(20, 20, 20, 8.960000000000003)).toStrictEqual({ ...payload, estimatedUnits20GP: 3124 })
})
