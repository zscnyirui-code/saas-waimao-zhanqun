// FIX-F3-AUTONOMY-GATES 验收（数据库层）：自动发帖闸门的 C2、C1、P4 与纵深防御。
//
// 期望值来自任务规格（不取自实现）：
//   C2  T1 租户里，程序会话（app_user、无 app.user_id、app.initiator = 'SYSTEM'）给“没经成员本人确认”的帖子排期：
//       social.post 自主度 L0、L1 都以 23514 被拒；L2 且本租户已确认帖子数达到 initial_confirm_count 才放行。
//       本人确认过（confirmed_at 有值）的帖子在 L0、L1 下也能排期。TikTok 帖子（platform = 'TIKTOK'）即使 social.post 为 L2、
//       确认数够，没确认也不能由程序排期（social.post_tiktok 上限 L1，R-084）；确认过可以。
//   C1  帖子有在途（SENDING）的发布尝试时不能转为 CANCELLED（P0001），状态不变；尝试已 FAILED / SUCCEEDED 或没有尝试时照常可取消。
//       登记发布尝试的触发器先对帖子加 FOR SHARE，且排在 post_attempt_grant、post_attempt_guard 之前。
//   P4  同一租户 + 动作 + scope_key 已有 ACTIVE 且区间重叠的授权时，再签一份重叠的报 23505；不重叠、不同 scope_key、别的租户都可以；
//       重叠检查取事务级咨询锁（pg_advisory_xact_lock）。
//   纵深防御  app_user 成员会话里，没有 autopilot.grant 写权限的角色（EDITOR、SALES、FINANCE、VIEWER）：签授权、插或改自主度、
//       把“前 N 条确认”从 10 改为 0（或插入时为 0）、恢复停止开关，都以 42501 被拒；OWNER、ADMIN 可以；任何成员按停止不受限；
//       改 content_plan_setting 的其他列不受限；程序会话与 app_platform 不受限。
//   不回退  没有有效授权（撤销、暂停）时排期照旧被拒；0730 的守卫（只有已排期的帖子能发）照旧；跨租户写不到。
//
// 做法：beforeAll 以 app_platform（系统员工账号）造两家 T1 租户；确认计数用的历史帖子在临时停掉用户触发器后直接写入
// （状态机造不出“闸门通过但已确认”的数据）。每条探测都在最后回滚的事务里跑，以 SET LOCAL ROLE 切角色、set_config(…, true) 交上下文。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证；并发（两个连接同时签授权、同时取消与发布）在单连接的进程内引擎里测不了，只做结构断言。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'f3a90000-0000-4000-8000-00000000000a'
const B = 'f3a90000-0000-4000-8000-00000000000b'
const U = {
  owner: 'f3a90000-1111-4000-8000-000000000001',
  admin: 'f3a90000-1111-4000-8000-000000000002',
  editor: 'f3a90000-1111-4000-8000-000000000003',
  sales: 'f3a90000-1111-4000-8000-000000000004',
  finance: 'f3a90000-1111-4000-8000-000000000005',
  viewer: 'f3a90000-1111-4000-8000-000000000006',
  bOwner: 'f3a90000-1111-4000-8000-0000000000b1',
}
const ROLE_OF: Record<string, string> = {
  owner: 'OWNER',
  admin: 'ADMIN',
  editor: 'EDITOR',
  sales: 'SALES',
  finance: 'FINANCE',
  viewer: 'VIEWER',
}
const NO_GRANT_ROLES = ['editor', 'sales', 'finance', 'viewer'] as const
const GRANT_ROLES = ['owner', 'admin'] as const

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const G = {
  aFb: 'f3a90000-6600-4000-8000-000000000001',
  aTt: 'f3a90000-6600-4000-8000-000000000002',
  bFb: 'f3a90000-6600-4000-8000-0000000000b1',
}
const CONN = { a: 'f3a90000-1100-4000-8000-00000000000a', b: 'f3a90000-1100-4000-8000-00000000000b' }
const ACC = {
  aFb: 'f3a90000-1200-4000-8000-000000000001',
  aTt: 'f3a90000-1200-4000-8000-000000000002', // TikTok 草稿箱模式：0730 的“预览同意”规则不会拦，只看 0980 的 TikTok 规则
  bFb: 'f3a90000-1200-4000-8000-0000000000b1',
}
const PLAN = { a: 'f3a90000-6000-4000-8000-00000000000a', b: 'f3a90000-6000-4000-8000-00000000000b' }
const P = {
  fb: 'f3a90000-7000-4000-8000-000000000001', // 甲 Facebook，闸门通过，未确认
  fbConf: 'f3a90000-7000-4000-8000-000000000002', // 甲 Facebook，闸门通过，成员本人已确认
  tt: 'f3a90000-7000-4000-8000-000000000003', // 甲 TikTok，闸门通过，未确认
  ttConf: 'f3a90000-7000-4000-8000-000000000004', // 甲 TikTok，闸门通过，成员本人已确认
  b: 'f3a90000-7000-4000-8000-0000000000b1', // 乙 Facebook，闸门通过，未确认（乙一条确认过的都没有）
}
const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']

let t: TestDb

class Rollback extends Error {}
async function rolledBack<R>(fn: (tx: Queryable) => Promise<R>): Promise<R> {
  let out: R | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as R
}

