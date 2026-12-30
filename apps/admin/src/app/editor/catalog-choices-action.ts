'use server'
// The products and categories a merchant can pick in the page editor. Both lists are the ones the catalog pages read, with the
// same check of what this member may see.
import { listMerchantProductCategoryTree } from '@platform/db-repositories/merchant-product-category-tree'
import { getDb } from '@/server/db'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { requireSession } from '@/server/session'

export interface CatalogChoices {
  products: { id: string; nameZh: string; nameEn: string | null; code: string | null; live: boolean }[]
  /** `path` names the parents too, because two of them can hold a category of the same name */
  categories: { id: string; path: string; slug: string }[]
}

/** null when the lists could not be read */
export async function loadCatalogChoicesAction(): Promise<CatalogChoices | null> {
  const session = await requireSession()
  try {
    const db = await getDb()
    const { products } = await listMerchantProductsSnapshot(db, session)
    const tree = await listMerchantProductCategoryTree(db, session)
    const byId = new Map(tree.map((node) => [node.id, node]))
    const pathOf = (id: string): string => {
      const node = byId.get(id)
      if (!node) return ''
      const above = node.parentId ? pathOf(node.parentId) : ''
      return above ? `${above} / ${node.nameZh}` : node.nameZh
    }
    return {
      products: products.map((p) => ({
        id: p.id,
        nameZh: p.nameZh,
        nameEn: p.enCopy?.title || null,
        code: p.modelNo || p.sku || null,
        live: p.status === 'ACTIVE',
      })),
      categories: tree.map((node) => ({ id: node.id, path: pathOf(node.id), slug: node.slug })),
    }
  } catch {
    return null
  }
}
