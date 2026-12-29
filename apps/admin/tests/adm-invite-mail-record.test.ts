// Page item #128: every invitation mail attempt keeps the provider's message id, so delivery can be looked up later.
// Real handlers and the real `admin` database entry; only the mail provider's HTTP endpoint is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), headers: new Headers(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => browser.headers,
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { POST as resendMemberInvite } from '@/app/api/members/invites/[inviteId]/resend/route'
import { POST as createMemberInvite } from '@/app/api/members/invites/route'
import { POST as resendInvitation } from '@/app/api/team/invitations/[invitationId]/resend/route'
import { POST as createInvitation } from '@/app/api/team/invitations/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
// Behind the reverse proxy request.url is the server's own address; the browser's address is in the forwarded headers.
const INTERNAL = 'http://localhost:3222'
const HEADERS = { origin: ORIGIN, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'admin.neutral-host.test', 'content-type': 'application/json' }

const STUB_KEY = `stub-${Date.now()}`

type Device = Map<string, string>
type Mail = { to: string[]; subject: string; text: string }
type InvitationBody = {
  code?: string
  emailConfigured: boolean
  invitation: { id: string; email: string; status: string; manualInviteUrl: string | null }
}

describe('#128 invitation mail record', () => {
  let tdb: TestDb
  let owner: Device
  let provider: 'accepts' | 'refuses' | 'unreachable' | 'garbled' = 'accepts'
  let sent = 0
  let mails: Mail[] = []

  const signIn = async (email: string): Promise<Device> => {
    const device: Device = new Map()
    browser.jar = device
    browser.headers = new Headers({ 'user-agent': 'vitest', 'x-forwarded-for': '203.0.113.7' })
    const form = new FormData()
    form.set('email', email)
    const asked = await requestCode({ step: 'email' }, form)
    form.set('code', asked.devCode ?? '')
    await expect(verifyCode(asked, form)).rejects.toThrow('redirect:/')
    return device
  }
  const invite = (email: string, role = 'member') =>
    createInvitation(new Request(`${INTERNAL}/api/team/invitations`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ email, role }) }))
  const read = async (res: Response) => (await res.json()) as InvitationBody
  const post = (path: string, payload: object) => new Request(`${INTERNAL}${path}`, { method: 'POST', headers: HEADERS, body: JSON.stringify(payload) })

  type Row = { tenant: string; kind: string; recipient: string; status: string; provider_message_id: string | null; failure_code: string | null }
  const rows = (email: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const found = await tx.query<Row>(
        `SELECT t.slug AS tenant, m.kind, m.recipient, m.status, m.provider_message_id, m.failure_code
           FROM transactional_mail m JOIN tenant t ON t.id = m.tenant_id WHERE m.recipient = $1 ORDER BY m.created_at`,
        [email],
      )
      return found.rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    for (const key of ['RESEND_API_KEY', 'SMTP_HOST', 'POSTMARK_SERVER_TOKEN']) vi.stubEnv(key, '')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other', 'third']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, free_limit_members)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE', 50)`,
          [slug],
        )
      }
      const people = [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
        ['third', 'joiner@third.test', 'OWNER'],
      ] as const
      for (const [slug, email, role] of people) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    owner = await signIn('owner@acme.test')

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.startsWith('https://api.resend.com/')) throw new Error(`unexpected request to ${url}`)
      const raw = JSON.parse(String(init?.body)) as Omit<Mail, 'to'> & { to: string | string[] }
      mails.push({ ...raw, to: [raw.to].flat() })
      if (provider === 'unreachable') throw new TypeError('fetch failed')
      if (provider === 'garbled') return new Response('not json', { status: 200 })
      return provider === 'accepts' ? Response.json({ id: `mail_${++sent}` }) : Response.json({ name: 'validation_error' }, { status: 422 })
    })
  }, 120_000)

  beforeEach(() => {
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubEnv('RESEND_API_KEY', STUB_KEY)
    provider = 'accepts'
    mails = []
    browser.jar = owner
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it.each([
    [
      'team',
      createInvitation,
      (id: string) => resendInvitation(post(`/api/team/invitations/${id}/resend`, {}), { params: Promise.resolve({ invitationId: id }) }),
    ],
    [
      'members',
      createMemberInvite,
      (id: string) => resendMemberInvite(post(`/api/members/invites/${id}/resend`, {}), { params: Promise.resolve({ inviteId: id }) }),
    ],
  ] as const)('%s routes: create and resend each keep a row with the provider id', async (family, create, resend) => {
    const email = `${family}@invitee.test`
    const res = await create(post(`/api/${family}/invites`, { email, role: family === 'team' ? 'member' : 'SALES' }))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { invitation?: { id: string }; invite?: { id: string } }
    const first = `mail_${sent}`
    expect((await resend((body.invitation ?? body.invite)?.id ?? '')).status).toBe(200)
    const common = { tenant: 'acme', recipient: email, status: 'SENT', failure_code: null }
    expect(await rows(email)).toEqual([
      { ...common, kind: 'MEMBER_INVITE', provider_message_id: first },
      { ...common, kind: 'MEMBER_INVITE_RESEND', provider_message_id: `mail_${sent}` },
    ])
    expect(`mail_${sent}`).not.toBe(first)
  })

  it.each([
    ['refuses', 'FAILED', 'HTTP_422', false],
    ['unreachable', 'FAILED', 'NETWORK', false],
    ['garbled', 'SENT', null, true],
  ] as const)('provider %s: the row says %s', async (mode, status, failure, delivered) => {
    provider = mode
    const email = `${mode}@invitee.test`
    const res = await invite(email)
    expect(res.status).toBe(201)
    expect((await read(res)).emailConfigured).toBe(delivered)
    expect(await rows(email)).toMatchObject([{ status, failure_code: failure, provider_message_id: null }])
  })

  it('tenant B sees none of it; the app role can neither change nor delete a row', async () => {
    const ids = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const found = await tx.query<{ slug: string; tenant: string; user_id: string }>(
        `SELECT t.slug, t.id::text AS tenant, m.user_id::text FROM tenant t JOIN membership m ON m.tenant_id = t.id WHERE m.role = 'OWNER'`,
      )
      return Object.fromEntries(found.rows.map((r) => [r.slug, { tenantId: r.tenant, userId: r.user_id, actor: 'MEMBER' as const }]))
    })
    const db = createEntryDb(tdb.appDriver, 'admin')
    const as = (slug: string) => ids[slug] ?? { tenantId: '', userId: '', actor: 'MEMBER' as const }
    const count = (slug: string) =>
      db.asTenant(as(slug), async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM transactional_mail')).rows[0]?.n)
    expect(await count('acme')).toBeGreaterThan(0)
    expect(await count('other')).toBe(0)
    for (const sql of ["UPDATE transactional_mail SET status = 'SENT'", 'DELETE FROM transactional_mail']) {
      await expect(db.asTenant(as('acme'), (tx) => tx.query(sql))).rejects.toThrow(/permission denied/)
    }
  })
})
