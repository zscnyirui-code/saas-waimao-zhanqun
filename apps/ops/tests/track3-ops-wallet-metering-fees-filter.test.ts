// Track 3 OPS:/wallet-metering real PostgreSQL verification:
// Verifies GET /api/ops/wallet-metering aggregates real THIRD_PARTY usage_charge and unreversed wallet_ledger
// rows into monthlyFeeLedger (updating net recovery when a failed charge is reversed), enforces qaTenantIds
// tenant isolation, and filters by periodMonth and keyword.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST as postAdjustment } from '../src/app/api/ops/wallet-metering/adjustments/route'
import { GET as getWalletSnapshot } from '../src/app/api/ops/wallet-metering/route'
import { formatMalaysiaDateTime, parseWalletMeteringSnapshotPayload, toShortEntityRef } from '../src/app/wallet-metering/wallet-metering-model'
import { OPS_SESSION_COOKIE, type OpsStaffRole, type StaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = randomBytes(32).toString('hex')
const ORIGIN = 'https://ops.example.test'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const uid = (n: number) => `0f770000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const INITIATOR = uid(21)
const APPROVER = uid(22)
const QA_REVIEWER = uid(23)
const QA_SESSION_ID = uid(55)
const PRICE_LIST_ID = uid(301)
const PRICE_ITEM_KYB = uid(302)
const PRICE_ITEM_SMS = uid(303)
const PROVIDER_USAGE_NOV = uid(401)
const PROVIDER_USAGE_DEC = uid(402)

const { getOpsDbMock, jar } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  jar: new Map<string, string>(),
}))

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: () => true,
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  }),
}))

let tdb: TestDb
let approverTotpSecret = ''

async function signIn(
  staffId: string,
  email: string,
  role: OpsStaffRole,
  qaOpts?: { sessionId: string; staffRole: StaffRole; qaTenantIds: readonly string[] },
) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId,
        email,
        role,
        mfaVerified: true,
        iat: now,
        exp: now + (qaOpts ? 600 : 3600),
        ...(qaOpts ? { sessionId: qaOpts.sessionId, staffRole: qaOpts.staffRole, qaTenantIds: qaOpts.qaTenantIds } : {}),
      },
      SECRET,
    ),
  )
}

async function nextApproverTotp(): Promise<string> {
  await createEntryDb(tdb.appDriver, 'ops').asAuth({ userId: APPROVER }, (tx) =>
    tx.query("UPDATE auth_factor SET sign_count = 0, last_used_at = NULL WHERE user_id = $1 AND kind = 'TOTP'", [APPROVER]),
  )
  return computeOpsStaffTotpCodeAt(approverTotpSecret)
}

const getReq = (query = '') =>
  new Request(`${ORIGIN}/api/ops/wallet-metering${query}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })

