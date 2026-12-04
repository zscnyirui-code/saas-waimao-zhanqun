// ADM-MKT 验收（规格 docs/engineering/adm-mkt-spec.md 第 A 节 0～17 与“测试约束”）：商户后台营销页面的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。账号、连接、计划、帖子、闸门结果、发布尝试、授权、平台暂停在产品里由工作流写，
// 这里用库所有者连接（t.admin）切到 app_platform 按真实流转直接写：
//   social_account 先 PENDING 再 ACTIVE；content_plan 先 GENERATING 再 READY；
//   social_post PLANNED → GENERATED（文案、模型、提示词版本）→ 当前版本上写一轮七道闸门 → GATE_PASSED → SCHEDULED（带授权）→
//   发布尝试成功 → PUBLISHED。只有把租户升到 T1 时，才由库所有者在事务内临时 DISABLE TRIGGER USER（企业验证流程不在本任务）。
// legal_document_version 是平台表、全库共用：第一个 describe 在还没有任何 SOCIAL_AUTOMATION 版本时跑“没有生效版本”，
// 之后才插入当前版本；最后一个 describe 再插入新版本（会影响所有租户，所以放在最后）。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；非成员、已停用成员：forbidden。
// - 别的租户的、不存在的账号、帖子、授权、暂停：写操作抛 not_found；getPost 返回 null。
//   resumeAutomation 对别的租户的暂停：not_found 或 invalid_transition 都接受（规格写“否则 invalid_transition”），但库里不能变。
// - marketingCapabilities 对业务、财务、只读：返回四个 false，或抛 forbidden，两者都接受；非成员一律 forbidden。
// - postsToConfirmCount 等于 GATE_PASSED 帖子数（与 listPosts 的 confirm 标签一致）。
// - 时间字段允许是 ISO 字符串或 Date，一律 new Date(x) 比较；bigint/numeric 允许以字符串返回，用 Number() 比较。
// - avoidTopics、hashtags 的“按小写去重”：只断言去重后按小写比较的结果（保留第一次出现的顺序）；hashtags 去掉开头的 #。
// - listPosts 的 pageSize 超过 50：抛 invalid_input，或按 50 截断，两者都接受。
// - getPost 的 gateRuns 形状没写死：只断言最多 5 轮、最近的在前（用最近一轮独有的原因代码判断），最旧的一轮不出现。
// - getPost 的 attempts 按 attemptNo 排序后比较（顺序不断言）；media 按 position 排序后比较。
// - planCalendar 的 plans 至少含起始周那一份计划。
// - signGrant 没给的可选项：limits 不写键（{}），scope.allowAiImages 为 false；scope 里其余键没给时是否出现不断言。
// - revokeGrant：存的是 ACTIVE 但已过 valid_until 的授权（列表里显示 EXPIRED）不算“生效中”，invalid_transition。
// - 审计：tenant_id 为本租户、actor_id 为本人；账号、帖子、授权、暂停相关的按 target_id 查；
//   content_plan.settings、legal.accept、autonomy.set 按租户与 action 查。metadata 用 JSON 文本或对象断言含有的键值。
// - 重放：同一断开、同一确认、同一取消、同一修改、同一撤销、同一恢复重放第二次被拒，库里只生效一次、审计只一条。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acceptSocialTerms,
  automationStatus,
  cancelPost,
  confirmPost,
  disconnectAccount,
  getAutonomy,
  getPlanSettings,
  getPost,
  grantPrereqs,
  listGrants,
  listPosts,
  listSocialAccounts,
  marketingCapabilities,
  PLATFORMS,
  pauseAutomation,
  planCalendar,
  postsToConfirmCount,
  resumeAccount,
  resumeAutomation,
  revisePost,
  revokeGrant,
  savePlanSettings,
  setAutonomy,
  setTiktokMode,
  signGrant,
  updatePost,
} from '../src/server/marketing.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Platform = 'FACEBOOK' | 'INSTAGRAM' | 'LINKEDIN' | 'PINTEREST' | 'YOUTUBE' | 'TIKTOK' | 'X' | 'THREADS'
type PostStatus = 'PLANNED' | 'GENERATED' | 'GATE_PASSED' | 'SCHEDULED' | 'PUBLISHED' | 'CANCELLED' | 'BLOCKED' | 'FAILED'

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const PLATS: Platform[] = ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS']
const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']
const DEFAULT_FREQ = { FACEBOOK: 3, INSTAGRAM: 3, LINKEDIN: 2, PINTEREST: 5, YOUTUBE: 1, TIKTOK: 3, X: 3, THREADS: 3 }
const TERMS_V1 = 'mkt-2026.12'
const TERMS_V2 = 'mkt-2027.01'
const DAY = 86_400_000

const tag = () => randomBytes(4).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString()
const ms = (v: unknown) => new Date(v as string).getTime()
/** 某天所在周的周一（UTC），YYYY-MM-DD */
function mondayOf(d: Date): string {
  const diff = (d.getUTCDay() + 6) % 7
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff)).toISOString().slice(0, 10)
}
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const ymdOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(v as string).toISOString().slice(0, 10))

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}
const one = async (sql: string, params: unknown[] = []) => (await asPlat((q) => q(sql, params)))[0]
const rows = (sql: string, params: unknown[] = []) => asPlat((q) => q(sql, params))

/** 临时关掉若干表的用户触发器，以 app_platform 直接写 */
async function forced<T>(tables: string[], fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`)
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    await tx.query('RESET ROLE')
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`)
  })
  return out as T
}

let termsReady = false
async function ensureTerms(): Promise<void> {
  if (termsReady) return
  await asPlat((q) =>
    q(
      `INSERT INTO legal_document_version (doc_type, version, effective_at) VALUES ('SOCIAL_AUTOMATION', $1, now() - interval '1 day')
       ON CONFLICT DO NOTHING`,
      [TERMS_V1],
    ),
  )
  termsReady = true
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
  conn?: string
  directConn?: string
  plans: Map<string, string>
}

/** 新租户；默认升到 T1 并接受当前版本的 SOCIAL_AUTOMATION（这样平台和成员都能签社媒授权） */
async function seedOrg(o: { trust?: 'T0' | 'T1'; terms?: boolean } = {}): Promise<Org> {
  const trust = o.trust ?? 'T1'
  const terms = o.terms ?? true
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0')`,
      [tenantId, `mk-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  if (trust === 'T1') {
    await forced(['tenant'], (q) => q(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1`, [tenantId]))
  }
  if (terms) {
    await ensureTerms()
    await asPlat((q) =>
      q(`INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1, 'SOCIAL_AUTOMATION', $2, $3)`, [tenantId, TERMS_V1, ownerId]),
    )
  }
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId }, plans: new Map() }
}

async function addMember(org: Org, role: Role, opts: { suspended?: boolean; name?: string } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [
      userId,
      `${role.toLowerCase()}-${tg}@example.com`,
      opts.name ?? `成员-${tg}`,
    ])
    const r = opts.suspended
      ? await q(`INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, $3, 'SUSPENDED', now()) RETURNING id`, [
          org.tenantId,
          userId,
          role,
        ])
      : await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
}

async function seedProduct(org: Org, name?: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, model_no, slug) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      org.tenantId,
      name ?? `面板灯${tag()}`,
      `M-${tag()}`,
      `p-${tag()}-${tag()}`,
    ]),
  )
  return id
}

async function seedAsset(org: Org): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
       VALUES ($1, $2, 'IMAGE', 'UPLOADED', $3, 'image/jpeg', 1000, $4, 1200, 800)`,
      [id, org.tenantId, `t/${org.tenantId}/${id}.jpg`, randomBytes(32).toString('hex')],
    ),
  )
  return id
}

async function seedFact(org: Org): Promise<{ id: string; key: string }> {
  const id = randomUUID()
  const key = `mk_${tag()}`
  await forced(['fact'], (q) =>
    q(
      `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, status, risk_level)
       VALUES ($1, $2, 'COMPANY', NULL, $3, $4::jsonb, 'OWNER_INPUT', 'DRAFT', 'MEDIUM')`,
      [id, org.tenantId, key, JSON.stringify({ t: 'text', text: `v-${tag()}` })],
    ),
  )
  return { id, key }
}

async function connectionOf(org: Org, provider: 'BUNDLE_SOCIAL' | 'DIRECT' = 'BUNDLE_SOCIAL'): Promise<string> {
  if (provider === 'BUNDLE_SOCIAL' && org.conn) return org.conn
  if (provider === 'DIRECT' && org.directConn) return org.directConn
  const r = await one(`INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ($1, $2, $3) RETURNING id`, [
    org.tenantId,
    provider,
    provider === 'BUNDLE_SOCIAL' ? `team-${tag()}` : null,
  ])
  const id = r!.id as string
  if (provider === 'BUNDLE_SOCIAL') org.conn = id
  else org.directConn = id
  return id
}

interface Acc {
  id: string
  platform: Platform
  name: string
  tokenHex?: string
}
interface AccSeed {
  name?: string
  status?: 'PENDING' | 'ACTIVE' | 'RESTRICTED' | 'DISCONNECTED'
  tiktokMode?: 'CONSENT_PREVIEW' | 'DRAFT_INBOX'
  paused?: 'CONSECUTIVE_FAILURES' | 'PLATFORM_WARNING' | 'REPORTED_OR_HIDDEN'
  authExpiresAt?: string | null
  direct?: boolean
  avatar?: string
}
async function seedAccount(org: Org, platform: Platform, o: AccSeed = {}): Promise<Acc> {
  const id = randomUUID()
  const name = o.name ?? `${platform.toLowerCase()}-page-${tag()}`
  const provider = o.direct ? 'DIRECT' : 'BUNDLE_SOCIAL'
  const conn = await connectionOf(org, provider)
  const tokenHex = o.direct ? `deadbeef${randomBytes(12).toString('hex')}` : undefined
  await asPlat(async (q) => {
    await q(
      `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, display_name, avatar_url,
                                   tiktok_post_mode, auth_expires_at, access_token_enc, refresh_token_enc, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, decode($11, 'hex'), decode($11, 'hex'), $12)`,
      [
        id,
        org.tenantId,
        conn,
        provider,
        platform,
        `ext-${tag()}-${tag()}`,
        name,
        o.avatar ?? null,
        platform === 'TIKTOK' ? (o.tiktokMode ?? 'CONSENT_PREVIEW') : null,
        o.authExpiresAt ?? null,
        tokenHex ?? null,
        org.ownerId,
      ],
    )
    const status = o.status ?? 'ACTIVE'
    if (status !== 'PENDING') await q(`UPDATE social_account SET status = 'ACTIVE' WHERE id = $1`, [id])
    if (o.paused) await q(`UPDATE social_account SET paused_at = now(), pause_reason = $2 WHERE id = $1`, [id, o.paused])
    if (status === 'RESTRICTED') await q(`UPDATE social_account SET status = 'RESTRICTED', last_error = 'ig_not_professional' WHERE id = $1`, [id])
    if (status === 'DISCONNECTED') await q(`UPDATE social_account SET status = 'DISCONNECTED' WHERE id = $1`, [id])
  })
  return { id, platform, name, tokenHex }
}

async function planOf(org: Org, weekStart: string, status: 'READY' | 'GENERATING' | 'FAILED' = 'READY'): Promise<string> {
  const have = org.plans.get(weekStart)
  if (have) return have
  const id = randomUUID()
  await asPlat(async (q) => {
    await q(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, $3::date)`, [id, org.tenantId, weekStart])
    if (status === 'READY') await q(`UPDATE content_plan SET status = 'READY' WHERE id = $1`, [id])
    if (status === 'FAILED') await q(`UPDATE content_plan SET status = 'FAILED', failure_reason = 'model_timeout' WHERE id = $1`, [id])
  })
  org.plans.set(weekStart, id)
  return id
}

interface GrantSeed {
  expired?: boolean
  storedExpired?: boolean
  revoked?: boolean
  signedAgoDays?: number
  validDays?: number
  validHoursExtra?: number
  action?: string
}
async function seedGrant(org: Org, platform: Platform, o: GrantSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat(async (q) => {
    const from = o.expired || o.storedExpired ? `now() - interval '30 days'` : 'now()'
    const until =
      o.expired || o.storedExpired ? `now() - interval '1 day'` : `now() + make_interval(days => ${o.validDays ?? 90}, hours => ${o.validHoursExtra ?? 0})`
    await q(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, scope, limits, valid_from, valid_until, signed_by, signed_at)
       VALUES ($1, $2, $3, $4, '{"allowAiImages":false}'::jsonb, '{}'::jsonb, ${from}, ${until}, $5,
               now() - make_interval(days => $6::int))`,
      [id, org.tenantId, o.action ?? 'social.post', platform, org.ownerId, o.signedAgoDays ?? 0],
    )
    if (o.storedExpired) await q(`UPDATE autopilot_grant SET status = 'EXPIRED' WHERE id = $1`, [id])
    if (o.revoked)
      await q(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoke_reason = '换供应商' WHERE id = $1`, [id, org.ownerId])
  })
  return id
}

interface PostSeed {
  status?: PostStatus
  week?: string
  publishAt?: string
  topic?: string | null
  promo?: boolean
  productId?: string | null
  caption?: string
  hashtags?: string[]
  linkUrl?: string | null
  language?: string
  mediaType?: 'SINGLE_IMAGE' | 'MULTI_IMAGE' | 'SHORT_VIDEO' | 'TEXT_ONLY'
  mediaAssets?: string[]
  grantId?: string | null
  cancelReason?: string
  aiLabel?: boolean
  pillar?: string | null
  market?: string | null
}

async function insertRun(q: Q, tenantId: string, postId: string, fail?: { gate: string; reason: string }): Promise<string> {
  const runId = randomUUID()
  const rev = (await q(`SELECT content_revision FROM social_post WHERE id = $1`, [postId]))[0]!.content_revision as number
  for (const g of GATES) {
    const failed = fail?.gate === g
    await q(
      `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'rules@2026.12.1')`,
      [tenantId, postId, rev, runId, g, !failed, failed ? fail!.reason : null],
    )
  }
  return runId
}

