// J4 × I1-04 / I3-01. Two synthetic stores and an in-process PGlite; no rollout or live database.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const staff = { staffId: randomUUID(), reason: '合成灰度调整及审计一致性验收' }
const key = 'jfour.override_retry'
const shop = (slug: string) => ({ slug, tenantId: randomUUID(), userId: randomUUID() })
type Shop = ReturnType<typeof shop>

async function seed(db: TestDb, shops: Shop[]) {
  await db.db.asPlatform(staff, async (tx) => {
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'ops@retry.example','Operator',now())", [staff.staffId])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staff.staffId])
    for (const { tenantId, userId, slug } of shops) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
          VALUES ($1,$2,$2,$2,'MY','lighting','1.0','ACTIVE')`,
        [tenantId, slug],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'Synthetic owner',now())", [
        userId,
        `${slug}@retry.example`,
      ])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    }
  })
}

it('单店灰度新增和改写：审计拒写均回退，恢复后沿用同一目标并且每次只追加一条记录', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = shop('retry-store')
    const b = shop('stable-store')
    await seed(db, [a, b])
    const opsDb = createEntryDb(db.appDriver, 'ops')
    const ops = createEnvAndReleaseGovernanceService({ db: opsDb })
    const admin = createEnvAndReleaseGovernanceService({ db: createEntryDb(db.appDriver, 'admin') })

    // 商户端读生效值，运营端另开事务核对存储和审计，不依赖写入方法的返回。
    async function snapshot({ tenantId, userId }: Shop) {
      const active = await admin.isFeatureEnabledForTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, key)
      return opsDb.asPlatform({ ...staff, tenantId }, async (tx) => {
        const overrides = await tx.query<{ id: string }>(
          'SELECT id, enabled, reason, set_by, created_at, updated_at FROM feature_flag_tenant WHERE tenant_id = $1 AND flag_key = $2',
          [tenantId, key],
        )
        const audits = await tx.query<{ id: string }>(
          `SELECT id, actor_type, actor_id, staff_id, access_reason, target_type, target_id, metadata
            FROM audit_log WHERE tenant_id = $1 AND action = 'j4.feature_flag.tenant_override' ORDER BY id`,
          [tenantId],
        )
        return { active, rows: overrides.rows, events: audits.rows }
      })
    }

    await ops.upsertFeatureFlag(staff, { key, description: 'Synthetic QA pilot', enabled: true, rolloutPercent: 0 })
    await ops.setTenantFeatureOverride(staff, { tenantId: b.tenantId, flagKey: key, enabled: true, reason: '独立对照组' })
    const control = await snapshot(b)
    expect(control).toMatchObject({ active: true, rows: [{ enabled: true, reason: '独立对照组' }], events: [{ metadata: { flagKey: key, enabled: true } }] })
    let before = await snapshot(a)
    expect(before).toEqual({ active: false, rows: [], events: [] })

    for (const enabled of [true, false]) {
      const reason = enabled ? '批准试用此功能' : '按计划结束试用'
      const change = { tenantId: a.tenantId, flagKey: key, enabled, reason }
      // 仅临时增加测试约束，令这次写入在落审计时失败；不修改任何已有约束。
      await db.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT fixture_j4_override
        CHECK (tenant_id IS DISTINCT FROM '${a.tenantId}'::uuid OR action <> 'j4.feature_flag.tenant_override') NOT VALID`)
      try {
        await expect(ops.setTenantFeatureOverride(staff, change)).rejects.toMatchObject({ code: '23514', constraint: 'fixture_j4_override' })
        expect(await snapshot(a)).toEqual(before)
        expect(await snapshot(b)).toEqual(control)
      } finally {
        await db.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_j4_override')
      }

      await ops.setTenantFeatureOverride(staff, change)
      const after = await snapshot(a)
      expect(after.active).toBe(enabled)
      expect(after.rows).toMatchObject([{ id: before.rows[0]?.id ?? expect.any(String), enabled, reason, set_by: staff.staffId }])
      const targetId = after.rows[0]?.id
      expect(targetId).not.toBe(control.rows[0]?.id)
      expect(after.events).toHaveLength(before.events.length + 1)
      expect(after.events).toEqual(expect.arrayContaining(before.events))
      const added = after.events.filter((row) => !before.events.some((prev) => prev.id === row.id))
      expect(added).toEqual([
        {
          id: expect.any(String),
          actor_type: 'STAFF',
          actor_id: staff.staffId,
          staff_id: staff.staffId,
          access_reason: staff.reason,
          target_type: 'feature_flag_tenant',
          target_id: targetId,
          metadata: { flagKey: key, enabled },
        },
      ])
      expect(await snapshot(b)).toEqual(control)
      before = after
    }
  } finally {
    await db.close()
  }
}, 120_000)
