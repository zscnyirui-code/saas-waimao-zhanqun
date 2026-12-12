import { AppError } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const TENANT_A = 'tenant-pkg30-alpha'

function createStudioHarness() {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-11-28T09:00:00.000Z') })
  return { catalogFacts, studio, audit }
}

function expectSyncDomainAppError(fn: () => unknown, allowedCodes: readonly string[]): AppError {
  try {
    fn()
    throw new Error(`Expected AppError in [${allowedCodes.join(', ')}], but call returned normally`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).not.toBe('not_implemented')
    expect(allowedCodes).toContain(appErr.code)
    return appErr
  }
}

it('B3-08 授权图库图片即使可发布，也不能进入商户工厂或团队实拍相册', () => {
  const { catalogFacts, studio } = createStudioHarness()
  const photo = { tenantId: TENANT_A, width: 1600, height: 1200, hasThirdPartyWatermark: false }
  const merchant = catalogFacts.registerAsset({ ...photo, sha256: 'gallery-merchant', origin: 'MERCHANT' })
  const stock = catalogFacts.registerAsset({ ...photo, sha256: 'gallery-stock', origin: 'LICENSED_STOCK' })
  expect(stock.publishable).toBe(true)
  studio.assignFactoryGalleryAsset({ tenantId: TENANT_A, group: 'TEAM', assetId: merchant.id })
  expectSyncDomainAppError(() => studio.assignFactoryGalleryAsset({ tenantId: TENANT_A, group: 'TEAM', assetId: stock.id }), ['gate_blocked'])
  expect(studio.getFactoryGalleryByGroup(TENANT_A).TEAM).toEqual([merchant.id])
})
