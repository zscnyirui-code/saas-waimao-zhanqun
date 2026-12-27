// Batch 30: an invited person gets the language of the page they join on, and a signed-in member's language switch is
// kept on the account, which is what mails and notifications follow.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set() {}, get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath() {} }))

import { setLocale } from '@/app/actions'
import { joinInvitedWorkspace } from '@/server/invite-join'

const uid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER] = [uid(1), uid(2)]
const LINK_CODE = 'b30locale'.repeat(4)
let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const sql = (text: string, values: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, unknown>>(text, values)).rows
  })
const language = async (email: string) => (await sql('SELECT preferred_locale FROM user_account WHERE email = $1', [email]))[0]?.preferred_locale

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  ctx.getDb.mockResolvedValue(db)
  await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@b30.test', 'O')", [OWNER])
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'b30-lang', 'b', 'b', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [TENANT],
  )
  await sql("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [TENANT, OWNER])
  await sql(
    `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, expires_at)
     VALUES ($1, 'seller@b30.test', 'SALES', $2, $3, now() + interval '1 day')`,
    [TENANT, createHash('sha256').update(LINK_CODE).digest(), OWNER],
  )
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

it('keeps the language of the page a member joined on, and later the one they switch to', async () => {
  expect(await joinInvitedWorkspace(db, 'seller@b30.test', LINK_CODE, 'en')).toBe(true)
  expect(await language('seller@b30.test')).toBe('en')
  const [user] = await sql("SELECT id::text AS id FROM user_account WHERE email = 'seller@b30.test'")
  ctx.session = { tenantId: TENANT, userId: String(user?.id) }
  const choice = new FormData()
  choice.set('locale', 'zh-CN')
  await setLocale(choice)
  expect(await language('seller@b30.test')).toBe('zh-CN')
  expect(await language('owner@b30.test')).toBe('zh-CN')
  choice.set('locale', 'en')
  await setLocale(choice)
  expect([await language('seller@b30.test'), await language('owner@b30.test')]).toEqual(['en', 'zh-CN'])
})
