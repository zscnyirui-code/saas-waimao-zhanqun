// ADMIN:/analytics/weekly: the running server hands every DELETE a non-null body stream, empty when the client sent nothing.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE } from '../src/app/api/reports/weekly/recipients/[userId]/route'
import { GET } from '../src/app/api/reports/weekly/recipients/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const ta = '92400012-0000-4000-8000-000000000001'
const tb = '92400012-0000-4000-8000-000000000002'
const ownerA = '92400012-0000-4000-8000-000000000003'
const ownerB = '92400012-0000-4000-8000-000000000004'
const sales = '92400012-0000-4000-8000-000000000005'
const recipient = '92400012-0000-4000-8000-000000000006'
const url = 'https://admin.example.test/api/reports/weekly/recipients'
let fx: TestDb

const signIn = (tenantId: string, userId: string) => currentSession.mockResolvedValue({ tenantId, userId })

function remove(content = '') {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (content) controller.enqueue(new TextEncoder().encode(content))
      controller.close()
    },
  })
  const init: RequestInit & { duplex: 'half' } = { method: 'DELETE', headers: { Origin: 'https://admin.example.test' }, body, duplex: 'half' }
  const request = new Request(`${url}/${recipient}`, init)
  expect(request.body).not.toBeNull()
  return DELETE(request, { params: Promise.resolve({ userId: recipient }) })
}

async function listed(tenantId: string, owner: string) {
  signIn(tenantId, owner)
  const response = await GET(new Request(url))
  expect(response.status).toBe(200)
  return ((await response.json()) as { items: { userId: string }[] }).items
}

async function removals() {
  const { rows } = await fx.db.asTenant({ tenantId: ta, userId: ownerA, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action='weekly_report_recipient.remove'"),
  )
  return rows[0]?.n ?? 0
}

beforeAll(async () => {
  fx = await createTestDb()
  await fx.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${ta}','weekly-remove-a','Tenant A','租户甲','SG','lighting','1.0'), ('${tb}','weekly-remove-b','Tenant B','租户乙','SG','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${ownerA}','weekly-owner-a@example.test','Owner A'), ('${ownerB}','weekly-owner-b@example.test','Owner B'),
      ('${sales}','weekly-sales@example.test','Sales'), ('${recipient}','weekly-recipient@example.test','Recipient');
    INSERT INTO membership(tenant_id,user_id,role,status) VALUES
      ('${ta}','${ownerA}','OWNER','ACTIVE'), ('${ta}','${sales}','SALES','ACTIVE'), ('${ta}','${recipient}','VIEWER','ACTIVE'),
      ('${tb}','${ownerB}','OWNER','ACTIVE');
    RESET ROLE;`)
}, 120000)

afterAll(async () => {
  await fx?.close()
})

beforeEach(async () => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(fx.db)
  await fx.admin.exec(`SET ROLE app_platform; DELETE FROM weekly_report_recipient WHERE tenant_id='${ta}';
    INSERT INTO weekly_report_recipient(tenant_id,user_id,added_by) VALUES ('${ta}','${recipient}','${ownerA}'); RESET ROLE;`)
  expect(await listed(ta, ownerA)).toEqual([{ userId: recipient }])
})

describe('weekly recipient removal with the body stream the running server passes', () => {
  it('an empty stream answers 204, the recipient is gone when listed again, and a retry takes effect only once', async () => {
    const before = await removals()
    for (let i = 0; i < 2; i++) {
      signIn(ta, ownerA)
      const response = await remove()
      expect(response.status).toBe(204)
      expect(await response.text()).toBe('')
      expect(await listed(ta, ownerA)).toEqual([])
    }
    expect(await removals()).toBe(before + 1)
  })

  it('a non-empty body still answers 400 invalid_input and changes nothing', async () => {
    const before = await removals()
    signIn(ta, ownerA)
    const response = await remove('{}')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ code: 'invalid_input' })
    expect(await listed(ta, ownerA)).toEqual([{ userId: recipient }])
    expect(await removals()).toBe(before)
  })

  it("another workspace's owner cannot remove it with an empty stream", async () => {
    const before = await removals()
    // From their own workspace it is the same silent no-op as any unknown recipient.
    signIn(tb, ownerB)
    expect((await remove()).status).toBe(204)
    expect(await listed(ta, ownerA)).toEqual([{ userId: recipient }])
    // Even a session naming this workspace is refused: they are not a member.
    signIn(ta, ownerB)
    const response = await remove()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: 'forbidden' })
    expect(await listed(ta, ownerA)).toEqual([{ userId: recipient }])
    expect(await removals()).toBe(before)
  })

  it('a SALES member cannot remove it with an empty stream', async () => {
    const before = await removals()
    signIn(ta, sales)
    const response = await remove()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: 'forbidden' })
    expect(await listed(ta, ownerA)).toEqual([{ userId: recipient }])
    expect(await removals()).toBe(before)
  })
})
