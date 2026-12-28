// @vitest-environment happy-dom
// Follow-up to ops-wallet-notice-real-flow.test.ts: what merchants can read (I3-05, I3-06), guessing authenticator codes (I1-08),
// the balance shown after a reversal (A5-18), and not claiming that a recorded takedown changed a page (I2-04).

import { randomBytes } from 'node:crypto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST as mutateNotice } from '../src/app/api/ops/notice-authority/mutations/route'
import { GET as noticeSnapshot } from '../src/app/api/ops/notice-authority/snapshot/route'
import { POST as adjustWallet } from '../src/app/api/ops/wallet-metering/adjustments/route'
import { GET as walletSnapshot } from '../src/app/api/ops/wallet-metering/route'
import NoticePage from '../src/app/notice-authority/page'
import WalletPage from '../src/app/wallet-metering/page'
import { OPS_SESSION_COOKIE, type StaffRole, signOpsSession } from '../src/server/staff-session'

const ORIGIN = 'https://ops.example.test'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const TENANT = 'a4000000-0000-4000-8000-000000000001'
const USAGE_TENANT = 'a4000000-0000-4000-8000-000000000002'
const OWNER = 'b4000000-0000-4000-8000-000000000001'
const SALES = 'b4000000-0000-4000-8000-000000000002'
const PRIVATE_REPORT = 'd4000000-0000-4000-8000-000000000001'
const PAGE_REPORT = 'd4000000-0000-4000-8000-000000000002'

const STAFF = {
  initiator: { id: 'e4000000-0000-4000-8000-000000000001', email: 'initiator@example.test', role: 'PLATFORM_ADMIN' },
  approver: { id: 'e4000000-0000-4000-8000-000000000002', email: 'approver@example.test', role: 'PLATFORM_ADMIN' },
  guesser: { id: 'e4000000-0000-4000-8000-000000000003', email: 'guesser@example.test', role: 'PLATFORM_ADMIN' },
  unenrolled: { id: 'e4000000-0000-4000-8000-000000000004', email: 'unenrolled@example.test', role: 'PLATFORM_ADMIN' },
  support: { id: 'e4000000-0000-4000-8000-000000000005', email: 'support@example.test', role: 'SUPPORT' },
} as const satisfies Record<string, { id: string; email: string; role: StaffRole }>
type StaffName = keyof typeof STAFF

