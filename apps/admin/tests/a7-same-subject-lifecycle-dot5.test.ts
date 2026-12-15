// A7-02: use the real local create and status routes for one member and two tickets.
// Status changes and the follow-up are explicit merchant SQL fixtures (0140), not HTTP/UI actions.
import { randomUUID } from 'node:crypto'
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
const subject = '联系入口'
const general = { category: 'GENERAL', body: '如何更新对外联系电话？', idempotencyKey: 'contact-settings' }
const site = { category: 'SITE', priority: 'HIGH', body: '网站页脚的联系入口有误。', idempotencyKey: 'contact-footer' }
const followUp = '英文页仍需调整。'
type Stage = 'OPEN' | 'RESOLVED' | 'CLOSED'

async function open(input: typeof general | typeof site): Promise<string> {
  const response = await POST(
    new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ subject, ...input }) }),
  )
  expect(response.status).toBe(201)
  const receipt = await response.json()
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'OPEN' })
  return receipt.id
}

it('同一商户的同题咨询与网站问题按各自编号读回，重开网站问题不重开已办结的咨询', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','contact-help','Demo','示例','SG','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','owner@example.test','Owner');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)

    const db = createEntryDb(fixture.appDriver, 'admin')
    const member = { tenantId, userId, actor: 'MEMBER' } as const
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue({ tenantId, userId })
    const a = await open(general)
    const b = await open(site)
    expect(a).not.toBe(b)

    // The status response does not echo the ticket ID. Check both IDs after each change.
    async function check(generalStage: Stage, siteStage: Stage) {
      getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
      currentSession.mockResolvedValue({ tenantId, userId })
      for (const [ticketId, status] of [
        [b, siteStage],
        [a, generalStage],
      ] as const) {
        const response = await GET(new Request(url + '/' + ticketId + '/status'), { params: Promise.resolve({ ticketId }) })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('private, no-store')
        expect(await response.json()).toMatchObject({ status, firstRespondedAt: null })
      }
    }

    const move = (ticketId: string, from: Stage, to: Stage) =>
      db.asTenant(member, async (tx) => {
        const result = await tx.query('UPDATE ticket SET status=$1 WHERE tenant_id=$2 AND opened_by=$3 AND id=$4 AND status=$5', [
          to,
          tenantId,
          userId,
          ticketId,
          from,
        ])
        expect(result.rowCount).toBe(1)
        if (to === 'OPEN') {
          await tx.query("INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body) VALUES ($1,$2,'USER',$3,$4)", [
            tenantId,
            ticketId,
            userId,
            followUp,
          ])
        }
      })

    const snapshot = (ticketId: string) =>
      db.asTenant({ ...member, readOnly: true }, async (tx) => {
        const keys = [tenantId, ticketId]
        const tickets = await tx.query<{ resolved: string | null; closed: string | null }>(
          `SELECT id,category,priority,subject,status,resolved_at::text AS resolved,closed_at::text AS closed,updated_at::text AS updated
        FROM ticket WHERE tenant_id=$1 AND id=$2`,
          keys,
        )
        const messages = await tx.query(
          'SELECT id,author_type,author_id,body FROM ticket_message WHERE tenant_id=$1 AND ticket_id=$2 ORDER BY created_at,id',
          keys,
        )
        const audits = await tx.query("SELECT id,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND target_id=$2 AND action='support.ticket.create'", keys)
        const ticket = tickets.rows[0]
        if (!ticket) throw new Error('Missing ticket')
        return { ticket, messages: messages.rows, audits: audits.rows }
      })

    await check('OPEN', 'OPEN')
    const originalB = await snapshot(b)
    const message = (body: string) => ({ id: expect.any(String), author_type: 'USER', author_id: userId, body })
    const audit = (category: string, priority: string) => ({ id: expect.any(String), actor_id: userId, metadata: { category, priority, source: 'ADMIN' } })
    expect(originalB.ticket).toMatchObject({ id: b, subject, category: 'SITE', priority: 'HIGH', status: 'OPEN', resolved: null, closed: null })
    expect(originalB.messages).toStrictEqual([message(site.body)])
    expect(originalB.audits).toStrictEqual([audit('SITE', 'HIGH')])

    await move(a, 'OPEN', 'RESOLVED')
    await check('RESOLVED', 'OPEN')
    const resolvedA = await snapshot(a)
    expect(resolvedA.ticket).toMatchObject({
      id: a,
      subject,
      category: 'GENERAL',
      priority: 'NORMAL',
      status: 'RESOLVED',
      resolved: expect.any(String),
      closed: null,
    })
    expect(resolvedA.messages).toStrictEqual([message(general.body)])
    expect(resolvedA.audits).toStrictEqual([audit('GENERAL', 'NORMAL')])
    await move(a, 'RESOLVED', 'CLOSED')
    await check('CLOSED', 'OPEN')
    const closedA = await snapshot(a)
    expect(closedA.ticket).toMatchObject({ status: 'CLOSED', resolved: resolvedA.ticket.resolved, closed: expect.any(String) })
    expect(await snapshot(b)).toStrictEqual(originalB)

    await move(b, 'OPEN', 'CLOSED')
    await check('CLOSED', 'CLOSED')
    expect((await snapshot(b)).ticket).toMatchObject({ status: 'CLOSED', closed: expect.any(String), resolved: null })
    await move(b, 'CLOSED', 'OPEN')
    await check('CLOSED', 'OPEN')
    const reopened = await snapshot(b)
    expect(reopened.ticket).toMatchObject({ id: b, subject, category: 'SITE', priority: 'HIGH', status: 'OPEN', resolved: null, closed: null })
    expect(reopened.messages).toStrictEqual([...originalB.messages, message(followUp)])
    expect(reopened.audits).toStrictEqual(originalB.audits)
    expect(await snapshot(a)).toStrictEqual(closedA)
  } finally {
    await fixture.close()
  }
}, 120_000)
