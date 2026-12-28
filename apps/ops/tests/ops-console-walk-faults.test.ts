// Faults reproduced in a browser walk of the staff console: the staff audit page, role-gated controls,
// the verification appeal ticket and the published site address. Real migrations on PGlite.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { KybPendingReview } from '@/app/kyb/[caseId]/pending-review'
import { formatActionTypeLabel } from '@/app/staff-audit/staff-audit-model'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { readOpsKybAppealTicket, readPendingOpsKybReview, submitOpsKybDecisionFromApi } from '@/server/ops-kyb-processing-api'
import { queryStaffAuditLogs } from '@/server/staff-actions'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { decideKybCaseInDb } from '../../../packages/db-repositories/src/ops-kyb-case-version-repo.ts'
import { getOpsTenantDetailFromDb, listOpsTenantsFromDb } from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import enCopy from '../src/app/staff-audit/messages.en.json'
import zhCopy from '../src/app/staff-audit/messages.zh-CN.json'

vi.mock('server-only', () => ({}))

const id = (n: number) => `0f7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, PENDING_SITE, ADMIN, OPS, SUPPORT, REVIEWER, OWNER] = [id(1), id(2), id(21), id(22), id(23), id(24), id(25)] as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const [CASE_A, CASE_B, TICKET_A, TICKET_B, SITE, SITE_B] = [id(31), id(32), id(41), id(42), id(51), id(52)] as [string, string, string, string, string, string]

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<T>) =>
  db.asPlatform({ staffId: ADMIN, reason: 'walk fault fixtures' }, fn as never) as Promise<T>

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [TENANT, 'walk-lamp'],
      [PENDING_SITE, 'walk-draft'],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [user, email, name, role] of [
      [ADMIN, 'admin@walk.test', 'Aisha Admin', 'PLATFORM_ADMIN'],
      [OPS, 'ops@walk.test', 'Omar Ops', 'OPERATIONS'],
      [SUPPORT, 'support@walk.test', 'Siti Support', 'SUPPORT'],
      [REVIEWER, 'reviewer@walk.test', 'Ravi Reviewer', 'REVIEWER'],
    ]) {
      await tx.query('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [user, email, name])
      await tx.query('INSERT INTO staff_account(user_id, role) VALUES ($1, $2)', [user, role])
    }
    await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@walk.test', 'Merchant Owner')", [OWNER])
    await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
    for (const [caseId, tenant] of [
      [CASE_A, TENANT],
      [CASE_B, PENDING_SITE],
    ]) {
      await tx.query(
        `INSERT INTO kyb_case(id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at, risk_level)
         VALUES ($1, $2, 'Acme Sdn Bhd', 'MY', '201801012345', 'Tan Ah Kow', '8 Jalan Ampang', 'IN_REVIEW', now() - interval '1 hour', 'LOW')`,
        [caseId, tenant],
      )
    }
    await tx.query(
      `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at)
       VALUES ($1, $2, 1, 'COMPANY', 'Acme Sdn Bhd', 'SYNTH_SCREEN', '2026.1', 'walk-screen-0001', 'CLEAR', now())`,
      [TENANT, CASE_A],
    )
    for (const [ticket, tenant, caseId] of [
      [TICKET_A, TENANT, CASE_A],
      [TICKET_B, PENDING_SITE, CASE_B],
    ]) {
      await tx.query(
        `INSERT INTO ticket(id, tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1, $2, 'KYB', 'HIGH', 'KYB appeal', 'ADMIN', $3, $4::jsonb)`,
        [ticket, tenant, OWNER, JSON.stringify({ kybCaseId: caseId })],
      )
    }
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

// Each row staff code writes: an audit action, or a staff_action type carried in the metadata
const STAFF_AUDIT_ROWS = [
  'tenant.ops_detail_view',
  'tenant.frozen',
  'tenant.site_frozen',
  'tenant.emergency_offline',
  'tenant.emergency_restore',
  'tenant.unfrozen',
  'abuse_report.triage',
  'abuse_report.resolve',
  'abuse_report.insert',
  'abuse_report.update',
  'abuse_report.register',
  'abuse_report.takedown',
  'abuse_report.counter_notice',
  'abuse_report.decision',
  'abuse_report.takedown_recorded',
  'abuse_report.counter_notice_recorded',
  'abuse_report.decision_recorded',
  'official_request.register',
  'official_request.verify',
  'official_request.disclose',
  'staff_account.created',
  'staff_account.creation_reverted',
  'staff_account.deactivated',
  'staff_account.role_updated',
  'wallet.adjustment_review',
  'wallet.bank_topup_review',
  'wallet.receiving_account_saved',
  'metering.reconciliation_acknowledge',
  'billing.price_list_created',
  'billing.price_list_item_added',
  'billing.price_list_item_removed',
  'billing.price_list_published',
  'billing.fx_rate_recorded',
  'agency_commission.review',
  'referral.share_rate.set',
  'help_article.create',
  'help_article.update',
  'help_article.publish',
  'help_article.unpublish',
  'kyb.screening.read',
  'kyb.screening.manual',
  'kyb.document.open',
  'support.access.request',
  'support.ticket.read',
  'support.ticket.claim',
  'support.ticket.reply',
  'support.ticket.resolve',
  'support.ticket.close',
  'privacy.request.forward',
  'privacy.request.note',
  'privacy.request.close',
  'privacy.request.take',
  'privacy.request.verify',
  'privacy.request.erase',
  'privacy.request.export',
  'privacy.erasure.files',
  'enforcement.warning_issued',
  'enforcement.freeze_requested',
  'enforcement.freeze_rejected',
  'enforcement.site_frozen',
  'enforcement.lifted',
  'enforcement.appeal_upheld',
  'enforcement.appeal_overturned',
  'compliance.tenant_offboard.purge',
  'compliance.tenant_offboard.retry',
  'compliance.processing_activity.appended',
  'model_preset.save',
  'inquiry.sending_resumed',
  'dispute.evidence.item_updated',
  'dispute.evidence.submitted',
  'ops_queue_item.insert',
  'ops_queue_item.update',
  'ops_queue_item.status',
  'feature_flag.insert',
  'feature_flag.update',
]
const STAFF_ACTION_TYPES = [
  'TENANT_FREEZE',
  'TENANT_UNFREEZE',
  'SITE_TAKEDOWN',
  'SITE_RESTORE',
  'AUTOMATION_PAUSE',
  'AUTOMATION_RESUME',
  'FREE_LIMIT_ADJUST',
  'CREDIT_GRANT',
  'LEDGER_REVERSAL',
  'REFUND_REQUEST_DECISION',
  'MANUAL_TOPUP',
  'ENFORCEMENT_WARNING',
  'PAGE_TAKEDOWN',
  'PAGE_RESTORE',
  'SITE_FREEZE',
  'SERVICE_TERMINATION',
  'APPEAL_DECISION',
  'KYB_DECISION',
  'FEATURE_FLAG_CHANGE',
  'MODEL_ENDPOINT_TOGGLE',
  'MODEL_ROUTING_CHANGE',
  'MODEL_BUDGET_CHANGE',
  'AI_ELIGIBILITY_DECISION',
  'INDUSTRY_PACK_RELEASE',
  'ANNOUNCEMENT_PUBLISH',
  'TENANT_DATA_ACCESS',
  'KYB_DOCUMENT_VIEW',
  'AUTHORITY_DISCLOSURE',
  'DATA_EXPORT',
  'DATA_ERASURE',
  'COMPLIANCE_CONFIG_CHANGE',
]

describe('/staff-audit', () => {
  beforeAll(async () => {
    // what merchants did themselves, plus a platform job under the system account
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, async (tx) => {
      for (const action of ['page.created', 'fact.confirm', 'release.publish', 'payout_account.added', 'contact.privacy_request']) {
        await tx.query(
          "INSERT INTO audit_log(tenant_id, actor_type, actor_id, action, target_type, request_id) VALUES ($1, 'USER', $2, $3, 'page', 'merchant-row')",
          [TENANT, OWNER, action],
        )
      }
    })
    await db.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'scheduled job' }, async (tx) => {
      await tx.query(
        "INSERT INTO audit_log(actor_type, action, target_type, request_id) VALUES ('STAFF', 'ops_queue_item.insert', 'ops_queue_item', 'system-row')",
      )
    })
    await asPlatform(async (tx) => {
      for (const [i, action] of STAFF_AUDIT_ROWS.entries()) {
        await tx.query("INSERT INTO audit_log(actor_type, action, target_type, request_id) VALUES ('STAFF', $1, 'tenant', $2)", [action, `row-${i}`])
      }
      for (const [i, type] of STAFF_ACTION_TYPES.entries()) {
        await tx.query(
          `INSERT INTO audit_log(actor_type, action, target_type, request_id, metadata)
           VALUES ('STAFF', 'staff_action.effective', 'staff_action', $1, jsonb_build_object('action_type', $2::text))`,
          [`type-${i}`, type],
        )
      }
    })
  }, 60_000)

  const all = async (filters: { actionType?: string; requestId?: string } = {}) => {
    const items = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof queryStaffAuditLogs>> = await queryStaffAuditLogs({ db }, { staffId: ADMIN, ...filters, cursor, limit: 100 })
      items.push(...page.items)
      cursor = page.nextCursor
    } while (cursor)
    return items
  }

  it('lists only what staff did', async () => {
    const items = await all()
    expect(items.some((item) => item.requestId === 'merchant-row' || item.requestId === 'system-row')).toBe(false)
    expect(items.filter((item) => /^(row|type)-/.test(item.requestId))).toHaveLength(STAFF_AUDIT_ROWS.length + STAFF_ACTION_TYPES.length)
  })

  it('names the staff member as the staff directory does', async () => {
    const [item] = await all({ requestId: 'row-0' })
    expect(item?.operatorName).toBe('Aisha Admin')
  })

  it('gives every staff action its own name in both languages', async () => {
    const items = (await all()).filter((item) => /^(row|type)-/.test(item.requestId))
    const source = (requestId: string) => (requestId.startsWith('row-') ? STAFF_AUDIT_ROWS : STAFF_ACTION_TYPES)[Number(requestId.split('-')[1])]
    for (const copy of [enCopy, zhCopy]) {
      const unnamed = items.filter((item) => formatActionTypeLabel(item.actionType, copy) === copy.actions.OTHER).map((item) => source(item.requestId))
      expect(unnamed).toEqual([])
    }
  })

  it('calls a site freeze a site freeze, not a tenant freeze', async () => {
    const siteFreezes = await all({ actionType: 'SITE_FREEZE' })
    expect(siteFreezes.map((item) => item.requestId).sort()).toEqual(
      [
        `row-${STAFF_AUDIT_ROWS.indexOf('tenant.site_frozen')}`,
        `row-${STAFF_AUDIT_ROWS.indexOf('enforcement.site_frozen')}`,
        `type-${STAFF_ACTION_TYPES.indexOf('SITE_FREEZE')}`,
      ].sort(),
    )
    expect(formatActionTypeLabel('SITE_FREEZE', enCopy)).toBe('Site freeze')
    expect(formatActionTypeLabel('SITE_FREEZE', zhCopy)).toBe('站点冻结')
  })
})

describe('tenant page controls follow the server role list', () => {
  const render = async (staffRole: string) => {
    const detail = await getOpsTenantDetailFromDb(db, { staffId: ADMIN, tenantId: TENANT })
    const pendingActions = [
      {
        id: id(90),
        staffId: ADMIN,
        tenantId: TENANT,
        actionType: 'TENANT_FREEZE',
        status: 'PENDING_REVIEW' as const,
        riskLevel: 'HIGH' as const,
        reviewMode: 'SECOND_PERSON' as const,
        reason: 'freeze drill reason',
        requestedAt: '2026-12-02T00:00:00.000Z',
        effectiveAt: null,
        reviewedBy: null,
        reviewedAt: null,
        reviewNote: null,
      },
    ]
    return renderToStaticMarkup(
      h(TenantDetailWorkbench, {
        tenantId: TENANT,
        locale: 'en',
        liveDetail: {
          connected: true,
          staff: { staffId: OPS, staffRole, displayName: 'x', email: 'x@walk.test' } as never,
          detail: { ...detail, pendingActions },
        },
      }),
    )
  }

  it.each(['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'])('offers freeze and takedown to %s', async (role) => {
    const html = await render(role)
    expect(html).toContain('data-ops-action="freeze-toggle"')
    expect(html).toContain('data-ops-action="emergency-offline-toggle"')
    expect(html).toContain('data-review-gate-action="open-approve"')
  })

  it.each(['SUPPORT', 'FINANCE_OPS'])('offers %s neither, nor the freeze approval', async (role) => {
    const html = await render(role)
    expect(html).not.toContain('data-ops-action="freeze-toggle"')
    expect(html).not.toContain('data-ops-action="emergency-offline-toggle"')
    expect(html).not.toContain('data-review-gate-action="open-approve"')
    expect(html).toContain('freeze drill reason')
  })
})

describe('company verification', () => {
  it('names the roles that can confirm a pending decision', async () => {
    await submitOpsKybDecisionFromApi(db, {
      staffId: ADMIN,
      caseId: CASE_B,
      body: {
        expectedVersion: 1,
        decision: 'REJECTED',
        reason: 'Registry record does not match',
        merchantRequest: { items: [], note: 'Expired.' },
        idempotencyKey: 'walk-pending-0001',
        staffRiskLevel: 'HIGH',
        reviewMode: 'SECOND_PERSON',
      },
    })
    const pending = await readPendingOpsKybReview(db, { staffId: REVIEWER, caseId: CASE_B })
    expect(pending?.canConfirm).toBe(false)
    for (const [locale, words] of [
      ['en', 'with the platform administrator or operations role'],
      ['zh-CN', '平台管理员或运营角色'],
    ] as const) {
      expect(renderToStaticMarkup(h(KybPendingReview, { ...(pending as NonNullable<typeof pending>), locale }))).toContain(words)
    }
  })

  it('shows the appeal ticket on the case and closes it with the approval, not with a rejection', async () => {
    const status = async (ticket: string) =>
      (await asPlatform((tx) => tx.query('SELECT status FROM ticket WHERE id = $1::uuid', [ticket]))).rows[0] as { status: string } | undefined
    expect(await readOpsKybAppealTicket(db, { staffId: REVIEWER, caseId: CASE_A })).toEqual({ ticketId: TICKET_A, tenantId: TENANT, status: 'OPEN' })

    // the proposal left waiting above is withdrawn: nobody decides past it
    await asPlatform((tx) =>
      tx.query(
        "UPDATE staff_action SET status = 'REVOKED', revoked_by = staff_id, revoke_reason = 'walk cleanup' WHERE target_ref = $1 AND status = 'PENDING_REVIEW'",
        [CASE_B],
      ),
    )
    const rejected = await decideKybCaseInDb(db, {
      staffId: OPS,
      caseId: CASE_B,
      expectedVersion: 1,
      decision: 'REJECTED',
      reason: 'Registry record does not match',
      idempotencyKey: 'walk-reject-0001',
    })
    expect(rejected).toMatchObject({ ok: true, status: 'EFFECTIVE' })
    expect((await status(TICKET_B))?.status).toBe('OPEN')

    const approved = await decideKybCaseInDb(db, {
      staffId: OPS,
      caseId: CASE_A,
      expectedVersion: 1,
      decision: 'APPROVED',
      reason: 'Registry record matches the appeal evidence',
      idempotencyKey: 'walk-approve-0001',
    })
    expect(approved).toMatchObject({ ok: true, status: 'EFFECTIVE' })
    expect((await status(TICKET_A))?.status).toBe('CLOSED')
    const closes = await asPlatform((tx) =>
      tx.query("SELECT staff_id::text FROM audit_log WHERE action = 'support.ticket.close' AND target_id = $1::uuid", [TICKET_A]),
    )
    expect(closes.rows).toEqual([{ staff_id: OPS }])
  })
})

describe('published site address', () => {
  const domain = async (tenantId: string) => (await listOpsTenantsFromDb(db, { staffId: ADMIN, tenantIds: [tenantId] }))[0]?.primaryDomain ?? null

  it('is empty before anything is published', async () => {
    expect(await domain(PENDING_SITE)).toBeNull()
  })

  it('is the platform address once a release is live, and the own domain once one is active', async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'walk-sites.test')
    // a published release as the publish function leaves it; its own guards are not under test here
    await tdb.admin.query('ALTER TABLE site_release DISABLE TRIGGER USER')
    await tdb.admin.query('ALTER TABLE site_release DROP CONSTRAINT site_release_qa_required')
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, async (tx) => {
      await tx.query('INSERT INTO site(id, tenant_id) VALUES ($1, $2)', [SITE, TENANT])
      const spec = await tx.query<{ id: string }>(
        `INSERT INTO site_spec_version(tenant_id, site_id, version, schema_version, spec, author_type, status)
         VALUES ($1, $2, 1, '1', '{}'::jsonb, 'SYSTEM', 'APPROVED') RETURNING id`,
        [TENANT, SITE],
      )
      await tx.query(
        `INSERT INTO site_release(tenant_id, site_id, spec_version_id, status, fact_check, published_at)
         VALUES ($1, $2, $3, 'LIVE', '{}'::jsonb, now())`,
        [TENANT, SITE, spec.rows[0]?.id],
      )
    })
    await tdb.admin.query('ALTER TABLE site_release ENABLE TRIGGER USER')
    expect(await domain(TENANT)).toBe('walk-lamp.walk-sites.test')
    const detail = await getOpsTenantDetailFromDb(db, { staffId: ADMIN, tenantId: TENANT })
    const html = renderToStaticMarkup(h(TenantDetailWorkbench, { tenantId: TENANT, locale: 'en', liveDetail: { connected: true, detail } }))
    expect(html).toContain('walk-lamp.walk-sites.test (Default subdomain only)')
    expect(html).not.toContain('No published site address yet')

    // the merchant adds the domain, DNS verification (platform role) activates it
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query("INSERT INTO site_domain(tenant_id, site_id, hostname, is_primary) VALUES ($1, $2, 'www.walklamp.example', true)", [TENANT, SITE]),
    )
    expect(await domain(TENANT)).toBe('walk-lamp.walk-sites.test')
    await asPlatform((tx) =>
      tx.query("UPDATE site_domain SET status = 'ACTIVE', ownership_verified_at = now(), activated_at = now() WHERE hostname = 'www.walklamp.example'"),
    )
    expect(await domain(TENANT)).toBe('www.walklamp.example')
    expect(SITE_B).toBeTruthy()
  })
})
