// I8-01 / I8-04: a client that revoked an agency can be invited again. The new invitation has to reach the client's
// /partners page and wait for approval there; without approval there is no access.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => '' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import AgencyPage from '@/app/agency/page'
import { POST as agencyPost } from '@/app/api/agency/route'
import { POST as partnersPost } from '@/app/api/r4/partners/route'
import PartnersPage from '@/app/partners/page'

const ORIGIN = 'https://admin.neutral-host.test'
type Who = { tenantId: string; userId: string; email: string }

describe('inviting a client again after it revoked access', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let agency: Who
  let client: Who
  let editor: Who
  let other: Who

  const sql = async <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const user = async (email: string) =>
    (await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email]))[0]!.id
  const workspace = async (slug: string, company: string, email: string): Promise<Who> => {
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug, company],
    )
    const userId = await user(email)
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t!.id, userId])
    return { tenantId: t!.id, userId, email }
  }
  const as = (who: Who) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
  const post = (handler: (r: Request) => Promise<Response>, path: string, fields: Record<string, string>) =>
    handler(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN }, body: new URLSearchParams(fields) }))
  const agencyDo = async (fields: Record<string, string>) => (await post(agencyPost, '/api/agency', fields)).headers.get('location')
  const html = async (page: Promise<ReactNode>) => renderToStaticMarkup(createElement('div', null, await page))
  const access = () => sql<{ role: string }>('SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2', [client.tenantId, agency.userId])
  const mail = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))

  const invite = async (revenueSharePct: string, accessScope = 'CONTENT_ONLY') => {
    as(agency)
    const before = mail.mock.calls.length
    expect(await agencyDo({ action: 'invite_batch', agencyName: 'North Agency', accessScope, revenueSharePct, clients: `Acme, ${client.email}` })).toBe(
      `${ORIGIN}/agency`,
    )
    expect(JSON.parse(String(mail.mock.calls[before]?.[1].body)).to[0]).toBe(client.email)
  }
  const offeredId = async (): Promise<string | undefined> =>
    /name="action" value="approve_invite"\/><input type="hidden" name="id" value="([0-9a-f-]{36})"/.exec(await html(PartnersPage()))?.[1]
  const activeLink = async () =>
    (await sql<{ id: string }>("SELECT id FROM partner_agency_link WHERE tenant_id = $1 AND status = 'ACTIVE'", [client.tenantId])).map((r) => r.id)

  const approve = (id: string) => agencyDo({ action: 'approve_invite', id })
  /** The error raised in the database for the signed-in client; the route shows it as `not_found` */
  const decideError = (id: string) =>
    db
      .asTenant({ tenantId: client.tenantId, userId: client.userId, actor: 'MEMBER' }, (tx) => tx.query('SELECT a2_agency_invite_decide($1::uuid, true)', [id]))
      .then(
        () => 'approved',
        (e: Error) => e.message,
      )
  /** Everything the agency holds on the client's workspace */
  const holds = async () => ({
    links: await sql(
      "SELECT access_scope, revenue_share_bps, agency_user_id, granted_by FROM partner_agency_link WHERE tenant_id = $1 AND status IN ('ACTIVE', 'PENDING')",
      [client.tenantId],
    ),
    roles: (await access()).map((m) => m.role),
    grants: (await sql<{ permission: string }>('SELECT permission FROM role_grant WHERE tenant_id = $1', [client.tenantId])).map((g) => g.permission),
  })
  const NOTHING = { links: [], roles: [], grants: [] }
  const terms = (access_scope: string, revenue_share_bps: number, grants: string[]) => ({
    links: [{ access_scope, revenue_share_bps, agency_user_id: agency.userId, granted_by: client.userId }],
    roles: ['EDITOR'],
    grants,
  })
  /** The old id is refused and grants nothing; the one invitation on the page gives exactly 50 % and publishing, once */
  const expectOnlyNewTermsApprovable = async (oldId: string) => {
    as(client)
    expect(await approve(oldId), 'the form shown before the terms changed').toBe(`${ORIGIN}/partners?error=not_found`)
    expect(await holds()).toEqual(NOTHING)
    expect(await decideError(oldId)).toContain('agency_link_not_found')
    expect(await holds()).toEqual(NOTHING)

    const page = await html(PartnersPage())
    expect(page.match(/value="approve_invite"/g)).toHaveLength(1)
    expect(page).toContain('Revenue share 50%')
    const newId = await offeredId()
    expect(newId).toBeDefined()
    expect(newId).not.toBe(oldId)
    as(other)
    expect(await approve(newId!)).toBe(`${ORIGIN}/partners?error=not_found`)
    expect(await holds()).toEqual(NOTHING)

    as(client)
    expect(await approve(newId!)).toBe(`${ORIGIN}/partners`)
    const agreed = terms('OPERATE_NO_PAYOUT', 5000, ['site.publish'])
    expect(await holds()).toEqual(agreed)
    for (const id of [oldId, newId!]) expect(await approve(id)).toBe(`${ORIGIN}/partners?error=not_found`)
    expect(await holds()).toEqual(agreed)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    agency = await workspace('north-agency', 'North Agency Co', 'ops@agency.test')
    client = await workspace('acme', 'Acme Lighting', 'owner@acme.test')
    other = await workspace('bravo', 'Bravo Appliances', 'owner@bravo.test')
    editor = { tenantId: client.tenantId, userId: await user('editor@acme.test'), email: 'editor@acme.test' }
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'EDITOR', 'ACTIVE')", [client.tenantId, editor.userId])
  }, 90_000)
  beforeEach(() => {
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', mail)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
  afterAll(() => tdb?.close())

  it('an invitation repeated while access is active asks nothing new and changes nothing', async () => {
    await invite('10')
    as(client)
    const id = await offeredId()
    expect(id).toBeDefined()
    expect(await agencyDo({ action: 'approve_invite', id: id! })).toBe(`${ORIGIN}/partners`)
    expect(await access()).toEqual([{ role: 'EDITOR' }])

    await invite('20')
    as(client)
    expect(await offeredId()).toBeUndefined()
    expect(await activeLink()).toHaveLength(1)
    as(agency)
    const page = await html(AgencyPage({}))
    expect(page).toContain('Revenue share 10%')
    expect(page).toContain('Approved')
  })

  it('after revocation a new invitation is offered to the client again and gives access only once approved', async () => {
    as(client)
    expect((await post(partnersPost, '/api/r4/partners', { action: 'revoke_partner', linkId: (await activeLink())[0]! })).status).toBe(303)
    expect(await access()).toEqual([])
    expect(await offeredId()).toBeUndefined()

    await invite('12.5')
    expect(await access()).toEqual([])
    as(agency)
    expect(await html(AgencyPage({}))).toContain('Signed up, awaiting approval')

    as(client)
    const id = await offeredId()
    expect(id, 'the emailed invitation must be listed on /partners').toBeDefined()
    expect(await html(PartnersPage())).toContain('Revenue share 12.5%')

    // Another workspace and a member without member.manage can neither see nor approve it
    as(other)
    expect(await offeredId()).toBeUndefined()
    expect(await agencyDo({ action: 'approve_invite', id: id! })).toContain('error=not_found')
    as(editor)
    expect(await offeredId()).toBeUndefined()
    expect((await post(agencyPost, '/api/agency', { action: 'approve_invite', id: id! })).status).toBe(403)
    expect(await access()).toEqual([])

    as(client)
    expect(await agencyDo({ action: 'approve_invite', id: id! })).toBe(`${ORIGIN}/partners`)
    expect(await access()).toEqual([{ role: 'EDITOR' }])
    // Approving twice has no second effect
    expect(await agencyDo({ action: 'approve_invite', id: id! })).toContain('error=not_found')
    expect(await activeLink()).toHaveLength(1)
  })

  it('an approval form from before the revocation cannot approve the new terms', async () => {
    client = await workspace('cedar', 'Cedar Lighting', 'owner@cedar.test')
    await invite('5')
    as(client)
    const oldId = (await offeredId())!
    expect(await approve(oldId)).toBe(`${ORIGIN}/partners`)
    expect(await holds()).toEqual(terms('CONTENT_ONLY', 500, []))
    expect((await post(partnersPost, '/api/r4/partners', { action: 'revoke_partner', linkId: (await activeLink())[0]! })).status).toBe(303)
    expect(await holds()).toEqual(NOTHING)

    await invite('50', 'OPERATE_NO_PAYOUT')
    await expectOnlyNewTermsApprovable(oldId)
  })

  it('an approval form from before a waiting invitation changed cannot approve the new terms', async () => {
    client = await workspace('delta', 'Delta Lighting', 'owner@delta.test')
    await invite('5')
    as(client)
    const oldId = (await offeredId())!
    expect(await html(PartnersPage())).toContain('Revenue share 5%')

    await invite('50', 'OPERATE_NO_PAYOUT')
    await expectOnlyNewTermsApprovable(oldId)
  })

  it('other terms sent while access is active leave the invitation and the access as they were', async () => {
    client = await workspace('elm', 'Elm Lighting', 'owner@elm.test')
    await invite('5')
    as(client)
    const id = (await offeredId())!
    expect(await approve(id)).toBe(`${ORIGIN}/partners`)
    const saved = () => sql('SELECT * FROM agency_client_invite WHERE client_email = $1', [client.email])
    const before = await saved()
    expect(before).toMatchObject([{ id, status: 'APPROVED', access_scope: 'CONTENT_ONLY', revenue_share_bps: 500 }])
    const link = await activeLink()

    await invite('50', 'OPERATE_NO_PAYOUT')
    expect(await saved()).toEqual(before)
    expect(await activeLink()).toEqual(link)
    expect(await holds()).toEqual(terms('CONTENT_ONLY', 500, []))
    as(client)
    expect(await offeredId()).toBeUndefined()
    expect(await approve(id)).toBe(`${ORIGIN}/partners?error=not_found`)
    expect(await holds()).toEqual(terms('CONTENT_ONLY', 500, []))
  })
})
