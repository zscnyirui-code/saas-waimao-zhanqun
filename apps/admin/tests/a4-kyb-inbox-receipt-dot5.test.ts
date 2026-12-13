// @vitest-environment node
// A4-12 × A6-01/03/07. The typed inbox row is a deliberate fixture handoff, not
// evidence of an automatic dispatcher, reason display, or an HTTP read-receipt button.
import { randomUUID } from 'node:crypto'
import { EVENTS } from '@platform/core'
import { createTestDb } from '@platform/db/testing'
import { createNotificationReadState } from '@platform/db-repositories/notification-read-state'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextRequest } from 'next/server'
import { createTranslator } from 'next-intl'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { setLocale } from '../src/app/actions'
import { GET as changelog } from '../src/app/api/changelog/route'
import { GET as progress } from '../src/app/api/merchant/kyb/status/route'
import { GET as inbox } from '../src/app/api/notifications/route'
import requestConfig, { LOCALE_COOKIE } from '../src/i18n/request'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { requireSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, { value: string }>(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => jar.get(key), set: (key: string, value: string) => jar.set(key, { value }) }),
  headers: async () => new Headers({ 'accept-language': 'zh-CN' }),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
async function readLocale() {
  const config = await requestConfig({ requestLocale: Promise.resolve(undefined) })
  if (config.locale === 'zh-CN' || config.locale === 'en') return config.locale
  throw new Error('Missing supported locale')
}
vi.mock('next-intl/server', () => ({
  getRequestConfig: (callback: unknown) => callback,
  getLocale: readLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = await readLocale()
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))
const origin = 'https://merchant.example.test'
const kind = 'kyb.decided'

async function status(expected: 'IN_REVIEW' | 'NEEDS_INFO') {
  const response = await progress(new Request(origin + '/api/merchant/kyb/status'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toStrictEqual({ case: { status: expected, reviewRound: 2, appealUsed: false, nextReviewAt: null } })
}

it('补件结果在两种语言下指向同一站内回执，查看与确认已读均不改变案件进度', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    const challenge = await startEmailLogin('owner-kyb@example.test')
    const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
    if (!signed) throw new Error('Missing local owner session')
    jar.set(SESSION_COOKIE, { value: signed.token })
    const owner = await requireSession()
    const { tenantId, userId } = owner
    const staffId = randomUUID()
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    // Only inert placeholders for mandatory columns; no identities, files or screening.
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'kyb-inbox','Fixture','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Fixture owner'),($3,'reviewer-kyb@example.test','Fixture reviewer')", [
        userId,
        signed.email,
        staffId,
      ])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES($1,'REVIEWER')", [staffId])
      await tx.query(
        `INSERT INTO kyb_case(tenant_id,status,review_round,registration_country,registration_no,legal_name,legal_representative,registered_address,submitted_at)
        VALUES($1,'IN_REVIEW',2,'MY','-','-','-','-',now())`,
        [tenantId],
      )
    })
    await status('IN_REVIEW')
    const ops = createEntryDb(fixture.appDriver, 'ops')
    const decision = await ops.asPlatform({ staffId, tenantId, reason: 'Synthetic supplement request' }, async (tx) => {
      const result = await tx.query<{ id: string; status: string; decided_at: Date }>(
        `UPDATE kyb_case SET status='NEEDS_INFO',decided_by=$2,decision_reason='Fixture supplement only'
        WHERE tenant_id=$1 AND status='IN_REVIEW' RETURNING id,status,decided_at`,
        [tenantId, staffId],
      )
      return result.rows[0]
    })
    if (!decision) throw new Error('Missing review transition')
    await status('NEEDS_INFO')

    // Explicit synthetic dispatcher boundary. Validate the decision against the core event catalog.
    const payload = EVENTS[kind].payload.parse({ case_id: decision.id, result: decision.status })
    expect(EVENTS[kind].notify).toBe(true)
    expect(payload.result).toBe('NEEDS_INFO')
    const createdAt = decision.decided_at.toISOString()
    const noticeId = randomUUID()
    await fixture.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      await tx.query(
        `INSERT INTO notification(id,tenant_id,user_id,channel,event_type,template_key,payload,dedupe_key,status,created_at)
        VALUES($1,$2,$3,'IN_APP',$4,$4,$5::jsonb,$6,'DELIVERED',$7)`,
        [noticeId, tenantId, userId, kind, JSON.stringify(payload), 'fixture:' + decision.id, createdAt],
      )
    })
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const cases = await tx.query('SELECT id,xmin::text AS version FROM kyb_case WHERE tenant_id=$1', [tenantId])
        const notices = await tx.query('SELECT id,read_at,xmin::text AS version FROM notification WHERE tenant_id=$1', [tenantId])
        const deliveries = await tx.query('SELECT id FROM notification_delivery WHERE tenant_id=$1', [tenantId])
        return { cases: cases.rows, notices: notices.rows, deliveries: deliveries.rows }
      })
    const before = await snapshot()
    expect(before.notices).toMatchObject([{ id: noticeId, read_at: null }])
    expect(before.cases).toMatchObject([{ id: decision.id }])
    expect(before.deliveries).toStrictEqual([])
    const env = await setup({ happyDOM: { url: origin + '/settings' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: SettingsPage } = await import('@/app/settings/page')
      const replies: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new NextRequest(new Request(input instanceof Request ? input : new URL(String(input), origin), init))
        if (req.method !== 'GET' || req.nextUrl.origin !== origin || req.nextUrl.search) throw new Error('Unexpected settings request')
        const path = req.nextUrl.pathname
        if (path !== '/api/changelog' && path !== '/api/notifications') throw new Error('Unexpected settings route')
        req.cookies.set(LOCALE_COOKIE, await readLocale())
        const response = await (path === '/api/changelog' ? changelog(req) : inbox())
        if (response.status !== 200 || response.headers.get('cache-control') !== 'private, no-store') throw new Error('Unexpected local response')
        replies.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', transport)
      async function reopen(locale: EnabledAdminLocale, readAt: string | null) {
        const form = new FormData()
        form.set('locale', locale)
        await setLocale(form)
        expect(jar.get(LOCALE_COOKIE)?.value).toBe(locale)
        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        const page = await SettingsPage()
        expect(page.props.current).toBe('/settings')
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const offset = replies.length
        const wait = (n: number) => vi.waitFor(() => expect(replies).toHaveLength(offset + n), { timeout: 5000, interval: 10 })
        try {
          await act(async () => root.render(page.props.children))
          await act(async () => {
            await wait(1)
          })
          expect(replies[offset]).toMatchObject({ locale })
          const button = host.querySelector<HTMLButtonElement>('button[aria-controls=settings-inbox]')
          if (!button) throw new Error('Inbox missing from settings')
          expect(button.getAttribute('aria-expanded')).toBe('false')
          await act(async () => {
            button.click()
            await wait(2)
          })
          expect(button.getAttribute('aria-expanded')).toBe('true')
          expect(replies[offset + 1]).toStrictEqual({ items: [{ id: noticeId, eventType: kind, createdAt, readAt }] })
          const rows = host.querySelectorAll('#settings-inbox li')
          expect(rows).toHaveLength(1)
          expect(rows[0]?.querySelector('time')?.dateTime).toBe(createdAt)
          const stamp = createdAt.slice(0, 19).replace('T', ' ') + ' UTC'
          const title = locale === 'en' ? 'Business verification result' : '企业验证结果'
          const label = locale === 'en' ? (readAt ? 'Read' : 'Unread') : readAt ? '已读' : '未读'
          expect(rows[0]?.textContent).toBe(title + stamp + label)
        } finally {
          await act(async () => root.unmount())
          host.remove()
        }
      }

      await reopen('zh-CN', null)
      await reopen('en', null)
      expect(await hasUnreadInAppNotification(db, owner)).toBe(true)
      expect(await snapshot()).toStrictEqual(before)
      await status('NEEDS_INFO')

      // Explicit owner receipt via repository. Opening the list above is read-only.
      const receipt = await createNotificationReadState(db).markReadForMember({ ...owner, notificationId: noticeId })
      if (!receipt) throw new Error('Missing first read')
      expect(receipt.id).toBe(noticeId)
      const after = await snapshot()
      expect(after.cases).toStrictEqual(before.cases)
      expect(after.notices).toMatchObject([{ id: noticeId, read_at: new Date(receipt.readAt) }])
      expect(after.deliveries).toStrictEqual([])
      await reopen('en', receipt.readAt)
      await reopen('zh-CN', receipt.readAt)
      expect(await hasUnreadInAppNotification(db, owner)).toBe(false)
      await status('NEEDS_INFO')
      expect(await snapshot()).toStrictEqual(after)
      expect(transport).toHaveBeenCalledTimes(8)
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    const token = jar.get(SESSION_COOKIE)?.value
    if (token) await endSession(token)
    jar.clear()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
