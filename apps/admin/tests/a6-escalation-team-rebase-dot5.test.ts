// @vitest-environment node
// A6-05 / R-071: two mounted page bodies, sequential user actions. The second
// reader sees an already committed update. This is not a conditional-write test.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import en from '@/app/inquiries/escalation/en.json'
import zh from '@/app/inquiries/escalation/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { session, getDb, getLocale } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn(), getLocale: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale, getRequestConfig: (config: unknown) => config }))

const origin = 'https://merchant.example.test'
const endpoint = '/api/notifications/inquiry-escalation'
const initial = { remindMinutes: 5, escalateMinutes: 30 }
const first = { ...initial, remindMinutes: 12 }
const final = { ...first, escalateMinutes: 45 }

it('管理员先改未读提醒，店主旧表单发现变化只提示冲突，重新读取后再调整升级时限', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const tenantId = randomUUID()
  const owner = { tenantId, userId: randomUUID() }
  const admin = { tenantId, userId: randomUUID() }
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'timer-edit','Example','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'owner@example.test','Owner'),($2,'admin@example.test','Admin')", [
        owner.userId,
        admin.userId,
      ])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE'),($1,$3,'ADMIN','ACTIVE')", [
        tenantId,
        owner.userId,
        admin.userId,
      ])
    })
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const prefs = await tx.query<{ id: string }>(
          `SELECT id,updated_by,user_id,event_type,xmin::text AS stamp,
           inquiry_remind_minutes AS "remindMinutes", inquiry_escalate_minutes AS "escalateMinutes"
           FROM notification_pref WHERE tenant_id=$1`,
          [tenantId],
        )
        const audits = await tx.query(
          `SELECT id,actor_id,target_id FROM audit_log WHERE tenant_id=$1 AND actor_type='USER'
          AND target_type='notification_pref' AND action='notification.inquiry_escalation.update'`,
          [tenantId],
        )
        const sideEffects = await tx.query(
          `SELECT (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
          (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries,
          (SELECT count(*)::int FROM usage_charge WHERE tenant_id=$1) AS charges`,
          [tenantId],
        )
        return { prefs: prefs.rows, audits: audits.rows, effects: sideEffects.rows[0] }
      })
    const effects = { notices: 0, deliveries: 0, charges: 0 }
    const env = await setup({ happyDOM: { url: origin + '/inquiries/escalation' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: page } = await import('@/app/inquiries/escalation/page')
      const { GET, POST } = await import('@/app/api/notifications/inquiry-escalation/route')
      const responses: unknown[] = []
      const posts: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        if (req.url !== origin + endpoint || !['GET', 'POST'].includes(req.method)) throw new Error('Unexpected request')
        if (req.method === 'POST') {
          req.headers.set('origin', origin)
          posts.push(await req.clone().json())
        }
        const response = await (req.method === 'GET' ? GET(req) : POST(req))
        if (response.status !== 200 || response.headers.get('cache-control') !== 'private, no-store') throw new Error('Unexpected settings response')
        responses.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', transport)
      const roots: ReturnType<typeof createRoot>[] = []
      const waitFor = (n: number) => vi.waitFor(() => expect(responses).toHaveLength(n), { interval: 10, timeout: 5000 })
      // Each mounted form keeps its own base. Bind the synthetic member for the
      // entire action including any pre-read, POST and verification GET.
      async function open(member: typeof owner, locale: 'en' | 'zh-CN') {
        const t = locale === 'en' ? en : zh
        const bind = () => {
          session.mockResolvedValue(member)
          getLocale.mockResolvedValue(locale)
        }
        bind()
        const entry = await page()
        expect(entry.props.current).toBe('/inquiries/escalation')
        const host = document.createElement('div')
        const root = createRoot(host)
        roots.push(root)
        const offset = responses.length
        await act(async () => root.render(entry.props.children))
        await act(async () => {
          await waitFor(offset + 1)
        })
        expect(host.querySelector('h1')?.textContent).toBe(t.title)
        function view(pair: typeof initial, saved = false) {
          expect(host.querySelector('[role=alert],input')).toBeNull()
          expect(host.querySelector('[role=status]')?.textContent).toBe(saved ? t.saved : '')
          expect(Array.from(host.querySelectorAll('[data-slot=data-row]'), (el) => el.textContent)).toEqual([
            t.remindMinutes + pair.remindMinutes,
            t.escalateMinutes + pair.escalateMinutes,
          ])
        }
        async function click(label: string, expected: unknown[]) {
          bind()
          const start = responses.length
          const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)
          if (!button) throw new Error('Missing action: ' + label)
          expect(button.disabled).toBe(false)
          await act(async () => {
            button.click()
            await waitFor(start + expected.length)
          })
          expect(responses.slice(start)).toStrictEqual(expected)
        }
        async function edit(base: typeof initial, field: keyof typeof initial, value: number) {
          await click(t.edit, [])
          const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set
          for (const key of ['remindMinutes', 'escalateMinutes'] as const) {
            const input = host.querySelector<HTMLInputElement>('#' + key)
            if (!input || !setter) throw new Error('Missing timer ' + key)
            expect(input.value).toBe(String(base[key]))
            expect(host.querySelector('label[for=' + key + ']')?.textContent).toBe(t[key])
            if (field === key)
              await act(async () => {
                setter.call(input, String(value))
                input.dispatchEvent(new dom.Event('input', { bubbles: true }))
              })
          }
        }
        return { host, t, click, edit, view }
      }

      try {
        const a = await open(owner, 'zh-CN')
        const b = await open(admin, 'en')
        a.view(initial)
        b.view(initial)
        await a.edit(initial, 'escalateMinutes', 45)
        await b.edit(initial, 'remindMinutes', 12)
        expect(responses).toStrictEqual([initial, initial])
        expect(await snapshot()).toStrictEqual({ prefs: [], audits: [], effects })

        await b.click(b.t.save, [initial, { changed: true }, first])
        b.view(first, true)
        expect(posts).toStrictEqual([first])
        const one = await snapshot()
        expect(one.prefs).toMatchObject([{ id: expect.any(String), user_id: null, event_type: '*', updated_by: admin.userId, ...first }])
        const target = one.prefs[0]?.id
        expect(one.audits).toMatchObject([{ id: expect.any(String), actor_id: admin.userId, target_id: target }])
        expect(one.effects).toStrictEqual(effects)

        await a.click(a.t.save, [first])
        expect(a.host.querySelector('[role=alert]')?.textContent).toBe(a.t.conflict)
        expect(a.host.querySelector('[role=status]')?.textContent).toBe('')
        expect(a.host.querySelector('input,[data-slot=data-row]')).toBeNull()
        expect(posts).toStrictEqual([first])
        await a.click(a.t.reload, [first])
        a.view(first)
        expect(await snapshot()).toStrictEqual(one)

        await a.edit(first, 'escalateMinutes', 45)
        await a.click(a.t.save, [first, { changed: true }, final])
        a.view(final, true)
        const both = await snapshot()
        expect(both.prefs).toMatchObject([{ id: target, user_id: null, event_type: '*', updated_by: owner.userId, ...final }])
        expect(both.audits).toHaveLength(2)
        expect(both.audits).toEqual(expect.arrayContaining([one.audits[0], { id: expect.any(String), actor_id: owner.userId, target_id: target }]))
        expect(both.effects).toStrictEqual(effects)
        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        await b.click(b.t.refresh, [final])
        b.view(final)
        expect(posts).toStrictEqual([first, final])
        expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET', 'GET', 'POST', 'GET', 'GET', 'GET', 'GET', 'POST', 'GET', 'GET'])
        expect(await snapshot()).toStrictEqual(both)
      } finally {
        for (const root of roots) await act(async () => root.unmount())
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
