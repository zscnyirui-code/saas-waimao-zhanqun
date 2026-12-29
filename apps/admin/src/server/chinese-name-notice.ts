// The Chinese page takes the saved zh-CN copy of a product. Without one it shows the English title even when the
// merchant typed a Chinese name, so that is said before publishing.

import { AppError, isAppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export type ChineseNameRow = { readonly id: string; readonly sku: string | null; readonly nameZh: string; readonly englishName: string }

/** Products on sale, with a Chinese name and no zh-CN copy, on a site that publishes English and Chinese */
export async function listUntakenChineseNames(db: Db, session: AdminSession): Promise<ChineseNameRow[]> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // the same read check as the product list: these are product names
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to read products')
    const res = await tx.query<{ id: string; sku: string | null; name_zh: string; title: string }>(
      `SELECT p.id::text AS id, p.sku, p.name_zh, en.title
         FROM product p
         JOIN site s ON s.tenant_id = p.tenant_id AND s.default_locale = 'en' AND 'zh-CN' = ANY(s.locales)
         JOIN product_copy en ON en.tenant_id = p.tenant_id AND en.product_id = p.id AND en.locale = 'en'
        WHERE p.tenant_id = app_tenant_id() AND p.status = 'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM product_copy zh WHERE zh.tenant_id = p.tenant_id AND zh.product_id = p.id AND zh.locale = 'zh-CN')
        ORDER BY p.sort_order, p.name_zh, p.id`,
    )
    return res.rows.filter((r) => /\p{Script=Han}/u.test(r.name_zh)).map((r) => ({ id: r.id, sku: r.sku, nameZh: r.name_zh, englishName: r.title }))
  })
}

export async function chineseNameNotices(db: Db, session: AdminSession, ui: 'en' | 'zh-CN'): Promise<{ text: string; href: string }[]> {
  // a role that may not read products is told nothing; the notice list it sits in still loads
  const rows = await listUntakenChineseNames(db, session).catch((error: unknown) => {
    if (isAppError(error) && error.code === 'forbidden') return []
    throw error
  })
  const n = rows.length
  if (n === 0) return []
  // which products, and no advice: a Chinese name may be one meant for internal use
  const named = rows.slice(0, 5).map((r) => r.sku || r.englishName)
  const more = n - named.length
  const text =
    ui === 'en'
      ? `${n} ${n === 1 ? 'product shows its' : 'products show their'} English name on the Chinese page: ${named.join(', ')}${more ? ` and ${more} more` : ''}.`
      : `${n} 个商品在中文页面上显示英文名称：${named.join('、')}${more ? ` 等` : ''}。`
  return [{ text, href: '/products/chinese-names' }]
}
