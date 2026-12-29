// OPS money requests can be withdrawn or refused, and merchants are found by any of their codes.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { GET as walletSnapshot } from '../src/app/api/ops/wallet-metering/route'
import { OPS_SESSION_COOKIE, type StaffRole, signOpsSession } from '../src/server/staff-session'

const ORIGIN = 'https://ops.residential-agent.com'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const TENANT_A = 'a3000000-0000-4000-8000-000000000001'
const TENANT_B = 'a3000000-0000-4000-8000-000000000002'
const USAGE_ID = 'c3000000-0000-4000-8000-000000000001'
const REPORT_ID = 'd3000000-0000-4000-8000-000000000001'
const LETTER_ID = 'd3000000-0000-4000-8000-000000000002'
const LETTER_REJECT_ID = 'd3000000-0000-4000-8000-000000000003'

const STAFF = {
  initiator: { id: 'e3000000-0000-4000-8000-000000000001', email: 'initiator@example.test', role: 'PLATFORM_ADMIN' },
  approver: { id: 'e3000000-0000-4000-8000-000000000002', email: 'approver@example.test', role: 'PLATFORM_ADMIN' },
  support: { id: 'e3000000-0000-4000-8000-000000000003', email: 'support@example.test', role: 'SUPPORT' },
  finance: { id: 'e3000000-0000-4000-8000-000000000004', email: 'finance@example.test', role: 'FINANCE_OPS' },
  qa: { id: 'e3000000-0000-4000-8000-000000000005', email: 'qa-reader@example.test', role: 'REVIEWER' },
} as const satisfies Record<string, { id: string; email: string; role: StaffRole }>
type StaffName = keyof typeof STAFF

