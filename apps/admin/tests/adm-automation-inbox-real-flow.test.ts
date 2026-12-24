// Page items #11 /automation/approvals and #49 /marketing/grants/workbench: a real pending item is decided once, a revoked
// authorization stops the automation. Real handlers, migrations and `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as feedback } from '@/app/api/help/feedback/route'
import { POST as revoke } from '@/app/api/merchant/automation/grants/[grantId]/revoke/route'
import { GET as grants, POST as sign } from '@/app/api/merchant/automation/grants/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import { GET as queue } from '@/app/api/merchant/workflows/runs/route'
import { parseApprovalsWorkspacePayload } from '@/app/automation/approvals/automation-approvals-model'
import { resolveGrantsSnapshotFromHttp, resolveWorkflowsSnapshotFromHttp } from '@/app/marketing/grants/workbench/automation-grants-model'
import { executeF5InteractionAction } from '@/server/f5-interactions-pg'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#11 / #49 approvals and standing grants', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const post = (url: string, body: unknown, origin = ORIGIN) =>
    new Request(`${ORIGIN}${url}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const approval = (id: string, body: unknown) => decide(post(`/api/merchant/workflows/approvals/${id}`, body), { params: Promise.resolve({ approvalId: id }) })
  const revokeGrant = (id: string) =>
    revoke(post(`/api/merchant/automation/grants/${id}/revoke`, { stepUpCode: '' }), { params: Promise.resolve({ grantId: id }) })
  const pending = async () => resolveWorkflowsSnapshotFromHttp(200, await (await queue()).json()).approvals
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const inbox = async (fields: Record<string, string>) => {
    const session = users.boss as never
    const result = await executeF5InteractionAction(session, new Map(Object.entries(fields)))
    expect(result.ok).toBe(true)
    return (result as unknown as { data: { interactionId: string; status: string } }).data
  }
  const comment = () =>
    inbox({
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Sam Buyer',
      bodyText: 'What is the warranty period?',
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [name, tenant, role] of [
      ['boss', 'acme', 'OWNER'],
      ['viewer', 'acme', 'VIEWER'],
      ['other', 'other', 'OWNER'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [tenant],
      )
      await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      const rows = await sql<{ tenant_id: string; user_id: string }>(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2
         RETURNING tenant_id::text, user_id::text`,
        [tenant, `${name}@x.test`, role],
      )
      users[name] = { tenantId: rows[0]?.tenant_id ?? '', userId: rows[0]?.user_id ?? '' }
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('approves or rejects a real drafted reply once, by a permitted member of that workspace only', async () => {
    as('boss')
    const first = await comment()
    const second = await comment()
    expect((await pending()).map((a) => a.id).sort()).toEqual([first.interactionId, second.interactionId].sort())
    const page = parseApprovalsWorkspacePayload({ workflowsPayload: await (await queue()).json(), grantsPayload: {} })
    expect(page.snapshot.approvals).toHaveLength(2)

    as('viewer')
    expect((await approval(first.interactionId, { decision: 'APPROVE' })).status).toBe(403)
    as('other')
    expect(await pending()).toEqual([])
    expect((await approval(first.interactionId, { decision: 'APPROVE' })).status).toBe(404)

    as('boss')
    expect((await approval(first.interactionId, { decision: 'approve' })).status).toBe(200)
    expect((await approval(first.interactionId, { decision: 'approve' })).status).toBe(409)
    expect((await approval(second.interactionId, { decision: 'REJECT', reason: 'Wrong warranty' })).status).toBe(200)
    expect(await pending()).toEqual([])
    const rows = await sql<{ id: string; status: string; approved_by: string | null }>(
      'SELECT id::text AS id, status, approved_by::text AS approved_by FROM social_interaction',
    )
    expect(rows.find((r) => r.id === first.interactionId)).toMatchObject({ status: 'APPROVED', approved_by: users.boss?.userId })
    expect(rows.find((r) => r.id === second.interactionId)?.status).toBe('UNREAD')
    expect(await sql("SELECT 1 FROM audit_log WHERE action LIKE 'social.reply.%'")).toHaveLength(2)
  })

  it('advances the waiting workflow run of an approval request', async () => {
    const boss = users.boss as { tenantId: string; userId: string }
    const run = await sql<{ id: string }>(
      `INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, trigger_info, budget_micros)
       VALUES ($1, 'W3_SITE_EDIT', '1', 'WAITING_APPROVAL', '{}', 1000) RETURNING id::text AS id`,
      [boss.tenantId],
    )
    const request = await sql<{ id: string }>(
      `INSERT INTO approval_request (tenant_id, run_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
       VALUES ($1, $2, 'SITE_RELEASE', gen_random_uuid(), $3, 'IN_APP', '发布站点修改', now() + interval '1 day') RETURNING id::text AS id`,
      [boss.tenantId, run[0]?.id, boss.userId],
    )
    const id = request[0]?.id ?? ''
    as('boss')
    expect((await pending()).map((a) => a.id)).toEqual([id])
    expect((await approval(id, { decision: 'APPROVE' })).status).toBe(200)
    expect((await approval(id, { decision: 'REJECT', reason: 'too late' })).status).toBe(409)
    expect(await sql('SELECT status FROM workflow_run')).toEqual([{ status: 'RUNNING' }])
    expect(await sql('SELECT status, decided_by::text AS by FROM approval_request')).toEqual([{ status: 'APPROVED', by: boss.userId }])
  })

  it('revoking the FAQ grant stops auto-approval, including replies not yet delivered', async () => {
    as('boss')
    const signFaq = (body: object) => sign(post('/api/merchant/automation/grants', body))
    const autonomy = async () => parseApprovalsWorkspacePayload({ workflowsPayload: {}, grantsPayload: await (await grants()).json() }).snapshot.autonomy
    expect(await autonomy()).toMatchObject({ currentLevel: 'L1', metrics: { zeroBlockDays: null } })
    as('viewer')
    expect((await signFaq({ scope: 'comment_faq', acknowledgedTerms: true })).status).toBe(403)
    as('boss')
    expect((await signFaq({ scope: 'social_publish', acknowledgedTerms: true })).status).toBe(400)
    expect((await signFaq({ scope: 'comment_faq', acknowledgedTerms: true })).status).toBe(201)
    expect((await autonomy()).currentLevel).toBe('L2')
    await inbox({ action: 'create_rule', ruleName: 'Warranty', keywordPattern: 'warranty', actionKind: 'AUTO_REPLY_FAQ', replyTemplate: 'Two years.' })
    const queued = await comment()
    expect(queued.status).toBe('APPROVED')

    const load = async () => resolveGrantsSnapshotFromHttp(200, await (await grants()).json())
    const before = await load()
    expect(before.grants).toMatchObject([{ scope: 'comment_faq', status: 'active' }])
    expect([before.signingAvailable, before.stepUpRequired]).toEqual([false, false])
    const id = before.grants[0]?.id ?? ''

    as('viewer')
    expect((await revokeGrant(id)).status).toBe(403)
    as('other')
    expect((await load()).grants).toEqual([])
    expect((await revokeGrant(id)).status).toBe(404)

    as('boss')
    expect((await revokeGrant(id)).status).toBe(200)
    expect((await revokeGrant(id)).status).toBe(409)
    expect((await load()).grants).toMatchObject([{ status: 'revoked' }])
    expect(resolveGrantsSnapshotFromHttp(200, await (await grants()).json()).faqSignable).toBe(true)
    expect(await autonomy()).toMatchObject({ currentLevel: 'L1' })
    expect((await comment()).status).toBe('DRAFTED')
    expect((await pending()).map((a) => a.id)).toContain(queued.interactionId)
  })

  it('revokes a signed standing grant and leaves it revoked', async () => {
    const boss = users.boss as { tenantId: string; userId: string }
    const signed = await sql<{ id: string }>(
      `INSERT INTO autopilot_grant (tenant_id, action, scope_key, limits, valid_until, signed_by)
       VALUES ($1, 'site.publish_fact_sync', '*', '{}', now() + interval '30 days', $2) RETURNING id::text AS id`,
      [boss.tenantId, boss.userId],
    )
    const id = signed[0]?.id ?? ''
    as('boss')
    expect((await revokeGrant(id)).status).toBe(200)
    expect((await revokeGrant(id)).status).toBe(409)
    expect(await sql('SELECT status, revoked_by::text AS by FROM autopilot_grant')).toEqual([{ status: 'REVOKED', by: boss.userId }])
  })

  it('files help guide feedback as one support ticket', async () => {
    as('boss')
    const body = { slug: 'editor-fact-bind', context: '/site', reason: 'OUTDATED', comment: 'Step two differs', idempotencyKey: 'hlp-fb-0001' }
    expect((await feedback(post('/api/help/feedback', body))).status).toBe(201)
    expect((await feedback(post('/api/help/feedback', body))).status).toBe(200)
    expect(await sql('SELECT subject FROM ticket')).toEqual([{ subject: 'Help guide feedback: editor-fact-bind (OUTDATED)' }])
  })
})