let sp = 0
type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string; message: string }
async function attempt(tx: Queryable, sql: string, params: unknown[] = []): Promise<Outcome> {
  const name = `f3a_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return { ok: true, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    return { ok: false, code: (e as { code?: string }).code ?? '?', message: (e as Error).message }
  }
}

async function setCtx(tx: Queryable, role: string, tenant: string, user: string, initiator: string): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query(`SET LOCAL ROLE ${role}`)
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true), set_config('app.buyer_token', '', true)`,
    [tenant, user, initiator],
  )
}
/** 程序会话：app_user、不带成员编号、发起方 SYSTEM（工作流在租户会话里自动执行） */
const asProgram = (tx: Queryable, tenant: string) => setCtx(tx, 'app_user', tenant, '', 'SYSTEM')
/** 成员本人 */
const asMember = (tx: Queryable, tenant: string, user: string) => setCtx(tx, 'app_user', tenant, user, 'MEMBER')
/** 平台角色（不带员工上下文的平台程序） */
const asPlatform = (tx: Queryable) => setCtx(tx, 'app_platform', '', '', '')

function expectCode(o: Outcome, code: string, what: string, msg?: RegExp): void {
  expect(o.ok ? 'ok（应当被拒）' : o.code, `${what}${o.ok ? '' : `（${o.message}）`}`).toBe(code)
  if (!o.ok && msg) expect(o.message, what).toMatch(msg)
}
function expectOk(o: Outcome, what: string, rows = 1): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
  if (o.ok) expect(o.rowCount, `${what}：影响行数`).toBe(rows)
}

