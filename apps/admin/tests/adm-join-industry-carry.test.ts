// The industry chosen on the website's /join page decides the new workspace's industry pack
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), cookie: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.cookie }) }))

import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import { proxy } from '../src/proxy'

const ORIGIN = 'https://admin.neutral-host.test'
const post = (handler: (r: Request) => Promise<Response>, body: unknown, cookie = '') =>
  handler(
    new Request(`${ORIGIN}/api/signup`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    }),
  )

let tdb: TestDb
beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
      SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`)
  })
})
afterAll(async () => tdb.close())

const cookieFrom = async (query: string) => {
  const link = await proxy(new NextRequest(`${ORIGIN}/signup${query}`))
  return (link.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
}

async function signUp(slug: string, cookie: string) {
  const email = `owner@${slug}.test`
  const { challengeId, devCode } = await (await post(emailCode, { email })).json()
  const res = await post(
    complete,
    {
      email,
      challengeId,
      code: devCode,
      workspaceName: slug,
      workspaceSlug: slug,
      acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
    },
    cookie,
  )
  expect(res.status, await res.clone().text()).toBe(200)
  const { tenantId } = (await res.json()) as { tenantId: string }
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ industry_pack: string; sites: number }>(
        'SELECT t.industry_pack, (SELECT count(*)::int FROM site s WHERE s.tenant_id = t.id) AS sites FROM tenant t WHERE t.id = $1',
        [tenantId],
      )
    ).rows[0]
  })
}

it('carries the industry from the signup link into the new workspace only', async () => {
  const cookie = await cookieFrom('?industry=appliances')
  expect(cookie).toBe('join_industry=appliances')
  expect(await signUp('maple-one', `locale=en; ${cookie}`)).toEqual({ industry_pack: 'small_appliance', sites: 1 })
  expect(await signUp('maple-two', '')).toEqual({ industry_pack: 'lighting', sites: 1 })
  expect(await signUp('maple-three', 'join_industry=weapons')).toEqual({ industry_pack: 'lighting', sites: 1 })
})

it('forgets an earlier choice when the next signup link names none', async () => {
  const next = await proxy(new NextRequest(`${ORIGIN}/signup`, { headers: { cookie: 'join_industry=appliances' } }))
  expect(next.headers.get('set-cookie')).toContain('join_industry=;')
  expect(await cookieFrom('?industry=weapons')).toBe('')
})

it('refuses an unknown pack code inside the database; no code at all is lighting', async () => {
  const open = (slug: string, pack: string | null) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_auth')
      await tx.query("SELECT out_tenant_id FROM a1_self_service_provision_workspace($1, 'Fir Co', $2, $3, 'en', NULL)", [`owner@${slug}.test`, slug, pack])
    })
  // the website's word for small appliances is translated before it gets here
  for (const pack of ['appliances', 'weapons']) await expect(open('fir-odd', pack), pack).rejects.toMatchObject({ code: '22023' })
  await open('fir-none', null)
  const rows = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query("SELECT slug, industry_pack FROM tenant WHERE slug LIKE 'fir-%'")).rows
  })
  expect(rows).toEqual([{ slug: 'fir-none', industry_pack: 'lighting' }])
})
