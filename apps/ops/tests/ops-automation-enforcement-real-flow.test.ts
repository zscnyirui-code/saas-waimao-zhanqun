// Independent acceptance test: /automation-control and /enforcement must really persist (I1-03, I1-08, I2-03, I3, H6-04).
// Route handlers run against the fully migrated test database. Request bodies are the ones the two pages send;
// every result is re-read through the snapshot GET plus the page's own parser, or straight from the tables.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { GET as automationSnapshotRoute } from '../src/app/api/ops/automation/route'
import { GET as enforcementSnapshotRoute } from '../src/app/api/ops/enforcement/route'
import { GET as sessionRoute } from '../src/app/api/ops/session/route'
import {
  type AutomationControlSnapshot,
  toShortEntityRef as automationRef,
  parseAutomationControlSnapshotPayload,
} from '../src/app/automation-control/automation-control-model'
import { type EnforcementSnapshot, toShortEntityRef as enforcementRef, parseEnforcementSnapshotPayload } from '../src/app/enforcement/enforcement-model'
import { OPS_SESSION_COOKIE, type StaffRole, signOpsSession } from '../src/server/staff-session'

const { dbMock, jar } = vi.hoisted(() => ({ dbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => (jar.has(key) ? { name: key, value: jar.get(key) } : undefined) }),
  headers: async () => new Headers(),
}))

const ORIGIN = 'https://ops.residential-agent.com'
const SIGNING = 'ops-automation-enforcement-flow-signing-2026'

interface Staff {
  readonly id: string
  readonly email: string
  readonly role: StaffRole
}
const staff = (n: number, role: StaffRole): Staff => ({ id: `e7000000-0000-4000-8000-00000000000${n}`, email: `staff${n}@platform.example`, role })
const OPERATOR = staff(1, 'OPERATIONS')
const ADMIN = staff(2, 'PLATFORM_ADMIN')
const SUPPORT = staff(3, 'SUPPORT')
const FINANCE = staff(4, 'FINANCE_OPS')
const QA = staff(5, 'REVIEWER')
const ALL_STAFF = [OPERATOR, ADMIN, SUPPORT, FINANCE, QA]
const QA_SESSION_ID = 'e7000000-5555-4000-8000-000000000005'

// A: lighting; B: small appliances; C: lighting with a frozen site; D: the tenant whose site gets frozen by the flow
const A = 'a7000000-0000-4000-8000-000000000001'
const B = 'b7000000-0000-4000-8000-000000000002'
const C = 'c7000000-0000-4000-8000-000000000003'
const D = 'd7000000-0000-4000-8000-000000000004'
const siteOf = (tenant: string) => tenant.replace('-0000-4000', '-3333-4000')

const keys = { operator: generateOpsStaffTotpProvisioningBundle(OPERATOR.email), admin: generateOpsStaffTotpProvisioningBundle(ADMIN.email) }

let fixture: TestDb
let db: Db

const ROUTES = {
  pause: 'automation/pause',
  resume: 'automation/resume',
  execute: 'automation/resume/[id]/execute',
  cancel: 'automation/resume/[id]/cancel',
  postReview: 'automation/resume/[id]/post-review',
  triage: 'enforcement/triage',
  actions: 'enforcement/actions',
  reviews: 'enforcement/reviews',
  revoke: 'enforcement/reviews/revoke',
  closures: 'enforcement/closures',
} as const
type RouteKey = keyof typeof ROUTES
type Handler = (request: Request, context: { readonly params: Promise<{ readonly id: string }> }) => Promise<Response>

async function signInAs(who: Staff | null, qa = false): Promise<void> {
  jar.clear()
  if (!who) return
  const iat = Math.floor(Date.now() / 1000)
  const token = await signOpsSession(
    {
      staffId: who.id,
      email: who.email,
      role: who.role,
      mfaVerified: true,
      iat,
      exp: iat + 600,
      ...(qa ? { sessionId: QA_SESSION_ID, qaTenantIds: [A] } : {}),
    },
    SIGNING,
  )
  jar.set(OPS_SESSION_COOKIE, token)
}