async function postStatus(tx: Queryable, id: string): Promise<string> {
  await asPlatform(tx)
  const r = await tx.query<{ status: string }>(`SELECT status FROM social_post WHERE id = $1`, [id])
  return String(r.rows[0]?.status)
}
async function setLevel(tx: Queryable, tenant: string, action: string, level: string): Promise<void> {
  await asPlatform(tx)
  await tx.query(
    `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, action) DO UPDATE SET level = EXCLUDED.level`,
    [tenant, action, level],
  )
}
const schedule = (tx: Queryable, id: string): Promise<Outcome> => attempt(tx, `UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [id])
const cancel = (tx: Queryable, id: string): Promise<Outcome> =>
  attempt(tx, `UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = $1`, [id])
const requiresConfirmation = async (tx: Queryable, tenant: string, post: string): Promise<boolean> => {
  await asPlatform(tx)
  const r = await tx.query<{ v: boolean }>(`SELECT f_post_requires_confirmation($1, $2) AS v`, [tenant, post])
  return r.rows[0]?.v as boolean
}
/** 成员本人确认排期（成员把闸门通过的帖子改为已排期，数据库记下确认人） */
async function memberSchedule(tx: Queryable, id: string): Promise<void> {
  await asMember(tx, A, U.owner)
  expectOk(await schedule(tx, id), `造数：所有者本人确认排期 ${id}`)
}
async function startAttempt(tx: Queryable, tenant: string, post: string, no = 1): Promise<Outcome> {
  await asPlatform(tx)
  return attempt(tx, `INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ($1, $2, $3, 'BUNDLE_SOCIAL')`, [tenant, post, no])
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-f3a-a', 'F3A Lamp Co', '闸门甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-f3a-b', 'F3A Fan Co', '闸门乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `f3a-${k}@example.com`, `f3a ${k}`])
    }
    for (const [k, role] of Object.entries(ROLE_OF)) {
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [A, U[k as keyof typeof U], role])
    }
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [B, U.bOwner])

    // T1 要已通过的企业验证；签社媒授权要 T1 且接受了当前版本的社媒自动化授权书（R-062、R-066）
    await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'system:fix-f3a.seed', true)`, [SYSTEM_STAFF])
    await tx.query(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                             submitted_at, decided_at, approved_at) VALUES
         ($1, 'APPROVED', 'VN', '0319876541', 'F3A Lamp Co', 'Tran Van Den', '1 Le Loi, HCMC', now(), now(), now()),
         ($2, 'APPROVED', 'MY', '202409876541', 'F3A Fan Co', 'Lim Kipas', '2 Jalan Ampang, KL', now(), now(), now())`,
      [A, B],
    )
    await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id IN ($1, $2)`, [A, B])
    await tx.query(
      `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true)`,
    )
    await tx.query(
      `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1, 'SOCIAL_AUTOMATION', '2026-11', $2), ($3, 'SOCIAL_AUTOMATION', '2026-11', $4)`,
      [A, U.owner, B, U.bOwner],
    )
    await tx.query(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
         ($1, $4, 'social.post', 'FACEBOOK', now() + interval '60 days', $6),
         ($2, $4, 'social.post', 'TIKTOK',   now() + interval '60 days', $6),
         ($3, $5, 'social.post', 'FACEBOOK', now() + interval '60 days', $7)`,
      [G.aFb, G.aTt, G.bFb, A, B, U.owner, U.bOwner],
    )
    await tx.query(`SELECT set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`)

    await tx.query(
      `INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES ($1, $2, 'BUNDLE_SOCIAL', 'f3a-team-a'), ($3, $4, 'BUNDLE_SOCIAL', 'f3a-team-b')`,
      [CONN.a, A, CONN.b, B],
    )
    await tx.query(
      `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, tiktok_post_mode) VALUES
         ($1, $4, $6, 'BUNDLE_SOCIAL', 'FACEBOOK', 'f3a-fb-a', NULL),
         ($2, $4, $6, 'BUNDLE_SOCIAL', 'TIKTOK',   'f3a-tt-a', 'DRAFT_INBOX'),
         ($3, $5, $7, 'BUNDLE_SOCIAL', 'FACEBOOK', 'f3a-fb-b', NULL)`,
      [ACC.aFb, ACC.aTt, ACC.bFb, A, B, CONN.a, CONN.b],
    )
    await tx.query(`UPDATE social_account SET status = 'ACTIVE' WHERE id IN ($1, $2, $3)`, [ACC.aFb, ACC.aTt, ACC.bFb])
    await tx.query(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, '2026-11-30'), ($3, $4, '2026-11-30')`, [PLAN.a, A, PLAN.b, B])
    // 甲走默认的“前 10 条要确认”
    await tx.query(`INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 10)`, [A])

    const posts: [string, string, string, string, string, string, string][] = [
      [P.fb, A, PLAN.a, ACC.aFb, 'FACEBOOK', 'TEXT_ONLY', G.aFb],
      [P.fbConf, A, PLAN.a, ACC.aFb, 'FACEBOOK', 'TEXT_ONLY', G.aFb],
      [P.tt, A, PLAN.a, ACC.aTt, 'TIKTOK', 'SHORT_VIDEO', G.aTt],
      [P.ttConf, A, PLAN.a, ACC.aTt, 'TIKTOK', 'SHORT_VIDEO', G.aTt],
      [P.b, B, PLAN.b, ACC.bFb, 'FACEBOOK', 'TEXT_ONLY', G.bFb],
    ]
    let hour = 0
    for (const [id, tenant, plan, acc, platform, media] of posts) {
      hour += 1
      await tx.query(
        `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'en', timestamptz '2026-12-10 08:00+00' + make_interval(hours => $7::int))`,
        [id, tenant, plan, acc, platform, media, hour],
      )
      if (media === 'SHORT_VIDEO') {
        await tx.query(`INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES ($1, $2, 1, gen_random_uuid())`, [tenant, id])
      }
      await tx.query(
        `UPDATE social_post SET status = 'GENERATED', caption = 'F3A caption ' || id::text, generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3' WHERE id = $1`,
        [id],
      )
      await tx.query(
        `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
         SELECT p.tenant_id, p.id, p.content_revision, r.run, g, true, 'rules@1'
           FROM social_post p, (SELECT gen_random_uuid() AS run) r, unnest($2::text[]) AS g WHERE p.id = $1`,
        [id, GATES],
      )
    }
    for (const [id, , , , , , grant] of posts) {
      await tx.query(`UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = $2 WHERE id = $1`, [id, grant])
    }
    await tx.query('RESET ROLE')

    // 确认计数：甲有 10 条成员本人确认过的历史帖子（已取消）；fbConf、ttConf 是“已确认、尚未排期”的帖子
    await tx.query('ALTER TABLE social_post DISABLE TRIGGER USER')
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, status,
                                caption, generation_model, prompt_version, confirmed_by, confirmed_at, cancel_reason, cancelled_at, cancelled_by, content_revision)
       SELECT ('f3a90000-7c00-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, $1, $2, $3, 'FACEBOOK', 'TEXT_ONLY', 'en',
              timestamptz '2026-11-01 08:00+00' + make_interval(hours => n), 'CANCELLED', 'Old confirmed ' || n, 'qwen-open-weights', 'social.caption@3',
              $4, now() - interval '20 days', 'MERCHANT', now() - interval '19 days', $4, 1
         FROM generate_series(1, 10) AS n`,
      [A, PLAN.a, ACC.aFb, U.owner],
    )
    await tx.query(`UPDATE social_post SET confirmed_by = $2, confirmed_at = now() - interval '1 hour' WHERE id IN ($1, $3)`, [P.fbConf, U.owner, P.ttConf])
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE social_post ENABLE TRIGGER USER')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

describe.skipIf(!FULL)('FIX-F3-AUTONOMY-GATES · 造数自检', () => {
  it('甲：确认过的帖子 12 条（≥ 10），四条测试帖子都处于闸门通过；乙：一条确认过的都没有', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      const n = async (tenant: string) =>
        Number(
          (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM social_post WHERE tenant_id = $1 AND confirmed_at IS NOT NULL`, [tenant])).rows[0]?.n,
        )
      expect(await n(A)).toBe(12)
      expect(await n(B)).toBe(0)
      const st = await tx.query<{ id: string; status: string; confirmed: boolean }>(
        `SELECT id::text AS id, status, confirmed_at IS NOT NULL AS confirmed FROM social_post WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[P.fb, P.fbConf, P.tt, P.ttConf, P.b]],
      )
      expect(st.rows).toEqual([
        { id: P.fb, status: 'GATE_PASSED', confirmed: false },
        { id: P.fbConf, status: 'GATE_PASSED', confirmed: true },
        { id: P.tt, status: 'GATE_PASSED', confirmed: false },
        { id: P.ttConf, status: 'GATE_PASSED', confirmed: true },
        { id: P.b, status: 'GATE_PASSED', confirmed: false },
      ])
      const tr = await tx.query<{ trust_level: string }>(`SELECT trust_level FROM tenant WHERE id = $1`, [A])
      expect(tr.rows[0]?.trust_level).toBe('T1')
    })
  })
})

describe.skipIf(!FULL)('C2 · 自主度 L0、L1 与 TikTok 都要求成员本人确认', () => {
  for (const level of ['L0', 'L1'] as const) {
    it(`social.post 为 ${level}：程序给未确认的 Facebook 帖子排期以 23514 被拒，帖子仍是闸门通过`, async () => {
      await rolledBack(async (tx) => {
        await setLevel(tx, A, 'social.post', level)
        await asProgram(tx, A)
        expectCode(await schedule(tx, P.fb), '23514', `${level} 下程序自动排期未确认的帖子`, /确认/)
        expect(await postStatus(tx, P.fb)).toBe('GATE_PASSED')
        expect(await requiresConfirmation(tx, A, P.fb), `${level} 下 f_post_requires_confirmation(未确认帖子)`).toBe(true)
      })
    })

    it(`social.post 为 ${level}：成员本人确认过的帖子，程序可以排期`, async () => {
      await rolledBack(async (tx) => {
        await setLevel(tx, A, 'social.post', level)
        expect(await requiresConfirmation(tx, A, P.fbConf), `${level} 下 f_post_requires_confirmation(已确认帖子)`).toBe(false)
        await asProgram(tx, A)
        expectOk(await schedule(tx, P.fbConf), `${level} 下程序排期已确认的帖子`)
        expect(await postStatus(tx, P.fbConf)).toBe('SCHEDULED')
      })
    })

    it(`social.post 为 ${level}：成员本人直接确认排期可以，并记下确认人`, async () => {
      await rolledBack(async (tx) => {
        await setLevel(tx, A, 'social.post', level)
        await asMember(tx, A, U.owner)
        expectOk(await schedule(tx, P.fb), `${level} 下成员本人确认排期`)
        await asPlatform(tx)
        const r = await tx.query<{ status: string; confirmed_by: string | null }>(
          `SELECT status, confirmed_by::text AS confirmed_by FROM social_post WHERE id = $1`,
          [P.fb],
        )
        expect(r.rows[0]).toEqual({ status: 'SCHEDULED', confirmed_by: U.owner })
      })
    })
  }

  it('social.post 为 L2（显式设置）且已确认数达到 10：程序可以给未确认的 Facebook 帖子排期', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L2')
      expect(await requiresConfirmation(tx, A, P.fb)).toBe(false)
      await asProgram(tx, A)
      expectOk(await schedule(tx, P.fb), 'L2 且确认数已够时程序排期')
      expect(await postStatus(tx, P.fb)).toBe('SCHEDULED')
    })
  })

  it('没有自主度记录（默认 L2）且已确认数达到 10：程序可以排期', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      expect(Number((await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM autonomy_setting WHERE tenant_id = $1`, [A])).rows[0]?.n)).toBe(0)
      await asProgram(tx, A)
      expectOk(await schedule(tx, P.fb), '默认等级下程序排期')
    })
  })

  it('L2 但确认数没到（乙一条都没确认过、默认要 10 条）：程序排期以 23514 被拒', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, B, 'social.post', 'L2')
      expect(await requiresConfirmation(tx, B, P.b)).toBe(true)
      await asProgram(tx, B)
      expectCode(await schedule(tx, P.b), '23514', '确认数未达标时程序排期', /确认/)
      expect(await postStatus(tx, P.b)).toBe('GATE_PASSED')
    })
  })

  it('从 L2 调到 L0 后，原本能自动排期的同一条帖子随即被拒（同一事务内即时生效）', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L2')
      expect(await requiresConfirmation(tx, A, P.fb)).toBe(false)
      await setLevel(tx, A, 'social.post', 'L0')
      expect(await requiresConfirmation(tx, A, P.fb)).toBe(true)
      await asProgram(tx, A)
      expectCode(await schedule(tx, P.fb), '23514', '调到 L0 后程序排期')
    })
  })
})