const ORDER: PostStatus[] = ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED', 'PUBLISHED']
async function seedPost(org: Org, acc: Acc, o: PostSeed = {}): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'GATE_PASSED'
  const week = o.week ?? mondayOf(new Date())
  const plan = await planOf(org, week)
  const reach = (s: PostStatus) => ORDER.indexOf(status) >= ORDER.indexOf(s)
  await asPlat(async (q) => {
    await q(
      `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, is_promotional, topic,
                                product_id, language, target_market, hashtags, link_url, publish_at, ai_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::text[], $14, $15::timestamptz, $16)`,
      [
        id,
        org.tenantId,
        plan,
        acc.id,
        acc.platform,
        o.mediaType ?? (o.mediaAssets?.length ? (o.mediaAssets.length > 1 ? 'MULTI_IMAGE' : 'SINGLE_IMAGE') : 'TEXT_ONLY'),
        o.pillar === undefined ? 'factory_tour' : o.pillar,
        o.promo ?? false,
        o.topic === undefined ? `主题-${tag()}` : o.topic,
        o.productId ?? null,
        o.language ?? 'en',
        o.market === undefined ? 'US' : o.market,
        o.hashtags ?? ['led'],
        o.linkUrl ?? null,
        o.publishAt ?? iso(3 * DAY),
        o.aiLabel ?? false,
      ],
    )
    for (const [i, a] of (o.mediaAssets ?? []).entries()) {
      await q(`INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES ($1, $2, $3, $4)`, [org.tenantId, id, i + 1, a])
    }
    if (status === 'CANCELLED') {
      await q(`UPDATE social_post SET status = 'CANCELLED', cancel_reason = $2 WHERE id = $1`, [id, o.cancelReason ?? 'MERCHANT'])
      return
    }
    if (status === 'FAILED') {
      await q(`UPDATE social_post SET status = 'FAILED', failure_reason = 'provider_error' WHERE id = $1`, [id])
      return
    }
    if (status !== 'PLANNED') {
      await q(
        `UPDATE social_post SET status = 'GENERATED', caption = $2, generation_model = 'caption-model-1', prompt_version = 'social.caption@3'
         WHERE id = $1`,
        [id, o.caption ?? `Caption ${tag()}`],
      )
    }
    if (status === 'BLOCKED') {
      await insertRun(q, org.tenantId, id, { gate: 'FACT', reason: 'unconfirmed_fact' })
      await q(`UPDATE social_post SET status = 'BLOCKED', blocked_gate = 'FACT' WHERE id = $1`, [id])
      return
    }
    if (reach('GATE_PASSED')) {
      await insertRun(q, org.tenantId, id)
      await q(`UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = $2 WHERE id = $1`, [id, o.grantId ?? null])
    }
    if (reach('SCHEDULED')) await q(`UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [id])
    if (reach('PUBLISHED')) {
      await q(`INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, 1, 'BUNDLE_SOCIAL')`, [org.tenantId, id])
      await q(`UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = $2, platform_post_url = $3 WHERE post_id = $1 AND attempt_no = 1`, [
        id,
        `x-${tag()}`,
        `https://social.example.com/p/${id}`,
      ])
      await q(`UPDATE social_post SET status = 'PUBLISHED' WHERE id = $1`, [id])
    }
  })
  return id
}

const postRow = (id: string) => one(`SELECT * FROM social_post WHERE id = $1`, [id])
const accRow = (id: string) => one(`SELECT *, encode(access_token_enc, 'hex') AS at_hex FROM social_account WHERE id = $1`, [id])
const grantRow = (id: string) => one(`SELECT * FROM autopilot_grant WHERE id = $1`, [id])
const switchRow = (id: string) => one(`SELECT * FROM automation_switch WHERE id = $1`, [id])
const auditOf = (targetId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE target_id = $1 AND action = $2 ORDER BY created_at`, [targetId, action])
const auditsIn = (tenantId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [tenantId, action])
const meta = (a: Record<string, unknown>): Any => (typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata)

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string | readonly string[]): Promise<AppError> {
  const err = await caught(p)
  const codes = typeof code === 'string' ? [code] : code
  expect(err, `应当抛出 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes).toContain((err as AppError).code)
  return err as AppError
}
const sess = (m: Member | Session): Session => ({ tenantId: m.tenantId, userId: m.userId })
/** 返回值里不能出现任何令牌列、令牌值 */
function expectNoTokens(v: unknown, tokenHexes: string[] = []): void {
  const s = JSON.stringify(v)
  expect(s).not.toMatch(/access_?token|refresh_?token|token_?enc/i)
  for (const h of tokenHexes) {
    expect(s.toLowerCase()).not.toContain(h.toLowerCase())
    expect(s).not.toContain(Buffer.from(h, 'hex').toString('base64'))
  }
}

// ---------------------------------------------------------------- 14a. 条款：还没有任何生效版本（必须最先跑）

describe('14 条款：没有生效的 SOCIAL_AUTOMATION 版本', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg({ terms: false })
  })

  it('grantPrereqs：termsVersion 为 null、termsAccepted 为 false；T1 的 trustOk 为 true', async () => {
    const p: Any = await grantPrereqs(t.db, sess(org.owner))
    expect(p.trustLevel).toBe('T1')
    expect(p.trustOk).toBe(true)
    expect(p.termsVersion).toBeNull()
    expect(p.termsAccepted).toBe(false)
  })

  it('acceptSocialTerms：没有生效版本 precondition_failed，什么都不写', async () => {
    await expectAppError(acceptSocialTerms(t.db, sess(org.owner)), 'precondition_failed')
    const n = await one(`SELECT count(*)::int AS n FROM legal_acceptance WHERE tenant_id = $1`, [org.tenantId])
    expect(n!.n).toBe(0)
    expect(await auditsIn(org.tenantId, 'legal.accept')).toHaveLength(0)
  })

  it('signGrant：没有条款版本时数据库 42501 拒绝，映射为 precondition_failed', async () => {
    await expectAppError(signGrant(t.db, sess(org.owner), { platform: 'FACEBOOK', days: 30, allowAiImages: false }), 'precondition_failed')
    const n = await one(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1`, [org.tenantId])
    expect(n!.n).toBe(0)
  })
})

// ---------------------------------------------------------------- 常量

describe('PLATFORMS', () => {
  it('正好是八个平台，按规格顺序', () => {
    expect([...PLATFORMS]).toEqual(PLATS)
  })
})

// ---------------------------------------------------------------- 0. 权限

describe('0 权限', () => {
  let org: Org
  let other: Org
  const m: Record<string, Member> = {}
  let suspended: Member
  let lone: string
  let fb: Acc
  let tk: Acc
  let pausedAcc: Acc
  let grant: string
  let planned: string
  let gp: string
  let gp2: string
  let gp3: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    for (const r of ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as Role[]) m[r] = await addMember(org, r)
    m.OWNER = org.owner
    suspended = await addMember(org, 'EDITOR', { suspended: true })
    lone = await addLoneUser()
    fb = await seedAccount(org, 'FACEBOOK')
    tk = await seedAccount(org, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW' })
    pausedAcc = await seedAccount(org, 'LINKEDIN', { paused: 'CONSECUTIVE_FAILURES' })
    grant = await seedGrant(org, 'FACEBOOK')
    planned = await seedPost(org, fb, { status: 'PLANNED' })
    gp = await seedPost(org, fb, { grantId: grant })
    gp2 = await seedPost(org, fb, { grantId: grant })
    gp3 = await seedPost(org, fb, { grantId: grant })
  })

  const readers: [string, (s: Session) => Promise<unknown>][] = [
    ['listSocialAccounts', (s) => listSocialAccounts(t.db, s, {})],
    ['getPlanSettings', (s) => getPlanSettings(t.db, s)],
    ['planCalendar', (s) => planCalendar(t.db, s, {})],
    ['listPosts', (s) => listPosts(t.db, s, {})],
    ['listGrants', (s) => listGrants(t.db, s)],
    ['grantPrereqs', (s) => grantPrereqs(t.db, s)],
    ['getAutonomy', (s) => getAutonomy(t.db, s)],
    ['automationStatus', (s) => automationStatus(t.db, s)],
    ['postsToConfirmCount', (s) => postsToConfirmCount(t.db, s)],
  ]

  it('所有者、管理员、编辑能读全部营销页面', async () => {
    for (const r of ['OWNER', 'ADMIN', 'EDITOR']) {
      for (const [name, fn] of readers) {
        const err = await caught(fn(sess(m[r]!)))
        expect(err, `${r} 读 ${name}`).toBeNull()
      }
      expect(((await getPost(t.db, sess(m[r]!), gp)) as Any)?.id).toBe(gp)
    }
  })

  it('业务、财务、只读：每个读都是 forbidden', async () => {
    for (const r of ['SALES', 'FINANCE', 'VIEWER']) {
      for (const [name, fn] of readers) {
        const err = await caught(fn(sess(m[r]!)))
        expect(err, `${r} 读 ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${r} 读 ${name}`).toBe('forbidden')
      }
      await expectAppError(getPost(t.db, sess(m[r]!), gp), 'forbidden')
    }
  })

  it('非成员、已停用成员、用别的租户号冒充：forbidden', async () => {
    for (const s of [{ tenantId: org.tenantId, userId: lone }, sess(suspended), { tenantId: org.tenantId, userId: other.ownerId }]) {
      await expectAppError(listPosts(t.db, s, {}), 'forbidden')
      await expectAppError(listSocialAccounts(t.db, s, {}), 'forbidden')
      await expectAppError(marketingCapabilities(t.db, s), 'forbidden')
      await expectAppError(cancelPost(t.db, s, planned), 'forbidden')
      await expectAppError(pauseAutomation(t.db, s, { scope: 'ALL' }), 'forbidden')
    }
    expect((await postRow(planned))!.status).toBe('PLANNED')
  })

  it('marketingCapabilities 按角色给出', async () => {
    const full = { canRead: true, canEditPosts: true, canManageAccounts: true, canGrant: true }
    expect(await marketingCapabilities(t.db, sess(m.OWNER!))).toMatchObject(full)
    expect(await marketingCapabilities(t.db, sess(m.ADMIN!))).toMatchObject(full)
    expect(await marketingCapabilities(t.db, sess(m.EDITOR!))).toMatchObject({ canRead: true, canEditPosts: true, canManageAccounts: false, canGrant: false })
    for (const r of ['SALES', 'FINANCE', 'VIEWER']) {
      const err = await caught(marketingCapabilities(t.db, sess(m[r]!)))
      if (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('forbidden')
      } else {
        expect(await marketingCapabilities(t.db, sess(m[r]!))).toMatchObject({
          canRead: false,
          canEditPosts: false,
          canManageAccounts: false,
          canGrant: false,
        })
      }
    }
  })

  it('编辑：账号的写（TikTok 方式、断开、解除暂停）forbidden，库里不变', async () => {
    const s = sess(m.EDITOR!)
    await expectAppError(setTiktokMode(t.db, s, tk.id, 'DRAFT_INBOX'), 'forbidden')
    await expectAppError(disconnectAccount(t.db, s, fb.id), 'forbidden')
    await expectAppError(resumeAccount(t.db, s, pausedAcc.id), 'forbidden')
    expect((await accRow(tk.id))!.tiktok_post_mode).toBe('CONSENT_PREVIEW')
    expect((await accRow(fb.id))!.status).toBe('ACTIVE')
    expect((await accRow(pausedAcc.id))!.paused_at).not.toBeNull()
  })

  it('编辑：签、撤授权，接受条款，改自主度，改 initialConfirmCount，恢复自动化 forbidden', async () => {
    const s = sess(m.EDITOR!)
    await expectAppError(signGrant(t.db, s, { platform: 'LINKEDIN', days: 30, allowAiImages: false }), 'forbidden')
    await expectAppError(revokeGrant(t.db, s, grant), 'forbidden')
    await expectAppError(acceptSocialTerms(t.db, s), 'forbidden')
    await expectAppError(setAutonomy(t.db, s, 'social.post', 'L1'), 'forbidden')
    await expectAppError(savePlanSettings(t.db, s, { initialConfirmCount: 0 }), 'forbidden')
    await expectAppError(savePlanSettings(t.db, s, { initialConfirmCount: 0, avoidTopics: ['price'] }), 'forbidden')
    expect((await grantRow(grant))!.status).toBe('ACTIVE')
    const n = await one(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1 AND scope_key = 'LINKEDIN'`, [org.tenantId])
    expect(n!.n).toBe(0)
    const st = await one(`SELECT count(*)::int AS n FROM content_plan_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(st!.n).toBe(0)
    const au = await one(`SELECT count(*)::int AS n FROM autonomy_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(au!.n).toBe(0)
  })

  it('编辑：能改帖子、取消、确认排期、修改另建、存设定（不含前 N 条）、暂停自动化；但不能恢复', async () => {
    const s = sess(m.EDITOR!)
    await updatePost(t.db, s, planned, { caption: '编辑改的文案' })
    expect((await postRow(planned))!.caption).toBe('编辑改的文案')
    await confirmPost(t.db, s, gp, {})
    expect((await postRow(gp))!.status).toBe('SCHEDULED')
    expect((await postRow(gp))!.confirmed_by).toBe(m.EDITOR!.userId)
    const nid = await revisePost(t.db, s, gp2, { caption: '编辑修改后的文案' })
    expect(nid).toMatch(UUID_RE)
    await cancelPost(t.db, s, gp3)
    expect((await postRow(gp3))!.status).toBe('CANCELLED')
    await savePlanSettings(t.db, s, { avoidTopics: ['price war'] })
    const pid = (await pauseAutomation(t.db, s, { scope: 'ALL', reason: '编辑按的' })) as string
    expect(pid).toMatch(UUID_RE)
    await expectAppError(resumeAutomation(t.db, s, pid), 'forbidden')
    expect((await switchRow(pid))!.resumed_at).toBeNull()
    await resumeAutomation(t.db, sess(m.ADMIN!), pid)
    expect((await switchRow(pid))!.resumed_at).not.toBeNull()
  })

  it('业务、财务、只读：每个写都是 forbidden，库里不变', async () => {
    const victim = await seedPost(org, fb, { status: 'PLANNED' })
    const gpv = await seedPost(org, fb, { grantId: grant })
    for (const r of ['SALES', 'FINANCE', 'VIEWER']) {
      const s = sess(m[r]!)
      const calls: [string, () => Promise<unknown>][] = [
        ['setTiktokMode', () => setTiktokMode(t.db, s, tk.id, 'DRAFT_INBOX')],
        ['disconnectAccount', () => disconnectAccount(t.db, s, fb.id)],
        ['resumeAccount', () => resumeAccount(t.db, s, pausedAcc.id)],
        ['savePlanSettings', () => savePlanSettings(t.db, s, { avoidTopics: ['x'] })],
        ['updatePost', () => updatePost(t.db, s, victim, { caption: 'hack' })],
        ['confirmPost', () => confirmPost(t.db, s, gpv, {})],
        ['cancelPost', () => cancelPost(t.db, s, victim)],
        ['revisePost', () => revisePost(t.db, s, gpv, { caption: 'hack' })],
        ['acceptSocialTerms', () => acceptSocialTerms(t.db, s)],
        ['signGrant', () => signGrant(t.db, s, { platform: 'PINTEREST', days: 10, allowAiImages: false })],
        ['revokeGrant', () => revokeGrant(t.db, s, grant)],
        ['setAutonomy', () => setAutonomy(t.db, s, 'social.post', 'L1')],
        ['pauseAutomation', () => pauseAutomation(t.db, s, { scope: 'social.post' })],
      ]
      for (const [name, fn] of calls) {
        const err = await caught(fn())
        expect(err, `${r} ${name}`).toBeInstanceOf(AppError)
        expect((err as AppError).code, `${r} ${name}`).toBe('forbidden')
      }
    }
    expect((await postRow(victim))!.status).toBe('PLANNED')
    expect((await postRow(victim))!.caption).toBeNull()
    expect((await postRow(gpv))!.status).toBe('GATE_PASSED')
    expect((await accRow(fb.id))!.status).toBe('ACTIVE')
    expect((await grantRow(grant))!.status).toBe('ACTIVE')
    const sw = await one(`SELECT count(*)::int AS n FROM automation_switch WHERE tenant_id = $1 AND resumed_at IS NULL`, [org.tenantId])
    expect(sw!.n).toBe(0)
  })
})

