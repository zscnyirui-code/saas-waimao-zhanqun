// C8-01 注册即分配平台子域名：保留词、知名品牌及形近写法在注册时拦下；同名第二个租户拿不走。

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import { validateWorkspaceSlug } from '@/app/signup/signup-model'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const holder: { db: unknown } = { db: null }
vi.mock('@/server/db', () => ({ getDb: async () => holder.db }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))

describe('C8-01 platform subdomain naming', () => {
  let tdb: TestDb
  beforeAll(async () => {
    tdb = await createTestDb()
    holder.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
        SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`)
    })
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('rejects reserved words, famous brands and look-alike spellings', () => {
    for (const s of ['edge', 'sites', 'storefront', 'shop', 'dashboard']) expect(validateWorkspaceSlug(s), s).toEqual({ ok: false, reason: 'reserved' })
    for (const s of ['paypal', 'g00gle', 'paypa1', 'rnicrosoft', 'amaz0n-store', 'ph1lips', 'applesupport'])
      expect(validateWorkspaceSlug(s), s).toEqual({ ok: false, reason: 'brand' })
    for (const s of ['oak-lighting', 'modern-lamps', 'barn-light', 'test-co']) expect(validateWorkspaceSlug(s), s).toEqual({ ok: true, slug: s })
  })

  it('enforces the same rules in the sign-up API and keeps a taken name with its owner', async () => {
    const post = async (handler: (r: Request) => Promise<Response>, body: unknown) => {
      const origin = 'https://admin.neutral-host.test'
      const res = await handler(
        new Request(`${origin}/api/signup`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      )
      return { status: res.status, body: await res.json() }
    }
    const signup = async (email: string, workspaceSlug: string) => {
      const sent = await post(emailCode, { email })
      return post(complete, {
        email,
        challengeId: sent.body.challengeId,
        code: sent.body.devCode,
        workspaceName: 'Workspace',
        workspaceSlug,
        acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
      })
    }
    expect((await signup('first@one.test', 'oak-lighting')).status).toBe(200)
    expect(await signup('second@two.test', 'oak-lighting')).toMatchObject({ status: 409, body: { code: 'slug_conflict' } })
    expect(await signup('third@three.test', 'paypa1')).toMatchObject({ status: 400, body: { code: 'invalid_input', reason: 'brand' } })
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ slug: string }>('SELECT slug FROM tenant ORDER BY slug')).rows
    })
    expect(rows).toEqual([{ slug: 'oak-lighting' }])
  })
})