/** POST as the given staff member; `undefined` keeps the current cookie. */
async function post(key: RouteKey, who: Staff | null | undefined, body: unknown, id = ''): Promise<{ status: number; body: Record<string, unknown> }> {
  const file = fileURLToPath(new URL(`../src/app/api/ops/${ROUTES[key]}/route.ts`, import.meta.url))
  if (!existsSync(file)) throw new Error(`No server route for POST /api/ops/${ROUTES[key]}`)
  const { POST } = (await import(/* @vite-ignore */ file)) as { POST: Handler }
  if (who !== undefined) await signInAs(who)
  const response = await POST(
    new Request(`${ORIGIN}/api/ops/${ROUTES[key].replace('[id]', id)}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

async function automation(): Promise<AutomationControlSnapshot> {
  await signInAs(ADMIN)
  const response = await automationSnapshotRoute()
  expect(response.status).toBe(200)
  const parsed = parseAutomationControlSnapshotPayload(await response.json())
  if (!parsed.ok) throw new Error('automation snapshot is not readable by the page')
  return parsed.snapshot
}

async function enforcement(): Promise<EnforcementSnapshot> {
  await signInAs(ADMIN)
  const response = await enforcementSnapshotRoute()
  expect(response.status).toBe(200)
  const parsed = parseEnforcementSnapshotPayload(await response.json())
  if (!parsed.ok) throw new Error('enforcement snapshot is not readable by the page')
  return parsed.snapshot
}

async function sql<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  return db.asPlatform({ staffId: ADMIN.id, reason: 'acceptance test fixture and re-read' }, async (tx) => (await tx.query<R>(text, params)).rows)
}

/** What every automated action asks before running (H6-04). */
async function pausedBy(tenant: string): Promise<string | null> {
  return (await sql<{ by: string | null }>(`SELECT app_automation_paused_by($1::uuid, 'social.post') AS by`, [tenant]))[0]?.by ?? null
}
async function auditCount(actor: Staff, actionType: string, reason: string): Promise<number> {
  const rows = await sql<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_log
      WHERE actor_id = $1::uuid AND access_reason = $3
        AND target_type = 'staff_action' AND metadata->>'action_type' = $2`,
    [actor.id, actionType, reason],
  )
  return rows[0]?.n ?? 0
}
async function writeCounts(): Promise<Record<string, unknown>> {
  const rows = await sql(
    `SELECT (SELECT count(*)::int FROM staff_action) AS actions,
            (SELECT count(*)::int FROM automation_switch) AS tenant_switches,
            (SELECT count(*)::int FROM platform_automation_switch) AS platform_switches,
            (SELECT count(*)::int FROM enforcement_action) AS enforcement,
            (SELECT count(*)::int FROM abuse_report WHERE status <> 'NEW') AS handled_reports`,
  )
  return rows[0] ?? {}
}
async function siteStatus(tenant: string): Promise<string | undefined> {
  return (await sql<{ s: string }>('SELECT site_status AS s FROM tenant WHERE id = $1::uuid', [tenant]))[0]?.s
}

let seq = 0
async function newReport(tenant: string | null): Promise<string> {
  seq += 1
  const rows = await sql<{ id: string }>(
    `INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
     VALUES ($1::uuid, 'EMAIL', 'TRADEMARK', 'https://flow-a.example.com/products/lamp', 'Unauthorised emblem on the product page', $2) RETURNING id::text`,
    [tenant, `flow-report-${String(seq).padStart(6, '0')}`],
  )
  return rows[0]?.id ?? ''
}

const pauseBody = (scope: string, targetIdentifier: string, reason: string) => {
  seq += 1
  return { scope, targetIdentifier, reason, idempotencyKey: `idem-pause-flow-${String(seq).padStart(6, '0')}`, pausedRemainingSlots: 0 }
}
const resumeBody = (tenants: readonly string[], effectiveAtMs: number, reason: string) => {
  seq += 1
  const refs = tenants.map((t) => automationRef(t, 'TNT'))
  return {
    reviewMode: 'DELAYED',
    scope: 'PLATFORM',
    targetIdentifier: 'PLATFORM_ALL',
    effectiveAt: new Date(effectiveAtMs).toISOString(),
    reason,
    idempotencyKey: `idem-resume-flow-${String(seq).padStart(6, '0')}`,
    eligibleTenantRefs: refs,
    tenantSlotAllocations: refs.map((tenantRef) => ({ tenantRef, remainingActiveSlots: 0 })),
    totalRemainingActiveSlots: 0,
  }
}
const actionBody = (tenant: string, kind: string, internalReason: string, extra: Record<string, unknown> = {}) => {
  seq += 1
  return {
    enforcementShortRef: enforcementRef(`draft-${seq}`, 'ENF'),
    auditRef: `AUD-20261224-${String(seq).padStart(4, '0')}`,
    tenantShortRef: enforcementRef(tenant, 'TNT'),
    linkedQueueShortRef: null,
    kind,
    policyCode: 'TRADEMARK',
    targetPagePath: null,
    merchantNotice: 'Please remove the unauthorised emblem within 48 hours.',
    internalReason,
    ...extra,
  }
}
const triageBody = (report: string, tenant: string) => ({
  queueShortRef: enforcementRef(report, 'QUE'),
  tenantShortRef: enforcementRef(tenant, 'TNT'),
  auditRef: 'AUD-20261224-0001',
})
const closureBody = (report: string, enforcementShortRef: string, tenant: string, resolutionNote: string) => ({
  closureRef: 'CLS-20261224-0001',
  auditRef: 'AUD-20261224-0002',
  queueShortRef: enforcementRef(report, 'QUE'),
  reportShortRef: enforcementRef(report, 'RPT'),
  enforcementShortRef,
  tenantShortRef: enforcementRef(tenant, 'TNT'),
  resolutionNote,
})
const untilPast = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms - Date.now()) + 50))
const must = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`missing ${what}`)
  return value
}

