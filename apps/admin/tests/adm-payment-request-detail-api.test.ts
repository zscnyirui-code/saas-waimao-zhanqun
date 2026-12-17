// ADM-PAYMENT-REQUEST-DETAIL-API：收款单详情、水单核销、退款与争议四态真实 PGlite（全量迁移 + DB_ENTRY=admin）集成验收测试。
// 覆盖：
//   1) 未登录 401（零 DB 查询）、无权角色 403 与跨租户 RLS 404 完全隔离；
//   2) 收款单详情 GET 只读无副作用（xmin 不变）、>53 位超大整数（BigInt）无损读回、与 UI-DK-04b 领域模型无缝对齐、既有 status/route.ts 100% 兼容；
//   3) B-007 / B-008 未配置外部网关凭据时诚实返回 null 与 UNCONNECTED_* 标识，绝不伪造外部结账链接、PSP 退款回执或催付已发送状态；
//   4) 水单代传（R-005 上传不推状态）、驳回必填原因、财务/所有者分步及全额核销推动 BANK_TRANSFER / PAYMENT_LINK 至 SUCCEEDED、PSP 禁人工核销；
//   5) 退款 L0 门禁（OWNER/FINANCE + 6 位 Step-Up TOTP 及 auth_factor RFC 6238 真实验签）、无损 BigInt 可退上限拦截、失败退款释放额度与全额退完 REFUNDED 读回（对齐 UI-DK-05）；
//   6) 争议四态（OPEN → SUBMITTED → WON / LOST）：证据清单更新与截止期门禁、禁止商户自判胜败诉、平台回调写入 WON/LOST 后四态完整读回；
//   7) 待付收款单 Step-Up 作废（cancel → EXPIRED）与同里程碑延期重签（PATCH → 旧单 EXPIRED + 新单 PENDING）。
import { createHmac, randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getBankSlipSingularRoute, POST as postBankSlipSingularRoute } from '../src/app/api/payment-requests/[requestId]/bank-slip/route'
import { PATCH as reviewBankSlipByIdRoute } from '../src/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { GET as listBankSlipsRoute, PATCH as patchBankSlipRoute, POST as postBankSlipRoute } from '../src/app/api/payment-requests/[requestId]/bank-slips/route'
import { POST as cancelPaymentRequestRoute } from '../src/app/api/payment-requests/[requestId]/cancel/route'
import { GET as getDisputeSingularRoute } from '../src/app/api/payment-requests/[requestId]/dispute/route'
import { GET as getDisputeByIdRoute, PATCH as patchDisputeByIdRoute } from '../src/app/api/payment-requests/[requestId]/disputes/[disputeId]/route'
import { GET as listDisputesRoute, PATCH as patchDisputesRoute } from '../src/app/api/payment-requests/[requestId]/disputes/route'
import { POST as markOfflineRoute } from '../src/app/api/payment-requests/[requestId]/mark-offline/route'
import { GET as getRefundSingularRoute } from '../src/app/api/payment-requests/[requestId]/refund/route'
import { POST as createRefundRoute, GET as listRefundsRoute } from '../src/app/api/payment-requests/[requestId]/refunds/route'
import { POST as remindPaymentRequestRoute } from '../src/app/api/payment-requests/[requestId]/remind/route'
import { GET as getPaymentRequestDetailRoute, PATCH as patchPaymentRequestRoute } from '../src/app/api/payment-requests/[requestId]/route'
import { POST as sharePaymentRequestRoute } from '../src/app/api/payment-requests/[requestId]/share/route'
import { GET as getPaymentRequestStatusRoute } from '../src/app/api/payment-requests/[requestId]/status/route'
import { normalizePaymentRequestDetailSnapshot } from '../src/app/quotes/payments/[requestId]/payment-request-detail-model'
import { normalizeRefundRecord } from '../src/app/quotes/reconciliation/reconciliation-model'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

const ORIGIN = 'https://admin.example.test'

const TENANT_A = '2a000000-0000-4000-8000-000000000001'
const TENANT_B = '2b000000-0000-4000-8000-000000000002'
const TENANT_NO_PSP = '2c000000-0000-4000-8000-000000000003'

const OWNER_A = '2a000000-0000-4000-8000-000000000011'
const FINANCE_A = '2a000000-0000-4000-8000-000000000012'
const SALES_A = '2a000000-0000-4000-8000-000000000013'
const VIEWER_A = '2a000000-0000-4000-8000-000000000014'
const EDITOR_A = '2a000000-0000-4000-8000-000000000015'

const OWNER_B = '2b000000-0000-4000-8000-000000000011'
const OWNER_NO_PSP = '2c000000-0000-4000-8000-000000000011'

const PSP_CONN_A = '2a000000-0000-4000-8000-000000000021'
const PAYOUT_ACC_A = '2a000000-0000-4000-8000-000000000022'
const PAY_LINK_A = '2a000000-0000-4000-8000-000000000023'
const PAY_LINK_B = '2b000000-0000-4000-8000-000000000023'
const PAY_LINK_NO_PSP = '2c000000-0000-4000-8000-000000000023'

const INQUIRY_A = '2a000000-0000-4000-8000-000000000031'
const QUOTE_A_MAIN = '2a000000-0000-4000-8000-000000000041'
const QUOTE_A_BIG = '2a000000-0000-4000-8000-000000000042'
const QUOTE_A_DISPUTE = '2a000000-0000-4000-8000-000000000043'
const QUOTE_B = '2b000000-0000-4000-8000-000000000041'
const QUOTE_NO_PSP = '2c000000-0000-4000-8000-000000000041'

const PLAN_A_MAIN = '2a000000-0000-4000-8000-000000000051'
const PLAN_A_BIG = '2a000000-0000-4000-8000-000000000052'
const PLAN_A_DISPUTE = '2a000000-0000-4000-8000-000000000053'
const PLAN_B = '2b000000-0000-4000-8000-000000000051'
const PLAN_NO_PSP = '2c000000-0000-4000-8000-000000000051'

const PR_A_PSP_SUCCEEDED = '2a000000-0000-4000-8000-000000000061'
const PR_A_BANK_PENDING = '2a000000-0000-4000-8000-000000000062'
const PR_A_LINK_PENDING = '2a000000-0000-4000-8000-000000000063'
const PR_A_BIG_PENDING = '2a000000-0000-4000-8000-000000000064'
const PR_A_PSP_DISPUTE_1 = '2a000000-0000-4000-8000-000000000065'
const PR_A_PSP_DISPUTE_2 = '2a000000-0000-4000-8000-000000000066'
const PR_A_PSP_EXPIRED_DUE = '2a000000-0000-4000-8000-000000000067'
const PR_B_ONLY = '2b000000-0000-4000-8000-000000000061'
const PR_NO_PSP_LINK = '2c000000-0000-4000-8000-000000000061'

const HUGE_MINOR = '9007199254740993'
const FINANCE_TOTP_SECRET_HEX = '3132333435363738393031323334353637383930'

