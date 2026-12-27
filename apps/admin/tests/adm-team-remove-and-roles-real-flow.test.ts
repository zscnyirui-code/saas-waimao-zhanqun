// @vitest-environment happy-dom
// ADMIN:/settings/security, ADMIN:/team/roles-invite (A2-01, A2 removal): the real pages are rendered from a migrated database and every
// request reaches the real route handler; only the session, the app shell and next-intl are supplied. Outcomes are read from the tables.
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { DELETE as deleteAlias } from '@/app/api/members/[memberId]/route'
import { GET as listMembers } from '@/app/api/members/route'
import { POST as invite } from '@/app/api/team/invitations/route'
import { PATCH as patchRole } from '@/app/api/team/members/[memberId]/role/route'
import { DELETE as deleteMember } from '@/app/api/team/members/[memberId]/route'
import SecurityPage from '@/app/settings/security/page'
import RolesInvitePage from '@/app/team/roles-invite/page'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a2b26000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, ADMIN, VIEWER, TARGET, OUTSIDER] = [uid(11), uid(13), uid(14), uid(15), uid(16)]
const member = (n: number) => uid(100 + n)
const [OWNER_M, TARGET_M, OUTSIDER_M] = [member(11), member(15), member(16)]

let tdb: TestDb
let host: HTMLElement
let root: Root
let secret = ''
let pending = 0

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const memberRow = async (id: string) => (await platform<{ role: string; status: string }>('SELECT role, status FROM membership WHERE id = $1', [id]))[0]
const inviteRole = async (email: string) => (await platform<{ role: string }>('SELECT role FROM member_invite WHERE email = $1', [email]))[0]?.role

function serverRequest(url: URL, method: string, body?: string): Request {
  const headers = new Headers(body === undefined ? {} : { 'content-type': 'application/json' })
  const request = new Request(url.href, { method, headers, ...(body === undefined ? {} : { body }) })
  const read = request.headers.get.bind(request.headers)
  Object.defineProperty(request.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : read(name)) })
  return request
}
async function route(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
  const method = (init?.method ?? 'GET').toUpperCase()
  const request = serverRequest(url, method, init?.body ? String(init.body) : undefined)
  const [, kind, id = '', sub] = url.pathname.match(/^\/api\/(team\/members|members)(?:\/([^/]+)(?:\/(role))?)?$/) ?? []
  const one = { params: Promise.resolve({ memberId: id }) }
  if (url.pathname === '/api/team/invitations') return invite(request)
  if (sub === 'role') return patchRole(request, one)
  if (id) return kind === 'members' ? deleteAlias(request, one) : deleteMember(request, one)
  if (url.pathname === '/api/members') return listMembers()
  return new Response(null, { status: 404 })
}
async function browserFetch(input: RequestInfo | URL, init?: RequestInit) {
  pending += 1
  try {
    return await route(input, init)
  } finally {
    pending -= 1
  }
}

const settle = async () => {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
  await act(async () => vi.waitFor(() => expect(pending).toBe(0), { timeout: 5000, interval: 20 }))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
}
const q = <T extends Element = HTMLElement>(selector: string) => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  return el
}
async function click(selector: string) {
  await act(async () => q<HTMLElement>(selector).click())
  await settle()
}
async function setValue(selector: string, value: string) {
  const el = q<HTMLInputElement | HTMLSelectElement>(selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
  await settle()
}
async function show(page: () => Promise<ReactElement>) {
  const element = await page()
  await act(async () => root.render(h('div', { key: Math.random() }, element)))
  await settle()
}
/** A code the factor has not seen: each test step moves the clock on. */
let clock = Date.now()
function freshCode(): string {
  clock += 90_000
  vi.setSystemTime(clock)
  return computeMerchantTotpCodeAt(secret, Date.now())
}
const wrongCode = () => {
  const valid = [-2, -1, 0, 1, 2].map((step) => computeMerchantTotpCodeAt(secret, Date.now() + step * 30_000))
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !valid.includes(c)) as string
}