// ---------------------------------------------------------------- 1. listSocialAccounts

describe('1 listSocialAccounts', () => {
  let org: Org
  let other: Org
  let x: Acc
  let fb1: Acc
  let fb2: Acc
  let tk: Acc
  let li: Acc
  let gone: Acc
  let direct: Acc
  let otherAcc: Acc

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    // 故意乱序创建
    x = await seedAccount(org, 'X', { name: 'x-acc' })
    fb1 = await seedAccount(org, 'FACEBOOK', { name: 'fb-first', avatar: 'https://cdn.example.com/a.png', authExpiresAt: iso(10 * DAY + 3 * 3_600_000) })
    tk = await seedAccount(org, 'TIKTOK', { tiktokMode: 'DRAFT_INBOX', paused: 'PLATFORM_WARNING' })
    fb2 = await seedAccount(org, 'FACEBOOK', { name: 'fb-second' })
    li = await seedAccount(org, 'LINKEDIN', { status: 'RESTRICTED' })
    gone = await seedAccount(org, 'INSTAGRAM', { status: 'DISCONNECTED' })
    direct = await seedAccount(org, 'THREADS', { direct: true })
    otherAcc = await seedAccount(other, 'FACEBOOK')
    const g = await seedGrant(org, 'FACEBOOK')
    await seedPost(org, fb1, { status: 'PLANNED' })
    await seedPost(org, fb1, { status: 'GENERATED' })
    await seedPost(org, fb1, { status: 'GATE_PASSED', grantId: g })
    await seedPost(org, fb1, { status: 'SCHEDULED', grantId: g })
    await seedPost(org, fb1, { status: 'PUBLISHED', grantId: g })
    await seedPost(org, fb1, { status: 'PUBLISHED', grantId: g })
    await seedPost(org, fb1, { status: 'CANCELLED' })
    await seedPost(org, fb1, { status: 'FAILED' })
    await seedPost(org, fb1, { status: 'BLOCKED' })
    await seedPost(org, fb2, { status: 'PLANNED' })
  })

  it('默认不含已断开的；按 PLATFORMS 顺序、同平台按 connected_at；不含别的租户', async () => {
    const list = (await listSocialAccounts(t.db, sess(org.owner), {})) as Any[]
    expect(list.map((a) => a.id)).toEqual([fb1.id, fb2.id, li.id, tk.id, x.id, direct.id])
    expect(list.map((a) => a.id)).not.toContain(otherAcc.id)
  })

  it('includeDisconnected 时含已断开的', async () => {
    const list = (await listSocialAccounts(t.db, sess(org.owner), { includeDisconnected: true })) as Any[]
    expect(list.map((a) => a.id)).toEqual([fb1.id, fb2.id, gone.id, li.id, tk.id, x.id, direct.id])
    expect(list.find((a) => a.id === gone.id).status).toBe('DISCONNECTED')
  })

  it('字段：名称、头像、状态、授权到期与剩余天数（向下取整）、TikTok 方式、暂停、时间、待发与已发数', async () => {
    const list = (await listSocialAccounts(t.db, sess(org.owner), {})) as Any[]
    const a = list.find((r) => r.id === fb1.id)
    expect(a).toMatchObject({ platform: 'FACEBOOK', displayName: 'fb-first', avatarUrl: 'https://cdn.example.com/a.png', status: 'ACTIVE' })
    expect(a.expiresInDays).toBe(10)
    expect(Math.abs(ms(a.authExpiresAt) - (Date.now() + 10 * DAY + 3 * 3_600_000))).toBeLessThan(120_000)
    expect(a.tiktokPostMode).toBeNull()
    expect(a.paused).toBeNull()
    expect(a.lastError).toBeNull()
    expect(a.verifiedAt).not.toBeNull()
    expect(a.connectedAt).not.toBeNull()
    expect(a.openPosts).toBe(4)
    expect(a.publishedPosts).toBe(2)
    const b = list.find((r) => r.id === fb2.id)
    expect(b.expiresInDays).toBeNull()
    expect(b.openPosts).toBe(1)
    expect(b.publishedPosts).toBe(0)
    const k = list.find((r) => r.id === tk.id)
    expect(k.tiktokPostMode).toBe('DRAFT_INBOX')
    expect(k.paused).not.toBeNull()
    expect(k.paused.reason).toBe('PLATFORM_WARNING')
    expect(k.paused.at).toBeTruthy()
    const l = list.find((r) => r.id === li.id)
    expect(l.status).toBe('RESTRICTED')
    expect(l.lastError).toBe('ig_not_professional')
  })

  it('不返回任何令牌列（自建直连账号库里有密文）', async () => {
    expect((await accRow(direct.id))!.at_hex).toBe(direct.tokenHex)
    const list = await listSocialAccounts(t.db, sess(org.owner), { includeDisconnected: true })
    expectNoTokens(list, [direct.tokenHex!])
    for (const a of list as Any[]) {
      for (const k of Object.keys(a)) expect(k.toLowerCase()).not.toContain('token')
    }
  })
})

// ---------------------------------------------------------------- 2. setTiktokMode

describe('2 setTiktokMode', () => {
  let org: Org
  let other: Org
  let tk: Acc
  let fb: Acc
  let tkGone: Acc
  let otherTk: Acc

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    tk = await seedAccount(org, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW' })
    fb = await seedAccount(org, 'FACEBOOK')
    tkGone = await seedAccount(org, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW', status: 'DISCONNECTED' })
    otherTk = await seedAccount(other, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW' })
  })

  it('改成 DRAFT_INBOX，写 social.tiktok_mode 审计；相同值重放 invalid_transition、审计只一条', async () => {
    await setTiktokMode(t.db, sess(org.owner), tk.id, 'DRAFT_INBOX')
    expect((await accRow(tk.id))!.tiktok_post_mode).toBe('DRAFT_INBOX')
    await expectAppError(setTiktokMode(t.db, sess(org.owner), tk.id, 'DRAFT_INBOX'), 'invalid_transition')
    const a = await auditOf(tk.id, 'social.tiktok_mode')
    expect(a).toHaveLength(1)
    expect(a[0]!.tenant_id).toBe(org.tenantId)
    expect(a[0]!.actor_id).toBe(org.ownerId)
  })

  it('管理员也能改回 CONSENT_PREVIEW', async () => {
    const admin = await addMember(org, 'ADMIN')
    await setTiktokMode(t.db, sess(admin), tk.id, 'CONSENT_PREVIEW')
    expect((await accRow(tk.id))!.tiktok_post_mode).toBe('CONSENT_PREVIEW')
  })

  it('不是 TikTok 的账号 invalid_input；不认识的方式 invalid_input', async () => {
    await expectAppError(setTiktokMode(t.db, sess(org.owner), fb.id, 'DRAFT_INBOX'), 'invalid_input')
    await expectAppError(setTiktokMode(t.db, sess(org.owner), tk.id, 'AUTO_PUBLISH' as Any), 'invalid_input')
    expect((await accRow(fb.id))!.tiktok_post_mode).toBeNull()
  })

  it('已断开的 invalid_transition', async () => {
    await expectAppError(setTiktokMode(t.db, sess(org.owner), tkGone.id, 'DRAFT_INBOX'), 'invalid_transition')
    expect((await accRow(tkGone.id))!.tiktok_post_mode).toBe('CONSENT_PREVIEW')
  })

  it('跨租户：not_found，别人的账号不变；不存在的 not_found', async () => {
    await expectAppError(setTiktokMode(t.db, sess(org.owner), otherTk.id, 'DRAFT_INBOX'), 'not_found')
    expect((await accRow(otherTk.id))!.tiktok_post_mode).toBe('CONSENT_PREVIEW')
    await expectAppError(setTiktokMode(t.db, sess(org.owner), randomUUID(), 'DRAFT_INBOX'), 'not_found')
  })
})

// ---------------------------------------------------------------- 3. disconnectAccount

describe('3 disconnectAccount', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let li: Acc
  let otherFb: Acc
  const p: Record<string, string> = {}

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'THREADS', { direct: true })
    li = await seedAccount(org, 'LINKEDIN')
    otherFb = await seedAccount(other, 'FACEBOOK')
    const g = await seedGrant(org, 'THREADS')
    const gl = await seedGrant(org, 'LINKEDIN')
    p.planned = await seedPost(org, fb, { status: 'PLANNED' })
    p.generated = await seedPost(org, fb, { status: 'GENERATED' })
    p.gp = await seedPost(org, fb, { status: 'GATE_PASSED', grantId: g })
    p.sched = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    p.pub = await seedPost(org, fb, { status: 'PUBLISHED', grantId: g })
    p.failed = await seedPost(org, fb, { status: 'FAILED' })
    p.otherAccount = await seedPost(org, li, { status: 'SCHEDULED', grantId: gl })
    p.otherTenant = await seedPost(other, otherFb, { status: 'PLANNED' })
  })

  it('跨租户：not_found，别人的账号与帖子不变', async () => {
    await expectAppError(disconnectAccount(t.db, sess(org.owner), otherFb.id), 'not_found')
    expect((await accRow(otherFb.id))!.status).toBe('ACTIVE')
    expect((await postRow(p.otherTenant!))!.status).toBe('PLANNED')
    await expectAppError(disconnectAccount(t.db, sess(org.owner), randomUUID()), 'not_found')
  })

  it('断开：返回被取消的待发帖子数，帖子以 ACCOUNT_DISCONNECTED 取消；已发、失败与别的账号不动；令牌抹掉；记断开人', async () => {
    const admin = await addMember(org, 'ADMIN')
    const r = (await disconnectAccount(t.db, sess(admin), fb.id)) as Any
    expect(r.cancelledPosts).toBe(4)
    for (const k of ['planned', 'generated', 'gp', 'sched']) {
      const row = await postRow(p[k]!)
      expect(row!.status, k).toBe('CANCELLED')
      expect(row!.cancel_reason, k).toBe('ACCOUNT_DISCONNECTED')
    }
    expect((await postRow(p.pub!))!.status).toBe('PUBLISHED')
    expect((await postRow(p.failed!))!.status).toBe('FAILED')
    expect((await postRow(p.otherAccount!))!.status).toBe('SCHEDULED')
    const a = await accRow(fb.id)
    expect(a!.status).toBe('DISCONNECTED')
    expect(a!.disconnected_by).toBe(admin.userId)
    expect(a!.access_token_enc).toBeNull()
    expect(a!.refresh_token_enc).toBeNull()
    const au = await auditOf(fb.id, 'social.disconnect')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(admin.userId)
    expect(au[0]!.tenant_id).toBe(org.tenantId)
    expect(meta(au[0]!)).toMatchObject({ platform: 'THREADS', cancelledPosts: 4 })
  })

  it('重放：已断开的 invalid_transition，审计仍只一条', async () => {
    await expectAppError(disconnectAccount(t.db, sess(org.owner), fb.id), 'invalid_transition')
    expect(await auditOf(fb.id, 'social.disconnect')).toHaveLength(1)
  })

  it('没有待发帖子的账号断开返回 0', async () => {
    const solo = await seedAccount(org, 'PINTEREST')
    const r = (await disconnectAccount(t.db, sess(org.owner), solo.id)) as Any
    expect(r.cancelledPosts).toBe(0)
    expect(meta((await auditOf(solo.id, 'social.disconnect'))[0]!)).toMatchObject({ platform: 'PINTEREST', cancelledPosts: 0 })
  })
})

// ---------------------------------------------------------------- 4. resumeAccount

describe('4 resumeAccount', () => {
  let org: Org
  let other: Org
  let paused: Acc
  let fine: Acc
  let otherPaused: Acc

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    paused = await seedAccount(org, 'FACEBOOK', { paused: 'CONSECUTIVE_FAILURES' })
    fine = await seedAccount(org, 'LINKEDIN')
    otherPaused = await seedAccount(other, 'FACEBOOK', { paused: 'REPORTED_OR_HIDDEN' })
  })

  it('解除暂停：paused_at、pause_reason 清空，写 social.resume；重放 invalid_transition、审计只一条', async () => {
    await resumeAccount(t.db, sess(org.owner), paused.id)
    const a = await accRow(paused.id)
    expect(a!.paused_at).toBeNull()
    expect(a!.pause_reason).toBeNull()
    expect(a!.status).toBe('ACTIVE')
    await expectAppError(resumeAccount(t.db, sess(org.owner), paused.id), 'invalid_transition')
    const au = await auditOf(paused.id, 'social.resume')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(org.ownerId)
  })

  it('没被暂停的 invalid_transition', async () => {
    await expectAppError(resumeAccount(t.db, sess(org.owner), fine.id), 'invalid_transition')
  })

  it('跨租户：not_found，别人的账号仍暂停', async () => {
    await expectAppError(resumeAccount(t.db, sess(org.owner), otherPaused.id), 'not_found')
    expect((await accRow(otherPaused.id))!.pause_reason).toBe('REPORTED_OR_HIDDEN')
  })
})

