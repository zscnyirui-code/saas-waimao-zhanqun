// @vitest-environment happy-dom
// D4-02. Only the same-origin transport, session cookie and connection factory are local
// adapters. The component reads real handler responses; the PUT is a separate merchant action.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DueFollowUps } from '@/app/customers/follow-ups/due-follow-ups'
import zh from '@/app/customers/follow-ups/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as reschedule } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
import { GET as due } from '../src/app/api/crm/deals/due-followups/route'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const origin = 'https://merchant.example.test'
const endpoint = '/api/crm/deals/due-followups'
const original = '2032-02-29'
const moved = '2032-03-01'

it('refreshes an unchanged cutoff against a committed reschedule, then finds the same deal on its new day without extra writes', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const tenantId = randomUUID()
  const userId = randomUUID()
  const membership = randomUUID()
  const dealId = randomUUID()
  const host = document.createElement('div')
  document.body.append(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(host)
  try {
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'due-requery','Demo','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sales@example.test','Sales')", [userId])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'SALES')", [membership, tenantId, userId])
      await tx.query("INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,next_follow_up_on) VALUES($1,$2,'Fixture','NEGOTIATING',$3,$4)", [
        dealId,
        tenantId,
        membership,
        original,
      ])
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: session.tokenHash } : undefined))
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const deal = await tx.query('SELECT next_follow_up_on::text AS day, xmin::text AS version FROM deal WHERE tenant_id=$1 AND id=$2', [tenantId, dealId])
        const audit = await tx.query("SELECT id, actor_id, target_id, action FROM audit_log WHERE tenant_id=$1 AND target_type='deal'", [tenantId])
        return { deals: deal.rows, audits: audit.rows }
      })
    const before = await snapshot()
    expect(before).toMatchObject({ deals: [{ day: original, version: expect.any(String) }], audits: [] })

    // Bridge only this view's read. Do not fabricate a list, JSON envelope or success code.
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input instanceof Request ? input : new URL(String(input), origin).href, init)
      const url = new URL(request.url)
      if (url.origin !== origin || url.pathname !== endpoint || request.method !== 'GET') throw new Error('Unexpected traffic')
      return due(request)
    })
    vi.stubGlobal('fetch', transport)
    await act(async () => root.render(createElement(DueFollowUps, { t: zh })))
    const field = host.querySelector('input')
    const action = host.querySelector('button')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!field || !action || !set) throw new Error('Expected a date input and a search button')
    const entries = () =>
      Array.from(host.querySelectorAll('li'), (row) => ({
        id: row.querySelector('bdi')?.textContent,
        day: row.querySelector('time')?.getAttribute('datetime'),
      }))
    async function change(day: string) {
      const count = transport.mock.calls.length
      await act(async () => {
        set?.call(field, day)
        field?.dispatchEvent(new Event('input', { bubbles: true }))
        field?.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(entries()).toStrictEqual([])
      expect(transport).toHaveBeenCalledTimes(count)
    }
    async function search(day: string, expected: 'empty' | 'loaded') {
      const index = transport.mock.calls.length
      expect(action?.textContent).toBe(zh.search)
      expect(field?.value).toBe(day)
      await act(async () => {
        action?.click()
        const result = transport.mock.results[index]
        if (result?.type !== 'return') throw new Error('Search did not issue a read')
        const response = await result.value
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('private, no-store')
      })
      expect(transport).toHaveBeenCalledTimes(index + 1)
      expect(transport.mock.calls[index]).toMatchObject([endpoint + '?throughOn=' + day, { cache: 'no-store', mode: 'same-origin' }])
      expect(host.querySelector('[role=status]')?.textContent).toBe(zh[expected])
      expect(entries()).toStrictEqual(expected === 'empty' ? [] : [{ id: dealId, day }])
    }
    expect(transport).not.toHaveBeenCalled()
    await change(original)
    await search(original, 'loaded')
    expect(await snapshot()).toStrictEqual(before)

    // Another surface changes the date using exactly the baseline shown in this mounted list.
    const [visible] = entries()
    if (!visible?.id || !visible.day) throw new Error('No visible deal to reschedule')
    const response = await reschedule(
      new Request(origin + '/api/crm/deals/' + visible.id + '/follow-up', {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedNextFollowUpOn: visible.day, nextFollowUpOn: moved }),
      }),
      { params: Promise.resolve({ dealId: visible.id }) },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toStrictEqual({ changed: true, nextFollowUpOn: moved })
    const after = await snapshot()
    expect(after).toMatchObject({
      deals: [{ day: moved }],
      audits: [{ id: expect.any(String), actor_id: userId, target_id: dealId, action: 'deal.follow_up.reschedule' }],
    })
    expect(transport).toHaveBeenCalledTimes(1)
    await search(original, 'empty')
    await change(moved)
    await search(moved, 'loaded')
    await search(moved, 'loaded')
    expect(transport).toHaveBeenCalledTimes(4)
    expect(await snapshot()).toStrictEqual(after)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