const postAdjustReq = (body: unknown) =>
  new Request(`${ORIGIN}/api/ops/wallet-metering/adjustments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa@platform.test')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-wallet-gate-2026')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_B)

  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const opsDb = createEntryDb(tdb.appDriver, 'ops')
  getOpsDbMock.mockResolvedValue(opsDb)

  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES
      ('${TENANT_A}', 'alpha-machinery', 'Alpha Machinery Exports Sdn Bhd', 'Alpha Machinery', 'MY', 'machinery', '1.0', 'ACTIVE'),
      ('${TENANT_B}', 'beta-lighting', 'Beta Lighting Solutions Co', 'Beta Lighting', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO wallet (tenant_id, currency) VALUES
      ('${TENANT_A}', 'USD'),
      ('${TENANT_B}', 'USD');
    INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
      ('${INITIATOR}', 'ops1@platform.test', 'Ops Initiator', now()),
      ('${APPROVER}', 'admin@platform.test', 'Admin Approver', now()),
      ('${QA_REVIEWER}', 'qa@platform.test', 'QA Reviewer', now());
    INSERT INTO staff_account (user_id, role) VALUES
      ('${INITIATOR}', 'PLATFORM_ADMIN'),
      ('${APPROVER}', 'PLATFORM_ADMIN'),
      ('${QA_REVIEWER}', 'REVIEWER');
    INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
    VALUES ('${QA_SESSION_ID}', '${QA_REVIEWER}', 'OPS', decode(repeat('ab', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes');

    SELECT set_config('app.staff_id', '${SYSTEM_STAFF}', false), set_config('app.access_reason', 'seed wallet metering fixtures', false);
    INSERT INTO price_list (id, version, markup_bps, effective_from)
    VALUES ('${PRICE_LIST_ID}', 9501, 2500, now());
    INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES
      ('${PRICE_ITEM_KYB}', '${PRICE_LIST_ID}', 2500, 'THIRD_PARTY', 'kyb_registry_check', 'COUNT', 'KYB_CHECK', 32000000, 40000000),
      ('${PRICE_ITEM_SMS}', '${PRICE_LIST_ID}', 2500, 'THIRD_PARTY', 'sms_alert', 'COUNT', 'SMS', 800000, 1000000);
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${SYSTEM_STAFF}' WHERE id = '${PRICE_LIST_ID}';

    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('wlt-model-sg', 'gemini-vendor', 'carbon-pro', 'https://model.example.test/v1', 'VENDOR', 'SG');
    INSERT INTO cost_daily (day, tenant_id, cost_item, task_key, model_code, quantity, cost_micros)
    VALUES
      ('2026-11-20', '${TENANT_A}', 'MODEL', 'site.patch', 'wlt-model-sg', 500, 5000000),
      ('2026-12-18', '${TENANT_A}', 'MODEL', 'site.patch', 'wlt-model-sg', 900, 9000000);
    INSERT INTO provider_usage_daily (id, day, provider, model, input_tokens, cost_micros, report_ref)
    VALUES
      ('${PROVIDER_USAGE_NOV}', '2026-11-20', 'gemini-vendor', 'carbon-pro', 500, 5000000, 'rep-nov-01'),
      ('${PROVIDER_USAGE_DEC}', '2026-12-18', 'gemini-vendor', 'carbon-pro', 900, 8800000, 'rep-dec-01');
    RESET app.staff_id;
    RESET app.access_reason;
    RESET ROLE;
  `)

  const bundle = generateOpsStaffTotpProvisioningBundle('admin@platform.test')
  approverTotpSecret = bundle.base32Key
  await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: APPROVER, base32Key: approverTotpSecret })
}, 180_000)

