// I2-06: a merchant's appeal is read and decided by a second staff member, once; an overturned freeze gives the site back.
// Real page, route handler and migrations on the `ops` database entry; only cookies and the locale are supplied.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/enforcement/route'
import AppealsPage from '../src/app/appeals/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const SECRET = 'ops-appeal-decision-test-secret-00001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0a206000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [FROZEN, WARNED, MERCHANT] = [uid(1), uid(2), uid(11)]
const [FREEZE, WARNING] = [uid(41), uid(42)]
type Staff = { id: string; email: string; role: OpsStaffRole }
const DECIDER: Staff = { id: uid(21), email: 'decider@platform.test', role: 'OPERATIONS' }
const SECOND: Staff = { id: uid(22), email: 'second@platform.test', role: 'OPERATIONS' }
const SUPPORT: Staff = { id: uid(23), email: 'support@platform.test', role: 'SUPPORT' }

let tdb: TestDb
const platform = <T>(sql: string, params: unknown[] = [], staffId = DECIDER.id) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'fixture', true)", [staffId])
    return (await tx.query<T>(sql, params)).rows
  })
async function signIn(who: Staff | null) {
  jar.clear()
  if (!who) return
  const iat = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId: who.id, email: who.email, role: who.role, mfaVerified: true, iat, exp: iat + 3600 }, SECRET))
}
const decide = async (who: Staff | null, actionId: string, outcome: string, note: string) => {
  await signIn(who)
  return POST(
    new Request(`${ORIGIN}/api/ops/enforcement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ operation: 'decide_appeal', actionId, outcome, decisionNote: note, reason: 'Independent appeal review' }),
    }),
  )
}
const page = async (who: Staff) => {
  await signIn(who)
  return renderToStaticMarkup(await AppealsPage())
}
const action = async (id: string) =>
  (
    await platform<Record<string, unknown>>(
      'SELECT status, appeal_outcome, appeal_reviewed_by, appeal_decision_note FROM enforcement_action WHERE id = $1',
      [id],
    )
  )[0]
const siteStatus = async (tenant: string) => (await platform<{ site_status: string }>('SELECT site_status FROM tenant WHERE id = $1', [tenant]))[0]?.site_status
const audits = async (id: string) =>
  platform<{ tenant_id: string; actor_id: string }>(
    "SELECT tenant_id, actor_id FROM audit_log WHERE action = 'enforcement.appeal_decided' AND target_id = $1",
    [id],
  )

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  for (const who of [DECIDER, SECOND, SUPPORT]) {
    await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [who.id, who.email])
    await platform('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [who.id, who.role])
  }
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@lamp.test', 'Owner')", [MERCHANT])
  for (const [tenant, slug, id, kind, type, text] of [
    [FROZEN, 'lamp', FREEZE, 'SITE_FREEZE', 'SITE_FREEZE', 'The brand on the lamp page is our own registered brand.'],
    [WARNED, 'pump', WARNING, 'WARNING', 'ENFORCEMENT_WARNING', 'The pump listing was already removed before the warning.'],
  ]) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, MERCHANT])
    const [sa] = await platform<{ id: string }>(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
       VALUES ($1, $2, $3, 'tenant', $4, 'Policy breach', $5, $6, $4) RETURNING id`,
      [DECIDER.id, tenant, type, `enforcement-${id}`, kind === 'WARNING' ? 'NORMAL' : 'HIGH', kind === 'WARNING' ? 'NONE' : 'SECOND_PERSON'],
    )
    if (kind === 'SITE_FREEZE') {
      await platform("UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2, review_note = 'Checked' WHERE id = $1", [sa?.id, SECOND.id], SECOND.id)
      await platform("UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1", [tenant])
    }
    await platform(
      `INSERT INTO enforcement_action (id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
       VALUES ($1, $2, $3, 'TRADEMARK', $4, 'Remove the copied brand mark.', $5)`,
      [id, tenant, kind, sa?.id, DECIDER.id],
    )
    // the appeal itself is the merchant's own write
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: tenant as string, userId: MERCHANT, actor: 'MEMBER' }, (tx) =>
      tx.query('UPDATE enforcement_action SET appeal_text = $2, appeal_submitted_by = $3 WHERE id = $1', [id, text, MERCHANT]),
    )
  }
}, 120_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('deciding a merchant appeal', () => {
  it('shows what the merchant wrote, with controls for another staff member and none for the one who decided', async () => {
    const second = await page(SECOND)
    expect(second).toContain('The brand on the lamp page is our own registered brand.')
    expect(second).toContain('The pump listing was already removed before the warning.')
    expect(second).toContain(`data-appeal-decision="${FREEZE}"`)
    const decider = await page(DECIDER)
    expect(decider).toContain('The brand on the lamp page is our own registered brand.')
    expect(decider).not.toContain('data-appeal-decision=')
    expect(await page(SUPPORT)).not.toContain('data-appeal-decision=')
  })

  it('refuses anonymous callers, support staff and the staff member who made the decision', async () => {
    expect((await decide(null, FREEZE, 'OVERTURNED', 'Trademark checked')).status).toBe(401)
    expect((await decide(SUPPORT, FREEZE, 'OVERTURNED', 'Trademark checked')).status).toBe(403)
    expect((await decide(DECIDER, FREEZE, 'UPHELD', 'I stand by my decision')).status).toBe(403)
    expect((await decide(SECOND, FREEZE, 'MAYBE', 'Trademark checked')).status).toBe(400)
    expect(await action(FREEZE)).toMatchObject({ status: 'ACTIVE', appeal_outcome: null })
    expect(await siteStatus(FROZEN)).toBe('FROZEN')
  })

  it('overturns a freeze once: the sanction ends, the site comes back and the other merchant is untouched', async () => {
    expect((await decide(SECOND, FREEZE, 'OVERTURNED', 'Trademark certificate checked')).status).toBe(200)
    expect(await action(FREEZE)).toEqual({
      status: 'OVERTURNED',
      appeal_outcome: 'OVERTURNED',
      appeal_reviewed_by: SECOND.id,
      appeal_decision_note: 'Trademark certificate checked',
    })
    expect(await siteStatus(FROZEN)).toBe('SUBDOMAIN_ONLY')
    expect(await audits(FREEZE)).toEqual([{ tenant_id: FROZEN, actor_id: SECOND.id }])

    expect((await decide(SECOND, FREEZE, 'UPHELD', 'Changed my mind')).status).toBe(409)
    expect(await action(FREEZE)).toMatchObject({ status: 'OVERTURNED', appeal_decision_note: 'Trademark certificate checked' })
    expect(await audits(FREEZE)).toHaveLength(1)
    expect(await action(WARNING)).toMatchObject({ status: 'ACTIVE', appeal_outcome: null })
  })

  it('upholds a warning: it stays active and the page shows the outcome without controls', async () => {
    expect((await decide(SECOND, WARNING, 'UPHELD', 'Listing was still online')).status).toBe(200)
    expect(await action(WARNING)).toMatchObject({ status: 'ACTIVE', appeal_outcome: 'UPHELD', appeal_reviewed_by: SECOND.id })
    const html = await page(SECOND)
    expect(html).toContain('Upheld')
    expect(html).toContain('Overturned')
    expect(html).not.toContain('data-appeal-decision=')
  })
})
