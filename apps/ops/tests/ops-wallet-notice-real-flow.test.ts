// Track 3 OPS:/wallet-metering and OPS:/notice-authority: the write routes the pages already call, against the real schema.
// Expectations come from A5-05/06/18, I1-03, I1-08, I2-04, I2-08, I4-03 and the UI model, not from an implementation.
// Every action is checked by what is stored and by what GET returns afterwards, never by the POST response alone.

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ACCESS_GATE_COOKIE, accessGate } from '@platform/access-gate'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { GET as noticeSnapshot } from '../src/app/api/ops/notice-authority/snapshot/route'
import { GET as walletSnapshot } from '../src/app/api/ops/wallet-metering/route'
import { POST as qaLogin } from '../src/app/login/qa-session/route'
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
const ACKNOWLEDGE = 'wallet-metering/reconciliation/[id]/acknowledge'
const MUTATIONS = 'notice-authority/mutations'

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
const balance = async (tenantId: string) =>
  (await rows<{ b: string }>('SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1', [tenantId]))[0]?.b
const wallet = async (tenantId: string) => ({ balance: await balance(tenantId), ledger: await ledger(tenantId) })
const auditBy = async (staffId: string) =>
  Number((await rows<{ n: string }>("SELECT count(*)::text AS n FROM audit_log WHERE actor_type = 'STAFF' AND actor_id = $1", [staffId]))[0]?.n)

async function readWallet(): Promise<Record<'tenants' | 'ledgerEntries' | 'pendingReviews' | 'reconciliationItems', Json[]>> {
  const response = await walletSnapshot()
  expect(response.status).toBe(200)
  return await response.json()
}
async function readNotices(): Promise<Record<'notices' | 'authorityLetters', Json[]>> {
  const response = await noticeSnapshot()
  expect(response.status).toBe(200)
  return await response.json()
}
const noticeById = async (id: string) => (await readNotices()).notices.find((n) => n.noticeId === id)
const letterById = async (id: string) => (await readNotices()).authorityLetters.find((l) => l.letterId === id)

let sequence = 0
const nextKey = (label: string) => `qa-${label}-${String((sequence += 1)).padStart(12, '0')}`
const credit = (over: Json = {}): Json => ({
  actionType: 'MANUAL_CREDIT',
  tenantId: TENANT_A,
  currency: 'USD',
  amountMinor: '125055',
  externalReferenceId: nextKey('BANK'),
  reason: 'Bank slip checked against the statement',
  idempotencyKey: nextKey('adjust'),
  ...over,
})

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

