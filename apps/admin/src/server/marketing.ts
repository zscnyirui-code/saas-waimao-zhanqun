// ADM-MKT 营销页面的服务端仓库（规格 docs/engineering/adm-mkt-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 帖子的状态机、闸门、授权、令牌、确认人这些硬规则在数据库触发器里（0700、0720、0730、0204、0965），这里不绕开，只把拒绝映射成错误码。
import { ACTION_AUTONOMY, AppError, type AutonomyLevel, accessOf, autonomyAllowed, GRANT_MAX_DAYS, isoDateSchema, type Permission } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, loadMember } from './member'

export const PLATFORMS = ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS'] as const
export type Platform = (typeof PLATFORMS)[number]
export const DEFAULT_WEEKLY: Record<Platform, number> = { FACEBOOK: 3, INSTAGRAM: 3, LINKEDIN: 2, PINTEREST: 5, YOUTUBE: 1, TIKTOK: 3, X: 3, THREADS: 3 }
export const POST_TABS = ['confirm', 'scheduled', 'published', 'blocked', 'failed', 'drafts', 'cancelled'] as const
export type PostTab = (typeof POST_TABS)[number]
export const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION'] as const
export const MEDIA_TYPES = ['SINGLE_IMAGE', 'MULTI_IMAGE', 'SHORT_VIDEO', 'TEXT_ONLY'] as const
export const AUTONOMY_ACTIONS = ['social.post', 'social.post_tiktok'] as const
const OPEN_STATUSES = ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED']
const TAB_STATUS: Record<PostTab, string[]> = {
  confirm: ['GATE_PASSED'],
  scheduled: ['SCHEDULED'],
  published: ['PUBLISHED'],
  blocked: ['BLOCKED'],
  failed: ['FAILED'],
  drafts: ['PLANNED', 'GENERATED'],
  cancelled: ['CANCELLED'],
}
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

// ---------------------------------------------------------------- 权限

const READ_PERMS: Permission[] = ['content_plan.manage', 'social.connect', 'autopilot.grant']

function can(member: CurrentMember, perm: Permission, mode: 'read' | 'write'): boolean {
  const lv = accessOf(member, perm).level
  return mode === 'write' ? lv === 'write' : lv !== 'none'
}

async function readScope(tx: Tx, session: AdminSessionLike): Promise<CurrentMember> {
  const m = await loadMember(tx, session)
  if (!READ_PERMS.some((p) => can(m, p, 'read'))) throw new AppError('forbidden', `role ${m.role} cannot view marketing`)
  return m
}

async function writeScope(tx: Tx, session: AdminSessionLike, perm: Permission): Promise<CurrentMember> {
  const m = await loadMember(tx, session)
  if (!can(m, perm, 'write')) throw new AppError('forbidden', `role ${m.role} lacks ${perm} (write)`)
  return m
}

// ---------------------------------------------------------------- 共用

class P {
  values: unknown[] = []
  add(v: unknown, type: string): string {
    this.values.push(v)
    return `$${this.values.length}::${type}`
  }
}

type Row = Record<string, unknown>
const num = (v: unknown): number => Number(v)
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const toDateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : toDate(v))
const ymd = (d: Date): string => d.toISOString().slice(0, 10)
const dateOnly = (v: unknown): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v.slice(0, 10)
  const d = v as Date
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}
const DAY = 86_400_000

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new AppError('invalid_input', `unknown ${what}`)
  return v as T
}

function text(v: unknown, what: string, min: number, max: number): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a string`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw new AppError('invalid_input', `${what} must be ${min}..${max} characters`)
  return s
}

function isDate(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && isoDateSchema.safeParse(v).success
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23514') {
    if (/violates check constraint/i.test(msg)) throw new AppError('invalid_input', msg)
    throw new AppError('precondition_failed', msg)
  }
  if (code === 'P0001') throw new AppError('precondition_failed', msg)
  if (code === '23503' || code === '22P02' || code === '23502' || code === '22007' || code === '22008') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

async function audit(tx: Tx, session: AdminSessionLike, action: string, targetType: string, targetId: string | null, metadata: Record<string, unknown>) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3::text, $4::text, $5::uuid, $6::jsonb)`,
    [session.tenantId, session.userId, action, targetType, targetId, JSON.stringify(metadata)],
  )
}

/** 当前 UTC 日期所在周的周一 */
export function currentWeekStart(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const dow = (d.getUTCDay() + 6) % 7
  return ymd(new Date(d.getTime() - dow * DAY))
}

// ---------------------------------------------------------------- 1～4. 账号

export interface SocialAccountItem {
  id: string
  platform: Platform
  displayName: string | null
  avatarUrl: string | null
  status: string
  lastError: string | null
  authExpiresAt: Date | null
  expiresInDays: number | null
  tiktokPostMode: string | null
  paused: { at: Date; reason: string } | null
  connectedAt: Date
  verifiedAt: Date | null
  lastCheckedAt: Date | null
  openPosts: number
  publishedPosts: number
}

export async function listSocialAccounts(db: Db, session: AdminSessionLike, opts: { includeDisconnected?: boolean } = {}): Promise<SocialAccountItem[]> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<Row>(
      `SELECT a.id, a.platform, a.display_name, a.avatar_url, a.status, a.last_error, a.auth_expires_at, a.tiktok_post_mode, a.paused_at, a.pause_reason,
              a.connected_at, a.verified_at, a.last_checked_at,
              (SELECT count(*) FROM social_post p WHERE p.tenant_id = a.tenant_id AND p.social_account_id = a.id AND p.status = ANY($2::text[])) AS open_posts,
              (SELECT count(*) FROM social_post p WHERE p.tenant_id = a.tenant_id AND p.social_account_id = a.id AND p.status = 'PUBLISHED') AS published_posts
         FROM social_account a
        WHERE a.tenant_id = $1::uuid AND ($3::boolean OR a.status <> 'DISCONNECTED')
        ORDER BY array_position($4::text[], a.platform), a.connected_at, a.id`,
      [session.tenantId, OPEN_STATUSES, opts.includeDisconnected === true, [...PLATFORMS]],
    )
    const now = Date.now()
    return r.rows.map((x) => {
      const exp = toDateOrNull(x.auth_expires_at)
      return {
        id: x.id as string,
        platform: x.platform as Platform,
        displayName: (x.display_name as string | null) ?? null,
        avatarUrl: (x.avatar_url as string | null) ?? null,
        status: x.status as string,
        lastError: (x.last_error as string | null) ?? null,
        authExpiresAt: exp,
        expiresInDays: exp ? Math.floor((exp.getTime() - now) / DAY) : null,
        tiktokPostMode: (x.tiktok_post_mode as string | null) ?? null,
        paused: x.paused_at ? { at: toDate(x.paused_at), reason: x.pause_reason as string } : null,
        connectedAt: toDate(x.connected_at),
        verifiedAt: toDateOrNull(x.verified_at),
        lastCheckedAt: toDateOrNull(x.last_checked_at),
        openPosts: num(x.open_posts),
        publishedPosts: num(x.published_posts),
      }
    })
  })
}

