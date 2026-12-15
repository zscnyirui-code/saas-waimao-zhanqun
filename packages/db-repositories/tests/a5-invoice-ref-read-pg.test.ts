// A5-INVOICE-REF-READ-PG (A5-19 / A2-02 / A2-05):
// 按已有 wallet.manage 读权限和本店会话，只读列出 invoice_ref 的类型、号码、币种、最小单位金额（无损）、日期和作废状态；
// 按出具时间 DESC、类型 ASC、编号（号码）ASC 稳定排序，真空表与读取错误分开；不返回存储键、外部编号或附件，重复查询不改库。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listMerchantInvoiceRefsInDb } from '@platform/db-repositories/invoice-refs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const uid = (n: number) => `a5190000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_MAIN = uid(1)
const TENANT_EMPTY = uid(2)
const TENANT_PEER = uid(3)
const TENANT_SUSPENDED = uid(4)

const USER_OWNER = uid(11)
const USER_ADMIN = uid(12)
const USER_FINANCE = uid(13)
const USER_EDITOR = uid(14)
const USER_SALES = uid(15)
const USER_VIEWER = uid(16)
const USER_SUSPENDED_FINANCE = uid(17)
const USER_EMPTY_OWNER = uid(18)
const USER_PEER_OWNER = uid(19)
const USER_SUSPENDED_TENANT_OWNER = uid(20)

const TOPUP_MAIN = uid(51)
const INV_OLD_ZERO_VOID = uid(101)
const INV_SAMEDAY_EARLIER_BIG = uid(102)
const RCPT_TIE_TIME = uid(103)
const INV_TIE_TIME_102 = uid(104)
const INV_TIE_TIME_101_VOID = uid(105)
const INV_PEER = uid(201)

