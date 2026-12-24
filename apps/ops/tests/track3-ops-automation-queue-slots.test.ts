import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as pauseRoute } from '../src/app/api/ops/automation/pause/route'
import { POST as executeRoute } from '../src/app/api/ops/automation/resume/[id]/execute/route'
import { POST as resumeRoute } from '../src/app/api/ops/automation/resume/route'
import { GET as automationSnapshotRoute } from '../src/app/api/ops/automation/route'
import { parseAutomationControlSnapshotPayload, toShortEntityRef } from '../src/app/automation-control/automation-control-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const { dbMock, jar } = vi.hoisted(() => ({ dbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => (jar.has(key) ? { name: key, value: jar.get(key) } : undefined) }),
  headers: async () => new Headers(),
}))

const ORIGIN = 'https://ops.residential-agent.com'
const SIGNING = 'track3-ops-automation-queue-slots-secret-2026'

const OPERATOR = { id: 'e9100000-0000-4000-8000-000000000001', email: 'ops.auto.operator@platform.example', role: 'OPERATIONS' as const }
const ADMIN = { id: 'e9100000-0000-4000-8000-000000000002', email: 'ops.auto.admin@platform.example', role: 'PLATFORM_ADMIN' as const }
const MERCHANT_USER = 'e9100000-0000-4000-8000-000000000010'

const TENANT_ELIGIBLE = 'a9100000-0000-4000-8000-000000000001'
const TENANT_ENFORCED = 'b9100000-0000-4000-8000-000000000002'
const TENANT_REVOKED = 'c9100000-0000-4000-8000-000000000003'

const PLAN_A = 'd9100000-0000-4000-8000-000000000001'
const CONN_A = 'd9100000-0000-4000-8000-000000000002'
const ACCT_A = 'd9100000-0000-4000-8000-000000000003'
const GRANT_A = 'd9100000-0000-4000-8000-000000000004'
const GRANT_REVOKED = 'd9100000-0000-4000-8000-000000000005'

let fixture: TestDb
let db: Db

async function signIn(who: { readonly id: string; readonly email: string; readonly role: 'OPERATIONS' | 'PLATFORM_ADMIN' }) {
  const iat = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId: who.id, email: who.email, role: who.role, mfaVerified: true, iat, exp: iat + 3600 }, SIGNING))
}

async function sql<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  return db.asPlatform({ staffId: ADMIN.id, reason: 'track3 automation queue slots fixture' }, async (tx) => (await tx.query<R>(text, params)).rows)
}

