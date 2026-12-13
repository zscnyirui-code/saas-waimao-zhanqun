// G4-04: only the owner and active opted-in recipients can read the latest published report.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, owner, member, unlisted, stopped, ownerB, reportA] = [1, 2, 10, 11, 12, 13, 14, 20].map(uuid) as [
  string, string, string, string, string, string, string, string,
]
const metrics = { visits: 17 }
const todos = [{ kind: 'UNREPLIED_INQUIRY', count: 3 }]
const suggestions = [{ basis: { metric: 'visits' }, text: { en: 'Review the trend.' } }]
const generatedAt = '2026-12-08T10:30:00.000Z'

describe('G4-04 persistent latest recipient report', () => {
  let fixture: TestDb
  beforeAll(async () => {
    const dir = new URL('../../db/migrations/', import.meta.url)
    const files = readdirSync(dir).filter((name) => /^\d{4}_.*\.sql$/.test(name) && (+name.slice(0, 4) <= 110 || name.startsWith('0820_')))
      .sort().map((name) => {
        const sql = readFileSync(new URL(name, dir), 'utf8')
        return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') }
      })
    fixture = await createTestDb({ engine: 'pglite', files })
    await fixture.execWithNotices(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${a}','weekly-alpha','Sample A','样例甲','MY','lighting','1'),('${b}','weekly-beta','Sample B','样例乙','MY','lighting','1');
      INSERT INTO user_account (id,email,display_name) VALUES
        ${[owner, member, unlisted, stopped, ownerB].map((id,i) => `('${id}','sample${i}@example.test','Sample ${i}')`).join(',')};
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${a}','${owner}','OWNER'),('${a}','${member}','SALES'),('${a}','${unlisted}','ADMIN'),
        ('${a}','${stopped}','SALES'),('${b}','${ownerB}','OWNER');
      INSERT INTO weekly_report_recipient (tenant_id,user_id,added_by) VALUES ('${a}','${member}','${owner}'),('${a}','${stopped}','${owner}');
      UPDATE membership SET status='SUSPENDED', suspended_at=now() WHERE tenant_id='${a}' AND user_id='${stopped}';
      INSERT INTO weekly_report (tenant_id,week_start,status,generated_at) VALUES ('${a}','2026-11-23','READY','2026-12-10T10:00:00Z');
      INSERT INTO weekly_report (id,tenant_id,week_start,status,metrics,todos,suggestions,generated_at,sent_at) VALUES
        ('${reportA}','${a}','2026-12-07','SENT','${JSON.stringify(metrics)}','${JSON.stringify(todos)}','${JSON.stringify(suggestions)}','${generatedAt}',now());
      INSERT INTO weekly_report (tenant_id,week_start,status,error) VALUES ('${a}','2026-12-14','FAILED','do not return internal diagnostics');
      INSERT INTO weekly_report (tenant_id,week_start,status) VALUES ('${a}','2026-12-21','GENERATING');
      RESET ROLE;`)
  }, 90_000)
  afterAll(async () => { if (fixture) await fixture.close() })

  const latest = async (tenantId: string, userId: string) =>
    (await import('@platform/db-repositories/weekly-report-reader')).createWeeklyReportReader(fixture.db).latestForMember({ tenantId, userId })

  it('selects the latest eligible week, not the last insert or generation timestamp, and returns only presentation fields', async () => {
    const read = vi.spyOn(fixture.db, 'asTenant')
    try {
      const expected = { id: reportA, weekStart: '2026-12-07', status: 'SENT', metrics, todos, suggestions, generatedAt }
      expect(await latest(a, owner)).toEqual(expected)
      expect(await latest(a, member)).toEqual(expected)
      expect(read.mock.calls.map(([ctx]) => [ctx.tenantId, ctx.userId, ctx.actor, ctx.readOnly])).toEqual([
        [a, owner, 'MEMBER', true], [a, member, 'MEMBER', true],
      ])
    } finally { read.mockRestore() }
  })

  it('does not show the owner report to an unlisted admin or a different tenant', async () => {
    expect(await latest(a, unlisted)).toBeNull()
    expect(await latest(b, ownerB)).toBeNull()
  })

  it('rejects an inactive subscriber and a requester without membership in the selected tenant', async () => {
    for (const userId of [stopped, ownerB]) {
      await expect(latest(a, userId)).rejects.toThrow()
    }
  })
})