async function lockAccount(tx: Tx, tenantId: string, id: string): Promise<Row> {
  const r = await tx.query<Row>(
    `SELECT id, platform, status, tiktok_post_mode, paused_at FROM social_account WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
    [tenantId, id],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'social account not found')
  return row
}

export async function setTiktokMode(db: Db, session: AdminSessionLike, accountId: string, mode: unknown): Promise<void> {
  const id = assertUuid(accountId, 'accountId')
  const m = oneOf(mode, ['CONSENT_PREVIEW', 'DRAFT_INBOX'] as const, 'mode')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'social.connect')
    const a = await lockAccount(tx, session.tenantId, id)
    if (a.platform !== 'TIKTOK') throw new AppError('invalid_input', 'only TikTok accounts have a post mode')
    if (a.status === 'DISCONNECTED') throw new AppError('invalid_transition', 'account is disconnected')
    if (a.tiktok_post_mode === m) throw new AppError('invalid_transition', 'mode unchanged')
    await guard(() => tx.query(`UPDATE social_account SET tiktok_post_mode = $3::text WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, id, m]))
    await audit(tx, session, 'social.tiktok_mode', 'social_account', id, { from: a.tiktok_post_mode, to: m })
  })
}

export async function disconnectAccount(db: Db, session: AdminSessionLike, accountId: string): Promise<{ cancelledPosts: number }> {
  const id = assertUuid(accountId, 'accountId')
  return asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'social.connect')
    const a = await lockAccount(tx, session.tenantId, id)
    if (a.status === 'DISCONNECTED') throw new AppError('invalid_transition', 'account already disconnected')
    const open = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM social_post WHERE tenant_id = $1::uuid AND social_account_id = $2::uuid AND status = ANY($3::text[])`,
      [session.tenantId, id, OPEN_STATUSES],
    )
    await guard(() => tx.query(`UPDATE social_account SET status = 'DISCONNECTED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, id]))
    const cancelledPosts = num(open.rows[0]?.n ?? 0)
    await audit(tx, session, 'social.disconnect', 'social_account', id, { platform: a.platform, cancelledPosts })
    return { cancelledPosts }
  })
}

export async function resumeAccount(db: Db, session: AdminSessionLike, accountId: string): Promise<void> {
  const id = assertUuid(accountId, 'accountId')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'social.connect')
    const a = await lockAccount(tx, session.tenantId, id)
    if (a.paused_at === null || a.paused_at === undefined) throw new AppError('invalid_transition', 'account is not paused')
    await guard(() =>
      tx.query(`UPDATE social_account SET paused_at = NULL, pause_reason = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, id]),
    )
    await audit(tx, session, 'social.resume', 'social_account', id, { platform: a.platform })
  })
}

// ---------------------------------------------------------------- 5、6. 计划设定

export interface PlanSettings {
  weeklyFrequency: Partial<Record<Platform, number>>
  defaults: Record<Platform, number>
  focusProductIds: string[]
  avoidTopics: string[]
  blackoutDates: string[]
  initialConfirmCount: 0 | 10
  updatedAt: Date | null
}

export async function getPlanSettings(db: Db, session: AdminSessionLike): Promise<PlanSettings> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<Row>(
      `SELECT weekly_frequency, focus_product_ids, avoid_topics, blackout_dates, initial_confirm_count, updated_at FROM content_plan_setting WHERE tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const x = r.rows[0]
    return {
      weeklyFrequency: (x?.weekly_frequency as Partial<Record<Platform, number>> | undefined) ?? {},
      defaults: { ...DEFAULT_WEEKLY },
      focusProductIds: (x?.focus_product_ids as string[] | undefined) ?? [],
      avoidTopics: (x?.avoid_topics as string[] | undefined) ?? [],
      blackoutDates: ((x?.blackout_dates as unknown[] | undefined) ?? []).map((d) => dateOnly(d) as string),
      initialConfirmCount: (x ? num(x.initial_confirm_count) : 10) as 0 | 10,
      updatedAt: x ? toDate(x.updated_at) : null,
    }
  })
}

export interface PlanSettingsPatch {
  weeklyFrequency?: unknown
  focusProductIds?: unknown
  avoidTopics?: unknown
  blackoutDates?: unknown
  initialConfirmCount?: unknown
}

