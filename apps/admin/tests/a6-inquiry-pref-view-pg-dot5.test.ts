// @vitest-environment node
// A6-04: mount the workbench returned by /settings, preserving Node's Request body streams.
// Seed the two digest choices; only the existing personal quiet-hours handler writes.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextRequest } from 'next/server'
import { createTranslator } from 'next-intl'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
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
vi.mock('next-intl/server', () => ({
  getRequestConfig: (callback: unknown) => callback,
  getLocale: async () => 'zh-CN',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['zh-CN']) => createTranslator({ locale: 'zh-CN', messages: MESSAGES['zh-CN'], namespace }),
}))

const origin = 'https://merchant.example.test'
const log = '/api/changelog'
const received = '/api/notifications/preferences/effective?eventType=inquiry.received'
const unattended = '/api/notifications/preferences/effective?eventType=inquiry.unattended'

it('reads per-event digests on demand and restores the inherited minutes after clearing an overnight override', async () => {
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
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'pref-read','Example','示例','AU','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name,time_zone) VALUES($1,'reader@example.test','Reader','Australia/Eucla')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'VIEWER','ACTIVE')", [tenantId, userId])
      await tx.query(
        `INSERT INTO notification_pref(tenant_id,user_id,event_type,digest,quiet_start_minute,quiet_end_minute)
         VALUES ($1,NULL,'*',true,727,823), ($1,$2,'inquiry.received',false,NULL,NULL)`,
        [tenantId, userId],
      )
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))

    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const prefs = await tx.query<{ id: string; user_id: string | null; event_type: string }>(
          `SELECT id,user_id,event_type,digest,quiet_start_minute,quiet_end_minute,xmin::text AS version
         FROM notification_pref WHERE tenant_id=$1 ORDER BY user_id NULLS FIRST,event_type`,
          [tenantId],
        )
        const audits = await tx.query('SELECT id,actor_id,action,target_id FROM audit_log WHERE tenant_id=$1 ORDER BY id', [tenantId])
        const notices = await tx.query('SELECT id FROM notification WHERE tenant_id=$1', [tenantId])
        return { prefs: prefs.rows, audits: audits.rows, notices: notices.rows }
      })

    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: SettingsPage } = await import('@/app/settings/page')
      const { GET: changelog } = await import('@/app/api/changelog/route')
      const { GET: preference } = await import('@/app/api/notifications/preferences/effective/route')
      const { POST: saveQuiet } = await import('@/app/api/notifications/quiet-hours/route')
      expect(Request).toBe(nativeRequest)
      const replies: string[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new NextRequest(new Request(input instanceof Request ? input : new URL(String(input), origin), init))
        const endpoint = request.nextUrl.pathname + request.nextUrl.search
        if (request.nextUrl.origin !== origin || request.method !== 'GET' || ![log, received, unattended].includes(endpoint))
          throw new Error('Unexpected settings request')
        request.headers.set('accept-language', 'zh-CN')
        const response = await (endpoint === log ? changelog(request) : preference(request))
        if (response.status !== 200 || response.headers.get('cache-control') !== 'private, no-store')
          throw new Error('Unexpected settings response: ' + response.status)
        replies.push(endpoint)
        return response
      })
      vi.stubGlobal('fetch', transport)

      // No save button is claimed: these are explicit calls to the existing member POST.
      async function setQuiet(startHour: number | null, endHour: number | null) {
        const body = { startHour, endHour }
        const result = await saveQuiet(
          new Request(origin + '/api/notifications/quiet-hours', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )
        expect(result.status).toBe(200)
        expect(await result.json()).toStrictEqual(body)
      }

      async function reopen(expectedQuiet: string) {
        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        const before = await snapshot()
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const offset = replies.length
        const waitForCount = (n: number) => vi.waitFor(() => expect(replies.length).toBe(offset + n), { timeout: 5000, interval: 10 })
        try {
          const page = await SettingsPage()
          expect(page.props.current).toBe('/settings')
          // Render the complete settings subtree, not a test copy of its preference panel.
          await act(async () => root.render(page.props.children))
          await act(async () => {
            await waitForCount(1)
          })
          const toggle = host.querySelector<HTMLButtonElement>('button[aria-controls=inquiry-prefs]')
          const panel = host.querySelector<HTMLElement>('#inquiry-prefs')
          if (!toggle || !panel) throw new Error('Missing inquiry preferences on the settings page')
          expect(toggle.getAttribute('aria-expanded')).toBe('false')
          await act(async () => toggle.click())
          expect(panel.hidden).toBe(false)
          expect(panel.querySelector('dl')).toBeNull()
          expect(replies.slice(offset)).toStrictEqual([log])
          async function select(label: string, digest: string, n: number) {
            const button = Array.from(panel?.querySelectorAll('button') ?? []).find((x) => x.textContent === label)
            if (!button) throw new Error('Missing inquiry event: ' + label)
            await act(async () => {
              button.click()
              await waitForCount(n)
            })
            expect(button.getAttribute('aria-pressed')).toBe('true')
            expect(panel?.querySelector('[role=status]')?.textContent).toBe(label)
            expect(
              Array.from(panel?.querySelectorAll('dl > div') ?? [], (row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]),
            ).toStrictEqual([
              ['每日摘要', digest],
              ['免打扰时段', expectedQuiet],
              ['时区', 'Australia/Eucla'],
            ])
          }
          await select('新询盘', '已关闭', 2)
          await select('询盘超时未处理', '已开启', 3)
          expect(replies.slice(offset)).toStrictEqual([log, received, unattended])
        } finally {
          await act(async () => root.unmount())
          host.remove()
        }
        expect(await snapshot()).toStrictEqual(before)
      }

      const original = await snapshot()
      expect(original.audits).toStrictEqual([])
      expect(original.notices).toStrictEqual([])
      await reopen('12:07 – 13:43')
      await setQuiet(22, 6)
      const stored = await snapshot()
      const override = stored.prefs.find((p) => p.user_id === userId && p.event_type === '*')
      expect(override).toMatchObject({ id: expect.any(String), quiet_start_minute: 1320, quiet_end_minute: 360, digest: null })
      expect(stored.prefs.filter((p) => p !== override)).toStrictEqual(original.prefs)
      expect(stored.audits).toMatchObject([{ actor_id: userId, target_id: override?.id, action: 'notification.quiet_hours_updated' }])
      await reopen('22:00 – 06:00 （跨夜）')
      await setQuiet(null, null)
      await reopen('12:07 – 13:43')
      const restored = await snapshot()
      expect(restored.prefs).toStrictEqual(original.prefs)
      expect(restored.notices).toStrictEqual([])
      expect(restored.audits).toHaveLength(2)
      for (const audit of restored.audits)
        expect(audit).toMatchObject({ actor_id: userId, target_id: override?.id, action: 'notification.quiet_hours_updated' })
      expect(transport).toHaveBeenCalledTimes(9)
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
