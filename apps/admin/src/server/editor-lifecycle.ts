// 编辑器生命周期服务端仓储（C3-07 编辑锁 / C3-08 版本差异与回滚 / C3-10 多页管理与 301 重定向）。
// 所有 SQL 全部在会话租户事务（db.asTenant）内参数化执行，严格遵守 RLS、page.edit 权限与 0410_c3_page.sql 触发器。

import { AppError, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { isValidRoute, normalizeStoredDocument, type PageData, type PageType } from '@platform/sitespec'
import { fromPuckData } from '@/editor/puck-data'
import { type AnyBlock, deepEqual, walkAll } from '@/editor/tree'
import { namedPictures, namesDeletedPicture } from './asset-uses.ts'
import type { PageSession } from './pages.ts'

type PageDoc = { schemaVersion: number; locales: Record<string, PageData> }

const ctxOf = (s: PageSession, readOnly = false) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const, readOnly })
const editorMsgs = (ui?: EnabledAdminLocale) => MESSAGES[ui ?? 'zh-CN'].editor

// ================================================================ C3-07 编辑锁

export type EditLockResult =
  | { acquired: true; holderUserId: string; holderName: string; expiresAt: string }
  | { acquired: false; holderUserId: string; holderName: string; expiresAt: string }

export type EditLockStatus = { locked: false } | { locked: true; heldByMe: boolean; holderUserId: string; holderName: string; expiresAt: string }

export async function acquireEditLock(db: Db, session: PageSession, pageId: string, ttlSeconds = 120): Promise<EditLockResult> {
  const ttl = Math.max(15, Math.min(600, Math.trunc(ttlSeconds)))
  return db.asTenant(ctxOf(session), async (tx): Promise<EditLockResult> => {
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有编辑权限')

    const pg = await tx.query<{ id: string }>(`SELECT id FROM page WHERE id = $1 AND tenant_id = $2`, [pageId, session.tenantId])
    if (!pg.rows[0]) throw new AppError('not_found', 'page not found')

    const existing = await tx.query<{ holder_user_id: string; display_name: string | null; expires_at: Date; active: boolean }>(
      `SELECT l.holder_user_id, u.display_name, l.expires_at, (l.expires_at > now()) AS active
       FROM edit_lock l
       LEFT JOIN user_account u ON u.id = l.holder_user_id
       WHERE l.tenant_id = $1 AND l.page_id = $2`,
      [session.tenantId, pageId],
    )
    const row = existing.rows[0]
    if (row?.active && row.holder_user_id !== session.userId) {
      return {
        acquired: false,
        holderUserId: row.holder_user_id,
        holderName: row.display_name ?? row.holder_user_id,
        expiresAt: row.expires_at.toISOString(),
      }
    }

    const upserted = await tx.query<{ holder_user_id: string; expires_at: Date }>(
      `INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at)
       VALUES ($1, $2, $3, now(), now() + make_interval(secs => $4))
       ON CONFLICT (page_id) DO UPDATE
         SET holder_user_id = EXCLUDED.holder_user_id,
             acquired_at = now(),
             expires_at = EXCLUDED.expires_at
       WHERE edit_lock.holder_user_id = EXCLUDED.holder_user_id OR edit_lock.expires_at <= now()
       RETURNING holder_user_id, expires_at`,
      [session.tenantId, pageId, session.userId, ttl],
    )
    const locked = upserted.rows[0]
    const me = await tx.query<{ display_name: string | null }>(`SELECT display_name FROM user_account WHERE id = $1`, [session.userId])
    if (!locked) {
      const winner = await tx.query<{ holder_user_id: string; display_name: string | null; expires_at: Date }>(
        `SELECT l.holder_user_id, u.display_name, l.expires_at
         FROM edit_lock l LEFT JOIN user_account u ON u.id = l.holder_user_id
         WHERE l.tenant_id = $1 AND l.page_id = $2`,
        [session.tenantId, pageId],
      )
      const w = winner.rows[0]
      if (w) {
        return {
          acquired: false,
          holderUserId: w.holder_user_id,
          holderName: w.display_name ?? w.holder_user_id,
          expiresAt: w.expires_at.toISOString(),
        }
      }
      throw new AppError('conflict', 'lock contention')
    }
    return {
      acquired: true,
      holderUserId: locked.holder_user_id,
      holderName: me.rows[0]?.display_name ?? session.userId,
      expiresAt: locked.expires_at.toISOString(),
    }
  })
}

