// @vitest-environment happy-dom
// A2-01: a workspace has six roles, and a member already in it can be given any of them except owner on /settings/members
// (the other two pages only know a combined "member"). Choosing a role is only a draft in that row: arrow keys pass through
// other roles on the way, so nothing is sent before the row's Save button is pressed. Real workbench, route handlers, migrations and `admin` database entry.
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as directoryGet } from '@/app/api/members/route'
import { PATCH as rolePatch } from '@/app/api/team/members/[memberId]/role/route'
import { MembersWorkbench } from '@/app/settings/members/members-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `a2010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1)
const B = id(2)
const people = {
  olive: { tenantId: A, userId: id(11), role: 'OWNER' },
  adam: { tenantId: A, userId: id(12), role: 'ADMIN' },
  sally: { tenantId: A, userId: id(13), role: 'SALES' },
  bella: { tenantId: B, userId: id(21), role: 'OWNER' },
  boris: { tenantId: B, userId: id(22), role: 'SALES' },
} as const
type Name = keyof typeof people
const memberIdOf = (name: Name) => people[name].userId.replace('-8000-', '-9000-')

describe('A2-01 set the role of an existing member on /settings/members', () => {
  let fx: TestDb
  let host: HTMLDivElement
  let root: Root
  /** Every role change the page sends, in order. */
  let sent: { memberId: string; body: unknown }[]
  /** Origin of the page's requests; the real route refuses a foreign one with 403. */
  let pageOrigin: string
  /** Lets a case hold the answer to a role change back. */
  let gate: Promise<void>

  const platform = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const roleOf = async (name: Name) =>
    (await platform<{ role: string }>('SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2', [people[name].tenantId, people[name].userId]))[0]
      ?.role
  const versionOf = async (name: Name) =>
    (await platform<{ v: number }>('SELECT COALESCE(version, 1)::int AS v FROM membership WHERE id = $1', [memberIdOf(name)]))[0]?.v ?? 0
  const patchRole = (memberId: string, body: string, origin = ORIGIN) => {
    const request = new Request(`${ORIGIN}/api/team/members/${memberId}/role`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body })
    // Browsers add Origin themselves; the test DOM drops it from the constructor.
    request.headers.set('origin', origin)
    return rolePatch(request, { params: Promise.resolve({ memberId }) })
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    fx = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))
    for (const [tenant, slug] of [
      [A, 'roles-a'],
      [B, 'roles-b'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [name, who] of Object.entries(people)) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [who.userId, `${name}@example.test`, name])
      await platform("INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4, 'ACTIVE')", [
        memberIdOf(name as Name),
        who.tenantId,
        who.userId,
        who.role,
      ])
    }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx?.close()
  })

  beforeEach(async () => {
    sent = []
    pageOrigin = ORIGIN
    gate = Promise.resolve()
    for (const name of ['adam', 'sally', 'boris'] as const) {
      await platform('UPDATE membership SET role = $2 WHERE id = $1 AND role <> $2', [memberIdOf(name), people[name].role])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = String(input)
      if (path === '/api/members') return directoryGet()
      const role = /^\/api\/team\/members\/([^/]+)\/role$/.exec(path)
      if (role?.[1] && init?.method === 'PATCH') {
        sent.push({ memberId: role[1], body: JSON.parse(String(init.body)) })
        await gate
        return patchRole(role[1], String(init.body), pageOrigin)
      }
      throw new Error(`Unexpected request ${init?.method} ${path}`)
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function open(as: Name, locale: 'en' | 'zh-CN' = 'en') {
    await act(async () => root.unmount())
    root = createRoot(host)
    ctx.session = people[as]
    await act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          { locale, timeZone: 'UTC', messages: {} },
          h(ToastProvider, null, h(MembersWorkbench, { locale, autoFetch: true })),
        ) as ReactElement,
      ),
    )
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(rowOf(as)).toBeDefined()
    })
  }
  const rowOf = (name: Name) => Array.from(host.querySelectorAll('[data-slot="member-row"]')).find((r) => r.textContent?.includes(`${name}@example.test`))
  const selectOf = (name: Name) => rowOf(name)?.querySelector<HTMLSelectElement>('select') ?? null

  const buttonOf = (name: Name, action: 'save' | 'cancel') =>
    rowOf(name)?.querySelector<HTMLButtonElement>(`button[data-action="${action}-member-role"]`) ?? null
  const nameOf = (button: HTMLButtonElement | null) => button?.getAttribute('aria-label') ?? button?.textContent ?? ''
  const idle = (name: Name) => [buttonOf(name, 'save'), buttonOf(name, 'cancel')]
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 50))))
  const alerts = () => Array.from(host.querySelectorAll('[role="alert"]'), (e) => e.textContent ?? '').join(' | ')

  async function choose(name: Name, role: string) {
    const select = selectOf(name)
    expect(select, `there is a role selector on the row of ${name}`).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, role)
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
  }
  async function press(name: Name, action: 'save' | 'cancel', times = 1) {
    const button = buttonOf(name, action)
    expect(button, `there is a ${action} button on the row of ${name}`).not.toBeNull()
    await act(async () => {
      for (let i = 0; i < times; i += 1) button?.click()
    })
  }

  /** Another manager of the workspace changes a role in their own session, while this page stays open. */
  async function adamSets(name: Name, role: string) {
    const mine = ctx.session
    ctx.session = people.adam
    try {
      expect((await patchRole(memberIdOf(name), JSON.stringify({ role }))).status).toBe(200)
    } finally {
      ctx.session = mine
    }
    expect(await roleOf(name)).toBe(role)
  }

  it('sends nothing while roles are being chosen, however many are passed on the way', async () => {
    await open('olive')
    expect(Array.from(selectOf('sally')?.options ?? [], (o) => o.value)).toEqual(['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'])
    expect(idle('sally'), 'no Save or Cancel before a choice').toEqual([null, null])
    for (const passed of ['FINANCE', 'VIEWER', 'EDITOR']) {
      await choose('sally', passed)
      expect(sent, `choosing ${passed} sends nothing`).toEqual([])
      expect(selectOf('sally')?.value).toBe(passed)
    }
    expect(await roleOf('sally')).toBe('SALES')
    expect(buttonOf('sally', 'save')).not.toBeNull()
    expect(buttonOf('sally', 'cancel')).not.toBeNull()
    expect(idle('adam'), 'the draft belongs to one row').toEqual([null, null])
  })

  it('saves the chosen role once on Save, and shows it after a reload', async () => {
    for (const next of ['FINANCE', 'EDITOR']) {
      await open('olive')
      sent = []
      await choose('sally', next)
      await press('sally', 'save')
      await vi.waitFor(async () => {
        await settle()
        expect(await roleOf('sally')).toBe(next)
        expect(idle('sally'), 'Save and Cancel are gone once the role is stored').toEqual([null, null])
      })
      expect(sent).toEqual([{ memberId: expect.any(String), body: expect.objectContaining({ role: next }) }])
      expect(selectOf('sally')?.value).toBe(next)
      await open('olive')
      expect(selectOf('sally')?.value).toBe(next)
    }
    expect([await roleOf('olive'), await roleOf('adam'), await roleOf('boris')]).toEqual(['OWNER', 'ADMIN', 'SALES'])
  })

  it('sends one request when Save is pressed twice at once and again while the first is under way', async () => {
    await open('olive')
    const before = await versionOf('sally')
    let release = () => {}
    gate = new Promise((done) => {
      release = done
    })
    await choose('sally', 'EDITOR')
    await press('sally', 'save', 2)
    await settle()
    await act(async () => buttonOf('sally', 'save')?.click())
    expect(sent).toHaveLength(1)
    release()
    await vi.waitFor(async () => {
      await settle()
      expect(await roleOf('sally')).toBe('EDITOR')
      expect(idle('sally')).toEqual([null, null])
    })
    expect(sent).toHaveLength(1)
    expect(await versionOf('sally'), 'the stored member changed exactly once').toBe(before + 1)
  })

  it('returns to the stored role on Cancel, and when the stored role is chosen again', async () => {
    await open('olive')
    await choose('sally', 'FINANCE')
    await press('sally', 'cancel')
    await settle()
    expect(selectOf('sally')?.value).toBe('SALES')
    expect(idle('sally')).toEqual([null, null])
    await choose('sally', 'VIEWER')
    expect(buttonOf('sally', 'save')).not.toBeNull()
    await choose('sally', 'SALES')
    expect(idle('sally')).toEqual([null, null])
    expect(sent).toEqual([])
    expect(await roleOf('sally')).toBe('SALES')
  })

  it.each([
    ['en', /save/i, /cancel/i, /not allowed/i],
    ['zh-CN', /保存/, /取消/, /无权/],
  ] as const)('keeps the stored role and says so when the change is refused (%s)', async (locale, save, cancel, refusal) => {
    await open('olive', locale)
    await choose('sally', 'FINANCE')
    expect(nameOf(buttonOf('sally', 'save'))).toMatch(save)
    expect(nameOf(buttonOf('sally', 'cancel'))).toMatch(cancel)
    expect(alerts()).not.toMatch(refusal)
    pageOrigin = 'https://elsewhere.test'
    await press('sally', 'save')
    await vi.waitFor(async () => {
      await settle()
      expect(alerts()).toMatch(refusal)
      expect(selectOf('sally')?.value, 'the row shows the stored role again').toBe('SALES')
    })
    expect(sent).toHaveLength(1)
    expect(await roleOf('sally')).toBe('SALES')
  })

  it.each([
    ['en', /could not change the role/i, /role updated/i],
    ['zh-CN', /未能修改角色/, /角色已更新/],
  ] as const)('does not overwrite a role that another manager changed after the page was loaded (%s)', async (locale, failed, saved) => {
    await open('olive', locale)
    expect(selectOf('sally')?.value).toBe('SALES')
    await adamSets('sally', 'VIEWER')
    const before = await versionOf('sally')
    await choose('sally', 'EDITOR')
    expect(alerts()).not.toMatch(failed)
    await press('sally', 'save')
    await vi.waitFor(async () => {
      await settle()
      expect(sent).toHaveLength(1)
      expect(idle('sally'), 'the answer has been handled').toEqual([null, null])
    })
    expect(await roleOf('sally'), 'the role set by the other manager is kept').toBe('VIEWER')
    expect(await versionOf('sally')).toBe(before)
    expect(alerts()).toMatch(failed)
    expect(host.textContent).not.toMatch(saved)
    expect(selectOf('sally')?.value, 'the row shows the role now stored').toBe('VIEWER')

    // Having seen Viewer, the manager can still decide on Editor.
    await choose('sally', 'EDITOR')
    await press('sally', 'save')
    await vi.waitFor(async () => {
      await settle()
      expect(await roleOf('sally')).toBe('EDITOR')
      expect(selectOf('sally')?.value).toBe('EDITOR')
      expect(alerts()).not.toMatch(failed)
    })
  })

  it('saves twice in a row on the same open page', async () => {
    await open('olive')
    const before = await versionOf('sally')
    for (const next of ['FINANCE', 'EDITOR']) {
      await choose('sally', next)
      await press('sally', 'save')
      await vi.waitFor(async () => {
        await settle()
        expect(await roleOf('sally')).toBe(next)
        expect(selectOf('sally')?.value).toBe(next)
        expect(idle('sally')).toEqual([null, null])
      })
      expect(alerts()).toBe('')
    }
    expect(sent).toHaveLength(2)
    expect(await versionOf('sally')).toBe(before + 2)
  })

  it('keeps no draft once the stored role is chosen again, so a later change by someone else is shown', async () => {
    await open('olive')
    await choose('sally', 'FINANCE')
    await choose('sally', 'SALES')
    expect(idle('sally')).toEqual([null, null])
    await adamSets('sally', 'VIEWER')
    // Saving another row makes the open page read the directory again.
    await choose('adam', 'EDITOR')
    await press('adam', 'save')
    await vi.waitFor(async () => {
      await settle()
      expect(selectOf('adam')?.value).toBe('EDITOR')
      expect(idle('adam')).toEqual([null, null])
    })
    expect(selectOf('sally')?.value, 'the row shows the role now stored').toBe('VIEWER')
    expect(idle('sally'), 'nothing is left to save').toEqual([null, null])
    expect(sent, 'only the other row was saved').toHaveLength(1)
    expect(await roleOf('sally')).toBe('VIEWER')
  })

  it('offers no selector on the own row or the owner row, and none at all to a sales member', async () => {
    await open('adam')
    expect(selectOf('sally'), 'an admin can still change others').not.toBeNull()
    expect(selectOf('olive'), 'the owner row').toBeNull()
    expect(selectOf('adam'), 'an admin cannot change the own role here').toBeNull()
    expect(rowOf('adam')?.textContent).toContain('Admin')
    await open('sally')
    expect(host.querySelectorAll('[data-slot="member-row"] select')).toHaveLength(0)
  })

  it('refuses a sales member and does not find a member of another workspace', async () => {
    const before = await roleOf('boris')
    ctx.session = people.olive
    expect((await patchRole(memberIdOf('boris'), JSON.stringify({ role: 'FINANCE' }))).status).toBe(404)
    ctx.session = { ...people.boris }
    expect((await patchRole(memberIdOf('bella'), JSON.stringify({ role: 'FINANCE' }))).status).toBe(403)
    expect([await roleOf('boris'), await roleOf('bella')]).toEqual([before, 'OWNER'])
  })
})
