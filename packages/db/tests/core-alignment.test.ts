// @platform/core 与数据库 Schema / 0007_core_mirror.sql 对齐核对（DATABASE.md §3 第 6 条、FRZ-04 清单 ⑤）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ACTION_AUTONOMY,
  ADMIN_LOCALES,
  DATA_LEVELS,
  MACHINES,
  PERMISSIONS,
  PERMISSION_MATRIX,
  ROLES,
  SITE_LOCALES,
  STAFF_ROLES,
  TRUST_LEVELS,
  TRUST_REQUIREMENTS,
} from '../../core/src/index.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

let t: TestDb

const q = <R>(sql: string, params: unknown[] = []) => t.admin.query<R>(sql, params).then((r) => r.rows)

function parseEnumFromCheckDef(def: string): string[] {
  if (!/=\s*ANY\s*\(\s*ARRAY\[|\bIN\s*\(/i.test(def)) return []
  const values: string[] = []
  for (const m of def.matchAll(/'([^']+)'/g)) {
    if (m[1]) values.push(m[1])
  }
  return values
}

async function getColumnCheckEnums(tableName: string, columnName: string): Promise<string[]> {
  const rows = await q<{ conname: string; def: string }>(
    `SELECT con.conname, pg_get_constraintdef(con.oid) AS def
     FROM pg_constraint con
     JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
     WHERE con.conrelid = $1::regclass
       AND con.contype = 'c'
       AND cardinality(con.conkey) = 1
       AND a.attname = $2
       AND NOT a.attisdropped
     ORDER BY con.conname`,
    [tableName, columnName],
  )
  const enumConstraints = rows.map((r) => ({ ...r, values: parseEnumFromCheckDef(r.def) })).filter((r) => r.values.length > 0)
  expect(enumConstraints, `${tableName}.${columnName} 上应当恰好有一条枚举 CHECK 约束`).toHaveLength(1)
  return enumConstraints[0]?.values ?? []
}

function expectSetEqual(actual: readonly string[], expected: readonly string[], label: string): void {
  expect(new Set(actual).size, `${label} 不应包含重复值`).toBe(actual.length)
  expect([...actual].sort(), `${label} 与 @platform/core 定义不一致`).toEqual([...expected].sort())
}

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(async () => {
  await t.close()
})

describe('@platform/core 与数据库镜像函数 / CHECK 约束对齐', () => {
  it('1. app_roles() 与 membership.role CHECK 约束 === ROLES（6 个角色）', async () => {
    const fnRows = await q<{ v: string[] }>('SELECT app_roles() AS v')
    const fnRoles = fnRows[0]?.v ?? []
    expect(fnRoles).toHaveLength(ROLES.length)
    expectSetEqual(fnRoles, ROLES, 'app_roles()')

    const checkRoles = await getColumnCheckEnums('membership', 'role')
    expectSetEqual(checkRoles, ROLES, 'membership.role CHECK')
  })

  it('2. app_staff_roles() 与 staff_account.role CHECK 约束 === STAFF_ROLES（5 个员工角色）', async () => {
    const fnRows = await q<{ v: string[] }>('SELECT app_staff_roles() AS v')
    const fnRoles = fnRows[0]?.v ?? []
    expect(fnRoles).toHaveLength(STAFF_ROLES.length)
    expectSetEqual(fnRoles, STAFF_ROLES, 'app_staff_roles()')

    const checkRoles = await getColumnCheckEnums('staff_account', 'role')
    expectSetEqual(checkRoles, STAFF_ROLES, 'staff_account.role CHECK')
  })

  it('3. role_grant.permission CHECK 约束与 app_permission_marks() === PERMISSIONS / PERMISSION_MATRIX', async () => {
    const checkPerms = await getColumnCheckEnums('role_grant', 'permission')
    expectSetEqual(checkPerms, PERMISSIONS, 'role_grant.permission CHECK')

    for (const perm of PERMISSIONS) {
      const r = await q<{ marks: Record<string, string> | null }>('SELECT app_permission_marks($1) AS marks', [perm])
      expect(r[0]?.marks, `app_permission_marks('${perm}')`).toEqual(PERMISSION_MATRIX[perm].marks)
    }

    const unknown = await q<{ marks: Record<string, string> | null }>("SELECT app_permission_marks('unknown.permission') AS marks")
    expect(unknown[0]?.marks).toBeNull()
  })

  it('4. app_trust_levels()、tenant.trust_level CHECK 与 app_trust_requirement() === TRUST_LEVELS / TRUST_REQUIREMENTS', async () => {
    const fnRows = await q<{ v: string[] }>('SELECT app_trust_levels() AS v')
    expectSetEqual(fnRows[0]?.v ?? [], TRUST_LEVELS, 'app_trust_levels()')

    const checkLevels = await getColumnCheckEnums('tenant', 'trust_level')
    expectSetEqual(checkLevels, TRUST_LEVELS, 'tenant.trust_level CHECK')

    for (const [cap, level] of Object.entries(TRUST_REQUIREMENTS)) {
      const r = await q<{ req: string | null }>('SELECT app_trust_requirement($1) AS req', [cap])
      expect(r[0]?.req, `app_trust_requirement('${cap}')`).toBe(level)
    }

    const pspConnect = await q<{ req: string | null }>("SELECT app_trust_requirement('psp.connect') AS req")
    expect(pspConnect[0]?.req).toBe('T1')
    const collectOffline = await q<{ req: string | null }>("SELECT app_trust_requirement('payment.collect_offline') AS req")
    expect(collectOffline[0]?.req).toBe('T1')

    const unknown = await q<{ req: string | null }>("SELECT app_trust_requirement('unknown.capability') AS req")
    expect(unknown[0]?.req).toBeNull()
  })

  it('5. app_data_levels() 与 source_file / knowledge_chunk / model_policy 的 data_level CHECK === DATA_LEVELS', async () => {
    const fnRows = await q<{ v: string[] }>('SELECT app_data_levels() AS v')
    expectSetEqual(fnRows[0]?.v ?? [], DATA_LEVELS, 'app_data_levels()')

    for (const table of ['source_file', 'knowledge_chunk', 'model_policy'] as const) {
      const checkLevels = await getColumnCheckEnums(table, 'data_level')
      expectSetEqual(checkLevels, DATA_LEVELS, `${table}.data_level CHECK`)
    }
  })

  it('6. app_site_locales() === SITE_LOCALES（15 种），app_admin_locales() === ADMIN_LOCALES（3 种）', async () => {
    const siteRows = await q<{ v: string[] }>('SELECT app_site_locales() AS v')
    expect(siteRows[0]?.v ?? []).toHaveLength(15)
    expectSetEqual(siteRows[0]?.v ?? [], SITE_LOCALES, 'app_site_locales()')

    const adminRows = await q<{ v: string[] }>('SELECT app_admin_locales() AS v')
    expect(adminRows[0]?.v ?? []).toHaveLength(3)
    expectSetEqual(adminRows[0]?.v ?? [], ADMIN_LOCALES, 'app_admin_locales()')
  })

  it('7. app_action_autonomy_max() 与 app_grant_max_days() === ACTION_AUTONOMY / R-090（L2 动作 90 天）', async () => {
    const actions = Object.entries(ACTION_AUTONOMY)
    expect(actions).toHaveLength(15)
    expect(actions.filter(([, cfg]) => cfg.max === 'L2')).toHaveLength(5)

    for (const [action, cfg] of actions) {
      const maxRow = await q<{ m: string | null }>('SELECT app_action_autonomy_max($1) AS m', [action])
      expect(maxRow[0]?.m, `app_action_autonomy_max('${action}')`).toBe(cfg.max)

      const daysRow = await q<{ d: number | null }>('SELECT app_grant_max_days($1) AS d', [action])
      expect(daysRow[0]?.d ?? null, `app_grant_max_days('${action}')`).toBe(cfg.max === 'L2' ? 90 : null)
    }

    const unknownMax = await q<{ m: string | null }>("SELECT app_action_autonomy_max('unknown.action') AS m")
    expect(unknownMax[0]?.m).toBeNull()
    const unknownDays = await q<{ d: number | null }>("SELECT app_grant_max_days('unknown.action') AS d")
    expect(unknownDays[0]?.d ?? null).toBeNull()
  })

  it('8. MACHINES 全部落库状态机与 deal.stage 的 CHECK 约束逐字一致', async () => {
    const persisted = Object.values(MACHINES).filter(
      (m): m is (typeof MACHINES)[keyof typeof MACHINES] & { storage: { table: string; column: string } } => m.storage !== 'derived',
    )
    expect(persisted.length).toBeGreaterThanOrEqual(11)

    for (const machine of persisted) {
      const checkStates = await getColumnCheckEnums(machine.storage.table, machine.storage.column)
      expectSetEqual(checkStates, machine.states, `${machine.key} (${machine.storage.table}.${machine.storage.column})`)
    }

    const dealStageStates = await getColumnCheckEnums('deal', 'stage')
    expectSetEqual(dealStageStates, ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST'], 'deal.stage CHECK (R-115)')
  })

  it('9. app_member_role()、app_member_can() 与 app_is_program_session() 在真实表数据上的行为', async () => {
    const tenantId = 'aaaa0007-0000-4000-8000-000000000001'
    const ownerId = 'aaaa0007-1111-4000-8000-000000000001'
    const editorId = 'aaaa0007-1111-4000-8000-000000000002'
    const editorMembershipId = 'aaaa0007-6666-4000-8000-000000000002'
    const grantId1 = 'aaaa0007-7777-4000-8000-000000000001'
    const grantId2 = 'aaaa0007-7777-4000-8000-000000000002'

    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantId}', 'core-align-tenant', 'Core Align Co.', '对齐验证租户', 'MY', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${ownerId}', 'owner-align@example.com', '对齐老板'),
        ('${editorId}', 'editor-align@example.com', '对齐编辑');
      INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
        ('aaaa0007-6666-4000-8000-000000000001', '${tenantId}', '${ownerId}', 'OWNER', 'ACTIVE'),
        ('${editorMembershipId}', '${tenantId}', '${editorId}', 'EDITOR', 'ACTIVE');
      RESET ROLE;
    `)

    const editorCanPublish = () =>
      t.appDriver.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(
          "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true)",
          [tenantId, editorId],
        )
        const roleRes = await tx.query<{ role: string | null }>('SELECT app_member_role($1, $2) AS role', [tenantId, editorId])
        const pubRes = await tx.query<{ can: boolean }>("SELECT app_member_can($1, 'site.publish', 'write') AS can", [tenantId])
        const pageRes = await tx.query<{ can: boolean }>("SELECT app_member_can($1, 'page.edit', 'write') AS can", [tenantId])
        return { role: roleRes.rows[0]?.role ?? null, canPublish: pubRes.rows[0]?.can ?? false, canEditPage: pageRes.rows[0]?.can ?? false }
      })

    expect(await editorCanPublish()).toEqual({ role: 'EDITOR', canPublish: false, canEditPage: true })

    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO role_grant (id, tenant_id, membership_id, permission, granted_by)
      VALUES ('${grantId1}', '${tenantId}', '${editorMembershipId}', 'site.publish', '${ownerId}');
      RESET ROLE;
    `)
    expect(await editorCanPublish()).toEqual({ role: 'EDITOR', canPublish: true, canEditPage: true })

    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE role_grant SET revoked_at = now(), revoked_by = '${ownerId}' WHERE id = '${grantId1}';
      RESET ROLE;
    `)
    expect(await editorCanPublish()).toEqual({ role: 'EDITOR', canPublish: false, canEditPage: true })

    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO role_grant (id, tenant_id, membership_id, permission, granted_by)
      VALUES ('${grantId2}', '${tenantId}', '${editorMembershipId}', 'site.publish', '${ownerId}');
      RESET ROLE;
    `)
    expect(await editorCanPublish()).toEqual({ role: 'EDITOR', canPublish: true, canEditPage: true })

    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = '${editorMembershipId}';
      RESET ROLE;
    `)
    expect(await editorCanPublish()).toEqual({ role: null, canPublish: false, canEditPage: false })

    // app_is_program_session()（以 app_login 登录角色在事务内切 app_user 验证）
    const progNoInitiator = await t.appDriver.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true), set_config('app.initiator', '', true)", [
        tenantId,
      ])
      return (await tx.query<{ ok: boolean }>('SELECT app_is_program_session() AS ok')).rows[0]?.ok
    })
    expect(progNoInitiator).toBe(false)

    const progSystem = await t.appDriver.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true)", [
        tenantId,
      ])
      return (await tx.query<{ ok: boolean }>('SELECT app_is_program_session() AS ok')).rows[0]?.ok
    })
    expect(progSystem).toBe(true)

    const progMember = await t.appDriver.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true)", [
        tenantId,
        ownerId,
      ])
      return (await tx.query<{ ok: boolean }>('SELECT app_is_program_session() AS ok')).rows[0]?.ok
    })
    expect(progMember).toBe(false)
  })
})
