// J4 / #1108: only fresh, isolated PGlite instances. No retained database or deployment.
import { readFileSync } from 'node:fs'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { loadMigrations, migrateUp } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../../db-repositories/src/index.ts'

const plan = new URL('../../../docs/engineering/runbooks/J4-staff-audit-upgrade-plan.md', import.meta.url)
const staffId = 'ac400000-1108-4000-8000-000000000001'
const target = loadMigrations()
const baseline = target.filter((f) => Number(f.name.slice(0, 4)) <= 6)
const barrier = target.findIndex((f) => f.name === '0900_i3_audit_log.sql')

async function history(t: TestDb) {
  return (await t.admin.query('SELECT name, sha256 FROM public.schema_migration ORDER BY name')).rows
}

async function checkPlan(t: TestDb, rows: number, columns: number) {
  // Execute the documented instructions themselves, not a reimplementation of the check.
  const blocks = [...readFileSync(plan, 'utf8').matchAll(/^```sql[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)]
  expect(blocks).toHaveLength(1)
  const sql = (blocks[0]?.[1] ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  expect(sql).toEqual([
    expect.stringMatching(/^BEGIN\s+READ\s+ONLY$/i),
    expect.stringMatching(/^SET\s+LOCAL\s+ROLE\s+app_platform$/i),
    expect.stringMatching(/^SELECT\s/i),
    expect.stringMatching(/^ROLLBACK$/i),
  ])
  const [begin, role, query, end] = sql as [string, string, string, string]
  const before = await history(t)
  await t.admin.exec(begin)
  try {
    await t.admin.exec(role)
    expect((await t.admin.query("SELECT current_user AS role, current_setting('transaction_read_only') AS mode")).rows).toEqual([
      { role: 'app_platform', mode: 'on' },
    ])
    const result = await t.admin.query(query)
    expect(result.rows).toHaveLength(1)
    const counts = result.rows[0] ?? {}
    expect(Object.keys(counts).sort()).toEqual(['staff_columns', 'staff_rows'])
    expect(String(counts.staff_rows)).toBe(String(rows))
    expect(String(counts.staff_columns)).toBe(String(columns))
  } finally {
    await t.admin.exec(end)
  }
  expect(await history(t)).toEqual(before)
  if (rows > 0) {
    // FORCE RLS hides these rows from the unqualified owner: never report a false empty result.
    await t.admin.exec(begin)
    try {
      expect((await t.admin.query("SELECT current_user AS role, current_setting('transaction_read_only') AS mode")).rows).toEqual([
        { role: 'app_owner', mode: 'on' },
      ])
      expect((await t.admin.query("SELECT count(*) AS visible FROM public.audit_log WHERE actor_type='STAFF'")).rows).toEqual([{ visible: 0 }])
      expect((await t.admin.query(query)).rows).toEqual([])
    } finally {
      await t.admin.exec(end)
    }
  }
}

async function registerHistory(t: TestDb) {
  const repo = createExtendedPgRepositories(t.db)
  const { endpointId } = await repo.registerModelEndpointByPlatform({
    staffId,
    reason: '合成公开文案端点登记',
    key: 'j4-public-sg',
    provider: 'self-hosted',
    model: 'j4-public',
    baseUrl: 'https://j4-fixture.example/v1',
    hosting: 'SELF_HOSTED',
    dataRegion: 'SG',
    allowsPersonalData: false,
  })
  const { policyId } = await repo.registerModelPolicyByPlatform({
    staffId,
    reason: '合成公开文案策略登记',
    taskKey: 'site.copy_generate',
    dataLevel: 'PUBLIC',
    primaryEndpointId: endpointId,
    maxOutputTokens: 2048,
    timeoutMs: 30_000,
  })
  return { endpointId, policyId }
}

async function snapshot(t: TestDb) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const audits = await tx.query(`SELECT id, tenant_id, actor_type, actor_id, action, target_type, target_id, ip, metadata, created_at
      FROM public.audit_log WHERE actor_type = 'STAFF' ORDER BY action, id`)
    const links = await tx.query(`SELECT p.id AS policy, e.id AS endpoint, p.data_level
      FROM public.model_policy p JOIN public.model_endpoint e ON e.id = p.primary_endpoint_id
      WHERE e.key = 'j4-public-sg' AND p.task_key = 'site.copy_generate'`)
    const staff = await tx.query('SELECT user_id FROM public.staff_account WHERE user_id = $1', [staffId])
    return { audits: audits.rows, links: links.rows, staff: staff.rows }
  })
}

it.each(['empty', 'staff-only', 'staff-history'] as const)(
  'J4: six-file baseline → full migration set (%s)',
  async (fixture) => {
    expect(baseline.map((f) => f.name.slice(0, 4))).toEqual(['0001', '0002', '0003', '0004', '0005', '0006'])
    expect(barrier).toBeGreaterThan(baseline.length)
    expect(target.some((f) => f.name === '1013_c6_publish_fact_expiry_utc.sql')).toBe(true)
    const t = await createTestDb({ engine: 'pglite', files: baseline, cache: false })
    try {
      if (fixture !== 'empty') {
        await t.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'j4-staff@example.test','Synthetic operator')", [staffId])
          await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'CONSULTANT')", [staffId])
        })
      }
      const ids = fixture === 'staff-history' ? await registerHistory(t) : null
      const original = await snapshot(t)
      expect(original.staff).toEqual(fixture === 'empty' ? [] : [{ user_id: staffId }])
      if (ids) {
        expect(original.links).toEqual([{ policy: ids.policyId, endpoint: ids.endpointId, data_level: 'PUBLIC' }])
        expect(original.audits).toMatchObject([
          { actor_id: staffId, action: 'model_endpoint.register', target_id: ids.endpointId, metadata: { reason: '合成公开文案端点登记' } },
          {
            actor_id: staffId,
            action: 'model_policy.register',
            target_id: ids.policyId,
            metadata: { reason: '合成公开文案策略登记', primaryEndpointId: ids.endpointId },
          },
        ])
      } else {
        expect(original.links).toEqual([])
        expect(original.audits).toEqual([])
      }
      expect(await history(t)).toEqual(baseline.map(({ name, sha256 }) => ({ name, sha256 })))
      await checkPlan(t, ids ? 2 : 0, 0)
      expect(await snapshot(t)).toEqual(original)

      // On a throwaway clone only, demonstrate the actual barrier even after a clean file preflight.
      const migration = migrateUp(t.admin, { files: target })
      if (ids) {
        await expect(migration).rejects.toMatchObject({
          message: expect.stringContaining('0900_i3_audit_log.sql'),
          cause: { code: '23514', message: expect.stringContaining('audit_log_staff_shape') },
        })
      } else {
        expect((await migration).applied).toEqual(target.slice(baseline.length).map((f) => f.name))
      }
      const applied = ids ? target.slice(0, barrier) : target
      expect(await history(t)).toEqual(applied.map(({ name, sha256 }) => ({ name, sha256 })))
      expect(await snapshot(t)).toEqual(original)
      await checkPlan(t, ids ? 2 : 0, ids ? 0 : 3)
      expect(await snapshot(t)).toEqual(original)
    } finally {
      await t.close()
    }
  },
  120_000,
)
