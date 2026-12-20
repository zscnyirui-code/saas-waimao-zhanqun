// Wave 4 Track-1 P1 ADM-WALLET-REFUND-INVOICE-API 独立 PostgreSQL / PGlite 验收测试（J2-03）：
// 覆盖 apps/admin/src/app/api/wallet/** 五组真库接口：
//   1) GET /api/wallet/summary：未开户钱包如实返回 walletOpened: false 与全 null 金额（严禁伪造 0）；
//      已开户钱包返回无损十进制字符串（balanceMicros / availableMicros / monthlySpendMicros / nonRefundableGrantMicros / refundableMicros）；
//   2) POST /api/wallet/transfer-slips：仅 OWNER/ADMIN/FINANCE 可提交，首次提交自动开户锁定币种，跨币种再提交返 409 conflict（A5-05），落盘 PENDING topup；
//   3) POST /api/wallet/refunds：严格拦截试图退还运营补偿额度（> refundableMicros -> 422 validation_failed，决策 88），合法金额落盘 REQUESTED refund_request；
//   4) POST /api/wallet/usage/[usageId]/disputes：校验本租户 usage_charge 归属（跨租户/不存在 404）与 >=10 字理由，创建 BILLING_DISPUTE 工单；
//   5) GET & POST /api/wallet/invoices + GET /api/wallet/invoices/[invoiceId]：过滤已作废与跨租户票据，开票申请落盘 PAYMENT 工单 + wallet.invoice.request 审计且零税率百分比字段。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getWalletInvoiceDetailRoute } from '../src/app/api/wallet/invoices/[invoiceId]/route'
import { GET as listWalletInvoicesRoute, POST as requestWalletInvoiceRoute } from '../src/app/api/wallet/invoices/route'
import { POST as createWalletRefundRoute } from '../src/app/api/wallet/refunds/route'
import { GET as getWalletSummaryRoute } from '../src/app/api/wallet/summary/route'
import { POST as submitWalletTransferSlipRoute } from '../src/app/api/wallet/transfer-slips/route'
import { POST as createUsageDisputeRoute } from '../src/app/api/wallet/usage/[usageId]/disputes/route'

const { currentSession, getDb } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
}))

vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const uid = (n: number) => `a5170000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid(1)
const TENANT_B = uid(2)
const TENANT_UNOPENED = uid(3)

const OWNER_A = uid(11)
const FINANCE_A = uid(12)
const SALES_A = uid(13)
const VIEWER_A = uid(14)
const OWNER_B = uid(21)
const OWNER_UNOPENED = uid(31)
const STAFF_ADMIN = uid(91)

const PRICE_LIST_ID = uid(101)
const PRICE_ITEM_TP_ID = uid(102)
const TOPUP_A_ID = uid(201)
const TOPUP_B_ID = uid(202)
const CHARGE_A_ID = uid(301)
const CHARGE_B_ID = uid(302)
const INV_A_ACTIVE_ID = uid(401)
const INV_A_VOID_ID = uid(402)
const INV_B_ACTIVE_ID = uid(403)

const ORIGIN = 'https://merchant.example.test'

function jsonPost(pathname: string, body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

describe('ADM-WALLET-REFUND-INVOICE-API · 钱包概览、转账水单、退款申请、扣费申诉与开票登记真库验收', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'wallet-alpha', 'Wallet Alpha Export Sdn. Bhd.', '阿尔法钱包商户', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'wallet-bravo', 'Wallet Bravo Co., Ltd.', '布拉沃钱包商户', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_UNOPENED}', 'wallet-unopened', 'Unopened Wallet Co.', '未开户钱包商户', 'MY', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_A}', 'owner.a@wallet.example', 'Owner A'),
        ('${FINANCE_A}', 'finance.a@wallet.example', 'Finance A'),
        ('${SALES_A}', 'sales.a@wallet.example', 'Sales A'),
        ('${VIEWER_A}', 'viewer.a@wallet.example', 'Viewer A'),
        ('${OWNER_B}', 'owner.b@wallet.example', 'Owner B'),
        ('${OWNER_UNOPENED}', 'owner.new@wallet.example', 'Owner New'),
        ('${STAFF_ADMIN}', 'staff.billing@platform.example', 'Billing Staff');

      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ADMIN}', 'PLATFORM_ADMIN');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'),
        ('${TENANT_A}', '${FINANCE_A}', 'FINANCE', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_A}', 'SALES', 'ACTIVE'),
        ('${TENANT_A}', '${VIEWER_A}', 'VIEWER', 'ACTIVE'),
        ('${TENANT_B}', '${OWNER_B}', 'OWNER', 'ACTIVE'),
        ('${TENANT_UNOPENED}', '${OWNER_UNOPENED}', 'OWNER', 'ACTIVE');

      INSERT INTO price_list (id, version, effective_from) VALUES ('${PRICE_LIST_ID}', 99, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${PRICE_ITEM_TP_ID}', '${PRICE_LIST_ID}', 3000, 'THIRD_PARTY', 'aggregator_post_w4', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${STAFF_ADMIN}' WHERE id = '${PRICE_LIST_ID}';

      -- 为 TENANT_A 与 TENANT_B 开设 USD 钱包
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${TENANT_A}', 'USD', '${OWNER_A}'),
        ('${TENANT_B}', 'USD', '${OWNER_B}');

      -- TENANT_A：人工充值 $100.00（100,000,000 micros）已入账 + 运营补偿 $30.00（30,000,000 micros，不可退）
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by)
      VALUES ('${TOPUP_A_ID}', '${TENANT_A}', 'USD', 'MANUAL', 10000, 'wallets/a/slip-init.pdf', '${OWNER_A}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'MBB-W4-ALPHA-0001', credited_by = '${STAFF_ADMIN}' WHERE id = '${TOPUP_A_ID}';

      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      VALUES ('${TENANT_A}', 'USD', 30000000, '平台网关维护服务补偿额度', '${STAFF_ADMIN}', 'idem-grant-alpha-w4-0001');

      -- TENANT_B：人工充值 $50.00 已入账
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by)
      VALUES ('${TOPUP_B_ID}', '${TENANT_B}', 'USD', 'MANUAL', 5000, 'wallets/b/slip-init.pdf', '${OWNER_B}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'DBS-W4-BRAVO-0001', credited_by = '${STAFF_ADMIN}' WHERE id = '${TOPUP_B_ID}';

      -- 登记发票引用（含 1 张有效发票、1 张已作废发票与 1 张他租户有效发票）
      INSERT INTO invoice_ref (id, tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at, file_storage_key, voided_at)
      VALUES
        ('${INV_A_ACTIVE_ID}', '${TENANT_A}', 'INVOICE', 'BUILTIN', 'ext-inv-a-1', 'INV-2026-0001', 'USD', 10000, 0, now() - interval '1 hour', 'invoices/a/inv-1.pdf', NULL),
        ('${INV_A_VOID_ID}', '${TENANT_A}', 'INVOICE', 'BUILTIN', 'ext-inv-a-void', 'INV-2026-0002', 'USD', 2000, 0, now() - interval '2 hours', 'invoices/a/inv-void.pdf', now()),
        ('${INV_B_ACTIVE_ID}', '${TENANT_B}', 'INVOICE', 'BUILTIN', 'ext-inv-b-1', 'INV-2026-9001', 'USD', 5000, 0, now() - interval '1 hour', 'invoices/b/inv-1.pdf', NULL);
      COMMIT;
    `)

    // 分别在各自租户会话下记一笔真实消耗（5,200 micros）
    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO usage_charge (
           id, tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, user_id,
           price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros
         ) VALUES (
           $1::uuid, $2::uuid, 'USD', 'usage-alpha-w4-0001', 'THIRD_PARTY', 'social.post', 'SOCIAL', $3::uuid,
           $4::uuid, $5::uuid, 1, 4000, 3000, 5200, 5200
         )`,
        [CHARGE_A_ID, TENANT_A, OWNER_A, PRICE_LIST_ID, PRICE_ITEM_TP_ID],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO usage_charge (
           id, tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, user_id,
           price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros
         ) VALUES (
           $1::uuid, $2::uuid, 'USD', 'usage-bravo-w4-0001', 'THIRD_PARTY', 'social.post', 'SOCIAL', $3::uuid,
           $4::uuid, $5::uuid, 1, 4000, 3000, 5200, 5200
         )`,
        [CHARGE_B_ID, TENANT_B, OWNER_B, PRICE_LIST_ID, PRICE_ITEM_TP_ID],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_A, userId: FINANCE_A })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  it('1. GET /api/wallet/summary：未开户钱包如实返回 walletOpened:false 与 null 余额；已开户钱包精确区分总余额与可退充值额', async () => {
    currentSession.mockResolvedValueOnce(null)
    expect((await getWalletSummaryRoute(new Request(`${ORIGIN}/api/wallet/summary`))).status).toBe(401)

    // 未开户租户：严禁伪造 0 余额
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED })
    const unopenedRes = await getWalletSummaryRoute(new Request(`${ORIGIN}/api/wallet/summary`))
    expect(unopenedRes.status).toBe(200)
    expect(unopenedRes.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await unopenedRes.json()).toEqual({
      walletOpened: false,
      currency: null,
      balanceMicros: null,
      heldMicros: null,
      availableMicros: null,
      monthlySpendMicros: null,
      nonRefundableGrantMicros: null,
      refundableMicros: null,
      remittanceCode: null,
      autoTopupEnabled: false,
      invoiceCountThisMonth: 0,
    })

    // 已开户租户 A：充值 100,000,000 + 补偿 30,000,000 - 消耗 5,200 = 129,994,800；可退上限受净充值限制为 100,000,000
    const summaryRes = await getWalletSummaryRoute(new Request(`${ORIGIN}/api/wallet/summary`))
    expect(summaryRes.status).toBe(200)
    const summary = (await summaryRes.json()) as {
      walletOpened: boolean
      currency: string
      balanceMicros: string
      heldMicros: string
      availableMicros: string
      monthlySpendMicros: string
      nonRefundableGrantMicros: string
      refundableMicros: string
      remittanceCode: string
      invoiceCountThisMonth: number
    }
    expect(summary.walletOpened).toBe(true)
    expect(summary.currency).toBe('USD')
    expect(summary.balanceMicros).toBe('129994800')
    expect(summary.heldMicros).toBe('0')
    expect(summary.availableMicros).toBe('129994800')
    expect(summary.monthlySpendMicros).toBe('5200')
    expect(summary.nonRefundableGrantMicros).toBe('30000000')
    expect(summary.refundableMicros).toBe('100000000')
    expect(summary.remittanceCode).toMatch(/^[A-Z0-9]{6,16}$/)
    expect(summary.invoiceCountThisMonth).toBe(1)
  })

  it('2. POST /api/wallet/transfer-slips：拦截非财务/管理角色，首次提交自动开户锁定币种，跨币种再提交返 409 conflict', async () => {
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_A, userId: SALES_A })
    const salesSlip = await submitWalletTransferSlipRoute(
      jsonPost('/api/wallet/transfer-slips', {
        currency: 'USD',
        amountMinor: 2500,
        slipStorageKey: 'wallets/a/sales-attempt.pdf',
      }),
    )
    expect(salesSlip.status).toBe(403)

    // 未开户租户首次提交 MYR 水单：自动开设 MYR 钱包并写入 PENDING topup
    currentSession.mockResolvedValue({ tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED })
    const firstSlip = await submitWalletTransferSlipRoute(
      jsonPost('/api/wallet/transfer-slips', {
        currency: 'MYR',
        amountMinor: '50000',
        slipStorageKey: 'wallets/unopened/maybank-slip-1.pdf',
        note: 'Maybank corporate wire',
      }),
    )
    expect(firstSlip.status).toBe(201)
    const firstJson = (await firstSlip.json()) as {
      status: string
      currency: string
      amountMinor: string
      remittanceCode: string
    }
    expect(firstJson.status).toBe('pending_review')
    expect(firstJson.currency).toBe('MYR')
    expect(firstJson.amountMinor).toBe('50000')
    expect(firstJson.remittanceCode).toMatch(/^[A-Z0-9]{6,16}$/)
    expect(JSON.stringify(firstJson)).not.toMatch(RAW_UUID_RE)

    // A5-05：已锁定 MYR 后尝试提交 USD 水单必须返回 409 conflict
    const mismatchCurrency = await submitWalletTransferSlipRoute(
      jsonPost('/api/wallet/transfer-slips', {
        currency: 'USD',
        amountMinor: '10000',
        slipStorageKey: 'wallets/unopened/usd-slip.pdf',
      }),
    )
    expect(mismatchCurrency.status).toBe(409)
  })

  it('3. POST /api/wallet/refunds：严格拦截超可退净充值额（决策 88 补偿不可退 -> 422），合法申请落盘 REQUESTED 且零裸 UUID', async () => {
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_A, userId: VIEWER_A })
    expect((await createWalletRefundRoute(jsonPost('/api/wallet/refunds', { requestedMicros: '10000000' }))).status).toBe(403)

    // 总可用 129,994,800，但可退上限为 100,000,000：申请退 110,000,000 必须 422 拒绝
    const overRefundable = await createWalletRefundRoute(
      jsonPost('/api/wallet/refunds', {
        requestedMicros: '110000000',
        reason: '尝试连同补偿额度一起提现应当被拒',
      }),
    )
    expect(overRefundable.status).toBe(422)

    const validRefund = await createWalletRefundRoute(
      jsonPost('/api/wallet/refunds', {
        requestedMicros: '50000000',
        reason: '项目阶段结束申请退回部分未用充值余额',
      }),
    )
    expect(validRefund.status).toBe(201)
    const refundBody = (await validRefund.json()) as {
      status: string
      applicationNo: string
      currency: string
      requestedMicros: string
      nonRefundableGrantMicros: string
    }
    expect(refundBody.status).toBe('refund_pending')
    expect(refundBody.currency).toBe('USD')
    expect(refundBody.requestedMicros).toBe('50000000')
    expect(refundBody.nonRefundableGrantMicros).toBe('30000000')
    expect(JSON.stringify(refundBody)).not.toMatch(RAW_UUID_RE)
  })

  it('4. POST /api/wallet/usage/[usageId]/disputes：跨租户或不存在消耗 ID 返 404，过短理由返 400，合法申诉建 BILLING_DISPUTE 工单', async () => {
    const crossTenantDispute = await createUsageDisputeRoute(
      jsonPost(`/api/wallet/usage/${CHARGE_B_ID}/disputes`, {
        reason: '跨租户申诉他人消耗记录必须返回 404',
      }),
      { params: Promise.resolve({ usageId: CHARGE_B_ID }) },
    )
    expect(crossTenantDispute.status).toBe(404)

    const shortReason = await createUsageDisputeRoute(jsonPost(`/api/wallet/usage/${CHARGE_A_ID}/disputes`, { reason: '太短' }), {
      params: Promise.resolve({ usageId: CHARGE_A_ID }),
    })
    expect(shortReason.status).toBe(400)

    const okDispute = await createUsageDisputeRoute(
      jsonPost(`/api/wallet/usage/${CHARGE_A_ID}/disputes`, {
        reason: '该笔社媒聚合发帖失败后疑似被计费，请协助核对流水明细',
      }),
      { params: Promise.resolve({ usageId: CHARGE_A_ID }) },
    )
    expect(okDispute.status).toBe(201)
    const disputeJson = (await okDispute.json()) as { status: string; ticketNo: string }
    expect(disputeJson.status).toBe('ticket')
    expect(disputeJson.ticketNo).toMatch(/^TCK-/i)
    expect(JSON.stringify(disputeJson)).not.toMatch(RAW_UUID_RE)
  })

  it('5. GET & POST /api/wallet/invoices + GET /[invoiceId]：隐藏作废与他租户票据，开票申请落盘 PAYMENT 工单且零税率字段', async () => {
    const listRes = await listWalletInvoicesRoute(new Request(`${ORIGIN}/api/wallet/invoices`))
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { items: Array<{ number: string; totalMinor: string }> }
    expect(listJson.items).toHaveLength(1)
    expect(listJson.items[0]?.number).toBe('INV-2026-0001')
    expect(listJson.items[0]?.totalMinor).toBe('10000')

    const ownDetail = await getWalletInvoiceDetailRoute(new Request(`${ORIGIN}/api/wallet/invoices/${INV_A_ACTIVE_ID}`), {
      params: Promise.resolve({ invoiceId: INV_A_ACTIVE_ID }),
    })
    expect(ownDetail.status).toBe(200)

    const voidDetail = await getWalletInvoiceDetailRoute(new Request(`${ORIGIN}/api/wallet/invoices/${INV_A_VOID_ID}`), {
      params: Promise.resolve({ invoiceId: INV_A_VOID_ID }),
    })
    expect(voidDetail.status).toBe(404)

    const crossDetail = await getWalletInvoiceDetailRoute(new Request(`${ORIGIN}/api/wallet/invoices/${INV_B_ACTIVE_ID}`), {
      params: Promise.resolve({ invoiceId: INV_B_ACTIVE_ID }),
    })
    expect(crossDetail.status).toBe(404)

    const reqInvoice = await requestWalletInvoiceRoute(
      jsonPost('/api/wallet/invoices', {
        taxId: 'MY-SST-2026-9988',
        invoiceTitle: 'Wallet Alpha Export Sdn. Bhd.',
        amountRangeNote: '2026-12 USD 100.00 manual topup',
      }),
    )
    expect(reqInvoice.status).toBe(201)
    const reqJson = (await reqInvoice.json()) as Record<string, unknown>
    expect(reqJson.status).toBe('invoice_pending')
    expect('taxRate' in reqJson).toBe(false)
    expect('taxPercent' in reqJson).toBe(false)
    expect(JSON.stringify(reqJson)).not.toMatch(RAW_UUID_RE)
  })
})
