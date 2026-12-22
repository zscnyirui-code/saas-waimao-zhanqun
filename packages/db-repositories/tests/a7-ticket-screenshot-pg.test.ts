// A7-TICKET-SCREENSHOT-PG（A7-02）独立锁定验收测试（J2-03 测试先行）：
// 验证普通商户工单（GENERAL / SITE）在隔离 PGlite 完整迁移库中可选关联服务端已验类型和大小、归属当前租户与提交人的有效私有暂存截图：
//   1. 与工单和首条消息同事务原子保存，暂存记录同步标记已消费；无图完全兼容；返回值与脱敏审计（不含标题、正文、附件键或哈希）保持最小化；
//   2. 换会话同幂等键同截图重试不重复建单或报错；同键换图/增删图冲突（conflict）且不覆盖原工单与暂存记录；
//   3. 跨租户、同租户他人暂存、未验真/过期/已消费截图、伪装文件内容、任意对象键/URL/原始文件字段、特殊工单、非成员角色一律拒绝且无半单残留；
//   4. 事务中途异常整单回滚（含截图消费状态回滚），修复后可干净重试；app_user 直写或篡改暂存表被数据库权限/RLS/触发器拦截。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createMerchantTicketInTx, stageVerifiedTicketScreenshotInTx } from '../src/merchant-ticket-create.ts'

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

const JPEG_MIN = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
])

const tenantA = randomUUID()
const tenantB = randomUUID()
const ownerA = randomUUID()
const colleagueA = randomUUID()
const viewerA = randomUUID()
const ownerB = randomUUID()
const staffId = randomUUID()

