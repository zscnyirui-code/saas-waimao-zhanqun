// ADM-MKT 安全预审修复的回归测试（规格 docs/engineering/adm-mkt-spec.md 第 A 节 12、13、14；预审 C1、P2）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 锁定的行为：
// 1. cancelPost：帖子有一条 SENDING 的发布尝试时 conflict，帖子不变、不写 social_post.cancel 审计；
//    只有已失败（FAILED）的尝试时照常取消。
// 2. revisePost：已排期且有 SENDING 尝试的帖子 conflict，不建替代帖，原帖不变。
// 3. revokeGrant：授权照常撤销；没有 SENDING 尝试的排队帖子以 GRANT_ENDED 取消并计入 cancelledPosts；
//    有 SENDING 尝试的已排期帖子保持 SCHEDULED、不计入；审计 autopilot.revoke 的 metadata.sendingPosts 为这类帖子数（为 0 时不写该键）。
// 4. signGrant：promoShareMax 接受 0.00～0.50 的每一个两位小数（含 0.07、0.14、0.28、0.29 这类浮点乘 100 不是整数的值），
//    存进 limits.promoShareMax 的就是这个数；0.071、0.51 仍 invalid_input。
// 5. revisePost：新帖的 confirmation_required 照抄原帖（true → true，false → false）。
// 6. revisePost：原帖发布时间已过去且没给 publishAt 时 invalid_input，库里什么都不变；给了未来的 publishAt 就成功。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据的方式同锁定的 adm-mkt-marketing.test.ts：库所有者连接切到 app_platform，按真实流转直接写。
// SENDING 尝试走真实路径：帖子先到 SCHEDULED（带有效授权），账号 ACTIVE 且没暂停，再以 app_platform 插 post_attempt
// （0730 的 post_attempt_guard 只许在途建起；0965 的 post_attempt_grant 只对 app_user 生效）。失败的尝试由同一行更新为 FAILED（可重试）。
// 发布时间已过去的帖子：social_post.publish_at 没有“必须晚于现在”的约束，直接以过去的时间插入。
// 只有把租户升到 T1 时才由库所有者在事务内临时 DISABLE TRIGGER USER（企业验证流程不在本任务），其余都不关触发器。
//
// 假设（规格没写死的地方）：
// - 有 SENDING 尝试时的 conflict 判定在状态核对之后；重放第二次仍是 conflict。
// - GATE_PASSED 的帖子按数据库规则不可能有发布尝试（插尝试要求 SCHEDULED，且状态不能回退），所以第 2 条只测 SCHEDULED。
// - revokeGrant 的审计按 target_id = 授权 id 查；metadata.cancelledPosts 与返回值一致。
// - 第 6 条的“已过去”取原帖 publish_at 早于现在一小时。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cancelPost, listGrants, revisePost, revokeGrant, signGrant } from '../src/server/marketing.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据（照搬锁定测试的写法）

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Session = { tenantId: string; userId: string }
type Platform = 'FACEBOOK' | 'INSTAGRAM' | 'LINKEDIN' | 'PINTEREST' | 'YOUTUBE' | 'TIKTOK' | 'X' | 'THREADS'
type PostStatus = 'PLANNED' | 'GENERATED' | 'GATE_PASSED' | 'SCHEDULED'

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']
const TERMS_V1 = 'mkt-2026.12'
const DAY = 86_400_000
const HOUR = 3_600_000

const tag = () => randomBytes(4).toString('hex')
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString()
const ms = (v: unknown) => new Date(v as string).getTime()
function mondayOf(d: Date): string {
  const diff = (d.getUTCDay() + 6) % 7
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff)).toISOString().slice(0, 10)
}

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

/** 临时关掉若干表的用户触发器，以 app_platform 直接写（只用于把租户升到 T1） */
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
  owner: Session
  conn?: string
  plans: Map<string, string>
}

/** 新租户：升到 T1 并接受当前版本的 SOCIAL_AUTOMATION */
async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0')`,
      [tenantId, `mr-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
  })
  await forced(['tenant'], (q) => q(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1`, [tenantId]))
  await ensureTerms()
  await asPlat((q) =>
    q(`INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1, 'SOCIAL_AUTOMATION', $2, $3)`, [tenantId, TERMS_V1, ownerId]),
  )
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId }, plans: new Map() }
}