export async function renewEditLock(
  db: Db,
  session: PageSession,
  pageId: string,
  ttlSeconds = 120,
): Promise<{ renewed: true; expiresAt: string } | { renewed: false }> {
  const ttl = Math.max(15, Math.min(600, Math.trunc(ttlSeconds)))
  return db.asTenant(ctxOf(session), async (tx) => {
    const res = await tx.query<{ expires_at: Date }>(
      `UPDATE edit_lock
       SET expires_at = now() + make_interval(secs => $3)
       WHERE tenant_id = $1 AND page_id = $2 AND holder_user_id = $4 AND expires_at > now()
       RETURNING expires_at`,
      [session.tenantId, pageId, ttl, session.userId],
    )
    const row = res.rows[0]
    return row ? { renewed: true as const, expiresAt: row.expires_at.toISOString() } : { renewed: false as const }
  })
}

export async function releaseEditLock(db: Db, session: PageSession, pageId: string): Promise<{ released: boolean }> {
  return db.asTenant(ctxOf(session), async (tx) => {
    const res = await tx.query(`DELETE FROM edit_lock WHERE tenant_id = $1 AND page_id = $2 AND holder_user_id = $3`, [
      session.tenantId,
      pageId,
      session.userId,
    ])
    return { released: (res.rowCount ?? 0) > 0 }
  })
}

export async function getEditLockStatus(db: Db, session: PageSession, pageId: string): Promise<EditLockStatus> {
  return db.asTenant(ctxOf(session, true), async (tx): Promise<EditLockStatus> => {
    const res = await tx.query<{ holder_user_id: string; display_name: string | null; expires_at: Date }>(
      `SELECT l.holder_user_id, u.display_name, l.expires_at
       FROM edit_lock l
       LEFT JOIN user_account u ON u.id = l.holder_user_id
       WHERE l.tenant_id = $1 AND l.page_id = $2 AND l.expires_at > now()`,
      [session.tenantId, pageId],
    )
    const row = res.rows[0]
    if (!row) return { locked: false }
    return {
      locked: true,
      heldByMe: row.holder_user_id === session.userId,
      holderUserId: row.holder_user_id,
      holderName: row.display_name ?? row.holder_user_id,
      expiresAt: row.expires_at.toISOString(),
    }
  })
}

// ================================================================ C3-08 版本差异与回滚

export interface VersionDiffSummary {
  fromVersion: number
  toVersion: number
  locale: SiteLocale
  addedBlocks: string[]
  removedBlocks: string[]
  changedBlocks: string[]
  rootChanged: boolean
  summaryLines: string[]
}

function indexBlocks(page: PageData | null): Map<string, AnyBlock> {
  const map = new Map<string, AnyBlock>()
  if (!page) return map
  walkAll(page.content as unknown[], (b) => {
    if (typeof b.props.id === 'string' && !map.has(b.props.id)) map.set(b.props.id, b)
  })
  return map
}

// 只比较仍在顶层的共有区块。插删造成的下标偏移不算重排，插槽内容由父区块的字段差异报告。
function topLevelOrderChanged(before: PageData | null, after: PageData | null): boolean {
  if (!before || !after) return false
  const positions = new Map(before.content.map((block, index) => [block.props.id, index]))
  let previous = -1
  for (const block of after.content) {
    const index = positions.get(block.props.id)
    if (index === undefined) continue
    if (index < previous) return true
    previous = index
  }
  return false
}