const { dbMock, cookie, locale } = vi.hoisted(() => ({ dbMock: vi.fn(), cookie: { value: '' }, locale: { value: 'en' } }))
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
vi.mock('next-intl/server', () => ({ getLocale: async () => locale.value, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

type Json = Record<string, unknown>
const signingKey = randomBytes(32).toString('hex')
const totpKey = new Map<StaffName, string>()
let fx: TestDb

/** Happy DOM drops the browser-controlled Origin header, so the incoming server headers are put back (as in the KYB test). */
function incoming(url: string, body: unknown): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set('origin', ORIGIN)
  const request = new Request(ORIGIN + url, { method: 'POST', headers, body: JSON.stringify(body) })
  Object.defineProperty(request, 'headers', { value: headers })
  return request
}
async function post(handler: (request: Request) => Promise<Response>, url: string, body: Json) {
  const response = await handler(incoming(url, body))
  return { status: response.status, body: (await response.json()) as Json }
}
const adjust = (body: Json) => post(adjustWallet, '/api/ops/wallet-metering/adjustments', body)
const notice = (body: Json) => post(mutateNotice, '/api/ops/notice-authority/mutations', body)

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

async function totpFor(name: StaffName): Promise<string> {
  const reset = await createEntryDb(fx.appDriver, 'ops').asAuth({ userId: STAFF[name].id }, (tx) =>
    tx.query("UPDATE auth_factor SET sign_count = 0, last_used_at = NULL WHERE user_id = $1 AND kind = 'TOTP' RETURNING id", [STAFF[name].id]),
  )
  expect(reset.rows, `authenticator reset for ${name}`).toHaveLength(1)
  return computeOpsStaffTotpCodeAt(totpKey.get(name) ?? '')
}

let sequence = 0
const nextKey = (label: string) => `qa-${label}-${String((sequence += 1)).padStart(12, '0')}`

async function submit(over: Json = {}): Promise<string> {
  await signIn('initiator')
  const reply = await adjust({
    actionType: 'MANUAL_CREDIT',
    tenantId: TENANT,
    currency: 'USD',
    amountMinor: '1000',
    externalReferenceId: nextKey('BANK'),
    reason: 'Bank slip checked against the statement',
    idempotencyKey: nextKey('adjust'),
    ...over,
  })
  expect(reply.status).toBe(202)
  return String(reply.body.reviewId)
}
async function approve(reviewId: string, by: StaffName, totpCode: string, reviewReason = 'Checked the original documents') {
  await signIn(by)
  return adjust({ reviewId, reviewReason, totpCode })
}
const ledger = (tenantId: string) =>
  rows<{ id: string; kind: string; balance_after_micros: string }>(
    'SELECT id::text, kind, balance_after_micros::text FROM wallet_ledger WHERE tenant_id = $1 ORDER BY seq',
    [tenantId],
  )

/** Every audit row the member can read through the merchant's own database role, whole rows, metadata keys included. */
async function merchantAudit(userId: string): Promise<string> {
  return createEntryDb(fx.appDriver, 'admin').asTenant({ tenantId: TENANT, userId, actor: 'MEMBER' }, async (tx) => {
    const result = await tx.query<{ row: string }>('SELECT to_jsonb(a)::text AS row FROM audit_log a')
    return result.rows.map((r) => r.row).join('\n')
  })
}

/** Opens a real page and connects its requests to the real handlers. */
async function open(page: 'notice' | 'wallet') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const wallet = String(url).startsWith('/api/ops/wallet-metering')
      if (init?.method !== 'POST') return wallet ? walletSnapshot() : noticeSnapshot()
      return (wallet ? adjustWallet : mutateNotice)(incoming(String(url), JSON.parse(String(init.body))))
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const element = await (page === 'wallet' ? WalletPage({}) : NoticePage({}))
  await act(async () => root.render(element))
  return {
    host,
    close: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}
function must<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector)
  if (!found) throw new Error(`Not on the page: ${selector}`)
  return found
}
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', signingKey)
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const db = createEntryDb(fx.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  for (const { id, email, role } of Object.values(STAFF)) {
    await rows('INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,$2,now())', [id, email])
    await rows('INSERT INTO staff_account(user_id,role) VALUES ($1,$2)', [id, role])
  }
  for (const name of ['approver', 'guesser'] as const) {
    const bundle = generateOpsStaffTotpProvisioningBundle(STAFF[name].email)
    totpKey.set(name, bundle.base32Key)
    await enrollOpsStaffTotpFactorInDb(db, { staffId: STAFF[name].id, base32Key: bundle.base32Key })
  }
  for (const [id, slug] of [
    [TENANT, 'review-alpha'],
    [USAGE_TENANT, 'review-usage'],
  ]) {
    await rows(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$2,$2,'MY','lighting','1.0','ACTIVE')",
      [id, slug],
    )
    await rows("INSERT INTO wallet(tenant_id,currency) VALUES ($1,'USD')", [id])
  }
  for (const [id, role] of [
    [OWNER, 'OWNER'],
    [SALES, 'SALES'],
  ]) {
    await rows('INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,$2,now())', [id, `${role}@merchant.example.test`.toLowerCase()])
    await rows('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [TENANT, id, role])
  }
  for (const [id, path] of [
    [PRIVATE_REPORT, 'private'],
    [PAGE_REPORT, 'page'],
  ]) {
    await rows(
      "INSERT INTO abuse_report(id,tenant_id,source,category,target_url,description) VALUES ($1,$2,'STAFF','COPYRIGHT',$3,'Copied product photographs')",
      [id, TENANT, `https://review-alpha.example.test/${path}`],
    )
  }
}, 180_000)

