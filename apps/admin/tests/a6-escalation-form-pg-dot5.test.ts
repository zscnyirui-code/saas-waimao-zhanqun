// @vitest-environment node
// A6-05 / R-071: mount the real settings form but keep the route, body streams and DB in Node.
// Only the first POST receipt is lost, after its transaction has returned successfully.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import zh from '@/app/inquiries/escalation/zh-CN.json'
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
const endpoint = '/api/notifications/inquiry-escalation'
const defaults = { remindMinutes: 5, escalateMinutes: 30 }
const edit = { remindMinutes: 17, escalateMinutes: 49 }

it('recovers committed tenant timers by a manual read, without reporting success or replaying a lost save', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected the built-in DOM fixture')
  const nativeRequest = Request
  const tenantId = randomUUID()
  const userId = randomUUID()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'reminder-reload','Demo','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))

    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const prefs = await tx.query<{ id: string }>(
          `SELECT id,updated_by,user_id,event_type,xmin::text AS version,
                inquiry_remind_minutes AS "remindMinutes", inquiry_escalate_minutes AS "escalateMinutes"
           FROM notification_pref WHERE tenant_id=$1`,
          [tenantId],
        )
        const audits = await tx.query(
          `SELECT id,actor_type,actor_id,target_type,target_id FROM audit_log
          WHERE tenant_id=$1 AND action='notification.inquiry_escalation.update'`,
          [tenantId],
        )
        const effects = await tx.query(
          `SELECT (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
                (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries,
                (SELECT count(*)::int FROM usage_charge WHERE tenant_id=$1) AS charges,
                (SELECT count(*)::int FROM wallet_ledger WHERE tenant_id=$1) AS ledger`,
          [tenantId],
        )
        return { prefs: prefs.rows, audits: audits.rows, effects: effects.rows[0] }
      })

    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { Escalation } = await import('@/app/inquiries/escalation/escalation')
      const { GET, POST } = await import('@/app/api/notifications/inquiry-escalation/route')
      expect(Request).toBe(nativeRequest)
      const replies: { method: string; status: number; body: unknown }[] = []
      let lost = false
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        const { method } = req
        if (req.url !== origin + endpoint || (method !== 'GET' && method !== 'POST')) throw new Error('Unexpected request')
        if (method === 'POST') req.headers.set('origin', origin)
        const response = await (method === 'GET' ? GET(req) : POST(req))
        replies.push({ method, status: response.status, body: await response.clone().json() })
        if (method === 'POST' && response.ok && !lost) {
          lost = true
          throw new TypeError('Local transport discarded the committed receipt')
        }
        return response
      })
      vi.stubGlobal('fetch', transport)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const rows = () => Array.from(host.querySelectorAll('[data-slot=data-row]'), (row) => row.textContent)
      const waitForReplies = (count: number) => vi.waitFor(() => expect(replies).toHaveLength(count), { timeout: 5000, interval: 10 })
      const click = async (label: string, count: number) => {
        const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)
        if (!button) throw new Error('Missing action: ' + label)
        expect(button.disabled).toBe(false)
        await act(async () => {
          button.click()
          await waitForReplies(count)
        })
      }
      try {
        await act(async () => root.render(createElement(Escalation, { t: zh })))
        await act(async () => {
          await waitForReplies(1)
        })
        expect(rows()).toStrictEqual([zh.remindMinutes + '5', zh.escalateMinutes + '30'])
        const effects = { notices: 0, deliveries: 0, charges: 0, ledger: 0 }
        expect(await snapshot()).toStrictEqual({ prefs: [], audits: [], effects })
        await click(zh.edit, 1)
        const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set
        for (const key of ['remindMinutes', 'escalateMinutes'] as const) {
          const input = host.querySelector<HTMLInputElement>('#' + key)
          if (!input || !setter) throw new Error('Missing field: ' + key)
          expect(input.value).toBe(String(defaults[key]))
          await act(async () => {
            setter.call(input, String(edit[key]))
            input.dispatchEvent(new dom.Event('input', { bubbles: true }))
          })
        }
        await click(zh.save, 3)
        const initial = { method: 'GET', status: 200, body: defaults }
        expect(replies).toStrictEqual([initial, initial, { method: 'POST', status: 200, body: { changed: true } }])
        expect(lost).toBe(true)
        expect(transport).toHaveBeenCalledTimes(3)
        expect(host.querySelector('[role=alert]')?.textContent).toBe(zh.unknown)
        expect(host.querySelector('[role=status]')?.textContent).toBe('')
        expect(rows()).toStrictEqual([])
        const saved = await snapshot()
        expect(saved.prefs).toMatchObject([
          { id: expect.any(String), version: expect.any(String), user_id: null, event_type: '*', updated_by: userId, ...edit },
        ])
        expect(saved.audits).toMatchObject([
          { id: expect.any(String), actor_type: 'USER', actor_id: userId, target_type: 'notification_pref', target_id: saved.prefs[0]?.id },
        ])
        expect(saved.effects).toStrictEqual(effects)

        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        await click(zh.reload, 4)
        expect(replies[3]).toStrictEqual({ method: 'GET', status: 200, body: edit })
        expect(rows()).toStrictEqual([zh.remindMinutes + '17', zh.escalateMinutes + '49'])
        expect(host.querySelector('[role=alert]')).toBeNull()
        expect(host.querySelector('[role=status]')?.textContent).toBe('')
        expect(transport.mock.calls).toMatchObject(
          ['GET', 'GET', 'POST', 'GET'].map((method) => [endpoint, { method, mode: 'same-origin', cache: 'no-store' }]),
        )
        expect(await snapshot()).toStrictEqual(saved)
      } finally {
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