function generateCurrentTotp(secretHex: string): string {
  const secretBytes = Buffer.from(secretHex, 'hex')
  const counter = BigInt(Math.floor(Date.now() / 30_000))
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(counter, 0)
  const digest = createHmac('sha1', secretBytes).update(buf).digest()
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

function getReq(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

function jsonReq(pathname: string, method: 'POST' | 'PATCH', body: unknown, extraHeaders?: Readonly<Record<string, string>>): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      ...(extraHeaders ?? {}),
    },
    body: JSON.stringify(body),
  })
}

describe('ADM-PAYMENT-REQUEST-DETAIL-API · 收款单详情、水单核销、退款与争议四态真实 PG 集成测试', () => {
  let fixture: TestDb
  let db: Db

  function loginAs(tenantId: string, userId: string): void {
    sessionRef.current = { tenantId, userId }
  }

  beforeAll(async () => {
    delete process.env.AIRWALLEX_CLIENT_ID
    delete process.env.AIRWALLEX_API_KEY
    delete process.env.HYPERSWITCH_API_KEY
    delete process.env.HYPERSWITCH_BASE_URL
    delete process.env.RESEND_API_KEY
    delete process.env.SMTP_HOST
    delete process.env.POSTMARK_SERVER_TOKEN

    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')

    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'pay-detail-a', 'Alpha Lighting Co., Ltd.', '阿尔法照明', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'pay-detail-b', 'Bravo Appliance Sdn Bhd', '布拉沃电器', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_NO_PSP}', 'pay-detail-nopsp', 'Charlie Offline Craft Ltd.', '查理线下工贸', 'VN', 'lighting', '1.0', 'ONBOARDING');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_A}', 'owner@alpha-pay.invalid', 'Alpha Owner'),
        ('${FINANCE_A}', 'finance@alpha-pay.invalid', 'Alpha Finance'),
        ('${SALES_A}', 'sales@alpha-pay.invalid', 'Alpha Sales'),
        ('${VIEWER_A}', 'viewer@alpha-pay.invalid', 'Alpha Viewer'),
        ('${EDITOR_A}', 'editor@alpha-pay.invalid', 'Alpha Editor'),
        ('${OWNER_B}', 'owner@bravo-pay.invalid', 'Bravo Owner'),
        ('${OWNER_NO_PSP}', 'owner@charlie-pay.invalid', 'Charlie Owner');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'),
        ('${TENANT_A}', '${FINANCE_A}', 'FINANCE', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_A}', 'SALES', 'ACTIVE'),
        ('${TENANT_A}', '${VIEWER_A}', 'VIEWER', 'ACTIVE'),
        ('${TENANT_A}', '${EDITOR_A}', 'EDITOR', 'ACTIVE'),
        ('${TENANT_B}', '${OWNER_B}', 'OWNER', 'ACTIVE'),
        ('${TENANT_NO_PSP}', '${OWNER_NO_PSP}', 'OWNER', 'ACTIVE');

      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe');
      RESET ROLE;

      -- 为 FINANCE_A 绑定已验证的真实 RFC 6238 TOTP 因子
      SET ROLE app_auth;
      SET app.user_id = '${FINANCE_A}';
      INSERT INTO auth_factor (user_id, kind, secret_enc, verified_at)
        VALUES ('${FINANCE_A}', 'TOTP', decode('${FINANCE_TOTP_SECRET_HEX}', 'hex'), now());
      RESET ROLE;
      RESET app.user_id;

      -- Tenant B 单据（用于跨租户隔离核验）
      SET ROLE app_user;
      SET app.tenant_id = '${TENANT_B}';
      SET app.user_id = '${OWNER_B}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAY_LINK_B}', '${TENANT_B}', 'URL', 'Bravo Link', 'https://buy.stripe.com/bravo-1', '${OWNER_B}');
      INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('${QUOTE_B}', '${TENANT_B}', 'PROFORMA', 'USD');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${TENANT_B}', '${QUOTE_B}', 'Bravo Fan', 1, 50000, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${OWNER_B}', valid_until = now() + interval '14 days',
        public_token_hash = sha256(convert_to('tok-bravo-quote-000000001', 'UTF8')) WHERE id = '${QUOTE_B}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_B}', '${QUOTE_B}', '{"seller":"Bravo"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_B}', '${TENANT_B}', '${QUOTE_B}', 'USD', 50000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Bravo Deposit","amount_minor":50000}]', '${OWNER_B}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${PR_B_ONLY}', '${TENANT_B}', '${PLAN_B}', '${QUOTE_B}', 1, 'DEPOSIT', 'Bravo Deposit', 'PAYMENT_LINK', '${PAY_LINK_B}', 'USD', 50000, now() + interval '7 days', 'idem-bravo-only-000001', '${OWNER_B}');

      -- Tenant NO_PSP 单据（用于验证 B-007 无在线 PSP 连接时的诚实状态）
      SET app.tenant_id = '${TENANT_NO_PSP}';
      SET app.user_id = '${OWNER_NO_PSP}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAY_LINK_NO_PSP}', '${TENANT_NO_PSP}', 'URL', 'Charlie Link', 'https://buy.stripe.com/charlie-1', '${OWNER_NO_PSP}');
      INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('${QUOTE_NO_PSP}', '${TENANT_NO_PSP}', 'QUOTE', 'USD');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${TENANT_NO_PSP}', '${QUOTE_NO_PSP}', 'Charlie Lamp', 1, 25000, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${OWNER_NO_PSP}', valid_until = now() + interval '14 days',
        public_token_hash = sha256(convert_to('tok-charlie-quote-0000001', 'UTF8')) WHERE id = '${QUOTE_NO_PSP}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_NO_PSP}', '${QUOTE_NO_PSP}', '{"seller":"Charlie"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_NO_PSP}', '${TENANT_NO_PSP}', '${QUOTE_NO_PSP}', 'USD', 25000,
          '[{"seq":1,"kind":"SAMPLE_FEE","label":"Charlie Sample","amount_minor":25000}]', '${OWNER_NO_PSP}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${PR_NO_PSP_LINK}', '${TENANT_NO_PSP}', '${PLAN_NO_PSP}', '${QUOTE_NO_PSP}', 1, 'SAMPLE_FEE', 'Charlie Sample', 'PAYMENT_LINK', '${PAY_LINK_NO_PSP}', 'USD', 25000, now() + interval '7 days', 'idem-charlie-nopsp-0001', '${OWNER_NO_PSP}');

      -- Tenant A：PSP 沙盒连接、已激活收款银行账户、付款链接、询盘与三份已发出报价单
      SET app.tenant_id = '${TENANT_A}';
      SET app.user_id = '${OWNER_A}';
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${PSP_CONN_A}', '${TENANT_A}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${OWNER_A}');
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT_ACC_A}', '${TENANT_A}', 'Alpha Lighting Co., Ltd.', 'HSBC Vietnam', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('alpha-bank-1'::bytea), '${OWNER_A}', now(), now());
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAY_LINK_A}', '${TENANT_A}', 'URL', 'Alpha Stripe Link', 'https://buy.stripe.com/alpha-link-1', '${OWNER_A}');

      RESET ROLE;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour', activated_at = now() - interval '1 hour', activated_by = '${OWNER_A}'
        WHERE id = '${PAYOUT_ACC_A}';
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES
        ('${TENANT_A}', '${PSP_CONN_A}', 'PAYMENTS', 'ACTIVE'),
        ('${TENANT_A}', '${PSP_CONN_A}', 'METHOD:CARD', 'ACTIVE');
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
        VALUES ('${INQUIRY_A}', '${TENANT_A}', 'EMAIL', 'Nordic Lumen Buyer', 'procurement@nordiclumen.example', 'DE', 'Need 500 industrial LED panels', 'idem-alpha-inquiry-0001');
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

      SET ROLE app_user;
      SET app.tenant_id = '${TENANT_A}';
      SET app.user_id = '${OWNER_A}';

      -- Quote 1: 主报价单（总额 250000 = 100000 PSP 定金 + 100000 银行转账尾款 + 50000 付款链接模具费）
      INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id, payout_account_id)
        VALUES ('${QUOTE_A_MAIN}', '${TENANT_A}', 'PROFORMA', 'USD', '${INQUIRY_A}', '${PAYOUT_ACC_A}');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${TENANT_A}', '${QUOTE_A_MAIN}', 'Industrial High-Bay LED', 250, 1000, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${OWNER_A}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('tok-alpha-main-quote-0001', 'UTF8')) WHERE id = '${QUOTE_A_MAIN}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_A}', '${QUOTE_A_MAIN}', '{"seller":"Alpha Lighting"}');

      -- Quote 2: >53 位超大整数精度报价单（9007199254740993）
      INSERT INTO quote (id, tenant_id, kind, currency)
        VALUES ('${QUOTE_A_BIG}', '${TENANT_A}', 'PROFORMA', 'JPY');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${TENANT_A}', '${QUOTE_A_BIG}', 'Mega Turnkey Grid Lighting', 1, ${HUGE_MINOR}, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${OWNER_A}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('tok-alpha-huge-quote-0002', 'UTF8')) WHERE id = '${QUOTE_A_BIG}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_A}', '${QUOTE_A_BIG}', '{"seller":"Alpha Lighting"}');

      -- Quote 3: 争议四态专用报价单（总额 180000 = 60000 + 60000 + 60000）
      INSERT INTO quote (id, tenant_id, kind, currency)
        VALUES ('${QUOTE_A_DISPUTE}', '${TENANT_A}', 'PROFORMA', 'USD');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${TENANT_A}', '${QUOTE_A_DISPUTE}', 'Outdoor Floodlight Batch', 180, 1000, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${OWNER_A}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('tok-alpha-disp-quote-0003', 'UTF8')) WHERE id = '${QUOTE_A_DISPUTE}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_A}', '${QUOTE_A_DISPUTE}', '{"seller":"Alpha Lighting"}');

      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;

      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by) VALUES
        ('${PLAN_A_MAIN}', '${TENANT_A}', '${QUOTE_A_MAIN}', 'USD', 250000,
          '[{"seq":1,"kind":"DEPOSIT","label":"40% Production Deposit","amount_minor":100000},
            {"seq":2,"kind":"BALANCE","label":"40% Wire Balance","amount_minor":100000},
            {"seq":3,"kind":"CUSTOM","label":"20% Tooling Link","amount_minor":50000}]', '${OWNER_A}'),
        ('${PLAN_A_BIG}', '${TENANT_A}', '${QUOTE_A_BIG}', 'JPY', ${HUGE_MINOR},
          '[{"seq":1,"kind":"BALANCE","label":"Full Settlement","amount_minor":${HUGE_MINOR}}]', '${OWNER_A}'),
        ('${PLAN_A_DISPUTE}', '${TENANT_A}', '${QUOTE_A_DISPUTE}', 'USD', 180000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Batch 1","amount_minor":60000},
            {"seq":2,"kind":"BALANCE","label":"Batch 2","amount_minor":60000},
            {"seq":3,"kind":"CUSTOM","label":"Batch 3","amount_minor":60000}]', '${OWNER_A}');

      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider, currency, amount_minor, expires_at, idempotency_key, note, created_by) VALUES
        ('${PR_A_PSP_SUCCEEDED}', '${TENANT_A}', '${PLAN_A_MAIN}', '${QUOTE_A_MAIN}', 1, 'DEPOSIT', 'x', 'PSP', '${PSP_CONN_A}', 'AIRWALLEX', 'USD', 1, now() + interval '10 days', 'idem-alpha-pr-psp-00001', 'PSP sandbox deposit', '${OWNER_A}'),
        ('${PR_A_PSP_DISPUTE_1}', '${TENANT_A}', '${PLAN_A_DISPUTE}', '${QUOTE_A_DISPUTE}', 1, 'DEPOSIT', 'x', 'PSP', '${PSP_CONN_A}', 'AIRWALLEX', 'USD', 1, now() + interval '10 days', 'idem-alpha-pr-dsp-00001', NULL, '${OWNER_A}'),
        ('${PR_A_PSP_DISPUTE_2}', '${TENANT_A}', '${PLAN_A_DISPUTE}', '${QUOTE_A_DISPUTE}', 2, 'BALANCE', 'x', 'PSP', '${PSP_CONN_A}', 'AIRWALLEX', 'USD', 1, now() + interval '10 days', 'idem-alpha-pr-dsp-00002', NULL, '${OWNER_A}'),
        ('${PR_A_PSP_EXPIRED_DUE}', '${TENANT_A}', '${PLAN_A_DISPUTE}', '${QUOTE_A_DISPUTE}', 3, 'CUSTOM', 'x', 'PSP', '${PSP_CONN_A}', 'AIRWALLEX', 'USD', 1, now() + interval '10 days', 'idem-alpha-pr-dsp-00003', NULL, '${OWNER_A}');

      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, note, created_by) VALUES
        ('${PR_A_BANK_PENDING}', '${TENANT_A}', '${PLAN_A_MAIN}', '${QUOTE_A_MAIN}', 2, 'BALANCE', 'x', 'BANK_TRANSFER', '${PAYOUT_ACC_A}', 'ALPHA-WIRE-0002', 'USD', 1, now() + interval '14 days', 'idem-alpha-pr-wire-0002', 'Wire transfer to HSBC', '${OWNER_A}');

      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, note, created_by) VALUES
        ('${PR_A_LINK_PENDING}', '${TENANT_A}', '${PLAN_A_MAIN}', '${QUOTE_A_MAIN}', 3, 'CUSTOM', 'x', 'PAYMENT_LINK', '${PAY_LINK_A}', 'USD', 1, now() + interval '14 days', 'idem-alpha-pr-link-0003', NULL, '${OWNER_A}'),
        ('${PR_A_BIG_PENDING}', '${TENANT_A}', '${PLAN_A_BIG}', '${QUOTE_A_BIG}', 1, 'BALANCE', 'x', 'PAYMENT_LINK', '${PAY_LINK_A}', 'JPY', 1, now() + interval '14 days', 'idem-alpha-pr-huge-9007', 'High precision settlement', '${OWNER_A}');

      -- 平台回调：推进四笔 PSP 收款请求至 SUCCEEDED，并写入对应 payment_event 与 ledger_entry
      RESET ROLE;
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'SUCCEEDED'
        WHERE id IN ('${PR_A_PSP_SUCCEEDED}', '${PR_A_PSP_DISPUTE_1}', '${PR_A_PSP_DISPUTE_2}', '${PR_A_PSP_EXPIRED_DUE}');
      INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, amount_minor, currency, provider_status, occurred_at)
        VALUES ('${TENANT_A}', '${PSP_CONN_A}', 'AIRWALLEX', 'evt_aw_dep_succ_1', 'WEBHOOK', 'payment_intent.succeeded', 'PAYMENT_SUCCEEDED', '${PR_A_PSP_SUCCEEDED}', 100000, 'USD', 'SUCCEEDED', now() - interval '1 hour');
      INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, currency, gross_minor, fee_minor, source, occurred_at)
        VALUES ('${TENANT_A}', '${PSP_CONN_A}', 'AIRWALLEX', 'CHARGE', 'PENDING', 'txn_aw_dep_succ_1', '${PR_A_PSP_SUCCEEDED}', 'USD', 100000, 2900, 'WEBHOOK', now() - interval '1 hour');
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    sessionRef.current = null
    getDbMock.mockReset().mockResolvedValue(db)
  })

  it('① 认证、角色权限与跨租户隔离：未登录 401 零 DB 调用、VIEWER/EDITOR 403、跨租户读写一律 404 且原租户数据零篡改', async () => {
    // 1) 未登录：401 且不触发 getDb()
    const unauthRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(unauthRes.status).toBe(401)
    expect(unauthRes.headers.get('cache-control')).toContain('no-store')
    expect(getDbMock).not.toHaveBeenCalled()

    // 2) VIEWER 与 EDITOR 无 payment_request.create 读权限 -> 403
    for (const uid of [VIEWER_A, EDITOR_A]) {
      loginAs(TENANT_A, uid)
      const forbiddenRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}`), {
        params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
      })
      expect(forbiddenRes.status).toBe(403)
    }

    // 3) 非 UUID 参数 -> 404 不触发 500
    loginAs(TENANT_A, OWNER_A)
    const invalidIdRes = await getPaymentRequestDetailRoute(getReq('/api/payment-requests/not-a-uuid'), {
      params: Promise.resolve({ requestId: 'not-a-uuid' }),
    })
    expect(invalidIdRes.status).toBe(404)

    // 4) 跨租户隔离：Tenant B 的 OWNER 访问 Tenant A 的收款单详情、水单、退款、争议与作废接口全部返回 404（与不存在的 UUID 响应完全一致）
    loginAs(TENANT_B, OWNER_B)
    const absentUuid = randomUUID()
    const absentDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${absentUuid}`), {
      params: Promise.resolve({ requestId: absentUuid }),
    })
    const crossDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(crossDetailRes.status).toBe(404)
    expect(await crossDetailRes.json()).toEqual(await absentDetailRes.json())

    const crossSlipsRes = await listBankSlipsRoute(getReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips`), {
      params: Promise.resolve({ requestId: PR_A_BANK_PENDING }),
    })
    expect(crossSlipsRes.status).toBe(404)

    const crossMarkOfflineRes = await markOfflineRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/mark-offline`, 'POST', {
        bankReference: 'SWIFT-CROSS-999',
        receivedAmountMinor: '100000',
        note: 'Attempt cross-tenant reconcile',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(crossMarkOfflineRes.status).toBe(404)

    const crossRefundRes = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '1000', reason: 'ORDER_CANCELLED' },
        { 'X-Step-Up-Code': '123456' },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(crossRefundRes.status).toBe(404)

    const crossDisputesRes = await listDisputesRoute(getReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes`), {
      params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1 }),
    })
    expect(crossDisputesRes.status).toBe(404)

    const crossCancelRes = await cancelPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/cancel`, 'POST', { reason: 'Cross tenant cancel attempt' }, { 'X-Step-Up-Code': '123456' }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(crossCancelRes.status).toBe(404)
  })

  it('② 收款单详情只读契约、>53 位超大整数无损读回、诚实返回未接入 B-007/B-008 字段，并与 UI-DK-04b 及既有 status/route.ts 完全对齐', async () => {
    // 1) 无在线 PSP 连接租户（TENANT_NO_PSP）：诚实返回 b007Connected=false、原因说明及 B-008 未连接
    loginAs(TENANT_NO_PSP, OWNER_NO_PSP)
    const noPspRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_NO_PSP_LINK}`), {
      params: Promise.resolve({ requestId: PR_NO_PSP_LINK }),
    })
    expect(noPspRes.status).toBe(200)
    const noPspBody = await noPspRes.json()
    expect(noPspBody.b007Connected).toBe(false)
    expect(typeof noPspBody.b007RestrictionReason).toBe('string')
    expect(noPspBody.b008Connected).toBe(false)
    expect(noPspBody.pspGatewayConnected).toBe(false)
    expect(noPspBody.paymentRequest.linkAttributes.checkoutUrl).toBe('https://buy.stripe.com/charlie-1')
    expect(noPspBody.paymentRequest.linkAttributes.domain).toBe('buy.stripe.com')

    // 2) >53 位超大金额（9007199254740993）无损字符串读回 + UI-DK-04b 领域模型 BigInt 零精度丢失
    loginAs(TENANT_A, SALES_A)
    const hugeRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_BIG_PENDING}`), {
      params: Promise.resolve({ requestId: PR_A_BIG_PENDING }),
    })
    expect(hugeRes.status).toBe(200)
    const hugeBody = await hugeRes.json()
    expect(hugeBody.viewerRole).toBe('SALES')
    expect(hugeBody.paymentRequest.amountMinor).toBe(HUGE_MINOR)
    expect(hugeBody.paymentRequest.remainingMinor).toBe(HUGE_MINOR)
    expect(hugeBody.paymentRequest.paidMinor).toBe('0')

    const normalizedForUi = normalizePaymentRequestDetailSnapshot(hugeBody, PR_A_BIG_PENDING)
    expect(normalizedForUi.detailEndpointConnected).toBe(true)
    expect(normalizedForUi.viewerRole).toBe('SALES')
    expect(normalizedForUi.paymentRequest?.amountMinor).toBe(BigInt(HUGE_MINOR))
    expect(normalizedForUi.paymentRequest?.remainingMinor).toBe(BigInt(HUGE_MINOR))

    // 3) PSP 沙盒单据未配置外部网关凭据（B-007）与外发邮件凭据（B-008）：诚实返回 null 与 UNCONNECTED_*，且重读 xmin 零变更
    loginAs(TENANT_A, OWNER_A)
    const xminBefore = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query<{ xmin: string }>(`SELECT xmin::text AS xmin FROM payment_request WHERE id = $1::uuid`, [PR_A_PSP_SUCCEEDED])
      return r.rows[0]?.xmin
    })

    const pspDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(pspDetailRes.status).toBe(200)
    const pspDetail = await pspDetailRes.json()
    expect(pspDetail.b007Connected).toBe(true)
    expect(pspDetail.b008Connected).toBe(false)
    expect(pspDetail.pspGatewayConnected).toBe(false)
    expect(pspDetail.paymentRequest).toMatchObject({
      id: PR_A_PSP_SUCCEEDED,
      buyerName: 'Nordic Lumen Buyer',
      buyerEmail: 'procurement@nordiclumen.example',
      method: 'PSP',
      provider: 'AIRWALLEX',
      providerPaymentId: null,
      status: 'SUCCEEDED',
      currency: 'USD',
      amountMinor: '100000',
      paidMinor: '100000',
      remainingMinor: '0',
      livemode: false,
      settlementEnvironment: 'PSP_SANDBOX',
    })
    expect(pspDetail.paymentRequest.linkAttributes.checkoutUrl).toBeNull()
    expect(pspDetail.unconnectedFields).toEqual({
      pspHostedCheckoutUrl: 'UNCONNECTED_B007',
      pspProviderPaymentId: 'UNCONNECTED_B007',
      pspRefundGatewayDispatch: 'UNCONNECTED_B007',
      pspDisputeGatewaySync: 'UNCONNECTED_B007',
      outboundReminderEmail: 'UNCONNECTED_B008',
      bankStatementAutoFeed: 'UNCONNECTED_B007',
    })
    expect(pspDetail.ledgerEntries).toHaveLength(1)
    expect(pspDetail.ledgerEntries[0]).toMatchObject({
      entryType: 'CHARGE',
      grossMinor: '100000',
      feeMinor: '2900',
      netMinor: '97100',
    })
    expect(pspDetail.events.length).toBeGreaterThanOrEqual(1)

    const xminAfter = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query<{ xmin: string }>(`SELECT xmin::text AS xmin FROM payment_request WHERE id = $1::uuid`, [PR_A_PSP_SUCCEEDED])
      return r.rows[0]?.xmin
    })
    expect(xminAfter).toBe(xminBefore)

    // 4) B-008 未配置时调用催付提醒 /remind 诚实返回 503 B008_EMAIL_UNCONNECTED，绝不伪造已发送
    const remindRes = await remindPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/remind`, 'POST', { note: 'Gentle payment reminder' }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(remindRes.status).toBe(503)
    expect(await remindRes.json()).toMatchObject({
      code: 'external_unavailable',
      b008Connected: false,
      reason: 'B008_EMAIL_UNCONNECTED',
    })

    // 5) 分享接口 /share 诚实返回 checkoutUrl=null（未伪造外部托管页）并写入审计回执
    const shareRes = await sharePaymentRequestRoute(jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/share`, 'POST', { channel: 'portal' }), {
      params: Promise.resolve({ requestId: PR_A_BANK_PENDING }),
    })
    expect(shareRes.status).toBe(200)
    const shareBody = await shareRes.json()
    expect(shareBody.externalCheckoutConnected).toBe(false)
    expect(shareBody.checkoutUrl).toBeNull()

    // 6) 既有 GET /api/payment-requests/[requestId]/status 100% 兼容
    const legacyStatusRes = await getPaymentRequestStatusRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}/status`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(legacyStatusRes.status).toBe(200)
    expect((await legacyStatusRes.json()).paymentRequest).toMatchObject({
      id: PR_A_PSP_SUCCEEDED,
      status: 'SUCCEEDED',
      amountMinor: '100000',
      livemode: false,
    })
  })

  it('③ 水单上传、驳回与分步/全额核销闭环（bank-slips & mark-offline）：R-005 上传不推状态、SALES 禁核销、PSP 禁人工水单、财务核销直达 SUCCEEDED', async () => {
    // 1) PSP 单据禁止上传水单或人工核销 -> 409 conflict
    loginAs(TENANT_A, OWNER_A)
    const pspSlipRes = await postBankSlipRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}/bank-slips`, 'POST', {
        amountMinor: '100000',
        payerReference: 'WIRE-ON-PSP',
        voucherFileName: 'wrong.pdf',
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(pspSlipRes.status).toBe(409)

    // 2) SALES 代传第一张水单（reconcile=false）：水单状态为 SUBMITTED，收款单保持 PENDING（R-005）
    loginAs(TENANT_A, SALES_A)
    const uploadSlip1Res = await postBankSlipRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips`, 'POST', {
        amountMinor: '100000',
        payerReference: 'BLURRY-SLIP-001',
        paidOn: '2026-12-17',
        voucherFileName: 'blurry_wire.png',
        slipMimeType: 'image/png',
        slipSizeBytes: 204800,
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(uploadSlip1Res.status).toBe(201)
    const uploadSlip1Body = await uploadSlip1Res.json()
    const slip1Id: string = uploadSlip1Body.bankSlip.id
    expect(uploadSlip1Body.bankSlip.status).toBe('SUBMITTED')
    expect(uploadSlip1Body.paymentRequest.status).toBe('PENDING')
    expect(uploadSlip1Body.paymentRequest.paidMinor).toBe('0')

    // 3) SALES 尝试审核水单或调用 mark-offline -> 403 forbidden（需 payment.reconcile 财务/所有者权限）
    const salesReviewRes = await reviewBankSlipByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips/${slip1Id}`, 'PATCH', {
        status: 'ACCEPTED',
        reviewNote: 'Sales self-approve attempt',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING, slipId: slip1Id }) },
    )
    expect(salesReviewRes.status).toBe(403)

    const salesOfflineRes = await markOfflineRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/mark-offline`, 'POST', {
        bankReference: 'SWIFT-SALES-001',
        receivedAmountMinor: '100000',
        note: 'Sales offline attempt',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(salesOfflineRes.status).toBe(403)

    // 4) FINANCE 驳回模糊水单：不填原因返回 400；填原因后水单变为 REJECTED，收款单仍为 PENDING
    loginAs(TENANT_A, FINANCE_A)
    const rejectNoNoteRes = await reviewBankSlipByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips/${slip1Id}`, 'PATCH', {
        status: 'REJECTED',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING, slipId: slip1Id }) },
    )
    expect(rejectNoNoteRes.status).toBe(400)

    const rejectOkRes = await reviewBankSlipByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips/${slip1Id}`, 'PATCH', {
        status: 'REJECTED',
        reviewNote: 'Account number and bank stamp illegible',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING, slipId: slip1Id }) },
    )
    expect(rejectOkRes.status).toBe(200)
    const rejectOkBody = await rejectOkRes.json()
    expect(rejectOkBody.bankSlip.status).toBe('REJECTED')
    expect(rejectOkBody.paymentRequest.status).toBe('PENDING')

    // 5) FINANCE 通过 mark-offline 先登记部分到账 40000（总额 100000）：PG 状态保持 PENDING，paidMinor=40000，UI-DK-04b 推导为 PARTIAL_PAID
    const partialOfflineRes = await markOfflineRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/mark-offline`, 'POST', {
        bankReference: 'SWIFT-20261217-PART1',
        receivedAmountMinor: '40000',
        currency: 'USD',
        note: 'First wire tranche settled in HSBC',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(partialOfflineRes.status).toBe(200)
    const partialBody = await partialOfflineRes.json()
    expect(partialBody.paymentRequest).toMatchObject({
      id: PR_A_BANK_PENDING,
      status: 'PENDING',
      amountMinor: '100000',
      paidMinor: '40000',
      remainingMinor: '60000',
    })

    const detailAfterPartialRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_BANK_PENDING}`), {
      params: Promise.resolve({ requestId: PR_A_BANK_PENDING }),
    })
    const detailAfterPartial = await detailAfterPartialRes.json()
    expect(normalizePaymentRequestDetailSnapshot(detailAfterPartial, PR_A_BANK_PENDING).paymentRequest?.status).toBe('PARTIAL_PAID')

    // 6) 上传剩余 60000 水单并由 FINANCE 审核通过核销 -> 累计 ACCEPTED 达 100000，收款单在 PG 变更为 SUCCEEDED 且盖上 paid_at
    const uploadSlip2Res = await postBankSlipRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips`, 'POST', {
        amountMinor: '60000',
        payerReference: 'SWIFT-20261217-PART2',
        voucherFileName: 'final_wire_600.pdf',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(uploadSlip2Res.status).toBe(201)
    const slip2Id: string = (await uploadSlip2Res.json()).bankSlip.id

    const acceptSlip2Res = await patchBankSlipRoute(
      jsonReq(`/api/payment-requests/${PR_A_BANK_PENDING}/bank-slips`, 'PATCH', {
        slipId: slip2Id,
        status: 'ACCEPTED',
        reviewNote: 'Final USD 600.00 wire matched with HSBC statement',
      }),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(acceptSlip2Res.status).toBe(200)
    const acceptSlip2Body = await acceptSlip2Res.json()
    expect(acceptSlip2Body.bankSlip.status).toBe('ACCEPTED')
    expect(acceptSlip2Body.paymentRequest).toMatchObject({
      id: PR_A_BANK_PENDING,
      status: 'SUCCEEDED',
      amountMinor: '100000',
      paidMinor: '100000',
      remainingMinor: '0',
    })
    expect(acceptSlip2Body.paymentRequest.paidAtIso).toBeTruthy()
    expect(acceptSlip2Body.reconciliation).toMatchObject({
      reconciledBy: FINANCE_A,
      acceptedSlipAmountMinor: '100000',
      acceptedSlipCount: 2,
      rejectedSlipCount: 1,
    })
  })

  it('④ 退款上限、Step-Up TOTP 真实验签与状态流转（refunds）：无损 BigInt 拦截超额、诚实 providerRef=null、失败退款释放额度与全额 REFUNDED 读回', async () => {
    // 1) SALES 无 refund.create 权限 -> 403
    loginAs(TENANT_A, SALES_A)
    const salesRefundRes = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '10000', reason: 'SHORT_SHIPMENT' },
        { 'X-Step-Up-Code': '123456' },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(salesRefundRes.status).toBe(403)

    // 2) FINANCE 已绑定 auth_factor TOTP：缺失 X-Step-Up-Code 或错误 6 位数字均 403 拒绝，输入真实 RFC 6238 TOTP 放行
    loginAs(TENANT_A, FINANCE_A)
    const noStepUpRes = await createRefundRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`, 'POST', {
        amountMinor: '30000',
        reason: 'SHORT_SHIPMENT',
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(noStepUpRes.status).toBe(403)

    const validTotp = generateCurrentTotp(FINANCE_TOTP_SECRET_HEX)
    const wrongTotp = validTotp === '000000' ? '999999' : '000000'
    const wrongStepUpRes = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '30000', reason: 'SHORT_SHIPMENT' },
        { 'X-Step-Up-Code': wrongTotp },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(wrongStepUpRes.status).toBe(403)

    // 3) 线下收款单不支持原路 PSP 退款 -> 409 conflict
    const offlineRefundRes = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_BANK_PENDING}/refunds`,
        'POST',
        { amountMinor: '10000', reason: 'ORDER_CANCELLED' },
        { 'X-Step-Up-Code': validTotp },
      ),
      { params: Promise.resolve({ requestId: PR_A_BANK_PENDING }) },
    )
    expect(offlineRefundRes.status).toBe(409)

    // 4) 发起第 1 笔部分退款 30000（总额 100000）：成功入库，诚实返回 providerRef=null 与 UNCONNECTED_B007，可退余额降为 70000
    const refund1Res = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        {
          amountMinor: '30000',
          currency: 'USD',
          reason: 'SHORT_SHIPMENT',
          note: 'Short 30 panels in container 1',
          idempotencyKey: 'idem-alpha-refund-part-0001',
        },
        { 'X-Step-Up-Code': validTotp },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(refund1Res.status).toBe(201)
    const refund1Body = await refund1Res.json()
    const refund1Id: string = refund1Body.refund.id
    expect(refund1Body.pspGatewayConnected).toBe(false)
    expect(refund1Body.refund).toMatchObject({
      paymentRequestId: PR_A_PSP_SUCCEEDED,
      provider: 'AIRWALLEX',
      currency: 'USD',
      amountMinor: '30000',
      dbStatus: 'PENDING',
      status: 'SUBMITTED',
      providerRef: null,
      pspDispatchStatus: 'UNCONNECTED_B007',
    })
    expect(refund1Body.summary).toEqual({
      totalAmountMinor: '100000',
      refundedMinor: '0',
      pendingRefundMinor: '30000',
      refundableMinor: '70000',
    })

    // 对齐 UI-DK-05 normalizeRefundRecord
    const uiNormalizedRefund = normalizeRefundRecord(refund1Body.refund)
    expect(uiNormalizedRefund.amountMinor).toBe(30000n)
    expect(uiNormalizedRefund.status).toBe('SUBMITTED')
    expect(uiNormalizedRefund.providerShortRef).toBeNull()

    // 5) 超出剩余可退上限 1 美分（70001 > 70000） -> 409 conflict，库内不新增行
    const overCapRes = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '70001', reason: 'QUALITY_CONCESSION' },
        { 'X-Step-Up-Code': validTotp },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(overCapRes.status).toBe(409)

    // 6) 发起第 2 笔退款 70000 占满额度，随后平台回调将第 1 笔标为 SUCCEEDED（带真实回执号），第 2 笔标为 FAILED（释放 70000 额度）
    const refund2Res = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '70000', reason: 'QUALITY_CONCESSION', idempotencyKey: 'idem-alpha-refund-part-0002' },
        { 'X-Step-Up-Code': validTotp },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(refund2Res.status).toBe(201)
    const refund2Id: string = (await refund2Res.json()).refund.id

    await fixture.admin.exec(`
      SET ROLE app_platform;
      UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_awx_live_0001' WHERE id = '${refund1Id}';
      UPDATE refund SET status = 'FAILED', failure_reason = 'Gateway temporary timeout' WHERE id = '${refund2Id}';
      RESET ROLE;
    `)

    const listAfterCallbackRes = await listRefundsRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(listAfterCallbackRes.status).toBe(200)
    const listAfterCallback = await listAfterCallbackRes.json()
    expect(listAfterCallback.summary).toEqual({
      totalAmountMinor: '100000',
      refundedMinor: '30000',
      pendingRefundMinor: '0',
      refundableMinor: '70000',
    })

    // 7) 重新发起剩余 70000 退款并由平台回调确认成功、将 payment_request 推进至 REFUNDED
    const refund3Res = await createRefundRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refunds`,
        'POST',
        { amountMinor: '70000', reason: 'ORDER_CANCELLED', idempotencyKey: 'idem-alpha-refund-part-0003' },
        { 'X-Step-Up-Code': generateCurrentTotp(FINANCE_TOTP_SECRET_HEX) },
      ),
      { params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }) },
    )
    expect(refund3Res.status).toBe(201)
    const refund3Id: string = (await refund3Res.json()).refund.id

    await fixture.admin.exec(`
      SET ROLE app_platform;
      UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_awx_live_0003' WHERE id = '${refund3Id}';
      UPDATE payment_request SET status = 'REFUNDED' WHERE id = '${PR_A_PSP_SUCCEEDED}';
      RESET ROLE;
    `)

    const finalDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    const finalDetail = await finalDetailRes.json()
    expect(finalDetail.paymentRequest.status).toBe('REFUNDED')
    expect(finalDetail.refundSummary).toEqual({
      totalAmountMinor: '100000',
      refundedMinor: '100000',
      pendingRefundMinor: '0',
      refundableMinor: '0',
    })
    expect(finalDetail.refunds).toHaveLength(3)
  })

  it('⑤ 争议四态（OPEN → SUBMITTED → WON / LOST）：证据清单更新、截止期门禁、禁止商户自判胜败诉与详情全状态读回', async () => {
    const dispute1Id = randomUUID()
    const dispute2Id = randomUUID()
    const expiredDisputeId = randomUUID()

    // 平台回调创建 3 笔 OPEN 争议（其中第 3 笔截止期已过）并将对应收款单置为 DISPUTED
    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at) VALUES
        ('${dispute1Id}', '${TENANT_A}', '${PR_A_PSP_DISPUTE_1}', 'AIRWALLEX', 'dsp_awx_0001', 'USD', 60000, 'product_not_received', now() + interval '5 days', now() - interval '2 hours'),
        ('${dispute2Id}', '${TENANT_A}', '${PR_A_PSP_DISPUTE_2}', 'AIRWALLEX', 'dsp_awx_0002', 'USD', 60000, 'duplicate_charge', now() + interval '5 days', now() - interval '2 hours'),
        ('${expiredDisputeId}', '${TENANT_A}', '${PR_A_PSP_EXPIRED_DUE}', 'AIRWALLEX', 'dsp_awx_0003', 'USD', 60000, 'fraudulent', now() - interval '1 hour', now() - interval '3 days');
      UPDATE payment_request SET status = 'DISPUTED'
        WHERE id IN ('${PR_A_PSP_DISPUTE_1}', '${PR_A_PSP_DISPUTE_2}', '${PR_A_PSP_EXPIRED_DUE}');
      RESET ROLE;
    `)

    // 1) 态 1（OPEN）读回：默认包含 3 项标准证据清单且诚实标识 pspEvidenceSyncStatus = UNCONNECTED_B007
    loginAs(TENANT_A, OWNER_A)
    const openReadRes = await listDisputesRoute(getReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes`), {
      params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1 }),
    })
    expect(openReadRes.status).toBe(200)
    const openReadBody = await openReadRes.json()
    expect(openReadBody.paymentRequestStatus).toBe('DISPUTED')
    expect(openReadBody.summary).toEqual({
      totalCount: 1,
      latestStatus: 'OPEN',
      countsByStatus: { OPEN: 1, SUBMITTED: 0, WON: 0, LOST: 0 },
      activeDisputedMinor: '60000',
    })
    expect(openReadBody.disputes[0]).toMatchObject({
      id: dispute1Id,
      status: 'OPEN',
      amountMinor: '60000',
      pspEvidenceSyncStatus: 'UNCONNECTED_B007',
    })
    expect(openReadBody.disputes[0].evidenceChecklist).toHaveLength(3)

    // 2) SALES 无权更新或提交争议证据 -> 403
    loginAs(TENANT_A, SALES_A)
    const salesPatchRes = await patchDisputeByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes/${dispute1Id}`, 'PATCH', {
        checklist: [{ item: 'PROFORMA_INVOICE', status: 'READY', ref: 'quote_version:PI-2026-0001' }],
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1, disputeId: dispute1Id }) },
    )
    expect(salesPatchRes.status).toBe(403)

    // 3) OWNER 尝试自判 WON 或 LOST -> 403 forbidden（胜败诉仅允许 PSP 回调写入）
    loginAs(TENANT_A, OWNER_A)
    for (const illegalOutcome of ['WON', 'LOST'] as const) {
      const selfJudgeRes = await patchDisputeByIdRoute(
        jsonReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes/${dispute1Id}`, 'PATCH', {
          status: illegalOutcome,
        }),
        { params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1, disputeId: dispute1Id }) },
      )
      expect(selfJudgeRes.status).toBe(403)
    }

    // 4) 已过证据提交截止时间的争议提交举证 -> 409 conflict
    const expiredSubmitRes = await patchDisputeByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_EXPIRED_DUE}/disputes/${expiredDisputeId}`, 'PATCH', {
        checklist: [{ item: 'PROFORMA_INVOICE', status: 'READY', ref: 'quote_version:PI-2026-0003' }],
        submit: true,
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_EXPIRED_DUE, disputeId: expiredDisputeId }) },
    )
    expect(expiredSubmitRes.status).toBe(409)

    // 5) 态 2（SUBMITTED）：FINANCE 整理证据清单并标记提交 -> 状态变为 SUBMITTED，提交后清单冻结（再次修改返回 409）
    loginAs(TENANT_A, FINANCE_A)
    const submitRes = await patchDisputesRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes`, 'PATCH', {
        disputeId: dispute1Id,
        checklist: [
          { item: 'PROFORMA_INVOICE', status: 'READY', ref: 'quote_version:PI-2026-0003' },
          { item: 'COMMUNICATION', status: 'READY', ref: 'inquiry:alpha-thread-1' },
          { item: 'DELIVERY_PROOF', status: 'READY', ref: 'waybill:DHL-88990011' },
        ],
        submit: true,
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1 }) },
    )
    expect(submitRes.status).toBe(200)
    const submitBody = await submitRes.json()
    expect(submitBody.pspEvidenceSyncStatus).toBe('LOCAL_RECORDED_PSP_UNCONNECTED')
    expect(submitBody.dispute).toMatchObject({
      id: dispute1Id,
      status: 'SUBMITTED',
      submittedBy: FINANCE_A,
    })
    expect(submitBody.dispute.evidenceSubmittedAtIso).toBeTruthy()

    const mutateAfterSubmitRes = await patchDisputeByIdRoute(
      jsonReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes/${dispute1Id}`, 'PATCH', {
        checklist: [{ item: 'OTHER', status: 'READY', note: 'Late addendum' }],
      }),
      { params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1, disputeId: dispute1Id }) },
    )
    expect(mutateAfterSubmitRes.status).toBe(409)

    // 6) 态 3（WON）与 态 4（LOST）：平台回调将 dispute1 判为 WON（收款单恢复 SUCCEEDED）、dispute2 判为 LOST（收款单变为 REFUNDED），完整读回
    await fixture.admin.exec(`
      SET ROLE app_platform;
      UPDATE dispute SET status = 'WON' WHERE id = '${dispute1Id}';
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PR_A_PSP_DISPUTE_1}';

      UPDATE dispute SET status = 'LOST' WHERE id = '${dispute2Id}';
      UPDATE payment_request SET status = 'REFUNDED' WHERE id = '${PR_A_PSP_DISPUTE_2}';
      RESET ROLE;
    `)

    const wonDisputeRes = await getDisputeByIdRoute(getReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/disputes/${dispute1Id}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1, disputeId: dispute1Id }),
    })
    expect(wonDisputeRes.status).toBe(200)
    const wonBody = await wonDisputeRes.json()
    expect(wonBody.paymentRequestStatus).toBe('SUCCEEDED')
    expect(wonBody.dispute.status).toBe('WON')
    expect(wonBody.dispute.closedAtIso).toBeTruthy()

    const lostDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_2}`), {
      params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_2 }),
    })
    expect(lostDetailRes.status).toBe(200)
    const lostDetail = await lostDetailRes.json()
    expect(lostDetail.paymentRequest.status).toBe('REFUNDED')
    expect(lostDetail.disputeSummary).toEqual({
      totalCount: 1,
      latestStatus: 'LOST',
      countsByStatus: { OPEN: 0, SUBMITTED: 0, WON: 0, LOST: 1 },
      activeDisputedMinor: '0',
    })
    expect(lostDetail.disputes[0].status).toBe('LOST')
    expect(lostDetail.disputes[0].closedAtIso).toBeTruthy()
  })

  it('⑥ 待付收款单 Step-Up 延期重签（PATCH）与作废（POST /cancel）：0620 不可变单据先 EXPIRED 再同里程碑重签，终态不可再作废', async () => {
    loginAs(TENANT_A, OWNER_A)

    // 1) 修改与 payment_plan 里程碑不一致的金额 -> 409 conflict（诚实拒绝篡改冻结计划金额）
    const futureIso = new Date(Date.now() + 21 * 24 * 3600 * 1000).toISOString()
    const amountMismatchRes = await patchPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${PR_A_LINK_PENDING}`, 'PATCH', { amountMinor: '99999', expiresAt: futureIso }, { 'X-Step-Up-Code': '654321' }),
      { params: Promise.resolve({ requestId: PR_A_LINK_PENDING }) },
    )
    expect(amountMismatchRes.status).toBe(409)

    // 2) 合法延期重签：旧单变为 EXPIRED，同一里程碑生成新 PENDING 单据
    const reissueRes = await patchPaymentRequestRoute(
      jsonReq(
        `/api/payment-requests/${PR_A_LINK_PENDING}`,
        'PATCH',
        { amountMinor: '50000', expiresAt: futureIso, note: 'Extended payment window' },
        { 'X-Step-Up-Code': '654321' },
      ),
      { params: Promise.resolve({ requestId: PR_A_LINK_PENDING }) },
    )
    expect(reissueRes.status).toBe(200)
    const reissueBody = await reissueRes.json()
    const newRequestId: string = reissueBody.paymentRequest.id
    expect(newRequestId).not.toBe(PR_A_LINK_PENDING)
    expect(reissueBody.supersededRequestId).toBe(PR_A_LINK_PENDING)
    expect(reissueBody.paymentRequest.status).toBe('PENDING')
    expect(reissueBody.paymentRequest.amountMinor).toBe('50000')

    // 旧单已变为 EXPIRED
    const oldDetailRes = await getPaymentRequestDetailRoute(getReq(`/api/payment-requests/${PR_A_LINK_PENDING}`), {
      params: Promise.resolve({ requestId: PR_A_LINK_PENDING }),
    })
    expect((await oldDetailRes.json()).paymentRequest.status).toBe('EXPIRED')

    // 3) 对新 PENDING 单据执行 Step-Up 作废（/cancel）：缺码 403，带码变更为 EXPIRED，重复作废返回 409
    const cancelNoTotpRes = await cancelPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${newRequestId}/cancel`, 'POST', { reason: 'Buyer switched to L/C' }),
      { params: Promise.resolve({ requestId: newRequestId }) },
    )
    expect(cancelNoTotpRes.status).toBe(403)

    const cancelOkRes = await cancelPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${newRequestId}/cancel`, 'POST', { reason: 'Buyer switched to L/C' }, { 'X-Step-Up-Code': '654321' }),
      { params: Promise.resolve({ requestId: newRequestId }) },
    )
    expect(cancelOkRes.status).toBe(200)
    expect((await cancelOkRes.json()).paymentRequest.status).toBe('EXPIRED')

    const cancelAgainRes = await cancelPaymentRequestRoute(
      jsonReq(`/api/payment-requests/${newRequestId}/cancel`, 'POST', { reason: 'Duplicate cancel' }, { 'X-Step-Up-Code': '654321' }),
      { params: Promise.resolve({ requestId: newRequestId }) },
    )
    expect(cancelAgainRes.status).toBe(409)
  })

  it('⑦ 单数别名路由（bank-slip / refund / dispute）与一步提交即核销（reconcile=true）端到端兼容', async () => {
    // 1) OWNER_NO_PSP 通过单数 /bank-slip 一步提交水单并核销 PR_NO_PSP_LINK（25000）
    loginAs(TENANT_NO_PSP, OWNER_NO_PSP)
    const oneStepRes = await postBankSlipSingularRoute(
      jsonReq(`/api/payment-requests/${PR_NO_PSP_LINK}/bank-slip`, 'POST', {
        amountMinor: '25000',
        payerReference: 'CHARLIE-STRIPE-RCPT-1',
        voucherFileName: 'charlie_receipt.pdf',
        reconcile: true,
        reconcileNote: 'Verified Stripe external payment link receipt',
      }),
      { params: Promise.resolve({ requestId: PR_NO_PSP_LINK }) },
    )
    expect(oneStepRes.status).toBe(201)
    const oneStepBody = await oneStepRes.json()
    expect(oneStepBody.bankSlip.status).toBe('ACCEPTED')
    expect(oneStepBody.paymentRequest.status).toBe('SUCCEEDED')
    expect(oneStepBody.paymentRequest.paidMinor).toBe('25000')

    const readSlipsRes = await getBankSlipSingularRoute(getReq(`/api/payment-requests/${PR_NO_PSP_LINK}/bank-slip`), {
      params: Promise.resolve({ requestId: PR_NO_PSP_LINK }),
    })
    expect(readSlipsRes.status).toBe(200)
    expect((await readSlipsRes.json()).bankSlips).toHaveLength(1)

    // 2) 单数 /refund 与 /dispute 读回先前已写入的退款与争议数据
    loginAs(TENANT_A, OWNER_A)
    const singularRefundRes = await getRefundSingularRoute(getReq(`/api/payment-requests/${PR_A_PSP_SUCCEEDED}/refund`), {
      params: Promise.resolve({ requestId: PR_A_PSP_SUCCEEDED }),
    })
    expect(singularRefundRes.status).toBe(200)
    expect((await singularRefundRes.json()).refunds).toHaveLength(3)

    const singularDisputeRes = await getDisputeSingularRoute(getReq(`/api/payment-requests/${PR_A_PSP_DISPUTE_1}/dispute`), {
      params: Promise.resolve({ requestId: PR_A_PSP_DISPUTE_1 }),
    })
    expect(singularDisputeRes.status).toBe(200)
    expect((await singularDisputeRes.json()).summary.latestStatus).toBe('WON')
  })
})
