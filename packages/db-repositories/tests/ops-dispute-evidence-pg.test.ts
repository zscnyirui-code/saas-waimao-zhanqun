// OPS-DISPUTE-EVIDENCE-PG (Wave 4 Track-4 · DISPATCH-2026-12-15 §2-M3)
// O32 拒付证据清单 PG 仓储锁定验收测试（复用 0630 dispute.evidence_checklist 与 evidence_due_at，不扩展 staff_action 枚举）
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { getDisputeCase, recordDisputeFromWebhookInDb, submitDisputeEvidence, updateEvidenceItem } from '../src/ops-dispute-evidence-repo.ts'

const uid = (n: number) => `03200000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_ID = uid(1)
const MERCHANT_OWNER_ID = uid(11)
const STAFF_OPS_ID = uid(21)
const STAFF_FINANCE_ID = uid(22)
const STAFF_REVIEWER_ID = uid(23)
const STAFF_SUPPORT_ID = uid(24)

const QUOTE_ID = uid(31)
const PLAN_ID = uid(41)
const CONNECTOR_ID = uid(51)
const PAYMENT_REQ_ID = uid(61)

const DISPUTE_ACTIVE_ID = uid(101)
const DISPUTE_OVERDUE_ID = uid(102)
const DISPUTE_WEBHOOK_ID = uid(103)

const PAST_ISO = '2021-06-01T12:00:00.000Z'
const FUTURE_ISO = '2099-06-01T12:00:00.000Z'

let fixture: TestDb
let opsDb: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  opsDb = createEntryDb(fixture.appDriver, 'ops')

  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${TENANT_ID}', 'o32-merchant', 'O32 Export Co.', 'O32 出口商', 'CN', 'lighting', '1.0', 'ACTIVE');

    INSERT INTO user_account(id, email, display_name) VALUES
      ('${MERCHANT_OWNER_ID}', 'owner@o32.test', 'Merchant Owner'),
      ('${STAFF_OPS_ID}', 'ops@platform.test', 'Ops Operator'),
      ('${STAFF_FINANCE_ID}', 'finance@platform.test', 'Finance Ops'),
      ('${STAFF_REVIEWER_ID}', 'reviewer@platform.test', 'Audit Reviewer'),
      ('${STAFF_SUPPORT_ID}', 'support@platform.test', 'Support Agent');

    INSERT INTO staff_account(user_id, role) VALUES
      ('${STAFF_OPS_ID}', 'OPERATIONS'),
      ('${STAFF_FINANCE_ID}', 'FINANCE_OPS'),
      ('${STAFF_REVIEWER_ID}', 'REVIEWER'),
      ('${STAFF_SUPPORT_ID}', 'SUPPORT');

    INSERT INTO membership(tenant_id, user_id, role, status)
    VALUES ('${TENANT_ID}', '${MERCHANT_OWNER_ID}', 'OWNER', 'ACTIVE');

    SET ROLE app_user;
    SET app.tenant_id = '${TENANT_ID}';
    SET app.user_id = '${MERCHANT_OWNER_ID}';
    INSERT INTO quote(id, tenant_id, kind, currency)
    VALUES ('${QUOTE_ID}', '${TENANT_ID}', 'QUOTE', 'USD');
    INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('${TENANT_ID}', '${QUOTE_ID}', 'LED Floodlight', 10, 5000, 'MANUAL');
    UPDATE quote
      SET status = 'SENT', approved_by = '${MERCHANT_OWNER_ID}', valid_until = now() + interval '1 day',
          public_token_hash = sha256(convert_to(id::text, 'UTF8'))
      WHERE id = '${QUOTE_ID}';
    INSERT INTO quote_version(tenant_id, quote_id, document)
    VALUES ('${TENANT_ID}', '${QUOTE_ID}', '{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('${PLAN_ID}', '${TENANT_ID}', '${QUOTE_ID}', 'USD', 50000,
      '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":50000}]');
    INSERT INTO psp_connection(id, tenant_id, provider, adapter, connector_ref, connected_by)
    VALUES ('${CONNECTOR_ID}', '${TENANT_ID}', 'PAYPAL', 'HYPERSWITCH', 'o32-conn-1', '${MERCHANT_OWNER_ID}');

    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id, psp_connection_id, capability, status)
    VALUES ('${TENANT_ID}', '${CONNECTOR_ID}', 'PAYMENTS', 'ACTIVE');
    INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
    VALUES ('${PAYMENT_REQ_ID}', '${TENANT_ID}', '${PLAN_ID}', '${QUOTE_ID}', 1, 'PSP', '${CONNECTOR_ID}', 'PAYPAL', 'USD', now() + interval '1 day', 'o32-pr-idemp-0001');
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PAYMENT_REQ_ID}';

    INSERT INTO dispute(id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
    VALUES
      ('${DISPUTE_ACTIVE_ID}', '${TENANT_ID}', '${PAYMENT_REQ_ID}', 'PAYPAL', 'PP-DISP-ACTIVE-001', 'USD', 25000, 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED', '${FUTURE_ISO}', now()),
      ('${DISPUTE_OVERDUE_ID}', '${TENANT_ID}', '${PAYMENT_REQ_ID}', 'PAYPAL', 'PP-DISP-OVERDUE-001', 'USD', 15000, 'UNAUTHORIZED', '${PAST_ISO}', now() - interval '30 days');

    RESET app.tenant_id;
    RESET app.user_id;
    RESET ROLE;
  `)
})

