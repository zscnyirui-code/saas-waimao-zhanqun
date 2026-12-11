import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/members/[membershipId]/key-actions/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => 'a2be0000-0000-4000-8000-' + String(n).padStart(12, '0')
const [a, b, onboarding, paused] = [id(100), id(101), id(102), id(103)]
const [owner, other, member, former] = [id(200), id(201), id(202), id(203)]
const [target, foreignTarget, atJoin, memberInPaused] = [id(302), id(303), id(304), id(305)]
const actions = ['fact.confirm', 'glossary.set_lock', 'company_profile.payment_methods.set'] as const
const joined = '2025-01-01T12:00:00.000Z'
let earlyStamp: string
let lateStamp: string
let db: TestDb

function cohort(lo: number, hi: number) {
  return `INSERT INTO audit_log(id,tenant_id,actor_type,actor_id,action,target_type,ip,metadata)
    SELECT ('a2be0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','USER','${member}',
      (ARRAY['fact.confirm','glossary.set_lock','company_profile.payment_methods.set'])[1+((n-1)%3)],'SYNTHETIC','192.0.2.1','{"internal":"sample"}'
    FROM generate_series(${lo},${hi}) AS n ORDER BY n DESC;`
}

beforeAll(async () => {
  db = await createTestDb()
  await db.admin.execInTransaction(`
    SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${a}','a2-key-a','A','A','SG','lighting','1.0','ACTIVE'),('${b}','a2-key-b','B','B','SG','lighting','1.0','ACTIVE'),
      ('${onboarding}','a2-key-onboard','C','C','SG','lighting','1.0','ONBOARDING'),('${paused}','a2-key-paused','D','D','SG','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name) VALUES ('${owner}','a2-key-owner@example.test','Owner'),('${other}','a2-key-other@example.test','Other'),
      ('${member}','a2-key-member@example.test','Member'),('${former}','a2-key-former@example.test','Former');
    INSERT INTO membership(id,tenant_id,user_id,role,status,suspended_at,created_at) VALUES
      ('${id(310)}','${a}','${owner}','OWNER','ACTIVE',NULL,'${joined}'),('${id(311)}','${b}','${other}','OWNER','ACTIVE',NULL,'${joined}'),
      ('${id(312)}','${onboarding}','${owner}','OWNER','ACTIVE',NULL,'${joined}'),('${id(313)}','${paused}','${owner}','OWNER','ACTIVE',NULL,'${joined}'),
      ('${target}','${a}','${member}','ADMIN','ACTIVE',NULL,'${joined}'),('${foreignTarget}','${b}','${member}','EDITOR','ACTIVE',NULL,'${joined}'),
      ('${memberInPaused}','${paused}','${member}','VIEWER','ACTIVE',NULL,'${joined}'),
      ('${id(314)}','${a}','${former}','ADMIN','SUSPENDED',now(),'${joined}');
    SELECT set_config('app.staff_id','00000000-0000-4000-8000-000000000000',true),set_config('app.access_reason','synthetic fixture',true);
    INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type)
    VALUES ('${onboarding}','USER','${member}','glossary.set_lock','BEFORE_JOIN');
    ${cohort(1, 22)}
  `)
  // Audit 0900 stamps transaction time regardless of any supplied timestamp. Both rows in
  // the join transaction therefore share exactly the membership timestamp, without a backfill.
  await db.admin.execInTransaction(`
    SET LOCAL ROLE app_platform;
    SELECT set_config('app.staff_id','00000000-0000-4000-8000-000000000000',true),set_config('app.access_reason','synthetic fixture',true);
    INSERT INTO membership(id,tenant_id,user_id,role,status,suspended_at,created_at)
      VALUES ('${atJoin}','${onboarding}','${member}','VIEWER','SUSPENDED',now(),now());
    INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type) VALUES
      ('${a}','USER','${other}','fact.confirm','OTHERS'),('${a}','SYSTEM','${member}','fact.confirm','SYSTEM'),
      ('${a}','USER','${member}','label.example','UNKNOWN'),('${onboarding}','USER','${member}','fact.confirm','AT_JOIN'),
      ('${b}','USER','${member}','glossary.set_lock','FOREIGN');
    ${cohort(23, 24)}
  `)
  // Fixture-only read of the stored wall-clock values; order, explicit ID sequences and expected actions remain independent.
  const stamps = await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ early: string; late: string; at_join: boolean; before_join: boolean }>(
      `
      SELECT to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS early,
             to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS late,
             m.created_at=j.created_at AS at_join, b.created_at<m.created_at AS before_join
      FROM audit_log e, audit_log l, membership m, audit_log j, audit_log b
      WHERE e.id=$1 AND l.id=$2 AND m.id=$3 AND j.tenant_id=$4 AND j.target_type='AT_JOIN' AND b.tenant_id=$4 AND b.target_type='BEFORE_JOIN'`,
      [id(1), id(23), atJoin, onboarding],
    )
    return res.rows[0]
  })
  if (!stamps?.at_join || !stamps.before_join || stamps.early >= stamps.late) throw Error('Synthetic audit times invalid')
  earlyStamp = stamps.early
  lateStamp = stamps.late
}, 120000)
afterAll(async () => {
  await db?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: owner })
  getDb.mockReset().mockResolvedValue(db.db)
})
function req(membershipId = target, query = '') {
  return GET(new Request('https://admin.example.test/api/members/' + membershipId + '/key-actions' + query), { params: Promise.resolve({ membershipId }) })
}
function privateResponse(res: Response, status: number) {
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toContain('private')
  expect(res.headers.get('cache-control')).toContain('no-store')
}
describe('A2 member key action history on the authenticated merchant route', () => {
  it('returns only whitelisted stored USER activities in the current member and tenant scope, sorted and capped', async () => {
    const asTenant = vi.fn(db.db.asTenant.bind(db.db))
    getDb.mockResolvedValue({ asTenant })
    const r = await req()
    privateResponse(r, 200)
    expect(await r.json()).toEqual({
      items: [23, 24, ...Array.from({ length: 18 }, (_, i) => i + 1)].map((n) => ({
        action: actions[(n - 1) % 3],
        occurredAt: n >= 23 ? lateStamp : earlyStamp,
      })),
    })
    expect(asTenant).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a, userId: owner, readOnly: true }), expect.any(Function))
  })
  it('includes the join instant but nothing earlier for a suspended target in an onboarding tenant', async () => {
    currentSession.mockResolvedValue({ tenantId: onboarding, userId: owner })
    const r = await req(atJoin)
    privateResponse(r, 200)
    expect(await r.json()).toEqual({ items: [{ action: 'fact.confirm', occurredAt: lateStamp }] })
  })
  it('returns no invented history for an existing member', async () => {
    const r = await req(id(310))
    privateResponse(r, 200)
    expect(await r.json()).toEqual({ items: [] })
  })
  it('requires a session', async () => {
    currentSession.mockResolvedValue(null)
    privateResponse(await req(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    ['invalid id', 'invalid', ''],
    ['action override', target, '?action=other'],
    ['page-size override', target, '?limit=100'],
  ])('%s', async (_, m, q) => {
    privateResponse(await req(m, q), 400)
  })
  it.each([
    ['active admin', a, member, target],
    ['suspended admin', a, former, target],
    ['not a member', b, owner, foreignTarget],
    ['inactive tenant', paused, owner, memberInPaused],
  ])('denies %s independent of claimed session role', async (_, tenantId, userId, m) => {
    currentSession.mockResolvedValue({ tenantId, userId, role: 'OWNER' })
    privateResponse(await req(m), 403)
  })
  it('does not distinguish an absent from a foreign target', async () => {
    const r = await req(id(680)),
      s = await req(foreignTarget)
    privateResponse(r, 404)
    privateResponse(s, 404)
    expect(await r.json()).toEqual(await s.json())
  })
  it('returns a private redacted service error', async () => {
    getDb.mockRejectedValue(new Error('internal test backend unavailable'))
    const r = await req()
    privateResponse(r, 503)
    expect(await r.text()).not.toContain('internal test backend')
  })
})