const shortRef = async (memberId: string) => (await import('@/app/team/roles-invite/team-roles-invite-model')).toShortTeamRef(memberId, 'MBR')
const PAGES = [
  {
    name: '/team/roles-invite',
    page: RolesInvitePage,
    open: async () => click(`button[data-member-remove="${await shortRef(TARGET_M)}"]`),
    confirm: 'button[data-dialog-confirm="true"]',
    dialog: 'dialog[data-dialog-kind="confirm-remove-member"]',
  },
  {
    name: '/settings/security',
    page: SecurityPage,
    open: async () => {
      const row = [...document.querySelectorAll('[data-slot="removable-member-row"]')].find((r) => r.textContent?.includes('target@'))
      await act(async () => row?.querySelector<HTMLButtonElement>('[data-action="remove-member"]')?.click())
      await settle()
    },
    confirm: 'button[data-action="confirm"]',
    dialog: 'dialog[open]',
  },
] as const

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
  vi.stubEnv('SESSION_SECRET', 'test-only-remove-member-secret-0123456789abcdef')
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  ctx.getDb.mockResolvedValue(db)
  for (const [tenant, slug] of [
    [A, 'acme'],
    [B, 'other'],
  ]) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
  }
  for (const [tenant, user, name, role, n] of [
    [A, OWNER, 'owner', 'OWNER', 11],
    [A, ADMIN, 'admin', 'ADMIN', 13],
    [A, VIEWER, 'viewer', 'VIEWER', 14],
    [A, TARGET, 'target', 'SALES', 15],
    [B, OUTSIDER, 'outsider', 'SALES', 16],
  ] as const) {
    await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [user, `${name}@example.test`, name])
    await platform("INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4, 'ACTIVE')", [member(n), tenant, user, role])
  }
  const setup = await enrollMerchantTotpFactorInDb(db, { userId: OWNER, accountEmail: 'owner@example.test', env: totpEnv() })
  secret = setup.base32Key
  await confirmMerchantTotpFactorInDb(db, { userId: OWNER, code: computeMerchantTotpCodeAt(secret, Date.now()), env: totpEnv() })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  ctx.session = { tenantId: A, userId: OWNER }
  ctx.locale = 'en'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', browserFetch)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await platform("UPDATE membership SET role = 'SALES', status = 'ACTIVE', suspended_at = NULL WHERE id = $1", [TARGET_M])
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe.each(PAGES)('$name removes a member', ({ page, open, confirm, dialog }) => {
  it('asks an owner with two-factor for a code, refuses a wrong one and removes with the right one', async () => {
    await show(page)
    await open()
    const code = `${dialog} [data-stepup-code-input="true"]`
    // nothing is sent without a code
    await click(`${dialog} ${confirm}`)
    expect(await memberRow(TARGET_M)).toMatchObject({ status: 'ACTIVE' })
    await setValue(code, wrongCode())
    await click(`${dialog} ${confirm}`)
    expect(q(`${dialog} [role="alert"]`).textContent).toMatch(/code was not accepted/i)
    expect(await memberRow(TARGET_M)).toMatchObject({ status: 'ACTIVE' })
    await setValue(code, freshCode())
    await click(`${dialog} ${confirm}`)
    expect((await memberRow(TARGET_M))?.status).not.toBe('ACTIVE')
  })

  it('asks an account without two-factor for nothing', async () => {
    ctx.session = { tenantId: A, userId: ADMIN }
    await show(page)
    await open()
    expect(document.querySelector('[data-stepup-code-input]')).toBeNull()
    await click(`${dialog} ${confirm}`)
    expect((await memberRow(TARGET_M))?.status).not.toBe('ACTIVE')
  })
})

describe('/team/roles-invite offers the roles of /settings/members', () => {
  const FIVE = [
    ['admin', 'Admin'],
    ['editor', 'Content Editor'],
    ['sales', 'Sales'],
    ['finance', 'Finance Specialist'],
    ['viewer', 'Read-only Viewer'],
  ] as const
  const options = (selector: string) => [...q<HTMLSelectElement>(selector).options].map((o) => [o.value, o.textContent ?? ''] as const)
  const expectFive = (found: readonly (readonly [string, string])[]) => {
    expect(found.map(([value]) => value)).toEqual(FIVE.map(([value]) => value))
    found.forEach(([, label], i) => {
      expect(label.startsWith(FIVE[i]?.[1] as string)).toBe(true)
    })
  }

  it('invites with each offered role and stores it as chosen; ownership is not offered', async () => {
    await show(RolesInvitePage)
    expectFive(options('select[data-invite-role="true"]'))
    for (const role of ['editor', 'finance', 'sales']) {
      await setValue('input[data-invite-email="true"]', `${role}@invitee.test`)
      await setValue('select[data-invite-role="true"]', role)
      await click('button[data-invite-submit="true"]')
      expect(await inviteRole(`${role}@invitee.test`)).toBe(role.toUpperCase())
    }
  })

  it('shows the stored role of a member and changes it between the roles', async () => {
    await show(RolesInvitePage)
    const select = `select[data-member-role-select="${await shortRef(TARGET_M)}"]`
    expect(q<HTMLSelectElement>(select).value).toBe('sales')
    expectFive(options(select).filter(([value]) => value !== 'owner'))
    for (const role of ['editor', 'finance', 'sales']) {
      await setValue(select, role)
      expect(await memberRow(TARGET_M)).toEqual({ role: role.toUpperCase(), status: 'ACTIVE' })
      expect(q<HTMLSelectElement>(select).value).toBe(role)
    }
    await show(RolesInvitePage)
    expect(q<HTMLSelectElement>(select).value).toBe('sales')
  })

  it('gives an admin the same roles, a viewer none, and never reaches another workspace', async () => {
    ctx.session = { tenantId: A, userId: ADMIN }
    await show(RolesInvitePage)
    expectFive(options('select[data-invite-role="true"]'))

    const send = (memberId: string, method: 'PATCH' | 'DELETE', body: unknown) =>
      route(`/api/team/members/${memberId}${method === 'PATCH' ? '/role' : ''}`, { method, body: JSON.stringify(body) })
    ctx.session = { tenantId: A, userId: VIEWER }
    await show(RolesInvitePage)
    expect(document.querySelector('select[data-member-role-select], select[data-invite-role]')).toBeNull()
    expect((await send(TARGET_M, 'PATCH', { role: 'finance' })).status).toBe(403)
    expect((await send(TARGET_M, 'DELETE', {})).status).toBe(403)
    expect(await memberRow(TARGET_M)).toEqual({ role: 'SALES', status: 'ACTIVE' })

    ctx.session = { tenantId: A, userId: OWNER }
    expect((await send(OUTSIDER_M, 'PATCH', { role: 'finance' })).status).toBe(404)
    expect((await send(OUTSIDER_M, 'DELETE', { stepUpCode: freshCode() })).status).toBe(404)
    expect(await memberRow(OUTSIDER_M)).toEqual({ role: 'SALES', status: 'ACTIVE' })
    expect(await memberRow(OWNER_M)).toMatchObject({ status: 'ACTIVE' })
  })
})
