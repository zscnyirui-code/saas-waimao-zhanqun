// 退款与开票页与水单页走真库：打开页面能读到本租户数据，按页面实际发送的请求体提交能落库（#135、#137）。
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as loadUsagePage } from '../src/app/api/merchant/wallet/usage/route'
import { POST as submitDispute } from '../src/app/api/wallet/disputes/route'
import { POST as requestInvoice } from '../src/app/api/wallet/invoices/route'
import { GET as loadDisputePage } from '../src/app/api/wallet/refund-dispute/route'
import { POST as createRefund, GET as loadRefundPage } from '../src/app/api/wallet/refunds/route'
import { GET as getSummary } from '../src/app/api/wallet/summary/route'
import { POST as submitSlip } from '../src/app/api/wallet/transfer-slips/route'
import { normalizeWorkbenchSnapshot } from '../src/app/wallet/refund-invoice-sample/wallet-refund-invoice-model'
import TransferSlipPage from '../src/app/wallet/transfer-slip/page'
import { resolveTransferSlipReceiptFromHttp, resolveWalletSummaryFromHttp } from '../src/app/wallet/transfer-slip/transfer-slip-model'

const { currentSession, getDb } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
}))

vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: async ({ children }: { children: unknown }) => children }))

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
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_A, userId: OWNER_A })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  const load = async () => {
    const res = await loadRefundPage()
    expect(res.status).toBe(200)
    return normalizeWorkbenchSnapshot(await res.json())
  }

  it('每个租户只读到自己的可退额度、用量和票据；只读角色不能提交', async () => {
    const a = await load()
    expect(a.refundQuote?.estimatedNetRefundDisplay).toBe('USD 100.00')
    expect(a.refundQuote?.canSubmitRefund).toBe(true)
    expect(a.usageItems.map((u) => u.apiId)).toEqual([CHARGE_A_ID])
    expect(a.issuedSamples.map((s) => s.apiId)).toEqual([INV_A_ACTIVE_ID])

    currentSession.mockResolvedValue({ tenantId: TENANT_B, userId: OWNER_B })
    const b = await load()
    expect(b.refundQuote?.estimatedNetRefundDisplay).toBe('USD 49.99')
    expect(b.usageItems.map((u) => u.apiId)).toEqual([CHARGE_B_ID])
    expect(b.issuedSamples.map((s) => s.apiId)).toEqual([INV_B_ACTIVE_ID])

    // Spec 00 "钱包、充值与预算": sales and viewer see nothing; admin reads and cannot submit
    for (const userId of [SALES_A, VIEWER_A]) {
      currentSession.mockResolvedValue({ tenantId: TENANT_A, userId })
      const refused = await loadRefundPage()
      expect(refused.status).toBe(403)
      expect(await refused.text()).not.toMatch(/Micros|Minor|USD|balance/i)
    }
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET role = 'ADMIN' WHERE user_id = $1", [SALES_A])
    })
    currentSession.mockResolvedValue({ tenantId: TENANT_A, userId: SALES_A })
    const admin = await load()
    expect(admin.readOnlyRole).toBe(true)
    expect(admin.refundQuote?.canSubmitRefund).toBe(false)
  })

  it('页面发送的开票申请和退款申请都能落库', async () => {
    const invoice = await requestInvoice(
      jsonPost('/api/wallet/invoices', {
        taxId: 'C25845632000',
        invoiceTitle: 'Wallet Alpha Export',
        amountRangeNote: 'December charges',
        contactEmail: 'finance@wallet.example',
      }),
    )
    expect(invoice.status).toBe(201)
    const refund = await createRefund(jsonPost('/api/wallet/refunds', { note: 'Closing the account' }))
    expect(refund.status).toBe(201)

    await fx.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const rows = await fx.admin.query<{ reason: string; requested_micros: string }>(
      `SELECT reason, requested_micros::text AS requested_micros FROM refund_request WHERE tenant_id = '${TENANT_A}'`,
    )
    await fx.admin.exec('COMMIT;')
    expect(rows.rows).toEqual([{ reason: 'Closing the account', requested_micros: '100000000' }])
    const after = await load()
    expect(after.refundQuote?.canSubmitRefund).toBe(false)
  })

  it('水单页读得到本租户余额；按页面请求体登记一次，重复流水号不重复，别的租户不受影响', async () => {
    const summary = async () => {
      const res = await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))
      return resolveWalletSummaryFromHttp(res.status, await res.json())
    }
    expect(await summary()).toMatchObject({ status: 'ready', currency: 'USD', availableMinor: 12999n })

    const submitted = {
      currency: 'USD' as const,
      amountMinorString: '150000',
      amountMinor: 150000n,
      payerAccountName: 'Alpha Trading',
      slipReferenceNo: 'MBB-20261224-01',
      normalizedSlipRef: 'MBB-20261224-01',
      fileName: 'slip.pdf',
    }
    const send = () =>
      submitSlip(
        jsonPost('/api/wallet/transfer-slips', {
          amountMinor: submitted.amountMinorString,
          currency: submitted.currency,
          payerAccountName: submitted.payerAccountName,
          slipReferenceNo: submitted.slipReferenceNo,
          fileName: submitted.fileName,
          fileMimeType: 'application/pdf',
          fileSizeBytes: 100,
          voucherCode: '',
        }),
      )
    const first = await send()
    expect(first.status).toBe(201)
    const firstOutcome = resolveTransferSlipReceiptFromHttp(first.status, await first.json(), submitted as never)
    const again = await send()
    const outcome = resolveTransferSlipReceiptFromHttp(again.status, await again.json(), submitted as never)
    expect(outcome).toMatchObject({
      ok: true,
      receipt: { state: 'duplicate', originalRecordRef: firstOutcome.ok && firstOutcome.receipt.state === 'pending' ? firstOutcome.receipt.receiptRef : '' },
    })

    currentSession.mockResolvedValue({ tenantId: TENANT_B, userId: OWNER_B })
    expect(await summary()).toMatchObject({ availableMinor: 4999n })
    expect((await send()).status).toBe(201)

    await fx.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const rows = await fx.admin.query<{ tenant_id: string; slip_storage_key: string | null }>(
      `SELECT tenant_id, slip_storage_key FROM topup WHERE note LIKE 'MBB-20261224-01%' ORDER BY tenant_id`,
    )
    await fx.admin.exec('COMMIT;')
    expect(rows.rows).toEqual([
      { tenant_id: TENANT_A, slip_storage_key: null },
      { tenant_id: TENANT_B, slip_storage_key: null },
    ])
  })

  it('争议页放行的 8 个字说明能提交，工单只记在本租户', async () => {
    const res = await submitDispute(
      jsonPost('/api/wallet/disputes', {
        chargeRef: 'USG-TEST0001',
        amountMinor: '1',
        currency: 'USD',
        category: 'DUPLICATE_CHARGE',
        detail: 'billed 2x',
      }),
    )
    expect(res.status).toBe(201)
    await fx.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const rows = await fx.admin.query<{ tenant_id: string }>(`SELECT tenant_id FROM ticket WHERE context->>'chargeRef' = 'USG-TEST0001'`)
    await fx.admin.exec('COMMIT;')
    expect(rows.rows).toEqual([{ tenant_id: TENANT_A }])
  })

  it('水单页刷新后仍列出本租户已登记的水单，别的租户看不到', async () => {
    vi.stubEnv('DATABASE_URL', 'pglite://test') // 只用于“已配库”判断，连接走上面的 getDb 替身
    const html = async () => renderToStaticMarkup((await TransferSlipPage()) as ReactElement)
    expect(await html()).toContain('MBB-20261224-01')

    currentSession.mockResolvedValue({ tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED })
    expect(await html()).not.toContain('MBB-20261224-01')
  })

  it('退款争议页提报过争议的扣费，重新读取后显示争议中', async () => {
    const statuses = async () => ((await (await loadDisputePage()).json()) as { usageCharges: { id: string; status: string }[] }).usageCharges
    const [charge] = await statuses()
    expect(charge?.status).toBe('SETTLED')

    const res = await submitDispute(
      jsonPost('/api/wallet/disputes', {
        chargeRef: charge?.id,
        amountMinor: '1',
        currency: 'USD',
        category: 'DUPLICATE_CHARGE',
        detail: 'billed twice',
      }),
    )
    expect(res.status).toBe(201)
    expect((await statuses())[0]?.status).toBe('DISPUTED')

    currentSession.mockResolvedValue({ tenantId: TENANT_B, userId: OWNER_B })
    expect((await statuses()).map((c) => c.status)).toEqual(['SETTLED'])
  })

  it('争议结案后商户看到结果和回复；扣费被冲正后显示已退回且流水里有等额一笔；别的租户不变', async () => {
    type Charge = { status: string; staffReply: string | null }
    const charge = async () => ((await (await loadDisputePage()).json()) as { usageCharges: Charge[] }).usageCharges[0]
    const elsewhere = async () => [
      ((await (await loadRefundPage()).json()) as { usageItems: { status: string }[] }).usageItems[0]?.status,
      ((await (await loadUsagePage(new Request(`${ORIGIN}/api/merchant/wallet/usage`))).json()) as { items: { status: string }[] }).items[0]?.status,
    ]
    const asPlatform = (sql: string) => fx.admin.exec(`BEGIN; SET LOCAL ROLE app_platform; ${sql}; COMMIT;`)

    await asPlatform(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
      SELECT tenant_id, id, 'STAFF', '${STAFF_ADMIN}', 'The task completed, the charge stands.' FROM ticket WHERE context->>'usageChargeId' = '${CHARGE_A_ID}';
      UPDATE ticket SET status = 'RESOLVED' WHERE context->>'usageChargeId' = '${CHARGE_A_ID}'`)
    expect(await charge()).toMatchObject({ status: 'DECLINED', staffReply: 'The task completed, the charge stands.' })
    expect(await elsewhere()).toEqual(['declined', 'DECLINED'])

    await asPlatform(`INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
      SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, 'Refunded after review', '${STAFF_ADMIN}', 'idem-reversal-w4-0001'
        FROM wallet_ledger WHERE tenant_id = '${TENANT_A}' AND usage_charge_id = '${CHARGE_A_ID}'`)
    expect((await charge())?.status).toBe('REFUNDED')
    expect(await elsewhere()).toEqual(['refunded', 'ADJUSTED'])

    currentSession.mockResolvedValue({ tenantId: TENANT_B, userId: OWNER_B })
    expect(await charge()).toMatchObject({ status: 'SETTLED', staffReply: null })
  })
})