/** A site frozen earlier, through the two-person staff action the database insists on. */
async function freezeSiteFixture(tenant: string): Promise<void> {
  const id = await db.asPlatform({ staffId: OPERATOR.id, reason: 'freeze fixture request' }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'SITE_FREEZE', 'tenant', $3, 'earlier freeze fixture', 'HIGH', 'SECOND_PERSON', 'freeze-fixture-0001') RETURNING id::text`,
      [OPERATOR.id, tenant, tenant],
    )
    return rows[0]?.id ?? ''
  })
  await db.asPlatform({ staffId: ADMIN.id, reason: 'freeze fixture approval', staffActionId: id }, async (tx) => {
    await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $1::uuid, review_note = 'fixture' WHERE id = $2::uuid`, [ADMIN.id, id])
    await tx.query(`SELECT set_config('app.staff_action_id', $1, true)`, [id])
    await tx.query(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid`, [tenant])
  })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', SIGNING)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const s of ALL_STAFF) {
      await tx.query('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $2, now())', [s.id, s.email])
      await tx.query('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [s.id, s.role])
    }
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1, $2, 'OPS', decode(repeat('cd', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes')`,
      [QA_SESSION_ID, QA.id],
    )
    for (const [id, slug, pack] of [
      [A, 'flow-a', 'lighting'],
      [B, 'flow-b', 'small_appliance'],
      [C, 'flow-c', 'lighting'],
      [D, 'flow-d', 'lighting'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', $3, '1.0', 'ACTIVE')`,
        [id, slug, pack],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteOf(id), id])
      await tx.query(`INSERT INTO edge_route (hostname, tenant_id, site_id, site_status) VALUES ($1, $2, $3, 'SUBDOMAIN_ONLY')`, [
        `${slug}.sites.example`,
        id,
        siteOf(id),
      ])
    }
    await tx.query(`INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1, $2, '/', 'HOME')`, [A, siteOf(A)])
  })
  await enrollOpsStaffTotpFactorInDb(db, { staffId: OPERATOR.id, base32Key: keys.operator.base32Key })
  await enrollOpsStaffTotpFactorInDb(db, { staffId: ADMIN.id, base32Key: keys.admin.base32Key })
  await freezeSiteFixture(C)
}, 180_000)