export async function describeVersionDiff(
  db: Db,
  session: PageSession,
  pageId: string,
  fromVersion: number,
  toVersion: number,
  locale: SiteLocale,
  uiLocale: EnabledAdminLocale = 'zh-CN',
): Promise<VersionDiffSummary> {
  const zh = uiLocale !== 'en'
  return db.asTenant(ctxOf(session, true), async (tx) => {
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'read') AS allowed`, [session.tenantId])
    if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '不能查看页面版本')

    const rows = await tx.query<{ version: number; data: PageDoc }>(
      `SELECT version, data FROM page_version WHERE tenant_id = $1 AND page_id = $2 AND version IN ($3, $4)`,
      [session.tenantId, pageId, fromVersion, toVersion],
    )
    const fromDoc = rows.rows.find((r) => r.version === fromVersion)?.data
    const toDoc = rows.rows.find((r) => r.version === toVersion)?.data
    if (!fromDoc || !toDoc) throw new AppError('not_found', '页面版本不存在')

    const before = fromDoc.locales?.[locale] ?? null
    const after = toDoc.locales?.[locale] ?? null
    const beforeMap = indexBlocks(before)
    const afterMap = indexBlocks(after)

    const addedBlocks: string[] = []
    const removedBlocks: string[] = []
    const changedBlocks: string[] = []
    const summaryLines: string[] = []

    const labelOf = (type: string): string => FULL_BLOCK_REGISTRY.get(type)?.label[zh ? 'zh-CN' : 'en'] ?? type

    for (const [id, blk] of afterMap) {
      const prev = beforeMap.get(id)
      if (!prev) {
        addedBlocks.push(id)
        summaryLines.push(zh ? `新增区块：${labelOf(blk.type)}（${id}）` : `Added block: ${labelOf(blk.type)} (${id})`)
      } else if (!deepEqual(prev, blk)) {
        changedBlocks.push(id)
        const changedKeys = [...new Set([...Object.keys(prev.props), ...Object.keys(blk.props)])].filter(
          (k) => k !== 'id' && !deepEqual(prev.props[k], blk.props[k]),
        )
        const keysText = changedKeys.join(', ')
        summaryLines.push(
          zh ? `修改区块：${labelOf(blk.type)}（${id}）变更字段：${keysText}` : `Updated block: ${labelOf(blk.type)} (${id}) fields: ${keysText}`,
        )
      }
    }
    for (const [id, blk] of beforeMap) {
      if (!afterMap.has(id)) {
        removedBlocks.push(id)
        summaryLines.push(zh ? `删除区块：${labelOf(blk.type)}（${id}）` : `Removed block: ${labelOf(blk.type)} (${id})`)
      }
    }

    const rootChanged = !deepEqual(before?.root?.props ?? {}, after?.root?.props ?? {})
    if (rootChanged) {
      summaryLines.push(zh ? '页面基础设置（标题/描述）有变化' : 'Page metadata (title/description) changed')
    }
    if (topLevelOrderChanged(before, after)) {
      summaryLines.push(zh ? '顶层区块的排列顺序已更改' : 'The order of top-level blocks changed')
    }
    if (summaryLines.length === 0) {
      summaryLines.push(zh ? '该语言内容无差异' : 'No differences in this locale')
    }

    return { fromVersion, toVersion, locale, addedBlocks, removedBlocks, changedBlocks, rootChanged, summaryLines }
  })
}

export type RestoreVersionResult =
  /** hint: the restored page names a picture that has since been deleted; the restore still happens */
  | { ok: true; draftVersion: number; restoredFrom: number; hint?: string }
  | { ok: false; conflict: true; currentVersion: number }
  | { ok: false; issues: string[] }

export async function restorePageVersion(
  db: Db,
  session: PageSession,
  input: { pageId: string; targetVersion: number; baseVersion: number; uiLocale?: EnabledAdminLocale },
): Promise<RestoreVersionResult> {
  try {
    return await db.asTenant(ctxOf(session), async (tx): Promise<RestoreVersionResult> => {
      const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
      if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有恢复版本权限')

      const cur = await tx.query<{ draft_version: number }>(`SELECT draft_version FROM page WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [
        input.pageId,
        session.tenantId,
      ])
      const row = cur.rows[0]
      if (!row) throw new AppError('not_found', 'page not found')
      if (row.draft_version !== input.baseVersion) return { ok: false, conflict: true, currentVersion: row.draft_version }

      const target = await tx.query<{ data: PageDoc }>(`SELECT data FROM page_version WHERE tenant_id = $1 AND page_id = $2 AND version = $3`, [
        session.tenantId,
        input.pageId,
        input.targetVersion,
      ])
      const snap = target.rows[0]?.data
      if (!snap) throw new AppError('not_found', 'target version not found')

      const gone = await namesDeletedPicture(tx, session.tenantId, namedPictures(snap))
      const next = input.baseVersion + 1
      await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = $2, updated_at = now() WHERE id = $3 AND tenant_id = $4`, [
        JSON.stringify(snap),
        next,
        input.pageId,
        session.tenantId,
      ])
      await tx.query(
        `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
         VALUES ($1, $2, $3, $4::jsonb, 'USER', $5)`,
        [session.tenantId, input.pageId, next, JSON.stringify(snap), session.userId],
      )
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'page.version_restored', 'page', $3, $4::jsonb)`,
        [session.tenantId, session.userId, input.pageId, JSON.stringify({ restoredFrom: input.targetVersion, draftVersion: next })],
      )
      return { ok: true, draftVersion: next, restoredFrom: input.targetVersion, ...(gone ? { hint: editorMsgs(input.uiLocale).pictureDeleted } : {}) }
    })
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '55P03') return { ok: false, issues: [editorMsgs(input.uiLocale).pageLocked] }
    throw e
  }
}