export async function savePlanSettings(db: Db, session: AdminSessionLike, patch: PlanSettingsPatch): Promise<void> {
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const sets: { col: string; field: string; type: string; value: unknown }[] = []
  if (patch.weeklyFrequency !== undefined) {
    const v = patch.weeklyFrequency
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError('invalid_input', 'weeklyFrequency must be an object')
    const out: Record<string, number> = {}
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
      oneOf(k, PLATFORMS, 'platform')
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 21) throw new AppError('invalid_input', 'weekly frequency must be 0..21')
      out[k] = n
    }
    sets.push({ col: 'weekly_frequency', field: 'weeklyFrequency', type: 'jsonb', value: JSON.stringify(out) })
  }
  let focus: string[] | null = null
  if (patch.focusProductIds !== undefined) {
    if (!Array.isArray(patch.focusProductIds)) throw new AppError('invalid_input', 'focusProductIds must be an array')
    focus = [...new Set(patch.focusProductIds.map((x) => assertUuid(x, 'product id')))]
    if (focus.length > 50) throw new AppError('invalid_input', 'at most 50 focus products')
    sets.push({ col: 'focus_product_ids', field: 'focusProductIds', type: 'uuid[]', value: focus })
  }
  if (patch.avoidTopics !== undefined) {
    if (!Array.isArray(patch.avoidTopics)) throw new AppError('invalid_input', 'avoidTopics must be an array')
    const seen = new Set<string>()
    const out: string[] = []
    for (const t of patch.avoidTopics) {
      const s = text(t, 'topic', 1, 100)
      if (seen.has(s.toLowerCase())) continue
      seen.add(s.toLowerCase())
      out.push(s)
    }
    if (out.length > 100) throw new AppError('invalid_input', 'at most 100 topics')
    sets.push({ col: 'avoid_topics', field: 'avoidTopics', type: 'text[]', value: out })
  }
  if (patch.blackoutDates !== undefined) {
    if (!Array.isArray(patch.blackoutDates)) throw new AppError('invalid_input', 'blackoutDates must be an array')
    for (const d of patch.blackoutDates) if (!isDate(d)) throw new AppError('invalid_input', 'blackout dates must be YYYY-MM-DD')
    const out = [...new Set(patch.blackoutDates as string[])].sort()
    if (out.length > 366) throw new AppError('invalid_input', 'at most 366 dates')
    sets.push({ col: 'blackout_dates', field: 'blackoutDates', type: 'date[]', value: out })
  }
  let confirmCount: number | null = null
  if (patch.initialConfirmCount !== undefined) {
    if (patch.initialConfirmCount !== 0 && patch.initialConfirmCount !== 10) throw new AppError('invalid_input', 'initialConfirmCount must be 0 or 10')
    confirmCount = patch.initialConfirmCount
    sets.push({ col: 'initial_confirm_count', field: 'initialConfirmCount', type: 'int', value: confirmCount })
  }
  if (sets.length === 0) throw new AppError('invalid_input', 'nothing to update')
  await asMember(db, session, async (tx) => {
    const m = await writeScope(tx, session, 'content_plan.manage')
    if (confirmCount !== null && !can(m, 'autopilot.grant', 'write')) throw new AppError('forbidden', 'changing the confirmation count needs autopilot.grant')
    if (focus && focus.length > 0) {
      const c = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM product WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`, [
        session.tenantId,
        focus,
      ])
      if (num(c.rows[0]?.n ?? 0) !== focus.length) throw new AppError('invalid_input', 'unknown product')
    }
    await guard(() => tx.query(`INSERT INTO content_plan_setting (tenant_id) VALUES ($1::uuid) ON CONFLICT (tenant_id) DO NOTHING`, [session.tenantId]))
    const p = new P()
    const assigns = sets.map((s) => `${s.col} = ${p.add(s.value, s.type)}`).join(', ')
    const r = await guard(() =>
      tx.query<{ id: string }>(`UPDATE content_plan_setting SET ${assigns} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} RETURNING id`, p.values),
    )
    await audit(tx, session, 'content_plan.settings', 'content_plan_setting', r.rows[0]?.id ?? null, { fields: sets.map((s) => s.field) })
  })
}

// ---------------------------------------------------------------- 7、8、9. 日历、帖子列表、详情

export interface PostCard {
  id: string
  platform: Platform
  accountName: string | null
  topic: string | null
  status: string
  publishAt: Date
  mediaType: string
  isPromotional: boolean
  productName: string | null
}

const CARD_COLUMNS = `p.id, p.platform, a.display_name AS account_name, p.topic, p.status, p.publish_at, p.media_type, p.is_promotional, pr.name_zh AS product_name`
const POST_FROM = `social_post p
  JOIN social_account a ON a.tenant_id = p.tenant_id AND a.id = p.social_account_id
  LEFT JOIN product pr ON pr.tenant_id = p.tenant_id AND pr.id = p.product_id`

function cardOf(x: Row): PostCard {
  return {
    id: x.id as string,
    platform: x.platform as Platform,
    accountName: (x.account_name as string | null) ?? null,
    topic: (x.topic as string | null) ?? null,
    status: x.status as string,
    publishAt: toDate(x.publish_at),
    mediaType: x.media_type as string,
    isPromotional: x.is_promotional === true,
    productName: (x.product_name as string | null) ?? null,
  }
}

export async function planCalendar(
  db: Db,
  session: AdminSessionLike,
  opts: { weekStart?: string; platform?: string } = {},
): Promise<{
  weekStart: string
  days: { date: string; posts: PostCard[] }[]
  plans: { id: string; weekStart: string; status: string; generatedAt: Date | null; failureReason: string | null }[]
  promotionalShare: number | null
}> {
  let weekStart = currentWeekStart()
  if (opts.weekStart !== undefined && opts.weekStart !== '') {
    if (!isDate(opts.weekStart) || new Date(`${opts.weekStart}T00:00:00Z`).getUTCDay() !== 1) throw new AppError('invalid_input', 'weekStart must be a Monday')
    weekStart = opts.weekStart
  }
  const platform = opts.platform === undefined || opts.platform === '' ? null : oneOf(opts.platform, PLATFORMS, 'platform')
  const start = new Date(`${weekStart}T00:00:00Z`)
  const end = new Date(start.getTime() + 28 * DAY)
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<Row>(
      `SELECT ${CARD_COLUMNS} FROM ${POST_FROM}
        WHERE p.tenant_id = $1::uuid AND p.status <> 'CANCELLED' AND p.publish_at >= $2::timestamptz AND p.publish_at < $3::timestamptz
          AND ($4::text IS NULL OR p.platform = $4::text)
        ORDER BY p.publish_at, p.id`,
      [session.tenantId, start.toISOString(), end.toISOString(), platform],
    )
    const days = Array.from({ length: 28 }, (_, i) => ({ date: ymd(new Date(start.getTime() + i * DAY)), posts: [] as PostCard[] }))
    let promo = 0
    for (const x of r.rows) {
      const c = cardOf(x)
      const idx = Math.floor((c.publishAt.getTime() - start.getTime()) / DAY)
      days[idx]?.posts.push(c)
      if (c.isPromotional) promo++
    }
    const plans = await tx.query<Row>(
      `SELECT id, week_start, status, generated_at, failure_reason FROM content_plan
        WHERE tenant_id = $1::uuid AND week_start <= $3::date AND horizon_end >= $2::date ORDER BY week_start DESC, id LIMIT 8`,
      [session.tenantId, weekStart, ymd(new Date(end.getTime() - DAY))],
    )
    return {
      weekStart,
      days,
      plans: plans.rows.map((x) => ({
        id: x.id as string,
        weekStart: dateOnly(x.week_start) as string,
        status: x.status as string,
        generatedAt: toDateOrNull(x.generated_at),
        failureReason: (x.failure_reason as string | null) ?? null,
      })),
      promotionalShare: r.rows.length === 0 ? null : promo / r.rows.length,
    }
  })
}

export interface GateSummary {
  gate: string
  passed: boolean
  reasonCode: string | null
}

export interface PostItem extends PostCard {
  caption: string | null
  hashtags: string[]
  linkUrl: string | null
  language: string
  contentRevision: number
  aiLabel: boolean
  mediaCount: number
  gates: GateSummary[]
  needsConsent: boolean
  publishedUrl: string | null
  failureReason: string | null
  blockedGate: string | null
  cancelReason: string | null
}

const ITEM_COLUMNS = `${CARD_COLUMNS}, p.caption, p.hashtags, p.link_url, p.language, p.content_revision, p.ai_label,
  (SELECT count(*) FROM social_post_media m WHERE m.tenant_id = p.tenant_id AND m.post_id = p.id) AS media_count,
  (a.platform = 'TIKTOK' AND a.tiktok_post_mode = 'CONSENT_PREVIEW') AS needs_consent,
  p.published_url, p.failure_reason, p.blocked_gate, p.cancel_reason`

const gateOrder = (g: string) => (GATES as readonly string[]).indexOf(g)

/** 每条帖子当前内容版本上最近一轮的闸门结果 */
async function latestGates(tx: Tx, tenantId: string, ids: string[]): Promise<Map<string, GateSummary[]>> {
  const out = new Map<string, GateSummary[]>()
  if (ids.length === 0) return out
  const r = await tx.query<Row>(
    `SELECT g.post_id, g.gate, g.passed, g.reason_code FROM gate_result g
      WHERE g.tenant_id = $1::uuid AND g.post_id = ANY($2::uuid[])
        AND g.run_id = (SELECT g2.run_id FROM gate_result g2 JOIN social_post sp ON sp.tenant_id = g2.tenant_id AND sp.id = g2.post_id
                         WHERE g2.tenant_id = g.tenant_id AND g2.post_id = g.post_id AND g2.post_revision = sp.content_revision
                         ORDER BY g2.evaluated_at DESC, g2.run_id LIMIT 1)`,
    [tenantId, ids],
  )
  for (const x of r.rows) {
    const list = out.get(x.post_id as string) ?? []
    list.push({ gate: x.gate as string, passed: x.passed === true, reasonCode: (x.reason_code as string | null) ?? null })
    out.set(x.post_id as string, list)
  }
  for (const list of out.values()) list.sort((a, b) => gateOrder(a.gate) - gateOrder(b.gate))
  return out
}

function itemOf(x: Row, gates: Map<string, GateSummary[]>): PostItem {
  return {
    ...cardOf(x),
    caption: (x.caption as string | null) ?? null,
    hashtags: (x.hashtags as string[] | null) ?? [],
    linkUrl: (x.link_url as string | null) ?? null,
    language: x.language as string,
    contentRevision: num(x.content_revision),
    aiLabel: x.ai_label === true,
    mediaCount: num(x.media_count),
    gates: gates.get(x.id as string) ?? [],
    needsConsent: x.needs_consent === true,
    publishedUrl: (x.published_url as string | null) ?? null,
    failureReason: (x.failure_reason as string | null) ?? null,
    blockedGate: (x.blocked_gate as string | null) ?? null,
    cancelReason: (x.cancel_reason as string | null) ?? null,
  }
}

export async function listPosts(
  db: Db,
  session: AdminSessionLike,
  opts: { tab?: string; platform?: string; page?: number; pageSize?: number } = {},
): Promise<{ items: PostItem[]; total: number; page: number; pageSize: number; counts: Record<PostTab, number> }> {
  const tab = opts.tab === undefined || opts.tab === '' ? 'confirm' : oneOf(opts.tab, POST_TABS, 'tab')
  const platform = opts.platform === undefined || opts.platform === '' ? null : oneOf(opts.platform, PLATFORMS, 'platform')
  const page = opts.page ?? 1
  const pageSize = opts.pageSize ?? 12
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) throw new AppError('invalid_input', 'pageSize must be 1..50')
  if ((page - 1) * pageSize > 2_147_483_647) throw new AppError('invalid_input', 'page is too large')
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const c = await tx.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM social_post WHERE tenant_id = $1::uuid AND ($2::text IS NULL OR platform = $2::text) GROUP BY status`,
      [session.tenantId, platform],
    )
    const byStatus = new Map(c.rows.map((x) => [x.status, num(x.n)]))
    const counts = Object.fromEntries(POST_TABS.map((t) => [t, TAB_STATUS[t].reduce((s, st) => s + (byStatus.get(st) ?? 0), 0)])) as Record<PostTab, number>
    const order = tab === 'confirm' || tab === 'scheduled' || tab === 'drafts' ? 'p.publish_at, p.id' : 'p.updated_at DESC, p.id'
    const r = await tx.query<Row>(
      `SELECT ${ITEM_COLUMNS} FROM ${POST_FROM}
        WHERE p.tenant_id = $1::uuid AND p.status = ANY($2::text[]) AND ($3::text IS NULL OR p.platform = $3::text)
        ORDER BY ${order} LIMIT $4::int OFFSET $5::int`,
      [session.tenantId, TAB_STATUS[tab], platform, pageSize, (page - 1) * pageSize],
    )
    const gates = await latestGates(
      tx,
      session.tenantId,
      r.rows.map((x) => x.id as string),
    )
    return { items: r.rows.map((x) => itemOf(x, gates)), total: counts[tab], page, pageSize, counts }
  })
}