beforeEach(async () => {
  jar.clear()
  await sql('UPDATE platform_automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
  await sql('UPDATE automation_switch SET resumed_at = now() WHERE resumed_at IS NULL')
})

afterAll(async () => {
  await fixture?.close()
  vi.unstubAllEnvs()
})

describe('/automation-control: pause', () => {
  it('tenant pause persists, is audited, is replay-safe and leaves other tenants running', async () => {
    const reason = 'Repeated channel failures on this tenant'
    const body = pauseBody('TENANT', automationRef(A, 'TNT'), reason)
    expect((await post('pause', OPERATOR, body)).status).toBe(200)
    expect((await post('pause', OPERATOR, body)).status).toBe(200)

    expect(await pausedBy(A)).toBe('PLATFORM')
    expect(await pausedBy(B)).toBeNull()
    expect(await auditCount(OPERATOR, 'AUTOMATION_PAUSE', reason)).toBe(1)

    const snapshot = await automation()
    expect(snapshot.tenants.find((t) => t.tenantName === 'flow-a')?.automationPaused).toBe(true)
    expect(snapshot.tenants.find((t) => t.tenantName === 'flow-b')?.automationPaused).toBe(false)
    const receipts = snapshot.pauseReceipts.filter((r) => r.idempotencyKey === body.idempotencyKey)
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ scope: 'TENANT', targetIdentifier: automationRef(A, 'TNT'), initiatorLabel: automationRef(OPERATOR.id, 'STF') })
  })

  it('industry pause stops exactly the tenants of that industry', async () => {
    expect((await post('pause', OPERATOR, pauseBody('INDUSTRY', 'appliances', 'Appliance channel incident'))).status).toBe(200)
    expect(await pausedBy(B)).toBe('PLATFORM')
    expect(await pausedBy(A)).toBeNull()
    const tenants = (await automation()).tenants
    expect(tenants.find((t) => t.tenantName === 'flow-b')).toMatchObject({ industryCode: 'appliances', automationPaused: true })
    expect(tenants.find((t) => t.tenantName === 'flow-a')?.automationPaused).toBe(false)
  })

  it('rejects a short reason, an unknown scope and an unknown tenant without writing', async () => {
    const before = await writeCounts()
    expect((await post('pause', OPERATOR, pauseBody('PLATFORM', 'PLATFORM_ALL', 'short'))).status).toBe(400)
    expect((await post('pause', OPERATOR, pauseBody('GALAXY', 'PLATFORM_ALL', 'A long enough reason'))).status).toBe(400)
    expect((await post('pause', OPERATOR, pauseBody('TENANT', 'TNT-222222', 'A long enough reason'))).status).toBe(404)
    expect(await writeCounts()).toEqual(before)
  })
})

