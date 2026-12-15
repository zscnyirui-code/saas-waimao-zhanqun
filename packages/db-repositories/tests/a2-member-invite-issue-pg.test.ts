// A2-03 / A5-15 / I3-06 / R-035 / R-038 / R-061：
// 独立验收锁测：全量迁移的隔离 PostgreSQL 与两组合成租户，验证普通邮箱邀请签发、并发/重复幂等、越权/满员/已有成员零写入与旁户隔离。

import { createHash } from 'node:crypto'
import type { Role } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type AssignableInviteRole, DEFAULT_FREE_LIMIT_MEMBERS, issueMemberInviteInDb, issueMemberInviteInTx } from '@platform/db-repositories'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

type AdminTx = Parameters<Parameters<TestDb['admin']['transaction']>[0]>[0]

const uuid = (group: number, n: number) => `a203000${group}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenantA = uuid(1, 1)
const tenantB = uuid(1, 2)

const ownerA = uuid(2, 1)
const adminA = uuid(2, 2)
const editorA = uuid(2, 3)
const salesA = uuid(2, 4)
const financeA = uuid(2, 5)
const viewerA = uuid(2, 6)
const suspendedAdminA = uuid(2, 7)
const extraViewer = (n: number) => uuid(2, 20 + n)

const ownerB = uuid(3, 1)
const salesB = uuid(3, 2)
const outsider = uuid(3, 99)

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const appError = (code: string) => ({ name: 'AppError', code })

let t: TestDb
let adminEntryDb: Db

async function asPlatform<R>(fn: (tx: AdminTx) => Promise<R>): Promise<R> {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return fn(tx)
  })
}

async function snapshotTenant(tenantId: string) {
  return asPlatform(async (tx) => {
    const tenant = (
      await tx.query<{ status: string; free_limit_members: number | null; stamp: string }>(
        'SELECT status, free_limit_members, xmin::text AS stamp FROM tenant WHERE id = $1::uuid',
        [tenantId],
      )
    ).rows[0]
    const members = (
      await tx.query<{ user_id: string; role: string; status: string; stamp: string }>(
        'SELECT user_id, role, status, xmin::text AS stamp FROM membership WHERE tenant_id = $1::uuid ORDER BY user_id',
        [tenantId],
      )
    ).rows
    const invites = (
      await tx.query<{
        id: string
        email: string
        role: string
        invited_by: string
        status: string
        digest_hex: string
        hash_bytes: number
        exact_seven_days: boolean
        accepted_by: string | null
        accepted_at: Date | null
        closed_at: Date | null
        stamp: string
      }>(
        `SELECT id, email, role, invited_by, status,
                encode(token_hash, 'hex') AS digest_hex,
                octet_length(token_hash) AS hash_bytes,
                (expires_at - created_at = interval '168 hours') AS exact_seven_days,
                accepted_by, accepted_at, closed_at,
                xmin::text AS stamp
           FROM member_invite
          WHERE tenant_id = $1::uuid
          ORDER BY email, id`,
        [tenantId],
      )
    ).rows
    const audits = (
      await tx.query<{
        id: string
        actor_type: string
        actor_id: string | null
        action: string
        target_type: string
        target_id: string | null
        metadata: unknown
        request_id: string | null
        stamp: string
      }>(
        `SELECT id, actor_type, actor_id, action, target_type, target_id, metadata, request_id, xmin::text AS stamp
           FROM audit_log
          WHERE tenant_id = $1::uuid
          ORDER BY created_at ASC, id ASC`,
        [tenantId],
      )
    ).rows
    return { tenant, members, invites, audits }
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  adminEntryDb = createDb(t.appDriver, { entry: 'admin' })

  // 严格使用两组合成租户（tenantA / tenantB），不接触真实用户或外部邮件。
  await asPlatform(async (tx) => {
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, free_limit_members)
       VALUES
         ($1::uuid, 'a2-invite-syn-a', 'Synthetic Lamp A Ltd.', '合成灯具甲厂', 'VN', 'lighting', '1.0', 'ACTIVE', NULL),
         ($2::uuid, 'a2-invite-syn-b', 'Synthetic Kettle B Bhd.', '合成水壶乙厂', 'MY', 'lighting', '1.0', 'ACTIVE', 3)`,
      [tenantA, tenantB],
    )

    const users: readonly [string, string, string][] = [
      [ownerA, 'Owner.A@synthetic-a.example.test', '甲厂所有者'],
      [adminA, 'admin-a@synthetic-a.example.test', '甲厂管理员'],
      [editorA, 'editor-a@synthetic-a.example.test', '甲厂编辑'],
      [salesA, 'Sales.A@synthetic-a.example.test', '甲厂业务'],
      [financeA, 'finance-a@synthetic-a.example.test', '甲厂财务'],
      [viewerA, 'viewer-a@synthetic-a.example.test', '甲厂只读'],
      [suspendedAdminA, 'suspended-a@synthetic-a.example.test', '甲厂停用管理员'],
      [ownerB, 'owner-b@synthetic-b.example.test', '乙厂所有者'],
      [salesB, 'sales-b@synthetic-b.example.test', '乙厂业务'],
      [outsider, 'outsider@synthetic-none.example.test', '无租户外部账号'],
    ]
    for (const [id, email, name] of users) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [id, email, name])
    }

    const activeMembersA: readonly [string, Role][] = [
      [ownerA, 'OWNER'],
      [adminA, 'ADMIN'],
      [editorA, 'EDITOR'],
      [salesA, 'SALES'],
      [financeA, 'FINANCE'],
      [viewerA, 'VIEWER'],
    ]
    for (const [uid, role] of activeMembersA) {
      await tx.query('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, $4)', [tenantA, uid, role, 'ACTIVE'])
    }
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status, suspended_at)
       VALUES ($1::uuid, $2::uuid, 'ADMIN', 'SUSPENDED', now())`,
      [tenantA, suspendedAdminA],
    )
    // 给编辑授予一项与成员管理无关的单独授权（site.publish），验证不会误放开 member.manage。
    await tx.query(
      `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
       SELECT $1::uuid, m.id, 'site.publish', $2::uuid
         FROM membership m
        WHERE m.tenant_id = $1::uuid AND m.user_id = $3::uuid`,
      [tenantA, ownerA, editorA],
    )

    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status)
       VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
              ($1::uuid, $3::uuid, 'SALES', 'ACTIVE')`,
      [tenantB, ownerB, salesB],
    )
  })

  // 预先在旁户 tenantB 签发一条基准待接受邀请，用于全程核对旁户数据与 xmin 完全不受影响。
  const seededB = await issueMemberInviteInDb(
    adminEntryDb,
    { tenantId: tenantB, userId: ownerB },
    { email: 'baseline-b@synthetic-b.example.test', role: 'VIEWER' },
  )
  expect(seededB.created).toBe(true)
}, 120_000)