async function connectionOf(org: Org): Promise<string> {
  if (org.conn) return org.conn
  const r = await one(`INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ($1, 'BUNDLE_SOCIAL', $2) RETURNING id`, [
    org.tenantId,
    `team-${tag()}`,
  ])
  org.conn = r!.id as string
  return org.conn
}

interface Acc {
  id: string
  platform: Platform
}
async function seedAccount(org: Org, platform: Platform): Promise<Acc> {
  const id = randomUUID()
  const conn = await connectionOf(org)
  await asPlat(async (q) => {
    await q(
      `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, display_name, tiktok_post_mode, connected_by)
       VALUES ($1, $2, $3, 'BUNDLE_SOCIAL', $4, $5, $6, $7, $8)`,
      [
        id,
        org.tenantId,
        conn,
        platform,
        `ext-${tag()}-${tag()}`,
        `${platform.toLowerCase()}-page-${tag()}`,
        platform === 'TIKTOK' ? 'CONSENT_PREVIEW' : null,
        org.ownerId,
      ],
    )
    await q(`UPDATE social_account SET status = 'ACTIVE' WHERE id = $1`, [id])
  })
  return { id, platform }
}

async function planOf(org: Org, weekStart: string): Promise<string> {
  const have = org.plans.get(weekStart)
  if (have) return have
  const id = randomUUID()
  await asPlat(async (q) => {
    await q(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, $3::date)`, [id, org.tenantId, weekStart])
    await q(`UPDATE content_plan SET status = 'READY' WHERE id = $1`, [id])
  })
  org.plans.set(weekStart, id)
  return id
}

async function seedGrant(org: Org, platform: Platform): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, scope, limits, valid_from, valid_until, signed_by, signed_at)
       VALUES ($1, $2, 'social.post', $3, '{"allowAiImages":false}'::jsonb, '{}'::jsonb, now(), now() + interval '90 days', $4, now())`,
      [id, org.tenantId, platform, org.ownerId],
    ),
  )
  return id
}

interface PostSeed {
  status?: PostStatus
  publishAt?: string
  grantId?: string | null
  confirmationRequired?: boolean
}

async function insertRun(q: Q, tenantId: string, postId: string): Promise<void> {
  const runId = randomUUID()
  const rev = (await q(`SELECT content_revision FROM social_post WHERE id = $1`, [postId]))[0]!.content_revision as number
  for (const g of GATES) {
    await q(
      `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
       VALUES ($1, $2, $3, $4, $5, true, NULL, 'rules@2026.12.1')`,
      [tenantId, postId, rev, runId, g],
    )
  }
}