describe('/automation-control: delayed resume', () => {
  it('takes effect only when due, only for the chosen tenants, and needs a post-review by another person', async () => {
    await post('pause', OPERATOR, pauseBody('PLATFORM', 'PLATFORM_ALL', 'Upstream maintenance window'))
    await sql(`INSERT INTO automation_switch (tenant_id, scope, paused_by_type) VALUES ($1::uuid, 'ALL', 'TENANT')`, [B])

    const reason = 'Channel is stable again'
    const effectiveAt = Date.now() + 2_500
    const body = resumeBody([A, B, D], effectiveAt, reason)
    expect((await post('resume', OPERATOR, body)).status).toBe(200)
    expect((await post('resume', OPERATOR, body)).status).toBe(200)

    const mine = async () => (await automation()).delayedResumes.filter((r) => r.idempotencyKey === body.idempotencyKey)
    const scheduled = await mine()
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]).toMatchObject({ status: 'delayed_pending', reason, effectiveAtMs: effectiveAt })
    expect([...(scheduled[0]?.eligibleTenantRefs ?? [])].sort()).toEqual([A, B, D].map((t) => automationRef(t, 'TNT')).sort())
    const ref = must(scheduled[0], 'scheduled resume').actionRef

    expect((await post('execute', OPERATOR, {}, ref)).status).toBe(409)
    expect((await post('postReview', ADMIN, { actionRef: ref, reviewNote: 'Too early to review' }, ref)).status).toBe(409)
    expect(await pausedBy(A)).toBe('PLATFORM')

    await untilPast(effectiveAt)
    expect((await post('execute', OPERATOR, {}, ref)).status).toBe(200)
    expect(await pausedBy(A)).toBeNull()
    expect(await pausedBy(D)).toBeNull()
    expect(await pausedBy(B)).toBe('TENANT') // the merchant's own pause is not ours to lift
    expect(await pausedBy(C)).toBe('PLATFORM') // frozen tenant was never part of the resume
    expect((await mine())[0]?.status).toBe('executed_pending_post_review')

    const self = await post('postReview', OPERATOR, { actionRef: ref, reviewNote: 'Reviewing my own action' }, ref)
    expect(self.status).toBe(403)
    expect((await mine())[0]?.status).toBe('executed_pending_post_review')

    const note = 'Only the chosen tenants were resumed'
    expect((await post('postReview', ADMIN, { actionRef: ref, reviewNote: note }, ref)).status).toBe(200)
    expect((await post('postReview', ADMIN, { actionRef: ref, reviewNote: 'A second different note' }, ref)).status).toBe(409)
    expect((await mine())[0]).toMatchObject({ status: 'post_reviewed', postReviewNote: note, postReviewerLabel: automationRef(ADMIN.id, 'STF') })
    expect(await auditCount(OPERATOR, 'AUTOMATION_RESUME', reason)).toBeGreaterThanOrEqual(2) // requested, then effective
  })

  it('a cancelled resume never takes effect', async () => {
    await post('pause', OPERATOR, pauseBody('PLATFORM', 'PLATFORM_ALL', 'Upstream maintenance window'))
    const effectiveAt = Date.now() + 2_000
    const body = resumeBody([A, B, D], effectiveAt, 'Planned resume to be cancelled')
    expect((await post('resume', OPERATOR, body)).status).toBe(200)
    const mine = async () => (await automation()).delayedResumes.find((r) => r.idempotencyKey === body.idempotencyKey)
    const ref = must(await mine(), 'scheduled resume').actionRef

    expect((await post('cancel', OPERATOR, { actionRef: ref, cancelReason: 'no' }, ref)).status).toBe(400)
    expect((await mine())?.status).toBe('delayed_pending')
    const cancelReason = 'Upstream limits are still unstable'
    expect((await post('cancel', OPERATOR, { actionRef: ref, cancelReason }, ref)).status).toBe(200)
    expect(await mine()).toMatchObject({ status: 'cancelled', cancelReason })
    expect(await auditCount(OPERATOR, 'AUTOMATION_RESUME', cancelReason)).toBe(1)

    await untilPast(effectiveAt)
    expect((await post('execute', OPERATOR, {}, ref)).status).toBe(409)
    expect(await pausedBy(A)).toBe('PLATFORM')
  })

  it('refuses a past time, a frozen tenant and an unknown resume', async () => {
    await post('pause', OPERATOR, pauseBody('PLATFORM', 'PLATFORM_ALL', 'Upstream maintenance window'))
    const before = await writeCounts()
    expect((await post('resume', OPERATOR, resumeBody([A, B, D], Date.now() - 1_000, 'Time already passed'))).status).toBe(400)
    expect((await post('resume', OPERATOR, resumeBody([A, C], Date.now() + 60_000, 'Includes a frozen tenant'))).status).toBe(409)
    expect((await post('cancel', OPERATOR, { actionRef: 'RES-222222', cancelReason: 'No such resume' }, 'RES-222222')).status).toBe(404)
    expect(await writeCounts()).toEqual(before)
  })
})