export interface PostDetail extends PostItem {
  media: { position: number; assetId: string; fileName: string | null; aiGenerated: boolean; fromVideoJob: boolean }[]
  gateRuns: { runId: string; evaluatedAt: Date; gates: GateSummary[] }[]
  attempts: { attemptNo: number; status: string; errorCode: string | null; startedAt: Date; finishedAt: Date | null }[]
  facts: { factId: string; attributeKey: string | null }[]
  grant: { id: string; validUntil: Date; status: string } | null
  generationModel: string | null
  promptVersion: string | null
  replacesPostId: string | null
  replacedById: string | null
  confirmedBy: { id: string; name: string } | null
  confirmedAt: Date | null
  caps: { canEdit: boolean; canConfirm: boolean; canCancel: boolean; canRevise: boolean }
}

export async function getPost(db: Db, session: AdminSessionLike, id: string): Promise<PostDetail | null> {
  const postId = assertUuid(id, 'post id')
  return asMember(db, session, async (tx) => {
    const m = await readScope(tx, session)
    const t = session.tenantId
    const r = await tx.query<Row>(
      `SELECT ${ITEM_COLUMNS}, p.generation_model, p.prompt_version, p.replaces_post_id, p.autopilot_grant_id, p.confirmed_by, p.confirmed_at,
              u.display_name AS confirmed_name,
              (SELECT n.id FROM social_post n WHERE n.tenant_id = p.tenant_id AND n.replaces_post_id = p.id LIMIT 1) AS replaced_by
         FROM ${POST_FROM} LEFT JOIN user_account u ON u.id = p.confirmed_by
        WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid`,
      [t, postId],
    )
    const x = r.rows[0]
    if (!x) return null
    const gates = await latestGates(tx, t, [postId])
    const media = await tx.query<Row>(
      `SELECT m.position, m.asset_id, coalesce(sf.file_name, regexp_replace(s.storage_key, '^.*/', '')) AS file_name, m.ai_generated, m.video_job_id
         FROM social_post_media m
         LEFT JOIN asset s ON s.tenant_id = m.tenant_id AND s.id = m.asset_id
         LEFT JOIN source_file sf ON sf.tenant_id = s.tenant_id AND sf.id = s.source_file_id
        WHERE m.tenant_id = $1::uuid AND m.post_id = $2::uuid ORDER BY m.position`,
      [t, postId],
    )
    const runs = await tx.query<Row>(
      `SELECT run_id, max(evaluated_at) AS at, jsonb_agg(jsonb_build_object('gate', gate, 'passed', passed, 'reasonCode', reason_code)) AS gates
         FROM gate_result WHERE tenant_id = $1::uuid AND post_id = $2::uuid AND post_revision = $3::int
        GROUP BY run_id ORDER BY max(evaluated_at) DESC, run_id LIMIT 5`,
      [t, postId, num(x.content_revision)],
    )
    const attempts = await tx.query<Row>(
      `SELECT attempt_no, status, error_code, started_at, finished_at FROM post_attempt WHERE tenant_id = $1::uuid AND post_id = $2::uuid ORDER BY attempt_no`,
      [t, postId],
    )
    const facts = await tx.query<Row>(
      `SELECT u.fact_id, f.attribute_key FROM fact_usage u LEFT JOIN fact f ON f.tenant_id = u.tenant_id AND f.id = u.fact_id
        WHERE u.tenant_id = $1::uuid AND u.social_post_id = $2::uuid ORDER BY f.attribute_key, u.fact_id LIMIT 50`,
      [t, postId],
    )
    let grant: PostDetail['grant'] = null
    if (x.autopilot_grant_id) {
      const g = await tx.query<Row>(`SELECT id, valid_until, status FROM autopilot_grant WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        t,
        x.autopilot_grant_id,
      ])
      const gr = g.rows[0]
      if (gr) grant = { id: gr.id as string, validUntil: toDate(gr.valid_until), status: effectiveGrantStatus(gr.status as string, toDate(gr.valid_until)) }
    }
    const write = can(m, 'content_plan.manage', 'write')
    const status = x.status as string
    return {
      ...itemOf(x, gates),
      media: media.rows.map((y) => ({
        position: num(y.position),
        assetId: y.asset_id as string,
        fileName: (y.file_name as string | null) ?? null,
        aiGenerated: y.ai_generated === true,
        fromVideoJob: y.video_job_id !== null && y.video_job_id !== undefined,
      })),
      gateRuns: runs.rows.map((y) => ({
        runId: y.run_id as string,
        evaluatedAt: toDate(y.at),
        gates: ((y.gates as GateSummary[]) ?? []).sort((a, b) => gateOrder(a.gate) - gateOrder(b.gate)),
      })),
      attempts: attempts.rows.map((y) => ({
        attemptNo: num(y.attempt_no),
        status: y.status as string,
        errorCode: (y.error_code as string | null) ?? null,
        startedAt: toDate(y.started_at),
        finishedAt: toDateOrNull(y.finished_at),
      })),
      facts: facts.rows.map((y) => ({ factId: y.fact_id as string, attributeKey: (y.attribute_key as string | null) ?? null })),
      grant,
      generationModel: (x.generation_model as string | null) ?? null,
      promptVersion: (x.prompt_version as string | null) ?? null,
      replacesPostId: (x.replaces_post_id as string | null) ?? null,
      replacedById: (x.replaced_by as string | null) ?? null,
      confirmedBy: x.confirmed_by ? { id: x.confirmed_by as string, name: (x.confirmed_name as string | null) ?? '' } : null,
      confirmedAt: toDateOrNull(x.confirmed_at),
      caps: {
        canEdit: write && (status === 'PLANNED' || status === 'GENERATED'),
        canConfirm: write && status === 'GATE_PASSED',
        canCancel: write && OPEN_STATUSES.includes(status),
        canRevise: write && (status === 'GATE_PASSED' || status === 'SCHEDULED'),
      },
    }
  })
}

// ---------------------------------------------------------------- 10～13. 帖子写入

export interface PostPatch {
  caption?: unknown
  hashtags?: unknown
  linkUrl?: unknown
  topic?: unknown
  publishAt?: unknown
  isPromotional?: unknown
}

interface ParsedPatch {
  caption?: string | null
  hashtags?: string[]
  linkUrl?: string | null
  topic?: string | null
  publishAt?: string
  isPromotional?: boolean
}

function parsePatch(patch: PostPatch, allowEmpty = false): ParsedPatch {
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const out: ParsedPatch = {}
  if (patch.caption !== undefined) out.caption = patch.caption === null ? null : text(patch.caption, 'caption', 0, 5000) || null
  if (patch.hashtags !== undefined) {
    if (!Array.isArray(patch.hashtags)) throw new AppError('invalid_input', 'hashtags must be an array')
    const seen = new Set<string>()
    const tags: string[] = []
    for (const h of patch.hashtags) {
      const s = text(typeof h === 'string' ? h.trim().replace(/^#+/, '') : h, 'hashtag', 1, 100)
      if (seen.has(s.toLowerCase())) continue
      seen.add(s.toLowerCase())
      tags.push(s)
    }
    if (tags.length > 30) throw new AppError('invalid_input', 'at most 30 hashtags')
    out.hashtags = tags
  }
  if (patch.linkUrl !== undefined) {
    if (patch.linkUrl === null || patch.linkUrl === '') out.linkUrl = null
    else {
      const u = text(patch.linkUrl, 'linkUrl', 1, 2000)
      if (!/^https:\/\/\S+$/.test(u)) throw new AppError('invalid_input', 'linkUrl must start with https://')
      out.linkUrl = u
    }
  }
  if (patch.topic !== undefined) out.topic = patch.topic === null ? null : text(patch.topic, 'topic', 1, 300)
  if (patch.publishAt !== undefined) {
    if (typeof patch.publishAt !== 'string' || Number.isNaN(Date.parse(patch.publishAt))) throw new AppError('invalid_input', 'publishAt must be an ISO time')
    const d = new Date(patch.publishAt)
    if (d.getTime() <= Date.now()) throw new AppError('invalid_input', 'publishAt must be in the future')
    out.publishAt = d.toISOString()
  }
  if (patch.isPromotional !== undefined) {
    if (typeof patch.isPromotional !== 'boolean') throw new AppError('invalid_input', 'isPromotional must be a boolean')
    out.isPromotional = patch.isPromotional
  }
  if (!allowEmpty && Object.keys(out).length === 0) throw new AppError('invalid_input', 'nothing to update')
  return out
}

const PATCH_COLUMNS: Record<keyof ParsedPatch, [string, string]> = {
  caption: ['caption', 'text'],
  hashtags: ['hashtags', 'text[]'],
  linkUrl: ['link_url', 'text'],
  topic: ['topic', 'text'],
  publishAt: ['publish_at', 'timestamptz'],
  isPromotional: ['is_promotional', 'boolean'],
}

async function lockPost(tx: Tx, tenantId: string, id: string): Promise<Row> {
  const r = await tx.query<Row>(`SELECT * FROM social_post WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [tenantId, id])
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'post not found')
  return row
}

/** 有一条发送中的尝试时不许取消或修改：平台那边可能已经发出，库里改成取消会对不上（预审 C1） */
async function assertNotSending(tx: Tx, tenantId: string, postId: string) {
  const r = await tx.query(`SELECT 1 FROM post_attempt WHERE tenant_id = $1::uuid AND post_id = $2::uuid AND status = 'SENDING' LIMIT 1`, [tenantId, postId])
  if ((r.rowCount ?? 0) > 0) throw new AppError('conflict', 'the post is being published right now; try again later')
}

function checkLink(platform: string, link: string | null | undefined) {
  if (link && (platform === 'X' || platform === 'INSTAGRAM')) throw new AppError('invalid_input', `${platform} posts cannot carry a link`)
}

export async function updatePost(db: Db, session: AdminSessionLike, id: string, patch: PostPatch): Promise<void> {
  const postId = assertUuid(id, 'post id')
  const pp = parsePatch(patch)
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'content_plan.manage')
    const post = await lockPost(tx, session.tenantId, postId)
    if (post.status !== 'PLANNED' && post.status !== 'GENERATED') throw new AppError('invalid_transition', 'only planned or generated posts can be edited')
    checkLink(post.platform as string, pp.linkUrl)
    const p = new P()
    const keys = Object.keys(pp) as (keyof ParsedPatch)[]
    const assigns = keys.map((k) => `${PATCH_COLUMNS[k][0]} = ${p.add(pp[k], PATCH_COLUMNS[k][1])}`).join(', ')
    await guard(() =>
      tx.query(`UPDATE social_post SET ${assigns} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} AND id = ${p.add(postId, 'uuid')}`, p.values),
    )
    await audit(tx, session, 'social_post.update', 'social_post', postId, { fields: keys })
  })
}