const ORDER: PostStatus[] = ['PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED']
async function seedPost(org: Org, acc: Acc, o: PostSeed = {}): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'GATE_PASSED'
  const plan = await planOf(org, mondayOf(new Date()))
  const reach = (s: PostStatus) => ORDER.indexOf(status) >= ORDER.indexOf(s)
  await asPlat(async (q) => {
    await q(
      `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, is_promotional, topic,
                                language, target_market, hashtags, publish_at, ai_label, confirmation_required)
       VALUES ($1, $2, $3, $4, $5, 'TEXT_ONLY', 'factory_tour', false, $6, 'en', 'US', '{led}'::text[], $7::timestamptz, false, $8)`,
      [id, org.tenantId, plan, acc.id, acc.platform, `主题-${tag()}`, o.publishAt ?? iso(3 * DAY), o.confirmationRequired ?? false],
    )
    if (reach('GENERATED')) {
      await q(
        `UPDATE social_post SET status = 'GENERATED', caption = $2, generation_model = 'caption-model-1', prompt_version = 'social.caption@3'
         WHERE id = $1`,
        [id, `Caption ${tag()}`],
      )
    }
    if (reach('GATE_PASSED')) {
      await insertRun(q, org.tenantId, id)
      await q(`UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = $2 WHERE id = $1`, [id, o.grantId ?? null])
    }
    if (reach('SCHEDULED')) await q(`UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [id])
  })
  return id
}

/** 发布工作流开始发一次：以 app_platform 插一条在途（SENDING）的尝试 */
async function startAttempt(org: Org, postId: string, attemptNo = 1): Promise<void> {
  await asPlat((q) =>
    q(`INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, $3, 'BUNDLE_SOCIAL')`, [org.tenantId, postId, attemptNo]),
  )
}
/** 这次尝试以可重试的失败结束 */
async function failAttempt(postId: string, attemptNo = 1): Promise<void> {
  await asPlat((q) =>
    q(`UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'provider_error' WHERE post_id = $1 AND attempt_no = $2`, [postId, attemptNo]),
  )
}

const postRow = (id: string) => one(`SELECT * FROM social_post WHERE id = $1`, [id])
const grantRow = (id: string) => one(`SELECT * FROM autopilot_grant WHERE id = $1`, [id])
const replacementsOf = (id: string) => rows(`SELECT * FROM social_post WHERE replaces_post_id = $1`, [id])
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
async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await caught(p)
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

// ---------------------------------------------------------------- 1. cancelPost 与在途的发布尝试

describe('1 cancelPost：有在途的发布尝试时不许取消', () => {
  let org: Org
  let other: Org
  let fb: Acc
  let grant: string
  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    grant = await seedGrant(org, 'FACEBOOK')
  })

  it('第一次尝试在途：conflict，帖子仍是 SCHEDULED、没有取消原因与取消人，不写 social_post.cancel；重放仍被拒', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id)
    const before = await postRow(id)
    await expectAppError(cancelPost(t.db, org.owner, id), 'conflict')
    await expectAppError(cancelPost(t.db, org.owner, id), 'conflict')
    const after = await postRow(id)
    expect(after!.status).toBe('SCHEDULED')
    expect(after!.cancel_reason).toBeNull()
    expect(after!.cancelled_at).toBeNull()
    expect(after!.cancelled_by).toBeNull()
    expect(ms(after!.updated_at)).toBe(ms(before!.updated_at))
    expect(await auditOf(id, 'social_post.cancel')).toHaveLength(0)
    const att = await one(`SELECT status FROM post_attempt WHERE post_id = $1`, [id])
    expect(att!.status).toBe('SENDING')
  })

  it('上一次失败后重试在途（第 2 次 SENDING）：仍 conflict', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id, 1)
    await failAttempt(id, 1)
    await startAttempt(org, id, 2)
    await expectAppError(cancelPost(t.db, org.owner, id), 'conflict')
    expect((await postRow(id))!.status).toBe('SCHEDULED')
    expect(await auditOf(id, 'social_post.cancel')).toHaveLength(0)
  })

  it('只有已失败的尝试：照常取消（MERCHANT），审计一条；重放 invalid_transition，仍只有一条审计', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id)
    await failAttempt(id)
    await cancelPost(t.db, org.owner, id)
    const after = await postRow(id)
    expect(after!.status).toBe('CANCELLED')
    expect(after!.cancel_reason).toBe('MERCHANT')
    expect(after!.cancelled_by).toBe(org.ownerId)
    await expectAppError(cancelPost(t.db, org.owner, id), 'invalid_transition')
    const au = await auditOf(id, 'social_post.cancel')
    expect(au).toHaveLength(1)
    expect(au[0]!.tenant_id).toBe(org.tenantId)
    expect(au[0]!.actor_id).toBe(org.ownerId)
  })

  it('没有任何尝试的已排期帖子：照常取消', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await cancelPost(t.db, org.owner, id)
    expect((await postRow(id))!.status).toBe('CANCELLED')
    expect(await auditOf(id, 'social_post.cancel')).toHaveLength(1)
  })

  it('跨租户：别的租户取消这条在途帖子 not_found，库里不变', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id)
    await expectAppError(cancelPost(t.db, other.owner, id), 'not_found')
    expect((await postRow(id))!.status).toBe('SCHEDULED')
    expect(await auditOf(id, 'social_post.cancel')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- 2. revisePost 与在途的发布尝试

describe('2 revisePost：有在途的发布尝试时不许修改', () => {
  let org: Org
  let fb: Acc
  let grant: string
  beforeAll(async () => {
    org = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    grant = await seedGrant(org, 'FACEBOOK')
  })

  it('已排期且在途：conflict，不建替代帖，原帖仍是 SCHEDULED，不写 social_post.revise；重放仍被拒', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id)
    const before = await postRow(id)
    const postsBefore = await one(`SELECT count(*)::int AS n FROM social_post WHERE tenant_id = $1`, [org.tenantId])
    await expectAppError(revisePost(t.db, org.owner, id, { caption: '在途时修改' }), 'conflict')
    await expectAppError(revisePost(t.db, org.owner, id, { caption: '在途时修改' }), 'conflict')
    const after = await postRow(id)
    expect(after!.status).toBe('SCHEDULED')
    expect(after!.cancel_reason).toBeNull()
    expect(after!.caption).toBe(before!.caption)
    expect(await replacementsOf(id)).toHaveLength(0)
    const postsAfter = await one(`SELECT count(*)::int AS n FROM social_post WHERE tenant_id = $1`, [org.tenantId])
    expect(postsAfter!.n).toBe(postsBefore!.n)
    expect(await auditsIn(org.tenantId, 'social_post.revise')).toHaveLength(0)
  })

  it('只有已失败的尝试：照常修改，原帖 REPLACED，新帖 PLANNED 指向原帖', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant })
    await startAttempt(org, id)
    await failAttempt(id)
    const nid = (await revisePost(t.db, org.owner, id, { caption: '失败后修改' })) as string
    const orig = await postRow(id)
    expect(orig!.status).toBe('CANCELLED')
    expect(orig!.cancel_reason).toBe('REPLACED')
    const n = await postRow(nid)
    expect(n!.status).toBe('PLANNED')
    expect(n!.replaces_post_id).toBe(id)
    expect(n!.caption).toBe('失败后修改')
  })
})

// ---------------------------------------------------------------- 3. revokeGrant 跳过在途的帖子

describe('3 revokeGrant：在途的帖子不取消、不计数，审计记 sendingPosts', () => {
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

  it('撤销：授权 REVOKED；无在途的排队帖子以 GRANT_ENDED 取消并计数；在途的保持 SCHEDULED；别的授权不受影响；重放 invalid_transition', async () => {
    const g = await seedGrant(org, 'FACEBOOK')
    const gl = await seedGrant(org, 'LINKEDIN')
    const gp = await seedPost(org, fb, { status: 'GATE_PASSED', grantId: g })
    const sch = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    const failedOnly = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    await startAttempt(org, failedOnly)
    await failAttempt(failedOnly)
    const sending = await seedPost(org, fb, { status: 'SCHEDULED', grantId: g })
    await startAttempt(org, sending)
    const otherGrant = await seedPost(org, li, { status: 'SCHEDULED', grantId: gl })

    // 跨租户先试一次：not_found，什么都不变
    await expectAppError(revokeGrant(t.db, other.owner, g, '越权'), 'not_found')
    expect((await grantRow(g))!.status).toBe('ACTIVE')
    expect((await postRow(sch))!.status).toBe('SCHEDULED')

    const r: Any = await revokeGrant(t.db, org.owner, g, '暂停合作')
    expect(r.cancelledPosts).toBe(3)

    const gr = await grantRow(g)
    expect(gr!.status).toBe('REVOKED')
    expect(gr!.revoked_by).toBe(org.ownerId)
    for (const id of [gp, sch, failedOnly]) {
      const p = await postRow(id)
      expect(p!.status, id).toBe('CANCELLED')
      expect(p!.cancel_reason, id).toBe('GRANT_ENDED')
    }
    const s = await postRow(sending)
    expect(s!.status).toBe('SCHEDULED')
    expect(s!.cancel_reason).toBeNull()
    expect((await one(`SELECT status FROM post_attempt WHERE post_id = $1`, [sending]))!.status).toBe('SENDING')
    expect((await postRow(otherGrant))!.status).toBe('SCHEDULED')
    expect((await grantRow(gl))!.status).toBe('ACTIVE')

    const au = await auditOf(g, 'autopilot.revoke')
    expect(au).toHaveLength(1)
    const m = meta(au[0]!)
    expect(m.sendingPosts).toBe(1)
    expect(m.cancelledPosts).toBe(3)
    expect(au[0]!.tenant_id).toBe(org.tenantId)
    expect(au[0]!.actor_id).toBe(org.ownerId)

    // listGrants 的 queuedPosts 只剩那条在途的
    const lg: Any[] = await listGrants(t.db, org.owner)
    expect(lg.find((x) => x.id === g)?.queuedPosts).toBe(1)

    await expectAppError(revokeGrant(t.db, org.owner, g), 'invalid_transition')
    expect(await auditOf(g, 'autopilot.revoke')).toHaveLength(1)
    expect((await postRow(sending))!.status).toBe('SCHEDULED')
  })

  it('两条在途：sendingPosts = 2，cancelledPosts 只算没在途的', async () => {
    const pin = await seedAccount(org, 'PINTEREST')
    const g = await seedGrant(org, 'PINTEREST')
    const a = await seedPost(org, pin, { status: 'SCHEDULED', grantId: g })
    const b = await seedPost(org, pin, { status: 'SCHEDULED', grantId: g })
    const c = await seedPost(org, pin, { status: 'GATE_PASSED', grantId: g })
    await startAttempt(org, a)
    await startAttempt(org, b)
    const r: Any = await revokeGrant(t.db, org.owner, g)
    expect(r.cancelledPosts).toBe(1)
    expect((await postRow(a))!.status).toBe('SCHEDULED')
    expect((await postRow(b))!.status).toBe('SCHEDULED')
    expect((await postRow(c))!.status).toBe('CANCELLED')
    const m = meta((await auditOf(g, 'autopilot.revoke'))[0]!)
    expect(m.sendingPosts).toBe(2)
    expect(m.cancelledPosts).toBe(1)
  })

  it('没有在途的帖子：metadata 不含 sendingPosts 键', async () => {
    const yt = await seedAccount(org, 'YOUTUBE')
    const g = await seedGrant(org, 'YOUTUBE')
    const p = await seedPost(org, yt, { status: 'SCHEDULED', grantId: g })
    const r: Any = await revokeGrant(t.db, org.owner, g)
    expect(r.cancelledPosts).toBe(1)
    expect((await postRow(p))!.status).toBe('CANCELLED')
    const m = meta((await auditOf(g, 'autopilot.revoke'))[0]!)
    expect(m.cancelledPosts).toBe(1)
    expect(Object.hasOwn(m, 'sendingPosts')).toBe(false)
  })
})

// ---------------------------------------------------------------- 4. signGrant 的 promoShareMax 两位小数

describe('4 signGrant：promoShareMax 接受 0.00～0.50 的每个两位小数', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  const grantsIn = async (tenantId: string) => (await one(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1`, [tenantId]))!.n as number

  it('含 0.07、0.14、0.28、0.29 在内的 51 个值都能签，存进 limits.promoShareMax 的就是这个数', async () => {
    const rejected: number[] = []
    const mismatched: [number, unknown][] = []
    for (let i = 0; i <= 50; i++) {
      const v = Number((i / 100).toFixed(2))
      const err = await caught(signGrant(t.db, org.owner, { platform: 'FACEBOOK', days: 30, promoShareMax: v, allowAiImages: false }))
      if (err) {
        rejected.push(v)
        continue
      }
      const g = await one(`SELECT id, limits FROM autopilot_grant WHERE tenant_id = $1 AND status = 'ACTIVE' AND scope_key = 'FACEBOOK'`, [org.tenantId])
      const limits = typeof g!.limits === 'string' ? JSON.parse(g!.limits as string) : (g!.limits as Any)
      if (limits.promoShareMax !== v) mismatched.push([v, limits.promoShareMax])
      // 撤销后再签下一个，免得区间重叠
      await asPlat((q) =>
        q(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoke_reason = '换下一个值' WHERE id = $1`, [
          g!.id,
          org.ownerId,
        ]),
      )
    }
    expect(rejected, '这些两位小数被错误拒绝').toEqual([])
    expect(mismatched, '存进去的值与签署的值不同').toEqual([])
    expect(await grantsIn(org.tenantId)).toBe(51)
  }, 120_000)

  it.each([0.07, 0.14, 0.28, 0.29])('单独签 %s：成功，limits 恰为该值、审计一条', async (v) => {
    const o = await seedOrg()
    const id = (await signGrant(t.db, o.owner, { platform: 'LINKEDIN', days: 7, promoShareMax: v })) as string
    const g = await grantRow(id)
    const limits = typeof g!.limits === 'string' ? JSON.parse(g!.limits as string) : (g!.limits as Any)
    expect(limits).toEqual({ promoShareMax: v })
    expect(await auditOf(id, 'autopilot.grant')).toHaveLength(1)
  })

  it.each([0.071, 0.51, 0.505, -0.01, 0.001])('%s：invalid_input，不建授权', async (v) => {
    const o = await seedOrg()
    await expectAppError(signGrant(t.db, o.owner, { platform: 'X', days: 30, promoShareMax: v }), 'invalid_input')
    expect(await grantsIn(o.tenantId)).toBe(0)
    expect(await auditsIn(o.tenantId, 'autopilot.grant')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- 5. revisePost 照抄 confirmation_required

describe('5 revisePost：新帖照抄原帖的 confirmation_required', () => {
  let org: Org
  let fb: Acc
  beforeAll(async () => {
    org = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
  })

  it('原帖要确认（true）：新帖也是 true', async () => {
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', confirmationRequired: true })
    expect((await postRow(id))!.confirmation_required).toBe(true)
    const nid = (await revisePost(t.db, org.owner, id, { caption: '要确认的帖子改一下' })) as string
    const n = await postRow(nid)
    expect(n!.replaces_post_id).toBe(id)
    expect(n!.confirmation_required).toBe(true)
  })

  it('原帖不要确认（false）：新帖也是 false', async () => {
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', confirmationRequired: false })
    const nid = (await revisePost(t.db, org.owner, id, { caption: '不要确认的帖子改一下' })) as string
    const n = await postRow(nid)
    expect(n!.replaces_post_id).toBe(id)
    expect(n!.confirmation_required).toBe(false)
  })
})

// ---------------------------------------------------------------- 6. revisePost 与已过去的发布时间

describe('6 revisePost：原帖发布时间已过去时必须给新的 publishAt', () => {
  let org: Org
  let fb: Acc
  let grant: string
  beforeAll(async () => {
    org = await seedOrg()
    fb = await seedAccount(org, 'FACEBOOK')
    grant = await seedGrant(org, 'FACEBOOK')
  })

  async function expectUntouched(id: string, status: string) {
    const p = await postRow(id)
    expect(p!.status).toBe(status)
    expect(p!.cancel_reason).toBeNull()
    expect(await replacementsOf(id)).toHaveLength(0)
  }

  it('闸门通过、发布时间已过去、只改文案：invalid_input，库里不变、不写审计', async () => {
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', publishAt: iso(-HOUR) })
    await expectAppError(revisePost(t.db, org.owner, id, { caption: '过时了再改' }), 'invalid_input')
    await expectAppError(revisePost(t.db, org.owner, id, {}), 'invalid_input')
    await expectUntouched(id, 'GATE_PASSED')
    expect(await auditsIn(org.tenantId, 'social_post.revise')).toHaveLength(0)
  })

  it('已排期、发布时间已过去、没给 publishAt：invalid_input，库里不变', async () => {
    const id = await seedPost(org, fb, { status: 'SCHEDULED', grantId: grant, publishAt: iso(-HOUR) })
    await expectAppError(revisePost(t.db, org.owner, id, { topic: '改主题' }), 'invalid_input')
    await expectUntouched(id, 'SCHEDULED')
  })

  it('给的 publishAt 也在过去：invalid_input', async () => {
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', publishAt: iso(-HOUR) })
    await expectAppError(revisePost(t.db, org.owner, id, { publishAt: iso(-2 * HOUR) }), 'invalid_input')
    await expectUntouched(id, 'GATE_PASSED')
  })

  it('给了未来的 publishAt：成功，新帖用新时间，原帖 REPLACED，审计一条', async () => {
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', publishAt: iso(-HOUR) })
    const at = iso(2 * DAY)
    const nid = (await revisePost(t.db, org.owner, id, { publishAt: at, caption: '换个时间再发' })) as string
    const n = await postRow(nid)
    expect(n!.status).toBe('PLANNED')
    expect(n!.replaces_post_id).toBe(id)
    expect(ms(n!.publish_at)).toBe(ms(at))
    const o = await postRow(id)
    expect(o!.status).toBe('CANCELLED')
    expect(o!.cancel_reason).toBe('REPLACED')
    const au = await auditOf(nid, 'social_post.revise')
    expect(au).toHaveLength(1)
    // 重放：原帖已被替代，不再生成第二条
    await expectAppError(revisePost(t.db, org.owner, id, { publishAt: iso(3 * DAY) }), 'invalid_transition')
    expect(await replacementsOf(id)).toHaveLength(1)
  })

  it('发布时间还没到、没给 publishAt：照常修改，新帖沿用原时间', async () => {
    const at = iso(5 * DAY)
    const id = await seedPost(org, fb, { status: 'GATE_PASSED', publishAt: at })
    const nid = (await revisePost(t.db, org.owner, id, { caption: '时间没到' })) as string
    expect(ms((await postRow(nid))!.publish_at)).toBe(ms(at))
  })
})