// ---------------------------------------------------------------- 5、6. 计划设定

describe('5 getPlanSettings / 6 savePlanSettings', () => {
  let org: Org
  let other: Org
  let editor: Member
  let p1: string
  let p2: string
  let otherProduct: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    editor = await addMember(org, 'EDITOR')
    p1 = await seedProduct(org)
    p2 = await seedProduct(org)
    otherProduct = await seedProduct(other)
  })

  it('没有设定行：给默认值', async () => {
    const s = (await getPlanSettings(t.db, sess(org.owner))) as Any
    expect(s.weeklyFrequency ?? {}).toEqual({})
    expect(s.defaults).toEqual(DEFAULT_FREQ)
    expect(s.focusProductIds).toEqual([])
    expect(s.avoidTopics).toEqual([])
    expect(s.blackoutDates).toEqual([])
    expect(s.initialConfirmCount).toBe(10)
    expect(s.updatedAt).toBeNull()
  })

  it('至少一项，否则 invalid_input', async () => {
    await expectAppError(savePlanSettings(t.db, sess(org.owner), {}), 'invalid_input')
  })

  it('各项校验：invalid_input，且不插入设定行', async () => {
    const s = sess(org.owner)
    const bad: Any[] = [
      { weeklyFrequency: { MYSPACE: 3 } },
      { weeklyFrequency: { FACEBOOK: 22 } },
      { weeklyFrequency: { FACEBOOK: -1 } },
      { weeklyFrequency: { FACEBOOK: 2.5 } },
      { weeklyFrequency: { FACEBOOK: '3' } },
      { focusProductIds: [otherProduct] },
      { focusProductIds: [randomUUID()] },
      { focusProductIds: ['not-a-uuid'] },
      { focusProductIds: Array.from({ length: 51 }, () => randomUUID()) },
      { avoidTopics: [''] },
      { avoidTopics: ['x'.repeat(101)] },
      { avoidTopics: Array.from({ length: 101 }, (_, i) => `topic-${i}`) },
      { blackoutDates: ['2027-02-30'] },
      { blackoutDates: ['2027/01/01'] },
      { blackoutDates: Array.from({ length: 367 }, (_, i) => addDays('2027-01-01', i)) },
      { initialConfirmCount: 5 },
    ]
    for (const patch of bad) {
      const err = await caught(savePlanSettings(t.db, s, patch))
      expect(err, JSON.stringify(patch).slice(0, 80)).toBeInstanceOf(AppError)
      expect((err as AppError).code, JSON.stringify(patch).slice(0, 80)).toBe('invalid_input')
    }
    const n = await one(`SELECT count(*)::int AS n FROM content_plan_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(n!.n).toBe(0)
  })

  it('编辑插入设定：去重、排序、按小写去重；updated_by 为本人；写 content_plan.settings（metadata.fields）', async () => {
    await savePlanSettings(t.db, sess(editor), {
      weeklyFrequency: { FACEBOOK: 5, X: 0 },
      focusProductIds: [p1, p2, p1],
      avoidTopics: ['Price war', 'price WAR', 'Competitors'],
      blackoutDates: ['2027-02-10', '2027-01-01', '2027-02-10'],
    })
    const row = await one(`SELECT *, blackout_dates::text[] AS bd FROM content_plan_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(row!.updated_by).toBe(editor.userId)
    const s = (await getPlanSettings(t.db, sess(org.owner))) as Any
    expect(s.weeklyFrequency).toEqual({ FACEBOOK: 5, X: 0 })
    expect([...s.focusProductIds].sort()).toEqual([p1, p2].sort())
    expect(s.focusProductIds).toHaveLength(2)
    expect(s.avoidTopics.map((x: string) => x.toLowerCase())).toEqual(['price war', 'competitors'])
    expect(s.blackoutDates.map(ymdOf)).toEqual(['2027-01-01', '2027-02-10'])
    expect(s.initialConfirmCount).toBe(10)
    expect(s.updatedAt).not.toBeNull()
    const au = await auditsIn(org.tenantId, 'content_plan.settings')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(editor.userId)
    expect([...meta(au[0]!).fields].sort()).toEqual(['avoidTopics', 'blackoutDates', 'focusProductIds', 'weeklyFrequency'])
  })

  it('已有行就更新，没给的字段保持；所有者能改 initialConfirmCount 为 0', async () => {
    await savePlanSettings(t.db, sess(org.owner), { initialConfirmCount: 0 })
    const s = (await getPlanSettings(t.db, sess(org.owner))) as Any
    expect(s.initialConfirmCount).toBe(0)
    expect(s.weeklyFrequency).toEqual({ FACEBOOK: 5, X: 0 })
    expect(s.avoidTopics).toHaveLength(2)
    const n = await one(`SELECT count(*)::int AS n FROM content_plan_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(n!.n).toBe(1)
    const au = await auditsIn(org.tenantId, 'content_plan.settings')
    expect(au).toHaveLength(2)
    expect(meta(au[1]!).fields).toEqual(['initialConfirmCount'])
    expect((await one(`SELECT updated_by FROM content_plan_setting WHERE tenant_id = $1`, [org.tenantId]))!.updated_by).toBe(org.ownerId)
  })

  it('跨租户：别的租户读到的是自己的默认值', async () => {
    const s = (await getPlanSettings(t.db, sess(other.owner))) as Any
    expect(s.initialConfirmCount).toBe(10)
    expect(s.avoidTopics).toEqual([])
    expect(s.updatedAt).toBeNull()
  })
})

// ---------------------------------------------------------------- 7. planCalendar

describe('7 planCalendar', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let li: Acc
  let week: string
  const p: Record<string, string> = {}
  let product: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK', { name: '灯具主页' })
    li = await seedAccount(org, 'LINKEDIN', { name: '灯具领英' })
    const otherFb = await seedAccount(other, 'FACEBOOK')
    product = await seedProduct(org, '吸顶灯测试')
    week = addDays(mondayOf(new Date()), 14) // 两周后的周一
    // 第 1 天 23:30 UTC：按 UTC 归到第 1 天
    p.a = await seedPost(org, fb, { status: 'PLANNED', week, publishAt: `${week}T23:30:00.000Z`, promo: true, productId: product, topic: '新品吸顶灯' })
    p.b = await seedPost(org, li, { status: 'GENERATED', week, publishAt: `${addDays(week, 9)}T08:00:00.000Z` })
    p.c = await seedPost(org, fb, { status: 'PLANNED', week, publishAt: `${addDays(week, 27)}T12:00:00.000Z` })
    p.d = await seedPost(org, fb, { status: 'PLANNED', week, publishAt: `${addDays(week, 3)}T00:00:00.000Z` })
    p.cancelled = await seedPost(org, fb, { status: 'CANCELLED', week, publishAt: `${addDays(week, 2)}T10:00:00.000Z`, promo: true })
    p.outside = await seedPost(org, fb, { status: 'PLANNED', week: addDays(week, 28), publishAt: `${addDays(week, 28)}T10:00:00.000Z` })
    p.otherTenant = await seedPost(other, otherFb, { status: 'PLANNED', week, publishAt: `${addDays(week, 1)}T10:00:00.000Z` })
  })

  it('weekStart 不是周一或格式不对：invalid_input', async () => {
    await expectAppError(planCalendar(t.db, sess(org.owner), { weekStart: addDays(week, 1) }), 'invalid_input')
    await expectAppError(planCalendar(t.db, sess(org.owner), { weekStart: 'next-week' }), 'invalid_input')
  })

  it('默认是当前 UTC 日期所在周的周一；28 天连续', async () => {
    const c = (await planCalendar(t.db, sess(org.owner), {})) as Any
    expect(ymdOf(c.weekStart)).toBe(mondayOf(new Date()))
    expect(c.days).toHaveLength(28)
    expect(c.days.map((d: Any) => ymdOf(d.date))).toEqual(Array.from({ length: 28 }, (_, i) => addDays(mondayOf(new Date()), i)))
  })

  it('帖子按 UTC 日期归到天；不含取消的、窗口外的、别的租户的；PostCard 字段', async () => {
    const c = (await planCalendar(t.db, sess(org.owner), { weekStart: week })) as Any
    expect(ymdOf(c.weekStart)).toBe(week)
    expect(c.days).toHaveLength(28)
    const byDay = new Map<string, string[]>(c.days.map((d: Any) => [ymdOf(d.date), d.posts.map((x: Any) => x.id)]))
    expect(byDay.get(week)).toEqual([p.a])
    expect(byDay.get(addDays(week, 9))).toEqual([p.b])
    expect(byDay.get(addDays(week, 27))).toEqual([p.c])
    expect(byDay.get(addDays(week, 3))).toEqual([p.d])
    expect(byDay.get(addDays(week, 2))).toEqual([])
    const all = c.days.flatMap((d: Any) => d.posts.map((x: Any) => x.id))
    expect(all.sort()).toEqual([p.a, p.b, p.c, p.d].sort())
    const card = c.days[0].posts[0]
    expect(card).toMatchObject({
      id: p.a,
      platform: 'FACEBOOK',
      accountName: '灯具主页',
      topic: '新品吸顶灯',
      status: 'PLANNED',
      mediaType: 'TEXT_ONLY',
      isPromotional: true,
      productName: '吸顶灯测试',
    })
    expect(new Date(card.publishAt).toISOString()).toBe(`${week}T23:30:00.000Z`)
    expectNoTokens(c)
  })

  it('platform 筛选；plans 含起始周那份计划；promotionalShare 为非取消帖子里促销类占比', async () => {
    const c = (await planCalendar(t.db, sess(org.owner), { weekStart: week, platform: 'LINKEDIN' })) as Any
    expect(c.days.flatMap((d: Any) => d.posts.map((x: Any) => x.id))).toEqual([p.b])
    const full = (await planCalendar(t.db, sess(org.owner), { weekStart: week })) as Any
    const plan = full.plans.find((x: Any) => x.id === org.plans.get(week))
    expect(plan).toBeTruthy()
    expect(ymdOf(plan.weekStart)).toBe(week)
    expect(plan.status).toBe('READY')
    expect(plan.generatedAt).not.toBeNull()
    expect(plan.failureReason).toBeNull()
    expect(Number(full.promotionalShare)).toBeCloseTo(0.25, 5)
  })

  it('四周内没有帖子：promotionalShare 为 null', async () => {
    const c = (await planCalendar(t.db, sess(org.owner), { weekStart: addDays(week, 70) })) as Any
    expect(c.days.every((d: Any) => d.posts.length === 0)).toBe(true)
    expect(c.promotionalShare).toBeNull()
  })

  it('跨租户：别的租户看不到本租户的帖子', async () => {
    const c = (await planCalendar(t.db, sess(other.owner), { weekStart: week })) as Any
    const all = c.days.flatMap((d: Any) => d.posts.map((x: Any) => x.id))
    expect(all).toEqual([p.otherTenant])
  })
})

// ---------------------------------------------------------------- 8. listPosts

describe('8 listPosts', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let tk: Acc
  let tkDraft: Acc
  const gpIds: string[] = []
  const p: Record<string, string> = {}

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    tk = await seedAccount(org, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW' })
    tkDraft = await seedAccount(org, 'TIKTOK', { tiktokMode: 'DRAFT_INBOX' })
    const otherFb = await seedAccount(other, 'FACEBOOK')
    const g = await seedGrant(org, 'FACEBOOK')
    const gt = await seedGrant(org, 'TIKTOK')
    // 13 条闸门通过的 FACEBOOK 帖子，publish_at 打乱创建
    const offsets = [7, 2, 12, 5, 1, 9, 3, 13, 4, 11, 6, 10, 8]
    const byOffset = new Map<number, string>()
    for (const off of offsets) byOffset.set(off, await seedPost(org, fb, { grantId: g, publishAt: iso(off * DAY) }))
    for (const off of [...offsets].sort((a, b) => a - b)) gpIds.push(byOffset.get(off)!)
    p.tkGp = await seedPost(org, tk, { grantId: gt, publishAt: iso(20 * DAY) })
    p.tkDraftGp = await seedPost(org, tkDraft, { grantId: gt, publishAt: iso(21 * DAY) })
    p.sched1 = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g, publishAt: iso(30 * DAY) })
    p.sched2 = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g, publishAt: iso(25 * DAY) })
    p.pub = await seedPost(org, fb, { status: 'PUBLISHED', grantId: g })
    p.blocked = await seedPost(org, fb, { status: 'BLOCKED' })
    p.failed = await seedPost(org, fb, { status: 'FAILED' })
    p.draft1 = await seedPost(org, fb, { status: 'GENERATED', publishAt: iso(40 * DAY) })
    p.draft2 = await seedPost(org, fb, { status: 'PLANNED', publishAt: iso(35 * DAY) })
    p.cancel1 = await seedPost(org, fb, { status: 'CANCELLED' })
    p.cancel2 = await seedPost(org, fb, { status: 'CANCELLED', cancelReason: 'GRANT_ENDED' })
    p.otherTenant = await seedPost(other, otherFb, {})
    // draft1：先有一轮没过（旧版本），再改文案（版本加一）——当前版本上没有闸门结果
    await asPlat(async (q) => {
      await insertRun(q, org.tenantId, p.draft1!, { gate: 'MEDIA', reason: 'too_small' })
      await q(`UPDATE social_post SET caption = 'rewritten' WHERE id = $1`, [p.draft1])
    })
  })

  it('默认 confirm 标签：GATE_PASSED，按 publish_at 升序，pageSize 默认 12；counts 各标签数', async () => {
    const r = (await listPosts(t.db, sess(org.owner), {})) as Any
    expect(r.pageSize).toBe(12)
    expect(r.page).toBe(1)
    expect(r.total).toBe(15)
    expect(r.items).toHaveLength(12)
    expect(r.items.map((i: Any) => i.id)).toEqual(gpIds.slice(0, 12))
    expect(r.counts).toMatchObject({ confirm: 15, scheduled: 2, published: 1, blocked: 1, failed: 1, drafts: 2, cancelled: 2 })
    const r2 = (await listPosts(t.db, sess(org.owner), { page: 2 })) as Any
    expect(r2.items.map((i: Any) => i.id)).toEqual([gpIds[12], p.tkGp, p.tkDraftGp])
  })

  it('各标签内容与排序', async () => {
    const ids = async (tab: string) => ((await listPosts(t.db, sess(org.owner), { tab, pageSize: 50 })) as Any).items.map((i: Any) => i.id)
    expect(await ids('scheduled')).toEqual([p.sched2, p.sched1])
    expect(await ids('published')).toEqual([p.pub])
    expect(await ids('blocked')).toEqual([p.blocked])
    expect(await ids('failed')).toEqual([p.failed])
    expect(await ids('drafts')).toEqual([p.draft2, p.draft1])
    expect(await ids('cancelled')).toEqual([p.cancel2, p.cancel1]) // updated_at 倒序
  })

  it('platform 筛选同时约束 counts', async () => {
    const r = (await listPosts(t.db, sess(org.owner), { platform: 'TIKTOK' })) as Any
    expect(r.items.map((i: Any) => i.id)).toEqual([p.tkGp, p.tkDraftGp])
    expect(r.total).toBe(2)
    expect(r.counts).toMatchObject({ confirm: 2, scheduled: 0, published: 0, blocked: 0, failed: 0, drafts: 0, cancelled: 0 })
  })

  it('pageSize 超过 50：invalid_input 或截断为 50', async () => {
    const err = await caught(listPosts(t.db, sess(org.owner), { pageSize: 500 }))
    if (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
    } else {
      const r = (await listPosts(t.db, sess(org.owner), { pageSize: 500 })) as Any
      expect(r.pageSize).toBe(50)
    }
  })

  it('列表项字段：闸门（七道顺序）、needsConsent、文案等', async () => {
    const r = (await listPosts(t.db, sess(org.owner), { platform: 'TIKTOK' })) as Any
    const a = r.items.find((i: Any) => i.id === p.tkGp)
    expect(a.needsConsent).toBe(true)
    expect(a.gates.map((g: Any) => g.gate)).toEqual(GATES)
    expect(a.gates.every((g: Any) => g.passed === true && g.reasonCode === null)).toBe(true)
    expect(a).toMatchObject({ platform: 'TIKTOK', status: 'GATE_PASSED', language: 'en', aiLabel: false, mediaCount: 0, linkUrl: null })
    expect(typeof a.caption).toBe('string')
    expect(a.hashtags).toEqual(['led'])
    expect(a.contentRevision).toBeGreaterThanOrEqual(2)
    expect(r.items.find((i: Any) => i.id === p.tkDraftGp).needsConsent).toBe(false)
    const fbItem = ((await listPosts(t.db, sess(org.owner), {})) as Any).items[0]
    expect(fbItem.needsConsent).toBe(false)
    expectNoTokens(r)
  })

  it('被拦、失败、已发布、取消的字段；当前版本上没有闸门结果的 gates 为空', async () => {
    const get = async (tab: string) => ((await listPosts(t.db, sess(org.owner), { tab })) as Any).items
    const b = (await get('blocked'))[0]
    expect(b.blockedGate).toBe('FACT')
    expect(b.gates.find((g: Any) => g.gate === 'FACT')).toMatchObject({ passed: false, reasonCode: 'unconfirmed_fact' })
    expect((await get('failed'))[0].failureReason).toBe('provider_error')
    expect((await get('published'))[0].publishedUrl).toBe(`https://social.example.com/p/${p.pub}`)
    const c = (await get('cancelled')).find((i: Any) => i.id === p.cancel2)
    expect(c.cancelReason).toBe('GRANT_ENDED')
    const d = (await get('drafts')).find((i: Any) => i.id === p.draft1)
    expect(d.gates).toEqual([])
  })

  it('跨租户：看不到别的租户的帖子', async () => {
    const r = (await listPosts(t.db, sess(other.owner), {})) as Any
    expect(r.items.map((i: Any) => i.id)).toEqual([p.otherTenant])
    expect(r.counts.confirm).toBe(1)
  })
})

