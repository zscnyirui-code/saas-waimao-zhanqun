// I2-03 / C10-05 / I3-02. Already-resolved fixture sites, repository intake and explicit local Ops SQL.
// No HTTP, automatic routing, notifications or enforcement.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { acceptFooterReportInDb } from '@platform/db-repositories'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const site = (slug: string) => ({ tenantId: randomUUID(), canonicalSiteUrl: 'https://' + slug + '.example.invalid/' })
type Site = ReturnType<typeof site>

it('页脚反馈结案后重投仍返回相同回执，不重开、不重复记审计；新编号和旁店各自保留新进记录', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = site('fixture-a')
    const b = site('fixture-b')
    const intake = randomUUID()
    const reviewer = randomUUID()
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${a.tenantId}','fixture-a','Fixture A','甲','MY','lighting','1.0','ACTIVE'),
      ('${b.tenantId}','fixture-b','Fixture B','乙','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${intake}','intake@example.invalid','Intake'), ('${reviewer}','review@example.invalid','Review');
    INSERT INTO staff_account(user_id,role) VALUES ('${intake}','OPERATIONS'), ('${reviewer}','REVIEWER');`)

    const ops = createEntryDb(t.appDriver, 'ops')
    const original = randomUUID()
    async function submit(s: Site, submissionId = original) {
      const edge = createEntryDb(t.appDriver, 'edge')
      const result = await acceptFooterReportInDb(edge, s, { category: 'OTHER', submissionId })
      expect(result).toStrictEqual({ accepted: true })
    }

    // Independent reads through Ops after each commit. The public receipt never supplies an internal ID.
    function reports(s: Site) {
      return ops.asPlatform({ tenantId: s.tenantId, staffId: intake, reason: '核对页脚反馈状态' }, async (tx) => {
        const { rows } = await tx.query<{ id: string; updated_at: string } & Record<string, unknown>>(
          `SELECT id,tenant_id,target_url,source,category,status,assignee_id,resolution_note,
           resolved_by,resolved_at::text,received_at::text,updated_at::text
         FROM abuse_report WHERE tenant_id=$1 ORDER BY id`,
          [s.tenantId],
        )
        return rows
      })
    }
    function journal() {
      return ops.asPlatform({ staffId: reviewer, reason: '核对本轮反馈审计' }, async (tx) => {
        const { rows } = await tx.query(`SELECT id,tenant_id,actor_type,actor_id,staff_id,access_reason,action,target_id,metadata
        FROM audit_log WHERE target_type='abuse_report' ORDER BY id`)
        return rows
      })
    }
    const fresh = (s: Site) => ({
      id: expect.any(String),
      tenant_id: s.tenantId,
      target_url: s.canonicalSiteUrl,
      source: 'SITE_FOOTER',
      category: 'OTHER',
      status: 'NEW',
      assignee_id: null,
      resolution_note: null,
      resolved_by: null,
      resolved_at: null,
      received_at: expect.any(String),
      updated_at: expect.any(String),
    })
    await submit(a)
    await submit(b)
    const initial = await reports(a)
    const peer = await reports(b)
    expect(initial).toStrictEqual([fresh(a)])
    expect(peer).toStrictEqual([fresh(b)])
    const first = initial[0]
    if (!first) throw new Error('Expected one original report')
    expect(first.id).not.toBe(peer[0]?.id)
    expect(await journal()).toStrictEqual([])

    const tenantId = a.tenantId
    const target = first.id
    const scope = [tenantId, target]
    const triageReason = '分拣普通页脚反馈'
    const reviewReason = '记录本次复核结论'
    const note = '合成示例：无需进一步处置。'
    await ops.asPlatform({ tenantId, staffId: intake, reason: triageReason }, async (tx) => {
      const r = await tx.query(
        `UPDATE abuse_report SET status='IN_REVIEW',assignee_id=$3
      WHERE tenant_id=$1 AND id=$2 AND status='NEW'`,
        [...scope, reviewer],
      )
      expect(r.rowCount).toBe(1)
    })
    const triaged = await reports(a)
    expect(triaged).toStrictEqual([{ ...first, status: 'IN_REVIEW', assignee_id: reviewer, updated_at: expect.any(String) }])
    // 0970 stores a platform receipt with the affected tenant ID and changed column names only.
    // A timestamp belongs in changed only if it differs; clocks need not tick between commits.
    function receipt(staff: string, reason: string, fields: string[], before: string | undefined, after: string | undefined) {
      return {
        id: expect.any(String),
        tenant_id: null,
        actor_type: 'STAFF',
        actor_id: staff,
        staff_id: staff,
        access_reason: reason,
        action: 'abuse_report.update',
        target_id: target,
        metadata: { tenant_id: tenantId, changed: before === after ? fields : [...fields, 'updated_at'] },
      }
    }
    const assigned = receipt(intake, triageReason, ['status', 'assignee_id'], first.updated_at, triaged[0]?.updated_at)
    const assignment = await journal()
    expect(assignment).toStrictEqual([assigned])

    await ops.asPlatform({ tenantId, staffId: reviewer, reason: reviewReason }, async (tx) => {
      const r = await tx.query(
        `UPDATE abuse_report SET status='DISMISSED',resolution_note=$3
      WHERE tenant_id=$1 AND id=$2 AND status='IN_REVIEW' AND assignee_id=$4`,
        [...scope, note, reviewer],
      )
      expect(r.rowCount).toBe(1)
    })
    const closed = await reports(a)
    expect(closed).toStrictEqual([
      {
        ...first,
        status: 'DISMISSED',
        assignee_id: reviewer,
        resolution_note: note,
        resolved_by: reviewer,
        resolved_at: expect.any(String),
        updated_at: expect.any(String),
      },
    ])
    const resolved = receipt(reviewer, reviewReason, ['status', 'resolution_note', 'resolved_by', 'resolved_at'], triaged[0]?.updated_at, closed[0]?.updated_at)
    const receipts = await journal()
    expect(receipts).toHaveLength(2)
    expect(receipts).toEqual(expect.arrayContaining([...assignment, resolved]))

    await submit(a)
    expect(await reports(a)).toStrictEqual(closed)
    expect(await journal()).toStrictEqual(receipts)
    await submit(a, randomUUID())
    await submit(a)
    await submit(b)
    const after = await reports(a)
    expect(after).toHaveLength(2)
    expect(after).toEqual(expect.arrayContaining([...closed, fresh(a)]))
    expect(await reports(b)).toStrictEqual(peer)
    expect(await journal()).toStrictEqual(receipts)
  } finally {
    await t.close()
  }
}, 120_000)