describe.skipIf(!FULL)('C2 · TikTok 帖子永远要成员本人确认', () => {
  it('social.post 为 L2、确认数已够：未确认的 TikTok 帖子程序排期仍以 23514 被拒', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L2')
      expect(await requiresConfirmation(tx, A, P.fb), '对照：同条件下 Facebook 帖子不需要确认').toBe(false)
      expect(await requiresConfirmation(tx, A, P.tt), 'TikTok 帖子').toBe(true)
      await asProgram(tx, A)
      expectCode(await schedule(tx, P.tt), '23514', 'L2 下程序排期未确认的 TikTok 帖子', /确认/)
      expect(await postStatus(tx, P.tt)).toBe('GATE_PASSED')
    })
  })

  it('没有任何自主度记录时：未确认的 TikTok 帖子程序排期同样被拒', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, A)
      expectCode(await schedule(tx, P.tt), '23514', '默认等级下程序排期未确认的 TikTok 帖子')
    })
  })

  it('确认过的 TikTok 帖子：程序可以排期；成员本人也可以直接确认排期', async () => {
    await rolledBack(async (tx) => {
      await setLevel(tx, A, 'social.post', 'L2')
      expect(await requiresConfirmation(tx, A, P.ttConf)).toBe(false)
      await asProgram(tx, A)
      expectOk(await schedule(tx, P.ttConf), '程序排期已确认的 TikTok 帖子')
      await asMember(tx, A, U.owner)
      expectOk(await schedule(tx, P.tt), '成员本人确认排期 TikTok 帖子')
      expect(await postStatus(tx, P.tt)).toBe('SCHEDULED')
    })
  })
})

