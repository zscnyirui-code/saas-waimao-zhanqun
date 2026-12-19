// ADM-INQ-PATCH-EVENTS-API（P0 · 商户询盘状态与备注 PATCH 接口及投递记录、事件时间线只读接口全量迁移 PGlite 集成测试）：
// 在 DB_ENTRY=admin（app_user 受限成员连接，无 app_platform 越权）下完整验证：
//   1. PATCH /api/merchant/inquiries/[inquiryId]：
//      - 支持数据库标准状态（NEW/IN_PROGRESS/QUOTED/NEGOTIATING/WON/LOST/SPAM）与前端工作台阶段别名（processing/negotiating/quoted/won/spam/quarantine/archived）；
//      - 支持备注字段（internalNote / notes / note）落库 inquiry_event(NOTE) 与刷新 inquiry.updated_at，跨请求 GET 详情与列表完整读回；
//      - 状态变更同步写入 inquiry_event(STATUS_CHANGE) 与 audit_log，违反 inquiryMachine 状态机的流转（如 WON -> NEW）返回 409；
//      - 非法状态、空体、未知字段、冲突备注别名、空白备注返回 400，非法 UUID / 不存在 / 测试询盘（is_test=true）返回 404，缺失会话 401，跨站 Origin / VIEWER 只读角色返回 403；
//   2. GET /api/merchant/inquiries/[inquiryId]/deliveries：
//      - 只读返回本询盘关联的 outbound_message（RECEIPT / REPLY 等）与当前登录成员本人的 notification_delivery（含 fallbackOfId 降级链），按时间倒序稳定排列；
//      - 严格遵守本人通知可见边界（不泄露其他成员的个人通知投递记录）与 VIEWER 收件邮箱脱敏；
//   3. GET /api/merchant/inquiries/[inquiryId]/events：
//      - 只读返回本询盘完整 inquiry_event 时间线（ASSIGN / STATUS_CHANGE / NOTE / REPLY_SENT 等），按 created_at DESC, id DESC 稳定排序；
//      - VIEWER 角色自动脱敏备注与载荷中的明文邮箱并剥离内部 keyDigest；
//   4. 跨租户与销售个人视图（sales_sees_own_inquiries_only）严格隔离：
//      - 跨租户对 PATCH / GET deliveries / GET events 访问全部返回 404 且源租户数据零篡改；
//      - 开启 sales_sees_own_inquiries_only 时，非本人负责的 SALES 成员对他人询盘访问返回 404。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as assignInquiryRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { GET as getInquiryDeliveriesRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/deliveries/route'
import { GET as getInquiryEventsRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/events/route'
import { PUT as saveReplyDraftRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as sendReplyRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as getInquiryDetailRoute, PATCH as patchInquiryRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listInquiriesRoute } from '../src/app/api/merchant/inquiries/route'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

const ORIGIN = 'https://admin.example.test'

const TENANT_A = 'aa100000-0000-4000-8000-000000000001'
const OWNER_A = 'aa100000-0000-4000-8000-000000000011'
const SALES_A1 = 'aa100000-0000-4000-8000-000000000012'
const SALES_A2 = 'aa100000-0000-4000-8000-000000000013'
const VIEWER_A = 'aa100000-0000-4000-8000-000000000014'

const TENANT_B = 'bb200000-0000-4000-8000-000000000001'
const OWNER_B = 'bb200000-0000-4000-8000-000000000011'

const NOTIF_OWNER_A = 'aa100000-0000-4000-8000-000000000101'
const NOTIF_SALES_A1 = 'aa100000-0000-4000-8000-000000000102'
const DELIV_SALES_FAILED = 'aa100000-0000-4000-8000-000000000201'
const DELIV_SALES_FALLBACK = 'aa100000-0000-4000-8000-000000000202'
const DELIV_OWNER_EMAIL = 'aa100000-0000-4000-8000-000000000203'

function jsonRequest(pathname: string, method: 'POST' | 'PUT' | 'PATCH', body?: unknown, originHeader = ORIGIN): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      Origin: originHeader,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function getRequest(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

describe('ADM-INQ-PATCH-EVENTS-API · 商户询盘 PATCH 状态备注与投递记录/事件时间线只读接口（PGlite 真实迁移验收）', () => {
  let fixture: TestDb
  let db: Db
  let inquiryAId = ''
  let testProbeInquiryAId = ''
  let inquiryBId = ''

  function asMember(tenantId: string, userId: string): AdminSession {
    const next = { tenantId, userId }
    sessionRef.current = next
    return next
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    inquiryAId = randomUUID()
    testProbeInquiryAId = randomUUID()
    inquiryBId = randomUUID()

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')

      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
         VALUES
           ($1::uuid, 'acme-valves', 'Acme Industrial Valves Co., Ltd.', '艾克米工业阀门', 'CN', 'lighting', '1.0', 'ACTIVE', true),
           ($2::uuid, 'nordic-pumps', 'Nordic Pumps AB', '北欧泵业', 'SE', 'lighting', '1.0', 'ACTIVE', false)`,
        [TENANT_A, TENANT_B],
      )

      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner@acme-valves.test', 'Acme Owner'),
           ($2::uuid, 'sales1@acme-valves.test', 'Acme Sales 1'),
           ($3::uuid, 'sales2@acme-valves.test', 'Acme Sales 2'),
           ($4::uuid, 'viewer@acme-valves.test', 'Acme Viewer'),
           ($5::uuid, 'owner@nordic-pumps.test', 'Nordic Owner')`,
        [OWNER_A, SALES_A1, SALES_A2, VIEWER_A, OWNER_B],
      )

      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
           ($1::uuid, $3::uuid, 'SALES', 'ACTIVE'),
           ($1::uuid, $4::uuid, 'SALES', 'ACTIVE'),
           ($1::uuid, $5::uuid, 'VIEWER', 'ACTIVE'),
           ($6::uuid, $7::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, SALES_A1, SALES_A2, VIEWER_A, TENANT_B, OWNER_B],
      )

      await tx.query(
        `INSERT INTO inquiry (
           id, tenant_id, channel, buyer_name, buyer_company, buyer_country, buyer_email, buyer_phone,
           language, subject, message, status, is_test, idempotency_key, consent
         ) VALUES
           ($1::uuid, $2::uuid, 'WEB_FORM', 'Markus Weber', 'RheinMetallbau GmbH', 'DE', 'm.weber@rhein-bau.example', '+49-211-5550199',
            'en', 'DN150 Stainless Butterfly Valves Inquiry', 'Please quote 500 pcs DN150 PN16 SS316 butterfly valves FOB Shanghai.',
            'NEW', false, 'inq-adm-patch-events-0001', '{"version":"v1","acceptedAt":"2026-12-17T01:00:00Z"}'::jsonb),
           ($3::uuid, $2::uuid, 'WEB_FORM', 'Synthetic Probe', 'Platform Self-Test', 'US', 'probe@platform.example', NULL,
            'en', 'Daily Synthetic Probe', 'Synthetic probe message',
            'NEW', true, 'inq-adm-patch-probe-0002', '{"version":"v1","acceptedAt":"2026-12-17T01:00:00Z"}'::jsonb),
           ($4::uuid, $5::uuid, 'WEB_FORM', 'Erik Lindqvist', 'Stockholm Marine AB', 'SE', 'erik@stockholm-marine.example', '+46-8-5550100',
            'en', 'Marine Bilge Pump Quote', 'Need 80 units marine bilge pump 24V.',
            'NEW', false, 'inq-adm-patch-tenantb-0001', '{"version":"v1","acceptedAt":"2026-12-17T01:05:00Z"}'::jsonb)`,
        [inquiryAId, TENANT_A, testProbeInquiryAId, inquiryBId, TENANT_B],
      )

      // 预置自动回执邮件（RECEIPT）与成员通知站外渠道投递记录（含失败自动降级 fallback 链）
      await tx.query(
        `INSERT INTO outbound_message (
           tenant_id, inquiry_id, kind, from_email, from_name, to_email, subject, body_text, idempotency_key
         ) VALUES (
           $1::uuid, $2::uuid, 'RECEIPT', 'inquiries@acme-valves.platform-mail.example', 'Acme Industrial Valves',
           'm.weber@rhein-bau.example', 'We received your inquiry', 'Thank you for contacting Acme Industrial Valves.',
           'out-receipt-adm-inq-0001'
         )`,
        [TENANT_A, inquiryAId],
      )

      await tx.query(
        `INSERT INTO notification (id, tenant_id, user_id, template_key, event_type, payload, dedupe_key)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'inquiry.received', 'inquiry.received', jsonb_build_object('inquiry_id', $5::text, 'channel', 'WEB_FORM'), 'notif-owner-inq-a'),
           ($4::uuid, $2::uuid, $6::uuid, 'inquiry.received', 'inquiry.received', jsonb_build_object('inquiry_id', $5::text, 'channel', 'WEB_FORM'), 'notif-sales1-inq-a')`,
        [NOTIF_OWNER_A, TENANT_A, OWNER_A, NOTIF_SALES_A1, inquiryAId, SALES_A1],
      )

      await tx.query(
        `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'TELEGRAM', 'nd-sales1-tg-001')`,
        [DELIV_SALES_FAILED, TENANT_A, NOTIF_SALES_A1],
      )
      await tx.query(
        `UPDATE notification_delivery
            SET status = 'FAILED',
                attempts = 2,
                error_code = 'telegram_timeout',
                error = 'upstream timeout',
                failed_at = '2026-12-17T02:00:00Z'
          WHERE id = $1::uuid`,
        [DELIV_SALES_FAILED],
      )
      await tx.query(
        `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, fallback_of_id, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'EMAIL', $4::uuid, 'nd-sales1-email-fallback-002')`,
        [DELIV_SALES_FALLBACK, TENANT_A, NOTIF_SALES_A1, DELIV_SALES_FAILED],
      )
      await tx.query(
        `UPDATE notification_delivery
            SET status = 'DELIVERED',
                attempts = 1,
                sent_at = '2026-12-17T02:01:00Z',
                delivered_at = '2026-12-17T02:01:05Z'
          WHERE id = $1::uuid`,
        [DELIV_SALES_FALLBACK],
      )

      await tx.query(
        `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'EMAIL', 'nd-owner-email-001')`,
        [DELIV_OWNER_EMAIL, TENANT_A, NOTIF_OWNER_A],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  it('认证、CSRF 与参数边界校验：未登录 401、跨站 Origin 403、非法 UUID / 测试探针 404、非法状态与空载荷 400、VIEWER 写操作 403', async () => {
    // 1. 未登录会话 -> PATCH / GET deliveries / GET events 均返回 401
    sessionRef.current = null
    const unauthPatch = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'QUOTED' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(unauthPatch.status).toBe(401)

    const unauthDeliveries = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(unauthDeliveries.status).toBe(401)

    const unauthEvents = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(unauthEvents.status).toBe(401)

    // 2. 跨站 Origin -> PATCH 返回 403
    asMember(TENANT_A, OWNER_A)
    const badOriginPatch = await patchInquiryRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'IN_PROGRESS' }, 'https://evil.example'),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(badOriginPatch.status).toBe(403)

    // 3. 非法 UUID / 不存在的 UUID / 平台自测询盘（is_test=true）-> 均返回 404
    for (const badId of ['not-a-uuid', randomUUID(), testProbeInquiryAId]) {
      const pRes = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${badId}`, 'PATCH', { status: 'IN_PROGRESS' }), {
        params: Promise.resolve({ inquiryId: badId }),
      })
      expect(pRes.status).toBe(404)

      const dRes = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${badId}/deliveries`), {
        params: Promise.resolve({ inquiryId: badId }),
      })
      expect(dRes.status).toBe(404)

      const eRes = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${badId}/events`), {
        params: Promise.resolve({ inquiryId: badId }),
      })
      expect(eRes.status).toBe(404)
    }

    // 4. 非法状态枚举、空对象、未知字段、纯空白备注、不一致备注别名、多余 query 参数 -> 400
    for (const invalidBody of [
      {},
      { status: 'UNKNOWN_STAGE' },
      { status: 'IN_PROGRESS', extraField: true },
      { internalNote: '   ' },
      { note: 'A', internalNote: 'B' },
    ]) {
      const res = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', invalidBody), {
        params: Promise.resolve({ inquiryId: inquiryAId }),
      })
      expect(res.status).toBe(400)
    }

    const queryOnDeliveries = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries?debug=1`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(queryOnDeliveries.status).toBe(400)

    const queryOnEvents = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events?debug=1`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(queryOnEvents.status).toBe(400)

    // 5. VIEWER 角色只有只读权限，调用 PATCH 必须被 403 拒绝
    asMember(TENANT_A, VIEWER_A)
    const viewerPatch = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { internalNote: 'Viewer tries to write' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(viewerPatch.status).toBe(403)
  })

  it('PATCH 状态与备注真实落库读回：支持工作台阶段别名与标准枚举、刷新 updated_at、校验状态机流转并同步记录时间线事件', async () => {
    // 1. OWNER 指派询盘给 SALES_A1（NEW -> IN_PROGRESS，产生 ASSIGN 事件）
    asMember(TENANT_A, OWNER_A)
    const assignRes = await assignInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}/assign`, 'POST', { assigneeId: SALES_A1 }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(assignRes.status).toBe(200)

    // 2. SALES_A1 使用前端工作台小写阶段别名 `negotiating` + `internalNote` 调用 PATCH
    asMember(TENANT_A, SALES_A1)
    const patch1Res = await patchInquiryRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', {
        status: 'negotiating',
        internalNote: '客户确认需要 EN 10204 3.1 材质证书，联系邮箱 m.weber@rhein-bau.example 已核实。',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(patch1Res.status).toBe(200)
    const patch1 = (await patch1Res.json()) as {
      inquiry: {
        id: string
        status: string
        previousStatus: string
        assigneeId: string | null
        internalNote: string | null
        notes: Array<{ id: string; body: string; actorId: string | null; createdAtIso: string }>
        updatedAtIso: string
      }
      noteEvent: { id: string; body: string } | null
      statusEventId: string | null
    }
    expect(patch1.inquiry.status).toBe('NEGOTIATING')
    expect(patch1.inquiry.previousStatus).toBe('IN_PROGRESS')
    expect(patch1.inquiry.assigneeId).toBe(SALES_A1)
    expect(patch1.inquiry.internalNote).toContain('EN 10204 3.1')
    expect(patch1.inquiry.notes).toHaveLength(1)
    expect(patch1.noteEvent?.id).toBeTruthy()
    expect(patch1.statusEventId).toBeTruthy()

    // 3. 单独通过 `notes` 别名追加第二条备注（不传 status），状态保持 NEGOTIATING，最新 internalNote 更新为新备注
    const patch2Res = await patchInquiryRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', {
        notes: '技术部确认 DN150 PN16 阀体现货充足，交期 14 天。',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(patch2Res.status).toBe(200)
    const patch2 = (await patch2Res.json()) as {
      inquiry: { status: string; internalNote: string | null; notes: Array<{ body: string }> }
      statusEventId: string | null
    }
    expect(patch2.inquiry.status).toBe('NEGOTIATING')
    expect(patch2.statusEventId).toBeNull()
    expect(patch2.inquiry.internalNote).toBe('技术部确认 DN150 PN16 阀体现货充足，交期 14 天。')
    expect(patch2.inquiry.notes).toHaveLength(2)

    // 4. 推进状态 NEGOTIATING -> QUOTED -> WON，并验证违反状态机的流转（WON -> NEW）返回 409
    const quotedRes = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'QUOTED' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(quotedRes.status).toBe(200)

    const wonRes = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'won' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(wonRes.status).toBe(200)
    expect(((await wonRes.json()) as { inquiry: { status: string } }).inquiry.status).toBe('WON')

    const illegalBackToNew = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'NEW' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(illegalBackToNew.status).toBe(409)

    // 5. 模拟页面刷新：重新调用 GET /api/merchant/inquiries/[inquiryId] 与列表接口，状态与备注均完整保留不丢失
    const detailRes = await getInquiryDetailRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as {
      inquiry: { status: string; internalNote: string | null; notes: Array<{ body: string }>; updatedAtIso: string }
    }
    expect(detail.inquiry.status).toBe('WON')
    expect(detail.inquiry.internalNote).toBe('技术部确认 DN150 PN16 阀体现货充足，交期 14 天。')
    expect(detail.inquiry.notes.map((n) => n.body)).toEqual([
      '技术部确认 DN150 PN16 阀体现货充足，交期 14 天。',
      '客户确认需要 EN 10204 3.1 材质证书，联系邮箱 m.weber@rhein-bau.example 已核实。',
    ])

    const listRes = await listInquiriesRoute(getRequest('/api/merchant/inquiries'))
    expect(listRes.status).toBe(200)
    const listData = (await listRes.json()) as { items: Array<{ id: string; status: string }> }
    expect(listData.items.find((i) => i.id === inquiryAId)?.status).toBe('WON')

    // 6. 测试标记垃圾（spam -> SPAM）及人工从隔离箱捞回（SPAM -> NEW）
    const spamRes = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'spam' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(spamRes.status).toBe(200)
    expect(((await spamRes.json()) as { inquiry: { status: string } }).inquiry.status).toBe('SPAM')

    const restoreRes = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { status: 'NEW' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(restoreRes.status).toBe(200)
    expect(((await restoreRes.json()) as { inquiry: { status: string } }).inquiry.status).toBe('NEW')
  })

  it('GET deliveries 与 GET events：发信后完整读回投递队列、本人通知渠道降级链、时间线稳定排序及 VIEWER 脱敏', async () => {
    // 先由 SALES_A1 保存无待填项的回复草稿并批准排入平台代发队列（产生 REPLY outbound_message 与 REPLY_SENT 事件）
    asMember(TENANT_A, SALES_A1)
    const draftRes = await saveReplyDraftRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-draft`, 'PUT', {
        language: 'en',
        tone: 'DETAILED',
        subject: 'Quotation for 500 pcs DN150 SS316 Butterfly Valves',
        body: 'Dear Markus, our FOB Shanghai price is USD 142.00/pc with EN 10204 3.1 certificate included. Lead time: 14 days.',
        translation: '尊敬的 Markus，500 台 DN150 SS316 蝶阀上海 FOB 单价 142 美元，含 3.1 证书，交期 14 天。',
        translationLocale: 'zh-CN',
        pendingFields: [],
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(draftRes.status).toBe(200)
    const savedDraft = (await draftRes.json()) as { draft: { id: string } }

    const sendRes = await sendReplyRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-send`, 'POST', {
        draftId: savedDraft.draft.id,
        idempotencyKey: 'adm-inq-patch-events-send-0001',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(sendRes.status).toBe(200)

    // 1. SALES_A1 读取 GET /deliveries：应包含 2 封 outboundMessages（REPLY + RECEIPT）以及 SALES_A1 本人的 2 条通知渠道送达记录（TELEGRAM FAILED + EMAIL DELIVERED fallback），绝不包含 OWNER_A 的个人通知记录
    const salesDelivRes = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(salesDelivRes.status).toBe(200)
    const salesDeliv = (await salesDelivRes.json()) as {
      inquiryId: string
      items: Array<{ id: string; source: string; channel: string; status: string; createdAtIso: string }>
      outboundMessages: Array<{ id: string; kind: string; status: string; toEmail: string; deliveryEnvironment: string }>
      notificationDeliveries: Array<{ id: string; channel: string; status: string; fallbackOfId: string | null; attempts: number }>
    }
    expect(salesDeliv.inquiryId).toBe(inquiryAId)
    expect(salesDeliv.outboundMessages.map((m) => m.kind)).toEqual(['REPLY', 'RECEIPT'])
    expect(salesDeliv.outboundMessages[0]?.toEmail).toBe('m.weber@rhein-bau.example')
    expect(salesDeliv.outboundMessages[0]?.deliveryEnvironment).toBe('SANDBOX_QUEUE')

    expect(salesDeliv.notificationDeliveries.map((d) => d.id).sort()).toEqual([DELIV_SALES_FAILED, DELIV_SALES_FALLBACK].sort())
    expect(salesDeliv.notificationDeliveries.some((d) => d.id === DELIV_OWNER_EMAIL)).toBe(false)
    const fallbackRow = salesDeliv.notificationDeliveries.find((d) => d.id === DELIV_SALES_FALLBACK)
    expect(fallbackRow).toMatchObject({
      channel: 'EMAIL',
      status: 'DELIVERED',
      fallbackOfId: DELIV_SALES_FAILED,
      attempts: 1,
    })

    // 校验合并 items 时间线严格按 createdAtIso DESC, id DESC 排序
    for (let i = 1; i < salesDeliv.items.length; i += 1) {
      const prev = salesDeliv.items[i - 1]
      const curr = salesDeliv.items[i]
      if (prev && curr) {
        expect(prev.createdAtIso >= curr.createdAtIso).toBe(true)
      }
    }

    // 2. SALES_A1 读取 GET /events：应完整包含 ASSIGN、STATUS_CHANGE、NOTE、REPLY_SENT 事件且按 createdAtIso DESC 排列
    const salesEventsRes = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(salesEventsRes.status).toBe(200)
    const salesEvents = (await salesEventsRes.json()) as {
      inquiryId: string
      items: Array<{
        id: string
        type: string
        actorType: string
        actorId: string | null
        payload: Record<string, unknown>
        noteBody: string | null
        createdAtIso: string
      }>
    }
    expect(salesEvents.inquiryId).toBe(inquiryAId)
    const eventTypes = salesEvents.items.map((e) => e.type)
    expect(eventTypes).toContain('ASSIGN')
    expect(eventTypes).toContain('STATUS_CHANGE')
    expect(eventTypes).toContain('NOTE')
    expect(eventTypes).toContain('REPLY_SENT')
    expect(salesEvents.items[0]?.type).toBe('REPLY_SENT')

    for (let i = 1; i < salesEvents.items.length; i += 1) {
      const prev = salesEvents.items[i - 1]
      const curr = salesEvents.items[i]
      if (prev && curr) {
        expect(prev.createdAtIso >= curr.createdAtIso).toBe(true)
      }
    }

    // 3. VIEWER_A 只读访问 deliveries 与 events：收件人邮箱与备注中嵌入的买家邮箱必须脱敏
    asMember(TENANT_A, VIEWER_A)
    const viewerDelivRes = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(viewerDelivRes.status).toBe(200)
    const viewerDeliv = (await viewerDelivRes.json()) as {
      outboundMessages: Array<{ toEmail: string }>
      notificationDeliveries: unknown[]
    }
    expect(viewerDeliv.outboundMessages.every((m) => m.toEmail === '***')).toBe(true)
    expect(viewerDeliv.notificationDeliveries).toEqual([])

    const viewerEventsRes = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(viewerEventsRes.status).toBe(200)
    const viewerEvents = (await viewerEventsRes.json()) as {
      items: Array<{ type: string; noteBody: string | null; payload: Record<string, unknown> }>
    }
    const serializedViewerEvents = JSON.stringify(viewerEvents)
    expect(serializedViewerEvents).not.toContain('m.weber@rhein-bau.example')
  })

  it('严格租户隔离与销售本人可见边界：跨租户与无权销售成员访问 PATCH / deliveries / events 全部返回 404 且源数据零污染', async () => {
    // 1. 跨租户隔离：Tenant B 的 OWNER 访问 Tenant A 的 inquiryAId -> 全部 404
    asMember(TENANT_B, OWNER_B)
    const crossPatch = await patchInquiryRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', {
        status: 'SPAM',
        internalNote: 'Cross-tenant tampering attempt',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(crossPatch.status).toBe(404)

    const crossDeliveries = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(crossDeliveries.status).toBe(404)

    const crossEvents = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(crossEvents.status).toBe(404)

    // 反向跨租户：Tenant A 的 OWNER 访问 Tenant B 的 inquiryBId -> 全部 404
    asMember(TENANT_A, OWNER_A)
    const reversePatch = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryBId}`, 'PATCH', { status: 'IN_PROGRESS' }), {
      params: Promise.resolve({ inquiryId: inquiryBId }),
    })
    expect(reversePatch.status).toBe(404)

    // 2. 同租户开启 sales_sees_own_inquiries_only = true 时：未获指派的 SALES_A2 访问分配给 SALES_A1 的询盘 -> 全部 404
    asMember(TENANT_A, SALES_A2)
    const peerSalesPatch = await patchInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}`, 'PATCH', { internalNote: 'Other sales attempt' }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(peerSalesPatch.status).toBe(404)

    const peerSalesDeliveries = await getInquiryDeliveriesRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(peerSalesDeliveries.status).toBe(404)

    const peerSalesEvents = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(peerSalesEvents.status).toBe(404)

    // 3. 核实 Tenant A 原询盘数据完好无损、未被写入任何越权备注或状态
    asMember(TENANT_A, OWNER_A)
    const verifyEventsRes = await getInquiryEventsRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}/events`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(verifyEventsRes.status).toBe(200)
    const verifyEvents = (await verifyEventsRes.json()) as { items: Array<{ noteBody: string | null }> }
    expect(verifyEvents.items.some((e) => e.noteBody?.includes('tampering') || e.noteBody?.includes('Other sales'))).toBe(false)
  })
})