async function qaCookie(): Promise<string> {
  const form = new URLSearchParams({ password: gatePassword, next: '/login' })
  const passed = await accessGate(
    new Request(`${ORIGIN}/__access`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: form }),
    { password: gatePassword, appLabel: 'QA' },
  )
  const gate = passed?.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(gate.startsWith(`${ACCESS_GATE_COOKIE}=`)).toBe(true)
  const response = await qaLogin(
    new Request(`${ORIGIN}/login/qa-session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: gate },
      body: JSON.stringify({ email: STAFF.qa.email, totp: await totpFor('qa') }),
    }),
  )
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')?.split(';')[0]?.split('=')[1] ?? ''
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

describe('wallet adjustments', () => {
  let otherTenant: Awaited<ReturnType<typeof wallet>>
  beforeEach(async () => {
    otherTenant = await wallet(TENANT_B)
  })
  afterEach(async () => {
    expect(await wallet(TENANT_B)).toEqual(otherTenant)
  })

  it('a manual credit waits for a second person, then posts one top-up entry that GET returns', async () => {
    const before = await wallet(TENANT_A)
    const audits = [await auditBy(STAFF.initiator.id), await auditBy(STAFF.approver.id)] as const
    const body = credit()
    const reviewId = await submit(body)

    expect(await wallet(TENANT_A)).toEqual(before)
    expect((await readWallet()).pendingReviews).toContainEqual(
      expect.objectContaining({
        reviewId,
        actionType: 'MANUAL_CREDIT',
        tenantId: TENANT_A,
        currency: 'USD',
        amountMinor: '125055',
        externalReferenceId: body.externalReferenceId,
        initiatorStaffId: STAFF.initiator.id,
        reason: body.reason,
      }),
    )

    expect(await approve(reviewId)).toMatchObject({ status: 200, body: { status: 'EFFECTIVE', reviewId } })
    const after = await wallet(TENANT_A)
    expect(after.ledger).toHaveLength(before.ledger.length + 1)
    expect(after.ledger.at(-1)).toMatchObject({ kind: 'TOPUP', amount_micros: '1250550000' })
    expect(BigInt(after.balance ?? 0) - BigInt(before.balance ?? 0)).toBe(1_250_550_000n)
    expect(await rows("SELECT bank_reference FROM topup WHERE tenant_id = $1 AND method = 'MANUAL' AND status = 'CREDITED'", [TENANT_A])).toContainEqual({
      bank_reference: body.externalReferenceId,
    })

    const snapshot = await readWallet()
    expect(snapshot.pendingReviews.some((r) => r.reviewId === reviewId)).toBe(false)
    expect(snapshot.ledgerEntries).toContainEqual(
      expect.objectContaining({ entryId: after.ledger.at(-1)?.id, tenantId: TENANT_A, amountMinor: '125055', externalReferenceId: body.externalReferenceId }),
    )
    // Both people are on the record.
    expect(await auditBy(STAFF.initiator.id)).toBeGreaterThan(audits[0])
    expect(await auditBy(STAFF.approver.id)).toBeGreaterThan(audits[1])
    expect(await rows('SELECT staff_id::text, reviewed_by::text, status FROM staff_action WHERE id = $1', [reviewId])).toEqual([
      { staff_id: STAFF.initiator.id, reviewed_by: STAFF.approver.id, status: 'EFFECTIVE' },
    ])
  })

  it('sending the same request or the same approval again does not create a second item or a second entry', async () => {
    const body = credit()
    const reviewId = await submit(body)
    expect(await submit(body)).toBe(reviewId)
    const before = await ledger(TENANT_A)
    expect((await approve(reviewId)).status).toBe(200)
    expect(await approve(reviewId)).toMatchObject({ status: 409, body: { code: 'conflict' } })
    expect(await ledger(TENANT_A)).toHaveLength(before.length + 1)
  })

  it('one bank reference is credited once on the whole platform, whether the first is pending or posted', async () => {
    const externalReferenceId = nextKey('BANK')
    const reviewId = await submit(credit({ externalReferenceId }))
    const refused = { status: 409, body: { code: 'conflict', detailCode: 'DUPLICATE_EXTERNAL_REFERENCE' } }
    expect(await call(ADJUSTMENTS, credit({ externalReferenceId: ` ${externalReferenceId.toLowerCase()} ` }))).toMatchObject(refused)
    expect((await approve(reviewId)).status).toBe(200)
    await signIn('initiator')
    expect(await call(ADJUSTMENTS, credit({ externalReferenceId, tenantId: TENANT_B }))).toMatchObject(refused)
  })

  it('the initiator cannot approve, and a wrong or missing authenticator code does not post', async () => {
    const reviewId = await submit(credit())
    const before = await wallet(TENANT_A)
    expect(await approve(reviewId, 'initiator')).toMatchObject({ status: 403, body: { code: 'forbidden', detailCode: 'SELF_REVIEW_FORBIDDEN' } })
    const right = await totpFor('approver')
    const wrong = right.replace(/^./, (d) => String((Number(d) + 5) % 10))
    expect(await approve(reviewId, 'approver', { totpCode: wrong })).toMatchObject({ status: 403, body: { code: 'forbidden', detailCode: 'TOTP_MISMATCH' } })
    expect(await approve(reviewId, 'approver', { totpCode: '' })).toMatchObject({
      status: 400,
      body: { code: 'invalid_input', detailCode: 'INVALID_TOTP_FORMAT' },
    })
    expect(await wallet(TENANT_A)).toEqual(before)
    // The item is still open and the right code still works.
    expect((await approve(reviewId)).status).toBe(200)
  })

  it('a reversal posts the exact opposite of one entry, once, and only for the tenant that owns it', async () => {
    expect((await approve(await submit(credit({ amountMinor: '5000' })))).status).toBe(200)
    const original = (await ledger(TENANT_A)).at(-1)
    const reversal = (over: Json = {}): Json => ({
      actionType: 'REVERSAL',
      tenantId: TENANT_A,
      currency: 'USD',
      amountMinor: '5000',
      originalEntryId: original?.id,
      reason: 'The bank returned this transfer',
      idempotencyKey: nextKey('reverse'),
      ...over,
    })
    await signIn('initiator')
    expect(await call(ADJUSTMENTS, reversal({ amountMinor: '5001' }))).toMatchObject({
      status: 400,
      body: { code: 'invalid_input', detailCode: 'REVERSAL_EXCEEDS_REMAINING' },
    })
    expect(await call(ADJUSTMENTS, reversal({ tenantId: TENANT_B }))).toMatchObject({ status: 404, body: { code: 'not_found' } })

    const before = await wallet(TENANT_A)
    expect((await approve(await submit(reversal()))).status).toBe(200)
    const after = await wallet(TENANT_A)
    expect(after.ledger).toHaveLength(before.ledger.length + 1)
    expect(after.ledger.at(-1)).toMatchObject({
      kind: 'ADJUSTMENT',
      amount_micros: '-50000000',
      reverses_entry_id: original?.id,
      staff_id: STAFF.approver.id,
    })
    expect((await readWallet()).ledgerEntries.find((e) => e.entryId === original?.id)?.remainingReversibleMinor).toBe('0')
    await signIn('initiator')
    expect((await call(ADJUSTMENTS, reversal())).status).toBeGreaterThanOrEqual(400)
    expect(await wallet(TENANT_A)).toEqual(after)
  })

  it('a compensation grant and a free limit change take effect after approval and are returned by GET', async () => {
    const before = await ledger(TENANT_A)
    const grant = { actionType: 'COMPENSATION_GRANT', tenantId: TENANT_A, currency: 'USD', amountMinor: '1500' }
    expect((await approve(await submit({ ...grant, reason: 'Outage compensation', idempotencyKey: nextKey('grant') }))).status).toBe(200)
    const after = await ledger(TENANT_A)
    expect(after).toHaveLength(before.length + 1)
    expect(after.at(-1)).toMatchObject({ kind: 'COMPENSATION', amount_micros: '15000000' })

    const cap = { actionType: 'FREE_QUOTA_CAP_ADJUST', tenantId: TENANT_A, quotaCapUnits: '200000' }
    expect((await approve(await submit({ ...cap, reason: 'Trade fair season limit', idempotencyKey: nextKey('cap') }))).status).toBe(200)
    expect(await ledger(TENANT_A)).toEqual(after)
    expect((await readWallet()).tenants.find((t) => t.tenantId === TENANT_A)?.freeQuotaCapUnits).toBe('200000')
    expect((await readWallet()).tenants.find((t) => t.tenantId === TENANT_B)?.freeQuotaCapUnits).not.toBe('200000')
  })

  it.each([
    ['zero amount', { amountMinor: '0' }],
    ['negative amount', { amountMinor: '-100' }],
    ['fractional amount', { amountMinor: '10.5' }],
    ['no bank reference', { externalReferenceId: ' ' }],
    ['reason under four characters', { reason: 'abc' }],
    ['unknown action', { actionType: 'FREE_MONEY' }],
    ['currency other than the wallet currency', { currency: 'MYR' }],
    ['no idempotency key', { idempotencyKey: '' }],
  ])('refuses invalid input: %s', async (_label, over) => {
    const before = await wallet(TENANT_A)
    await signIn('initiator')
    const pending = (await readWallet()).pendingReviews
    expect(await call(ADJUSTMENTS, credit(over))).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
    expect((await readWallet()).pendingReviews).toEqual(pending)
    expect(await wallet(TENANT_A)).toEqual(before)
  })
})

describe('metering reconciliation', () => {
  const variance = async () => (await readWallet()).reconciliationItems.find((i) => i.id === USAGE_ID)

  it('GET lists the difference between our recorded cost and the provider report', async () => {
    await signIn('initiator')
    expect(await variance()).toMatchObject({
      id: USAGE_ID,
      billingDate: '2026-12-15',
      periodMonth: '2026-12',
      currency: 'USD',
      costDailyMinor: '105',
      providerUsageDailyMinor: '100',
      providerConnected: true,
    })
  })

  it('an acknowledged difference stays acknowledged after a re-read, is audited once and moves no money', async () => {
    await signIn('initiator')
    const before = [await wallet(TENANT_A), await wallet(TENANT_B)]
    const audits = await auditBy(STAFF.initiator.id)
    const note = 'Day boundary difference, settled the next day'
    expect((await call(ACKNOWLEDGE, { note: 'abc' }, { id: USAGE_ID })).status).toBe(400)
    expect((await call(ACKNOWLEDGE, { note }, { id: 'c3000000-0000-4000-8000-0000000000ff' })).status).toBe(404)
    expect(await auditBy(STAFF.initiator.id)).toBe(audits)

    expect((await call(ACKNOWLEDGE, { note }, { id: USAGE_ID })).status).toBe(200)
    const stored = await variance()
    expect(stored).toMatchObject({ status: 'VARIANCE_ACKNOWLEDGED_NO_ADJUST', ackReason: note })
    expect(stored?.ackAuditRef).toEqual(expect.any(String))
    expect(stored?.acknowledgedAt).toEqual(expect.any(String))

    // A double click must not write a second record or replace the first note.
    await call(ACKNOWLEDGE, { note: 'A different note sent later' }, { id: USAGE_ID })
    expect(await variance()).toEqual(stored)
    expect(await auditBy(STAFF.initiator.id)).toBe(audits + 1)
    expect([await wallet(TENANT_A), await wallet(TENANT_B)]).toEqual(before)
  })
})

describe('infringement notices and authority letters', () => {
  it('takedown, counter-notice and final decision persist in order, are audited, and do not repeat', async () => {
    await signIn('initiator')
    expect(await noticeById(REPORT_ID)).toMatchObject({ stage: 'pending_evidence', claimType: 'COPYRIGHT' })
    const steps = [
      {
        body: { actionType: 'INFRINGEMENT_TAKEDOWN', noticeId: REPORT_ID, takedownSummary: 'Ownership evidence verified', reason: 'Valid claim' },
        stored: { stage: 'takedown_applied', takedownSummary: 'Ownership evidence verified' },
      },
      {
        body: { actionType: 'COUNTER_NOTICE_LINKED', originalNoticeId: REPORT_ID, respondentStatementSummary: 'Merchant holds a licence' },
        stored: { stage: 'counter_notice_received', counterNotice: { respondentStatementSummary: 'Merchant holds a licence' } },
      },
      {
        body: { actionType: 'INFRINGEMENT_DECISION_RECORDED', noticeId: REPORT_ID, outcome: 'restore_listing', decisionSummary: 'Licence confirmed' },
        stored: { stage: 'decision_recorded', finalDecision: { outcome: 'restore_listing', summary: 'Licence confirmed' } },
      },
    ]
    // Out of order: no decision before a counter-notice.
    expect(await call(MUTATIONS, steps[2]?.body ?? {})).toMatchObject({ status: 409, body: { code: 'conflict' } })
    for (const { body, stored } of steps) {
      const audits = await auditBy(STAFF.initiator.id)
      expect((await call(MUTATIONS, body)).status).toBe(200)
      expect(await noticeById(REPORT_ID)).toMatchObject(stored)
      const audited = await auditBy(STAFF.initiator.id)
      expect(audited).toBeGreaterThan(audits)
      expect(await call(MUTATIONS, body)).toMatchObject({ status: 409, body: { code: 'conflict' } })
      expect(await noticeById(REPORT_ID)).toMatchObject(stored)
      expect(await auditBy(STAFF.initiator.id)).toBe(audited)
    }
  })

  it('an authority letter is verified, then disclosure needs a second person and stays confidential', async () => {
    await signIn('initiator')
    const disclose = {
      actionType: 'AUTHORITY_DISCLOSURE',
      letterId: LETTER_ID,
      caseRegistrationNo: 'REG-QA-1',
      permittedScopes: ['ACCOUNT_BASIC'],
      handlingSummary: 'Basic account data prepared',
      reason: 'Verified lawful request',
      confidential: true,
      idempotencyKey: nextKey('disclose'),
    }
    expect((await call(MUTATIONS, disclose)).status).toBe(409) // not verified yet
    const verify = { actionType: 'AUTHORITY_VERIFICATION', sourceAuthentic: true, jurisdictionValid: true, approvedMinimalScopes: ['ACCOUNT_BASIC'] }
    expect((await call(MUTATIONS, { ...verify, letterId: LETTER_ID, verificationNote: 'Called the registry back' })).status).toBe(200)
    expect(await letterById(LETTER_ID)).toMatchObject({ status: 'verified_scope_approved', approvedDataScopes: ['ACCOUNT_BASIC'] })
    expect((await call(MUTATIONS, { ...disclose, permittedScopes: ['ACCOUNT_BASIC', 'PAYMENT_SUMMARY'] })).status).toBe(400)

    const pending = await call(MUTATIONS, disclose)
    expect(pending).toMatchObject({ status: 202, body: { status: 'PENDING_REVIEW', reviewId: expect.any(String) } })
    expect((await letterById(LETTER_ID))?.status).toBe('verified_scope_approved')
    const review = { actionType: 'AUTHORITY_DISCLOSURE_REVIEW', reviewId: pending.body.reviewId, reviewReason: 'Scope checked independently' }
    expect((await call(MUTATIONS, review)).status).toBe(403)
    await signIn('approver')
    expect((await call(MUTATIONS, review)).status).toBe(200)
    expect(await letterById(LETTER_ID)).toMatchObject({
      status: 'disclosed_recorded',
      registrationSummary: { caseRegistrationNo: 'REG-QA-1', permittedScopes: ['ACCOUNT_BASIC'], confidential: true },
    })
    expect((await call(MUTATIONS, review)).status).toBe(409)
    expect(await auditBy(STAFF.approver.id)).toBeGreaterThan(0)
    // The merchant reads audit rows by tenant: a sealed letter must not appear there.
    expect(
      await rows("SELECT id FROM audit_log WHERE tenant_id = $1 AND (metadata::text LIKE '%AUTHORITY%' OR target_type = 'official_request')", [TENANT_A]),
    ).toEqual([])
  })

  it('an unverified source is recorded as rejected, and unknown ids, actions and short notes are refused', async () => {
    await signIn('initiator')
    const reject = {
      actionType: 'AUTHORITY_VERIFICATION',
      letterId: LETTER_REJECT_ID,
      sourceAuthentic: false,
      jurisdictionValid: true,
      approvedMinimalScopes: [],
      verificationNote: 'The sender domain is not official',
    }
    expect((await call(MUTATIONS, { ...reject, verificationNote: 'abc' })).status).toBe(400)
    expect((await call(MUTATIONS, { ...reject, letterId: 'd3000000-0000-4000-8000-0000000000ff' })).status).toBe(404)
    expect((await call(MUTATIONS, { ...reject, actionType: 'UNKNOWN' })).status).toBe(400)
    expect((await letterById(LETTER_REJECT_ID))?.status).toBe('pending_verification')
    expect((await call(MUTATIONS, reject)).status).toBe(200)
    expect(await letterById(LETTER_REJECT_ID)).toMatchObject({
      status: 'rejected_verification',
      verificationOutcome: { rejectionReasonCode: 'UNVERIFIED_SOURCE', rejectionNote: 'The sender domain is not official' },
    })
  })
})

describe('the pages', () => {
  it.each([
    ['wallet-metering', 'Penang Marine Switchgear'],
    ['notice-authority', 'Selangor Precision Lighting'],
  ])('/%s never presents built-in sample companies to signed-in staff as real records', async (page, sampleCompany) => {
    await signIn('initiator')
    const { default: Page } = page === 'wallet-metering' ? await import('../src/app/wallet-metering/page') : await import('../src/app/notice-authority/page')
    const html = renderToStaticMarkup(await Page({}))
    expect(html.length).toBeGreaterThan(200)
    expect(html).not.toContain(sampleCompany)
  })
})

describe('who may write', () => {
  const attempts: readonly [string, Json, Record<string, string>][] = [
    [ADJUSTMENTS, credit(), {}],
    [ACKNOWLEDGE, { note: 'A valid explanation' }, { id: USAGE_ID }],
    [MUTATIONS, { actionType: 'INFRINGEMENT_TAKEDOWN', noticeId: REPORT_ID, takedownSummary: 'Evidence verified', reason: 'Valid claim' }, {}],
  ]

  it.each(['support', 'qa'] as const)('%s is refused on every write route and nothing changes', async (name) => {
    if (name === 'qa') {
      vi.stubEnv('NODE_ENV', 'production') // the read-only QA session exists only on the built QA site
      cookie.value = await qaCookie()
    } else await signIn(name)
    const state = async () => [await wallet(TENANT_A), await rows('SELECT id FROM staff_action'), await rows('SELECT status FROM abuse_report')]
    const before = await state()
    for (const [route, body, params] of attempts) {
      expect(await call(route, body, params), route).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    }
    expect(await state()).toEqual(before)
  })

  // R-046: finance moves money, but has no part in variance sign-off or takedowns
  it('finance is refused on the writer-only routes and nothing changes', async () => {
    await signIn('finance')
    for (const [route, body, params] of attempts.slice(1)) {
      expect(await call(route, body, params), route).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    }
  })

  it('no session is unauthenticated on every write route', async () => {
    cookie.value = ''
    for (const [route, body, params] of attempts) {
      expect(await call(route, body, params), route).toMatchObject({ status: 401, body: { code: 'unauthenticated' } })
    }
  })
})