async function pausedBy(tenantId: string): Promise<string | null> {
  return (await sql<{ by: string | null }>(`SELECT app_automation_paused_by($1::uuid, 'social.post') AS by`, [tenantId]))[0]?.by ?? null
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', SIGNING)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'ops')
  dbMock.mockResolvedValue(db)

  await fixture.admin.transaction(async (tx) => {
    for (const table of ['site_domain', 'autopilot_grant', 'social_post']) {
      await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    }
    await tx.query('SET LOCAL ROLE app_platform')
    for (const s of [OPERATOR, ADMIN]) {
      await tx.query('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $2, now())', [s.id, s.email])
      await tx.query('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [s.id, s.role])
    }
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'merchant@auto.example', 'Merchant', now())`, [
      MERCHANT_USER,
    ])

    for (const [id, slug, name] of [
      [TENANT_ELIGIBLE, 'auto-eligible', 'Auto Eligible Co'],
      [TENANT_ENFORCED, 'auto-enforced', 'Auto Enforced Co'],
      [TENANT_REVOKED, 'auto-revoked', 'Auto Revoked Co'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $3, $3, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug, name],
      )
    }

    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $1, 'en', ARRAY['en'])`, [TENANT_ELIGIBLE])
    await tx.query(
      `INSERT INTO site_domain (tenant_id, site_id, hostname, status, is_primary)
       VALUES ($1, $1, 'lighting.auto-eligible.example', 'PENDING_DNS', true)`,
      [TENANT_ELIGIBLE],
    )

    // Seed social_post slots on TENANT_ELIGIBLE: 3 active (2 SCHEDULED + 1 PLANNED), 1 CANCELLED, 1 PUBLISHED => total 5
    await tx.query(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by)
       VALUES ($1, $2, 'social.post', 'LINKEDIN', now() + interval '30 days', $3)`,
      [GRANT_A, TENANT_ELIGIBLE, MERCHANT_USER],
    )
    await tx.query(`INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES ($1, $2, 'BUNDLE_SOCIAL', 'team-auto-1')`, [
      CONN_A,
      TENANT_ELIGIBLE,
    ])
    await tx.query(
      `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id)
       VALUES ($1, $2, $3, 'BUNDLE_SOCIAL', 'LINKEDIN', 'li-auto-1')`,
      [ACCT_A, TENANT_ELIGIBLE, CONN_A],
    )
    await tx.query(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, DATE '2026-12-21')`, [PLAN_A, TENANT_ELIGIBLE])

    const seededStates = ['SCHEDULED', 'SCHEDULED', 'PLANNED', 'CANCELLED', 'PUBLISHED'] as const
    for (let i = 0; i < seededStates.length; i++) {
      const state = seededStates[i]
      await tx.query(
        `INSERT INTO social_post (
           id, tenant_id, content_plan_id, social_account_id, platform, media_type, language,
           caption, publish_at, status, autopilot_grant_id, generation_model, prompt_version,
           cancel_reason, cancelled_at, published_at
         ) VALUES (
           $1, $2, $3, $4, 'LINKEDIN', 'TEXT_ONLY', 'en',
           'Fixture post', now() + interval '2 days', $5, $6, 'fixture-model', 'fixture@1',
           $7, $8, $9
         )`,
        [
          `d9200000-0000-4000-8000-00000000000${i + 1}`,
          TENANT_ELIGIBLE,
          PLAN_A,
          ACCT_A,
          state,
          GRANT_A,
          state === 'CANCELLED' ? 'MERCHANT' : null,
          state === 'CANCELLED' ? new Date() : null,
          state === 'PUBLISHED' ? new Date() : null,
        ],
      )
    }

    // Seed revoked autopilot_grant on TENANT_REVOKED
    await tx.query(
      `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by, status, revoked_at, revoked_by, revoke_reason)
       VALUES ($1, $2, 'social.post', '*', now() + interval '30 days', $3, 'REVOKED', now(), $3, 'Merchant revoked')`,
      [GRANT_REVOKED, TENANT_REVOKED, MERCHANT_USER],
    )

    await tx.query('RESET ROLE')
    for (const table of ['site_domain', 'autopilot_grant', 'social_post']) {
      await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    }
  })

  // Seed active enforcement_action on TENANT_ENFORCED under staff session
  await db.asPlatform({ staffId: OPERATOR.id, reason: 'seed active enforcement warning', tenantId: TENANT_ENFORCED }, async (tx) => {
    const sa = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'ENFORCEMENT_WARNING', 'tenant', $2::text, 'Active compliance warning', 'NORMAL', 'NONE', 'idem-seed-enforce-warn-001')
       RETURNING id::text`,
      [OPERATOR.id, TENANT_ENFORCED],
    )
    await tx.query(
      `INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
       VALUES ($1::uuid, 'WARNING', 'FRAUD', $2::uuid, 'Active compliance warning on account', $3::uuid)`,
      [TENANT_ENFORCED, sa.rows[0]?.id, OPERATOR.id],
    )
  })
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

describe('Track 3 OPS:/automation-control real slots, eligibility blocks, and uncapped resume queue', () => {
  it('returns stored social_post slot counts, custom primary domain, and ENFORCEMENT_ACTIVE / AUTH_REVOKED blocks', async () => {
    await signIn(ADMIN)
    const resp = await automationSnapshotRoute()
    expect(resp.status).toBe(200)
    const parsed = parseAutomationControlSnapshotPayload(await resp.json())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const eligible = parsed.snapshot.tenants.find((t) => t.tenantName === 'Auto Eligible Co')
    const enforced = parsed.snapshot.tenants.find((t) => t.tenantName === 'Auto Enforced Co')
    const revoked = parsed.snapshot.tenants.find((t) => t.tenantName === 'Auto Revoked Co')

    expect(eligible).toMatchObject({
      primaryDomain: 'lighting.auto-eligible.example',
      eligibility: 'ELIGIBLE',
      blockReasonCode: null,
      originalReceiptSlots: 5,
      remainingActiveSlots: 3,
      cancelledByMerchantSlots: 1,
      historicalConsumedSlots: 1,
    })
    expect(enforced).toMatchObject({
      eligibility: 'INELIGIBLE',
      blockReasonCode: 'ENFORCEMENT_ACTIVE',
    })
    expect(revoked).toMatchObject({
      eligibility: 'INELIGIBLE',
      blockReasonCode: 'AUTH_REVOKED',
    })
  })

  it('blocks resuming enforced or revoked-grant tenants while allowing platform resume of eligible tenants and keeping resume queue uncapped past 105 pause actions', async () => {
    await signIn(OPERATOR)

    // 1. Pause platform
    const pauseResp = await pauseRoute(
      new Request(`${ORIGIN}/api/ops/automation/pause`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          scope: 'PLATFORM',
          targetIdentifier: 'PLATFORM_ALL',
          reason: 'Platform pause for maintenance verification',
          idempotencyKey: 'idem-track3-auto-pause-0001',
        }),
      }),
    )
    expect(pauseResp.status).toBe(200)

    // 2. Attempting to include an enforced or revoked-grant tenant in resume is rejected with 409
    for (const blockedId of [TENANT_ENFORCED, TENANT_REVOKED]) {
      const badResume = await resumeRoute(
        new Request(`${ORIGIN}/api/ops/automation/resume`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({
            reviewMode: 'DELAYED',
            scope: 'PLATFORM',
            targetIdentifier: 'PLATFORM_ALL',
            effectiveAt: new Date(Date.now() + 60_000).toISOString(),
            reason: 'Attempt with ineligible tenant',
            idempotencyKey: `idem-bad-resume-${blockedId.slice(-6)}`,
            eligibleTenantRefs: [toShortEntityRef(TENANT_ELIGIBLE, 'TNT'), toShortEntityRef(blockedId, 'TNT')],
          }),
        }),
      )
      expect(badResume.status).toBe(409)
    }

    // 3. Resuming only the eligible tenant succeeds (enforced & revoked tenants are excluded without triggering RESUME_ALL_HELD)
    const dueMs = Date.now() + 1_200
    const goodResumeKey = 'idem-good-platform-resume-0001'
    const goodResume = await resumeRoute(
      new Request(`${ORIGIN}/api/ops/automation/resume`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          reviewMode: 'DELAYED',
          scope: 'PLATFORM',
          targetIdentifier: 'PLATFORM_ALL',
          effectiveAt: new Date(dueMs).toISOString(),
          reason: 'Resume eligible tenants only',
          idempotencyKey: goodResumeKey,
          eligibleTenantRefs: [toShortEntityRef(TENANT_ELIGIBLE, 'TNT')],
        }),
      }),
    )
    expect(goodResume.status).toBe(200)

    await new Promise((resolve) => setTimeout(resolve, Math.max(0, dueMs - Date.now()) + 60))
    const resumeRow = await sql<{ id: string }>('SELECT id::text FROM staff_action WHERE idempotency_key = $1', [goodResumeKey])
    const actionRef = toShortEntityRef(resumeRow[0]?.id ?? '', 'RES')

    const execResp = await executeRoute(
      new Request(`${ORIGIN}/api/ops/automation/resume/${actionRef}/execute`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: actionRef }) },
    )
    expect(execResp.status).toBe(200)

    // Eligible tenant is unpaused; enforced and revoked tenants received tenant-level pauses and remain paused
    expect(await pausedBy(TENANT_ELIGIBLE)).toBeNull()
    expect(await pausedBy(TENANT_ENFORCED)).toBe('PLATFORM')
    expect(await pausedBy(TENANT_REVOKED)).toBe('PLATFORM')

    // 4. Insert 105 subsequent AUTOMATION_PAUSE rows on TENANT_ENFORCED and verify the executed resume awaiting post-review is NOT evicted by a shared LIMIT 100 cap
    await db.asPlatform({ staffId: OPERATOR.id, reason: 'seed 105 pause rows to test queue cap' }, async (tx) => {
      for (let i = 1; i <= 105; i++) {
        await tx.query(
          `INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, params, idempotency_key)
           VALUES ($1::uuid, $2::uuid, 'AUTOMATION_PAUSE', 'Repeated pause burst entry', $3::jsonb, $4)`,
          [
            OPERATOR.id,
            TENANT_ENFORCED,
            JSON.stringify({ scope: 'TENANT', targetIdentifier: toShortEntityRef(TENANT_ENFORCED, 'TNT') }),
            `idem-burst-pause-${String(i).padStart(6, '0')}`,
          ],
        )
      }
    })

    const afterBurstResp = await automationSnapshotRoute()
    expect(afterBurstResp.status).toBe(200)
    const afterBurst = parseAutomationControlSnapshotPayload(await afterBurstResp.json())
    expect(afterBurst.ok).toBe(true)
    if (!afterBurst.ok) return

    const keptResume = afterBurst.snapshot.delayedResumes.find((r) => r.idempotencyKey === goodResumeKey)
    expect(keptResume).toBeDefined()
    expect(keptResume).toMatchObject({
      actionRef,
      status: 'executed_pending_post_review',
      totalRemainingActiveSlots: 3,
      resumedActiveSlots: 3,
      resurrectedCancelledSlots: 0,
    })
  })
})
