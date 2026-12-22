// A7-TICKET-SCREENSHOT-PG（A7-02）独立锁定验收测试（J2-03 测试先行）：
// 验证商户后台 POST /api/support/tickets 可选引用服务端已验证私有暂存截图（screenshotIds）：
//   - 仅 GENERAL / SITE 可选关联本人同租户已验真未过期未消费的暂存截图，与工单及首条消息同事务保存；
//   - 无图兼容、跨会话同键同图 200 幂等重放、同键换图/增删图 409 冲突不覆盖；
//   - 跨租户、同租户他人、未验证/已过期/已消费、外链 URL/对象键/附加未授权字段、VIEWER、特殊工单一律拒绝且无半单残留；
//   - 响应契约严格保持 { id, status }，审计保持最小化（不含标题、正文与附件信息）。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { stageVerifiedTicketScreenshotInTx } from '@platform/db-repositories'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/support/tickets/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

const origin = 'https://merchant.example.test'
const endpoint = `${origin}/api/support/tickets`
const send = (value: unknown, headers: Record<string, string> = {}, url = endpoint) =>
  POST(new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) }))

let t: TestDb
const staffId = randomUUID()

beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'staff-a7-shot@example.test','Platform Support')", [staffId])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES($1,'SUPPORT')", [staffId])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

async function createTenantFixture() {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const editorId = randomUUID()
  const viewerId = randomUUID()

  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Shot Co','截图测试商','CN','lighting','1.0','ACTIVE')",
      [tenantId, `shot-${tenantId.slice(0, 12)}`],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner'),($3,$4,'Editor'),($5,$6,'Viewer')", [
      ownerId,
      `${ownerId}@shot.test`,
      editorId,
      `${editorId}@shot.test`,
      viewerId,
      `${viewerId}@shot.test`,
    ])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'ADMIN','ACTIVE'),($1,$4,'VIEWER','ACTIVE')", [
      tenantId,
      ownerId,
      editorId,
      viewerId,
    ])
  })

  const stageFor = (userId: string, opts?: { status?: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'EXPIRED'; expiresOffsetSec?: number }) =>
    t.db.asPlatform({ staffId, reason: 'stage verified screenshot fixture', tenantId }, async (tx) => {
      const staged = await stageVerifiedTicketScreenshotInTx(tx, {
        tenantId,
        uploadedBy: userId,
        fileName: 'shot.png',
        declaredMime: 'image/png',
        bytes: PNG_1X1,
        ttlSec: opts?.expiresOffsetSec && opts.expiresOffsetSec > 0 ? opts.expiresOffsetSec : 3600,
      })
      if (opts?.status && opts.status !== 'VERIFIED') {
        await tx.query('UPDATE ticket_screenshot_staging SET verification_status = $1 WHERE id = $2::uuid', [opts.status, staged.stagingId])
      }
      if (opts?.expiresOffsetSec !== undefined && opts.expiresOffsetSec <= 0) {
        await tx.query("UPDATE ticket_screenshot_staging SET expires_at = now() - interval '10 minutes' WHERE id = $1::uuid", [staged.stagingId])
      }
      return staged
    })

  const inspectDb = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const tickets = await tx.query<{ id: string; category: string; priority: string; status: string; subject: string }>(
        'SELECT id, category, priority, status, subject FROM ticket WHERE tenant_id = $1::uuid ORDER BY created_at, id',
        [tenantId],
      )
      const messages = await tx.query<{ id: string; ticket_id: string; body: string; attachments: Array<Record<string, unknown>> }>(
        'SELECT id, ticket_id, body, attachments FROM ticket_message WHERE tenant_id = $1::uuid ORDER BY created_at, id',
        [tenantId],
      )
      const audits = await tx.query<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
        'SELECT action, target_id, metadata FROM audit_log WHERE tenant_id = $1::uuid ORDER BY created_at, id',
        [tenantId],
      )
      const staging = await tx.query<{ id: string; consumed_ticket_id: string | null; consumed_message_id: string | null }>(
        'SELECT id, consumed_ticket_id, consumed_message_id FROM ticket_screenshot_staging WHERE tenant_id = $1::uuid ORDER BY created_at, id',
        [tenantId],
      )
      return { tickets: tickets.rows, messages: messages.rows, audits: audits.rows, staging: staging.rows }
    })

  return { tenantId, ownerId, editorId, viewerId, stageFor, inspectDb }
}

