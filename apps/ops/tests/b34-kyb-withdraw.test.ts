// A waiting KYB decision can be taken back: withdrawn by its proposer or sent back by the second person.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as close } from '@/app/api/ops/kyb/actions/[staffActionId]/close/route'
import { POST as finalize } from '@/app/api/ops/kyb/actions/[staffActionId]/finalize/route'
import { POST as decide } from '@/app/api/ops/kyb/cases/[caseId]/decision/route'
import { KybPendingReview } from '@/app/kyb/[caseId]/pending-review'
import { readPendingOpsKybReview } from '@/server/ops-kyb-processing-api'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('server-only', () => ({}))
const session = vi.hoisted(() => ({ current: null as unknown, body: {} as Record<string, unknown> }))
vi.mock('@/server/ops-api-http', async (original) => ({
  ...(await original<typeof import('@/server/ops-api-http')>()),
  requireOpsJsonMutation: async () => ({ ...(session.current as object), body: session.body }),
}))

const id = (n: number) => `0e6b0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, FIRST, SECOND, READER, CASE] = [id(1), id(21), id(22), id(23), id(31)] as [string, string, string, string, string]

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'kyb-second', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    for (const [user, role] of [
      [FIRST, 'PLATFORM_ADMIN'],
      [SECOND, 'OPERATIONS'],
      [READER, 'REVIEWER'],
    ]) {
      await tx.query('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $2)', [user, `${role}@kyb.test`])
      await tx.query('INSERT INTO staff_account(user_id, role) VALUES ($1, $2)', [user, role])
    }
    await tx.query(
      `INSERT INTO kyb_case(id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at)
       VALUES ($1, $2, 'Acme Sdn Bhd', 'MY', '201801012345', 'Tan Ah Kow', '8 Jalan Ampang', 'IN_REVIEW', now() - interval '1 hour')`,
      [CASE, TENANT],
    )
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

const ROLES: Record<string, string> = { [FIRST]: 'PLATFORM_ADMIN', [SECOND]: 'OPERATIONS', [READER]: 'REVIEWER' }
const as = (staffId: string, body: Record<string, unknown>) => {
  session.current = { db, staff: { staffId, staffRole: ROLES[staffId] } }
  session.body = body
}
const request = () => new Request('http://ops.test/api', { method: 'POST' })
const proposal = (key: string) => ({
  expectedVersion: 1,
  decision: 'REJECTED',
  reason: 'Registry record does not match',
  merchantRequest: { items: [], note: 'Your registration has expired.' },
  idempotencyKey: key,
  staffRiskLevel: 'HIGH',
  reviewMode: 'SECOND_PERSON',
})
const propose = async (staffId: string, key: string) => {
  as(staffId, proposal(key))
  return decide(request(), { params: Promise.resolve({ caseId: CASE }) })
}
const closeAs = async (staffId: string, staffActionId: string, reason: unknown = 'proposed by mistake') => {
  as(staffId, { reason })
  return close(request(), { params: Promise.resolve({ staffActionId }) })
}
const finalizeAs = async (staffId: string, staffActionId: string) => {
  as(staffId, { expectedVersion: 1, reviewNote: 'agreed on review' })
  return finalize(request(), { params: Promise.resolve({ staffActionId }) })
}
const rows = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const panel = async (staffId: string) => {
  const pending = await readPendingOpsKybReview(db, { staffId, caseId: CASE })
  return pending ? renderToStaticMarkup(createElement(KybPendingReview, { locale: 'en', ...pending })) : ''
}

describe('taking back a waiting KYB decision', () => {
  it.each([
    ['the proposer withdraws', FIRST, 'Withdraw', 'withdrawn'],
    ['the second person sends it back', SECOND, 'Send back', 'refused'],
  ])('%s; the case is untouched and a new decision can be proposed', async (_name, closer, label, decision) => {
    const proposed = await propose(FIRST, `kyb-close-${decision}-1`)
    const { staffActionId } = (await proposed.json()) as { staffActionId: string }

    const waiting = await propose(SECOND, `kyb-close-${decision}-2`)
    expect(waiting.status).toBe(409)
    expect(await waiting.json()).toMatchObject({ reason: 'decision_waiting' })

    expect(await panel(closer)).toContain(label)
    expect(await panel(READER)).not.toContain(label)
    for (const bad of ['no', 'x'.repeat(501), null]) expect((await closeAs(closer, staffActionId, bad)).status).toBe(400)
    expect((await closeAs(READER, staffActionId)).status).toBe(403)

    const before = await rows('SELECT status, version, merchant_request, decision_reason FROM kyb_case WHERE id = $1', [CASE])
    // two people at once: one wins
    const both = await Promise.all([closeAs(closer, staffActionId), closeAs(closer, staffActionId)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await finalizeAs(SECOND, staffActionId)).status).toBe(409)
    expect(await rows('SELECT status, version, merchant_request, decision_reason FROM kyb_case WHERE id = $1', [CASE])).toEqual(before)
    expect(await panel(closer)).toBe('')

    const audit = await rows<{ tenant_id: string | null; access_reason: string; metadata: { decision: string } }>(
      "SELECT tenant_id, access_reason, metadata FROM audit_log WHERE action = 'kyb.decision_close' AND target_id = $1::uuid",
      [staffActionId],
    )
    expect(audit).toEqual([{ tenant_id: null, access_reason: 'proposed by mistake', metadata: expect.objectContaining({ decision }) }])
    // nothing the merchant can read carries the words
    const theirs = await rows('SELECT 1 FROM audit_log WHERE tenant_id = $1 AND (access_reason LIKE $2 OR metadata::text LIKE $2)', [
      TENANT,
      '%proposed by mistake%',
    ])
    expect(theirs).toEqual([])
    const [action] = await rows<{ status: string; revoke_reason: string }>('SELECT status, revoke_reason FROM staff_action WHERE id = $1', [staffActionId])
    expect(action?.status).toBe('REVOKED')
    expect(action?.revoke_reason).not.toContain('mistake')

    const again = await propose(SECOND, `kyb-close-${decision}-3`)
    expect(again.status).toBe(200)
    await closeAs(SECOND, ((await again.json()) as { staffActionId: string }).staffActionId, 'cleanup for next')
  })
})

describe('one person alone decides only an assessed, not-high case with nothing waiting', () => {
  const alone = async (key: string, extra: Record<string, unknown> = {}) => {
    as(FIRST, { ...proposal(key), staffRiskLevel: 'NORMAL', reviewMode: 'NONE', ...extra })
    const res = await decide(request(), { params: Promise.resolve({ caseId: CASE }) })
    return { status: res.status, body: (await res.json()) as { reason?: string; status?: string; staffActionId?: string } }
  }
  const stored = (level: string | null) => rows('UPDATE kyb_case SET risk_level = $2 WHERE id = $1', [CASE, level])
  const version = async () => Number((await rows<{ version: number }>('SELECT version FROM kyb_case WHERE id = $1', [CASE]))[0]?.version)

  it('refuses the rest with a reason code and applies the allowed one', async () => {
    for (const [level, chosen] of [
      [null, undefined],
      ['HIGH', undefined],
      ['HIGH', 'LOW'],
      ['LOW', 'HIGH'],
    ] as const) {
      await stored(level)
      const res = await alone(`kyb-alone-${level}-${chosen}`, { expectedVersion: await version(), riskLevel: chosen })
      expect([res.status, res.body.reason]).toEqual([412, 'second_person_required'])
    }

    await stored('LOW')
    const expectedVersion = await version()
    as(SECOND, { ...proposal('kyb-alone-waiting'), expectedVersion })
    const waiting = (await (await decide(request(), { params: Promise.resolve({ caseId: CASE }) })).json()) as { staffActionId: string }
    const blocked = await alone('kyb-alone-blocked', { expectedVersion })
    expect([blocked.status, blocked.body.reason]).toEqual([409, 'decision_waiting'])
    expect(await version()).toBe(expectedVersion)

    await closeAs(SECOND, waiting.staffActionId)
    expect(await alone('kyb-alone-allowed', { expectedVersion })).toMatchObject({ status: 200, body: { status: 'EFFECTIVE' } })
  })
})
