import { createBrandAndCatalogStudio, createCatalogFactsService } from '@platform/catalog-facts'
import { expect, it } from 'vitest'

it('B3-08: moving a merchant photo changes its single gallery group without moving its neighbor', () => {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit })
  const tenantId = 'synthetic-gallery-merchant'
  const photo = { tenantId, width: 1600, height: 1200, origin: 'MERCHANT' as const, hasThirdPartyWatermark: false }
  const moving = catalogFacts.registerAsset({ ...photo, sha256: 'gallery-moving-photo' }).id
  const staying = catalogFacts.registerAsset({ ...photo, sha256: 'gallery-staying-photo' }).id

  studio.assignFactoryGalleryAsset({ tenantId, group: 'WORKSHOP', assetId: moving })
  studio.assignFactoryGalleryAsset({ tenantId, group: 'WORKSHOP', assetId: staying })
  const assignToTeam = () => studio.assignFactoryGalleryAsset({ tenantId, group: 'TEAM', assetId: moving })
  assignToTeam()
  assignToTeam()

  const gallery = studio.getFactoryGalleryByGroup(tenantId)
  expect(gallery.WORKSHOP).toEqual([staying])
  expect(gallery.TEAM).toEqual([moving])
})
