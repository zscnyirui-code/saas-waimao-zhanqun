// Page item #97 /settings/members-audit: real members, audit events and actions. Real handlers, migrations, `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { POST as exportAudit } from '@/app/api/settings/members-audit/audit-exports/route'
import { PATCH as changeRole, DELETE as remove } from '@/app/api/settings/members-audit/members/[memberId]/route'
import { POST as invite } from '@/app/api/settings/members-audit/members/route'
import { GET as snapshot } from '@/app/api/settings/members-audit/route'
import { normalizeMembersAuditSnapshot } from '@/app/settings/members-audit/members-audit-model'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#97 members and audit', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const req = (method: string, path: string, body: unknown) =>
    new Request(`${ORIGIN}/api/settings/members-audit${path}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const on = (id: string) => ({ params: Promise.resolve({ memberId: id }) })
  const load = async () => {
    const res = await snapshot()
    return { status: res.status, ...normalizeMembersAuditSnapshot(await res.json()) }
  }
  const memberOf = async (email: string) => (await load()).members.find((m) => m.emailFingerprint === email)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, tenant, role] of [
        ['boss', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [tenant],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${name}@x.test`, name])
        const rows = await tx.query<{ tenant_id: string; user_id: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status)
           SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2
           RETURNING tenant_id::text, user_id::text`,
          [tenant, `${name}@x.test`, role],
        )
        users[name as string] = { tenantId: rows.rows[0]?.tenant_id ?? '', userId: rows.rows[0]?.user_id ?? '' }
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows this workspace only, and read-only to a sales member', async () => {
    as('boss')
    const mine = await load()
    expect(mine.status).toBe(200)
    expect(mine.members.map((m) => m.name).sort()).toEqual(['boss', 'sales'])
    expect([mine.actorRole, mine.kyb.status, mine.stepUpRequired, mine.kybSubmissionAvailable]).toEqual(['owner', 'unsubmitted', false, false])

    as('sales')
    const limited = await load()
    expect([limited.status, limited.actorRole, limited.auditEvents, limited.kybVisible]).toEqual([403, 'member', [], false])
  })

  it('invites, changes a role and removes, recording each in the audit list', async () => {
    as('boss')
    expect((await invite(req('POST', '/members', { email: 'new@x.test', role: 'viewer' }))).status).toBe(201)
    const pending = await memberOf('new@x.test')
    expect(pending?.status).toBe('invited')
    const sales = (await memberOf('sales@x.test'))?.id ?? ''

    as('other')
    expect((await changeRole(req('PATCH', `/members/${sales}`, { role: 'admin' }), on(sales))).status).toBe(404)
    expect((await remove(req('DELETE', `/members/${sales}`, {}), on(sales))).status).toBe(404)
    expect((await load()).members).toHaveLength(1)
    as('sales')
    expect((await remove(req('DELETE', `/members/${sales}`, {}), on(sales))).status).toBe(403)

    as('boss')
    expect((await changeRole(req('PATCH', `/members/${sales}`, { role: 'viewer' }), on(sales))).status).toBe(200)
    expect((await memberOf('sales@x.test'))?.role).toBe('viewer')
    expect((await remove(req('DELETE', `/members/${pending?.id}`, {}), on(pending?.id ?? ''))).status).toBe(200)
    expect((await remove(req('DELETE', `/members/${sales}`, {}), on(sales))).status).toBe(200)
    const after = await load()
    expect(after.members.map((m) => m.name)).toEqual(['boss'])
    expect(after.auditEvents.map((e) => e.actionLabel)).toEqual(expect.arrayContaining(['member.role_updated', 'member.invite_revoked', 'member.removed']))
  })

  it('exports the audit log only with a two-factor code', async () => {
    as('boss')
    const run = (stepUpCode: string) => exportAudit(req('POST', '/audit-exports', { timeRange: '7d', stepUpCode }))
    expect((await run('123456')).status).toBe(412)

    vi.useFakeTimers({ toFake: ['Date'] })
    const db = await who.getDb()
    const userId = users.boss?.userId ?? ''
    const setup = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: 'boss@x.test', env: totpEnv() })
    const code = () => computeMerchantTotpCodeAt(setup.base32Key, Date.now())
    await confirmMerchantTotpFactorInDb(db, { userId, code: code(), env: totpEnv() })
    vi.setSystemTime(Date.now() + 31_000)
    expect((await run(code() === '000000' ? '111111' : '000000')).status).toBe(401)
    // the number the page previews is the number of rows the archive then holds
    const previewed = (await load()).exportCounts?.['7d']
    const res = await run(code())
    expect(res.status).toBe(201)
    const made = (await res.json()) as { recordCount: number; downloadUrl: string }
    expect(made.recordCount).toBeGreaterThan(0)
    expect(made.recordCount).toBe(previewed)
    expect(decodeURIComponent(made.downloadUrl)).toContain('member.removed')
    vi.useRealTimers()
  })
})
