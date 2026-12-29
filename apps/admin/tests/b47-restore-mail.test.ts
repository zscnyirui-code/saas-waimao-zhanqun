// @vitest-environment node
// Batch 47: a member whose access is restored gets one mail, in the language on their account.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

import { POST as restore } from '@/app/api/team/members/[memberId]/restore/route'
import { configureAdminAuthBackend } from '@/server/auth'
import { offboardMemberInDb } from '@/server/team-members-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const EMAIL = 'editor@b45.example'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
type Sent = { to: string[]; subject: string; text: string }
const sent: Sent[] = []
let providerStatus = 200
let owner: Member = { tenantId: '', userId: '' }
const codes = new Map<string, string>()

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.db.asPlatform({ staffId: randomUUID(), reason: 'test' }, async (tx) => (await tx.query<T>(sql, params)).rows)
const entry = () => createEntryDb(tdb.appDriver, 'admin')
const addMember = async (email: string, role: string) => {
  const userId = randomUUID()
  await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [userId, email, role])
  await platform('INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)', [owner.tenantId, userId, role])
  return { tenantId: owner.tenantId, userId }
}
const row = async (member: Member) =>
  (
    await platform<{ id: string; role: string; status: string; version: number }>(
      'SELECT id, role, status, version FROM membership WHERE tenant_id = $1 AND user_id = $2',
      [member.tenantId, member.userId],
    )
  )[0] as { id: string; role: string; status: string; version: number }
const askRestore = async (as: Member, target: Member, body: Record<string, unknown>) => {
  who.session = as
  const id = (await row(target)).id
  const res = await restore(
    new Request(`${ORIGIN}/api/team/members/${id}/restore`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ memberId: id }) },
  )
  return { status: res.status, ...((await res.json()) as { code?: string; mail?: string }) }
}
const remove = async (target: Member) => {
  const departing = await row(target)
  const gone = await offboardMemberInDb(entry(), owner, departing.id, {
    assigneeMemberId: (await row(owner)).id,
    expectedVersion: departing.version,
    preserveFirstResponseDeadline: true,
  })
  expect(gone.ok).toBe(true)
}

let editor: Member = { tenantId: '', userId: '' }

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(entry())
  const made = await tdb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@b45.example', 'b45', 'b45', 'lighting', 'en', NULL)",
    )
    return res.rows[0] as { out_tenant_id: string; out_user_id: string }
  })
  owner = { tenantId: made.out_tenant_id, userId: made.out_user_id }
  editor = await addMember(EMAIL, 'EDITOR')
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.startsWith('https://api.resend.com/')) throw new Error(`unexpected request to ${url}`)
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return Response.json({ id: 'msg_1' }, { status: providerStatus })
  })
  configureAdminAuthBackend({ db: tdb.db, otpDeliverer: ({ challengeId, code }) => void codes.set(challengeId, code) })
}, 120_000)

afterAll(async () => {
  configureAdminAuthBackend(null)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

describe('the mail to a restored member', () => {
  const mailOn = () => {
    vi.stubEnv('RESEND_API_KEY', randomUUID())
    vi.stubEnv('AUTH_MAIL_FROM', 'Platform <no-reply@neutral-host.test>')
  }

  it('is sent once, in the language on the account, and names the company, the role and where to sign in', async () => {
    mailOn()
    await platform("UPDATE user_account SET preferred_locale = 'en' WHERE id = $1", [editor.userId])
    await remove(editor)
    expect(await askRestore(owner, editor, { role: 'sales' })).toMatchObject({ status: 200, mail: 'sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.to).toEqual([EMAIL])
    expect(sent[0]?.subject).toContain('b45')
    expect(sent[0]?.text).toContain('Sales')
    expect(sent[0]?.text).toContain(`${ORIGIN}/login`)
    // the same restore asked again changes nothing and sends nothing
    expect((await askRestore(owner, editor, { role: 'sales' })).status).toBe(409)
    expect(sent).toHaveLength(1)
  })

  it('is in Chinese for a Chinese account, and a second removal and restore sends a second mail', async () => {
    mailOn()
    await platform("UPDATE user_account SET preferred_locale = 'zh-CN' WHERE id = $1", [editor.userId])
    await remove(editor)
    expect(await askRestore(owner, editor, { role: 'viewer' })).toMatchObject({ status: 200, mail: 'sent' })
    expect(sent).toHaveLength(2)
    expect(sent[1]?.subject).toMatch(/已恢复/)
  })

  it('restores and says so when the provider refuses the mail', async () => {
    mailOn()
    providerStatus = 500
    await remove(editor)
    expect(await askRestore(owner, editor, { role: 'viewer' })).toMatchObject({ status: 200, mail: 'failed' })
    providerStatus = 200
    expect((await row(editor)).status).toBe('ACTIVE')
  })

  it('sends nothing and says so when mail is not set up', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const before = sent.length
    await remove(editor)
    expect(await askRestore(owner, editor, { role: 'viewer' })).toMatchObject({ status: 200, mail: 'not_configured' })
    expect(sent).toHaveLength(before)
  })
})