export async function confirmPost(db: Db, session: AdminSessionLike, id: string, opts: { consent?: unknown } = {}): Promise<void> {
  const postId = assertUuid(id, 'post id')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'content_plan.manage')
    const post = await lockPost(tx, session.tenantId, postId)
    if (post.status !== 'GATE_PASSED') throw new AppError('invalid_transition', `cannot confirm a ${post.status} post`)
    // FOR SHARE：确认期间账号的发布方式不能被同时改掉（预审 P3）
    const acct = await tx.query<Row>(`SELECT platform, tiktok_post_mode FROM social_account WHERE tenant_id = $1::uuid AND id = $2::uuid FOR SHARE`, [
      session.tenantId,
      post.social_account_id,
    ])
    const needsConsent = acct.rows[0]?.platform === 'TIKTOK' && acct.rows[0]?.tiktok_post_mode === 'CONSENT_PREVIEW'
    if (needsConsent && opts.consent !== true) throw new AppError('invalid_input', 'TikTok posts need explicit consent after preview')
    if (!post.autopilot_grant_id) throw new AppError('precondition_failed', 'the post has no standing authorization yet')
    await guard(() => tx.query(`UPDATE social_post SET status = 'SCHEDULED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, postId]))
    await audit(tx, session, 'social_post.confirm', 'social_post', postId, { platform: post.platform, consent: needsConsent ? true : (opts.consent ?? null) })
  })
}

export async function cancelPost(db: Db, session: AdminSessionLike, id: string): Promise<void> {
  const postId = assertUuid(id, 'post id')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'content_plan.manage')
    const post = await lockPost(tx, session.tenantId, postId)
    if (!OPEN_STATUSES.includes(post.status as string)) throw new AppError('invalid_transition', `cannot cancel a ${post.status} post`)
    await assertNotSending(tx, session.tenantId, postId)
    await guard(() =>
      tx.query(`UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        postId,
      ]),
    )
    await audit(tx, session, 'social_post.cancel', 'social_post', postId, { platform: post.platform, from: post.status })
  })
}