// ================================================================ C3-10 多页管理与 301 重定向

export interface SitePageSummary {
  pageId: string
  route: string
  pageType: PageType
  status: string
  draftVersion: number
  locales: string[]
  updatedAt: string
}

function starterPageData(title: string): PageData {
  const heroDefaults = structuredClone((FULL_BLOCK_REGISTRY.get('Hero')?.defaults ?? {}) as Record<string, unknown>)
  const formDefaults = structuredClone((FULL_BLOCK_REGISTRY.get('InquiryForm')?.defaults ?? {}) as Record<string, unknown>)
  return {
    root: { props: { title } },
    content: [
      { type: 'Hero', props: { ...heroDefaults, id: 'hero-main', headline: title } },
      { type: 'InquiryForm', props: { ...formDefaults, id: 'form-main' } },
    ],
  } as unknown as PageData
}

export async function listSitePages(db: Db, session: PageSession): Promise<SitePageSummary[]> {
  return db.asTenant(ctxOf(session, true), async (tx) => {
    const res = await tx.query<{
      id: string
      route: string
      page_type: PageType
      status: string
      draft_version: number
      draft_data: PageDoc
      updated_at: Date
    }>(
      `SELECT id, route, page_type, status, draft_version, draft_data, updated_at
       FROM page
       WHERE tenant_id = $1
       ORDER BY (page_type = 'HOME') DESC, route ASC`,
      [session.tenantId],
    )
    return res.rows.map((r) => ({
      pageId: r.id,
      route: r.route,
      pageType: r.page_type,
      status: r.status,
      draftVersion: r.draft_version,
      locales: Object.keys(r.draft_data?.locales ?? {}),
      updatedAt: r.updated_at.toISOString(),
    }))
  })
}

type CreateSitePageInput = { route: string; pageType: PageType; locale: SiteLocale; title: string; templatePage?: PageData }

/** 在调用方的成员事务里新建页面：给需要把页面与自己的记录一起提交的模块用 */
export async function createSitePageInTx(
  tx: Tx,
  session: PageSession,
  input: CreateSitePageInput,
): Promise<{ pageId: string; route: string; draftVersion: 1 }> {
  if (!isValidRoute(input.route, input.pageType)) {
    throw new AppError('validation_failed', `invalid route ${input.route} for page type ${input.pageType}`)
  }
  const pageData = input.templatePage ?? starterPageData(input.title.trim() || 'New Page')
  const parsed = fromPuckData(pageData, FULL_BLOCK_REGISTRY)
  if (!parsed.ok) throw new AppError('validation_failed', parsed.issues.join('; '))
  const doc: PageDoc = { schemaVersion: 1, locales: { [input.locale]: parsed.page } }

  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
  if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有新建页面权限')

  const site = await tx.query<{ id: string; locales: string[] }>(`SELECT id, locales FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`, [
    session.tenantId,
  ])
  const siteRow = site.rows[0]
  if (!siteRow) throw new AppError('not_found', 'site not found')
  if (!siteRow.locales.includes(input.locale)) throw new AppError('validation_failed', `locale ${input.locale} is not enabled`)

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version)
     VALUES ($1, $2, $3, $4, $5::jsonb, 1)
     RETURNING id`,
    [session.tenantId, siteRow.id, input.route, input.pageType, JSON.stringify(doc)],
  )
  const pageId = (inserted.rows[0] as { id: string }).id
  await tx.query(
    `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
     VALUES ($1, $2, 1, $3::jsonb, 'USER', $4)`,
    [session.tenantId, pageId, JSON.stringify(doc), session.userId],
  )
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1, 'USER', $2, 'page.created', 'page', $3, $4::jsonb)`,
    [session.tenantId, session.userId, pageId, JSON.stringify({ route: input.route, pageType: input.pageType })],
  )
  return { pageId, route: input.route, draftVersion: 1 as const }
}

