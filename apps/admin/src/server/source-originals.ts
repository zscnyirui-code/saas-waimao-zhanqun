// B1-13：删除原件。以它为唯一出处的事实由外键记下 source_deleted_at（0340），这里列出这些“证据缺失”的事实和受影响的页面。
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { AppError, scanFactRefs } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { displayFactValue } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { CONTENT_LOCK_SQL, refusedByScan } from '@/server/virus-scan'

/** Deleting the file would also delete its refusal, and the picture would go public as a logo. */
export class RefusedLogoInUse extends AppError {
  constructor() {
    super('conflict', 'the virus scan refused this file and it is still used as a logo')
  }
}

export interface OriginalFile {
  readonly id: string
  readonly fileName: string
  readonly sizeBytes: number
  readonly createdAtIso: string
}

export interface MissingEvidenceFact {
  readonly id: string
  readonly attributeKey: string
  readonly value: string
  readonly product: string | null
  /** 用到这条事实的页面路由 */
  readonly pages: readonly string[]
}

interface FactRow {
  id: string
  attribute_key: string
  value: unknown
  product: string | null
  /** 已发布产品的详情页会直接显示它的已确认参数 */
  product_route: string | null
}

const asMember = <T>(db: Db, session: AdminSession, readOnly: boolean, run: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly }, run)

async function can(tx: Queryable, level: 'read' | 'write'): Promise<boolean> {
  const res = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', $1) AS ok`, [level])
  return res.rows[0]?.ok === true
}

async function assertCan(tx: Queryable, level: 'read' | 'write'): Promise<void> {
  if (!(await can(tx, level))) throw new AppError('forbidden', 'insufficient permission for original files')
}

const FACTS = `SELECT f.id, f.attribute_key, f.value, p.name_zh AS product,
       CASE WHEN p.status = 'ACTIVE' AND f.status = 'CONFIRMED' THEN '/products/' || p.slug END AS product_route
  FROM fact f LEFT JOIN product p ON p.tenant_id = f.tenant_id AND p.id = f.product_id
 WHERE f.tenant_id = app_tenant_id() AND f.status IN ('DRAFT', 'CONFIRMED', 'EXPIRED')`

// 删掉这份文件后就没有任何证据的事实
const ONLY_FROM_FILE = `${FACTS}
   AND (f.source_file_id = $1::uuid OR EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.source_file_id = $1::uuid))
   AND (f.source_file_id IS NULL OR f.source_file_id = $1::uuid)
   AND NOT EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id
                    AND (e.certificate_id IS NOT NULL OR e.source_file_id <> $1::uuid))
 ORDER BY p.name_zh NULLS FIRST, f.attribute_key, f.id`

// 已经缺证据的事实：出处或证据文件删掉了，又没有别的证据
const MISSING = `${FACTS}
   AND f.source_file_id IS NULL
   AND (f.source_deleted_at IS NOT NULL OR EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id
                                                    AND e.source_file_id IS NULL AND e.certificate_id IS NULL))
   AND NOT EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id
                    AND (e.source_file_id IS NOT NULL OR e.certificate_id IS NOT NULL))
 ORDER BY p.name_zh NULLS FIRST, f.attribute_key, f.id`

/** 页面草稿里的引用，加上历史版本登记过的引用（线上可能还是旧版本） */
async function withPages(tx: Queryable, facts: readonly FactRow[], locale: string): Promise<MissingEvidenceFact[]> {
  const routes = new Map<string, Set<string>>(facts.map((f) => [f.id, new Set<string>(f.product_route ? [f.product_route] : [])]))
  if (facts.length > 0) {
    const pages = await tx.query<{ route: string; draft_data: unknown }>(
      `SELECT route, draft_data FROM page WHERE tenant_id = app_tenant_id() AND draft_data @? 'lax $.**."$fact"' ORDER BY route`,
    )
    for (const page of pages.rows) for (const ref of scanFactRefs(page.draft_data).refs) routes.get(ref.factId)?.add(page.route)
    const used = await tx.query<{ fact_id: string; route: string }>(
      `SELECT u.fact_id, p.route FROM fact_usage u
         JOIN page_version v ON v.tenant_id = u.tenant_id AND v.id = u.consumer_id
         JOIN page p ON p.tenant_id = v.tenant_id AND p.id = v.page_id
        WHERE u.tenant_id = app_tenant_id() AND u.consumer_type = 'PAGE_VERSION' AND u.fact_id = ANY($1::uuid[])`,
      [facts.map((f) => f.id)],
    )
    for (const row of used.rows) routes.get(row.fact_id)?.add(row.route)
  }
  return facts.map((f) => ({
    id: f.id,
    attributeKey: f.attribute_key,
    value: displayFactValue(f.value, locale),
    product: f.product,
    pages: [...(routes.get(f.id) ?? [])].sort(),
  }))
}

