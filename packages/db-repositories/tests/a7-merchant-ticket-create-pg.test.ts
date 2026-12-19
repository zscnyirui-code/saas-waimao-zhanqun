// Independent A7-MERCHANT-TICKET-CREATE-PG acceptance test.
// Verifies atomic creation of ADMIN-source OPEN ticket + initial USER message in full-migration isolated PGlite
// across two synthetic tenants: cross-session idempotent replay, conflict rejection without overwrite, rollback on failure,
// strict category/authz validation, minimal return contract (IDs + status only), and sanitized audit log (no subject/body).
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createMerchantTicketInTx } from '../src/merchant-ticket-create.ts'

const tenantA = randomUUID()
const tenantB = randomUUID()
const ownerA = randomUUID()
const ownerB = randomUUID()
const staffId = randomUUID()

const privateSubject = 'PRIVATE_TICKET_SUBJECT_DO_NOT_AUDIT'
const privateBody = 'PRIVATE_TICKET_BODY_WITH_CONTACT_DETAILS_DO_NOT_AUDIT'

let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenantA}','a7-ticket-a','Ticket Tenant A','工单甲','CN','lighting','1.0','ACTIVE'),
      ('${tenantB}','a7-ticket-b','Ticket Tenant B','工单乙','CN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${ownerA}','owner-a@a7-ticket.example','Owner A'),
      ('${ownerB}','owner-b@a7-ticket.example','Owner B');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenantA}','${ownerA}','OWNER'),
      ('${tenantB}','${ownerB}','OWNER');
    RESET ROLE;`)
}, 120_000)

afterAll(async () => {
  await testDb?.close()
}, 30_000)

it('A7-02：授权成员同事务建 ADMIN OPEN 工单与首条 USER 消息，跨会话同键幂等、冲突不覆盖、失败回滚、双租户隔离且审计不含标题正文', async () => {
  const adminSession1 = createDb(testDb.appDriver, { entry: 'admin' })
  const adminSession2 = createDb(testDb.appDriver, { entry: 'admin' })
  const platformDb = createDb(testDb.appDriver, { entry: 'all' })

  const idemKey = `ticket-idem-${randomUUID()}`

  // 1. 首次创建 SITE + HIGH 工单
  const first = await adminSession1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
    createMerchantTicketInTx(tx, {
      category: 'SITE',
      priority: 'HIGH',
      subject: privateSubject,
      body: privateBody,
      idempotencyKey: idemKey,
    }),
  )
  expect(first).toEqual({
    ticketId: expect.any(String),
    messageId: expect.any(String),
    status: 'OPEN',
    created: true,
  })
  // 仅回编号及状态，不回传标题或正文
  expect(Object.keys(first).sort()).toEqual(['created', 'messageId', 'status', 'ticketId'])

  // 2. 换会话同键重试：只建一次，返回同一编号与状态
  const replay = await adminSession2.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
    createMerchantTicketInTx(tx, {
      category: 'SITE',
      priority: 'HIGH',
      subject: privateSubject,
      body: privateBody,
      idempotencyKey: idemKey,
    }),
  )
  expect(replay).toEqual({
    ticketId: first.ticketId,
    messageId: first.messageId,
    status: 'OPEN',
    created: false,
  })

  // 3. 同键不同载荷：冲突拒绝且不覆盖原工单与首条消息
  await expect(
    adminSession2.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'GENERAL',
        priority: 'URGENT',
        subject: 'OVERWRITE_ATTEMPT',
        body: 'OVERWRITE_BODY',
        idempotencyKey: idemKey,
      }),
    ),
  ).rejects.toMatchObject({ code: 'conflict' })

  // 4. 拒绝特殊工单分类（仅允许 GENERAL / SITE）
  await expect(
    adminSession1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'BILLING_DISPUTE' as unknown as 'GENERAL',
        priority: 'HIGH',
        subject: 'Special ticket rejected',
        body: 'Should not create special ticket',
        idempotencyKey: `special-${randomUUID()}`,
      }),
    ),
  ).rejects.toMatchObject({ code: 'invalid_input' })

  // 5. 非成员事务（平台角色 / SYSTEM 会话）拒绝
  await expect(
    platformDb.asPlatform({ staffId, reason: 'verify platform role cannot use merchant ticket create', tenantId: tenantA }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'GENERAL',
        subject: 'Platform rejected',
        body: 'Must reject platform role',
        idempotencyKey: `plat-${randomUUID()}`,
      }),
    ),
  ).rejects.toMatchObject({ code: 'forbidden' })

  // 6. 事务失败无半单（ticket / ticket_message / audit_log 均回滚）
  const rollbackKey = `rollback-${randomUUID()}`
  await expect(
    adminSession1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, async (tx) => {
      const res = await createMerchantTicketInTx(tx, {
        category: 'GENERAL',
        priority: 'LOW',
        subject: 'Rollback subject',
        body: 'Rollback body',
        idempotencyKey: rollbackKey,
      })
      expect(res.created).toBe(true)
      throw new Error('simulated_ticket_tx_failure')
    }),
  ).rejects.toThrow('simulated_ticket_tx_failure')

  // 7. 租户 B 使用同一幂等键互不干扰、完全隔离
  const tenantBTicket = await adminSession1.asTenant({ tenantId: tenantB, userId: ownerB, actor: 'MEMBER' }, (tx) =>
    createMerchantTicketInTx(tx, {
      category: 'GENERAL',
      priority: 'NORMAL',
      subject: 'Tenant B ticket',
      body: 'Tenant B initial message',
      idempotencyKey: idemKey,
    }),
  )
  expect(tenantBTicket.created).toBe(true)
  expect(tenantBTicket.ticketId).not.toBe(first.ticketId)

  // 8. 核验持久化状态、优先级、唯一性以及审计脱敏（不含标题与正文）
  await platformDb.asPlatform({ staffId, reason: 'verify persisted tickets messages and sanitized audit', tenantId: tenantA }, async (tx) => {
    const tickets = await tx.query<{ id: string; category: string; priority: string; status: string; source: string; subject: string; opened_by: string }>(
      'SELECT id, category, priority, status, source, subject, opened_by FROM ticket WHERE tenant_id = $1::uuid',
      [tenantA],
    )
    expect(tickets.rows).toHaveLength(1)
    expect(tickets.rows[0]).toEqual({
      id: first.ticketId,
      category: 'SITE',
      priority: 'HIGH',
      status: 'OPEN',
      source: 'ADMIN',
      subject: privateSubject,
      opened_by: ownerA,
    })

    const messages = await tx.query<{ id: string; author_type: string; author_id: string; body: string }>(
      'SELECT id, author_type, author_id, body FROM ticket_message WHERE tenant_id = $1::uuid',
      [tenantA],
    )
    expect(messages.rows).toHaveLength(1)
    expect(messages.rows[0]).toEqual({
      id: first.messageId,
      author_type: 'USER',
      author_id: ownerA,
      body: privateBody,
    })

    const audits = await tx.query<{ action: string; target_type: string; target_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_type, target_id, metadata FROM audit_log WHERE tenant_id = $1::uuid AND action = 'ticket.create'",
      [tenantA],
    )
    expect(audits.rows).toHaveLength(1)
    expect(audits.rows[0]?.target_type).toBe('TICKET')
    expect(audits.rows[0]?.target_id).toBe(first.ticketId)
    const auditSerialized = JSON.stringify(audits.rows)
    expect(auditSerialized).not.toContain(privateSubject)
    expect(auditSerialized).not.toContain(privateBody)
  })
}, 60_000)