describe('/enforcement: reports and direct actions', () => {
  it('triage binds the report to one tenant and cannot be moved to another', async () => {
    const report = await newReport(null)
    expect((await post('triage', OPERATOR, triageBody(report, A))).status).toBe(200)
    expect((await post('triage', OPERATOR, triageBody(report, A))).status).toBe(200)
    expect((await post('triage', OPERATOR, triageBody(report, B))).status).toBe(409)

    const item = (await enforcement()).queueItems.find((q) => q.shortRef === enforcementRef(report, 'QUE'))
    expect(item).toMatchObject({ status: 'TRIAGED', category: 'TRADEMARK', source: 'EMAIL', boundTenantShortRef: enforcementRef(A, 'TNT') })
    expect(item?.categorySummary).toContain('Unauthorised emblem')
    const audits = await sql<{ actor_id: string }>(`SELECT actor_id::text FROM audit_log WHERE action = 'abuse_report.triage' AND target_id = $1::uuid`, [
      report,
    ])
    expect(audits).toEqual([{ actor_id: OPERATOR.id }])
  })

  it('a warning is recorded once, is audited and stays on its own tenant; then it closes the report', async () => {
    const report = await newReport(null)
    await post('triage', OPERATOR, triageBody(report, A))
    const reason = 'Trademark ownership evidence verified'
    const body = actionBody(A, 'WARNING', reason, { linkedQueueShortRef: enforcementRef(report, 'QUE') })
    expect((await post('actions', OPERATOR, body)).status).toBe(200)
    expect((await post('actions', OPERATOR, body)).status).toBe(200)

    const rows = await sql('SELECT tenant_id::text, kind, status, decided_by::text FROM enforcement_action WHERE abuse_report_id = $1::uuid', [report])
    expect(rows).toEqual([{ tenant_id: A, kind: 'WARNING', status: 'ACTIVE', decided_by: OPERATOR.id }])
    expect(await auditCount(OPERATOR, 'ENFORCEMENT_WARNING', reason)).toBe(1)
    expect(await siteStatus(A)).toBe('SUBDOMAIN_ONLY')

    const snapshot = await enforcement()
    const record = must(
      snapshot.activeActions.find((a) => a.linkedQueueShortRef === enforcementRef(report, 'QUE')),
      'recorded warning',
    )
    expect(record).toMatchObject({
      kind: 'WARNING',
      policyCode: 'TRADEMARK',
      tenantShortRef: enforcementRef(A, 'TNT'),
      merchantNotice: body.merchantNotice,
      internalReason: reason,
      initiatorLabel: enforcementRef(OPERATOR.id, 'STF'),
    })
    expect(snapshot.activeActions.some((a) => a.tenantShortRef === enforcementRef(B, 'TNT'))).toBe(false)

    // Closing needs a real action on the same tenant
    const otherReport = await newReport(B)
    expect((await post('closures', OPERATOR, closureBody(otherReport, record.shortRef, B, 'Wrong tenant for this action'))).status).toBe(409)
    expect((await post('closures', OPERATOR, closureBody(report, 'ENF-222222', A, 'No such enforcement action'))).status).toBe(404)
    expect((await post('closures', OPERATOR, closureBody(report, record.shortRef, A, 'no'))).status).toBe(400)

    const note = 'Merchant warned and emblem removed'
    expect((await post('closures', OPERATOR, closureBody(report, record.shortRef, A, note))).status).toBe(200)
    expect((await post('closures', OPERATOR, closureBody(report, record.shortRef, A, 'A different later note'))).status).toBe(409)
    const reports = await sql(
      'SELECT id::text, status, resolution_note, resolved_by::text FROM abuse_report WHERE id = ANY($1::uuid[]) ORDER BY received_at, id',
      [[report, otherReport]],
    )
    expect(reports).toContainEqual({ id: report, status: 'ACTIONED', resolution_note: note, resolved_by: OPERATOR.id })
    expect(reports).toContainEqual({ id: otherReport, status: 'NEW', resolution_note: null, resolved_by: null })
    expect((await enforcement()).queueItems.find((q) => q.shortRef === enforcementRef(report, 'QUE'))?.status).toBe('CLOSED')
  })

  it("refuses incomplete input and another tenant's report without writing", async () => {
    const reportOfB = await newReport(B)
    const before = await writeCounts()
    const send = async (kind: string, extra: Record<string, unknown>) =>
      (await post('actions', OPERATOR, actionBody(A, kind, 'Reason for the invalid case', extra))).status
    expect(await send('WARNING', { merchantNotice: 'too short' })).toBe(400)
    expect(await send('WARNING', { internalReason: 'no' })).toBe(400)
    expect(await send('WARNING', { policyCode: '' })).toBe(400)
    expect(await send('BANISH', {})).toBe(400)
    expect(await send('PAGE_TAKEDOWN', { targetPagePath: null })).toBe(400)
    expect(await send('WARNING', { tenantShortRef: 'TNT-222222' })).toBe(404)
    expect(await send('WARNING', { linkedQueueShortRef: enforcementRef(reportOfB, 'QUE') })).toBe(409)
    expect(await writeCounts()).toEqual(before)
  })
})