describe('A5-INVOICE-REF-READ-PG 只读列出本店票据引用（PGlite 全迁移隔离库）', () => {
  let fixture: TestDb
  let db: Db

  async function dbMutationFingerprint() {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query(`
        SELECT
          ARRAY(SELECT id::text || ':' || xmin::text FROM invoice_ref ORDER BY id) AS invoice_refs,
          ARRAY(SELECT tenant_id::text || ':' || xmin::text FROM wallet ORDER BY tenant_id) AS wallets,
          ARRAY(SELECT id::text || ':' || xmin::text FROM topup ORDER BY id) AS topups,
          (SELECT count(*)::int FROM audit_log) AS audit_count,
          (SELECT count(*)::int FROM ledger_entry) AS ledger_count
      `)
      return res.rows[0]
    })
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')

    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_MAIN}', 'inv-main', 'Main Manufacturing Sdn Bhd', '主测灯具厂', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_EMPTY}', 'inv-empty', 'Empty Onboarding Co', '零票据新店', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${TENANT_PEER}', 'inv-peer', 'Peer Appliances Ltd', '对照电器厂', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_SUSPENDED}', 'inv-susp', 'Suspended Vendor', '停用店铺', 'MY', 'lighting', '1.0', 'SUSPENDED');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${USER_OWNER}', 'owner@inv-main.test', 'Owner'),
        ('${USER_ADMIN}', 'admin@inv-main.test', 'Admin'),
        ('${USER_FINANCE}', 'finance@inv-main.test', 'Finance'),
        ('${USER_EDITOR}', 'editor@inv-main.test', 'Editor'),
        ('${USER_SALES}', 'sales@inv-main.test', 'Sales'),
        ('${USER_VIEWER}', 'viewer@inv-main.test', 'Viewer'),
        ('${USER_SUSPENDED_FINANCE}', 'susp-fin@inv-main.test', 'Suspended Finance'),
        ('${USER_EMPTY_OWNER}', 'owner@inv-empty.test', 'Empty Owner'),
        ('${USER_PEER_OWNER}', 'owner@inv-peer.test', 'Peer Owner'),
        ('${USER_SUSPENDED_TENANT_OWNER}', 'owner@inv-susp.test', 'Suspended Tenant Owner');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_MAIN}', '${USER_OWNER}', 'OWNER', 'ACTIVE'),
        ('${TENANT_MAIN}', '${USER_ADMIN}', 'ADMIN', 'ACTIVE'),
        ('${TENANT_MAIN}', '${USER_FINANCE}', 'FINANCE', 'ACTIVE'),
        ('${TENANT_MAIN}', '${USER_EDITOR}', 'EDITOR', 'ACTIVE'),
        ('${TENANT_MAIN}', '${USER_SALES}', 'SALES', 'ACTIVE'),
        ('${TENANT_MAIN}', '${USER_VIEWER}', 'VIEWER', 'ACTIVE'),
        ('${TENANT_EMPTY}', '${USER_EMPTY_OWNER}', 'OWNER', 'ACTIVE'),
        ('${TENANT_PEER}', '${USER_PEER_OWNER}', 'OWNER', 'ACTIVE'),
        ('${TENANT_SUSPENDED}', '${USER_SUSPENDED_TENANT_OWNER}', 'OWNER', 'ACTIVE');

      INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES
        ('${TENANT_MAIN}', '${USER_SUSPENDED_FINANCE}', 'FINANCE', 'SUSPENDED', now());

      INSERT INTO wallet (tenant_id, currency) VALUES
        ('${TENANT_MAIN}', 'USD'),
        ('${TENANT_PEER}', 'USD');

      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, provider) VALUES
        ('${TOPUP_MAIN}', '${TENANT_MAIN}', 'USD', 'ONLINE', 50000, 'stripe');

      INSERT INTO invoice_ref (
        id, tenant_id, doc_type, source, external_id, number, currency,
        total_minor, tax_minor, issued_at, period_start, period_end,
        topup_id, file_storage_key, voided_at
      ) VALUES
        (
          '${INV_OLD_ZERO_VOID}', '${TENANT_MAIN}', 'INVOICE', 'LAGO', 'lago-secret-ext-010', 'INV-2026-010', 'USD',
          0, 0, '2026-11-15T08:00:00.000Z', '2026-10-01', '2026-10-31',
          NULL, 'private-bucket/invoices/secret-010.pdf', '2026-11-16T09:30:00.000Z'
        ),
        (
          '${INV_SAMEDAY_EARLIER_BIG}', '${TENANT_MAIN}', 'INVOICE', 'LAGO', 'lago-secret-ext-099', 'INV-2026-099', 'MYR',
          9007199254740993, 720575940379279, '2026-12-10T09:15:00.000Z', '2026-11-01', '2026-11-30',
          NULL, 'private-bucket/invoices/secret-099.pdf', NULL
        ),
        (
          '${RCPT_TIE_TIME}', '${TENANT_MAIN}', 'RECEIPT', 'BUILTIN', 'builtin-secret-ext-001', 'RCPT-2026-001', 'USD',
          50000, 0, '2026-12-10T14:30:00.000Z', NULL, NULL,
          '${TOPUP_MAIN}', 'private-bucket/receipts/secret-rcpt-001.pdf', NULL
        ),
        (
          '${INV_TIE_TIME_102}', '${TENANT_MAIN}', 'INVOICE', 'LAGO', 'lago-secret-ext-102', 'INV-2026-102', 'USD',
          12500, 1000, '2026-12-10T14:30:00.000Z', '2026-12-01', '2026-12-10',
          NULL, 'private-bucket/invoices/secret-102.pdf', NULL
        ),
        (
          '${INV_TIE_TIME_101_VOID}', '${TENANT_MAIN}', 'INVOICE', 'LAGO', 'lago-secret-ext-101', 'INV-2026-101', 'USD',
          8800, 800, '2026-12-10T14:30:00.000Z', '2026-12-01', '2026-12-10',
          NULL, NULL, '2026-12-11T01:00:00.000Z'
        ),
        (
          '${INV_PEER}', '${TENANT_PEER}', 'INVOICE', 'LAGO', 'lago-secret-peer-001', 'INV-PEER-001', 'EUR',
          4200, 0, '2026-12-12T00:00:00.000Z', '2026-11-01', '2026-11-30',
          NULL, 'private-bucket/invoices/peer-001.pdf', NULL
        );
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  it('具备 wallet.manage 读权限的 OWNER / ADMIN / FINANCE 按出具时间 DESC、类型 ASC、号码 ASC 稳定读回无损金额、日期与作废状态，且不泄露存储键、外部编号或附件', async () => {
    const before = await dbMutationFingerprint()

    const expectedMain = [
      {
        id: INV_TIE_TIME_101_VOID,
        docType: 'INVOICE',
        number: 'INV-2026-101',
        currency: 'USD',
        totalMinor: '8800',
        taxMinor: '800',
        issuedAtIso: '2026-12-10T14:30:00.000Z',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-10',
        voided: true,
        voidedAtIso: '2026-12-11T01:00:00.000Z',
      },
      {
        id: INV_TIE_TIME_102,
        docType: 'INVOICE',
        number: 'INV-2026-102',
        currency: 'USD',
        totalMinor: '12500',
        taxMinor: '1000',
        issuedAtIso: '2026-12-10T14:30:00.000Z',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-10',
        voided: false,
        voidedAtIso: null,
      },
      {
        id: RCPT_TIE_TIME,
        docType: 'RECEIPT',
        number: 'RCPT-2026-001',
        currency: 'USD',
        totalMinor: '50000',
        taxMinor: '0',
        issuedAtIso: '2026-12-10T14:30:00.000Z',
        periodStart: null,
        periodEnd: null,
        voided: false,
        voidedAtIso: null,
      },
      {
        id: INV_SAMEDAY_EARLIER_BIG,
        docType: 'INVOICE',
        number: 'INV-2026-099',
        currency: 'MYR',
        totalMinor: '9007199254740993',
        taxMinor: '720575940379279',
        issuedAtIso: '2026-12-10T09:15:00.000Z',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        voided: false,
        voidedAtIso: null,
      },
      {
        id: INV_OLD_ZERO_VOID,
        docType: 'INVOICE',
        number: 'INV-2026-010',
        currency: 'USD',
        totalMinor: '0',
        taxMinor: '0',
        issuedAtIso: '2026-11-15T08:00:00.000Z',
        periodStart: '2026-10-01',
        periodEnd: '2026-10-31',
        voided: true,
        voidedAtIso: '2026-11-16T09:30:00.000Z',
      },
    ] as const

    for (const userId of [USER_OWNER, USER_ADMIN, USER_FINANCE]) {
      const firstRead = await listMerchantInvoiceRefsInDb(db, { tenantId: TENANT_MAIN, userId })
      const secondRead = await listMerchantInvoiceRefsInDb(db, { tenantId: TENANT_MAIN, userId })
      expect(firstRead).toStrictEqual(expectedMain)
      expect(secondRead).toStrictEqual(expectedMain)

      const serialized = JSON.stringify(firstRead)
      expect(serialized).not.toContain('private-bucket')
      expect(serialized).not.toContain('secret-ext')
      expect(serialized).not.toContain('fileStorageKey')
      expect(serialized).not.toContain('file_storage_key')
      expect(serialized).not.toContain('externalId')
      expect(serialized).not.toContain('external_id')
      expect(serialized).not.toContain('INV-PEER-001')
    }

    // 对照商户只读到自己的记录
    const peerItems = await listMerchantInvoiceRefsInDb(db, { tenantId: TENANT_PEER, userId: USER_PEER_OWNER })
    expect(peerItems).toHaveLength(1)
    expect(peerItems[0]).toMatchObject({
      id: INV_PEER,
      docType: 'INVOICE',
      number: 'INV-PEER-001',
      currency: 'EUR',
      totalMinor: '4200',
    })

    // 重复查询绝不改动任何数据库行版本或写入账本/审计
    expect(await dbMutationFingerprint()).toStrictEqual(before)
  })

  it('真空表（零记录）与无权访问、读取错误严格分开：无记录授权成员返回空数组，无权/跨店抛 forbidden，驱动异常原样抛出不伪装为空数组', async () => {
    const before = await dbMutationFingerprint()

    // 真空表（ONBOARDING 店主 0 条票据引用）返回 []
    const emptyItems = await listMerchantInvoiceRefsInDb(db, { tenantId: TENANT_EMPTY, userId: USER_EMPTY_OWNER })
    expect(emptyItems).toStrictEqual([])

    // 无 wallet.manage 读权限（EDITOR / SALES / VIEWER）、已暂停成员、跨租户与已停用租户一律拒绝（forbidden），绝不返回 []
    for (const unauthorized of [
      { tenantId: TENANT_MAIN, userId: USER_EDITOR },
      { tenantId: TENANT_MAIN, userId: USER_SALES },
      { tenantId: TENANT_MAIN, userId: USER_VIEWER },
      { tenantId: TENANT_MAIN, userId: USER_SUSPENDED_FINANCE },
      { tenantId: TENANT_MAIN, userId: USER_PEER_OWNER },
      { tenantId: TENANT_SUSPENDED, userId: USER_SUSPENDED_TENANT_OWNER },
    ]) {
      await expect(listMerchantInvoiceRefsInDb(db, unauthorized)).rejects.toMatchObject({
        code: 'forbidden',
      })
    }

    // 非法 UUID 参数抛 invalid_input
    await expect(listMerchantInvoiceRefsInDb(db, { tenantId: 'not-a-uuid', userId: USER_OWNER })).rejects.toMatchObject({
      code: 'invalid_input',
    })

    // 底层读取故障原样抛出，绝不吞错返回 []
    const brokenDb = {
      asTenant: async () => {
        throw new AppError('external_unavailable', 'simulated pg read failure')
      },
    } as unknown as Db
    await expect(listMerchantInvoiceRefsInDb(brokenDb, { tenantId: TENANT_EMPTY, userId: USER_EMPTY_OWNER })).rejects.toMatchObject({
      code: 'external_unavailable',
    })

    expect(await dbMutationFingerprint()).toStrictEqual(before)
  })
})