// ---------------------------------------------------------------- 9. getPost

describe('9 getPost', () => {
  let org: Org
  let other: Org
  let editor: Member
  let fb: Acc
  let g: string
  const p: Record<string, string> = {}
  let asset: string
  let fact: { id: string; key: string }
  let latestRun: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    editor = await addMember(org, 'EDITOR', { name: '小编' })
    fb = await seedAccount(org, 'FACEBOOK')
    const otherFb = await seedAccount(other, 'FACEBOOK')
    g = await seedGrant(org, 'FACEBOOK')
    asset = await seedAsset(org)
    fact = await seedFact(org)
    p.media = await seedPost(org, fb, { status: 'GENERATED', mediaAssets: [asset] })
    p.planned = await seedPost(org, fb, { status: 'PLANNED' })
    p.gp = await seedPost(org, fb, { grantId: g })
    p.sched = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    p.pub = await seedPost(org, fb, { status: 'PUBLISHED', grantId: g })
    p.runs = await seedPost(org, fb, { status: 'GENERATED' })
    p.other = await seedPost(other, otherFb, {})
    // p.runs：六轮，最旧一轮与最近一轮各有独有的原因代码
    await asPlat((q) => insertRun(q, org.tenantId, p.runs!, { gate: 'QUOTA', reason: 'oldest_marker' }))
    for (let i = 0; i < 4; i++) await asPlat((q) => insertRun(q, org.tenantId, p.runs!, { gate: 'QUOTA', reason: 'middle_run' }))
    latestRun = await asPlat((q) => insertRun(q, org.tenantId, p.runs!, { gate: 'FACT', reason: 'latest_marker' }))
    // 引用的事实
    await asPlat((q) =>
      q(`INSERT INTO fact_usage (tenant_id, fact_id, json_pointer, consumer_type, consumer_id) VALUES ($1, $2, '/caption', 'SOCIAL_POST', $3)`, [
        org.tenantId,
        fact.id,
        p.gp,
      ]),
    )
    // 发布尝试：第一次可重试的失败要在 SCHEDULED 时写，所以另造一条
    p.retried = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    await asPlat(async (q) => {
      await q(`INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, 1, 'BUNDLE_SOCIAL')`, [org.tenantId, p.retried])
      await q(`UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'rate_limited' WHERE post_id = $1 AND attempt_no = 1`, [p.retried])
      await q(`INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, 2, 'BUNDLE_SOCIAL')`, [org.tenantId, p.retried])
      await q(`UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = $2, platform_post_url = $3 WHERE post_id = $1 AND attempt_no = 2`, [
        p.retried,
        `x-${tag()}`,
        `https://social.example.com/p/${p.retried}`,
      ])
      await q(`UPDATE social_post SET status = 'PUBLISHED' WHERE id = $1`, [p.retried])
    })
  })

  it('跨租户、不存在：null', async () => {
    expect(await getPost(t.db, sess(org.owner), p.other!)).toBeNull()
    expect(await getPost(t.db, sess(org.owner), randomUUID())).toBeNull()
  })

  it('素材、生成留痕、授权、引用的事实', async () => {
    const d = (await getPost(t.db, sess(org.owner), p.media!)) as Any
    expect(d.id).toBe(p.media)
    expect(d.media).toHaveLength(1)
    expect(d.media[0]).toMatchObject({ position: 1, assetId: asset, aiGenerated: false, fromVideoJob: false })
    expect(d.media[0]).toHaveProperty('fileName')
    expect(d.mediaCount).toBe(1)
    expect(d.generationModel).toBe('caption-model-1')
    expect(d.promptVersion).toBe('social.caption@3')
    expect(d.grant).toBeNull()
    expect(d.replacesPostId).toBeNull()
    expect(d.replacedById).toBeNull()
    expect(d.confirmedBy).toBeNull()
    expect(d.confirmedAt).toBeNull()
    const gp = (await getPost(t.db, sess(org.owner), p.gp!)) as Any
    expect(gp.grant).toMatchObject({ id: g, status: 'ACTIVE' })
    expect(gp.grant.validUntil).toBeTruthy()
    expect(gp.facts).toEqual([{ factId: fact.id, attributeKey: fact.key }])
    expect(gp.gates.map((x: Any) => x.gate)).toEqual(GATES)
    expect(gp.gateRuns).toHaveLength(1)
    expectNoTokens(d)
    expectNoTokens(gp)
  })

  it('gateRuns：当前版本上最多 5 轮、最近的在前；gates 取最近一轮', async () => {
    const d = (await getPost(t.db, sess(org.owner), p.runs!)) as Any
    expect(d.gateRuns).toHaveLength(5)
    expect(JSON.stringify(d.gateRuns[0])).toContain('latest_marker')
    expect(JSON.stringify(d.gateRuns)).not.toContain('oldest_marker')
    expect(JSON.stringify(d.gateRuns.slice(1))).not.toContain('latest_marker')
    expect(d.gates.map((x: Any) => x.gate)).toEqual(GATES)
    expect(d.gates.find((x: Any) => x.gate === 'FACT')).toMatchObject({ passed: false, reasonCode: 'latest_marker' })
    expect(latestRun).toMatch(UUID_RE)
  })

  it('发布尝试与发布地址', async () => {
    const d = (await getPost(t.db, sess(org.owner), p.retried!)) as Any
    const at = [...d.attempts].sort((a: Any, b: Any) => a.attemptNo - b.attemptNo)
    expect(at).toHaveLength(2)
    expect(at[0]).toMatchObject({ attemptNo: 1, status: 'FAILED', errorCode: 'rate_limited' })
    expect(at[0].finishedAt).toBeTruthy()
    expect(at[1]).toMatchObject({ attemptNo: 2, status: 'SUCCEEDED', errorCode: null })
    expect(at[1].startedAt).toBeTruthy()
    expect(d.publishedUrl).toBe(`https://social.example.com/p/${p.retried}`)
  })

  it('caps 按状态与写权限给出（所有者、编辑相同）', async () => {
    for (const who of [org.owner, editor]) {
      const s = sess(who)
      expect(((await getPost(t.db, s, p.planned!)) as Any).caps).toEqual({ canEdit: true, canConfirm: false, canCancel: true, canRevise: false })
      expect(((await getPost(t.db, s, p.media!)) as Any).caps).toEqual({ canEdit: true, canConfirm: false, canCancel: true, canRevise: false })
      expect(((await getPost(t.db, s, p.gp!)) as Any).caps).toEqual({ canEdit: false, canConfirm: true, canCancel: true, canRevise: true })
      expect(((await getPost(t.db, s, p.sched!)) as Any).caps).toEqual({ canEdit: false, canConfirm: false, canCancel: true, canRevise: true })
      expect(((await getPost(t.db, s, p.pub!)) as Any).caps).toEqual({ canEdit: false, canConfirm: false, canCancel: false, canRevise: false })
    }
  })

  it('确认后 confirmedBy 为本人（id 与名字）；修改后 replacesPostId / replacedById 互指', async () => {
    const target = await seedPost(org, fb, { grantId: g })
    await confirmPost(t.db, sess(editor), target, {})
    const d = (await getPost(t.db, sess(org.owner), target)) as Any
    expect(d.status).toBe('SCHEDULED')
    expect(d.confirmedBy).toEqual({ id: editor.userId, name: '小编' })
    expect(d.confirmedAt).toBeTruthy()
    const nid = (await revisePost(t.db, sess(org.owner), target, { caption: '新的' })) as string
    expect(((await getPost(t.db, sess(org.owner), target)) as Any).replacedById).toBe(nid)
    expect(((await getPost(t.db, sess(org.owner), nid)) as Any).replacesPostId).toBe(target)
  })
})

// ---------------------------------------------------------------- 10. updatePost