describe('/enforcement: high-risk actions need a second person (I1-08)', () => {
  it('a site freeze waits for another staff member with a valid one-time code', async () => {
    const reason = 'Counterfeit certificates on many pages'
    const body = actionBody(D, 'SITE_FREEZE', reason, { reviewMode: 'SECOND_PERSON' })
    expect((await post('actions', OPERATOR, body)).status).toBe(200)
    const pending = must(
      (await enforcement()).pendingReviews.find((r) => r.internalReason === reason),
      'pending freeze',
    )
    expect(pending).toMatchObject({ kind: 'SITE_FREEZE', policyCode: 'TRADEMARK', status: 'PENDING_DUAL_REVIEW', tenantShortRef: enforcementRef(D, 'TNT') })
    expect(await siteStatus(D)).toBe('SUBDOMAIN_ONLY')

    const review = (totpCode: string) => ({ reviewId: pending.reviewId, reviewReason: 'Evidence independently confirmed', totpCode })
    expect((await post('reviews', OPERATOR, review(computeOpsStaffTotpCodeAt(keys.operator.base32Key)))).status).toBe(403)
    const good = computeOpsStaffTotpCodeAt(keys.admin.base32Key)
    const wrong = String((Number(good) + 1) % 1_000_000).padStart(6, '0')
    expect((await post('reviews', ADMIN, review('12ab'))).status).toBe(400)
    expect((await post('reviews', ADMIN, review(wrong))).status).toBe(403)
    expect(await siteStatus(D)).toBe('SUBDOMAIN_ONLY')

    expect((await post('reviews', ADMIN, review(computeOpsStaffTotpCodeAt(keys.admin.base32Key)))).status).toBe(200)
    expect(await siteStatus(D)).toBe('FROZEN')
    expect(await sql('SELECT site_status FROM edge_route WHERE tenant_id = $1::uuid', [D])).toEqual([{ site_status: 'FROZEN' }])
    expect(await siteStatus(A)).toBe('SUBDOMAIN_ONLY')

    const snapshot = await enforcement()
    expect(snapshot.pendingReviews.some((r) => r.reviewId === pending.reviewId)).toBe(false)
    expect(snapshot.tenants.find((t) => t.tenantName === 'flow-d')?.siteStatus).toBe('FROZEN')
    expect(snapshot.activeActions.find((a) => a.kind === 'SITE_FREEZE')).toMatchObject({
      tenantShortRef: enforcementRef(D, 'TNT'),
      merchantNotice: body.merchantNotice,
      initiatorLabel: enforcementRef(OPERATOR.id, 'STF'),
      reviewerLabel: enforcementRef(ADMIN.id, 'STF'),
    })
    expect(await auditCount(ADMIN, 'SITE_FREEZE', reason)).toBe(1)
  })

  it('a revoked request disappears and never freezes the site', async () => {
    const reason = 'Freeze request raised by mistake'
    expect((await post('actions', OPERATOR, actionBody(B, 'SITE_FREEZE', reason, { reviewMode: 'SECOND_PERSON' }))).status).toBe(200)
    const find = async () => (await enforcement()).pendingReviews.find((r) => r.internalReason === reason)
    const { reviewId } = must(await find(), 'pending freeze')
    const revokeReason = 'Evidence was for another site'
    expect((await post('revoke', OPERATOR, { reviewId, revokeReason })).status).toBe(200)
    expect(await find()).toBeUndefined()
    expect(await siteStatus(B)).toBe('SUBDOMAIN_ONLY')
    expect(await auditCount(OPERATOR, 'SITE_FREEZE', revokeReason)).toBe(1)
  })

  it('a page takedown is never active on one person alone', async () => {
    const response = await post('actions', OPERATOR, actionBody(A, 'PAGE_TAKEDOWN', 'Infringing home page', { targetPagePath: '/' }))
    expect(response.status).toBeLessThan(500)
    expect(await sql(`SELECT id FROM enforcement_action WHERE kind = 'PAGE_TAKEDOWN'`)).toEqual([])
  })
})

