// The products and categories the page editor's pickers offer. Only live products: the public site shows no others.
import type { Db } from '@platform/db'
import type { EditorCatalogChoices } from '@/editor/catalog-choices'
import type { AdminSession } from './session'

export async function listEditorCatalogChoices(db: Db, session: Pick<AdminSession, 'tenantId' | 'userId'>, locale: string): Promise<EditorCatalogChoices> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // named as the site names them: this language, then the site's own, then the merchant's name for it
    const products = await tx.query<{ id: string; name: string; sku: string | null }>(
      `SELECT p.id, p.sku, coalesce(
                (SELECT c.title FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = $2),
                (SELECT c.title FROM product_copy c JOIN site s ON s.tenant_id = c.tenant_id AND s.default_locale = c.locale
                  WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id ORDER BY s.created_at LIMIT 1),
                p.name_zh) AS name
         FROM product p
        WHERE p.tenant_id = $1::uuid AND p.status = 'ACTIVE'
        ORDER BY p.created_at, p.id
        LIMIT 1000`,
      [session.tenantId, locale],
    )
    const categories = await tx.query<{ id: string; parent_id: string | null; name: string }>(
      `SELECT id, parent_id, coalesce(nullif(btrim(names->>$2), ''), nullif(btrim(names->>'en'), ''), name_zh) AS name
         FROM product_category WHERE tenant_id = $1::uuid ORDER BY sort_order, name_zh, id`,
      [session.tenantId, locale],
    )
    const byId = new Map(categories.rows.map((row) => [row.id, row]))
    const pathOf = (id: string): string => {
      const names: string[] = []
      // three levels at most, so a broken tree cannot loop
      for (let at = byId.get(id); at && names.length < 3; at = at.parent_id ? byId.get(at.parent_id) : undefined) names.unshift(at.name)
      return names.join(' / ')
    }
    return {
      products: products.rows.map((row) => ({ id: row.id, name: row.name, ...(row.sku ? { sku: row.sku } : {}) })),
      categories: categories.rows.map((row) => ({ id: row.id, name: row.name, path: pathOf(row.id) })),
    }
  })
}
