// @vitest-environment node
// Batch 47: a link in a mail goes to the configured admin address, never to a host the request names.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next/headers', async (original) => ({ ...(await original()), headers: async () => new Headers({ host: 'shown.test', 'x-forwarded-proto': 'https' }) }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

import { renderToStaticMarkup } from 'react-dom/server'
import AgencyPage from '@/app/agency/page'
import { POST as agency } from '@/app/api/agency/route'
import { POST as legacyResend } from '@/app/api/members/invites/[inviteId]/resend/route'
import { POST as legacyInvite } from '@/app/api/members/invites/route'
import { POST as resend } from '@/app/api/team/invitations/[invitationId]/resend/route'
import { POST as invite } from '@/app/api/team/invitations/route'
import { POST as restore } from '@/app/api/team/members/[memberId]/restore/route'
import { configureAdminAuthBackend } from '@/server/auth'
import { offboardMemberInDb } from '@/server/team-members-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const EMAIL = 'editor@b45.example'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
type Sent = { to: string[]; subject: string; text: string }
const sent: Sent[] = []
const providerStatus = 200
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

const EVIL = { origin: 'https://evil.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https', 'content-type': 'application/json' }
const post = (path: string, body: unknown) => new Request(`${ORIGIN}${path}`, { method: 'POST', headers: EVIL, body: JSON.stringify(body) })
/** Every mail that carries an invitation link, one per route. */
const inviteByEveryRoute = async (tag: string) => {
  who.session = owner
  const answers: { status: number; mailSent?: boolean; emailConfigured?: boolean }[] = []
  for (const [create, again, base, param] of [
    [invite, resend, '/api/team/invitations', 'invitationId'],
    [legacyInvite, legacyResend, '/api/members/invites', 'inviteId'],
  ] as const) {
    const res = await create(post(base, { email: `${tag}-${param}@b47.example`, role: 'viewer' }))
    const made = (await res.json()) as { invite?: { id: string }; invitation?: { id: string }; mailSent?: boolean; emailConfigured?: boolean }
    answers.push({ status: res.status, ...made })
    const id = String(made.invite?.id ?? made.invitation?.id)
    const second = await again(post(`${base}/${id}/resend`, {}), { params: Promise.resolve({ [param]: id }) } as never)
    answers.push({ status: second.status, ...((await second.json()) as object) })
  }
  return answers
}
const restoreSpoofed = async () => {
  who.session = owner
  await remove(editor)
  const id = (await row(editor)).id
  const res = await restore(post(`/api/team/members/${id}/restore`, { role: 'viewer' }), { params: Promise.resolve({ memberId: id }) })
  return res.status
}
const inviteClient = async () => {
  who.session = owner
  const form = new FormData()
  for (const [k, v] of Object.entries({
    action: 'invite_batch',
    agencyName: 'North Agency',
    accessScope: 'CONTENT_ONLY',
    revenueSharePct: '0',
    clients: 'Client Co, boss@client.example',
  }))
    form.set(k, v)
  const res = await agency(
    new Request(`${ORIGIN}/api/agency`, {
      method: 'POST',
      headers: { origin: EVIL.origin, 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https' },
      body: form,
    }),
  )
  return res.headers.get('location')
}

const agencyPage = async (error: string) => {
  who.session = owner
  return renderToStaticMarkup((await AgencyPage({ searchParams: Promise.resolve({ error }) })) as never)
}

describe('links in mails', () => {
  beforeAll(async () => {
    vi.stubEnv('RESEND_API_KEY', randomUUID())
    vi.stubEnv('AUTH_MAIL_FROM', 'Platform <no-reply@neutral-host.test>')
    // room for every invitation below
    await platform('UPDATE tenant SET free_limit_members = 50 WHERE id = $1', [owner.tenantId])
  })

  it('use the configured admin address whatever host the request names', async () => {
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    await inviteByEveryRoute('configured')
    expect(await restoreSpoofed()).toBe(200)
    await inviteClient()
    expect(sent).toHaveLength(6)
    for (const mail of sent) {
      expect(mail.text).not.toContain('evil.test')
      expect(mail.text).toContain(ORIGIN)
    }
  })

  it('are not offered as sign-up steps without a mail service, where signing up is refused too', async () => {
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubEnv('RESEND_API_KEY', '')
    expect(await inviteClient()).toContain('error=mail_not_set_up')
    const html = await agencyPage('mail_not_set_up')
    expect(html).toContain('cannot sign up until email is set up')
    expect(html).not.toContain('/signup')
    vi.stubEnv('RESEND_API_KEY', randomUUID())
  })

  it('are left out without a public address: no invitation mail, and the inviter gets the link to pass on', async () => {
    for (const [n, unset] of ['', 'http://localhost:3100', 'http://127.0.0.1:3100'].entries()) {
      vi.stubEnv('ADMIN_PUBLIC_ORIGIN', unset)
      vi.stubEnv('APP_BASE_URL', '')
      vi.stubEnv('ADMIN_CONTROL_PLANE_DOMAIN', '')
      sent.length = 0
      const answers = await inviteByEveryRoute(`unset${n}`)
      expect(
        answers.map((a) => a.status < 300),
        JSON.stringify(answers),
      ).toEqual([true, true, true, true])
      expect(await restoreSpoofed()).toBe(200)
      const back = await inviteClient()
      // mail works and only the address is missing: the invitations are kept and the steps can be passed on
      expect(back).toContain('error=admin_address_missing')
      const html = await agencyPage('admin_address_missing')
      expect(html).toContain('no admin address is configured')
      expect(html).not.toContain('Email is not set up')
      expect(html).toContain('https://shown.test/signup')
      expect(html).toContain('https://shown.test/partners')
      // the restore mail still goes, without a link
      expect(sent).toHaveLength(1)
      expect(sent[0]?.text).not.toMatch(/https?:/)
    }
  })
})