/** 在调用方的成员事务里用新内容覆盖某语种草稿，另存一个页面版本 */
export async function replaceSitePageDraftInTx(tx: Tx, session: PageSession, input: { pageId: string; locale: SiteLocale; page: PageData }): Promise<void> {
  const parsed = fromPuckData(input.page, FULL_BLOCK_REGISTRY)
  if (!parsed.ok) throw new AppError('validation_failed', parsed.issues.join('; '))
  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
  if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有编辑权限')
  await tx.query(
    `WITH saved AS (
       UPDATE page SET draft_data = jsonb_set(draft_data, ARRAY['locales', $3::text], $4::jsonb), draft_version = draft_version + 1, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
       RETURNING id, draft_version, draft_data
     )
     INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
     SELECT $1, id, draft_version, draft_data, 'USER', $5 FROM saved`,
    [session.tenantId, input.pageId, input.locale, JSON.stringify(parsed.page), session.userId],
  )
}

export async function createSitePage(db: Db, session: PageSession, input: CreateSitePageInput): Promise<{ pageId: string; route: string; draftVersion: 1 }> {
  try {
    return await db.asTenant(ctxOf(session), (tx) => createSitePageInTx(tx, session, input))
  } catch (e) {
    if (!(e instanceof AppError) && (e as { code?: string } | null)?.code === '23505') {
      throw new AppError('conflict', `route or page type already exists: ${input.route}`)
    }
    throw e
  }
}

/** Only the not-found page is served at these addresses: any other page there is seen by nobody */
const NOT_FOUND_ROUTES: readonly string[] = ['/404', '/not-found']
const notFoundRouteMessage = (route: string, locale: EnabledAdminLocale = 'zh-CN') =>
  locale === 'en'
    ? `${route} is kept for the site's not-found page: visitors would never see another page there. Choose a different path.`
    : `${route} 是站点“找不到页面”专用地址，其他页面放在这里访客永远看不到。请换一个路径。`

export async function duplicateSitePage(
  db: Db,
  session: PageSession,
  input: { sourcePageId: string; newRoute: string; title?: string },
): Promise<{ pageId: string; route: string; draftVersion: 1 }> {
  if (!isValidRoute(input.newRoute, 'CUSTOM')) {
    throw new AppError('validation_failed', `invalid custom route: ${input.newRoute}`)
  }
  if (NOT_FOUND_ROUTES.includes(input.newRoute)) throw new AppError('validation_failed', notFoundRouteMessage(input.newRoute))
  try {
    return await db.asTenant(ctxOf(session), async (tx) => {
      const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
      if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有复制页面权限')

      const src = await tx.query<{ site_id: string; draft_data: PageDoc }>(`SELECT site_id, draft_data FROM page WHERE id = $1 AND tenant_id = $2`, [
        input.sourcePageId,
        session.tenantId,
      ])
      const row = src.rows[0]
      if (!row) throw new AppError('not_found', 'source page not found')

      const doc = structuredClone(normalizeStoredDocument(row.draft_data))
      if (input.title) {
        for (const page of Object.values(doc.locales ?? {})) {
          if (page?.root?.props) (page.root.props as Record<string, unknown>).title = input.title
        }
      }

      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version)
         VALUES ($1, $2, $3, 'CUSTOM', $4::jsonb, 1)
         RETURNING id`,
        [session.tenantId, row.site_id, input.newRoute, JSON.stringify(doc)],
      )
      const pageId = (inserted.rows[0] as { id: string }).id
      await tx.query(
        `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
         VALUES ($1, $2, 1, $3::jsonb, 'USER', $4)`,
        [session.tenantId, pageId, JSON.stringify(doc), session.userId],
      )
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'page.duplicated', 'page', $3, $4::jsonb)`,
        [session.tenantId, session.userId, pageId, JSON.stringify({ sourcePageId: input.sourcePageId, route: input.newRoute })],
      )
      return { pageId, route: input.newRoute, draftVersion: 1 as const }
    })
  } catch (e) {
    if (!(e instanceof AppError) && (e as { code?: string } | null)?.code === '23505') {
      throw new AppError('conflict', `route already exists: ${input.newRoute}`)
    }
    throw e
  }
}