describe('10 updatePost', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let x: Acc
  let ig: Acc
  let otherPost: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    x = await seedAccount(org, 'X')
    ig = await seedAccount(org, 'INSTAGRAM')
    otherPost = await seedPost(other, await seedAccount(other, 'FACEBOOK'), { status: 'PLANNED' })
  })

  it('改计划中的帖子：各字段生效、标签规范化、内容版本由数据库加一、写 social_post.update（metadata.fields）', async () => {
    const id = await seedPost(org, fb, { status: 'PLANNED' })
    const before = await postRow(id)
    const when = iso(5 * DAY)
    await updatePost(t.db, sess(org.owner), id, {
      caption: 'New caption',
      hashtags: ['#LED', 'led', ' Solar ', '#solar'].map((h) => h.trim()),
      linkUrl: 'https://lumen.example.com/p/1',
      topic: '工厂参观',
      publishAt: when,
      isPromotional: true,
    })
    const r = await postRow(id)
    expect(r!.caption).toBe('New caption')
    expect((r!.hashtags as string[]).map((h) => h.toLowerCase())).toEqual(['led', 'solar'])
    expect((r!.hashtags as string[]).every((h) => !h.startsWith('#'))).toBe(true)
    expect(r!.link_url).toBe('https://lumen.example.com/p/1')
    expect(r!.topic).toBe('工厂参观')
    expect(ms(r!.publish_at)).toBe(ms(when))
    expect(r!.is_promotional).toBe(true)
    expect(r!.content_revision).toBe((before!.content_revision as number) + 1)
    expect(r!.status).toBe('PLANNED')
    const au = await auditOf(id, 'social_post.update')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(org.ownerId)
    expect([...meta(au[0]!).fields].sort()).toEqual(['caption', 'hashtags', 'isPromotional', 'linkUrl', 'publishAt', 'topic'])
  })

  it('改已生成的帖子；linkUrl 与 topic 可清空为 null', async () => {
    const id = await seedPost(org, fb, { status: 'GENERATED', linkUrl: 'https://lumen.example.com/old' })
    await updatePost(t.db, sess(org.owner), id, { linkUrl: null, topic: null })
    const r = await postRow(id)
    expect(r!.link_url).toBeNull()
    expect(r!.topic).toBeNull()
    expect(r!.status).toBe('GENERATED')
  })

  it('只改计划中、已生成：其余状态 invalid_transition，内容不变', async () => {
    const g = await seedGrant(org, 'FACEBOOK')
    for (const status of ['GATE_PASSED', 'SCHEDULED', 'PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED'] as PostStatus[]) {
      const id = await seedPost(org, fb, { status, grantId: g })
      const before = await postRow(id)
      const err = await caught(updatePost(t.db, sess(org.owner), id, { caption: 'nope' }))
      expect(err, status).toBeInstanceOf(AppError)
      expect((err as AppError).code, status).toBe('invalid_transition')
      expect((await postRow(id))!.caption).toBe(before!.caption)
    }
  })

  it('X、Instagram 不许带链接：invalid_input', async () => {
    for (const acc of [x, ig]) {
      const id = await seedPost(org, acc, { status: 'PLANNED' })
      await expectAppError(updatePost(t.db, sess(org.owner), id, { linkUrl: 'https://lumen.example.com/p/1' }), 'invalid_input')
      expect((await postRow(id))!.link_url).toBeNull()
      await updatePost(t.db, sess(org.owner), id, { caption: 'no link is fine' })
    }
  })

  it('各项校验：invalid_input，内容版本不变，不写审计', async () => {
    const id = await seedPost(org, fb, { status: 'PLANNED' })
    const before = await postRow(id)
    const bad: Any[] = [
      {},
      { caption: 'x'.repeat(5001) },
      { hashtags: Array.from({ length: 31 }, (_, i) => `tag${i}`) },
      { hashtags: [''] },
      { hashtags: ['#'] },
      { hashtags: ['x'.repeat(101)] },
      { linkUrl: 'http://lumen.example.com' },
      { linkUrl: `https://lumen.example.com/${'a'.repeat(2000)}` },
      { topic: '' },
      { topic: 'x'.repeat(301) },
      { publishAt: iso(-60_000) },
      { publishAt: 'tomorrow' },
      { isPromotional: 'yes' },
    ]
    for (const patch of bad) {
      const err = await caught(updatePost(t.db, sess(org.owner), id, patch))
      expect(err, JSON.stringify(patch).slice(0, 80)).toBeInstanceOf(AppError)
      expect((err as AppError).code, JSON.stringify(patch).slice(0, 80)).toBe('invalid_input')
    }
    expect((await postRow(id))!.content_revision).toBe(before!.content_revision)
    expect(await auditOf(id, 'social_post.update')).toHaveLength(0)
  })

  it('跨租户、不存在：not_found，别人的帖子不变', async () => {
    await expectAppError(updatePost(t.db, sess(org.owner), otherPost, { caption: 'hack' }), 'not_found')
    expect((await postRow(otherPost))!.caption).toBeNull()
    await expectAppError(updatePost(t.db, sess(org.owner), randomUUID(), { caption: 'x' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 11. confirmPost

describe('11 confirmPost', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let li: Acc
  let pin: Acc
  let yt: Acc
  let tkPreview: Acc
  let tkDraft: Acc
  let pausedAcc: Acc
  let gFb: string
  let gTk: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    li = await seedAccount(org, 'LINKEDIN')
    pin = await seedAccount(org, 'PINTEREST')
    yt = await seedAccount(org, 'YOUTUBE')
    tkPreview = await seedAccount(org, 'TIKTOK', { tiktokMode: 'CONSENT_PREVIEW' })
    tkDraft = await seedAccount(org, 'TIKTOK', { tiktokMode: 'DRAFT_INBOX' })
    pausedAcc = await seedAccount(org, 'THREADS')
    gFb = await seedGrant(org, 'FACEBOOK')
    gTk = await seedGrant(org, 'TIKTOK')
  })

  it('确认排期：GATE_PASSED → SCHEDULED，确认人记为本人，写 social_post.confirm（platform、consent）；重放 invalid_transition、审计只一条', async () => {
    const id = await seedPost(org, fb, { grantId: gFb })
    await confirmPost(t.db, sess(org.owner), id, {})
    const r = await postRow(id)
    expect(r!.status).toBe('SCHEDULED')
    expect(r!.confirmed_by).toBe(org.ownerId)
    expect(r!.confirmed_at).not.toBeNull()
    await expectAppError(confirmPost(t.db, sess(org.owner), id, {}), 'invalid_transition')
    const au = await auditOf(id, 'social_post.confirm')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(org.ownerId)
    expect(meta(au[0]!).platform).toBe('FACEBOOK')
    expect(meta(au[0]!)).toHaveProperty('consent')
  })

  it('没有所依据的授权：precondition_failed，状态不变', async () => {
    const id = await seedPost(org, fb, { grantId: null })
    await expectAppError(confirmPost(t.db, sess(org.owner), id, {}), 'precondition_failed')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
    expect(await auditOf(id, 'social_post.confirm')).toHaveLength(0)
  })

  it('TikTok 预览同意方式：没勾同意 invalid_input；consent === true 才能确认，metadata.consent 为 true', async () => {
    const id = await seedPost(org, tkPreview, { grantId: gTk })
    await expectAppError(confirmPost(t.db, sess(org.owner), id, {}), 'invalid_input')
    await expectAppError(confirmPost(t.db, sess(org.owner), id, { consent: false }), 'invalid_input')
    await expectAppError(confirmPost(t.db, sess(org.owner), id, { consent: 'yes' as Any }), 'invalid_input')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
    await confirmPost(t.db, sess(org.owner), id, { consent: true })
    expect((await postRow(id))!.status).toBe('SCHEDULED')
    const au = await auditOf(id, 'social_post.confirm')
    expect(au).toHaveLength(1)
    expect(meta(au[0]!)).toMatchObject({ platform: 'TIKTOK', consent: true })
  })

  it('TikTok 草稿箱方式不要求勾同意', async () => {
    const id = await seedPost(org, tkDraft, { grantId: gTk })
    await confirmPost(t.db, sess(org.owner), id, {})
    expect((await postRow(id))!.status).toBe('SCHEDULED')
  })

  it('账号被暂停：precondition_failed', async () => {
    const g = await seedGrant(org, 'THREADS')
    const id = await seedPost(org, pausedAcc, { grantId: g })
    await asPlat((q) => q(`UPDATE social_account SET paused_at = now(), pause_reason = 'CONSECUTIVE_FAILURES' WHERE id = $1`, [pausedAcc.id]))
    await expectAppError(confirmPost(t.db, sess(org.owner), id, {}), 'precondition_failed')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
  })

  it('授权已过期（仍存为 ACTIVE）或已撤销：precondition_failed', async () => {
    const gExp = await seedGrant(org, 'LINKEDIN', { expired: true })
    const id1 = await seedPost(org, li, { grantId: gExp })
    await expectAppError(confirmPost(t.db, sess(org.owner), id1, {}), 'precondition_failed')
    expect((await postRow(id1))!.status).toBe('GATE_PASSED')
    const gRev = await seedGrant(org, 'PINTEREST')
    const id2 = await seedPost(org, pin, { grantId: gRev })
    await asPlat((q) => q(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`, [gRev, org.ownerId]))
    await expectAppError(confirmPost(t.db, sess(org.owner), id2, {}), 'precondition_failed')
    expect((await postRow(id2))!.status).toBe('GATE_PASSED')
  })

  it('不是闸门通过：invalid_transition', async () => {
    const g = await seedGrant(org, 'YOUTUBE')
    for (const status of ['PLANNED', 'GENERATED', 'BLOCKED', 'CANCELLED', 'PUBLISHED'] as PostStatus[]) {
      const id = await seedPost(org, yt, { status, grantId: g })
      const err = await caught(confirmPost(t.db, sess(org.owner), id, {}))
      expect(err, status).toBeInstanceOf(AppError)
      expect((err as AppError).code, status).toBe('invalid_transition')
    }
  })

  it('自动化被暂停（social.post）：数据库拒绝，precondition_failed', async () => {
    const o2 = await seedOrg()
    const acc = await seedAccount(o2, 'FACEBOOK')
    const g = await seedGrant(o2, 'FACEBOOK')
    const id = await seedPost(o2, acc, { grantId: g })
    await asPlat((q) =>
      q(`INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'social.post', 'TENANT', $2)`, [o2.tenantId, o2.ownerId]),
    )
    await expectAppError(confirmPost(t.db, sess(o2.owner), id, {}), 'precondition_failed')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
  })

  it('跨租户、不存在：not_found', async () => {
    const oacc = await seedAccount(other, 'FACEBOOK')
    const og = await seedGrant(other, 'FACEBOOK')
    const id = await seedPost(other, oacc, { grantId: og })
    await expectAppError(confirmPost(t.db, sess(org.owner), id, {}), 'not_found')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
    await expectAppError(confirmPost(t.db, sess(org.owner), randomUUID(), {}), 'not_found')
  })
})

// ---------------------------------------------------------------- 12. cancelPost

describe('12 cancelPost', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let g: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    g = await seedGrant(org, 'FACEBOOK')
  })

  it('四个未发布状态都能取消：MERCHANT、取消人为本人、写 social_post.cancel；重放 invalid_transition、审计只一条', async () => {
    const editor = await addMember(org, 'EDITOR')
    for (const status of ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED'] as PostStatus[]) {
      const id = await seedPost(org, fb, { status, grantId: g })
      await cancelPost(t.db, sess(editor), id)
      const r = await postRow(id)
      expect(r!.status, status).toBe('CANCELLED')
      expect(r!.cancel_reason, status).toBe('MERCHANT')
      expect(r!.cancelled_by, status).toBe(editor.userId)
      await expectAppError(cancelPost(t.db, sess(editor), id), 'invalid_transition')
      const au = await auditOf(id, 'social_post.cancel')
      expect(au, status).toHaveLength(1)
      expect(au[0]!.actor_id).toBe(editor.userId)
    }
  })

  it('已发布、已取消、被拦、失败：invalid_transition', async () => {
    for (const status of ['PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED'] as PostStatus[]) {
      const id = await seedPost(org, fb, { status, grantId: g, cancelReason: 'GRANT_ENDED' })
      const err = await caught(cancelPost(t.db, sess(org.owner), id))
      expect(err, status).toBeInstanceOf(AppError)
      expect((err as AppError).code, status).toBe('invalid_transition')
      expect((await postRow(id))!.status).toBe(status)
    }
  })

  it('跨租户、不存在：not_found', async () => {
    const id = await seedPost(other, await seedAccount(other, 'FACEBOOK'), { status: 'PLANNED' })
    await expectAppError(cancelPost(t.db, sess(org.owner), id), 'not_found')
    expect((await postRow(id))!.status).toBe('PLANNED')
    await expectAppError(cancelPost(t.db, sess(org.owner), randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 13. revisePost

describe('13 revisePost', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let x: Acc
  let g: string
  let gx: string
  let product: string

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    x = await seedAccount(org, 'X')
    g = await seedGrant(org, 'FACEBOOK')
    gx = await seedGrant(org, 'X')
    product = await seedProduct(org)
  })

  it('闸门通过的帖子：原帖以 REPLACED 取消，另建 PLANNED 替代帖（同计划、账号、平台，复制内容再套用 patch）；写 social_post.revise', async () => {
    const when = iso(6 * DAY)
    const orig = await seedPost(org, fb, {
      grantId: g,
      publishAt: when,
      promo: true,
      productId: product,
      topic: '原主题',
      hashtags: ['led', 'factory'],
      linkUrl: 'https://lumen.example.com/a',
      language: 'es',
      market: 'MX',
      pillar: 'product_spotlight',
      aiLabel: true,
      caption: 'Original caption',
    })
    const o = await postRow(orig)
    const nid = (await revisePost(t.db, sess(org.owner), orig, { caption: 'Revised caption', hashtags: ['#New'] })) as string
    expect(nid).toMatch(UUID_RE)
    expect(nid).not.toBe(orig)
    const r0 = await postRow(orig)
    expect(r0!.status).toBe('CANCELLED')
    expect(r0!.cancel_reason).toBe('REPLACED')
    const n = await postRow(nid)
    expect(n).toMatchObject({
      status: 'PLANNED',
      replaces_post_id: orig,
      content_plan_id: o!.content_plan_id,
      social_account_id: fb.id,
      platform: 'FACEBOOK',
      media_type: o!.media_type,
      pillar_key: 'product_spotlight',
      is_promotional: true,
      topic: '原主题',
      product_id: product,
      language: 'es',
      target_market: 'MX',
      caption: 'Revised caption',
      link_url: 'https://lumen.example.com/a',
      ai_label: true,
      tenant_id: org.tenantId,
    })
    expect((n!.hashtags as string[]).map((h) => h.toLowerCase())).toEqual(['new'])
    expect(ms(n!.publish_at)).toBe(ms(when))
    const au = (await auditsIn(org.tenantId, 'social_post.revise')).filter((a) => String(a.m).includes(orig))
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(org.ownerId)
    expect(String(au[0]!.m)).toContain(nid)
  })

  it('没给 patch 里的字段就照抄原帖', async () => {
    const orig = await seedPost(org, fb, { grantId: g, caption: 'Keep me', hashtags: ['keep'] })
    const nid = (await revisePost(t.db, sess(org.owner), orig, { topic: '只改主题' })) as string
    const n = await postRow(nid)
    expect(n!.caption).toBe('Keep me')
    expect(n!.hashtags).toEqual(['keep'])
    expect(n!.topic).toBe('只改主题')
  })

  it('已排期的也能改', async () => {
    const orig = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    const nid = (await revisePost(t.db, sess(org.owner), orig, { caption: 'from scheduled' })) as string
    expect((await postRow(orig))!.status).toBe('CANCELLED')
    expect((await postRow(nid))!.replaces_post_id).toBe(orig)
  })

  it('重放：原帖已取消，invalid_transition；替代帖仍只有一条、审计只一条', async () => {
    const orig = await seedPost(org, fb, { grantId: g })
    await revisePost(t.db, sess(org.owner), orig, { caption: 'once' })
    await expectAppError(revisePost(t.db, sess(org.owner), orig, { caption: 'twice' }), 'invalid_transition')
    const n = await one(`SELECT count(*)::int AS n FROM social_post WHERE replaces_post_id = $1`, [orig])
    expect(n!.n).toBe(1)
    expect((await auditsIn(org.tenantId, 'social_post.revise')).filter((a) => String(a.m).includes(orig))).toHaveLength(1)
  })

  it('原帖已被替代过（仍是闸门通过）：conflict，原帖不变、不多建', async () => {
    const orig = await seedPost(org, fb, { grantId: g })
    const plan = (await postRow(orig))!.content_plan_id as string
    await asPlat((q) =>
      q(
        `INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, replaces_post_id)
         VALUES ($1, $2, $3, 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '4 days', $4)`,
        [org.tenantId, plan, fb.id, orig],
      ),
    )
    await expectAppError(revisePost(t.db, sess(org.owner), orig, { caption: 'again' }), 'conflict')
    expect((await postRow(orig))!.status).toBe('GATE_PASSED')
    const n = await one(`SELECT count(*)::int AS n FROM social_post WHERE replaces_post_id = $1`, [orig])
    expect(n!.n).toBe(1)
  })

  it('patch 规则同 updatePost：X 带链接 invalid_input，整个事务回滚（原帖仍闸门通过、没有新帖）', async () => {
    const orig = await seedPost(org, x, { grantId: gx })
    await expectAppError(revisePost(t.db, sess(org.owner), orig, { linkUrl: 'https://lumen.example.com/x' }), 'invalid_input')
    await expectAppError(revisePost(t.db, sess(org.owner), orig, { publishAt: iso(-DAY) }), 'invalid_input')
    expect((await postRow(orig))!.status).toBe('GATE_PASSED')
    const n = await one(`SELECT count(*)::int AS n FROM social_post WHERE replaces_post_id = $1`, [orig])
    expect(n!.n).toBe(0)
  })

  it('不是闸门通过或已排期：invalid_transition', async () => {
    for (const status of ['PLANNED', 'GENERATED', 'PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED'] as PostStatus[]) {
      const id = await seedPost(org, fb, { status, grantId: g })
      const err = await caught(revisePost(t.db, sess(org.owner), id, { caption: 'x' }))
      expect(err, status).toBeInstanceOf(AppError)
      expect((err as AppError).code, status).toBe('invalid_transition')
    }
  })

  it('跨租户：not_found，别人的帖子不变、不建新帖', async () => {
    const oacc = await seedAccount(other, 'FACEBOOK')
    const og = await seedGrant(other, 'FACEBOOK')
    const id = await seedPost(other, oacc, { grantId: og })
    await expectAppError(revisePost(t.db, sess(org.owner), id, { caption: 'hack' }), 'not_found')
    expect((await postRow(id))!.status).toBe('GATE_PASSED')
    const n = await one(`SELECT count(*)::int AS n FROM social_post WHERE replaces_post_id = $1`, [id])
    expect(n!.n).toBe(0)
  })
})

// ---------------------------------------------------------------- 14. 常设授权

describe('14 listGrants', () => {
  let org: Org
  let other: Org
  let admin: Member
  const g: Record<string, string> = {}

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    admin = await addMember(org, 'ADMIN', { name: '管理员甲' })
    // 签署时间：revoked < expiredStored < fb < pin
    g.revoked = await seedGrant(org, 'LINKEDIN', { signedAgoDays: 8 })
    await asPlat((q) =>
      q(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoke_reason = '不想发了' WHERE id = $1`, [
        g.revoked,
        admin.userId,
      ]),
    )
    g.lapsed = await seedGrant(org, 'YOUTUBE', { expired: true, signedAgoDays: 6 })
    g.fb = await seedGrant(org, 'FACEBOOK', { signedAgoDays: 4, validDays: 10, validHoursExtra: 3 })
    g.pin = await seedGrant(org, 'PINTEREST', { signedAgoDays: 2 })
    g.other = await seedGrant(other, 'FACEBOOK')
    const fb = await seedAccount(org, 'FACEBOOK')
    await seedPost(org, fb, { grantId: g.fb })
    await seedPost(org, fb, { status: 'SCHEDULED', grantId: g.fb })
    await seedPost(org, fb, { status: 'PUBLISHED', grantId: g.fb })
    await seedPost(org, fb, { status: 'GENERATED' })
  })

  it('生效的在前，再按签署时间倒序；不含别的租户', async () => {
    const list = (await listGrants(t.db, sess(org.owner))) as Any[]
    expect(list.map((x) => x.id)).toEqual([g.pin, g.fb, g.lapsed, g.revoked])
  })

  it('字段：状态（过期显示 EXPIRED）、剩余整天数、排队帖子数、签署人、撤销信息', async () => {
    const list = (await listGrants(t.db, sess(org.owner))) as Any[]
    const fb = list.find((x) => x.id === g.fb)
    expect(fb).toMatchObject({ action: 'social.post', scopeKey: 'FACEBOOK', status: 'ACTIVE', daysLeft: 10, queuedPosts: 2, revokedAt: null, revokedBy: null })
    expect(fb.signedBy).toEqual({ id: org.ownerId, name: '老板' })
    expect(fb.scope).toEqual({ allowAiImages: false })
    expect(fb.limits).toEqual({})
    expect(fb.validFrom).toBeTruthy()
    expect(fb.signedAt).toBeTruthy()
    const lapsed = list.find((x) => x.id === g.lapsed)
    expect(lapsed.status).toBe('EXPIRED')
    expect(lapsed.daysLeft).toBeNull()
    const rev = list.find((x) => x.id === g.revoked)
    expect(rev.status).toBe('REVOKED')
    expect(rev.daysLeft).toBeNull()
    expect(rev.revokedBy).toEqual({ id: admin.userId, name: '管理员甲' })
    expect(rev.revokeReason).toBe('不想发了')
    expect(rev.revokedAt).toBeTruthy()
    expect(list.find((x) => x.id === g.pin).daysLeft).toBe(89)
  })
})

