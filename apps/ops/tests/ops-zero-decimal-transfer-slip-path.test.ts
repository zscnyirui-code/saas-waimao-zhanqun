// A VND bank transfer from the merchant slip page to the ledger, with CNY as control, on real migrations:
// the merchant route stores what was typed, ops confirms it once, and another workspace gets nothing.
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as confirmRoute } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
import { GET as pending } from '../src/app/api/ops/wallet-metering/topups/route'
import { formatWalletMinorBalance } from '../src/app/tenant-directory/tenant-directory-model'
import {
  currencyDecimals,
  formatMinorCurrency,
  formatMinorToMajorInput,
  parseMajorDecimalToMinorBigInt,
} from '../src/app/wallet-metering/wallet-metering-model'
import { loadOpsTenantWallets } from '../src/server/ops-tenant-wallets'

// Admin modules are loaded at run time: a static import would make the ops type check compile admin's '@/...' paths
type Route = (request: Request) => Promise<Response>
type Member = { tenantId: string; userId: string; role: 'owner'; email: string }
type WalletCurrency = 'CNY' | 'VND'
type SlipModel = {
  validateTransferSlipDraft: (
    input: Record<string, unknown>,
  ) =>
    | { ok: true; payload: { amountMinorString: string; currency: string; payerAccountName: string; slipReferenceNo: string } }
    | { ok: false; fieldErrors: Record<string, string> }
  resolveWalletSummaryFromHttp: (status: number, payload: unknown) => { status: string; currency: WalletCurrency; availableMinor: bigint }
  formatMinorUnitsBigInt: (minor: bigint, currency: WalletCurrency, locale: 'en') => string
}
const admin = async <T>(file: string) => (await import(/* @vite-ignore */ fileURLToPath(new URL(`../../admin/src/app/${file}`, import.meta.url)))) as T
const { GET: summary } = await admin<{ GET: Route }>('api/wallet/summary/route.ts')
const { POST: submitSlip } = await admin<{ POST: Route }>('api/wallet/transfer-slips/route.ts')
const { formatMinorUnitsBigInt, resolveWalletSummaryFromHttp, validateTransferSlipDraft } = await admin<SlipModel>(
  'wallet/transfer-slip/transfer-slip-model.ts',
)
const { readBillingLedger } = await admin<{ readBillingLedger: (who: Member) => Promise<{ balanceCents: number | null; currency: string | null }> }>(
  'wallet/billing/billing-ledger-read.ts',
)
const { formatBillingCents } = await admin<{ formatBillingCents: (cents: number, locale: 'en', currency: string) => string }>(
  'wallet/billing/wallet-billing-model.ts',
)
const { readCostCapBalance } = await admin<{ readCostCapBalance: (who: Member) => Promise<{ currency: string; minor: bigint } | null> }>(
  'wallet/cost-cap/cost-cap-balance-read.ts',
)
const { formatHoldMinorAmount } = await admin<{ formatHoldMinorAmount: (minor: bigint, currency?: string | null) => string }>(
  'wallet/budget-overrun/wallet-budget-overrun-model.ts',
)

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined, session: null as unknown, db: null as unknown }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && state.cookie ? { name, value: state.cookie } : undefined) }),
}))
vi.mock('../../admin/src/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('../../admin/src/server/db', () => ({ getDb: async () => state.db }))

const uid = (n: number) => `0f5d0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OPS = uid(1)
const VN = { tenantId: uid(10), userId: uid(11) }
const CN = { tenantId: uid(20), userId: uid(21) }
const ORIGIN = 'http://ops.test'

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

const as = (who: typeof VN) => {
  state.session = { ...who, role: 'owner', email: 'owner@shop.test' }
}

const post = (body: unknown) =>
  new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Types an amount on the slip page and sends the body the workbench sends. */
async function slip(amountMajor: string, currency: WalletCurrency, reference: string) {
  const checked = validateTransferSlipDraft({
    amountMajor,
    currency,
    payerAccountName: 'Acme Trading',
    slipReferenceNo: reference,
    voucherFile: { name: 'slip.pdf', size: 1000, type: 'application/pdf' },
  })
  if (!checked.ok) throw new Error(JSON.stringify(checked.fieldErrors))
  const { amountMinorString, payerAccountName, slipReferenceNo } = checked.payload
  const res = await submitSlip(post({ amountMinor: amountMinorString, currency: checked.payload.currency, payerAccountName, slipReferenceNo }))
  return res.status
}

async function confirm(topupRef: string, body: Record<string, unknown>) {
  const res = await confirmRoute(post(body), { params: Promise.resolve({ topupRef }) })
  return { status: res.status, body: (await res.json()) as { deduplicated?: boolean } }
}

async function walletOf(who: typeof VN) {
  as(who)
  const res = await summary(new Request(`${ORIGIN}/api/wallet/summary`))
  const snapshot = resolveWalletSummaryFromHttp(res.status, await res.json())
  if (snapshot.status !== 'ready') throw new Error(snapshot.status)
  return snapshot
}

/** Read back as the merchant itself: app_user with row level security */
const rows = async (sql: string, who: { tenantId: string; userId: string }) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
    return (await tx.query<Record<string, string>>(sql)).rows
  })

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  state.db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'vnd-co', 'VN Co', 'VN Co', 'VN', 'lighting', '1.0', 'ACTIVE'), ($2, 'cny-co', 'CN Co', 'CN Co', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [VN.tenantId, CN.tenantId],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@staff.test', 'ops'), ($2, 'vn@shop.test', 'vn'), ($3, 'cn@shop.test', 'cn')`,
      [OPS, VN.userId, CN.userId],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')`, [OPS])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
      VN.tenantId,
      VN.userId,
      CN.tenantId,
      CN.userId,
    ])
  })
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  const staff: OpsStaffSession = { staffId: OPS, email: 'ops@staff.test', role: 'OPERATIONS', mfaVerified: true, iat: now - 5, exp: now + 3600 }
  state.cookie = await signOpsSession(staff, secret)
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('zero-decimal bank transfer, slip to ledger', () => {
  it('stores and credits exactly the typed amount, once, for the right workspace only', async () => {
    as(VN)
    expect(await slip('500000', 'VND', 'VN-REF-1')).toBe(201)
    as(CN)
    expect(await slip('1234.50', 'CNY', 'CN-REF-1')).toBe(201)
    // The VND page cannot open or credit anything in a CNY workspace
    expect(await slip('500000', 'VND', 'CN-REF-2')).toBe(409)

    const list = (await (await pending()).json()) as { topups: { topupRef: string; tenantId: string; currency: WalletCurrency & 'VND'; amountMinor: string }[] }
    const cases = [
      { who: VN, other: CN, currency: 'VND' as const, minor: '500000', micros: '500000000000', shown: 'VND 500,000' },
      { who: CN, other: VN, currency: 'CNY' as const, minor: '123450', micros: '1234500000', shown: 'CNY 1,234.50' },
    ]
    for (const c of cases) {
      const item = list.topups.find((t) => t.tenantId === c.who.tenantId)
      if (!item) throw new Error('missing pending topup')
      expect(item).toMatchObject({ currency: c.currency, amountMinor: c.minor })
      expect(formatMinorCurrency(BigInt(item.amountMinor), item.currency)).toBe(c.shown)
      // The ops panel prefills the amount field and sends it back parsed
      const typed = parseMajorDecimalToMinorBigInt(formatMinorToMajorInput(BigInt(item.amountMinor), item.currency), currencyDecimals(item.currency))
      if (!typed.ok) throw new Error('prefill does not parse')
      const body = { tenantId: c.who.tenantId, bankReference: `BANK-${c.currency}`, amountMinor: typed.minor.toString(), reason: 'matched bank statement' }

      expect((await confirm(item.topupRef, { ...body, tenantId: c.other.tenantId })).status).toBe(404)
      expect((await confirm(item.topupRef, body)).body.deduplicated).toBe(false)
      expect((await confirm(item.topupRef, body)).body.deduplicated).toBe(true)

      expect(await rows('SELECT status, currency, amount_minor::text AS amount FROM topup', c.who)).toEqual([
        { status: 'CREDITED', currency: c.currency, amount: c.minor },
      ])
      expect(await rows('SELECT kind, amount_micros::text AS amount FROM wallet_ledger', c.who)).toEqual([{ kind: 'TOPUP', amount: c.micros }])
      expect(await rows('SELECT currency FROM wallet', c.who)).toEqual([{ currency: c.currency }])
      const wallet = await walletOf(c.who)
      expect(wallet).toMatchObject({ currency: c.currency, availableMinor: BigInt(c.minor) })
      expect(formatMinorUnitsBigInt(wallet.availableMinor, wallet.currency, 'en')).toBe(c.shown)
      // The billing and cost-cap pages read the same money their own way
      const member = { ...c.who, role: 'owner' as const, email: 'owner@shop.test' }
      const billing = await readBillingLedger(member)
      expect(formatBillingCents(billing.balanceCents ?? -1, 'en', billing.currency ?? '')).toBe(c.currency === 'VND' ? 'VND 500,000.00' : c.shown)
      const cap = await readCostCapBalance(member)
      expect(cap?.minor).toBe(BigInt(c.minor))
      // The ops tenant pages are fed hundredths of the unit for every currency, VND included
      const ops = await globalForOpsDb.__platformOpsDb
      if (!ops) throw new Error('no ops db')
      const wallets = await ops.asPlatform({ staffId: OPS, reason: 'read tenant wallets' }, (tx) => loadOpsTenantWallets(tx, [c.who.tenantId]))
      const listed = wallets.get(c.who.tenantId)
      expect(formatWalletMinorBalance(BigInt(listed?.balanceMinor ?? '-1'), c.currency)).toBe(c.currency === 'VND' ? 'VND 500,000.00' : c.shown)
      if (c.currency === 'VND') expect(formatHoldMinorAmount(cap?.minor ?? 0n, cap?.currency)).toBe(c.shown)
    }
  })
})
