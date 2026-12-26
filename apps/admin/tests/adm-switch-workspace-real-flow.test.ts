// Page item #112 /settings/switch-org: real migrations, the real `admin` database entry, real sessions and handlers.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createMerchantSessionInDb } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const state = vi.hoisted(() => ({ token: '', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: state.token }) }) }))

import { GET as listOrgs } from '@/app/api/auth/orgs/route'
import { POST as switchOrg } from '@/app/api/auth/switch-org/route'
import { GET as listMembers } from '@/app/api/members/route'
import { normalizeOrgsListPayload } from '@/app/settings/switch-org/org-switch-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#112 switch workspace', () => {
  let tdb: TestDb
  const tokens: Record<string, string> = {}

  const sql = (text: string, params: readonly unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(text, [...params])
    })
  const as = (who: string) => {
    state.token = tokens[who] ?? ''
  }
  const orgs = async () => {
    const res = await listOrgs()
    expect(res.status).toBe(200)
    const parsed = normalizeOrgsListPayload(await res.json())
    if (!parsed.ok) throw new Error('payload rejected by the page')
    expect(parsed.snapshot.accountEmail).toMatch(/@/)
    return parsed.snapshot.organizations
  }
  const switchTo = async (targetOrgCode: string) =>
    (
      await switchOrg(
        new Request(`${ORIGIN}/api/auth/switch-org`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ targetOrgCode }),
        }),
      )
    ).status
  const memberEmails = async () => {
    const body = (await (await listMembers()).json()) as { members: { email: string }[] }
    return body.members.map((m) => m.email).sort()
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    state.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    for (const slug of ['acme', 'other', 'frozen']) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
    }
    for (const email of ['pat@acme.test', 'owner@other.test']) await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
    for (const [slug, email, role] of [
      ['acme', 'pat@acme.test', 'OWNER'],
      ['other', 'pat@acme.test', 'SALES'],
      ['frozen', 'pat@acme.test', 'EDITOR'],
      ['other', 'owner@other.test', 'OWNER'],
    ]) {
      await sql(
        "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
        [slug, email, role],
      )
    }
    const users = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ id: string; email: string }>('SELECT id::text AS id, email FROM user_account')
    })
    const signIn = async (email: string) =>
      (await createMerchantSessionInDb(db, { userId: users.rows.find((u) => u.email === email)?.id ?? '', email, loginMethod: 'EMAIL_CODE' })).token
    tokens.laptop = await signIn('pat@acme.test')
    tokens.phone = await signIn('pat@acme.test')
    tokens.outsider = await signIn('owner@other.test')
    await sql("UPDATE tenant SET status = 'SUSPENDED' WHERE slug = 'frozen'")
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('switches this sign-in to the other workspace and nothing else', async () => {
    as('laptop')
    const before = await orgs()
    expect(before.map((o) => [o.name, o.role, o.siteStatus, o.isCurrent])).toEqual([
      ['acme', 'owner', 'draft', true],
      ['other', 'sales', 'draft', false],
      ['frozen', 'member', 'frozen', false],
    ])
    expect(await memberEmails()).toEqual(['pat@acme.test'])

    expect(await switchTo(before[1]?.orgCode ?? '')).toBe(200)
    expect((await orgs()).find((o) => o.isCurrent)?.name).toBe('other')
    expect(await memberEmails()).toEqual(['owner@other.test', 'pat@acme.test'])

    as('phone')
    expect((await orgs()).find((o) => o.isCurrent)?.name).toBe('acme')
    expect(await memberEmails()).toEqual(['pat@acme.test'])
  })

  it('refuses a frozen workspace, one the person does not belong to, and one they were removed from', async () => {
    as('phone')
    const mine = await orgs()
    expect(await switchTo(mine[2]?.orgCode ?? '')).toBe(423)

    as('outsider')
    expect((await orgs()).map((o) => o.name)).toEqual(['other'])
    expect(await switchTo(mine[0]?.orgCode ?? '')).toBe(403)
    expect(await memberEmails()).toEqual(['owner@other.test', 'pat@acme.test'])

    await sql(
      "UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = (SELECT id FROM tenant WHERE slug = 'other') AND role = 'SALES'",
    )
    as('phone')
    expect(await switchTo(mine[1]?.orgCode ?? '')).toBe(403)
    expect(await memberEmails()).toEqual(['pat@acme.test'])

    state.token = ''
    expect((await listOrgs()).status).toBe(401)
  })
})