describe('14 grantPrereqs / acceptSocialTerms', () => {
  let t0: Org
  let t1: Org

  beforeAll(async () => {
    await ensureTerms()
    t0 = await seedOrg({ trust: 'T0', terms: false })
    t1 = await seedOrg({ terms: false })
  })

  it('T0：trustOk 为 false；当前版本、未接受', async () => {
    const p = (await grantPrereqs(t.db, sess(t0.owner))) as Any
    expect(p).toMatchObject({ trustLevel: 'T0', trustOk: false, termsVersion: TERMS_V1, termsAccepted: false })
  })

  it('acceptSocialTerms：接受当前版本（accepted_by 本人），写 legal.accept；重放 invalid_transition、只一条', async () => {
    const admin = await addMember(t1, 'ADMIN')
    await acceptSocialTerms(t.db, sess(admin))
    const r = await rows(`SELECT * FROM legal_acceptance WHERE tenant_id = $1 AND doc_type = 'SOCIAL_AUTOMATION'`, [t1.tenantId])
    expect(r).toHaveLength(1)
    expect(r[0]!.doc_version).toBe(TERMS_V1)
    expect(r[0]!.accepted_by).toBe(admin.userId)
    expect(((await grantPrereqs(t.db, sess(t1.owner))) as Any).termsAccepted).toBe(true)
    await expectAppError(acceptSocialTerms(t.db, sess(t1.owner)), 'invalid_transition')
    expect(await rows(`SELECT 1 FROM legal_acceptance WHERE tenant_id = $1`, [t1.tenantId])).toHaveLength(1)
    const au = await auditsIn(t1.tenantId, 'legal.accept')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(admin.userId)
  })

  it('跨租户：别的租户的接受不算数', async () => {
    expect(((await grantPrereqs(t.db, sess(t0.owner))) as Any).termsAccepted).toBe(false)
  })
})

describe('14 signGrant', () => {
  let org: Org

  beforeAll(async () => {
    org = await seedOrg()
  })

  it('签署：action、scope_key、scope、limits、有效期、签署人；写 autopilot.grant（平台、天数）', async () => {
    const admin = await addMember(org, 'ADMIN')
    const id = (await signGrant(t.db, sess(admin), {
      platform: 'FACEBOOK',
      days: 30,
      weeklyMax: 5,
      promoShareMax: 0.25,
      mediaTypes: ['SINGLE_IMAGE', 'SHORT_VIDEO'],
      languages: ['en', 'es-MX'],
      allowAiImages: true,
    })) as string
    expect(id).toMatch(UUID_RE)
    const r = await grantRow(id)
    expect(r).toMatchObject({ tenant_id: org.tenantId, action: 'social.post', scope_key: 'FACEBOOK', status: 'ACTIVE', signed_by: admin.userId })
    expect(r!.scope).toEqual({ mediaTypes: ['SINGLE_IMAGE', 'SHORT_VIDEO'], languages: ['en', 'es-MX'], allowAiImages: true })
    expect(r!.limits).toEqual({ weeklyMax: 5, promoShareMax: 0.25 })
    expect(Math.abs(ms(r!.valid_until) - (Date.now() + 30 * DAY))).toBeLessThan(120_000)
    const au = await auditOf(id, 'autopilot.grant')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(admin.userId)
    expect(au[0]!.m).toContain('FACEBOOK')
    expect(au[0]!.m).toContain('30')
  })

  it('没给的可选项：limits 不写键，allowAiImages 为 false', async () => {
    const id = (await signGrant(t.db, sess(org.owner), { platform: 'LINKEDIN', days: 90, allowAiImages: false })) as string
    const r = await grantRow(id)
    expect(r!.limits).toEqual({})
    expect((r!.scope as Any).allowAiImages).toBe(false)
    expect(Math.abs(ms(r!.valid_until) - (Date.now() + 90 * DAY))).toBeLessThan(120_000)
  })

  it('同平台已有重叠的生效授权：conflict，不多出一份', async () => {
    await expectAppError(signGrant(t.db, sess(org.owner), { platform: 'FACEBOOK', days: 10, allowAiImages: false }), 'conflict')
    const n = await one(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1 AND scope_key = 'FACEBOOK'`, [org.tenantId])
    expect(n!.n).toBe(1)
  })

  it('入参校验：invalid_input，什么都不写', async () => {
    const bad: Any[] = [
      { platform: 'MYSPACE', days: 30, allowAiImages: false },
      { platform: 'PINTEREST', days: 0, allowAiImages: false },
      { platform: 'PINTEREST', days: 91, allowAiImages: false },
      { platform: 'PINTEREST', days: 1.5, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, weeklyMax: 0, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, weeklyMax: 22, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, promoShareMax: 0.6, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, promoShareMax: 0.333, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, promoShareMax: -0.1, allowAiImages: false },
      { platform: 'PINTEREST', days: 30, mediaTypes: [], allowAiImages: false },
      { platform: 'PINTEREST', days: 30, mediaTypes: ['GIF'], allowAiImages: false },
      { platform: 'PINTEREST', days: 30, languages: ['english'], allowAiImages: false },
      { platform: 'PINTEREST', days: 30, languages: Array.from({ length: 16 }, (_, i) => `l${String.fromCharCode(97 + i)}`), allowAiImages: false },
      { platform: 'PINTEREST', days: 30, allowAiImages: 'yes' },
    ]
    for (const input of bad) {
      const err = await caught(signGrant(t.db, sess(org.owner), input))
      expect(err, JSON.stringify(input)).toBeInstanceOf(AppError)
      expect((err as AppError).code, JSON.stringify(input)).toBe('invalid_input')
    }
    const n = await one(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1 AND scope_key = 'PINTEREST'`, [org.tenantId])
    expect(n!.n).toBe(0)
  })

  it('信任等级不够（T0）：precondition_failed', async () => {
    const t0 = await seedOrg({ trust: 'T0' })
    await expectAppError(signGrant(t.db, sess(t0.owner), { platform: 'FACEBOOK', days: 30, allowAiImages: false }), 'precondition_failed')
    expect(await rows(`SELECT 1 FROM autopilot_grant WHERE tenant_id = $1`, [t0.tenantId])).toHaveLength(0)
  })

  it('没接受条款（T1）：precondition_failed', async () => {
    const noTerms = await seedOrg({ terms: false })
    await expectAppError(signGrant(t.db, sess(noTerms.owner), { platform: 'FACEBOOK', days: 30, allowAiImages: false }), 'precondition_failed')
    expect(await rows(`SELECT 1 FROM autopilot_grant WHERE tenant_id = $1`, [noTerms.tenantId])).toHaveLength(0)
  })
})