afterAll(async () => {
  await t?.close()
}, 30_000)

it('正常签发：OWNER 与 ADMIN 同事务写入 7 天 PENDING 邀请与单条脱敏审计，只存 SHA-256 摘要不落明文令牌且不建 membership', async () => {
  const beforeB = await snapshotTenant(tenantB)
  const beforeMembersA = (await snapshotTenant(tenantA)).members

  const logged: string[] = []
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((v) => String(v)).join(' '))
    }),
  )

  try {
    const first = await issueMemberInviteInDb(
      adminEntryDb,
      { tenantId: tenantA, userId: ownerA, ip: '203.0.113.10' },
      { email: 'New.Sales@Synthetic-A.Example.Test', role: 'SALES' },
    )
    expect(first.created).toBe(true)
    if (!first.created) throw new Error('expected created: true')

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(first.invite).toStrictEqual({
      id: expect.any(String),
      tenantId: tenantA,
      email: 'new.sales@synthetic-a.example.test',
      role: 'SALES',
      invitedByUserId: ownerA,
      status: 'PENDING',
      createdAtIso: expect.any(String),
      expiresAtIso: expect.any(String),
    })
    expect(Date.parse(first.invite.expiresAtIso) - Date.parse(first.invite.createdAtIso)).toBe(SEVEN_DAYS_MS)

    // ADMIN 同样持有 member.manage 写权限，且可按 A2-05 邀请已在旁户任职的邮箱加入本租户。
    const second = await issueMemberInviteInDb(
      adminEntryDb,
      { tenantId: tenantA, userId: adminA },
      { email: 'owner-b@synthetic-b.example.test', role: 'FINANCE' },
    )
    expect(second.created).toBe(true)
    if (!second.created) throw new Error('expected second invite created: true')
    expect(second.token).not.toBe(first.token)

    const afterA = await snapshotTenant(tenantA)
    expect(afterA.members).toStrictEqual(beforeMembersA)
    expect(afterA.invites).toHaveLength(2)
    expect(afterA.audits).toHaveLength(2)

    const expectedHash1 = createHash('sha256').update(first.token, 'utf8').digest('hex')
    const expectedHash2 = createHash('sha256').update(second.token, 'utf8').digest('hex')
    const invite1 = afterA.invites.find((r) => r.id === first.invite.id)
    const invite2 = afterA.invites.find((r) => r.id === second.invite.id)
    expect(invite1).toMatchObject({
      email: 'new.sales@synthetic-a.example.test',
      role: 'SALES',
      invited_by: ownerA,
      status: 'PENDING',
      digest_hex: expectedHash1,
      hash_bytes: 32,
      exact_seven_days: true,
      accepted_by: null,
      accepted_at: null,
      closed_at: null,
    })
    expect(invite2).toMatchObject({
      email: 'owner-b@synthetic-b.example.test',
      role: 'FINANCE',
      invited_by: adminA,
      status: 'PENDING',
      digest_hex: expectedHash2,
      hash_bytes: 32,
      exact_seven_days: true,
      accepted_by: null,
      accepted_at: null,
      closed_at: null,
    })

    const audit1 = afterA.audits.find((a) => a.target_id === first.invite.id)
    const audit2 = afterA.audits.find((a) => a.target_id === second.invite.id)
    expect(audit1).toMatchObject({
      actor_type: 'USER',
      actor_id: ownerA,
      action: 'member.invited',
      target_type: 'member_invite',
      target_id: first.invite.id,
      metadata: { role: 'SALES' },
      request_id: expect.any(String),
      stamp: invite1?.stamp,
    })
    expect(audit2).toMatchObject({
      actor_type: 'USER',
      actor_id: adminA,
      action: 'member.invited',
      target_type: 'member_invite',
      target_id: second.invite.id,
      metadata: { role: 'FINANCE' },
      request_id: expect.any(String),
      stamp: invite2?.stamp,
    })

    // 库内全量行与控制台输出中均不得出现明文令牌；审计 metadata 不得携带受邀邮箱原文。
    const persistedRaw = await asPlatform(async (tx) => {
      const inv = await tx.query<{ raw: string }>('SELECT to_jsonb(i)::text AS raw FROM member_invite i WHERE tenant_id = $1::uuid', [tenantA])
      const aud = await tx.query<{ raw: string }>('SELECT to_jsonb(a)::text AS raw FROM audit_log a WHERE tenant_id = $1::uuid', [tenantA])
      const usr = await tx.query<{ cnt: number }>('SELECT count(*)::int AS cnt FROM user_account WHERE lower(email) = $1', [
        'new.sales@synthetic-a.example.test',
      ])
      return {
        dump: [...inv.rows.map((r) => r.raw), ...aud.rows.map((r) => r.raw), ...logged].join('\n'),
        auditDump: aud.rows.map((r) => r.raw).join('\n'),
        newUserCount: usr.rows[0]?.cnt ?? 0,
      }
    })
    expect(persistedRaw.dump).not.toContain(first.token)
    expect(persistedRaw.dump).not.toContain(second.token)
    expect(persistedRaw.auditDump).not.toContain('new.sales@synthetic-a.example.test')
    expect(persistedRaw.auditDump).not.toContain('owner-b@synthetic-b.example.test')
    expect(persistedRaw.newUserCount).toBe(0)

    expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
})