describe.skipIf(!FULL)('C1 · 在途发布与取消互斥', () => {
  it('有 SENDING 的发布尝试：成员取消、平台取消都以 P0001 被拒，帖子仍是已排期', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      expectOk(await startAttempt(tx, A, P.fb), '登记第一次发布尝试')
      await asMember(tx, A, U.owner)
      expectCode(await cancel(tx, P.fb), 'P0001', '在途时成员取消')
      await asProgram(tx, A)
      expectCode(await cancel(tx, P.fb), 'P0001', '在途时程序取消')
      await asPlatform(tx)
      expectCode(await cancel(tx, P.fb), 'P0001', '在途时平台取消')
      expect(await postStatus(tx, P.fb)).toBe('SCHEDULED')
    })
  })

  it('尝试失败（可重试）后可以取消；再登记一次在途重试又不能取消', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      expectOk(await startAttempt(tx, A, P.fb, 1), '第一次尝试')
      await asPlatform(tx)
      expectOk(
        await attempt(tx, `UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'rate_limited' WHERE post_id = $1 AND attempt_no = 1`, [
          P.fb,
        ]),
        '第一次尝试失败',
      )
      expectOk(await startAttempt(tx, A, P.fb, 2), '第二次尝试（在途）')
      await asMember(tx, A, U.owner)
      expectCode(await cancel(tx, P.fb), 'P0001', '第二次尝试在途时取消')
      await asPlatform(tx)
      expectOk(
        await attempt(
          tx,
          `UPDATE post_attempt SET status = 'FAILED', retryable = false, error_code = 'content_rejected' WHERE post_id = $1 AND attempt_no = 2`,
          [P.fb],
        ),
        '第二次尝试失败（不可重试）',
      )
      await asMember(tx, A, U.owner)
      expectOk(await cancel(tx, P.fb), '尝试都已失败后取消')
      expect(await postStatus(tx, P.fb)).toBe('CANCELLED')
    })
  })

  it('尝试已成功（帖子尚未标成已发布）：取消不再被“在途”规则拦', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      expectOk(await startAttempt(tx, A, P.fb), '登记发布尝试')
      await asPlatform(tx)
      expectOk(
        await attempt(
          tx,
          `UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = 'f3a-ext-1', platform_post_url = 'https://facebook.example/p/1' WHERE post_id = $1`,
          [P.fb],
        ),
        '尝试成功',
      )
      await asMember(tx, A, U.owner)
      expectOk(await cancel(tx, P.fb), '尝试成功后取消（原状态机允许 SCHEDULED → CANCELLED）')
    })
  })

  it('没有任何发布尝试：已排期、闸门通过的帖子都照常可以取消', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      await asMember(tx, A, U.owner)
      expectOk(await cancel(tx, P.fb), '已排期、无尝试时取消')
      expectOk(await cancel(tx, P.tt), '闸门通过、无尝试时取消')
      expect(await postStatus(tx, P.fb)).toBe('CANCELLED')
    })
  })

  it('别的帖子的在途尝试不影响这条帖子的取消', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      await memberSchedule(tx, P.fbConf)
      expectOk(await startAttempt(tx, A, P.fbConf), '另一条帖子在途')
      await asMember(tx, A, U.owner)
      expectOk(await cancel(tx, P.fb), '自己没有在途尝试的帖子取消')
    })
  })

  it('结构：登记发布尝试的加锁触发器读帖子用 FOR SHARE，且按名排在 post_attempt_grant、post_attempt_guard 之前', async () => {
    const src = await t.admin.query<{ def: string }>(`SELECT pg_get_functiondef('trg_post_attempt_lock_post()'::regprocedure) AS def`)
    expect(src.rows[0]?.def).toMatch(/FOR\s+SHARE/i)
    const trg = await t.admin.query<{ tgname: string; proname: string; tgtype: number }>(
      `SELECT t.tgname, p.proname, t.tgtype::int AS tgtype FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = 'post_attempt'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D' ORDER BY t.tgname`,
    )
    const names = trg.rows.map((r) => r.tgname)
    const lock = trg.rows.find((r) => r.proname === 'trg_post_attempt_lock_post')
    expect(lock, `post_attempt 上应有调用 trg_post_attempt_lock_post 的触发器：${names.join(', ')}`).toBeDefined()
    if (!lock) return
    // BEFORE（2）+ INSERT（4）+ FOR EACH ROW（1）
    expect(lock.tgtype & 1).toBe(1)
    expect(lock.tgtype & 2).toBe(2)
    expect(lock.tgtype & 4).toBe(4)
    expect(names).toContain('post_attempt_grant')
    expect(names).toContain('post_attempt_guard')
    expect(names.indexOf(lock.tgname)).toBeLessThan(names.indexOf('post_attempt_grant'))
    expect(names.indexOf(lock.tgname)).toBeLessThan(names.indexOf('post_attempt_guard'))
  })
})

