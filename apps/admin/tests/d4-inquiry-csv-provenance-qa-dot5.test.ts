// D4-01 / D4-06：同一买家分别从询盘和商户导入进入。只造租户及成员；联系人与询盘必须由真实入口写入。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/crm/contacts/import/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Member = { tenantId: string; userId: string }
const origin = 'https://merchant.example.invalid'
const csv = 'email,name\nSample@Example.test,ImportName'
const dataSource = 'Fixture roster'

async function merchant(t: TestDb): Promise<Member> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenantId}','${tenantId}','Fixture','示例','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id,email,display_name) VALUES ('${userId}','${userId}@example.test','Owner');
    INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)
  return { tenantId, userId }
}

async function importCsv(member: Member) {
  currentSession.mockResolvedValue(member)
  const response = await POST(
    new Request(origin + '/api/crm/contacts/import', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ csv, dataSource }),
    }),
  )
  expect(response.status).toBe(200)
  return response.json()
}

// 由当前商户的只读事务核对首次来源、关联和审计。xmin 也能发现用相同值重写联系人的情况。
function snapshot(db: Db, member: Member) {
  return db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const params = [member.tenantId]
    const contacts = await tx.query<{ id: string }>(
      `SELECT id, xmin::text AS revision, email, name, source, data_source, created_by, pii_purge_after::text AS purge
        FROM contact WHERE tenant_id=$1`,
      params,
    )
    const links = await tx.query('SELECT id,channel,contact_id FROM inquiry WHERE tenant_id=$1 ORDER BY channel', params)
    const audits = await tx.query("SELECT id,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='contact.csv_import'", params)
    return { contacts: contacts.rows, links: links.rows, audits: audits.rows }
  })
}

it('相同邮箱与渠道编号，两个租户分别从询盘或 CSV 先建联系人；后续渠道和重放只复用本户首次记录', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const admin = createEntryDb(t.appDriver, 'admin')
    getDb.mockResolvedValue(admin)
    const repo = createPgDatabaseRepositories(createEntryDb(t.appDriver, 'worker'))
    const admit = (tenantId: string, channel: 'WEB_FORM' | 'EMAIL') =>
      repo.insertInquiryInDb({
        tenantId,
        channel,
        externalRef: 'fixture-inquiry',
        buyerEmail: 'SAMPLE@example.test',
        buyerName: 'InquiryName',
        buyerCountry: 'MY',
        message: 'Synthetic sample request.',
      })
    const a = await merchant(t)
    const b = await merchant(t)
    const webA = await admit(a.tenantId, 'WEB_FORM')
    expect(webA.deduplicated).toBe(false)
    const firstA = await snapshot(admin, a)
    expect(firstA.contacts).toEqual([
      expect.objectContaining({
        email: 'sample@example.test',
        name: 'InquiryName',
        source: 'INQUIRY',
        data_source: null,
        created_by: null,
      }),
    ])
    expect(firstA.links).toEqual([{ id: webA.inquiry.id, channel: 'WEB_FORM', contact_id: firstA.contacts[0]?.id }])
    expect(firstA.audits).toEqual([])

    expect(await importCsv(b)).toEqual({ imported: 1, skipped: 0 })
    const firstB = await snapshot(admin, b)
    expect(firstB.contacts).toEqual([
      expect.objectContaining({
        email: 'sample@example.test',
        name: 'ImportName',
        source: 'IMPORT',
        data_source: dataSource,
        created_by: b.userId,
      }),
    ])
    expect(firstB.contacts[0]?.id).not.toBe(firstA.contacts[0]?.id)
    expect(firstB.links).toEqual([])
    expect(firstB.audits).toEqual([{ id: expect.any(String), actor_id: b.userId, metadata: { imported: 1, skipped: 0 } }])

    expect(await importCsv(a)).toEqual({ imported: 0, skipped: 1 })
    const webB = await admit(b.tenantId, 'WEB_FORM')
    expect(webB.deduplicated).toBe(false)
    expect(webB.inquiry.id).not.toBe(webA.inquiry.id)

    for (const [member, first, web] of [
      [a, firstA, webA],
      [b, firstB, webB],
    ] as const) {
      const email = await admit(member.tenantId, 'EMAIL')
      expect(email.deduplicated).toBe(false)
      expect(email.inquiry.id).not.toBe(web.inquiry.id)
      const expected = {
        ...first,
        links: [
          { id: email.inquiry.id, channel: 'EMAIL', contact_id: first.contacts[0]?.id },
          { id: web.inquiry.id, channel: 'WEB_FORM', contact_id: first.contacts[0]?.id },
        ],
      }
      expect(await snapshot(admin, member)).toEqual(expected)
      expect(await admit(member.tenantId, 'WEB_FORM')).toMatchObject({ deduplicated: true, inquiry: { id: web.inquiry.id } })
      expect(await importCsv(member)).toEqual({ imported: 0, skipped: 1 })
      expect(await snapshot(admin, member)).toEqual(expected)
    }
  } finally {
    await t.close()
  }
}, 60000)
