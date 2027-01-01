// 首页和自定义页草稿的入库读写（C3-PUCK-B）：租户号与用户号只取会话；所有 SQL 参数化；保存用 FOR UPDATE 加版本比对做乐观并发。
import { AppError, formatFactValue, OPEN_SITE_LOCALES, type SiteLocale, scanFactRefs } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { normalizeStoredDocument, normalizeStoredPage, type PageData, TEMPLATE_PAGE_TYPES } from '@platform/sitespec'
import {
  assertFactBindingsUnchanged,
  assertRequiredBlocksKept,
  earlierLists,
  type FactBinding,
  fromPuckData,
  type ListPlace,
  restorableListOf,
} from '../editor/puck-data.ts'
import { namedPictures, namesDeletedPicture } from './asset-uses.ts'
import { recordLoadedPageSiteSettings } from './site-theme.ts'

export type PageSession = { tenantId: string; userId: string }

/** C5-05：记翻译状态的译文语言。阿拉伯语能在“站点语言”页录译文，所以也要能标过期。 */
export const TRACKED_TRANSLATION_LOCALES: readonly SiteLocale[] = [...OPEN_SITE_LOCALES, 'ar']

export type LoadHomeResult =
  | { status: 'no_site' }
  /** fallbackLocale: the site's default language, set only when the requested language is not enabled on the site */
  /** canEdit is present only as false, for a member without page.edit */
  | { status: 'no_page'; siteId: string; fallbackLocale?: SiteLocale; canEdit?: false }
  | {
      status: 'ok'
      pageId: string
      siteId: string
      route: string
      draftVersion: number
      page: PageData | null
      factBindings: FactBinding[]
      factValues: Record<string, string>
      fallbackLocale?: SiteLocale
      defaultLocale?: SiteLocale
      canEdit?: false
      /** present only as false, for a member without site.publish */
      canPublish?: false
    }

export type SaveDraftInput = {
  pageId: string
  locale: SiteLocale
  baseVersion: number
  data: unknown
  requiredBlockIds: readonly string[]
  uiLocale?: EnabledAdminLocale
  /** Stored because Preview was pressed: such versions are cleared again (migration 1450) */
  forPreview?: boolean
}
// 自定义页的必需区块只从事务内锁定的旧稿提取；不采用请求内容或首页的区块清单。
type CustomDraftInput = Omit<SaveDraftInput, 'requiredBlockIds'> & {
  customSiteId: string
  requiredBlockIdsOf: (page: PageData) => readonly string[]
}
export type SaveDraftResult = { ok: true; draftVersion: number } | { ok: false; conflict: true; currentVersion: number } | { ok: false; issues: string[] }

type PageDoc = { schemaVersion: number; locales: Record<string, PageData> }

/**
 * C5-09: only invalidate existing, current translations directly based on this source.
 * The version they were translated from remains their provenance; the target content stays intact.
 */
export async function markTranslationsStale(tx: Tx, tenantId: string, pageId: string, locale: SiteLocale, before: unknown, after: unknown): Promise<void> {
  if (!OPEN_SITE_LOCALES.some((open) => open === locale)) return
  await tx.query(
    `UPDATE translation_status SET status = 'STALE'
     WHERE tenant_id = $1 AND page_id = $2 AND source_locale = $3
       AND locale = ANY($4::text[]) AND status = 'UP_TO_DATE'
       AND $5::jsonb IS DISTINCT FROM $6::jsonb`,
    [tenantId, pageId, locale, TRACKED_TRANSLATION_LOCALES, before === null ? null : JSON.stringify(before), JSON.stringify(after)],
  )
}

export const isEditablePageType = (type: string) => type !== 'ABOUT' && !(TEMPLATE_PAGE_TYPES as readonly string[]).includes(type)

const ctxOf = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })

// 与事实账本 confirmedFor 一致：到期日是 UTC 下第一个不可用的日期，不依赖后台把状态标记为过期。
const usableFact = "status = 'CONFIRMED' AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)"

