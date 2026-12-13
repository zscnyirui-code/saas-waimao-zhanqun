// @vitest-environment node
// D4-02: only the React document lives in a DOM fixture. Both route handlers
// receive native Node requests. Delay delivery of a completed read, not the SQL.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import zh from '@/app/customers/follow-ups/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const origin = 'https://merchant.example.test'
const path = '/api/crm/deals/due-followups'
const leap = '2032-02-29'
const march = '2032-03-01'

it('keeps the committed two-deal reorder on screen when a previous cutoff snapshot arrives last', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected the built-in DOM fixture')
  const nativeRequest = Request
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const tenantId = randomUUID()
  const userId = randomUUID()
  const memberId = randomUUID()
  const first = { id: randomUUID(), expectedNextFollowUpOn: '2032-02-28' }
  const second = { id: randomUUID(), expectedNextFollowUpOn: leap }
  const updated = { id: first.id, expectedNextFollowUpOn: march }
  const oldRows = [first, second]
  const newRows = [second, updated]
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'due-snapshot','Demo','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sales@example.test','Sales')", [userId])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'SALES')", [memberId, tenantId, userId])
      for (const row of oldRows) {
        await tx.query("INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,next_follow_up_on) VALUES($1,$2,'Fixture','NEGOTIATING',$3,$4)", [
          row.id,
          tenantId,
          memberId,
          row.expectedNextFollowUpOn,
        ])
      }
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))
    const audits = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const rows = await tx.query("SELECT id, actor_id, target_id, action FROM audit_log WHERE tenant_id=$1 AND target_type='deal'", [tenantId])
        return rows.rows
      })

    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { DueFollowUps } = await import('@/app/customers/follow-ups/due-follow-ups')
      const { GET } = await import('@/app/api/crm/deals/due-followups/route')
      const { PUT } = await import('@/app/api/crm/deals/[dealId]/follow-up/route')
      expect(Request).toBe(nativeRequest)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const rendered = () =>
        Array.from(host.querySelectorAll('li'), (row) => ({
          id: row.querySelector('bdi')?.textContent,
          expectedNextFollowUpOn: row.querySelector('time')?.getAttribute('datetime'),
        }))

      // The earlier request has already returned from PostgreSQL before the edit.
      // Resolve its transport promise last to model an in-flight response arriving out of order.
      const reads: Promise<Response>[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        const url = new URL(request.url)
        if (url.origin !== origin || url.pathname !== path || request.method !== 'GET') throw new Error('Unexpected request')
        const current = GET(request)
        const index = reads.push(current)
        const response = await current
        if (index === 1) await held
        return response
      })
      vi.stubGlobal('fetch', transport)
      try {
        await act(async () => root.render(createElement(DueFollowUps, { t: zh })))
        const field = host.querySelector('input')
        const button = host.querySelector('button')
        const setDate = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set
        if (!field || !button || !setDate) throw new Error('Missing calendar form')
        const query = async (day: string) => {
          const index = reads.length
          await act(async () => {
            setDate.call(field, day)
            field.dispatchEvent(new dom.Event('input', { bubbles: true }))
            field.dispatchEvent(new dom.Event('change', { bubbles: true }))
          })
          expect(transport).toHaveBeenCalledTimes(index)
          expect(rendered()).toStrictEqual([])
          await act(async () => {
            button.click()
            // Await the handler, not the deliberately delayed transport.
            await reads[index]
          })
          expect(transport).toHaveBeenCalledTimes(index + 1)
          expect(transport.mock.calls[index]).toMatchObject([path + '?throughOn=' + day, { mode: 'same-origin', cache: 'no-store' }])
        }
        expect(transport).not.toHaveBeenCalled()
        await query(leap)
        const prior = await reads[0]
        if (!prior) throw new Error('Expected the initial snapshot')
        expect(prior.status).toBe(200)
        expect(await prior.clone().json()).toStrictEqual({ items: oldRows })
        expect(host.querySelector('[role=status]')?.textContent).toBe(zh.loading)
        expect(await audits()).toStrictEqual([])

        // Separate, same-origin edit by the owner of both deals through the existing route.
        const edit = new Request(origin + '/api/crm/deals/' + first.id + '/follow-up', {
          method: 'PUT',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ expectedNextFollowUpOn: first.expectedNextFollowUpOn, nextFollowUpOn: march }),
        })
        expect(edit.headers.get('origin')).toBe(new URL(edit.url).origin)
        const saved = await PUT(edit, { params: Promise.resolve({ dealId: first.id }) })
        expect(saved.status).toBe(200)
        expect(await saved.json()).toStrictEqual({ changed: true, nextFollowUpOn: march })
        const edited = await audits()
        expect(edited).toMatchObject([{ id: expect.any(String), actor_id: userId, target_id: first.id, action: 'deal.follow_up.reschedule' }])

        await query(march)
        expect((await reads[1])?.status).toBe(200)
        expect(rendered()).toStrictEqual(newRows)
        await act(async () => {
          release()
          const late = transport.mock.results[0]
          if (late?.type !== 'return') throw new Error('Missing first transport promise')
          expect(await late.value).toBe(prior)
        })
        expect(rendered()).toStrictEqual(newRows)
        expect(field.value).toBe(march)
        expect(host.querySelector('[role=status]')?.textContent).toBe(zh.loaded)
        expect(transport).toHaveBeenCalledTimes(2)
        expect(await audits()).toStrictEqual(edited)
      } finally {
        release()
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