export async function revisePost(db: Db, session: AdminSessionLike, id: string, patch: PostPatch): Promise<string> {
  const postId = assertUuid(id, 'post id')
  const pp = parsePatch(patch ?? {}, true)
  return asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'content_plan.manage')
    const post = await lockPost(tx, session.tenantId, postId)
    if (post.status !== 'GATE_PASSED' && post.status !== 'SCHEDULED') throw new AppError('invalid_transition', `cannot revise a ${post.status} post`)
    const dup = await tx.query(`SELECT 1 FROM social_post WHERE tenant_id = $1::uuid AND replaces_post_id = $2::uuid`, [session.tenantId, postId])
    if ((dup.rowCount ?? 0) > 0) throw new AppError('conflict', 'post already replaced')
    await assertNotSending(tx, session.tenantId, postId)
    // 原发布时间已过去时必须给新的发布时间，免得新帖过闸门后立刻发出（预审 P2）
    if (pp.publishAt === undefined && toDate(post.publish_at).getTime() <= Date.now())
      throw new AppError('invalid_input', 'the original publish time has passed; give a new publishAt')
    checkLink(post.platform as string, pp.linkUrl !== undefined ? pp.linkUrl : (post.link_url as string | null))
    await guard(() =>
      tx.query(`UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'REPLACED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        postId,
      ]),
    )
    const v = <K extends keyof ParsedPatch>(k: K, cur: unknown) => (pp[k] !== undefined ? pp[k] : cur)
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, is_promotional, topic, product_id,
                                  language, target_market, caption, hashtags, link_url, publish_at, ai_label, replaces_post_id, confirmation_required)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::boolean, $8::text, $9::uuid,
                 $10::text, $11::text, $12::text, $13::text[], $14::text, $15::timestamptz, $16::boolean, $17::uuid, $18::boolean) RETURNING id`,
        [
          session.tenantId,
          post.content_plan_id,
          post.social_account_id,
          post.platform,
          post.media_type,
          post.pillar_key,
          v('isPromotional', post.is_promotional),
          v('topic', post.topic),
          post.product_id,
          post.language,
          post.target_market,
          v('caption', post.caption),
          v('hashtags', post.hashtags),
          v('linkUrl', post.link_url),
          v('publishAt', toDate(post.publish_at).toISOString()),
          post.ai_label,
          postId,
          // “要确认”标记随修改带到新帖，编辑不能借修改去掉它（预审 P2）
          post.confirmation_required === true,
        ],
      ),
    )
    const newId = r.rows[0]?.id as string
    await audit(tx, session, 'social_post.revise', 'social_post', newId, { replacedPostId: postId, newPostId: newId, fields: Object.keys(pp) })
    return newId
  })
}

// ---------------------------------------------------------------- 14. 常设授权

function effectiveGrantStatus(status: string, validUntil: Date): string {
  return status === 'ACTIVE' && validUntil.getTime() <= Date.now() ? 'EXPIRED' : status
}

export interface GrantItem {
  id: string
  action: string
  scopeKey: string
  scope: Record<string, unknown>
  limits: Record<string, unknown>
  validFrom: Date
  validUntil: Date
  signedBy: { id: string; name: string }
  signedAt: Date
  status: string
  revokedAt: Date | null
  revokedBy: { id: string; name: string } | null
  revokeReason: string | null
  daysLeft: number | null
  queuedPosts: number
}

export async function listGrants(db: Db, session: AdminSessionLike): Promise<GrantItem[]> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<Row>(
      `SELECT g.*, su.display_name AS signed_name, ru.display_name AS revoked_name,
              (SELECT count(*) FROM social_post p WHERE p.tenant_id = g.tenant_id AND p.autopilot_grant_id = g.id AND p.status IN ('GATE_PASSED','SCHEDULED')) AS queued
         FROM autopilot_grant g
         LEFT JOIN user_account su ON su.id = g.signed_by
         LEFT JOIN user_account ru ON ru.id = g.revoked_by
        WHERE g.tenant_id = $1::uuid
        ORDER BY (g.status = 'ACTIVE' AND g.valid_until > now()) DESC, g.signed_at DESC, g.id`,
      [session.tenantId],
    )
    const now = Date.now()
    return r.rows.map((x) => {
      const until = toDate(x.valid_until)
      const status = effectiveGrantStatus(x.status as string, until)
      return {
        id: x.id as string,
        action: x.action as string,
        scopeKey: x.scope_key as string,
        scope: (x.scope as Record<string, unknown>) ?? {},
        limits: (x.limits as Record<string, unknown>) ?? {},
        validFrom: toDate(x.valid_from),
        validUntil: until,
        signedBy: { id: x.signed_by as string, name: (x.signed_name as string | null) ?? '' },
        signedAt: toDate(x.signed_at),
        status,
        revokedAt: toDateOrNull(x.revoked_at),
        revokedBy: x.revoked_by ? { id: x.revoked_by as string, name: (x.revoked_name as string | null) ?? '' } : null,
        revokeReason: (x.revoke_reason as string | null) ?? null,
        daysLeft: status === 'ACTIVE' ? Math.floor((until.getTime() - now) / DAY) : null,
        queuedPosts: num(x.queued),
      }
    })
  })
}

async function prereqs(tx: Tx, tenantId: string) {
  const t = await tx.query<{ trust_level: string }>(`SELECT trust_level FROM tenant WHERE id = $1::uuid`, [tenantId])
  const trustLevel = t.rows[0]?.trust_level ?? 'T0'
  const v = await tx.query<{ version: string }>(
    `SELECT version FROM legal_document_version WHERE doc_type = 'SOCIAL_AUTOMATION' AND effective_at <= now() ORDER BY effective_at DESC, version DESC LIMIT 1`,
  )
  const termsVersion = v.rows[0]?.version ?? null
  let termsAccepted = false
  if (termsVersion) {
    const a = await tx.query(`SELECT 1 FROM legal_acceptance WHERE tenant_id = $1::uuid AND doc_type = 'SOCIAL_AUTOMATION' AND doc_version = $2::text`, [
      tenantId,
      termsVersion,
    ])
    termsAccepted = (a.rowCount ?? 0) > 0
  }
  return { trustLevel, trustOk: trustLevel !== 'T0', termsVersion, termsAccepted }
}

