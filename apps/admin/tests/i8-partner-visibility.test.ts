// I8-01 / I8-04: agency grants are member management. Only the owner and admins see them; other roles and other
// workspaces get nothing. Real migrations, the real `admin` entry, the real route and page.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET, POST } from '@/app/api/r4/partners/route'
import PartnersPage from '@/app/partners/page'

const ORIGIN = 'https://admin.neutral-host.test'
const TENANT_A = 'a1000000-0000-4000-8000-000000000001'
const TENANT_B = 'b2000000-0000-4000-8000-000000000002'
const users = { OWNER: '1', ADMIN: '2', EDITOR: '3', SALES: '4', FINANCE: '5', VIEWER: '6' } as const
const id = (n: string) => `a1000000-0000-4000-8000-00000000001${n}`
const OWNER_B = 'b2000000-0000-4000-8000-000000000011'

let tdb: TestDb

const as = (userId: string, tenantId = TENANT_A) => mocks.session.mockResolvedValue({ tenantId, userId })
const list = async () => ((await (await GET()).json()) as { partners: { agencyContactEmail: string }[] }).partners.map((p) => p.agencyContactEmail)
const page = async () => renderToStaticMarkup(createElement('div', null, await PartnersPage({})))

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [TENANT_A, 'acme'],
      [TENANT_B, 'bravo'],
    ]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [role, n] of Object.entries(users)) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id(n), `${role.toLowerCase()}@acme.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [TENANT_A, id(n), role])
    }
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@bravo.test', 'B')", [OWNER_B])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT_B, OWNER_B])
  })
  as(id(users.OWNER))
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'authorize_partner', agencyName: 'North Agency', agencyContactEmail: 'ops@agency.test' })) form.set(k, v)
  const res = await POST(new Request(`${ORIGIN}/api/r4/partners`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  expect(res.status).toBe(303)
}, 90_000)

afterAll(() => tdb?.close())

describe('I8 agency grants are visible to owner and admin only', () => {
  it.each(['OWNER', 'ADMIN'] as const)('%s sees the grant and the grant form', async (role) => {
    as(id(users[role]))
    expect(await list()).toEqual(['ops@agency.test'])
    const html = await page()
    expect(html).toContain('ops@agency.test')
    expect(html).toContain('authorize_partner')
  })

  it.each(['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const)('%s gets no grant data and no grant or revoke form', async (role) => {
    as(id(users[role]))
    expect(await list()).toEqual([])
    const html = await page()
    expect(html).not.toContain('ops@agency.test')
    expect(html).not.toContain('authorize_partner')
    expect(html).not.toContain('revoke_partner')
    expect(html).toContain('Only the owner or an admin')
  })

  it('another workspace sees nothing', async () => {
    as(OWNER_B, TENANT_B)
    expect(await list()).toEqual([])
    expect(await page()).not.toContain('ops@agency.test')
  })
})