describe('14 revokeGrant', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let li: Acc

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    li = await seedAccount(org, 'LINKEDIN')
  })

  it('撤销：排队帖子（GATE_PASSED、SCHEDULED）以 GRANT_ENDED 取消并返回数量；别的授权与其他状态不动；写 autopilot.revoke；重放 invalid_transition', async () => {
    const admin = await addMember(org, 'ADMIN')
    const g = await seedGrant(org, 'FACEBOOK')
    const gl = await seedGrant(org, 'LINKEDIN')
    const q1 = await seedPost(org, fb, { grantId: g })
    const q2 = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    const pub = await seedPost(org, fb, { status: 'PUBLISHED', grantId: g })
    const draft = await seedPost(org, fb, { status: 'GENERATED' })
    const keep = await seedPost(org, li, { status: 'SCHEDULED', grantId: gl })
    const r = (await revokeGrant(t.db, sess(admin), g, '暂停合作')) as Any
    expect(r.cancelledPosts).toBe(2)
    const row = await grantRow(g)
    expect(row!.status).toBe('REVOKED')
    expect(row!.revoked_by).toBe(admin.userId)
    expect(row!.revoke_reason).toBe('暂停合作')
    for (const id of [q1, q2]) {
      expect((await postRow(id))!.status).toBe('CANCELLED')
      expect((await postRow(id))!.cancel_reason).toBe('GRANT_ENDED')
    }
    expect((await postRow(pub))!.status).toBe('PUBLISHED')
    expect((await postRow(draft))!.status).toBe('GENERATED')
    expect((await postRow(keep))!.status).toBe('SCHEDULED')
    expect((await grantRow(gl))!.status).toBe('ACTIVE')
    await expectAppError(revokeGrant(t.db, sess(admin), g), 'invalid_transition')
    const au = await auditOf(g, 'autopilot.revoke')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(admin.userId)
  })

  it('reason 超过 500 字：invalid_input，授权仍生效', async () => {
    const g = await seedGrant(org, 'PINTEREST')
    await expectAppError(revokeGrant(t.db, sess(org.owner), g, 'x'.repeat(501)), 'invalid_input')
    expect((await grantRow(g))!.status).toBe('ACTIVE')
    await revokeGrant(t.db, sess(org.owner), g)
    expect((await grantRow(g))!.status).toBe('REVOKED')
  })

  it('已过期（存为 EXPIRED，或存为 ACTIVE 但已过 valid_until）：invalid_transition', async () => {
    const g1 = await seedGrant(org, 'YOUTUBE', { storedExpired: true })
    const g2 = await seedGrant(org, 'THREADS', { expired: true })
    await expectAppError(revokeGrant(t.db, sess(org.owner), g1), 'invalid_transition')
    await expectAppError(revokeGrant(t.db, sess(org.owner), g2), 'invalid_transition')
    expect((await grantRow(g1))!.status).toBe('EXPIRED')
    expect((await grantRow(g2))!.status).toBe('ACTIVE')
  })

  it('跨租户、不存在：not_found，别人的授权与帖子不变', async () => {
    const og = await seedGrant(other, 'FACEBOOK')
    const op = await seedPost(other, await seedAccount(other, 'FACEBOOK'), { grantId: og })
    await expectAppError(revokeGrant(t.db, sess(org.owner), og), 'not_found')
    expect((await grantRow(og))!.status).toBe('ACTIVE')
    expect((await postRow(op))!.status).toBe('GATE_PASSED')
    await expectAppError(revokeGrant(t.db, sess(org.owner), randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 15. 自主度

describe('15 getAutonomy / setAutonomy', () => {
  let org: Org
  let other: Org

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
  })

  it('没有设定行：按 core 的 ACTION_AUTONOMY 给默认', async () => {
    const list = (await getAutonomy(t.db, sess(org.owner))) as Any[]
    const by = Object.fromEntries(list.map((x) => [x.action, x]))
    expect(Object.keys(by).sort()).toEqual(['social.post', 'social.post_tiktok'])
    expect(by['social.post']).toMatchObject({ level: 'L2', default: 'L2', max: 'L2' })
    expect(by['social.post_tiktok']).toMatchObject({ level: 'L1', default: 'L1', max: 'L1' })
  })

  it('超过上限或不认识：invalid_input；不是这两个动作：invalid_input', async () => {
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'social.post_tiktok', 'L2'), 'invalid_input')
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'social.post', 'L3' as Any), 'invalid_input')
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'site.publish_fact_sync' as Any, 'L1'), 'invalid_input')
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'fact.confirm' as Any, 'L0'), 'invalid_input')
    expect(await rows(`SELECT 1 FROM autonomy_setting WHERE tenant_id = $1`, [org.tenantId])).toHaveLength(0)
  })

  it('与当前（默认）相同：invalid_transition', async () => {
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'social.post', 'L2'), 'invalid_transition')
    await expectAppError(setAutonomy(t.db, sess(org.owner), 'social.post_tiktok', 'L1'), 'invalid_transition')
  })

  it('没有行就插、有行就改（updated_by 本人），写 autonomy.set；同值重放 invalid_transition', async () => {
    const admin = await addMember(org, 'ADMIN')
    await setAutonomy(t.db, sess(admin), 'social.post', 'L1')
    let row = await one(`SELECT * FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [org.tenantId])
    expect(row!.level).toBe('L1')
    expect(row!.updated_by).toBe(admin.userId)
    await expectAppError(setAutonomy(t.db, sess(admin), 'social.post', 'L1'), 'invalid_transition')
    await setAutonomy(t.db, sess(org.owner), 'social.post', 'L0')
    row = await one(`SELECT * FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [org.tenantId])
    expect(row!.level).toBe('L0')
    expect(row!.updated_by).toBe(org.ownerId)
    await setAutonomy(t.db, sess(org.owner), 'social.post_tiktok', 'L0')
    const n = await one(`SELECT count(*)::int AS n FROM autonomy_setting WHERE tenant_id = $1`, [org.tenantId])
    expect(n!.n).toBe(2)
    const list = (await getAutonomy(t.db, sess(org.owner))) as Any[]
    const by = Object.fromEntries(list.map((x) => [x.action, x]))
    expect(by['social.post']).toMatchObject({ level: 'L0', default: 'L2', max: 'L2' })
    expect(by['social.post_tiktok']).toMatchObject({ level: 'L0', default: 'L1', max: 'L1' })
    const au = await auditsIn(org.tenantId, 'autonomy.set')
    expect(au).toHaveLength(3)
    expect(au[0]!.actor_id).toBe(admin.userId)
  })

  it('跨租户：别的租户仍是默认', async () => {
    const list = (await getAutonomy(t.db, sess(other.owner))) as Any[]
    expect(list.find((x) => x.action === 'social.post').level).toBe('L2')
  })
})

// ---------------------------------------------------------------- 16. 一键停止

describe('16 automationStatus / pauseAutomation / resumeAutomation', () => {
  let org: Org
  let other: Org
  let editor: Member

  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    editor = await addMember(org, 'EDITOR', { name: '小编乙' })
  })

  it('初始：没人停', async () => {
    expect(await automationStatus(t.db, sess(org.owner))).toEqual({ pausedBy: null, pauses: [] })
  })

  it('编辑暂停全部：返回 id，pausedBy 为 TENANT，pauses 列出（操作人 id 与名字）；写 automation.pause', async () => {
    const id = (await pauseAutomation(t.db, sess(editor), { scope: 'ALL', reason: '先停一下' })) as string
    expect(id).toMatch(UUID_RE)
    const row = await switchRow(id)
    expect(row).toMatchObject({ tenant_id: org.tenantId, scope: 'ALL', paused_by_type: 'TENANT', paused_by: editor.userId, reason: '先停一下' })
    const s = (await automationStatus(t.db, sess(org.owner))) as Any
    expect(s.pausedBy).toBe('TENANT')
    expect(s.pauses).toHaveLength(1)
    expect(s.pauses[0]).toMatchObject({ id, scope: 'ALL', pausedBy: { id: editor.userId, name: '小编乙' }, reason: '先停一下' })
    expect(s.pauses[0].pausedAt).toBeTruthy()
    const au = await auditOf(id, 'automation.pause')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(editor.userId)
  })

  it('同一范围已在暂停中：conflict，不多出一行；另一个范围可以', async () => {
    await expectAppError(pauseAutomation(t.db, sess(org.owner), { scope: 'ALL' }), 'conflict')
    const n = await one(`SELECT count(*)::int AS n FROM automation_switch WHERE tenant_id = $1 AND scope = 'ALL' AND resumed_at IS NULL`, [org.tenantId])
    expect(n!.n).toBe(1)
    const id2 = (await pauseAutomation(t.db, sess(org.owner), { scope: 'social.post' })) as string
    expect((await switchRow(id2))!.scope).toBe('social.post')
    const s = (await automationStatus(t.db, sess(org.owner))) as Any
    expect(s.pauses).toHaveLength(2)
  })

  it('入参校验：别的范围、原因超长 invalid_input', async () => {
    await expectAppError(pauseAutomation(t.db, sess(org.owner), { scope: 'site.publish' as Any }), 'invalid_input')
    await expectAppError(pauseAutomation(t.db, sess(org.owner), { scope: 'social.post', reason: 'x'.repeat(501) }), 'invalid_input')
  })

  it('恢复：所有者恢复商户按的，写 automation.resume；重放 invalid_transition、审计只一条；编辑恢复 forbidden', async () => {
    const s0 = (await automationStatus(t.db, sess(org.owner))) as Any
    const all = s0.pauses.find((p: Any) => p.scope === 'ALL').id as string
    const sp = s0.pauses.find((p: Any) => p.scope === 'social.post').id as string
    await expectAppError(resumeAutomation(t.db, sess(editor), all), 'forbidden')
    await resumeAutomation(t.db, sess(org.owner), all)
    const row = await switchRow(all)
    expect(row!.resumed_at).not.toBeNull()
    expect(row!.resumed_by).toBe(org.ownerId)
    await expectAppError(resumeAutomation(t.db, sess(org.owner), all), 'invalid_transition')
    const au = await auditOf(all, 'automation.resume')
    expect(au).toHaveLength(1)
    expect(au[0]!.actor_id).toBe(org.ownerId)
    // social.post 仍停着
    const s1 = (await automationStatus(t.db, sess(org.owner))) as Any
    expect(s1.pausedBy).toBe('TENANT')
    expect(s1.pauses.map((p: Any) => p.id)).toEqual([sp])
    await resumeAutomation(t.db, sess(org.owner), sp)
    expect(await automationStatus(t.db, sess(org.owner))).toEqual({ pausedBy: null, pauses: [] })
    // 恢复后可以再停
    const again = (await pauseAutomation(t.db, sess(org.owner), { scope: 'ALL' })) as string
    expect(again).not.toBe(all)
    await resumeAutomation(t.db, sess(org.owner), again)
  })

  it('平台按的：pausedBy 为 PLATFORM，不列在 pauses 里；商户恢复 forbidden，库里不变', async () => {
    const pid = (await one(
      `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, reason) VALUES ($1, 'social.post', 'PLATFORM', '平台风控') RETURNING id`,
      [org.tenantId],
    ))!.id as string
    const s = (await automationStatus(t.db, sess(org.owner))) as Any
    expect(s.pausedBy).toBe('PLATFORM')
    expect(s.pauses.map((p: Any) => p.id)).not.toContain(pid)
    await expectAppError(resumeAutomation(t.db, sess(org.owner), pid), 'forbidden')
    expect((await switchRow(pid))!.resumed_at).toBeNull()
    // 商户在平台停着的时候自己再按“暂停 social.post”不算重复（是另一方）
    const own = (await pauseAutomation(t.db, sess(org.owner), { scope: 'social.post' })) as string
    expect(((await automationStatus(t.db, sess(org.owner))) as Any).pausedBy).toBe('PLATFORM')
    await resumeAutomation(t.db, sess(org.owner), own)
    await asPlat((q) => q(`UPDATE automation_switch SET resumed_at = now() WHERE id = $1`, [pid]))
  })

  it('跨租户：别的租户的暂停恢复不了（not_found 或 invalid_transition），也看不到', async () => {
    const oid = (await pauseAutomation(t.db, sess(other.owner), { scope: 'ALL' })) as string
    await expectAppError(resumeAutomation(t.db, sess(org.owner), oid), ['not_found', 'invalid_transition'])
    expect((await switchRow(oid))!.resumed_at).toBeNull()
    const s = (await automationStatus(t.db, sess(org.owner))) as Any
    expect(s.pausedBy).toBeNull()
    expect(s.pauses).toEqual([])
    await expectAppError(resumeAutomation(t.db, sess(org.owner), randomUUID()), ['not_found', 'invalid_transition'])
  })
})

// ---------------------------------------------------------------- 17. postsToConfirmCount

describe('17 postsToConfirmCount', () => {
  it('等于本租户闸门通过的帖子数；确认、取消后减少；不含别的租户', async () => {
    const org = await seedOrg()
    const other = await seedOrg()
    const fb = await seedAccount(org, 'FACEBOOK')
    const g = await seedGrant(org, 'FACEBOOK')
    expect(Number(await postsToConfirmCount(t.db, sess(org.owner)))).toBe(0)
    const a = await seedPost(org, fb, { grantId: g })
    const b = await seedPost(org, fb, { grantId: g })
    await seedPost(org, fb, { grantId: g })
    await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    await seedPost(org, fb, { status: 'GENERATED' })
    await seedPost(other, await seedAccount(other, 'FACEBOOK'), {})
    expect(Number(await postsToConfirmCount(t.db, sess(org.owner)))).toBe(3)
    await confirmPost(t.db, sess(org.owner), a, {})
    await cancelPost(t.db, sess(org.owner), b)
    expect(Number(await postsToConfirmCount(t.db, sess(org.owner)))).toBe(1)
    expect(Number(await postsToConfirmCount(t.db, sess(other.owner)))).toBe(1)
  })
})

// ---------------------------------------------------------------- 令牌：所有返回值

describe('令牌列不出现在任何返回值里', () => {
  it('自建直连账号（库里有密文）：账号、日历、帖子列表、详情、授权、能力都不带令牌', async () => {
    const org = await seedOrg()
    const acc = await seedAccount(org, 'THREADS', { direct: true })
    const g = await seedGrant(org, 'THREADS')
    const id = await seedPost(org, acc, { grantId: g })
    const s = sess(org.owner)
    const outs = [
      await listSocialAccounts(t.db, s, { includeDisconnected: true }),
      await planCalendar(t.db, s, {}),
      await listPosts(t.db, s, {}),
      await getPost(t.db, s, id),
      await listGrants(t.db, s),
      await marketingCapabilities(t.db, s),
      await automationStatus(t.db, s),
    ]
    for (const o of outs) expectNoTokens(o, [acc.tokenHex!])
    const r = (await disconnectAccount(t.db, s, acc.id)) as Any
    expectNoTokens(r, [acc.tokenHex!])
    expect((await accRow(acc.id))!.at_hex).toBeNull()
  })
})

// ---------------------------------------------------------------- 条款换新版本（影响全库，必须最后跑）

describe('14 条款换新版本后要重新接受（最后跑）', () => {
  it('新版本生效：已接受旧版的租户 termsAccepted 变 false，签授权 precondition_failed；接受新版后可签', async () => {
    const org = await seedOrg()
    expect(((await grantPrereqs(t.db, sess(org.owner))) as Any).termsAccepted).toBe(true)
    await asPlat((q) =>
      q(
        `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES ('SOCIAL_AUTOMATION', $1, now() - interval '1 minute', true)`,
        [TERMS_V2],
      ),
    )
    const p = (await grantPrereqs(t.db, sess(org.owner))) as Any
    expect(p.termsVersion).toBe(TERMS_V2)
    expect(p.termsAccepted).toBe(false)
    await expectAppError(signGrant(t.db, sess(org.owner), { platform: 'X', days: 7, allowAiImages: false }), 'precondition_failed')
    await acceptSocialTerms(t.db, sess(org.owner))
    const r = await rows(`SELECT doc_version FROM legal_acceptance WHERE tenant_id = $1 AND doc_type = 'SOCIAL_AUTOMATION' ORDER BY accepted_at`, [
      org.tenantId,
    ])
    expect(r.map((x) => x.doc_version)).toEqual([TERMS_V1, TERMS_V2])
    const id = (await signGrant(t.db, sess(org.owner), { platform: 'X', days: 7, allowAiImages: false })) as string
    expect(id).toMatch(UUID_RE)
  })
})
