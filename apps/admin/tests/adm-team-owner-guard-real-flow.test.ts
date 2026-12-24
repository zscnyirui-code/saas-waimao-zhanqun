// @vitest-environment happy-dom
// #128 /team/roles-invite: picking "Owner" for a member must not hand the workspace over; the member list points to the
// ownership transfer page instead.
// Real route handlers, migrations and `admin` database entry; the page's own fetch calls are routed to those handlers.
// Only the session is supplied.

import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import { PATCH as auditPageRole } from '@/app/api/settings/members-audit/members/[memberId]/route'
import { PATCH as teamPageRole } from '@/app/api/team/members/[memberId]/role/route'
import { GET as teamSnapshot } from '@/app/api/team/roles-invite/route'
import { TeamRolesInviteWorkbench } from '@/app/team/roles-invite/team-roles-invite-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1280000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, SALES, OUTSIDER] = [uid(1), uid(2), uid(11), uid(12), uid(13), uid(14)] as const
const memberId = (user: string) => user.replace('a128', 'b128')

const as = (userId: string, tenantId: string = A) => {
  ctx.session = { tenantId, userId }
}
const send = (method: string, path: string, body: unknown) => {
  const request = new Request(`${ORIGIN}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  // happy-dom drops a caller-supplied Origin in the constructor, as a browser would; the browser then adds its own.
  request.headers.set('origin', ORIGIN)
  return request
}
const onMember = (user: string) => ({ params: Promise.resolve({ memberId: memberId(user) }) })
const setTeamRole = (user: string, role: string) => teamPageRole(send('PATCH', `/api/team/members/${memberId(user)}/role`, { role }), onMember(user))

describe('#128 owner guard on the team page', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root

  const platform = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, unknown>>(sql, params)).rows
    })
  const roles = async () =>
    Object.fromEntries(
      (await platform('SELECT user_id::text AS id, role FROM membership WHERE tenant_id = $1', [A])).map((r) => [String(r.id), String(r.role)]),
    )
  const START = { [OWNER]: 'OWNER', [ADMIN]: 'ADMIN', [SALES]: 'SALES' }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, name] of [
      [OWNER, 'Olive Owner'],
      [ADMIN, 'Adam Admin'],
      [SALES, 'Sally Sales'],
      [OUTSIDER, 'Otto Outsider'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@t.test`, name])
    }
  }, 120_000)

  beforeEach(async () => {
    await platform('DELETE FROM membership WHERE tenant_id = ANY($1::uuid[])', [[A, B]])
    for (const [user, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [SALES, A, 'SALES'],
      [OUTSIDER, B, 'OWNER'],
    ] as const) {
      await platform("INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4, 'ACTIVE')", [memberId(user), tenant, user, role])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  /** The page's fetch reaches the real handlers. */
  const connect = () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${url}`)
      const role = /^\/api\/team\/members\/([^/]+)\/role$/.exec(url)
      if (role && method === 'PATCH')
        return teamPageRole(send('PATCH', url, JSON.parse(String(init?.body))), { params: Promise.resolve({ memberId: role[1] ?? '' }) })
      if (url === '/api/team/roles-invite') return teamSnapshot()
      throw new Error(`unexpected call ${method} ${url}`)
    })
    return calls
  }
  const mount = (locale: 'en' | 'zh-CN', node: ReactNode) =>
    act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node)))
  const until = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 10_000 }))

  it.each([
    ['the team page', setTeamRole],
    [
      'the members page',
      (user: string, role: string) => auditPageRole(send('PATCH', `/api/settings/members-audit/members/${memberId(user)}`, { role }), onMember(user)),
    ],
  ])('refuses "owner" from %s and leaves every role as it was', async (_name, change) => {
    as(OWNER)
    const before = await platform("SELECT count(*)::int AS n FROM audit_log WHERE action = 'member.role_updated'")
    const res = await change(ADMIN, 'owner')
    expect(await roles()).toEqual(START)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'OWNERSHIP_TRANSFER_REQUIRED' })
    expect(await platform("SELECT count(*)::int AS n FROM audit_log WHERE action = 'member.role_updated'")).toEqual(before)
  })

  it('still changes the other roles, and still forbids an admin or another workspace to name an owner', async () => {
    as(OWNER)
    expect((await setTeamRole(SALES, 'viewer')).status).toBe(200)
    expect(await roles()).toEqual({ ...START, [SALES]: 'VIEWER' })
    as(ADMIN)
    expect((await setTeamRole(SALES, 'owner')).status).toBe(403)
    as(OUTSIDER, B)
    expect((await setTeamRole(SALES, 'viewer')).status).toBe(404)
    expect(await roles()).toEqual({ ...START, [SALES]: 'VIEWER' })
  })

  it.each([
    ['en', /ownership/i],
    ['zh-CN', /所有权/],
  ] as const)('%s: the team page explains the refusal and links to the ownership page', async (locale, words) => {
    as(OWNER)
    const calls = connect()
    await mount(locale, h(TeamRolesInviteWorkbench, { locale, autoFetch: true }))
    const rowSelect = () => {
      const row = [...host.querySelectorAll('[data-member-row]')].find((el) => el.textContent?.includes('Adam Admin'))
      return row?.querySelector<HTMLSelectElement>('select[data-member-role-select]')
    }
    await until(() => expect(rowSelect()).toBeTruthy())
    await act(async () => {
      const select = rowSelect() as HTMLSelectElement
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, 'owner')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-owner-role"]')
    if (dialog?.open) await act(async () => dialog.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')?.click())

    // An alert behind an open modal dialog cannot be read or clicked, so the dialog has to be gone.
    await until(() => {
      const alert = host.querySelector('[data-action-feedback][role="alert"]')
      expect(alert?.querySelector('a[href="/settings/ownership"]')).toBeTruthy()
      expect(alert?.textContent).toMatch(words)
      expect(host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-owner-role"]')?.open ?? false).toBe(false)
    })
    expect(host.querySelector('[data-action-feedback="conflict-409"]')).toBeNull()
    expect(rowSelect()?.value).toBe('admin')
    expect(calls.filter((c) => c.startsWith('PATCH')).length).toBeLessThanOrEqual(1)
    expect(await roles()).toEqual(START)
  })
})