it('并发与重复签发：并发或顺序重发同一待接受邮箱不新增第二条 PENDING 邀请或审计；待接受期间换角色冲突拒绝且零写入', async () => {
  const beforeA = await snapshotTenant(tenantA)
  const beforeB = await snapshotTenant(tenantB)

  const concurrent = await Promise.all([
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'concurrent-editor@synthetic-a.example.test', role: 'EDITOR' }),
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: adminA }, { email: 'Concurrent-Editor@Synthetic-A.Example.Test', role: 'EDITOR' }),
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'CONCURRENT-EDITOR@synthetic-a.example.test', role: 'EDITOR' }),
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: adminA }, { email: 'concurrent-editor@synthetic-a.example.test', role: 'EDITOR' }),
  ])

  const winners = concurrent.filter((r) => r.created)
  const replays = concurrent.filter((r) => !r.created)
  expect(winners).toHaveLength(1)
  expect(replays).toHaveLength(3)

  const winner = winners[0]
  if (!winner || !winner.created) throw new Error('expected single winner')
  for (const replay of replays) {
    expect(replay).toStrictEqual({
      created: false,
      invite: winner.invite,
      token: null,
    })
  }

  const afterConcurrent = await snapshotTenant(tenantA)
  expect(afterConcurrent.invites).toHaveLength(beforeA.invites.length + 1)
  expect(afterConcurrent.audits).toHaveLength(beforeA.audits.length + 1)
  const persistedInvite = afterConcurrent.invites.find((r) => r.email === 'concurrent-editor@synthetic-a.example.test')
  expect(persistedInvite?.digest_hex).toBe(createHash('sha256').update(winner.token, 'utf8').digest('hex'))

  // 顺序重复签发相同角色：零写入、原行 xmin 不变、不回吐历史明文令牌。
  const sequentialReplay = await issueMemberInviteInDb(
    adminEntryDb,
    { tenantId: tenantA, userId: ownerA },
    { email: 'concurrent-editor@synthetic-a.example.test', role: 'EDITOR' },
  )
  expect(sequentialReplay).toStrictEqual({
    created: false,
    invite: winner.invite,
    token: null,
  })
  expect(await snapshotTenant(tenantA)).toStrictEqual(afterConcurrent)

  // 同一待接受邮箱尝试改发其他角色（0110 规定邀请不可改、须先撤销）：报 conflict 且零写入。
  await expect(
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'concurrent-editor@synthetic-a.example.test', role: 'VIEWER' }),
  ).rejects.toMatchObject(appError('conflict'))

  // 已过期的历史 PENDING 行未清理前同样拒绝覆写，不新增第二条记录或审计。
  await asPlatform(async (tx) => {
    await tx.query(
      `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, created_at, expires_at)
       VALUES ($1::uuid, 'stale-pending@synthetic-a.example.test', 'VIEWER', sha256('stale-fixture'::bytea), $2::uuid,
               now() - interval '192 hours', now() - interval '24 hours')`,
      [tenantA, ownerA],
    )
  })
  const afterStaleSeed = await snapshotTenant(tenantA)
  await expect(
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'stale-pending@synthetic-a.example.test', role: 'VIEWER' }),
  ).rejects.toMatchObject(appError('conflict'))
  expect(await snapshotTenant(tenantA)).toStrictEqual(afterStaleSeed)
  expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
})