/** 沿 JSON Pointer 往下走，记住最后经过的区块（type + props），其后的第一段 props 键就是顶层属性名 */
export function bindingsOf(page: PageData | null): FactBinding[] {
  if (!page) return []
  const out: FactBinding[] = []
  const seen = new Set<string>()
  for (const ref of scanFactRefs(page).refs) {
    const segs = ref.pointer
      .split('/')
      .slice(1)
      .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
    let node: unknown = page
    let blockId: string | null = null
    let propKey: string | null = null
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] as string
      if (node === null || typeof node !== 'object') break
      const rec = node as Record<string, unknown>
      if (typeof rec.type === 'string' && rec.props !== null && typeof rec.props === 'object' && seg === 'props') {
        const id = (rec.props as Record<string, unknown>).id
        const key = segs[i + 1]
        if (typeof id === 'string' && key !== undefined) {
          blockId = id
          propKey = key
        }
      }
      node = rec[seg]
    }
    if (blockId === null || propKey === null) continue
    const k = `${blockId}|${propKey}|${ref.factId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ blockId, propKey, factId: ref.factId })
  }
  return out
}

/** 事实值转展示文字 */
export function displayFactValue(value: unknown, locale = 'en'): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return JSON.stringify(value)
  const v = value as Record<string, unknown>
  if (typeof v.text === 'string') return v.text
  if (typeof v.n === 'number') return typeof v.unit === 'string' && v.unit !== '' ? `${v.n} ${v.unit}` : String(v.n)
  if (typeof v.min === 'number' || typeof v.max === 'number') {
    const unit = typeof v.unit === 'string' && v.unit !== '' ? ` ${v.unit}` : ''
    if (typeof v.min !== 'number') return `<= ${v.max}${unit}`
    return typeof v.max === 'number' ? `${v.min}–${v.max}${unit}` : `>= ${v.min}${unit}`
  }
  if (typeof v.code === 'string') return v.code
  if (typeof v.date === 'string') return v.date
  if (typeof v.b === 'boolean') return formatFactValue({ t: 'boolean', b: v.b }, locale)
  if (Array.isArray(v.items)) return v.items.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ')
  return JSON.stringify(value)
}

export async function loadHomeDraft(db: Db, session: PageSession, locale: SiteLocale): Promise<LoadHomeResult> {
  return db.asTenant(ctxOf(session), async (tx) => {
    const site = await tx.query<{ id: string; settings?: unknown; locales?: string[]; default_locale?: SiteLocale; can_edit?: boolean; can_publish?: boolean }>(
      // The same page.edit check the writes use, so read-only roles see disabled controls.
      `SELECT id, settings, locales, default_locale, app_member_can(tenant_id, 'page.edit', 'write') AS can_edit,
              app_member_can(tenant_id, 'site.publish', 'write') AS can_publish
         FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`,
      [session.tenantId],
    )
    const siteRow = site.rows[0]
    const siteId = siteRow?.id
    if (!siteId) return { status: 'no_site' as const }
    const main = siteRow.default_locale
    const known = main ? { defaultLocale: main } : {}
    const fallback = main && siteRow.locales && !siteRow.locales.includes(locale) ? { fallbackLocale: main } : {}
    const pg = await tx.query<{ id: string; route: string; draft_version: number; draft_data: PageDoc }>(
      `SELECT id, route, draft_version, draft_data FROM page WHERE tenant_id = $1 AND site_id = $2 AND page_type = 'HOME'`,
      [session.tenantId, siteId],
    )
    const row = pg.rows[0]
    const readOnly = siteRow.can_edit === false ? { canEdit: false as const } : {}
    if (!row) return { status: 'no_page' as const, siteId, ...fallback, ...readOnly }
    const page = normalizeStoredPage(row.draft_data?.locales?.[locale]) ?? null
    const factBindings = bindingsOf(page)
    const factValues: Record<string, string> = {}
    const ids = [...new Set(factBindings.map((b) => b.factId))]
    if (ids.length > 0) {
      const facts = await tx.query<{ id: string; value: unknown }>(
        `SELECT id, value FROM fact WHERE tenant_id = $1 AND ${usableFact} AND id = ANY($2::uuid[])`,
        [session.tenantId, ids],
      )
      for (const f of facts.rows) factValues[f.id] = displayFactValue(f.value, locale)
    }
    const out = {
      status: 'ok' as const,
      pageId: row.id,
      siteId,
      route: row.route,
      draftVersion: row.draft_version,
      page,
      factBindings,
      factValues,
      ...fallback,
      ...known,
      ...readOnly,
      ...(siteRow.can_publish === false ? { canPublish: false as const } : {}),
    }
    recordLoadedPageSiteSettings(out, siteId, siteRow.settings)
    return out
  })
}

/** The saved draft of one page of the member's own workspace, as the baseline of a check on that page; null when the member cannot see it. */
export async function loadPageDraft(
  db: Db,
  session: PageSession,
  pageId: string,
  locale: SiteLocale,
): Promise<{ page: PageData | null; factBindings: FactBinding[]; canEdit: boolean } | null> {
  return db.asTenant({ ...ctxOf(session), readOnly: true }, async (tx) => {
    const res = await tx.query<{ draft_data: PageDoc; can_edit: boolean }>(
      `SELECT draft_data, app_member_can(tenant_id, 'page.edit', 'write') AS can_edit FROM page WHERE id = $1 AND tenant_id = $2`,
      [pageId, session.tenantId],
    )
    const row = res.rows[0]
    if (!row) return null
    const page = normalizeStoredPage(row.draft_data?.locales?.[locale]) ?? null
    return { page, factBindings: bindingsOf(page), canEdit: row.can_edit !== false }
  })
}

export async function insertVersion(tx: Tx, session: PageSession, pageId: string, version: number, doc: PageDoc, forPreview = false): Promise<void> {
  const saved = forPreview
    ? await tx.query<{ id: string }>(
        `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id, for_preview)
         VALUES ($1, $2, $3, $4::jsonb, 'USER', $5, TRUE) RETURNING id`,
        [session.tenantId, pageId, version, JSON.stringify(doc), session.userId],
      )
    : await tx.query<{ id: string }>(
        `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
         VALUES ($1, $2, $3, $4::jsonb, 'USER', $5) RETURNING id`,
        [session.tenantId, pageId, version, JSON.stringify(doc), session.userId],
      )
  // B3-01 待同步的依据：只登记本租户企业档案的五项数字，不替其他域重建引用。
  // 每个新版本都是独立、不可变的一份完整文档；多语言位置相对于这份文档的根，不覆盖旧版本。
  const refs = scanFactRefs(doc).refs
  if (refs.length === 0) return
  const versionId = saved.rows[0]?.id
  if (!versionId) throw new AppError('internal', 'page version was not recorded')
  await tx.query(
    `INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer)
     SELECT f.tenant_id, f.id, 'PAGE_VERSION', $2::uuid, ref.pointer
       FROM unnest($3::uuid[], $4::text[]) AS ref(fact_id, pointer)
       JOIN fact f ON f.tenant_id = $1::uuid AND f.id = ref.fact_id
      WHERE f.subject_type = 'COMPANY' AND f.subject_id IS NULL AND jsonb_typeof(f.value -> 'n') = 'number'
        AND f.attribute_key IN ('founded_year', 'employee_count', 'factory_area_sqm', 'production_lines', 'annual_capacity')`,
    [session.tenantId, versionId, refs.map((r) => r.factId), refs.map((r) => r.pointer)],
  )
}

async function assertMayEditPages(tx: Tx, session: PageSession, uiLocale: EnabledAdminLocale | undefined): Promise<void> {
  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
  if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', uiLocale === 'en' ? 'Your role cannot edit pages.' : '当前角色没有编辑页面的权限。')
}

export async function createHomeDraft(
  db: Db,
  session: PageSession,
  siteId: string,
  locale: SiteLocale,
  page: PageData,
  uiLocale?: EnabledAdminLocale,
): Promise<{ pageId: string; draftVersion: 1 }> {
  const parsed = fromPuckData(page, FULL_BLOCK_REGISTRY)
  if (!parsed.ok) throw new AppError('validation_failed', parsed.issues.join('; '))
  const doc: PageDoc = { schemaVersion: 1, locales: { [locale]: parsed.page } }
  try {
    return await db.asTenant(ctxOf(session), async (tx) => {
      await assertMayEditPages(tx, session, uiLocale)
      const site = await tx.query<{ locales: string[] }>(`SELECT locales FROM site WHERE id = $1 AND tenant_id = $2`, [siteId, session.tenantId])
      const row = site.rows[0]
      if (!row) throw new AppError('not_found', 'site not found')
      if (!(row.locales ?? []).includes(locale)) throw new AppError('validation_failed', fmt(editorMsgs(uiLocale).localeNotEnabled, { locale }))
      const r = await tx.query<{ id: string }>(
        `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, '/', 'HOME', $3::jsonb, 1) RETURNING id`,
        [session.tenantId, siteId, JSON.stringify(doc)],
      )
      const pageId = (r.rows[0] as { id: string }).id
      await insertVersion(tx, session, pageId, 1, doc)
      return { pageId, draftVersion: 1 as const }
    })
  } catch (e) {
    if (!(e instanceof AppError) && (e as { code?: string } | null)?.code === '23505') throw new AppError('conflict', editorMsgs(uiLocale).homeExists)
    throw e
  }
}

/** 页面里（含插槽内）未隐藏的询盘入口区块个数；隐藏区块整棵子树都不计入 */
export function countInquiryEntries(page: PageData): number {
  let n = 0
  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      const b = node as { type?: unknown; props?: unknown }
      if (typeof b.type !== 'string' || b.props === null || typeof b.props !== 'object') continue
      const props = b.props as Record<string, unknown>
      if (props.hidden === true) continue
      const def = FULL_BLOCK_REGISTRY.get(b.type)
      if (def?.inquiryEntry) n++
      for (const slot of def?.slots ?? []) walk(props[slot])
    }
  }
  walk((page as { content?: unknown }).content)
  return n
}

const fmt = (tpl: string, vars: Record<string, string>): string => tpl.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
const editorMsgs = (l: EnabledAdminLocale | undefined) => MESSAGES[l ?? 'zh-CN'].editor

/** 页面数据里每个 { $fact } 引用都必须是本租户已确认且未到期的事实；返回缺失 id 对应的问题文本（在调用方的事务里查） */
export async function missingFactIssues(tx: Tx, tenantId: string, page: PageData, ui?: EnabledAdminLocale): Promise<string[]> {
  const ids = [...new Set(scanFactRefs(page).refs.map((r) => r.factId))]
  if (ids.length === 0) return []
  const found = await tx.query<{ id: string }>(`SELECT id FROM fact WHERE tenant_id = $1 AND ${usableFact} AND id = ANY($2::uuid[])`, [tenantId, ids])
  const ok = new Set(found.rows.map((r) => r.id))
  return ids.filter((id) => !ok.has(id)).map((id) => fmt(editorMsgs(ui).factNotConfirmed, { id }))
}

/** How far back a deleted entry can be brought back: this many characters of lists are read at most, for all of one save */
const HISTORY_LIMIT = 4_000_000
/** and no more than this many versions are looked at, since the page stays locked meanwhile */
const HISTORY_VERSIONS = 200

/**
 * Reads one list as the stored versions of this page in this language have it, newest first and one at a time, so that a long
 * history neither comes into memory at once nor stops the process while it is looked at.
 */
async function readEarlierLists(
  tx: Tx,
  where: { tenantId: string; pageId: string; locale: string },
  list: ListPlace,
  take: (list: unknown) => boolean,
  used: { characters: number; versions: number },
): Promise<void> {
  let below = 2_147_483_647
  while (used.characters < HISTORY_LIMIT && used.versions < HISTORY_VERSIONS) {
    used.versions += 1
    const found = await tx.query<{ version: number; list: string | null }>(
      `SELECT version, (jsonb_path_query_first(data->'locales'->$3::text, '$.** ? (@.props.id == $id && @.type == $type).props',
                jsonb_build_object('id', $4::text, 'type', $5::text)) -> $6::text)::text AS list
         FROM page_version WHERE tenant_id = $1 AND page_id = $2 AND version < $7 ORDER BY version DESC LIMIT 1`,
      [where.tenantId, where.pageId, where.locale, list.blockId, list.type, list.propKey, below],
    )
    const row = found.rows[0]
    if (!row) return
    below = row.version
    if (row.list === null) continue
    used.characters += row.list.length
    if (take(JSON.parse(row.list))) return
  }
}

/** The facts stay where they are; a deleted entry may come back with its own, which only then asks the history */
async function assertFactsKept(tx: Tx, where: { tenantId: string; pageId: string; locale: string }, old: PageData, next: PageData): Promise<void> {
  const bindings = bindingsOf(old)
  const earlier = new Map<string, readonly unknown[]>()
  const history = (blockId: string, propKey: string) => earlier.get(JSON.stringify([blockId, propKey])) ?? []
  const used = { characters: 0, versions: 0 }
  for (;;) {
    try {
      assertFactBindingsUnchanged(old, next, bindings, { history })
      return
    } catch (e) {
      const list = restorableListOf(e)
      const key = list ? JSON.stringify([list.blockId, list.propKey]) : ''
      if (!list || earlier.has(key)) throw e
      const { needed, take } = earlierLists(old, next, list)
      await readEarlierLists(tx, where, list, take, used)
      earlier.set(key, needed)
    }
  }
}

const CLEARING_LIMIT = '2s'
const setLimits = (tx: Tx, statement: string, lock: string) =>
  tx.query(`SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)`, [statement, lock])

/** Migration 1450. Housekeeping must not cost the merchant the save it follows, nor keep it waiting. */
async function clearOldPreviews(tx: Tx): Promise<void> {
  const before = (
    await tx.query<{ statement: string; lock: string }>(`SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock`)
  ).rows[0]
  // rolling back to here gives the earlier limits back by itself; after success they are set back
  await tx.query('SAVEPOINT clear_previews')
  try {
    await setLimits(tx, CLEARING_LIMIT, CLEARING_LIMIT)
    await tx.query('SELECT c3_clear_preview_versions()')
    if (before) await setLimits(tx, before.statement, before.lock)
    await tx.query('RELEASE SAVEPOINT clear_previews')
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT clear_previews')
    console.error('[editor] old preview versions could not be cleared:', (e as { code?: string }).code, (e as Error).message)
  }
}

const isVersionConflict = (e: unknown): boolean => {
  const x = e as { code?: string; message?: string } | null
  return x?.code === '23514' && typeof x.message === 'string' && x.message.includes('版本冲突')
}

export async function saveDraft(db: Db, session: PageSession, input: SaveDraftInput | CustomDraftInput): Promise<SaveDraftResult> {
  try {
    return await db.asTenant(ctxOf(session), async (tx): Promise<SaveDraftResult> => {
      const custom = 'customSiteId' in input
      if (custom) await readMemberTenantState(tx)
      await assertMayEditPages(tx, session, input.uiLocale)
      const cur = await tx.query<{ page_type: string; site_id: string; status: string; draft_version: number; draft_data: PageDoc }>(
        `SELECT page_type, site_id, status, draft_version, draft_data FROM page WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [input.pageId, session.tenantId],
      )
      const row = cur.rows[0]
      // Every page the editor opens saves here, except the home page's own path, the kinds built from templates, and the
      // company page, which tests/adm-editor-custom-draft.test.ts keeps out of this path.
      if (!row || (custom ? row.page_type === 'HOME' || !isEditablePageType(row.page_type) : row.page_type !== 'HOME'))
        throw new AppError('not_found', 'page not found')
      row.draft_data = normalizeStoredDocument(row.draft_data)
      const old = row.draft_data?.locales?.[input.locale] ?? null
      let requiredBlockIds: readonly string[]
      if (custom) {
        // 只更新已有草稿；待发布或已发布页需要单独的状态转换。
        if (row.site_id !== input.customSiteId || row.status !== 'DRAFT' || !old || !fromPuckData(old, FULL_BLOCK_REGISTRY).ok) {
          throw new AppError('not_found', 'page not found')
        }
        requiredBlockIds = input.requiredBlockIdsOf(old)
      } else {
        requiredBlockIds = input.requiredBlockIds
      }
      const site = await tx.query<{ locales: string[] }>(
        `SELECT s.locales FROM page p JOIN site s ON s.id = p.site_id AND s.tenant_id = p.tenant_id WHERE p.id = $1 AND p.tenant_id = $2`,
        [input.pageId, session.tenantId],
      )
      if (!(site.rows[0]?.locales ?? []).includes(input.locale)) {
        return { ok: false, issues: [fmt(editorMsgs(input.uiLocale).localeNotEnabled, { locale: input.locale })] }
      }
      if (row.draft_version !== input.baseVersion) return { ok: false, conflict: true, currentVersion: row.draft_version }
      const parsed = fromPuckData(input.data, FULL_BLOCK_REGISTRY, input.uiLocale)
      if (!parsed.ok) return { ok: false, issues: parsed.issues }
      const factIssues = await missingFactIssues(tx, session.tenantId, parsed.page, input.uiLocale)
      if (factIssues.length > 0) return { ok: false, issues: factIssues }
      // Only pictures this save adds: a draft that already names a missing one still saves
      const kept = new Set(namedPictures(row.draft_data))
      const added = namedPictures(parsed.page).filter((id) => !kept.has(id))
      if (await namesDeletedPicture(tx, session.tenantId, added)) return { ok: false, issues: [editorMsgs(input.uiLocale).pictureDeleted] }
      if (old) {
        const issues: string[] = []
        try {
          await assertFactsKept(tx, { tenantId: session.tenantId, pageId: input.pageId, locale: input.locale }, old, parsed.page)
        } catch (e) {
          issues.push(e instanceof AppError ? e.message : String(e))
        }
        try {
          assertRequiredBlocksKept(old, parsed.page, requiredBlockIds)
        } catch (e) {
          issues.push(e instanceof AppError ? e.message : String(e))
        }
        if (countInquiryEntries(old) > 0 && countInquiryEntries(parsed.page) === 0) issues.push(editorMsgs(input.uiLocale).inquiryEntryRequired)
        if (issues.length > 0) return { ok: false, issues }
      } else {
        const existingLocales = Object.values(row.draft_data?.locales ?? {})
        const pageRequiresInquiry = existingLocales.length === 0 || existingLocales.some((p) => countInquiryEntries(p) > 0)
        if (pageRequiresInquiry && countInquiryEntries(parsed.page) === 0) return { ok: false, issues: [editorMsgs(input.uiLocale).inquiryEntryRequired] }
        try {
          assertRequiredBlocksKept(parsed.page, parsed.page, requiredBlockIds)
        } catch (e) {
          return { ok: false, issues: [e instanceof AppError ? e.message : String(e)] }
        }
      }
      const doc: PageDoc = {
        schemaVersion: row.draft_data?.schemaVersion ?? 1,
        locales: { ...(row.draft_data?.locales ?? {}), [input.locale]: parsed.page },
      }
      const next = input.baseVersion + 1
      await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = $2, updated_at = now() WHERE id = $3 AND tenant_id = $4`, [
        JSON.stringify(doc),
        next,
        input.pageId,
        session.tenantId,
      ])
      await insertVersion(tx, session, input.pageId, next, doc, input.forPreview)
      await markTranslationsStale(tx, session.tenantId, input.pageId, input.locale, old, parsed.page)
      await clearOldPreviews(tx)
      return { ok: true, draftVersion: next }
    })
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '55P03') return { ok: false, issues: [editorMsgs(input.uiLocale).pageLocked] }
    if (isVersionConflict(e)) {
      const cur = await db.asTenant(ctxOf(session), (tx) =>
        tx.query<{ draft_version: number }>(`SELECT draft_version FROM page WHERE id = $1 AND tenant_id = $2`, [input.pageId, session.tenantId]),
      )
      return { ok: false, conflict: true, currentVersion: cur.rows[0]?.draft_version ?? input.baseVersion + 1 }
    }
    throw e
  }
}
