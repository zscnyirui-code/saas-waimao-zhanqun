import type { Actor } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const TENANT = 'synthetic-gallery-owner'
const NEIGHBOUR_TENANT = 'synthetic-other-gallery'
const OWNER: Actor = { type: 'USER', id: 'synthetic-gallery-operator' }

function setup() {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit })
  const photo = (tenantId: string, sha256: string) =>
    catalogFacts.registerAsset({ tenantId, sha256, width: 1600, height: 1200, hasThirdPartyWatermark: false, origin: 'MERCHANT' }).id
  return { photo, studio }
}

it.each(['TEAM', 'WORKSHOP'] as const)('在 %s 组成功删除：相册不再返回已删素材，保留邻图和其他租户相册', async (group) => {
  const { photo, studio } = setup()
  const samePhoto = 'synthetic-gallery-target'
  const left = photo(TENANT, 'synthetic-gallery-left')
  const target = photo(TENANT, samePhoto)
  const right = photo(TENANT, 'synthetic-gallery-right')
  const otherPhoto = photo(NEIGHBOUR_TENANT, samePhoto)
  for (const assetId of [left, target, right]) studio.assignFactoryGalleryAsset({ tenantId: TENANT, group, assetId })
  studio.assignFactoryGalleryAsset({ tenantId: NEIGHBOUR_TENANT, group, assetId: otherPhoto })
  expect(studio.getFactoryGalleryByGroup(TENANT)[group]).toEqual([left, target, right])
  const otherBefore = studio.getFactoryGalleryByGroup(NEIGHBOUR_TENANT)

  await expect(studio.deleteAssetSafely(TENANT, OWNER, target)).resolves.toEqual({ deleted: true })

  const remaining = studio.getFactoryGalleryByGroup(TENANT)
  expect.soft(remaining[group]).toEqual([left, right])
  expect.soft(Object.values(remaining).flat()).not.toContain(target)
  expect(studio.getFactoryGalleryByGroup(NEIGHBOUR_TENANT)).toEqual(otherBefore)
})

it('被已发布页面引用的素材不能删除，原有相册保持不变', async () => {
  const { studio, photo } = setup()
  const target = photo(TENANT, 'synthetic-gallery-published')
  const neighbour = photo(TENANT, 'synthetic-gallery-neighbour')
  for (const assetId of [target, neighbour]) studio.assignFactoryGalleryAsset({ tenantId: TENANT, group: 'EXTERIOR', assetId })
  studio.bindAssetToPage({ tenantId: TENANT, assetId: target, pageId: 'synthetic-factory-page', pageStatus: 'PUBLISHED' })
  const before = studio.getFactoryGalleryByGroup(TENANT)
  expect(before.EXTERIOR).toEqual([target, neighbour])

  await expect(studio.deleteAssetSafely(TENANT, OWNER, target)).rejects.toMatchObject({ code: 'conflict' })
  expect(studio.getFactoryGalleryByGroup(TENANT)).toEqual(before)
})
