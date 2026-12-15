// G4-01..04: fixture SQL models report generation states, not an automatic
// generator or mailer. Enrollment and the two readers use the actual local code.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createWeeklyReportReader, type PublishedWeeklyReport } from '@platform/db-repositories/weekly-report-reader'
import { expect, it, vi } from 'vitest'
import { POST } from '@/app/api/reports/weekly/recipients/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

it('新周报失败和重试时仍可读上一期；就绪后所有者与登记成员重连均只见完整新一期', async () => {
  const db = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline weekly report fixture'))
  try {
    const { breakConnections } = db
    if (!breakConnections) throw new Error('Required local in-memory bridge')
    const tenantId = randomUUID()
    const owner = { tenantId, userId: randomUUID() }
    const member = { tenantId, userId: randomUUID() }
    const previous: PublishedWeeklyReport = {
      id: randomUUID(),
      weekStart: '2026-12-07',
      generatedAt: '2026-12-14T02:00:00.000Z',
      status: 'READY',
      metrics: { visits: 27, inquiries: 3 },
      todos: [{ kind: 'UNREPLIED_INQUIRY', count: 2 }],
      suggestions: [{ basis: { metric: 'inquiries' }, text: { en: 'Review the two open inquiries.', 'zh-CN': '查看两条待回复询盘。' } }],
    }
    const current: PublishedWeeklyReport = {
      id: randomUUID(),
      weekStart: '2026-12-14',
      generatedAt: '2026-12-21T02:30:00.000Z',
      status: 'READY',
      metrics: { visits: 42, inquiries: 0 },
      todos: [],
      suggestions: [{ basis: { metric: 'visits' }, text: { en: 'Check the most visited products.', 'zh-CN': '查看访问量最高的商品。' } }],
    }

    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES($1,'weekly-copy','Fixture Lighting','示例灯饰','MY','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      await tx.query(
        `INSERT INTO user_account(id,email,display_name)
        VALUES ($1,'owner@weekly.example.test','Fixture Owner'),($2,'member@weekly.example.test','Fixture Member')`,
        [owner.userId, member.userId],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'VIEWER')", [tenantId, owner.userId, member.userId])
      await tx.query(
        `INSERT INTO weekly_report(id,tenant_id,week_start,status,generated_at,metrics,todos,suggestions)
        VALUES ($1,$2,$3,'READY',$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
        [
          previous.id,
          tenantId,
          previous.weekStart,
          previous.generatedAt,
          JSON.stringify(previous.metrics),
          JSON.stringify(previous.todos),
          JSON.stringify(previous.suggestions),
        ],
      )
    })
    const openAdmin = () => createEntryDb(db.appDriver, 'admin')
    const latest = (session: typeof owner) => createWeeklyReportReader(openAdmin()).latestForMember(session)
    async function readBoth(expected: PublishedWeeklyReport) {
      for (const session of [owner, member]) expect(await latest(session)).toStrictEqual(expected)
    }

    expect(await latest(owner)).toStrictEqual(previous)
    expect(await latest(member)).toBeNull()
    getDb.mockResolvedValueOnce(openAdmin())
    currentSession.mockResolvedValueOnce(owner)
    const origin = 'https://weekly.example.test'
    const added = await POST(
      new Request(origin + '/api/reports/weekly/recipients', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ userId: member.userId }),
      }),
    )
    expect(added.status).toBe(200)
    expect(await added.json()).toEqual({ changed: true })
    await readBoth(previous)

    // Place distinctive partial data in the new row. Check each transition
    // actually occurred before checking that both readers agree on the old row.
    async function stage(sql: string, params: string[], status: string) {
      await db.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const result = await tx.query(sql + ' RETURNING id,status', [current.id, tenantId, ...params])
        expect(result.rows).toEqual([{ id: current.id, status }])
      })
    }
    await stage(
      `INSERT INTO weekly_report(id,tenant_id,week_start,status,metrics,todos)
      VALUES ($1,$2,$3,'GENERATING','{"visits":99}','[{"kind":"UNREPLIED_INQUIRY","count":9}]')`,
      [current.weekStart],
      'GENERATING',
    )
    await readBoth(previous)
    await stage(
      `UPDATE weekly_report SET status='FAILED',error='synthetic interrupted generation'
      WHERE id=$1 AND tenant_id=$2 AND status='GENERATING'`,
      [],
      'FAILED',
    )
    await breakConnections()
    await readBoth(previous)
    await stage(
      `UPDATE weekly_report SET status='GENERATING',error=NULL,metrics='{"visits":12}'
      WHERE id=$1 AND tenant_id=$2 AND status='FAILED'`,
      [],
      'GENERATING',
    )
    await readBoth(previous)
    await stage(
      `UPDATE weekly_report SET status='READY',generated_at=$3,metrics=$4::jsonb,todos=$5::jsonb,suggestions=$6::jsonb
      WHERE id=$1 AND tenant_id=$2 AND status='GENERATING'`,
      [current.generatedAt, JSON.stringify(current.metrics), JSON.stringify(current.todos), JSON.stringify(current.suggestions)],
      'READY',
    )
    await readBoth(current)
    await breakConnections()
    await readBoth(current)

    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = await tx.query('SELECT id,status,sent_at FROM weekly_report ORDER BY week_start')
      expect(rows.rows).toEqual([previous, current].map(({ id }) => ({ id, status: 'READY', sent_at: null })))
      const effects = await tx.query(`SELECT (SELECT count(*)::int FROM workflow_run) AS jobs,
        (SELECT count(*)::int FROM notification) AS notices,(SELECT count(*)::int FROM notification_delivery) AS deliveries`)
      expect(effects.rows).toEqual([{ jobs: 0, notices: 0, deliveries: 0 }])
    })
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await db.close()
  }
}, 120_000)
