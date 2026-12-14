// I1-02 / A7-02：商户走实际创建、查进度路由。运营显式写入答复，不模拟自动派单或外部客服。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/support/tickets/[ticketId]/status/route'
import { POST } from '../src/app/api/support/tickets/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const url = origin + '/api/support/tickets'
const opening = { category: 'SITE', subject: '联系入口', body: '如何修改页尾联系入口？', idempotencyKey: 'footer-help-01' }

async function submit(code: 200 | 201) {
  const response = await POST(
    new Request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(opening),
    }),
  )
  expect(response.status).toBe(code)
  return (await response.json()) as { id: string; status: string }
}

async function progress(ticketId: string, status: string, firstRespondedAt: string | null) {
  const response = await GET(new Request(url + '/' + ticketId + '/status'), { params: Promise.resolve({ ticketId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toStrictEqual({ status, firstResponseDueAt: null, firstRespondedAt })
}

it('同一成员两店同键开单，换会话读回首响；补答、办结后重放原请求不重开或增加消息和创建审计', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = randomUUID()
    const b = randomUUID()
    const userId = randomUUID()
    const staffId = randomUUID()
    await db.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${a}','reply-a','Demo A','甲店','MY','lighting','1.0','ACTIVE'),
        ('${b}','reply-b','Demo B','乙店','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${userId}','member@example.test','Member'), ('${staffId}','support@example.test','Support');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${a}','${userId}','OWNER'), ('${b}','${userId}','OWNER');
      INSERT INTO staff_account(user_id,role) VALUES ('${staffId}','SUPPORT');`)

    getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
    const ops = createEntryDb(db.appDriver, 'ops')
    const auth = createBuiltinAuthAdapter('local')
    async function enter(tenantId: string) {
      const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
      currentSession.mockImplementation(() => auth.verifySession(session.tokenHash))
      return session.sessionId
    }

    const snapshot = (tenantId: string) =>
      ops.asPlatform({ tenantId, staffId, reason: '核对店内工单和开单凭据' }, async (tx) => {
        const tickets = await tx.query('SELECT id, status, first_responded_at, updated_at FROM ticket WHERE tenant_id=$1', [tenantId])
        const messages = await tx.query(
          'SELECT id, ticket_id, author_type, author_id, body, created_at FROM ticket_message WHERE tenant_id=$1 ORDER BY created_at,id',
          [tenantId],
        )
        const audits = await tx.query("SELECT id, target_id, actor_id FROM audit_log WHERE tenant_id=$1 AND action='support.ticket.create'", [tenantId])
        return { tickets: tickets.rows, messages: messages.rows, audits: audits.rows }
      })

    const firstSession = await enter(a)
    const ticket = await submit(201)
    expect(ticket).toStrictEqual({ id: expect.any(String), status: 'OPEN' })
    await progress(ticket.id, 'OPEN', null)
    const before = await snapshot(a)
    expect(before.audits).toStrictEqual([{ id: expect.any(String), target_id: ticket.id, actor_id: userId }])
    expect(before.messages).toMatchObject([{ ticket_id: ticket.id, author_type: 'USER', author_id: userId, body: opening.body }])

    await enter(b)
    const other = await submit(201)
    expect(other.id).not.toBe(ticket.id)
    const untouched = await snapshot(b)

    // 两个显式的合成消息时间相对开单时间错开；首响字段只能由数据库触发器写入。
    const reply = (body: string, delay: string, status: 'WAITING_CUSTOMER' | 'RESOLVED') =>
      ops.asPlatform({ tenantId: a, staffId, reason: '答复甲店页尾问题' }, async (tx) => {
        const { rows } = await tx.query<{ id: string; created_at: Date }>(
          `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body,created_at)
           SELECT tenant_id,id,'STAFF',$3,$4,created_at + $5::interval FROM ticket WHERE tenant_id=$1 AND id=$2
           RETURNING id, created_at`,
          [a, ticket.id, staffId, body, delay],
        )
        const message = rows[0]
        if (!message) throw new Error('未取得答复记录')
        const changed = await tx.query('UPDATE ticket SET status=$3 WHERE tenant_id=$1 AND id=$2', [a, ticket.id, status])
        expect(changed.rowCount).toBe(1)
        return { ...message, ticket_id: ticket.id, author_type: 'STAFF', author_id: staffId, body }
      })

    const first = await reply('请在页尾编辑区选择联系入口。', '3 minutes', 'WAITING_CUSTOMER')
    const stamp = first.created_at.toISOString()
    expect(await enter(a)).not.toBe(firstSession)
    await progress(ticket.id, 'WAITING_CUSTOMER', stamp)
    expect(await submit(200)).toStrictEqual({ id: ticket.id, status: 'WAITING_CUSTOMER' })

    const followUp = await reply('更新后可在预览里核对。', '9 minutes', 'RESOLVED')
    expect(followUp.created_at.getTime()).toBeGreaterThan(first.created_at.getTime())
    const resolved = await snapshot(a)
    expect(resolved.tickets).toMatchObject([{ id: ticket.id, status: 'RESOLVED', first_responded_at: first.created_at }])
    expect(resolved.messages).toStrictEqual([...before.messages, first, followUp])
    expect(resolved.audits).toStrictEqual(before.audits)
    await enter(a)
    await progress(ticket.id, 'RESOLVED', stamp)
    expect(await submit(200)).toStrictEqual({ id: ticket.id, status: 'RESOLVED' })
    expect(await snapshot(a)).toStrictEqual(resolved)

    await enter(b)
    await progress(other.id, 'OPEN', null)
    expect(await snapshot(b)).toStrictEqual(untouched)
  } finally {
    await db.close()
  }
}, 120_000)