describe('who may write', () => {
  const attempts = async (who: Staff | null | undefined): Promise<number[]> => {
    const report = await newReport(A)
    const statuses: number[] = []
    for (const [key, body, id] of [
      ['pause', pauseBody('PLATFORM', 'PLATFORM_ALL', 'Not allowed to pause'), ''],
      ['resume', resumeBody([A], Date.now() + 60_000, 'Not allowed to resume'), ''],
      ['triage', triageBody(report, A), ''],
      ['actions', actionBody(A, 'WARNING', 'Not allowed to warn'), ''],
    ] as const) {
      statuses.push((await post(key, who, body, id)).status)
    }
    return statuses
  }

  it('support and finance staff are refused, and so is a request without a session', async () => {
    const before = await writeCounts()
    expect(await attempts(SUPPORT)).toEqual([403, 403, 403, 403])
    expect(await attempts(FINANCE)).toEqual([403, 403, 403, 403])
    expect(await attempts(null)).toEqual([401, 401, 401, 401])
    expect(await writeCounts()).toEqual(before)
  })

  it('the read-only QA session is refused', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', QA.email)
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', A)
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-for-this-test')
    try {
      const before = await writeCounts()
      await signInAs(QA, true)
      expect((await sessionRoute(new Request(`${ORIGIN}/api/ops/session`))).status).toBe(200) // the session itself is valid
      expect(await attempts(undefined)).toEqual([403, 403, 403, 403])
      expect(await writeCounts()).toEqual(before)
    } finally {
      vi.unstubAllEnvs()
      vi.stubEnv('APP_PROFILE', 'local')
      vi.stubEnv('OPS_SESSION_SECRET', SIGNING)
    }
  })
})