describe('A7-TICKET-SCREENSHOT-PG · POST /api/support/tickets 首条消息关联已验证截图', () => {
  it('同事务保存 GENERAL/SITE 工单、首条消息与服务端已验真截图元数据，同键幂等重放 200、换图冲突 409 不覆盖、审计最小化', async () => {
    const f = await createTenantFixture()
    const shot1 = await f.stageFor(f.ownerId)
    const shot2 = await f.stageFor(f.ownerId)

    currentSession.mockResolvedValue({ tenantId: f.tenantId, userId: f.ownerId })
    const payload = {
      category: 'SITE',
      priority: 'HIGH',
      subject: 'Custom domain SSL stuck',
      body: 'Attached screenshot of SSL pending banner.',
      idempotencyKey: 'api-shot-idem-001',
      screenshotIds: [shot1.stagingId],
    }

    const res = await send(payload)
    expect(res.status).toBe(201)
    const createdBody = (await res.json()) as { id: string; status: string }
    expect(Object.keys(createdBody).sort()).toEqual(['id', 'status'])
    expect(createdBody.status).toBe('OPEN')

    const snap1 = await f.inspectDb()
    expect(snap1.tickets).toHaveLength(1)
    expect(snap1.messages).toHaveLength(1)
    expect(snap1.messages[0]?.attachments).toEqual([
      {
        stagingId: shot1.stagingId,
        storageKey: shot1.storageKey,
        mimeType: 'image/png',
        sizeBytes: PNG_1X1.byteLength,
        sha256: shot1.sha256,
      },
    ])
    const auditRaw = JSON.stringify(snap1.audits)
    expect(auditRaw).not.toContain('Custom domain SSL stuck')
    expect(auditRaw).not.toContain('Attached screenshot')
    expect(auditRaw).not.toContain(shot1.storageKey)
    expect(auditRaw).not.toContain('attachments')

    // 换会话同键同图重试：200 返回原工单，数据库状态完全不变
    currentSession.mockResolvedValue({ tenantId: f.tenantId, userId: f.ownerId })
    const replay = await send(payload)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(createdBody)
    expect(await f.inspectDb()).toEqual(snap1)

    // 同键换图（shot2）或去掉截图（无 screenshotIds）：409 idempotency_conflict，不覆盖原记录且 shot2 仍未消费
    const conflictSwap = await send({ ...payload, screenshotIds: [shot2.stagingId] })
    expect(conflictSwap.status).toBe(409)
    expect(await conflictSwap.json()).toEqual({ code: 'idempotency_conflict' })

    const conflictDrop = await send({
      category: payload.category,
      priority: payload.priority,
      subject: payload.subject,
      body: payload.body,
      idempotencyKey: payload.idempotencyKey,
    })
    expect(conflictDrop.status).toBe(409)
    expect(await f.inspectDb()).toEqual(snap1)
  })

  it('拒绝跨租户、同租户他人、未验证、已过期、已消费截图与外链/任意对象键/VIEWER，且事务回滚无半单', async () => {
    const fA = await createTenantFixture()
    const fB = await createTenantFixture()

    const shotValidOwner = await fA.stageFor(fA.ownerId)
    const shotOtherMember = await fA.stageFor(fA.editorId)
    const shotPending = await fA.stageFor(fA.ownerId, { status: 'PENDING' })
    const shotExpired = await fA.stageFor(fA.ownerId, { expiresOffsetSec: -60 })
    const shotTenantB = await fB.stageFor(fB.ownerId)

    // VIEWER 不能带图建单
    currentSession.mockResolvedValue({ tenantId: fA.tenantId, userId: fA.viewerId })
    expect(
      (
        await send({
          category: 'GENERAL',
          subject: 'Viewer ticket',
          body: 'Blocked',
          idempotencyKey: 'viewer-shot-1',
          screenshotIds: [shotValidOwner.stagingId],
        })
      ).status,
    ).toBe(403)

    currentSession.mockResolvedValue({ tenantId: fA.tenantId, userId: fA.ownerId })

    // 同租户其他成员的暂存截图：403 forbidden，且当与合法截图组合传入时也整体拒绝、合法截图不被消费
    expect(
      (
        await send({
          category: 'GENERAL',
          subject: 'Mixed valid + colleague screenshot',
          body: 'Must fail atomically',
          idempotencyKey: 'mixed-colleague-1',
          screenshotIds: [shotValidOwner.stagingId, shotOtherMember.stagingId],
        })
      ).status,
    ).toBe(403)

    // 跨租户、未验证、已过期、重复 ID、外链 URL、对象键、额外 attachments 字段：400 invalid_input
    for (const [idx, bad] of [
      { screenshotIds: [shotTenantB.stagingId] },
      { screenshotIds: [shotPending.stagingId] },
      { screenshotIds: [shotExpired.stagingId] },
      { screenshotIds: [shotValidOwner.stagingId, shotValidOwner.stagingId] },
      { screenshotIds: ['https://cdn.example/shot.png'] },
      { screenshotIds: [`tenants/${fA.tenantId}/intake/manual.png`] },
      { attachments: [{ storageKey: shotValidOwner.storageKey }] },
      { category: 'ACCOUNT_RECOVERY', screenshotIds: [shotValidOwner.stagingId] },
    ].entries()) {
      const res = await send({
        category: 'GENERAL',
        subject: 'Invalid screenshot case',
        body: 'Must not create half ticket',
        idempotencyKey: `bad-api-shot-${idx}`,
        ...bad,
      })
      expect(res.status, `case ${idx}`).toBe(400)
    }

    // 确认无任何半单残留，且 shotValidOwner 仍保持未消费，随后可成功建单
    const mid = await fA.inspectDb()
    expect(mid.tickets).toHaveLength(0)
    expect(mid.messages).toHaveLength(0)
    expect(mid.audits).toHaveLength(0)
    expect(mid.staging.find((s) => s.id === shotValidOwner.stagingId)?.consumed_ticket_id).toBeNull()

    const okRes = await send({
      category: 'GENERAL',
      subject: 'Valid after rejected attempts',
      body: 'Clean atomic commit',
      idempotencyKey: 'clean-after-rejects',
      screenshotIds: [shotValidOwner.stagingId],
    })
    expect(okRes.status).toBe(201)

    // 已被消费的截图再次用于新工单：409 拒绝且不建新工单
    const reuseRes = await send({
      category: 'GENERAL',
      subject: 'Second ticket reusing shotValidOwner',
      body: 'Must fail with 409',
      idempotencyKey: 'reuse-consumed-api-1',
      screenshotIds: [shotValidOwner.stagingId],
    })
    expect(reuseRes.status).toBe(409)
    expect((await fA.inspectDb()).tickets).toHaveLength(1)
  })
})
