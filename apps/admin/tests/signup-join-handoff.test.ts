// The language chosen on the website's /join page has to survive signup, and signup has to open the workspace it just made
import { readMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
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
const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
  handler(new Request(`${ORIGIN}/api/signup`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))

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

async function submit(email: string, workspaceSlug: string, extra: Record<string, string> = {}, wrongCode = false) {
  const challenge = await (await post(emailCode, { email })).json()
  mocks.cookie.mockClear()
  const res = await post(complete, {
    email,
    challengeId: challenge.challengeId,
    code: wrongCode ? String((Number(challenge.devCode) + 1) % 1_000_000).padStart(6, '0') : challenge.devCode,
    workspaceName: workspaceSlug,
    workspaceSlug,
    acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
    ...extra,
  })
  return { res, challengeId: challenge.challengeId as string }
}

async function signUp(email: string, workspaceSlug: string, extra: Record<string, string> = {}) {
  const { res } = await submit(email, workspaceSlug, extra)
  expect(res.status, await res.clone().text()).toBe(200)
  const { tenantId } = (await res.json()) as { tenantId: string }
  const token = mocks.cookie.mock.calls[0]?.[1] as string
  return { tenantId, session: await readMerchantSessionInDb(await mocks.getDb(), { token }) }
}

const workspacesOf = (email: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ slug: string; role: string }>(
        'SELECT t.slug, m.role FROM membership m JOIN user_account u ON u.id = m.user_id JOIN tenant t ON t.id = m.tenant_id WHERE u.email = $1',
        [email],
      )
    ).rows
  })

const row = (tenantId: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ preferred_locale: string }>(
        'SELECT u.preferred_locale FROM membership m JOIN user_account u ON u.id = m.user_id WHERE m.tenant_id = $1',
        [tenantId],
      )
    ).rows[0]
  })

it('gives a new email its own workspace as owner, and sends an existing member to sign in without a second one', async () => {
  const first = await signUp('owner@cedar.test', 'cedar-one')
  expect(first.session?.tenantId).toBe(first.tenantId)
  expect(await workspacesOf('owner@cedar.test')).toEqual([{ slug: 'cedar-one', role: 'OWNER' }])

  const again = await submit('owner@cedar.test', 'cedar-two')
  expect(again.res.status).toBe(409)
  expect(await again.res.json()).toEqual({ code: 'already_member' })
  expect(mocks.cookie).not.toHaveBeenCalled()
  expect(await workspacesOf('owner@cedar.test')).toEqual([{ slug: 'cedar-one', role: 'OWNER' }])

  // Without the right code nothing is said about whether the address is registered
  const probe = await submit('owner@cedar.test', 'cedar-two', {}, true)
  expect(await probe.res.json()).toEqual({ code: 'invalid_code' })
})

it('keeps the language chosen on the website', async () => {
  const { tenantId } = await signUp('owner@birch.test', 'birch', { locale: 'en' })
  expect(await row(tenantId)).toEqual({ preferred_locale: 'en' })

  const res = await proxy(new NextRequest(`${ORIGIN}/signup?locale=en`, { headers: { cookie: 'locale=zh-CN' } }))
  expect(res.headers.get('set-cookie')).toContain('locale=en')
  expect(res.headers.get('x-middleware-request-cookie')).toContain('locale=en')
})