export type RenameRouteResult =
  | { ok: true; route: string; redirectsCreated: string[] }
  | { ok: false; conflict: true; currentVersion: number }
  | { ok: false; issues: string[] }

export async function renameSitePageRoute(
  db: Db,
  session: PageSession,
  input: { pageId: string; newRoute: string; baseVersion: number; uiLocale?: EnabledAdminLocale },
): Promise<RenameRouteResult> {
  try {
    return await db.asTenant(ctxOf(session), async (tx): Promise<RenameRouteResult> => {
      const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
      if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有修改路由权限')

      const cur = await tx.query<{ site_id: string; route: string; page_type: PageType; draft_version: number }>(
        `SELECT site_id, route, page_type, draft_version FROM page WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [input.pageId, session.tenantId],
      )
      const row = cur.rows[0]
      if (!row) throw new AppError('not_found', 'page not found')
      if (row.page_type === 'HOME') throw new AppError('validation_failed', 'home page route cannot be changed')
      if (!isValidRoute(input.newRoute, row.page_type)) {
        throw new AppError('validation_failed', `invalid route ${input.newRoute} for page type ${row.page_type}`)
      }
      if (row.draft_version !== input.baseVersion) return { ok: false, conflict: true, currentVersion: row.draft_version }
      if (row.route === input.newRoute) return { ok: true, route: row.route, redirectsCreated: [] }
      if (row.page_type !== 'NOT_FOUND' && NOT_FOUND_ROUTES.includes(input.newRoute)) {
        return { ok: false, issues: [notFoundRouteMessage(input.newRoute, input.uiLocale)] }
      }

      const site = await tx.query<{ locales: string[] }>(`SELECT locales FROM site WHERE id = $1 AND tenant_id = $2`, [row.site_id, session.tenantId])
      const siteLocales = site.rows[0]?.locales ?? ['en']

      await tx.query(`UPDATE page SET route = $1, updated_at = now() WHERE id = $2 AND tenant_id = $3`, [input.newRoute, input.pageId, session.tenantId])

      const redirectsCreated: string[] = []
      for (const loc of siteLocales) {
        const fromPath = `/${loc}${row.route}`
        const toPath = `/${loc}${input.newRoute}`
        await tx.query(
          `INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source, page_id, created_by)
           VALUES ($1, $2, $3, $4, 'ROUTE_CHANGE', $5, $6)
           ON CONFLICT (site_id, from_path) DO UPDATE
             SET to_path = EXCLUDED.to_path, page_id = EXCLUDED.page_id, updated_at = now()`,
          [session.tenantId, row.site_id, fromPath, toPath, input.pageId, session.userId],
        )
        redirectsCreated.push(fromPath)
      }

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'page.route_renamed', 'page', $3, $4::jsonb)`,
        [session.tenantId, session.userId, input.pageId, JSON.stringify({ fromRoute: row.route, toRoute: input.newRoute })],
      )
      return { ok: true, route: input.newRoute, redirectsCreated }
    })
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '55P03') return { ok: false, issues: [editorMsgs(input.uiLocale).pageLocked] }
    if (!(e instanceof AppError) && (e as { code?: string } | null)?.code === '23505') {
      throw new AppError('conflict', `route already exists: ${input.newRoute}`)
    }
    throw e
  }
}

export async function deleteSitePage(db: Db, session: PageSession, input: { pageId: string }): Promise<{ deleted: true }> {
  return db.asTenant(ctxOf(session), async (tx) => {
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', '没有删除页面权限')

    const cur = await tx.query<{ page_type: PageType; route: string }>(`SELECT page_type, route FROM page WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [
      input.pageId,
      session.tenantId,
    ])
    const row = cur.rows[0]
    if (!row) throw new AppError('not_found', 'page not found')
    if (row.page_type === 'HOME') throw new AppError('validation_failed', 'home page cannot be deleted')

    await tx.query(`DELETE FROM page WHERE id = $1 AND tenant_id = $2`, [input.pageId, session.tenantId])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'page.deleted', 'page', $3, $4::jsonb)`,
      [session.tenantId, session.userId, input.pageId, JSON.stringify({ route: row.route, pageType: row.page_type })],
    )
    return { deleted: true as const }
  })
}