afterEach(() => {
  vi.unstubAllGlobals()
  locale.value = 'en'
})
afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('what the merchant can read in the audit log', () => {
  const members = [
    ['OWNER', OWNER],
    ['SALES', SALES],
  ] as const
  // Proves the merchant query really returns this tenant's rows, so that "not found" means something.
  beforeAll(async () => {
    await rows(
      "INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,access_reason) VALUES ($1,'STAFF',$2,'qa.marker','tenant','visible row')",
      [TENANT, SYSTEM_STAFF],
    )
  })

  it('shows none of the text staff wrote on a notice, while staff still see it', async () => {
    const written = {
      takedownSummary: 'Complaint by Quentin Takesummary quentin.summary@private.test',
      reason: 'Spoke to Rosalind Takereason rosalind.reason@private.test',
      respondentStatementSummary: 'Answer from Casimir Counterman casimir.counter@private.test',
      decisionSummary: 'Agreed with Delphine Decider delphine.decision@private.test',
    }
    await signIn('initiator')
    const { takedownSummary, reason, respondentStatementSummary, decisionSummary } = written
    expect((await notice({ actionType: 'INFRINGEMENT_TAKEDOWN', noticeId: PRIVATE_REPORT, takedownSummary, reason })).status).toBe(200)
    expect((await notice({ actionType: 'COUNTER_NOTICE_LINKED', originalNoticeId: PRIVATE_REPORT, respondentStatementSummary })).status).toBe(200)
    const decision = { actionType: 'INFRINGEMENT_DECISION_RECORDED', noticeId: PRIVATE_REPORT, outcome: 'uphold_takedown', decisionSummary }
    expect((await notice(decision)).status).toBe(200)

    const stored = ((await (await noticeSnapshot()).json()) as { notices: Json[] }).notices.find((n) => n.noticeId === PRIVATE_REPORT)
    expect(stored).toMatchObject({ takedownSummary, counterNotice: { respondentStatementSummary }, finalDecision: { summary: decisionSummary } })
    // The takedown reason is kept on the staff side of the audit log.
    expect((await rows<{ row: string }>('SELECT to_jsonb(a)::text AS row FROM audit_log a')).some((r) => r.row.includes(reason))).toBe(true)

    for (const [role, userId] of members) {
      const visible = await merchantAudit(userId)
      expect(visible, role).toContain('qa.marker')
      const leaked = Object.values(written).flatMap((text) =>
        text.split(' ').filter((word) => /^(Quentin|Rosalind|Casimir|Delphine)$|@/.test(word) && visible.includes(word)),
      )
      expect(leaked, role).toEqual([])
    }
  })

  it("shows none of the approver's internal note on a wallet adjustment", async () => {
    // The initiator's reason is not checked here: the merchant wallet history shows it on purpose (wallet_ledger.reason).
    const note = 'Confirmed with Leopold Banker leopold.note@private.test'
    const grant = { actionType: 'COMPENSATION_GRANT', externalReferenceId: null }
    const cap = { actionType: 'FREE_QUOTA_CAP_ADJUST', quotaCapUnits: '5000' }
    for (const over of [{}, grant, cap]) {
      expect((await approve(await submit(over), 'approver', await totpFor('approver'), note)).status).toBe(200)
    }
    for (const [role, userId] of members) {
      const visible = await merchantAudit(userId)
      expect(visible, role).toContain('qa.marker')
      expect(
        ['Leopold', 'leopold.note@private.test'].filter((word) => visible.includes(word)),
        role,
      ).toEqual([])
    }
  })
})

describe('guessing approval codes', () => {
  const failures = (staffId: string) =>
    rows("SELECT id FROM login_event WHERE user_id = $1 AND app = 'OPS' AND event = 'MFA_FAILED' AND failure_reason IS DISTINCT FROM 'locked_15m'", [staffId])

  it('five wrong codes lock that reviewer even for the right code, and only that reviewer', async () => {
    const reviewId = await submit()
    const before = await ledger(TENANT)
    const right = await totpFor('guesser')
    const wrong = right.replace(/^./, (d) => String((Number(d) + 5) % 10))
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await approve(reviewId, 'guesser', wrong), `attempt ${attempt}`).toMatchObject({ status: 403, body: { code: 'forbidden' } })
      expect(await failures(STAFF.guesser.id)).toHaveLength(attempt)
    }
    expect(await approve(reviewId, 'guesser', await totpFor('guesser'))).toMatchObject({
      status: 403,
      body: { code: 'forbidden', detailCode: 'TOTP_LOCKED' },
    })
    expect(await ledger(TENANT)).toEqual(before)
    expect((await approve(reviewId, 'approver', await totpFor('approver'))).status).toBe(200)
    expect(await ledger(TENANT)).toHaveLength(before.length + 1)
  })

  it('a reviewer without an authenticator is refused every time, without being counted or locked', async () => {
    const reviewId = await submit()
    const before = await ledger(TENANT)
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const reply = await approve(reviewId, 'unenrolled', '123456')
      expect(reply, `attempt ${attempt}`).toMatchObject({ status: 403, body: { code: 'forbidden' } })
      expect(reply.body.detailCode, `attempt ${attempt}`).not.toBe('TOTP_LOCKED')
    }
    expect(await failures(STAFF.unenrolled.id)).toEqual([])
    expect(await ledger(TENANT)).toEqual(before)
  })
})