it('越权拒绝且零写入：无 member.manage 角色、停用成员、跨租户成员、非 MEMBER 会话、只读事务与停用/关闭租户均拒绝', async () => {
  const beforeA = await snapshotTenant(tenantA)
  const beforeB = await snapshotTenant(tenantB)
  const candidate = { email: 'unauth-target@synthetic-a.example.test', role: 'VIEWER' as const }

  // EDITOR（含无关的 site.publish 单独授权）、SALES、FINANCE、VIEWER 均无 member.manage 写权限。
  for (const uid of [editorA, salesA, financeA, viewerA]) {
    await expect(issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: uid }, candidate)).rejects.toMatchObject(appError('forbidden'))
  }

  // 已停用管理员、旁户在任 OWNER 及无成员关系账号均在入口被拒。
  for (const uid of [suspendedAdminA, ownerB, outsider]) {
    await expect(issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: uid }, candidate)).rejects.toMatchObject(appError('forbidden'))
  }

  // 非在任 MEMBER 事务上下文（SYSTEM / BUYER / 只读 MEMBER / asPublic / asAuth / asSystem）直接调用均拒绝。
  for (const actor of ['SYSTEM', 'BUYER'] as const) {
    await expect(t.db.asTenant({ tenantId: tenantA, actor }, (tx) => issueMemberInviteInTx(tx, candidate))).rejects.toMatchObject(appError('forbidden'))
  }
  await expect(
    adminEntryDb.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER', readOnly: true }, (tx) => issueMemberInviteInTx(tx, candidate)),
  ).rejects.toMatchObject(appError('forbidden'))
  await expect(t.db.asPublic({ tenantId: tenantA }, (tx) => issueMemberInviteInTx(tx, candidate))).rejects.toMatchObject(appError('forbidden'))
  await expect(t.db.asAuth({ userId: ownerA }, (tx) => issueMemberInviteInTx(tx, candidate))).rejects.toMatchObject(appError('forbidden'))
  await expect(
    t.db.asSystem({ tenantId: tenantA, workflowKey: 'a2.invite_check', runId: 'fixture-1' }, (tx) => issueMemberInviteInTx(tx, candidate)),
  ).rejects.toMatchObject(appError('forbidden'))

  expect(await snapshotTenant(tenantA)).toStrictEqual(beforeA)

  // 租户处于 SUSPENDED 或 CLOSED 时，即便现任 OWNER 也不能签发邀请，且零邀请/审计写入。
  try {
    for (const status of ['SUSPENDED', 'CLOSED'] as const) {
      await asPlatform(async (tx) => {
        await tx.query('UPDATE tenant SET status = $1 WHERE id = $2::uuid', [status, tenantA])
      })
      const duringFreeze = await snapshotTenant(tenantA)
      await expect(issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, candidate)).rejects.toMatchObject(appError('forbidden'))
      expect(await snapshotTenant(tenantA)).toStrictEqual(duringFreeze)
    }
  } finally {
    await asPlatform(async (tx) => {
      await tx.query("UPDATE tenant SET status = 'ACTIVE', closed_at = NULL WHERE id = $1::uuid", [tenantA])
    })
  }

  const afterRestoreA = await snapshotTenant(tenantA)
  expect(afterRestoreA.invites).toStrictEqual(beforeA.invites)
  expect(afterRestoreA.audits).toStrictEqual(beforeA.audits)
  expect(afterRestoreA.members).toStrictEqual(beforeA.members)
  expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
})

