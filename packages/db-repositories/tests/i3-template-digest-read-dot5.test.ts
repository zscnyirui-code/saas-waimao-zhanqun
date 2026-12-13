// I3-01/02/03/05/06. D3 is the source of real writes, not a synthetic audit sink.
// The repository returns audit IDs, not template IDs. Match the two by an independent committed read.
import { createHash, randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const owner = randomUUID()
const staff = randomUUID()
const a = randomUUID()
const b = randomUUID()
const name = 'Synthetic quotation follow-up'
const revised = 'Synthetic quotation follow-up · day 3'
const template = { purpose: 'QUOTE_FOLLOW_UP', language: 'en', name, subject: 'Subject fixture A', body: 'Sample body A · first draft' }
const second = { ...template, subject: 'Subject fixture B', body: 'Sample body B · second draft' }

type Receipt = { tenant_id: string; target_id: string; action: string }
type Log = Receipt & { id: string; actor_id: string; actor_type: string; target_type: string; metadata: Record<string, unknown> }

// Check the whole local journal. Use the DB's canonical JSON text unchanged: parsing and re-serializing it in JS would change the bytes.
// Group by the actual transaction dates, not the test runner's date (the test can straddle midnight).
async function daily(ops: Db) {
  return ops.asPlatform({ staffId: staff, reason: 'Reconcile synthetic template receipts by UTC day' }, async (tx) => {
    await tx.query("SET LOCAL TIME ZONE 'UTC'")
    const { rows } = await tx.query<{ id: string; day: string; line: string }>(
      'SELECT id, created_at::date AS day, to_jsonb(a)::text AS line FROM audit_log a ORDER BY created_at, id',
    )
    const byDay = new Map<string, string[]>()
    for (const { day, line } of rows) {
      for (const value of [name, revised, template.subject, template.body, second.subject, second.body]) expect(line).not.toContain(value)
      const lines = byDay.get(day) ?? []
      lines.push(line)
      byDay.set(day, lines)
    }
    await tx.query("SET LOCAL TIME ZONE 'Asia/Ho_Chi_Minh'")
    const receipts = []
    for (const [day, lines] of byDay) {
      const digest = createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex')
      const result = await tx.query('SELECT row_count::int AS n, digest FROM audit_log_day_digest($1::date)', [day])
      expect(result.rows).toStrictEqual([{ n: lines.length, digest }])
      receipts.push({ day, digest })
    }
    return { ids: rows.map((r) => r.id).sort(), receipts }
  })
}

it('same owner alternates stores: local template audits reconcile with each daily digest and retries add no receipts', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${a}','digest-a','Synthetic A','甲','MY','lighting','1.0','ACTIVE'),
        ('${b}','digest-b','Synthetic B','乙','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES ('${owner}','owner@example.test','Owner');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${a}','${owner}','OWNER'), ('${b}','${owner}','OWNER');`)
    const admin = createEntryDb(t.appDriver, 'admin')
    const ops = createEntryDb(t.appDriver, 'ops')
    const repo = createPgDatabaseRepositories(admin)
    const expected: Receipt[] = []

    async function merchant(tenantId: string) {
      const list = await repo.listTenantAuditLogsFromDb(tenantId, owner)
      const { rows } = await admin.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query<Log>(
          `SELECT id, tenant_id, actor_id, actor_type, action, target_type, target_id, metadata
          FROM audit_log WHERE tenant_id=$1 ORDER BY created_at DESC,id ASC`,
          [tenantId],
        ),
      )
      const wanted = expected.filter((r) => r.tenant_id === tenantId)
      expect(rows).toHaveLength(wanted.length)
      for (const r of wanted)
        expect(rows).toContainEqual({ ...r, id: expect.any(String), actor_id: owner, actor_type: 'USER', target_type: 'REPLY_TEMPLATE', metadata: {} })
      expect(list).toStrictEqual(rows.map((r) => ({ id: r.id, action: r.action, actorType: 'USER' })))
      return list
    }

    async function check() {
      const first = await merchant(a)
      const other = await merchant(b)
      expect(await repo.listTenantAuditLogsFromDb(a, owner)).toStrictEqual(first)
      const ids = [...first, ...other].map((r) => r.id)
      expect(new Set(ids).size).toBe(expected.length)
      const platform = await daily(ops)
      expect(platform.ids).toEqual(ids.sort())
      return { first, other, platform }
    }

    await check()
    const one = await createManagedReplyTemplateInDb(admin, a, owner, template)
    expected.push({ tenant_id: a, target_id: one.id, action: 'reply_template.create' })
    const first = await check()
    const two = await createManagedReplyTemplateInDb(admin, b, owner, second)
    expect(two.id).not.toBe(one.id)
    expected.push({ tenant_id: b, target_id: two.id, action: 'reply_template.create' })
    const pair = await check()
    expect(pair.first).toStrictEqual(first.first)

    const rename = (tenantId: string, templateId: string) =>
      renameManagedReplyTemplateInDb(admin, tenantId, owner, { templateId, expectedName: name, name: revised })
    const changedA = await rename(a, one.id)
    expect(changedA).toStrictEqual({ ...one, name: revised })
    expected.push({ tenant_id: a, target_id: one.id, action: 'reply_template.rename' })
    const before = await check()
    expect(before.other).toStrictEqual(pair.other)
    const changedB = await rename(b, two.id)
    expect(changedB).toStrictEqual({ ...two, name: revised })
    expected.push({ tenant_id: b, target_id: two.id, action: 'reply_template.rename' })
    const after = await check()
    expect(after.first).toStrictEqual(before.first)
    expect(after.platform.receipts).not.toEqual(before.platform.receipts)

    expect(await rename(a, one.id)).toStrictEqual(changedA)
    expect(await check()).toStrictEqual(after)
    expect(await rename(b, two.id)).toStrictEqual(changedB)
    expect(await check()).toStrictEqual(after)
    await ops.asPlatform({ staffId: staff, reason: 'Check synthetic writes did not queue mail' }, async (tx) => {
      const { rows } = await tx.query('SELECT (SELECT count(*)::int FROM outbound_message) AS messages, (SELECT count(*)::int FROM reply_draft) AS drafts')
      expect(rows).toStrictEqual([{ messages: 0, drafts: 0 }])
    })
  } finally {
    await t.close()
  }
}, 120_000)