describe('the balance after a reversal', () => {
  it('reversing USD 40 of usage on a USD 60 balance is stored, returned and shown as USD 100', async () => {
    const credited = await submit({ tenantId: USAGE_TENANT, amountMinor: '10000' })
    expect((await approve(credited, 'approver', await totpFor('approver'))).status).toBe(200)
    await rows("INSERT INTO price_list(id,version,markup_bps,effective_from) VALUES ('f4000000-0000-4000-8000-000000000001',9001,2500,now())")
    await rows(
      "INSERT INTO price_item(id,price_list_id,markup_bps,kind,code,unit,fee_type,unit_cost_micros,unit_price_micros) VALUES ('f4000000-0000-4000-8000-000000000002','f4000000-0000-4000-8000-000000000001',2500,'THIRD_PARTY','qa_check','COUNT','KYB_CHECK',32000000,40000000)",
    )
    await rows("UPDATE price_list SET status='PUBLISHED', effective_from=now(), published_by=$1 WHERE version=9001", [SYSTEM_STAFF])
    await rows(
      "INSERT INTO usage_charge(tenant_id,currency,idempotency_key,charge_kind,task_key,price_list_id,price_item_id,quantity,cost_micros,markup_bps,price_micros,amount_micros) VALUES ($1,'USD','qa-usage-1','THIRD_PARTY','kyb.check','f4000000-0000-4000-8000-000000000001','f4000000-0000-4000-8000-000000000002',1,32000000,2500,40000000,40000000)",
      [USAGE_TENANT],
    )
    const usage = (await ledger(USAGE_TENANT)).at(-1)
    expect(usage).toMatchObject({ kind: 'USAGE', balance_after_micros: '60000000' })

    const reviewId = await submit({
      actionType: 'REVERSAL',
      tenantId: USAGE_TENANT,
      amountMinor: '4000',
      externalReferenceId: null,
      originalEntryId: usage?.id,
      reason: 'The merchant was charged for a failed check',
    })
    const code = await totpFor('approver')
    await signIn('approver')
    const page = await open('wallet')
    try {
      const openButton = 'button[data-wallet-review-action="open-totp-approve"]'
      await vi.waitFor(() => expect(page.host.querySelectorAll(openButton).length).toBeGreaterThan(0), { timeout: 10_000 })
      const item = [...page.host.querySelectorAll<HTMLElement>('[data-pending-wallet-review]')].find((el) => el.textContent?.includes('failed check'))
      if (!item) throw new Error('The submitted reversal is not listed for review')
      await act(async () => must<HTMLButtonElement>(item, openButton).click())
      const form = must<HTMLInputElement>(document, 'input[name="totpCode"]').closest('form')
      if (!form) throw new Error('No approval form')
      await act(async () => {
        type(must(form, 'input[name="totpCode"]'), code)
        type(must(form, 'textarea[name="reviewReason"]'), 'The check did fail')
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await vi.waitFor(() => expect(page.host.querySelector('[data-wallet-execution-receipt]')).not.toBeNull(), { timeout: 10_000 })

      expect((await ledger(USAGE_TENANT)).at(-1)).toMatchObject({ kind: 'ADJUSTMENT', balance_after_micros: '100000000' })
      const snapshot = (await (await walletSnapshot()).json()) as { tenants: Json[]; pendingReviews: Json[] }
      expect(snapshot.pendingReviews.some((r) => r.reviewId === reviewId)).toBe(false)
      expect(snapshot.tenants.find((t) => t.tenantId === USAGE_TENANT)?.balanceMinor).toBe('10000')
      const receipt = must<HTMLElement>(page.host, '[data-wallet-execution-receipt]').textContent
      expect(receipt).toContain('USD 100.00')
      expect(receipt).not.toContain('USD 20.00')
    } finally {
      await page.close()
    }
  }, 60_000)
})

describe('a recorded takedown is only a record', () => {
  it.each([
    ['initiator', 'en'],
    ['initiator', 'zh-CN'],
    ['support', 'en'],
    ['support', 'zh-CN'],
  ] as const)('after the record is saved, nothing tells %s (%s) that the takedown was applied or a page is offline', async (name, language) => {
    if ((await rows<{ status: string }>('SELECT status FROM abuse_report WHERE id = $1', [PAGE_REPORT]))[0]?.status === 'NEW') {
      await signIn('initiator')
      const body = { actionType: 'INFRINGEMENT_TAKEDOWN', noticeId: PAGE_REPORT, takedownSummary: 'Evidence verified', reason: 'Valid claim' }
      expect((await notice(body)).status).toBe(200)
    }
    await signIn(name)
    // `takedown_applied` stays the internal stage key (the locked page test fixes it); what counts is what staff are told.
    const claims = /takedown (was )?(applied|executed)|(?<!not )(taken|now|is|been) (offline|down)|已执行下线|已下线|页面已/i
    const stored = ((await (await noticeSnapshot()).json()) as { notices: Json[] }).notices.find((n) => n.noticeId === PAGE_REPORT)
    expect(stored).toMatchObject({ takedownSummary: 'Evidence verified' })

    locale.value = language
    const page = await open('notice')
    try {
      await vi.waitFor(() => expect(page.host.textContent).toContain('review-alpha'), { timeout: 10_000 })
      const badge = must<HTMLElement>(page.host, '[data-notice-stage]:not([data-notice-stage="pending_evidence"])')
      expect(badge.textContent?.trim()).not.toBe('')
      expect(page.host.textContent).not.toMatch(claims)
    } finally {
      await page.close()
    }
  })
})