export async function grantPrereqs(
  db: Db,
  session: AdminSessionLike,
): Promise<{ trustLevel: string; trustOk: boolean; termsVersion: string | null; termsAccepted: boolean }> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    return prereqs(tx, session.tenantId)
  })
}

export async function acceptSocialTerms(db: Db, session: AdminSessionLike): Promise<void> {
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'autopilot.grant')
    const pr = await prereqs(tx, session.tenantId)
    if (!pr.termsVersion) throw new AppError('precondition_failed', 'no effective SOCIAL_AUTOMATION terms')
    if (pr.termsAccepted) throw new AppError('invalid_transition', 'terms already accepted')
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1::uuid, 'SOCIAL_AUTOMATION', $2::text, $3::uuid) RETURNING id`,
        [session.tenantId, pr.termsVersion, session.userId],
      ),
    )
    await audit(tx, session, 'legal.accept', 'legal_acceptance', r.rows[0]?.id ?? null, { docType: 'SOCIAL_AUTOMATION', version: pr.termsVersion })
  })
}

export interface GrantInput {
  platform: unknown
  days: unknown
  weeklyMax?: unknown
  promoShareMax?: unknown
  mediaTypes?: unknown
  languages?: unknown
  allowAiImages?: unknown
}

export async function signGrant(db: Db, session: AdminSessionLike, input: GrantInput): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const platform = oneOf(input.platform, PLATFORMS, 'platform')
  const maxDays = GRANT_MAX_DAYS['social.post']
  if (typeof input.days !== 'number' || !Number.isInteger(input.days) || input.days < 1 || input.days > maxDays)
    throw new AppError('invalid_input', `days must be 1..${maxDays}`)
  const days = input.days
  const limits: Record<string, number> = {}
  if (input.weeklyMax !== undefined && input.weeklyMax !== null) {
    if (typeof input.weeklyMax !== 'number' || !Number.isInteger(input.weeklyMax) || input.weeklyMax < 1 || input.weeklyMax > 21)
      throw new AppError('invalid_input', 'weeklyMax must be 1..21')
    limits.weeklyMax = input.weeklyMax
  }
  if (input.promoShareMax !== undefined && input.promoShareMax !== null) {
    const v = input.promoShareMax
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 0.5 || Math.abs(Math.round(v * 100) - v * 100) > 1e-9)
      throw new AppError('invalid_input', 'promoShareMax must be 0..0.5 with two decimals')
    limits.promoShareMax = v
  }
  const scope: Record<string, unknown> = {}
  if (input.mediaTypes !== undefined && input.mediaTypes !== null) {
    if (!Array.isArray(input.mediaTypes) || input.mediaTypes.length === 0) throw new AppError('invalid_input', 'mediaTypes must be a non-empty array')
    scope.mediaTypes = [...new Set(input.mediaTypes.map((x) => oneOf(x, MEDIA_TYPES, 'media type')))]
  }
  if (input.languages !== undefined && input.languages !== null) {
    if (!Array.isArray(input.languages) || input.languages.length > 15) throw new AppError('invalid_input', 'languages must have at most 15 items')
    for (const l of input.languages) if (typeof l !== 'string' || !LANG_RE.test(l)) throw new AppError('invalid_input', 'invalid language tag')
    scope.languages = [...new Set(input.languages as string[])]
  }
  if (input.allowAiImages !== undefined && typeof input.allowAiImages !== 'boolean') throw new AppError('invalid_input', 'allowAiImages must be a boolean')
  scope.allowAiImages = input.allowAiImages === true
  return asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'autopilot.grant')
    const pr = await prereqs(tx, session.tenantId)
    if (!pr.trustOk) throw new AppError('precondition_failed', 'trust level T0 cannot sign social authorizations')
    if (!pr.termsAccepted) throw new AppError('precondition_failed', 'accept the current SOCIAL_AUTOMATION terms first')
    let id: string
    try {
      // 同一租户同一平台的签署串行化，免得两份重叠的授权同时插进去（预审 P4）
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [`${session.tenantId}:social.post:${platform}`])
      await tx.query('SAVEPOINT sign_grant')
      const r = await tx.query<{ id: string }>(
        `INSERT INTO autopilot_grant (tenant_id, action, scope_key, scope, limits, valid_until, signed_by)
         VALUES ($1::uuid, 'social.post', $2::text, $3::jsonb, $4::jsonb, now() + make_interval(days => $5::int), $6::uuid) RETURNING id`,
        [session.tenantId, platform, JSON.stringify(scope), JSON.stringify(limits), days, session.userId],
      )
      await tx.query('RELEASE SAVEPOINT sign_grant')
      id = r.rows[0]?.id as string
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT sign_grant')
      // 角色已在应用层核对；数据库的 42501 在这里只会是信任等级或条款没满足
      if ((e as { code?: unknown })?.code === '42501') throw new AppError('precondition_failed', e instanceof Error ? e.message : 'prerequisites not met')
      mapDbError(e)
    }
    await audit(tx, session, 'autopilot.grant', 'autopilot_grant', id, { action: 'social.post', platform, days })
    return id
  })
}

export async function revokeGrant(db: Db, session: AdminSessionLike, id: string, reason?: unknown): Promise<{ cancelledPosts: number }> {
  const grantId = assertUuid(id, 'grant id')
  let why: string | null = null
  if (reason !== undefined && reason !== null && reason !== '') why = text(reason, 'reason', 1, 500)
  return asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'autopilot.grant')
    const g = await tx.query<Row>(`SELECT id, status, valid_until, scope_key FROM autopilot_grant WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
      session.tenantId,
      grantId,
    ])
    const row = g.rows[0]
    if (!row) throw new AppError('not_found', 'grant not found')
    if (effectiveGrantStatus(row.status as string, toDate(row.valid_until)) !== 'ACTIVE') throw new AppError('invalid_transition', 'grant is not active')
    await guard(() =>
      tx.query(
        `UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $3::uuid, revoke_reason = $4::text WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, grantId, session.userId, why],
      ),
    )
    // 撤销立即生效（F3-01）：依据它排队的帖子一并取消；正在发送的那条跳过，平台那边可能已经发出（预审 C1）
    const c = await guard(() =>
      tx.query(
        `UPDATE social_post p SET status = 'CANCELLED', cancel_reason = 'GRANT_ENDED'
          WHERE p.tenant_id = $1::uuid AND p.autopilot_grant_id = $2::uuid AND p.status IN ('GATE_PASSED','SCHEDULED')
            AND NOT EXISTS (SELECT 1 FROM post_attempt a WHERE a.tenant_id = p.tenant_id AND a.post_id = p.id AND a.status = 'SENDING')`,
        [session.tenantId, grantId],
      ),
    )
    const cancelledPosts = c.rowCount ?? 0
    const inFlight = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM social_post p WHERE p.tenant_id = $1::uuid AND p.autopilot_grant_id = $2::uuid AND p.status IN ('GATE_PASSED','SCHEDULED')`,
      [session.tenantId, grantId],
    )
    const sendingPosts = num(inFlight.rows[0]?.n ?? 0)
    await audit(tx, session, 'autopilot.revoke', 'autopilot_grant', grantId, {
      platform: row.scope_key,
      reason: why,
      cancelledPosts,
      ...(sendingPosts > 0 ? { sendingPosts } : {}),
    })
    return { cancelledPosts }
  })
}