afterAll(async () => {
  await fixture?.close()
})

describe('OPS-DISPUTE-EVIDENCE-PG (O32 拒付证据清单 PG 仓储)', () => {
  it('getDisputeCase 读取默认三项标准证据清单并标识缺失条目与截止状态', async () => {
    const active = await getDisputeCase(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      disputeId: DISPUTE_ACTIVE_ID,
    })
    expect(active).not.toBeNull()
    expect(active?.id).toBe(DISPUTE_ACTIVE_ID)
    expect(active?.status).toBe('OPEN')
    expect(active?.isDeadlinePassed).toBe(false)
    expect(active?.allReady).toBe(false)
    expect(active?.missingItems).toEqual(['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF'])
    expect(active?.evidenceChecklist).toHaveLength(3)

    const overdue = await getDisputeCase(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_OVERDUE_ID,
    })
    expect(overdue).not.toBeNull()
    expect(overdue?.isDeadlinePassed).toBe(true)
  })

  it('审计角色 REVIEWER 与非财务客服 SUPPORT 执行写操作一律返回 403 forbidden', async () => {
    await expect(
      updateEvidenceItem(opsDb, {
        staffId: STAFF_REVIEWER_ID,
        disputeId: DISPUTE_ACTIVE_ID,
        item: 'PROFORMA_INVOICE',
        status: 'READY',
        ref: 'PI-2026-001',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      submitDisputeEvidence(opsDb, {
        staffId: STAFF_REVIEWER_ID,
        disputeId: DISPUTE_ACTIVE_ID,
        reason: '审计员尝试提交拒付证据',
        idempotencyKey: 'o32-reviewer-submit-0001',
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.code === 'forbidden' && err.status === 403)

    await expect(
      updateEvidenceItem(opsDb, {
        staffId: STAFF_SUPPORT_ID,
        disputeId: DISPUTE_ACTIVE_ID,
        item: 'COMMUNICATION',
        status: 'READY',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('过了 evidence_due_at 后更新与提交均返回 deadline_passed 且不改库', async () => {
    const upd = await updateEvidenceItem(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_OVERDUE_ID,
      item: 'PROFORMA_INVOICE',
      status: 'READY',
      ref: 'PI-LATE-001',
    })
    expect(upd.ok).toBe(false)
    if (!upd.ok) {
      expect(upd.code).toBe('deadline_passed')
      expect(upd.dispute.evidenceChecklist.every((e) => e.status === 'MISSING')).toBe(true)
    }

    const sub = await submitDisputeEvidence(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_OVERDUE_ID,
      reason: '过期尝试提交拒付证据',
      idempotencyKey: 'o32-overdue-submit-0001',
    })
    expect(sub.ok).toBe(false)
    if (!sub.ok) {
      expect(sub.code).toBe('deadline_passed')
      expect(sub.dispute.status).toBe('OPEN')
    }
  })

  it('证据未齐时提交被拒（evidence_incomplete）；逐项补齐后提交成功并写入 staff_action 与 audit_log（不扩展动作枚举）', async () => {
    // 补齐前两项，仍缺 DELIVERY_PROOF
    const r1 = await updateEvidenceItem(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      item: 'PROFORMA_INVOICE',
      status: 'READY',
      ref: 'PI-2026-1001',
      note: 'Signed proforma invoice attached',
    })
    expect(r1.ok).toBe(true)

    const r2 = await updateEvidenceItem(opsDb, {
      staffId: STAFF_FINANCE_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      item: 'COMMUNICATION',
      status: 'READY',
      ref: 'INQ-THREAD-881',
    })
    expect(r2.ok).toBe(true)

    // 缺少 DELIVERY_PROOF 时提交被拒
    const incomplete = await submitDisputeEvidence(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      reason: '尝试提前提交未齐证据',
      idempotencyKey: 'o32-incomplete-submit-0001',
    })
    expect(incomplete.ok).toBe(false)
    if (!incomplete.ok && incomplete.code === 'evidence_incomplete') {
      expect(incomplete.missingItems).toEqual(['DELIVERY_PROOF'])
    } else {
      expect.unreachable('expected evidence_incomplete')
    }

    // 补齐最后一项 DELIVERY_PROOF
    const r3 = await updateEvidenceItem(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      item: 'DELIVERY_PROOF',
      status: 'READY',
      ref: 'DHL-AWB-992011',
      note: 'Signed POD receipt',
    })
    expect(r3.ok).toBe(true)
    if (r3.ok) {
      expect(r3.dispute.allReady).toBe(true)
      expect(r3.dispute.missingItems).toEqual([])
    }

    // 齐备后提交（默认沙箱回执标记）
    const submitted = await submitDisputeEvidence(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      reason: '三项拒付证据齐全，提交沙箱回放回执',
      idempotencyKey: 'o32-complete-submit-0001',
    })
    expect(submitted.ok).toBe(true)
    if (submitted.ok) {
      expect(submitted.dispute.status).toBe('SUBMITTED')
      expect(submitted.dispute.evidenceSubmittedAtIso).not.toBeNull()
      expect(submitted.dispute.submittedBy).toBe(STAFF_OPS_ID)
      expect(submitted.receiptMode).toBe('SANDBOX')
      expect(submitted.receiptLabel).toBe('沙箱')
      expect(submitted.staffActionId).toMatch(/^[0-9a-f-]{36}$/)

      // 核对 staff_action 与 audit_log 均已落库且复用既有 REFUND_REQUEST_DECISION 枚举
      const actionRes = await opsDb.asPlatform({ staffId: STAFF_REVIEWER_ID, reason: '核对拒付提交 staff_action 记录' }, (tx) =>
        tx.query<{ action_type: string; target_type: string; target_ref: string; status: string }>(
          `SELECT action_type, target_type, target_ref, status FROM staff_action WHERE id = $1::uuid`,
          [submitted.staffActionId],
        ),
      )
      expect(actionRes.rows[0]).toEqual({
        action_type: 'REFUND_REQUEST_DECISION',
        target_type: 'dispute',
        target_ref: DISPUTE_ACTIVE_ID,
        status: 'EFFECTIVE',
      })

      const auditRes = await opsDb.asPlatform({ staffId: STAFF_REVIEWER_ID, reason: '核对拒付提交 audit_log 记录' }, (tx) =>
        tx.query<{ action: string; target_type: string; target_id: string }>(
          `SELECT action, target_type, target_id FROM audit_log WHERE target_id = $1::uuid AND action = 'dispute.evidence.submitted'`,
          [DISPUTE_ACTIVE_ID],
        ),
      )
      expect(auditRes.rows.length).toBeGreaterThanOrEqual(1)
    }

    // 提交后再次修改清单被拒
    const afterSubmit = await updateEvidenceItem(opsDb, {
      staffId: STAFF_OPS_ID,
      disputeId: DISPUTE_ACTIVE_ID,
      item: 'OTHER',
      status: 'READY',
      ref: 'EXTRA-1',
    })
    expect(afterSubmit.ok).toBe(false)
    if (!afterSubmit.ok) {
      expect(afterSubmit.code).toBe('already_submitted')
    }
  })

  it('同一争议重复回调幂等落库，不会新建第二条 dispute 记录', async () => {
    const first = await recordDisputeFromWebhookInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      id: DISPUTE_WEBHOOK_ID,
      tenantId: TENANT_ID,
      paymentRequestId: PAYMENT_REQ_ID,
      provider: 'PAYPAL',
      providerDisputeId: 'PP-WEBHOOK-IDEMP-001',
      currency: 'USD',
      amountMinor: 10000,
      reasonCode: 'ITEM_NOT_AS_DESCRIBED',
      evidenceDueAtIso: FUTURE_ISO,
      openedAtIso: '2026-12-18T10:00:00.000Z',
    })
    expect(first.created).toBe(true)
    expect(first.dispute.id).toBe(DISPUTE_WEBHOOK_ID)

    const replay = await recordDisputeFromWebhookInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      tenantId: TENANT_ID,
      paymentRequestId: PAYMENT_REQ_ID,
      provider: 'PAYPAL',
      providerDisputeId: 'PP-WEBHOOK-IDEMP-001',
      currency: 'USD',
      amountMinor: 10000,
      reasonCode: 'ITEM_NOT_AS_DESCRIBED',
      evidenceDueAtIso: FUTURE_ISO,
      openedAtIso: '2026-12-18T10:00:00.000Z',
    })
    expect(replay.created).toBe(false)
    expect(replay.dispute.id).toBe(DISPUTE_WEBHOOK_ID)

    const countRes = await opsDb.asPlatform({ staffId: STAFF_REVIEWER_ID, reason: '核对拒付幂等回调记录数' }, (tx) =>
      tx.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM dispute WHERE tenant_id = $1::uuid AND provider = 'PAYPAL' AND provider_dispute_id = 'PP-WEBHOOK-IDEMP-001'`,
        [TENANT_ID],
      ),
    )
    expect(countRes.rows[0]?.cnt).toBe('1')
  })
})
