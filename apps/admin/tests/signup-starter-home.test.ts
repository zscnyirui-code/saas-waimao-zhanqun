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
import { loadHomeDraft } from '@/server/pages'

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

it('a finished signup is signed in and has a home page draft of its own', async () => {
  const email = 'owner@maple.test'
  const challenge = await (await post(emailCode, { email })).json()
  const res = await post(complete, {
    email,
    challengeId: challenge.challengeId,
    code: challenge.devCode,
    workspaceName: 'Maple Lights',
    workspaceSlug: 'maple-lights',
    acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
  })
  expect(res.status).toBe(200)
  expect(mocks.cookie).toHaveBeenCalledOnce()
  const { tenantId } = await res.json()
  const db = await mocks.getDb()
  const user = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ user_id: string }>('SELECT user_id FROM membership WHERE tenant_id = $1', [tenantId])).rows[0]?.user_id as string
  })
  expect(await loadHomeDraft(db, { tenantId, userId: user }, 'en')).toMatchObject({ status: 'ok', draftVersion: 1 })
})