// ---------------------------------------------------------------- 15. 自主度

export async function getAutonomy(
  db: Db,
  session: AdminSessionLike,
): Promise<{ action: string; level: AutonomyLevel; default: AutonomyLevel; max: AutonomyLevel }[]> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<{ action: string; level: AutonomyLevel }>(
      `SELECT action, level FROM autonomy_setting WHERE tenant_id = $1::uuid AND action = ANY($2::text[])`,
      [session.tenantId, [...AUTONOMY_ACTIONS]],
    )
    const set = new Map(r.rows.map((x) => [x.action, x.level]))
    return AUTONOMY_ACTIONS.map((a) => {
      const def = ACTION_AUTONOMY[a]
      return { action: a, level: set.get(a) ?? def.default, default: def.default, max: def.max }
    })
  })
}

export async function setAutonomy(db: Db, session: AdminSessionLike, action: unknown, level: unknown): Promise<void> {
  const a = oneOf(action, AUTONOMY_ACTIONS, 'action')
  if (typeof level !== 'string' || !autonomyAllowed(a, level as AutonomyLevel)) throw new AppError('invalid_input', 'level not allowed for this action')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'autopilot.grant')
    const cur = await tx.query<{ level: string }>(`SELECT level FROM autonomy_setting WHERE tenant_id = $1::uuid AND action = $2::text FOR UPDATE`, [
      session.tenantId,
      a,
    ])
    const current = cur.rows[0]?.level ?? ACTION_AUTONOMY[a].default
    if (current === level) throw new AppError('invalid_transition', 'level unchanged')
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO autonomy_setting (tenant_id, action, level, updated_by) VALUES ($1::uuid, $2::text, $3::text, $4::uuid)
         ON CONFLICT (tenant_id, action) DO UPDATE SET level = EXCLUDED.level, updated_by = EXCLUDED.updated_by RETURNING id`,
        [session.tenantId, a, level, session.userId],
      ),
    )
    await audit(tx, session, 'autonomy.set', 'autonomy_setting', r.rows[0]?.id ?? null, { action: a, from: current, to: level })
  })
}

// ---------------------------------------------------------------- 16. 一键停止

export async function automationStatus(
  db: Db,
  session: AdminSessionLike,
): Promise<{
  pausedBy: 'PLATFORM' | 'TENANT' | null
  pauses: { id: string; scope: string; pausedAt: Date; pausedBy: { id: string; name: string } | null; reason: string | null }[]
}> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const pb = await tx.query<{ by: string | null }>(`SELECT app_automation_paused_by($1::uuid, 'social.post') AS by`, [session.tenantId])
    const r = await tx.query<Row>(
      `SELECT s.id, s.scope, s.paused_at, s.paused_by, u.display_name, s.reason FROM automation_switch s LEFT JOIN user_account u ON u.id = s.paused_by
        WHERE s.tenant_id = $1::uuid AND s.paused_by_type = 'TENANT' AND s.resumed_at IS NULL ORDER BY s.paused_at DESC, s.id`,
      [session.tenantId],
    )
    return {
      pausedBy: (pb.rows[0]?.by as 'PLATFORM' | 'TENANT' | null) ?? null,
      pauses: r.rows.map((x) => ({
        id: x.id as string,
        scope: x.scope as string,
        pausedAt: toDate(x.paused_at),
        pausedBy: x.paused_by ? { id: x.paused_by as string, name: (x.display_name as string | null) ?? '' } : null,
        reason: (x.reason as string | null) ?? null,
      })),
    }
  })
}

export async function pauseAutomation(db: Db, session: AdminSessionLike, input: { scope: unknown; reason?: unknown }): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const scope = oneOf(input.scope, ['ALL', 'social.post'] as const, 'scope')
  const reason = input.reason === undefined || input.reason === null || input.reason === '' ? null : text(input.reason, 'reason', 1, 500)
  return asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'content_plan.manage')
    const r = await guard(() =>
      tx.query<{ id: string }>(
        `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason) VALUES ($1::uuid, $2::text, 'TENANT', $3::uuid, $4::text) RETURNING id`,
        [session.tenantId, scope, session.userId, reason],
      ),
    )
    const id = r.rows[0]?.id as string
    await audit(tx, session, 'automation.pause', 'automation_switch', id, { scope, reason })
    return id
  })
}

export async function resumeAutomation(db: Db, session: AdminSessionLike, pauseId: string): Promise<void> {
  const id = assertUuid(pauseId, 'pause id')
  await asMember(db, session, async (tx) => {
    await writeScope(tx, session, 'autopilot.grant')
    const r = await tx.query<Row>(`SELECT scope, paused_by_type, resumed_at FROM automation_switch WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
      session.tenantId,
      id,
    ])
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'pause not found')
    if (row.paused_by_type === 'PLATFORM') throw new AppError('forbidden', 'only the platform can resume its own pause')
    if (row.resumed_at !== null && row.resumed_at !== undefined) throw new AppError('invalid_transition', 'already resumed')
    await guard(() =>
      tx.query(`UPDATE automation_switch SET resumed_at = now(), resumed_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        id,
        session.userId,
      ]),
    )
    await audit(tx, session, 'automation.resume', 'automation_switch', id, { scope: row.scope })
  })
}

// ---------------------------------------------------------------- 17. 页面用

export async function marketingCapabilities(
  db: Db,
  session: AdminSessionLike,
): Promise<{ canRead: boolean; canEditPosts: boolean; canManageAccounts: boolean; canGrant: boolean }> {
  return asMember(db, session, async (tx) => {
    const m = await loadMember(tx, session)
    return {
      canRead: READ_PERMS.some((p) => can(m, p, 'read')),
      canEditPosts: can(m, 'content_plan.manage', 'write'),
      canManageAccounts: can(m, 'social.connect', 'write'),
      canGrant: can(m, 'autopilot.grant', 'write'),
    }
  })
}

export async function postsToConfirmCount(db: Db, session: AdminSessionLike): Promise<number> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM social_post WHERE tenant_id = $1::uuid AND status = 'GATE_PASSED'`, [
      session.tenantId,
    ])
    return num(r.rows[0]?.n ?? 0)
  })
}

/** 先按原顺序列出已选的重点产品（最多 50 个，含停产的），再补足 500 个选项，避免保存时丢失已选项。 */
export async function listPlanProducts(db: Db, session: AdminSessionLike): Promise<{ id: string; name: string }[]> {
  return asMember(db, session, async (tx) => {
    await readScope(tx, session)
    const r = await tx.query<{ id: string; name_zh: string }>(
      `SELECT p.id, p.name_zh FROM product p
         LEFT JOIN content_plan_setting s ON s.tenant_id = p.tenant_id
        WHERE p.tenant_id = $1::uuid
        ORDER BY array_position(s.focus_product_ids, p.id) NULLS LAST, (p.status = 'DISCONTINUED'), p.name_zh, p.id
        LIMIT 500`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({ id: x.id, name: x.name_zh }))
  })
}
