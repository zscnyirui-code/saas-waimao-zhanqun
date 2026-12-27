// B4-01 / B4-05: the merchant's category tree (add, rename, move) and the workspace price display setting.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from './session'

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u)
const parent = z.uuid().nullable()
export const addCategorySchema = z.strictObject({ nameZh: name, parentId: parent })
export const editCategorySchema = z.strictObject({ id: z.uuid(), nameZh: name.optional(), parentId: parent.optional() })
export const priceDisplaySchema = z.strictObject({ priceDisplay: z.enum(['AUTO', 'INQUIRY']) })

export type Category = { id: string; nameZh: string; parentId: string | null }
export type PriceDisplay = z.infer<typeof priceDisplaySchema>['priceDisplay']
export type CategoryResult = { category: Category } | { refused: 'duplicate_name' | 'loop' | 'too_deep' }

async function allowed(tx: Tx, level: 'read' | 'write'): Promise<boolean> {
  const { rows } = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', $1) AS allowed`, [level])
  return rows[0]?.allowed === true
}
async function need(tx: Tx, level: 'read' | 'write') {
  if (!(await allowed(tx, level))) throw new AppError('forbidden', 'insufficient permission for products')
}

const readCategories = async (tx: Tx) =>
  (
    await tx.query<Category>(
      `SELECT id, name_zh AS "nameZh", parent_id AS "parentId" FROM product_category
        WHERE tenant_id = app_tenant_id() ORDER BY sort_order, name_zh, id`,
    )
  ).rows
const readPriceDisplay = async (tx: Tx): Promise<PriceDisplay> =>
  (await tx.query<{ price_display: PriceDisplay }>('SELECT price_display FROM product_setting WHERE tenant_id = app_tenant_id()')).rows[0]?.price_display ??
  'AUTO'

export function loadProductSettings(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await need(tx, 'read')
    return { categories: await readCategories(tx), priceDisplay: await readPriceDisplay(tx), canWrite: await allowed(tx, 'write') }
  })
}

/** Checks one category's new place against the whole tree; the caller holds the tree lock. */
function refusal(all: readonly Category[], id: string | null, nameZh: string, parentId: string | null) {
  const byId = new Map(all.map((c) => [c.id, c]))
  if (parentId && !byId.has(parentId)) throw new AppError('not_found', 'category not found')
  let above = 0
  for (let at = parentId; at && above < 4; at = byId.get(at)?.parentId ?? null) {
    if (at === id) return 'loop'
    above += 1
  }
  const height = (of: string): number => 1 + Math.max(0, ...all.filter((c) => c.parentId === of).map((c) => height(c.id)))
  if (above + (id ? height(id) : 1) > 3) return 'too_deep'
  if (all.some((c) => c.id !== id && c.parentId === parentId && c.nameZh === nameZh)) return 'duplicate_name'
  return null
}

/** One writer per workspace at a time, so a repeated request or two opposite moves cannot both pass the checks. */
function changeTree<T>(db: Db, session: AdminSession, run: (tx: Tx, all: readonly Category[]) => Promise<T>): Promise<T> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await need(tx, 'write')
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('product_category:' || app_tenant_id()::text, 0))`)
    return run(tx, await readCategories(tx))
  })
}

export function addCategory(db: Db, session: AdminSession, input: z.infer<typeof addCategorySchema>): Promise<CategoryResult> {
  return changeTree(db, session, async (tx, all) => {
    const refused = refusal(all, null, input.nameZh, input.parentId)
    if (refused) return { refused }
    // Chinese names give no usable slug and equal names may sit under different parents, so the slug is generated.
    const { rows } = await tx.query<Category>(
      `INSERT INTO product_category (tenant_id, parent_id, name_zh, slug) VALUES (app_tenant_id(), $1::uuid, $2, $3)
       RETURNING id, name_zh AS "nameZh", parent_id AS "parentId"`,
      [input.parentId, input.nameZh, `c-${randomUUID().replaceAll('-', '').slice(0, 16)}`],
    )
    return { category: rows[0] as Category }
  })
}

export function editCategory(db: Db, session: AdminSession, input: z.infer<typeof editCategorySchema>): Promise<CategoryResult> {
  return changeTree(db, session, async (tx, all) => {
    const current = all.find((c) => c.id === input.id)
    if (!current) throw new AppError('not_found', 'category not found')
    const nameZh = input.nameZh ?? current.nameZh
    const parentId = input.parentId === undefined ? current.parentId : input.parentId
    if (nameZh === current.nameZh && parentId === current.parentId) return { category: current }
    const refused = refusal(all, current.id, nameZh, parentId)
    if (refused) return { refused }
    await tx.query('UPDATE product_category SET name_zh = $2, parent_id = $3::uuid WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [
      current.id,
      nameZh,
      parentId,
    ])
    return { category: { id: current.id, nameZh, parentId } }
  })
}

export function getPriceDisplay(db: Db, session: AdminSession): Promise<PriceDisplay> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await need(tx, 'read')
    return readPriceDisplay(tx)
  })
}

export function setPriceDisplay(db: Db, session: AdminSession, priceDisplay: PriceDisplay): Promise<PriceDisplay> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await need(tx, 'write')
    await tx.query(
      `INSERT INTO product_setting (tenant_id, price_display) VALUES (app_tenant_id(), $1)
       ON CONFLICT (tenant_id) DO UPDATE SET price_display = EXCLUDED.price_display, updated_at = now()`,
      [priceDisplay],
    )
    return priceDisplay
  })
}