const { dbMock, cookie } = vi.hoisted(() => ({ dbMock: vi.fn(), cookie: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`redirect ${target}`)
  },
  usePathname: () => '/',
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

type Json = Record<string, unknown>
type Reply = { readonly status: number; readonly body: Json }
type RouteModule = { POST?: (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response> }

const signingKey = randomBytes(32).toString('hex')
const gatePassword = randomBytes(20).toString('hex')
const totpKey = new Map<StaffName, string>()
let fx: TestDb

const ADJUSTMENTS = 'wallet-metering/adjustments'

/** Loaded on demand so that a missing route fails the test that needs it, by name, instead of the whole file. */
async function call(route: string, body: Json, params: Record<string, string> = {}): Promise<Reply> {
  const file = new URL(`../src/app/api/ops/${route}/route.ts`, import.meta.url)
  if (!existsSync(file)) throw new Error(`No server route: POST /api/ops/${route}`)
  const mod = (await import(/* @vite-ignore */ fileURLToPath(file))) as RouteModule
  if (!mod.POST) throw new Error(`Route has no POST handler: /api/ops/${route}`)
  const path = Object.entries(params).reduce((p, [k, v]) => p.replace(`[${k}]`, encodeURIComponent(v)), route)
  const response = await mod.POST(
    new Request(`${ORIGIN}/api/ops/${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  )
  return { status: response.status, body: (await response.json()) as Json }
}

async function signIn(name: StaffName): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  const { id, email, role } = STAFF[name]
  cookie.value = await signOpsSession({ staffId: id, email, role, staffRole: role, mfaVerified: true, iat: now, exp: now + 3600 }, signingKey)
}

async function rows<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id',$1,true), set_config('app.access_reason','acceptance fixture and checks',true)", [SYSTEM_STAFF])
    return (await tx.query<T>(sql, [...params])).rows
  })
}

/** A code the staff member's own authenticator would show now, with the replay marker cleared so that tests do not wait 30 s. */
async function totpFor(name: StaffName): Promise<string> {
  // auth_factor has forced row security: only the staff member's own app_auth context can update the row.
  const reset = await createEntryDb(fx.appDriver, 'ops').asAuth({ userId: STAFF[name].id }, (tx) =>
    tx.query("UPDATE auth_factor SET sign_count = 0, last_used_at = NULL WHERE user_id = $1 AND kind = 'TOTP' RETURNING id", [STAFF[name].id]),
  )
  expect(reset.rows, `authenticator reset for ${name}`).toHaveLength(1)
  return computeOpsStaffTotpCodeAt(totpKey.get(name) ?? '')
}

interface LedgerRow extends Record<string, unknown> {
  id: string
  kind: string
  amount_micros: string
  staff_id: string | null
  reverses_entry_id: string | null
}
const ledger = (tenantId: string) =>
  rows<LedgerRow>('SELECT id::text, kind, amount_micros::text, staff_id::text, reverses_entry_id::text FROM wallet_ledger WHERE tenant_id = $1 ORDER BY seq', [
    tenantId,
  ])
const _balance = async (tenantId: string) =>
  (await rows<{ b: string }>('SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1', [tenantId]))[0]?.b

async function readWallet(): Promise<Record<'tenants' | 'ledgerEntries' | 'pendingReviews' | 'reconciliationItems', Json[]>> {
  const response = await walletSnapshot()
  expect(response.status).toBe(200)
  return await response.json()
}

let sequence = 0
const nextKey = (label: string) => `qa-${label}-${String((sequence += 1)).padStart(12, '0')}`

/** First person submits; returns the id of the item waiting for the second person. */
async function submit(body: Json): Promise<string> {
  await signIn('initiator')
  const reply = await call(ADJUSTMENTS, body)
  expect(reply).toMatchObject({ status: 202, body: { status: 'PENDING_REVIEW' } })
  expect(reply.body.reviewId).toEqual(expect.any(String))
  return String(reply.body.reviewId)
}
/** Second person approves with a code from their own authenticator. */
async function approve(reviewId: string, by: StaffName = 'approver', over: Json = {}): Promise<Reply> {
  await signIn(by)
  return call(ADJUSTMENTS, { reviewId, reviewReason: 'Checked the original documents independently', totpCode: await totpFor(by), ...over })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', signingKey)
  vi.stubEnv('ACCESS_GATE_PASSWORD', gatePassword)
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', STAFF.qa.email)
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_A)
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const db = createEntryDb(fx.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  for (const { id, email, role } of Object.values(STAFF)) {
    await rows('INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,$2,now())', [id, email])
    await rows('INSERT INTO staff_account(user_id,role) VALUES ($1,$2)', [id, role])
  }
  for (const name of ['initiator', 'approver', 'qa'] as const) {
    const bundle = generateOpsStaffTotpProvisioningBundle(STAFF[name].email)
    totpKey.set(name, bundle.base32Key)
    await enrollOpsStaffTotpFactorInDb(db, { staffId: STAFF[name].id, base32Key: bundle.base32Key })
  }
  for (const [id, slug] of [
    [TENANT_A, 'wallet-alpha'],
    [TENANT_B, 'wallet-beta'],
  ]) {
    await rows(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$2,$2,'MY','lighting','1.0','ACTIVE')",
      [id, slug],
    )
    await rows("INSERT INTO wallet(tenant_id,currency) VALUES ($1,'USD')", [id])
  }
  // One provider and model on one day: we recorded 1.05 USD, the provider billed 1.00 USD, so the difference is 5%.
  await rows(
    "INSERT INTO model_endpoint(key,provider,model,base_url,hosting,data_region) VALUES ('qa-model-sg','qa-vendor','qa-model','https://model.example.test/v1','VENDOR','SG')",
  )
  await rows(
    "INSERT INTO cost_daily(day,tenant_id,cost_item,task_key,model_code,quantity,cost_micros) VALUES ('2026-12-15',$1,'MODEL','site.patch','qa-model-sg',1050,1050000)",
    [TENANT_A],
  )
  await rows(
    "INSERT INTO provider_usage_daily(id,day,provider,model,input_tokens,cost_micros,report_ref) VALUES ($1,'2026-12-15','qa-vendor','qa-model',1000,1000000,'qa-report-1')",
    [USAGE_ID],
  )
  await rows(
    "INSERT INTO abuse_report(id,tenant_id,source,category,target_url,description) VALUES ($1,$2,'STAFF','COPYRIGHT','https://wallet-alpha.example.test/p/1','Copied product photographs')",
    [REPORT_ID, TENANT_A],
  )
  for (const [id, ref] of [
    [LETTER_ID, 'AUTH-QA-1'],
    [LETTER_REJECT_ID, 'AUTH-QA-2'],
  ]) {
    await rows(
      "INSERT INTO official_request(id,tenant_id,authority,jurisdiction,request_type,reference_no,received_via,summary,notification_prohibited) VALUES ($1,$2,'QA Test Authority','MY','DATA_DISCLOSURE',$3,'POST','Asks for basic account data',true)",
      [id, TENANT_A, ref],
    )
  }
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

const grant = (over: Json = {}): Json => ({
  actionType: 'COMPENSATION_GRANT',
  tenantId: TENANT_A,
  currency: 'USD',
  amountMicros: '39276',
  reason: 'Refund of one AI charge',
  idempotencyKey: nextKey('close'),
  ...over,
})
const close = (reviewId: string, over: Json = {}) => call(ADJUSTMENTS, { reviewId, decision: 'CLOSE', reviewReason: 'Entered by mistake', ...over })
const queued = async () => (await readWallet()).pendingReviews.map((r) => r.reviewId)

describe('closing a money request', () => {
  it.each([
    ['the requester withdraws it', 'initiator'],
    ['a second person refuses it', 'approver'],
  ] as const)('%s, and it can never be executed', async (_name, who) => {
    const body = grant()
    const reviewId = await submit(body)
    const before = await ledger(TENANT_A)
    await signIn(who)
    expect((await close(reviewId, { reviewReason: ' ' })).status).toBe(400)
    expect(await close(reviewId)).toMatchObject({ status: 200, body: { status: 'REVOKED' } })
    expect(await queued()).not.toContain(reviewId)
    expect((await approve(reviewId)).status).toBe(409)
    await signIn(who)
    expect((await close(reviewId)).status).toBe(409)
    // the same form sent again must not report a request that is waiting
    await signIn('initiator')
    expect((await call(ADJUSTMENTS, body)).status).toBe(409)
    expect(await ledger(TENANT_A)).toEqual(before)
    const audit = await rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE actor_id = $1 AND action = 'wallet.adjustment_close' AND target_id = $2 AND tenant_id IS NULL",
      [STAFF[who].id, reviewId],
    )
    expect(audit[0]?.n).toBe('1')
  })

  it('works for a bank credit and a free limit change, and frees the bank reference', async () => {
    const credit = {
      actionType: 'MANUAL_CREDIT',
      tenantId: TENANT_A,
      currency: 'USD',
      amountMinor: '100',
      externalReferenceId: 'BANK-CLOSE',
      reason: 'Transfer received',
    }
    const cap = { actionType: 'FREE_QUOTA_CAP_ADJUST', tenantId: TENANT_A, quotaCapUnits: '200000', reason: 'Trade fair season' }
    for (const body of [credit, cap]) {
      const reviewId = await submit({ ...body, idempotencyKey: nextKey('any') })
      await signIn('approver')
      expect((await close(reviewId)).status).toBe(200)
    }
    await submit({ ...credit, idempotencyKey: nextKey('again') })
  })
})

describe('search by the codes a merchant has', () => {
  it('finds the workspace on wallets and metering and on support tickets', async () => {
    const { makeShortCode } = await import('../../admin/src/app/settings/verification/verification-model')
    const { readOpsWalletMeteringSnapshotPayload } = await import('../src/server/ops-wallet-metering-snapshot')
    const { listOpsTicketsFromDb } = await import('../src/server/ops-ticket-list')
    const db = createEntryDb(fx.appDriver, 'ops')
    const staff = { staffId: STAFF.initiator.id, email: STAFF.initiator.email, staffRole: STAFF.initiator.role } as never
    await rows("INSERT INTO ticket(tenant_id,category,source,subject) VALUES ($1,'GENERAL','STAFF','Printer question')", [TENANT_A])
    const code = (await rows<{ c: string }>('SELECT remittance_code AS c FROM wallet WHERE tenant_id = $1', [TENANT_A]))[0]?.c ?? ''
    for (const q of [makeShortCode(TENANT_A, 'TNT'), makeShortCode(TENANT_A, 'WSP'), makeShortCode(TENANT_A, 'ORG').toLowerCase(), code]) {
      const found = await readOpsWalletMeteringSnapshotPayload(db, { staff, keyword: q })
      expect(
        found.tenants.map((t) => t.tenantId),
        q,
      ).toEqual([TENANT_A])
      const tickets = await listOpsTicketsFromDb(db, { q, page: 1, staffId: STAFF.initiator.id })
      expect(
        tickets.items.map((t) => t.subject),
        q,
      ).toEqual(['Printer question'])
    }
  })
})