beforeEach(() => jar.clear())

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/wallet-metering stored monthly third-party fees, filters, and QA isolation', () => {
  it('aggregates stored THIRD_PARTY usage_charge into monthlyFeeLedger, updates recoveredMinor upon reversal, and filters by periodMonth and keyword', async () => {
    const currentUtc8Month = formatMalaysiaDateTime(Date.now()).slice(0, 7)

    // Credit TENANT_A USD 200.00 and TENANT_B USD 50.00 via real two-person wallet adjustments
    await signIn(INITIATOR, 'ops1@platform.test', 'PLATFORM_ADMIN')
    const subA = await postAdjustment(
      postAdjustReq({
        actionType: 'MANUAL_CREDIT',
        tenantId: TENANT_A,
        currency: 'USD',
        amountMinor: '20000',
        externalReferenceId: 'WIRE-ALPHA-9501',
        reason: 'Verified Alpha bank wire transfer receipt',
        idempotencyKey: 'wlt-fee-credit-alpha-0001',
      }),
    )
    expect(subA.status).toBe(202)
    const revA = ((await subA.json()) as { reviewId: string }).reviewId

    const subB = await postAdjustment(
      postAdjustReq({
        actionType: 'MANUAL_CREDIT',
        tenantId: TENANT_B,
        currency: 'USD',
        amountMinor: '5000',
        externalReferenceId: 'WIRE-BETA-9502',
        reason: 'Verified Beta bank wire transfer receipt',
        idempotencyKey: 'wlt-fee-credit-beta-0002',
      }),
    )
    expect(subB.status).toBe(202)
    const revB = ((await subB.json()) as { reviewId: string }).reviewId

    await signIn(APPROVER, 'admin@platform.test', 'PLATFORM_ADMIN')
    expect(
      (
        await postAdjustment(
          postAdjustReq({
            reviewId: revA,
            reviewReason: 'Confirmed Alpha wire on bank statement',
            totpCode: await nextApproverTotp(),
          }),
        )
      ).status,
    ).toBe(200)
    expect(
      (
        await postAdjustment(
          postAdjustReq({
            reviewId: revB,
            reviewReason: 'Confirmed Beta wire on bank statement',
            totpCode: await nextApproverTotp(),
          }),
        )
      ).status,
    ).toBe(200)

    // Record real THIRD_PARTY usage_charge rows (KYB_CHECK on TENANT_A, SMS on TENANT_B) using current published price_list
    await tdb.admin.exec(`
      SET ROLE app_platform;
      SELECT set_config('app.staff_id', '${SYSTEM_STAFF}', false), set_config('app.access_reason', 'record third-party charges', false);
      INSERT INTO usage_charge (
        tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros
      ) VALUES
        ('${TENANT_A}', 'USD', 'tp-kyb-alpha-1', 'THIRD_PARTY', 'kyb.check', '${PRICE_LIST_ID}', '${PRICE_ITEM_KYB}', 1, 32000000, 2500, 40000000, 40000000),
        ('${TENANT_B}', 'USD', 'tp-sms-beta-1', 'THIRD_PARTY', 'notify.sms', '${PRICE_LIST_ID}', '${PRICE_ITEM_SMS}', 1, 800000, 2500, 1000000, 1000000);
      RESET app.staff_id;
      RESET app.access_reason;
      RESET ROLE;
    `)

    // 1. Unfiltered snapshot returns real monthlyFeeLedger (no longer hardcoded [])
    const snap1 = parseWalletMeteringSnapshotPayload(await (await getWalletSnapshot(getReq())).json(), { currentRole: 'PLATFORM_ADMIN' })
    expect(snap1.ok).toBe(true)
    if (!snap1.ok) throw new Error('expected valid wallet snapshot')

    const kybFee1 = snap1.snapshot.monthlyFeeLedger.find((m) => m.channelCode === 'KYB_CHECK' && m.periodMonth === currentUtc8Month)
    expect(kybFee1).toBeDefined()
    expect(kybFee1?.advancedMinor).toBe(3200n)
    expect(kybFee1?.recoveredMinor).toBe(4000n)
    expect(kybFee1?.rateLimitCalibrationStatus).toBe('CALIBRATED')

    const smsFee1 = snap1.snapshot.monthlyFeeLedger.find((m) => m.channelCode === 'SMS' && m.periodMonth === currentUtc8Month)
    expect(smsFee1).toBeDefined()
    expect(smsFee1?.advancedMinor).toBe(80n)
    expect(smsFee1?.recoveredMinor).toBe(100n)

    // 2. Filtering by ?periodMonth=<current>&keyword=KYB_CHECK narrows monthlyFeeLedger, and ?periodMonth=2026-11 narrows reconciliationItems
    const decKyb = parseWalletMeteringSnapshotPayload(
      await (await getWalletSnapshot(getReq(`?periodMonth=${encodeURIComponent(currentUtc8Month)}&keyword=KYB_CHECK`))).json(),
      { currentRole: 'PLATFORM_ADMIN' },
    )
    if (!decKyb.ok) throw new Error('expected valid filtered snapshot')
    expect(decKyb.snapshot.monthlyFeeLedger).toHaveLength(1)
    expect(decKyb.snapshot.monthlyFeeLedger[0]?.channelCode).toBe('KYB_CHECK')

    const novOnly = parseWalletMeteringSnapshotPayload(await (await getWalletSnapshot(getReq('?periodMonth=2026-11'))).json(), {
      currentRole: 'PLATFORM_ADMIN',
    })
    if (!novOnly.ok) throw new Error('expected valid nov snapshot')
    expect(novOnly.snapshot.reconciliationItems.map((r) => r.periodMonth)).toEqual(['2026-11'])
    expect(novOnly.snapshot.monthlyFeeLedger).toHaveLength(0)

    // 3. Reverse the USD 40.00 KYB_CHECK usage entry -> recoveredMinor drops to 0 and flags RECALIBRATION_NEEDED
    const kybLedgerEntry = snap1.snapshot.ledgerEntries.find((e) => e.tenantShortRef === toShortEntityRef(TENANT_A, 'TNT') && e.entryType === 'USAGE_DEBIT')
    expect(kybLedgerEntry).toBeDefined()

    await signIn(INITIATOR, 'ops1@platform.test', 'PLATFORM_ADMIN')
    const revSubmit = await postAdjustment(
      postAdjustReq({
        actionType: 'REVERSAL',
        tenantId: TENANT_A,
        currency: 'USD',
        amountMinor: '4000',
        originalEntryId: kybLedgerEntry?.rawEntryId,
        reason: 'Upstream KYB registry timed out after billing',
        idempotencyKey: 'wlt-fee-reversal-kyb-0003',
      }),
    )
    expect(revSubmit.status).toBe(202)
    const revId = ((await revSubmit.json()) as { reviewId: string }).reviewId

    await signIn(APPROVER, 'admin@platform.test', 'PLATFORM_ADMIN')
    expect(
      (
        await postAdjustment(
          postAdjustReq({
            reviewId: revId,
            reviewReason: 'Confirmed upstream KYB timeout',
            totpCode: await nextApproverTotp(),
          }),
        )
      ).status,
    ).toBe(200)

    const snap2 = parseWalletMeteringSnapshotPayload(await (await getWalletSnapshot(getReq())).json(), { currentRole: 'PLATFORM_ADMIN' })
    if (!snap2.ok) throw new Error('expected valid post-reversal snapshot')
    const kybFee2 = snap2.snapshot.monthlyFeeLedger.find((m) => m.channelCode === 'KYB_CHECK' && m.periodMonth === currentUtc8Month)
    expect(kybFee2?.advancedMinor).toBe(3200n)
    expect(kybFee2?.recoveredMinor).toBe(0n)
    expect(kybFee2?.netPendingMinor).toBe(3200n)
    expect(kybFee2?.rateLimitCalibrationStatus).toBe('RECALIBRATION_NEEDED')

    // 4. QA tenant-restricted session scoped to TENANT_B sees only TENANT_B wallet, ledger, and fees (zero cross-tenant leakage)
    await signIn(QA_REVIEWER, 'qa@platform.test', 'REVIEWER', {
      sessionId: QA_SESSION_ID,
      staffRole: 'REVIEWER',
      qaTenantIds: [TENANT_B],
    })
    const qaRes = await getWalletSnapshot(getReq())
    expect(qaRes.status).toBe(200)
    const qaSnap = parseWalletMeteringSnapshotPayload(await qaRes.json(), { currentRole: 'REVIEWER' })
    if (!qaSnap.ok) throw new Error('expected valid QA snapshot')
    expect(qaSnap.snapshot.canWrite).toBe(false)
    expect(qaSnap.snapshot.tenants.map((t) => t.shortRef)).toEqual([toShortEntityRef(TENANT_B, 'TNT')])
    expect(qaSnap.snapshot.ledgerEntries.every((e) => e.tenantShortRef === toShortEntityRef(TENANT_B, 'TNT'))).toBe(true)
    expect(qaSnap.snapshot.reconciliationItems).toHaveLength(0)
    expect(qaSnap.snapshot.monthlyFeeLedger.map((m) => m.channelCode)).toEqual(['SMS'])
  })
})