export async function readOriginals(db: Db, session: AdminSession, locale = 'en') {
  return asMember(db, session, true, async (tx) => {
    await assertCan(tx, 'read')
    const files = await tx.query<{ id: string; file_name: string; size_bytes: number | string; created_at: Date | string }>(
      `SELECT id, file_name, size_bytes, created_at FROM source_file WHERE tenant_id = app_tenant_id() ORDER BY created_at DESC, id LIMIT 200`,
    )
    return {
      canDelete: await can(tx, 'write'),
      files: files.rows.map(
        (f): OriginalFile => ({ id: f.id, fileName: f.file_name, sizeBytes: Number(f.size_bytes), createdAtIso: new Date(f.created_at).toISOString() }),
      ),
      missing: await withPages(tx, (await tx.query<FactRow>(MISSING)).rows, locale),
    }
  })
}

async function findFile(tx: Queryable, fileId: string, lock: boolean) {
  const res = await tx.query<{ file_name: string; storage_key: string; sha256: string; scan_status: string; scan_reason: string | null }>(
    `SELECT file_name, storage_key, sha256, scan_status, scan_reason FROM source_file WHERE tenant_id = app_tenant_id() AND id = $1::uuid ${lock ? 'FOR UPDATE' : ''}`,
    [fileId],
  )
  if (!res.rows[0]) throw new AppError('not_found', 'no such file')
  return res.rows[0]
}

const COPIES = `a.tenant_id = app_tenant_id() AND (a.source_file_id = $1::uuid OR a.sha256 = $2::text)`

/** 删除前的影响清单 */
export async function readDeleteImpact(db: Db, session: AdminSession, fileId: string, locale = 'en'): Promise<readonly MissingEvidenceFact[]> {
  return asMember(db, session, true, async (tx) => {
    await assertCan(tx, 'write')
    await findFile(tx, fileId, false)
    return withPages(tx, (await tx.query<FactRow>(ONLY_FROM_FILE, [fileId])).rows, locale)
  })
}

export async function deleteOriginal(db: Db, session: AdminSession, fileId: string, locale = 'en'): Promise<readonly MissingEvidenceFact[]> {
  const { keys, affected } = await asMember(db, session, false, async (tx) => {
    await assertCan(tx, 'write')
    // the content lock comes first, in the same order as an upload takes them
    await tx.query(CONTENT_LOCK_SQL, [(await findFile(tx, fileId, false)).sha256])
    const file = await findFile(tx, fileId, true)
    // a refused file goes with every copy of its bytes: a logo sent as a file has no link to it
    const copies = [fileId, refusedByScan(file) ? file.sha256 : null]
    await tx.query(`SELECT 1 FROM asset a WHERE ${COPIES} FOR UPDATE`, copies)
    if (copies[1]) {
      const logo = await tx.query(
        `SELECT 1 FROM asset a WHERE ${COPIES}
            AND (EXISTS (SELECT 1 FROM brand x WHERE x.tenant_id = a.tenant_id AND x.logo_asset_id = a.id)
              OR EXISTS (SELECT 1 FROM tenant_brand_profile x WHERE x.tenant_id = a.tenant_id AND x.logo_asset_id = a.id))`,
        copies,
      )
      if (logo.rows.length > 0) throw new RefusedLogoInUse()
    }
    const used = await tx.query(
      `SELECT 1 FROM asset a WHERE ${COPIES}
          AND (EXISTS (SELECT 1 FROM product_asset x WHERE x.tenant_id = a.tenant_id AND x.asset_id = a.id)
            OR EXISTS (SELECT 1 FROM brand x WHERE x.tenant_id = a.tenant_id AND x.logo_asset_id = a.id)
            OR EXISTS (SELECT 1 FROM tenant_brand_profile x WHERE x.tenant_id = a.tenant_id AND x.logo_asset_id = a.id)
            OR EXISTS (SELECT 1 FROM certificate x WHERE x.tenant_id = a.tenant_id AND x.display_asset_id = a.id))`,
      copies,
    )
    if (used.rows.length > 0) throw new AppError('conflict', 'the file is shown on a product, brand or certificate')
    const affected = await withPages(tx, (await tx.query<FactRow>(ONLY_FROM_FILE, [fileId])).rows, locale)
    // 素材库里的同一份文件一起删；收款二维码等仍在用时外键会拒绝
    let assets: { rows: { storage_key: string }[] }
    try {
      assets = await tx.query<{ storage_key: string }>(`DELETE FROM asset a WHERE ${COPIES} RETURNING storage_key`, copies)
    } catch (error) {
      if ((error as { code?: string }).code === '23503') throw new AppError('conflict', 'the file is still in use')
      throw error
    }
    // 事实的出处、证据随外键置空并记下删除时刻；解析任务随文件删除
    await tx.query('DELETE FROM source_file WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [fileId])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'source_file.deleted', 'source_file', $1, $2::jsonb)`,
      [fileId, JSON.stringify({ fileName: file.file_name, factsMissingEvidence: affected.map((f) => f.id) })],
    )
    return { keys: new Set([file.storage_key, ...assets.rows.map((a) => a.storage_key)]), affected }
  })

  // 库里删掉之后再删字节
  const root = getDefaultStorefrontPublishBundle()?.staticRootDir
  if (root) {
    const objects = path.resolve(root, 'objects')
    for (const key of keys) {
      const file = path.resolve(objects, ...key.split('/').filter(Boolean))
      if (!file.startsWith(objects + path.sep)) continue
      await Promise.all([rm(file, { force: true }), rm(`${file}.__meta__.json`, { force: true })])
    }
  }
  return affected
}