it('角色与输入校验：OWNER 不可经邀请分配，未知角色、畸形邮箱、非法 IP 与多余字段均拒绝且零写入', async () => {
  const beforeA = await snapshotTenant(tenantA)
  const beforeB = await snapshotTenant(tenantB)

  // OWNER 虽是既有角色，但所有权不靠邀请产生（0110 / canAssignRole）。
  for (const actorId of [ownerA, adminA]) {
    await expect(
      issueMemberInviteInDb(
        adminEntryDb,
        { tenantId: tenantA, userId: actorId },
        { email: 'co-owner@synthetic-a.example.test', role: 'OWNER' as unknown as AssignableInviteRole },
      ),
    ).rejects.toMatchObject(appError('forbidden'))
  }

  for (const badRole of ['SUPER_ADMIN', 'CONSULTANT', 'SUPPORT', 'admin', '']) {
    await expect(
      issueMemberInviteInDb(
        adminEntryDb,
        { tenantId: tenantA, userId: ownerA },
        { email: 'role-check@synthetic-a.example.test', role: badRole as AssignableInviteRole },
      ),
    ).rejects.toMatchObject(appError('invalid_input'))
  }

  for (const badEmail of [
    '',
    'not-an-email',
    '@synthetic-a.example.test',
    'missing-tld@localhost',
    ' leading@synthetic-a.example.test',
    'trailing@synthetic-a.example.test ',
    'has space@synthetic-a.example.test',
    `${'a'.repeat(245)}@example.test`,
  ]) {
    await expect(issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: badEmail, role: 'SALES' })).rejects.toMatchObject(
      appError('invalid_input'),
    )
  }

  await expect(
    issueMemberInviteInDb(
      adminEntryDb,
      { tenantId: tenantA, userId: ownerA, ip: 'not-an-ip' },
      { email: 'valid-ip-check@synthetic-a.example.test', role: 'VIEWER' },
    ),
  ).rejects.toMatchObject(appError('invalid_input'))

  await expect(
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, {
      email: 'extra-key@synthetic-a.example.test',
      role: 'VIEWER',
      status: 'ACCEPTED',
    } as unknown as {
      email: string
      role: AssignableInviteRole
    }),
  ).rejects.toMatchObject(appError('invalid_input'))

  expect(await snapshotTenant(tenantA)).toStrictEqual(beforeA)
  expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
})

