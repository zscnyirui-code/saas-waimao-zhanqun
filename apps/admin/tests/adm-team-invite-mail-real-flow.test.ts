// Page item #128 /team/roles-invite: an invitation must reach the invitee by mail, or the owner must be handed the link.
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

import { POST as acceptInvite } from '@/app/api/invites/[token]/accept/route'
import { GET as inspectInvite } from '@/app/api/invites/[token]/route'
import { POST as resendInvitation } from '@/app/api/team/invitations/[invitationId]/resend/route'
import { POST as createInvitation } from '@/app/api/team/invitations/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const STUB_KEY = ['re', 'test', 'key'].join('_')
// Behind the reverse proxy request.url is the server's own address; the browser's address is in the forwarded headers.
const INTERNAL = 'http://localhost:3222'
const HEADERS = { origin: ORIGIN, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'admin.neutral-host.test', 'content-type': 'application/json' }
const PATH_RE = /^\/invite\/([A-Za-z0-9_-]{32,})$/

type Device = Map<string, string>
type Mail = { to: string[]; subject: string; text: string }
type InvitationBody = {
  code?: string
  emailConfigured: boolean
  invitation: { id: string; email: string; status: string; manualInviteUrl: string | null }
}

describe('#128 team invitation mail', () => {
  let tdb: TestDb
  let owner: Device
  let sales: Device
  let outsider: Device
  let joiner: Device
  let provider: 'accepts' | 'refuses' | 'unreachable' = 'accepts'
  let mails: Mail[] = []

  const signIn = async (email: string): Promise<Device> => {
    const device: Device = new Map()
    browser.jar = device
    browser.headers = new Headers({ 'user-agent': 'vitest', 'x-forwarded-for': '203.0.113.7' })
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return device
  }
  const invite = (email: string, role = 'member') =>
    createInvitation(new Request(`${INTERNAL}/api/team/invitations`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ email, role }) }))
  const resend = (id: string) =>
    resendInvitation(new Request(`${INTERNAL}/api/team/invitations/${id}/resend`, { method: 'POST', headers: HEADERS }), {
      params: Promise.resolve({ invitationId: id }),
    })
  const read = async (res: Response) => (await res.json()) as InvitationBody

  /** What an invitee who is not signed in gets when opening the link: 401 + state valid means it can be accepted after signing in */
  const open = async (token: string) => {
    const mine = browser.jar
    browser.jar = new Map()
    const res = await inspectInvite(new Request(`${INTERNAL}/api/invites/${token}`), { params: Promise.resolve({ token }) })
    browser.jar = mine
    const body = (await res.json()) as { state: string; invitedEmail?: string }
    return { state: body.state, invitedEmail: body.invitedEmail }
  }
  const invitationIdOf = (token: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const found = await tx.query<{ id: string }>("SELECT id::text AS id FROM member_invite WHERE token_hash = sha256(convert_to($1, 'UTF8'))", [token])
      return found.rows[0]?.id
    })
  const tokenInMail = (mail: Mail | undefined): string => {
    const links = [...(mail?.text ?? '').matchAll(/https?:\/\/\S+/g)].map((m) => new URL(m[0]))
    expect(links.map((l) => l.origin)).toEqual([ORIGIN])
    const token = links[0]?.pathname.match(PATH_RE)?.[1] ?? ''
    expect(token).not.toBe('')
    return token
  }
  const tokenInPath = (path: string | null): string => {
    expect(path).toMatch(PATH_RE)
    return path?.match(PATH_RE)?.[1] ?? ''
  }
  /** Creates an invitation without a mail key, so its first token is known, then turns the key on */
  const pendingInvitation = async (email: string) => {
    vi.stubEnv('RESEND_API_KEY', '')
    const res = await invite(email)
    expect(res.status).toBe(201)
    const { invitation } = await read(res)
    vi.stubEnv('RESEND_API_KEY', STUB_KEY)
    expect(mails).toEqual([])
    return { id: invitation.id, token: tokenInPath(invitation.manualInviteUrl) }
  }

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
    sales = await signIn('sales@acme.test')
    outsider = await signIn('owner@other.test')
    joiner = await signIn('joiner@third.test')

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.startsWith('https://api.resend.com/')) throw new Error(`unexpected request to ${url}`)
      const raw = JSON.parse(String(init?.body)) as Omit<Mail, 'to'> & { to: string | string[] }
      mails.push({ ...raw, to: [raw.to].flat() })
      if (provider === 'unreachable') throw new TypeError('fetch failed')
      return provider === 'accepts' ? Response.json({ id: 'mail_1' }) : Response.json({ name: 'validation_error' }, { status: 422 })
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

  it('create, provider accepts: one mail whose link lets the invitee join that workspace', async () => {
    const res = await invite('joiner@third.test')
    expect(res.status).toBe(201)
    const body = await read(res)
    expect(body.emailConfigured).toBe(true)
    expect(body.invitation).toMatchObject({ email: 'joiner@third.test', status: 'pending', manualInviteUrl: null })

    expect(mails.map((m) => m.to)).toEqual([['joiner@third.test']])
    const token = tokenInMail(mails[0])
    expect(await invitationIdOf(token)).toBe(body.invitation.id)
    expect(await open(token)).toEqual({ state: 'valid', invitedEmail: 'joiner@third.test' })

    browser.jar = joiner
    const accepted = await acceptInvite(new Request(`${INTERNAL}/api/invites/${token}/accept`, { method: 'POST', headers: HEADERS }), {
      params: Promise.resolve({ token }),
    })
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toMatchObject({ state: 'memberok', workspaceName: 'acme', role: 'SALES' })
  })

  it.each(['refuses', 'unreachable'] as const)('create, provider %s: the owner gets the working link and the page is told no mail went out', async (mode) => {
    provider = mode
    const email = `${mode}@invitee.test`
    const res = await invite(email)
    expect(res.status).toBe(201)
    const body = await read(res)
    expect(mails[0]?.to).toEqual([email])
    expect(body.emailConfigured).toBe(false)
    const token = tokenInPath(body.invitation.manualInviteUrl)
    expect(await invitationIdOf(token)).toBe(body.invitation.id)
    expect(await open(token)).toEqual({ state: 'valid', invitedEmail: email })
  })

  it('resend, provider accepts: one mail with the new link; the old link is dead', async () => {
    const first = await pendingInvitation('again@invitee.test')
    const res = await resend(first.id)
    expect(res.status).toBe(200)
    const body = await read(res)
    expect(body.emailConfigured).toBe(true)
    expect(body.invitation.manualInviteUrl).toBeNull()

    expect(mails.map((m) => m.to)).toEqual([['again@invitee.test']])
    const token = tokenInMail(mails[0])
    expect(token).not.toBe(first.token)
    expect(await invitationIdOf(token)).toBe(body.invitation.id)
    expect((await open(token)).state).toBe('valid')
    expect((await open(first.token)).state).toBe('expired')

    // Replaying the same request must not mail the invitee a second time
    const replay = await resend(first.id)
    expect(replay.status).toBe(409)
    expect((await read(replay)).code).toBe('INVITE_NOT_PENDING')
    expect(mails).toHaveLength(1)
  })

  it.each(['refuses', 'unreachable'] as const)('resend, provider %s: the owner gets the new link, not the old one', async (mode) => {
    const email = `again-${mode}@invitee.test`
    const first = await pendingInvitation(email)
    provider = mode
    const res = await resend(first.id)
    expect(res.status).toBe(200)
    const body = await read(res)
    expect(mails[0]?.to).toEqual([email])
    expect(body.emailConfigured).toBe(false)
    const token = tokenInPath(body.invitation.manualInviteUrl)
    expect(token).not.toBe(first.token)
    expect(await invitationIdOf(token)).toBe(body.invitation.id)
    expect(await open(token)).toEqual({ state: 'valid', invitedEmail: email })
    expect((await open(first.token)).state).toBe('expired')
  })

  it('no mail key: create and resend hand over the link and never call the provider', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const created = await invite('nokey@invitee.test')
    expect(created.status).toBe(201)
    const first = await read(created)
    expect(first.emailConfigured).toBe(false)
    expect((await open(tokenInPath(first.invitation.manualInviteUrl))).state).toBe('valid')

    const resent = await resend(first.invitation.id)
    expect(resent.status).toBe(200)
    const second = await read(resent)
    expect(second.emailConfigured).toBe(false)
    expect((await open(tokenInPath(second.invitation.manualInviteUrl))).state).toBe('valid')
    expect(mails).toEqual([])
  })

  it('a refused invitation or resend sends no mail: SALES caller, duplicate, another workspace', async () => {
    const pending = await pendingInvitation('pending@invitee.test')

    const duplicate = await invite('pending@invitee.test')
    expect(duplicate.status).toBe(409)
    expect((await read(duplicate)).code).toBe('DUPLICATE_PENDING_INVITE')

    browser.jar = sales
    const bySales = await invite('friend@invitee.test')
    expect(bySales.status).toBe(403)
    expect((await read(bySales)).code).toBe('forbidden')
    expect((await resend(pending.id)).status).toBe(403)

    browser.jar = outsider
    const foreign = await resend(pending.id)
    expect(foreign.status).toBe(404)
    expect((await read(foreign)).code).toBe('not_found')

    expect(mails).toEqual([])
    expect((await open(pending.token)).state).toBe('valid')
  })
})