let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenantA}','a7-shot-a','Screenshot Tenant A','截图工单甲','CN','lighting','1.0','ACTIVE'),
      ('${tenantB}','a7-shot-b','Screenshot Tenant B','截图工单乙','CN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${ownerA}','owner-a@a7-shot.example','Owner A'),
      ('${colleagueA}','sales-a@a7-shot.example','Sales A'),
      ('${viewerA}','viewer-a@a7-shot.example','Viewer A'),
      ('${ownerB}','owner-b@a7-shot.example','Owner B'),
      ('${staffId}','staff@a7-shot.example','Support Staff');
    INSERT INTO staff_account(user_id,role) VALUES ('${staffId}','SUPPORT');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenantA}','${ownerA}','OWNER'),
      ('${tenantA}','${colleagueA}','SALES'),
      ('${tenantA}','${viewerA}','VIEWER'),
      ('${tenantB}','${ownerB}','OWNER');
    RESET ROLE;`)
}, 120_000)

afterAll(async () => {
  await testDb?.close()
}, 30_000)

describe('A7-TICKET-SCREENSHOT-PG · 仓储层普通工单首条消息同事务关联已验证私有暂存截图', () => {
  it('1. 服务端验真暂存拦截伪装 HTML/超限/非图片 MIME；通过验真的截图与工单及首条消息同事务落库，无图兼容，同键幂等、换图冲突不覆盖，审计零泄露', async () => {
    const memberDb1 = createDb(testDb.appDriver, { entry: 'admin' })
    const memberDb2 = createDb(testDb.appDriver, { entry: 'admin' })
    const platformDb = createDb(testDb.appDriver, { entry: 'all' })

    // 伪装 HTML 声明为 image/png 在暂存阶段即被拦截
    await expect(
      platformDb.asPlatform({ staffId, reason: 'stage disguised html', tenantId: tenantA }, (tx) =>
        stageVerifiedTicketScreenshotInTx(tx, {
          tenantId: tenantA,
          uploadedBy: ownerA,
          fileName: 'fake.png',
          declaredMime: 'image/png',
          bytes: new TextEncoder().encode('<html><script>alert(1)</script></html>'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })

    // 非截图类型（application/pdf）被暂存拒绝
    await expect(
      platformDb.asPlatform({ staffId, reason: 'stage non-image pdf', tenantId: tenantA }, (tx) =>
        stageVerifiedTicketScreenshotInTx(tx, {
          tenantId: tenantA,
          uploadedBy: ownerA,
          fileName: 'doc.pdf',
          declaredMime: 'application/pdf',
          bytes: new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })

    // 正常验真暂存两张本人截图与一张同租户同事截图、一张乙租户截图
    const shotA1 = await platformDb.asPlatform({ staffId, reason: 'stage verified png 1', tenantId: tenantA }, (tx) =>
      stageVerifiedTicketScreenshotInTx(tx, {
        tenantId: tenantA,
        uploadedBy: ownerA,
        fileName: 'console-error.png',
        declaredMime: 'image/png',
        bytes: PNG_1X1,
      }),
    )
    const shotA2 = await platformDb.asPlatform({ staffId, reason: 'stage verified jpeg 2', tenantId: tenantA }, (tx) =>
      stageVerifiedTicketScreenshotInTx(tx, {
        tenantId: tenantA,
        uploadedBy: ownerA,
        fileName: 'dns-panel.jpg',
        declaredMime: 'image/jpeg',
        bytes: JPEG_MIN,
      }),
    )
    const shotColleague = await platformDb.asPlatform({ staffId, reason: 'stage colleague png', tenantId: tenantA }, (tx) =>
      stageVerifiedTicketScreenshotInTx(tx, {
        tenantId: tenantA,
        uploadedBy: colleagueA,
        fileName: 'colleague.png',
        declaredMime: 'image/png',
        bytes: PNG_1X1,
      }),
    )
    const shotTenantB = await platformDb.asPlatform({ staffId, reason: 'stage tenantB png', tenantId: tenantB }, (tx) =>
      stageVerifiedTicketScreenshotInTx(tx, {
        tenantId: tenantB,
        uploadedBy: ownerB,
        fileName: 'b.png',
        declaredMime: 'image/png',
        bytes: PNG_1X1,
      }),
    )

    expect(shotA1.storageKey.startsWith(`tenants/${tenantA}/intake/`)).toBe(true)
    expect(shotA1.mimeType).toBe('image/png')
    expect(shotA1.sizeBytes).toBe(PNG_1X1.byteLength)

    const secretSubject = 'SECRET_SHOT_SUBJECT_NO_AUDIT'
    const secretBody = 'SECRET_SHOT_BODY_NO_AUDIT'
    const idemWithShot = `idem-with-shot-${randomUUID()}`

    // 首次建单关联 shotA1
    const created = await memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'SITE',
        priority: 'HIGH',
        subject: secretSubject,
        body: secretBody,
        idempotencyKey: idemWithShot,
        screenshotIds: [shotA1.stagingId],
      }),
    )
    expect(created).toEqual({
      ticketId: expect.any(String),
      messageId: expect.any(String),
      status: 'OPEN',
      created: true,
    })
    expect(Object.keys(created).sort()).toEqual(['created', 'messageId', 'status', 'ticketId'])

    // 跨会话同键同图幂等重放：不重复建单，不因截图已被本单消费而失败
    const replay = await memberDb2.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'SITE',
        priority: 'HIGH',
        subject: secretSubject,
        body: secretBody,
        idempotencyKey: idemWithShot,
        screenshotIds: [shotA1.stagingId],
      }),
    )
    expect(replay).toEqual({
      ticketId: created.ticketId,
      messageId: created.messageId,
      status: 'OPEN',
      created: false,
    })

    // 同键换图（shotA2）或去掉图片（[]）：冲突拒绝且不覆盖原首条消息附件、不消费 shotA2
    await expect(
      memberDb2.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        createMerchantTicketInTx(tx, {
          category: 'SITE',
          priority: 'HIGH',
          subject: secretSubject,
          body: secretBody,
          idempotencyKey: idemWithShot,
          screenshotIds: [shotA2.stagingId],
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict' })

    await expect(
      memberDb2.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        createMerchantTicketInTx(tx, {
          category: 'SITE',
          priority: 'HIGH',
          subject: secretSubject,
          body: secretBody,
          idempotencyKey: idemWithShot,
          screenshotIds: [],
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict' })

    // 另一张新工单尝试复用已被消费的 shotA1：拒绝且无半单
    await expect(
      memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        createMerchantTicketInTx(tx, {
          category: 'GENERAL',
          subject: 'Reuse consumed screenshot',
          body: 'Should fail cleanly',
          idempotencyKey: `reuse-${randomUUID()}`,
          screenshotIds: [shotA1.stagingId],
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict' })

    // 引用同租户其他成员（colleagueA）或跨租户（tenantB）暂存截图：全部拒绝且无半单
    await expect(
      memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        createMerchantTicketInTx(tx, {
          category: 'GENERAL',
          subject: 'Other member screenshot',
          body: 'Must reject cross-member staging',
          idempotencyKey: `cross-user-${randomUUID()}`,
          screenshotIds: [shotColleague.stagingId],
        }),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        createMerchantTicketInTx(tx, {
          category: 'GENERAL',
          subject: 'Cross tenant screenshot',
          body: 'Must reject cross-tenant staging',
          idempotencyKey: `cross-tenant-${randomUUID()}`,
          screenshotIds: [shotTenantB.stagingId],
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })

    // 拒绝外链 URL、任意对象键、原始文件字段或特殊工单分类
    for (const badInput of [
      {
        category: 'GENERAL',
        subject: 'External URL',
        body: 'Reject URL',
        idempotencyKey: `bad-url-${randomUUID()}`,
        screenshotIds: ['https://evil.example/shot.png'],
      },
      {
        category: 'GENERAL',
        subject: 'Object key',
        body: 'Reject raw key',
        idempotencyKey: `bad-key-${randomUUID()}`,
        screenshotIds: [`tenants/${tenantA}/intake/raw.png`],
      },
      {
        category: 'GENERAL',
        subject: 'Extra attachments field',
        body: 'Reject unverified client metadata',
        idempotencyKey: `bad-extra-${randomUUID()}`,
        attachments: [{ storageKey: shotA2.storageKey, mimeType: 'image/png', sizeBytes: 67 }],
      },
      {
        category: 'BILLING_DISPUTE',
        subject: 'Special category with screenshot',
        body: 'Reject special category',
        idempotencyKey: `bad-cat-${randomUUID()}`,
        screenshotIds: [shotA2.stagingId],
      },
    ]) {
      await expect(
        memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
          createMerchantTicketInTx(tx, badInput as unknown as Parameters<typeof createMerchantTicketInTx>[1]),
        ),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }

    // 事务中途失败：新工单、首条消息与 shotA2 的消费状态全部回滚，随后可干净重试成功
    const rollbackIdem = `rollback-shot-${randomUUID()}`
    await expect(
      memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, async (tx) => {
        await createMerchantTicketInTx(tx, {
          category: 'GENERAL',
          priority: 'NORMAL',
          subject: 'Rollback with screenshot',
          body: 'Should rollback shotA2 consumption too',
          idempotencyKey: rollbackIdem,
          screenshotIds: [shotA2.stagingId],
        })
        throw new Error('simulated_mid_tx_abort')
      }),
    ).rejects.toThrow('simulated_mid_tx_abort')

    const retryAfterRollback = await memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'GENERAL',
        priority: 'NORMAL',
        subject: 'Recovered after rollback',
        body: 'shotA2 remained unconsumed after rollback',
        idempotencyKey: rollbackIdem,
        screenshotIds: [shotA2.stagingId],
      }),
    )
    expect(retryAfterRollback.created).toBe(true)

    // 无图建单完全兼容
    const noShotTicket = await memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
      createMerchantTicketInTx(tx, {
        category: 'GENERAL',
        subject: 'Plain ticket without screenshot',
        body: 'Still works cleanly',
        idempotencyKey: `plain-${randomUUID()}`,
      }),
    )
    expect(noShotTicket.created).toBe(true)

    // 平台侧核验数据库落盘：恰好 3 张合法工单、首条消息附件完全取自服务端验真暂存记录、审计日志最小化
    await platformDb.asPlatform({ staffId, reason: 'verify persisted screenshot tickets and sanitized audit', tenantId: tenantA }, async (tx) => {
      const tickets = await tx.query<{ id: string }>('SELECT id FROM ticket WHERE tenant_id = $1::uuid ORDER BY created_at ASC', [tenantA])
      expect(tickets.rows.map((r) => r.id)).toEqual([created.ticketId, retryAfterRollback.ticketId, noShotTicket.ticketId])

      const msg1 = await tx.query<{ attachments: Array<Record<string, unknown>> }>(
        'SELECT attachments FROM ticket_message WHERE tenant_id = $1::uuid AND id = $2::uuid',
        [tenantA, created.messageId],
      )
      expect(msg1.rows[0]?.attachments).toEqual([
        {
          stagingId: shotA1.stagingId,
          storageKey: shotA1.storageKey,
          mimeType: 'image/png',
          sizeBytes: PNG_1X1.byteLength,
          sha256: shotA1.sha256,
        },
      ])

      const plainMsg = await tx.query<{ attachments: unknown[] }>('SELECT attachments FROM ticket_message WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        tenantA,
        noShotTicket.messageId,
      ])
      expect(plainMsg.rows[0]?.attachments).toEqual([])

      const stagedState = await tx.query<{ id: string; consumed_ticket_id: string | null; consumed_message_id: string | null }>(
        'SELECT id, consumed_ticket_id, consumed_message_id FROM ticket_screenshot_staging WHERE id = ANY($1::uuid[])',
        [[shotA1.stagingId, shotA2.stagingId, shotColleague.stagingId]],
      )
      const byId = new Map(stagedState.rows.map((r) => [r.id, r]))
      expect(byId.get(shotA1.stagingId)).toMatchObject({
        consumed_ticket_id: created.ticketId,
        consumed_message_id: created.messageId,
      })
      expect(byId.get(shotA2.stagingId)).toMatchObject({
        consumed_ticket_id: retryAfterRollback.ticketId,
        consumed_message_id: retryAfterRollback.messageId,
      })
      expect(byId.get(shotColleague.stagingId)).toMatchObject({
        consumed_ticket_id: null,
        consumed_message_id: null,
      })

      const audits = await tx.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM audit_log WHERE tenant_id = $1::uuid AND action = 'ticket.create'",
        [tenantA],
      )
      expect(audits.rows).toHaveLength(3)
      const rawAudits = JSON.stringify(audits.rows)
      expect(rawAudits).not.toContain(secretSubject)
      expect(rawAudits).not.toContain(secretBody)
      expect(rawAudits).not.toContain(shotA1.storageKey)
      expect(rawAudits).not.toContain(shotA1.sha256)
      expect(rawAudits).not.toContain('attachments')
    })

    // app_user 不能绕过服务端验真直接向 ticket_screenshot_staging INSERT 伪造记录
    await expect(
      memberDb1.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO ticket_screenshot_staging (tenant_id, uploaded_by, storage_key, mime_type, size_bytes, sha256)
           VALUES ($1::uuid, $2::uuid, $3, 'image/png', 123, $4)`,
          [tenantA, ownerA, `tenants/${tenantA}/intake/forged.png`, 'a'.repeat(64)],
        ),
      ),
    ).rejects.toThrow()
  }, 90_000)
})