it('已有成员拒绝且零写入：目标邮箱属于本租户在任或已停用成员（含大小写变体）时拒绝，不影响旁户', async () => {
  const beforeA = await snapshotTenant(tenantA)
  const beforeB = await snapshotTenant(tenantB)

  for (const existingEmail of [
    'owner.a@synthetic-a.example.test',
    'OWNER.A@SYNTHETIC-A.EXAMPLE.TEST',
    'sales.a@synthetic-a.example.test',
    'suspended-a@synthetic-a.example.test',
    'SUSPENDED-A@Synthetic-A.Example.Test',
  ]) {
    await expect(issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: existingEmail, role: 'EDITOR' })).rejects.toMatchObject(
      appError('conflict'),
    )
  }

  expect(await snapshotTenant(tenantA)).toStrictEqual(beforeA)
  expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
})

it('成员限额与事务原子性：达到租户覆盖上限或 R-061 默认 10 人上限均拒绝且零写入；外层事务回滚不残留邀请或审计；旁户独立签发正常', async () => {
  expect(DEFAULT_FREE_LIMIT_MEMBERS).toBe(10)
  const beforeB = await snapshotTenant(tenantB)

  // tenantA 当前有 6 名 ACTIVE 成员 + 1 名 SUSPENDED 成员：设覆盖上限为 6 时立即满员拒绝。
  await asPlatform(async (tx) => {
    await tx.query('UPDATE tenant SET free_limit_members = 6 WHERE id = $1::uuid', [tenantA])
  })
  const atCustomCap = await snapshotTenant(tenantA)
  await expect(
    issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'over-custom-cap@synthetic-a.example.test', role: 'SALES' }),
  ).rejects.toMatchObject(appError('precondition_failed'))
  expect(await snapshotTenant(tenantA)).toStrictEqual(atCustomCap)

  // 设覆盖上限为 7（6 名 ACTIVE < 7，SUSPENDED 不占用在任名额）时验证外层事务失败时邀请与审计原子回滚。
  await asPlatform(async (tx) => {
    await tx.query('UPDATE tenant SET free_limit_members = 7 WHERE id = $1::uuid', [tenantA])
  })
  const beforeRollback = await snapshotTenant(tenantA)
  const callerAbort = new Error('caller cancelled transaction after issuing invite')
  await expect(
    adminEntryDb.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, async (tx) => {
      const res = await issueMemberInviteInTx(tx, { email: 'rolled-back@synthetic-a.example.test', role: 'VIEWER' })
      expect(res.created).toBe(true)
      throw callerAbort
    }),
  ).rejects.toBe(callerAbort)
  expect(await snapshotTenant(tenantA)).toStrictEqual(beforeRollback)

  // 恢复 free_limit_members = NULL（平台默认 10 人）并补足至 10 名在任成员：第 11 人签发被拒且零写入。
  try {
    await asPlatform(async (tx) => {
      await tx.query('UPDATE tenant SET free_limit_members = NULL WHERE id = $1::uuid', [tenantA])
      for (const n of [1, 2, 3, 4]) {
        const uid = extraViewer(n)
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [
          uid,
          `seat-fill-${n}@synthetic-a.example.test`,
          `补位成员 ${n}`,
        ])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'VIEWER', 'ACTIVE')", [tenantA, uid])
      }
    })
    const atDefaultTen = await snapshotTenant(tenantA)
    expect(atDefaultTen.members.filter((m) => m.status === 'ACTIVE')).toHaveLength(10)

    await expect(
      issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: ownerA }, { email: 'eleventh@synthetic-a.example.test', role: 'VIEWER' }),
    ).rejects.toMatchObject(appError('precondition_failed'))
    expect(await snapshotTenant(tenantA)).toStrictEqual(atDefaultTen)

    // 此时旁户 tenantB（2 名在任成员 < 上限 3）仍可正常独立签发，且不影响 tenantA。
    expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
    const issuedB = await issueMemberInviteInDb(
      adminEntryDb,
      { tenantId: tenantB, userId: ownerB },
      { email: 'fresh-member-b@synthetic-b.example.test', role: 'EDITOR' },
    )
    expect(issuedB.created).toBe(true)
    const afterB = await snapshotTenant(tenantB)
    expect(afterB.invites).toHaveLength(beforeB.invites.length + 1)
    expect(afterB.audits).toHaveLength(beforeB.audits.length + 1)
    expect(await snapshotTenant(tenantA)).toStrictEqual(atDefaultTen)
  } finally {
    await asPlatform(async (tx) => {
      for (const n of [1, 2, 3, 4]) {
        await tx.query('DELETE FROM user_account WHERE id = $1::uuid', [extraViewer(n)])
      }
    })
  }
})

it('成员权限变更即时生效：ADMIN 被降级为 VIEWER 后立即失去邀请签发权且零写入', async () => {
  const beforeB = await snapshotTenant(tenantB)
  await asPlatform(async (tx) => {
    await tx.query("UPDATE membership SET role = 'VIEWER' WHERE tenant_id = $1::uuid AND user_id = $2::uuid", [tenantA, adminA])
  })
  try {
    const afterDemote = await snapshotTenant(tenantA)
    await expect(
      issueMemberInviteInDb(adminEntryDb, { tenantId: tenantA, userId: adminA }, { email: 'after-demote@synthetic-a.example.test', role: 'VIEWER' }),
    ).rejects.toMatchObject(appError('forbidden'))
    expect(await snapshotTenant(tenantA)).toStrictEqual(afterDemote)
    expect(await snapshotTenant(tenantB)).toStrictEqual(beforeB)
  } finally {
    await asPlatform(async (tx) => {
      await tx.query("UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1::uuid AND user_id = $2::uuid", [tenantA, adminA])
    })
  }
})