describe.skipIf(!FULL)('P4 · 授权区间重叠', () => {
  const insertGrant = (tx: Queryable, tenant: string, scope: string, from: string, until: string, signer: string) =>
    attempt(
      tx,
      `INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_from, valid_until, signed_by) VALUES ($1, 'social.post', $2, ${from}, ${until}, $3)`,
      [tenant, scope, signer],
    )

  it('同一租户、动作、scope_key 已有生效且重叠的授权：再签一份以 23505 被拒；重放多次也只留一份', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.owner)
      expectOk(await insertGrant(tx, A, 'LINKEDIN', 'now()', `now() + interval '30 days'`, U.owner), '首次签 LINKEDIN')
      for (let i = 0; i < 3; i++) {
        expectCode(await insertGrant(tx, A, 'LINKEDIN', 'now()', `now() + interval '30 days'`, U.owner), '23505', `重放第 ${i + 1} 次`)
      }
      expectCode(await insertGrant(tx, A, 'LINKEDIN', `now() + interval '10 days'`, `now() + interval '50 days'`, U.owner), '23505', '部分重叠')
      expectCode(await insertGrant(tx, A, 'FACEBOOK', 'now()', `now() + interval '30 days'`, U.owner), '23505', '与造数里的 Facebook 授权重叠')
      await asPlatform(tx)
      const n = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1 AND action = 'social.post' AND scope_key = 'LINKEDIN' AND status = 'ACTIVE'`,
        [A],
      )
      expect(n.rows[0]?.n).toBe(1)
    })
  })

  it('平台角色签重叠的授权同样以 23505 被拒', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'system:fix-f3a.probe', true)`, [SYSTEM_STAFF])
      expectCode(await insertGrant(tx, A, 'FACEBOOK', 'now()', `now() + interval '30 days'`, U.owner), '23505', '平台签重叠授权')
    })
  })

  it('区间不重叠（首尾相接）可以；不同 scope_key 可以；别的租户同一动作与对象不冲突', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.owner)
      expectOk(await insertGrant(tx, A, 'LINKEDIN', 'now()', `now() + interval '30 days'`, U.owner), '第一份')
      expectOk(await insertGrant(tx, A, 'LINKEDIN', `now() + interval '30 days'`, `now() + interval '60 days'`, U.owner), '首尾相接的续签')
      expectOk(await insertGrant(tx, A, 'PINTEREST', 'now()', `now() + interval '30 days'`, U.owner), '不同 scope_key')
      await asMember(tx, B, U.bOwner)
      expectOk(await insertGrant(tx, B, 'LINKEDIN', 'now()', `now() + interval '30 days'`, U.bOwner), '乙签同一动作与对象')
    })
  })

  it('旧授权撤销后，同区间可以重新签', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.owner)
      expectOk(
        await attempt(tx, `UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`, [G.aFb, U.owner]),
        '撤销 Facebook 授权',
      )
      expectOk(await insertGrant(tx, A, 'FACEBOOK', 'now()', `now() + interval '30 days'`, U.owner), '撤销后重签')
    })
  })

  it('结构：重叠检查取事务级咨询锁 pg_advisory_xact_lock', async () => {
    const src = await t.admin.query<{ def: string }>(`SELECT pg_get_functiondef('trg_autopilot_grant_overlap()'::regprocedure) AS def`)
    expect(src.rows[0]?.def).toMatch(/pg_advisory_xact_lock/)
    const trg = await t.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = 'autopilot_grant'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND p.proname = 'trg_autopilot_grant_overlap'`,
    )
    expect(trg.rows[0]?.n).toBe(1)
  })
})

describe.skipIf(!FULL)('纵深防御 · 授权类写入要求 autopilot.grant', () => {
  const insGrant = (tx: Queryable, signer: string, scope = 'LINKEDIN') =>
    attempt(
      tx,
      `INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by) VALUES ($1, 'social.post', $2, now() + interval '30 days', $3)`,
      [A, scope, signer],
    )
  const insLevel = (tx: Queryable, level = 'L1') =>
    attempt(tx, `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, 'social.post', $2)`, [A, level])
  const updLevel = (tx: Queryable, level: string) =>
    attempt(tx, `UPDATE autonomy_setting SET level = $2 WHERE tenant_id = $1 AND action = 'social.post'`, [A, level])
  const setCount = (tx: Queryable, n: number) => attempt(tx, `UPDATE content_plan_setting SET initial_confirm_count = $2 WHERE tenant_id = $1`, [A, n])
  const pressStop = (tx: Queryable, user: string | null) =>
    attempt(
      tx,
      `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'social.post', 'TENANT', $2) RETURNING id::text AS id`,
      [A, user],
    )
  const resume = (tx: Queryable, id: string, user: string | null) =>
    attempt(tx, `UPDATE automation_switch SET resumed_at = now(), resumed_by = $2 WHERE id = $1`, [id, user])

  for (const k of NO_GRANT_ROLES) {
    const role = ROLE_OF[k]
    it(`${role}：签授权、插或改自主度、把前 N 条确认改为 0、恢复停止开关都以 42501 被拒，数据不变`, async () => {
      const uid = U[k]
      await rolledBack(async (tx) => {
        await asMember(tx, A, uid)
        expectCode(await insGrant(tx, uid), '42501', `${role} 签授权`)
        expectCode(await insLevel(tx, 'L2'), '42501', `${role} 插自主度`)
        expectCode(await setCount(tx, 0), '42501', `${role} 把前 N 条确认 10 → 0`)

        await setLevel(tx, A, 'social.post', 'L1')
        await asMember(tx, A, uid)
        expectCode(await updLevel(tx, 'L2'), '42501', `${role} 把自主度 L1 → L2`)
        expectCode(await updLevel(tx, 'L0'), '42501', `${role} 把自主度 L1 → L0`)

        const stop = await pressStop(tx, uid)
        expectOk(stop, `${role} 按停止（不受限）`)
        const sid = stop.ok ? String(stop.rows[0]?.id) : ''
        expectCode(await resume(tx, sid, uid), '42501', `${role} 恢复停止开关`)

        await asPlatform(tx)
        const g = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM autopilot_grant WHERE tenant_id = $1 AND scope_key = 'LINKEDIN'`, [A])
        expect(g.rows[0]?.n, '授权没有多出来').toBe(0)
        const lv = await tx.query<{ level: string }>(`SELECT level FROM autonomy_setting WHERE tenant_id = $1 AND action = 'social.post'`, [A])
        expect(lv.rows.map((r) => r.level)).toEqual(['L1'])
        const cs = await tx.query<{ c: number }>(`SELECT initial_confirm_count AS c FROM content_plan_setting WHERE tenant_id = $1`, [A])
        expect(cs.rows[0]?.c).toBe(10)
        const sw = await tx.query<{ r: boolean }>(`SELECT resumed_at IS NULL AS r FROM automation_switch WHERE id = $1`, [sid])
        expect(sw.rows[0]?.r, '停止开关仍在暂停').toBe(true)
      })
    })

    it(`${role}：插入 content_plan_setting 时把前 N 条确认设为 0 被拒（42501），设为 10 可以；改 blackout_dates 不受限`, async () => {
      const uid = U[k]
      await rolledBack(async (tx) => {
        await asMember(tx, A, uid)
        expectOk(
          await attempt(tx, `UPDATE content_plan_setting SET blackout_dates = ARRAY[date '2026-12-25'] WHERE tenant_id = $1`, [A]),
          `${role} 改不发帖日期`,
        )
        expectOk(await setCount(tx, 10), `${role} 把前 N 条确认写成原值 10（没有变化）`)
        await asPlatform(tx)
        await tx.query(`DELETE FROM content_plan_setting WHERE tenant_id = $1`, [A])
        await asMember(tx, A, uid)
        expectCode(
          await attempt(tx, `INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 0)`, [A]),
          '42501',
          `${role} 插入时设为 0`,
        )
        expectOk(await attempt(tx, `INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 10)`, [A]), `${role} 插入时设为 10`)
      })
    })
  }

  for (const k of GRANT_ROLES) {
    const role = ROLE_OF[k]
    it(`${role}：签授权、插和改自主度、把前 N 条确认改为 0 再改回、按停止并恢复都可以`, async () => {
      const uid = U[k]
      await rolledBack(async (tx) => {
        await asMember(tx, A, uid)
        expectOk(await insGrant(tx, uid), `${role} 签授权`)
        expectOk(await insLevel(tx, 'L1'), `${role} 插自主度`)
        expectOk(await updLevel(tx, 'L2'), `${role} 改自主度`)
        expectOk(await setCount(tx, 0), `${role} 前 N 条确认 10 → 0`)
        expectOk(await setCount(tx, 10), `${role} 前 N 条确认 0 → 10`)
        const stop = await pressStop(tx, uid)
        expectOk(stop, `${role} 按停止`)
        expectOk(await resume(tx, stop.ok ? String(stop.rows[0]?.id) : '', uid), `${role} 恢复`)
        await asPlatform(tx)
        await tx.query(`DELETE FROM content_plan_setting WHERE tenant_id = $1`, [A])
        await asMember(tx, A, uid)
        expectOk(await attempt(tx, `INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 0)`, [A]), `${role} 插入时设为 0`)
      })
    })
  }

  it('EDITOR 按的停止，由 OWNER 恢复可以', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.editor)
      const stop = await pressStop(tx, U.editor)
      expectOk(stop, 'EDITOR 按停止')
      await asMember(tx, A, U.owner)
      expectOk(await resume(tx, stop.ok ? String(stop.rows[0]?.id) : '', U.owner), 'OWNER 恢复')
    })
  })

  it('程序会话不受限：插和改自主度、改前 N 条确认、按停止并恢复都可以', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, A)
      expectOk(await insLevel(tx, 'L1'), '程序插自主度')
      expectOk(await updLevel(tx, 'L2'), '程序改自主度')
      expectOk(await setCount(tx, 0), '程序前 N 条确认 10 → 0')
      const stop = await pressStop(tx, null)
      expectOk(stop, '程序按停止')
      expectOk(await resume(tx, stop.ok ? String(stop.rows[0]?.id) : '', null), '程序恢复')
    })
  })

  it('app_platform 不受限：签授权、插和改自主度、改前 N 条确认、恢复商户按的停止都可以', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.viewer)
      const stop = await pressStop(tx, U.viewer)
      expectOk(stop, 'VIEWER 按停止')
      await asPlatform(tx)
      await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'system:fix-f3a.probe', true)`, [SYSTEM_STAFF])
      expectOk(await insGrant(tx, U.owner), '平台签授权')
      expectOk(await insLevel(tx, 'L1'), '平台插自主度')
      expectOk(await updLevel(tx, 'L0'), '平台改自主度')
      expectOk(await setCount(tx, 0), '平台前 N 条确认 10 → 0')
      expectOk(await resume(tx, stop.ok ? String(stop.rows[0]?.id) : '', null), '平台恢复')
    })
  })

  it('跨租户：甲的所有者以乙的租户上下文写乙的自主度、签乙的授权都以 42501 被拒；在甲的上下文里写乙的行同样被拒', async () => {
    await rolledBack(async (tx) => {
      // 不是乙的成员：没有 autopilot.grant
      await asMember(tx, B, U.owner)
      expectCode(
        await attempt(tx, `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, 'social.post', 'L2')`, [B]),
        '42501',
        '非乙成员插乙的自主度',
      )
      expectCode(
        await attempt(
          tx,
          `INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by) VALUES ($1, 'social.post', 'LINKEDIN', now() + interval '30 days', $2)`,
          [B, U.owner],
        ),
        '42501',
        '非乙成员签乙的授权',
      )
      // 甲的上下文里写乙的行：行级安全拒绝插入、更新读不到
      await asMember(tx, A, U.owner)
      expectCode(
        await attempt(tx, `INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ($1, 'social.post', 'L2')`, [B]),
        '42501',
        '甲上下文插乙的自主度',
      )
      await asPlatform(tx)
      await tx.query(`INSERT INTO content_plan_setting (tenant_id, initial_confirm_count) VALUES ($1, 10)`, [B])
      await asMember(tx, A, U.owner)
      const upd = await attempt(tx, `UPDATE content_plan_setting SET initial_confirm_count = 0 WHERE tenant_id = $1`, [B])
      expectOk(upd, '甲上下文改乙的设定（应当一行都碰不到）', 0)
      await asPlatform(tx)
      const c = await tx.query<{ c: number }>(`SELECT initial_confirm_count AS c FROM content_plan_setting WHERE tenant_id = $1`, [B])
      expect(c.rows[0]?.c).toBe(10)
    })
  })
})

describe.skipIf(!FULL)('不回退 · 原有授权与 0730 守卫', () => {
  it('授权撤销后：程序排期已确认的帖子、成员本人排期都以 23514 被拒', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      await tx.query(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`, [G.aFb, U.owner])
      await asProgram(tx, A)
      expectCode(await schedule(tx, P.fbConf), '23514', '撤销后程序排期', /授权/)
      await asMember(tx, A, U.owner)
      expectCode(await schedule(tx, P.fb), '23514', '撤销后成员排期', /授权/)
      expect(await postStatus(tx, P.fb)).toBe('GATE_PASSED')
    })
  })

  it('成员按下停止（social.post）后：程序排期已确认的帖子以 23514 被拒', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.sales)
      expectOk(
        await attempt(tx, `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'social.post', 'TENANT', $2)`, [A, U.sales]),
        '按停止',
      )
      await asProgram(tx, A)
      expectCode(await schedule(tx, P.fbConf), '23514', '暂停时程序排期')
    })
  })

  it('同一范围重复按停止：只留一条未恢复的暂停', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, A, U.viewer)
      expectOk(
        await attempt(tx, `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'ALL', 'TENANT', $2)`, [A, U.viewer]),
        '第一次按停止',
      )
      expectCode(
        await attempt(tx, `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ($1, 'ALL', 'TENANT', $2)`, [A, U.viewer]),
        '23505',
        '重复按停止',
      )
      await asPlatform(tx)
      const n = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM automation_switch WHERE tenant_id = $1 AND resumed_at IS NULL`, [A])
      expect(n.rows[0]?.n).toBe(1)
    })
  })

  it('0730：闸门通过但没排期的帖子不能登记发布尝试', async () => {
    await rolledBack(async (tx) => {
      const o = await startAttempt(tx, A, P.fbConf)
      expect(o.ok, '应当被拒').toBe(false)
      if (!o.ok) expect(o.message).toMatch(/只有已排期的帖子能发布/)
    })
  })

  it('0730：已发布成功的帖子不能再登记第二次发布尝试', async () => {
    await rolledBack(async (tx) => {
      await memberSchedule(tx, P.fb)
      expectOk(await startAttempt(tx, A, P.fb, 1), '第一次尝试')
      await asPlatform(tx)
      await tx.query(`UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = 'f3a-ext-2' WHERE post_id = $1`, [P.fb])
      const o = await startAttempt(tx, A, P.fb, 2)
      expect(o.ok, '应当被拒').toBe(false)
    })
  })

  it('跨租户：甲的程序会话改不到乙的帖子（0 行），乙的帖子仍是闸门通过', async () => {
    await rolledBack(async (tx) => {
      await asProgram(tx, A)
      expectOk(await schedule(tx, P.b), '甲程序排期乙的帖子（应当一行都碰不到）', 0)
      expectOk(await cancel(tx, P.b), '甲程序取消乙的帖子（应当一行都碰不到）', 0)
      expect(await postStatus(tx, P.b)).toBe('GATE_PASSED')
    })
  })
})
