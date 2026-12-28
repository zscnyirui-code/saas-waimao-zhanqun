// @vitest-environment happy-dom
// Page item #50 /marketing/kill-switch: the rendered page talks to the real route handlers on migrated tables
// through the restricted `admin` database entry. Nothing between the click and the stored switch is faked.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as 'en' | 'zh-CN',
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))

import * as pauseRoute from '@/app/api/automation/pause/route'
import * as resumeRoute from '@/app/api/automation/resume/route'
import * as statusRoute from '@/app/api/automation/status/route'
import KillSwitchPage from '@/app/marketing/kill-switch/page'

const ORIGIN = 'https://admin.neutral-host.test'
const ROUTES: Record<string, object> = {
  '/api/automation/pause': pauseRoute,
  '/api/automation/resume': resumeRoute,
  '/api/automation/status': statusRoute,
}
const SOCIAL_POSTS = 'social.post'
const COMMENT_REPLIES = 'social.reply_comment'

type SwitchRow = { id: string; scope: string; paused_by_type: string; paused_by: string | null; resumed: boolean; resumed_by: string | null }

describe('#50 marketing kill switch', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let auditSeen: string[] = []
  const people: Record<string, Person> = {}

  const person = (who: string): Person => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }

  // Same dispatch as Next: a method the route does not export answers 405.
  const send = async (path: string, init: { method?: string; body?: string } = {}): Promise<Response> => {
    const route = ROUTES[path]
    if (!route) return new Response(null, { status: 404 })
    const method = init.method ?? 'GET'
    const handler = (route as Record<string, unknown>)[method]
    if (typeof handler !== 'function') return new Response(null, { status: 405 })
    const request = new Request(ORIGIN + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: init.body }),
    })
    // The browser adds Origin itself; the DOM Request constructor drops it when a script passes it.
    request.headers.set('origin', ORIGIN)
    return (handler as (req: Request) => Promise<Response>)(request)
  }
  const call = (who: string, method: string, path: string, body?: unknown) => {
    ctx.session = person(who)
    return send(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  }

  const asPlatform = <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(sql, params)).rows
    })
  const switches = (who: string) =>
    asPlatform<SwitchRow>(
      `SELECT id, scope, paused_by_type, paused_by, resumed_at IS NOT NULL AS resumed, resumed_by
       FROM automation_switch WHERE tenant_id = $1 ORDER BY paused_at, id`,
      [person(who).tenantId],
    )
  const audits = async (who: string) =>
    (
      await asPlatform<{ action: string }>(
        "SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'automation.%' AND id::text <> ALL($2) ORDER BY action",
        [person(who).tenantId, auditSeen],
      )
    ).map((r) => r.action)
  // What the automations themselves ask before they act.
  const stoppedBy = async (who: string, action: string) =>
    (await asPlatform<{ by: string | null }>('SELECT app_automation_paused_by($1, $2) AS by', [person(who).tenantId, action]))[0]?.by ?? null

  const settle = async (ready: () => boolean) => {
    for (let i = 0; i < 200; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      if (ready()) return
    }
    throw new Error(`page did not settle: ${host.textContent}`)
  }
  const closePage = async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  }
  /** Opens the page from scratch, as a browser reload does, and waits for the stored status. */
  const open = async (who: string, locale: 'en' | 'zh-CN' = 'en') => {
    await closePage()
    ctx.session = person(who)
    ctx.locale = locale
    const tree = await KillSwitchPage()
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, tree)))
    await settle(() => host.querySelector<HTMLButtonElement>('[data-action="refresh-kill-switch-status"]')?.disabled === false)
  }
  const has = (selector: string) => host.querySelector(selector) !== null
  const text = (selector: string) => host.querySelector(selector)?.textContent ?? ''
  const click = async (selector: string) => {
    const el = host.querySelector<HTMLElement>(selector)
    if (!el) throw new Error(`missing on page: ${selector}`)
    await act(async () => el.click())
  }
  const status = () => host.querySelector('[data-automation-status]')?.getAttribute('data-automation-status')
  const metric = (name: string) => Number.parseInt(text(`[data-impact-metric="${name}"] dd`), 10)

  const pauseOnPage = async (scope: 'social_dispatch' | 'all_automation') => {
    await click(`[data-scope-option="${scope}"] input`)
    await click('[data-action="open-pause-dialog"]')
    await click('[data-action="confirm-pause"]')
    await settle(() => has('[data-pause-receipt]') || has('[data-pause-failure-alert]') || has('[data-kill-switch-readonly-notice]'))
  }
  const resumeOnPage = async () => {
    await click('[data-action="open-resume-from-banner"]')
    await click('[data-action="confirm-resume"]')
    await settle(() => has('[data-resume-receipt]') || has('[data-resume-failure-alert]') || has('[data-kill-switch-readonly-notice]'))
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
      send(input, { ...(init?.method ? { method: init.method } : {}), ...(typeof init?.body === 'string' ? { body: init.body } : {}) }),
    )
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'EDITOR', 'SALES', 'VIEWER']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${role.toLowerCase()}@${slug}.test`, `${role} ${slug}`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
    // Stored posts: acme has two scheduled and one only planned, the other workspace has one scheduled.
    // Fixture shortcut: the publishing gates that lead to SCHEDULED are not the subject here.
    await tdb.admin.transaction(async (tx) => {
      for (const table of ['autopilot_grant', 'social_post']) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const [slug, states] of [
        ['acme', ['SCHEDULED', 'SCHEDULED', 'PLANNED']],
        ['other', ['SCHEDULED']],
      ] as const) {
        const { tenantId, userId } = person(`${slug}:OWNER`)
        const connection = await one("INSERT INTO social_connection (tenant_id, provider) VALUES ($1, 'DIRECT')", [tenantId])
        const account = await one(
          "INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id) VALUES ($1, $2, 'DIRECT', 'FACEBOOK', $3)",
          [tenantId, connection, `fb-${slug}`],
        )
        const plan = await one("INSERT INTO content_plan (tenant_id, week_start) VALUES ($1, '2026-01-05')", [tenantId])
        const grant = await one(
          "INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by) VALUES ($1, 'social.post', 'FACEBOOK', now() + interval '30 days', $2)",
          [tenantId, userId],
        )
        for (const state of states) {
          await tx.query(
            `INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, caption, publish_at, status, autopilot_grant_id, generation_model, prompt_version)
             VALUES ($1, $2, $3, 'FACEBOOK', 'TEXT_ONLY', 'en', 'LED panel', now() + interval '3 days', $4, $5, 'fixture-model', 'fixture@1')`,
            [tenantId, plan, account, state, grant],
          )
        }
      }
      await tx.query('RESET ROLE')
      for (const table of ['autopilot_grant', 'social_post']) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })
  }, 120_000)

  beforeEach(async () => {
    await asPlatform('DELETE FROM automation_switch')
    // audit_log is append-only, so each case looks only at what it added itself.
    auditSeen = (await asPlatform<{ id: string }>('SELECT id FROM audit_log')).map((r) => r.id)
  })

  afterEach(closePage)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('pausing everything is stored, stops both automations, and is still shown after a reload and to a colleague', async () => {
    await open('acme:OWNER')
    expect(status()).toBe('running')
    await pauseOnPage('all_automation')
    expect(has('[data-pause-failure-alert]')).toBe(false)
    expect(status()).toBe('paused')

    const owner = person('acme:OWNER')
    const stored = await switches('acme:OWNER')
    expect(stored).toEqual([{ id: expect.any(String), scope: 'ALL', paused_by_type: 'TENANT', paused_by: owner.userId, resumed: false, resumed_by: null }])
    expect(await audits('acme:OWNER')).toEqual(['automation.paused'])
    expect(await stoppedBy('acme:OWNER', SOCIAL_POSTS)).toBe('TENANT')
    expect(await stoppedBy('acme:OWNER', COMMENT_REPLIES)).toBe('TENANT')

    const id = (stored[0]?.id ?? '').replaceAll('-', '').toUpperCase()
    const receipt = `RCP-${id.slice(0, 4)}${id.slice(-4)}`
    expect(text('[data-pause-receipt]')).toContain(receipt)
    await open('acme:OWNER')
    expect(status()).toBe('paused')
    expect(host.querySelector('[data-kill-switch-banner]')?.getAttribute('data-paused-scope')).toBe('all_automation')
    expect(text('[data-pause-receipt]')).toContain(receipt)
    await open('acme:VIEWER')
    expect(status()).toBe('paused')
  })

  it('a pause made in the automation centre is shown here and can be lifted here', async () => {
    expect((await call('acme:OWNER', 'PUT', '/api/automation/pause', { paused: true, scope: 'all_automation' })).status).toBe(200)
    await open('acme:OWNER')
    expect(status()).toBe('paused')
    await resumeOnPage()
    expect(has('[data-resume-failure-alert]')).toBe(false)
    expect(status()).toBe('running')

    const owner = person('acme:OWNER')
    expect(await switches('acme:OWNER')).toMatchObject([{ scope: 'ALL', resumed: true, resumed_by: owner.userId }])
    expect(await audits('acme:OWNER')).toEqual(['automation.paused', 'automation.resumed'])
    expect(await stoppedBy('acme:OWNER', SOCIAL_POSTS)).toBeNull()
    expect(await (await call('acme:OWNER', 'GET', '/api/automation/pause')).json()).toMatchObject({ paused: false })
    await open('acme:OWNER')
    expect(status()).toBe('running')
  })

  it('the social scope stops scheduled posts only, and resumes', async () => {
    await open('acme:OWNER')
    await pauseOnPage('social_dispatch')
    expect(status()).toBe('paused')
    expect(await switches('acme:OWNER')).toMatchObject([{ scope: 'social.post', resumed: false }])
    expect(await stoppedBy('acme:OWNER', SOCIAL_POSTS)).toBe('TENANT')
    expect(await stoppedBy('acme:OWNER', COMMENT_REPLIES)).toBeNull()
    await open('acme:OWNER')
    expect(host.querySelector('[data-kill-switch-banner]')?.getAttribute('data-paused-scope')).toBe('social_dispatch')
    await resumeOnPage()
    expect(status()).toBe('running')
    expect(await stoppedBy('acme:OWNER', SOCIAL_POSTS)).toBeNull()
  })

  it('a repeated pause or resume request takes effect once', async () => {
    const pause = { scope: 'all_automation', idempotencyKey: 'ks-pause-1' }
    const resume = { scope: 'all_automation', idempotencyKey: 'ks-resume-1' }
    const first = await call('acme:OWNER', 'POST', '/api/automation/pause', pause)
    expect(first.status).toBe(200)
    const { receiptId } = (await first.json()) as { receiptId: string }
    const again = await call('acme:OWNER', 'POST', '/api/automation/pause', pause)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ paused: true, activeScope: 'all_automation', receiptId })
    for (let i = 0; i < 2; i += 1) {
      const res = await call('acme:OWNER', 'POST', '/api/automation/resume', resume)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ paused: false })
    }
    expect(await switches('acme:OWNER')).toMatchObject([{ id: receiptId, resumed: true }])
    expect(await audits('acme:OWNER')).toEqual(['automation.paused', 'automation.resumed'])
  })

  it('counts only the scheduled posts that are really stored', async () => {
    await open('acme:OWNER')
    await click('[data-scope-option="all_automation"] input')
    expect({ social: metric('social'), followUp: metric('follow-up'), weekly: metric('weekly-report'), total: metric('total') }).toEqual({
      social: 2,
      followUp: 0,
      weekly: 0,
      total: 2,
    })
    await pauseOnPage('all_automation')
    expect(text('[data-pause-receipt]')).toMatch(/Total Frozen Schedules\s*2\b/)
  })

  it.each([
    ['EDITOR', 'Content Editor'],
    ['SALES', 'Sales Specialist'],
    ['VIEWER', 'Read-only Viewer'],
  ])('%s sees their own role and the pause, but cannot pause or resume', async (role, label) => {
    const who = `acme:${role}`
    await open(who)
    expect(host.textContent).toContain(`(${label})`)
    expect(has('[data-kill-switch-readonly-notice]')).toBe(true)
    expect(has('[data-action="open-pause-dialog"]')).toBe(false)
    expect((await call(who, 'POST', '/api/automation/pause', { scope: 'all_automation', idempotencyKey: 'k1' })).status).toBe(403)
    expect(await switches(who)).toEqual([])

    expect((await call('acme:OWNER', 'PUT', '/api/automation/pause', { paused: true, scope: 'all_automation' })).status).toBe(200)
    await open(who)
    expect(status()).toBe('paused')
    expect(has('[data-action="open-resume-from-banner"]')).toBe(false)
    expect((await call(who, 'POST', '/api/automation/resume', { scope: 'all_automation', idempotencyKey: 'k2' })).status).toBe(403)
    expect(await switches(who)).toMatchObject([{ scope: 'ALL', resumed: false }])
  })

  it('one workspace neither sees nor lifts the pause of another', async () => {
    expect((await call('acme:OWNER', 'PUT', '/api/automation/pause', { paused: true, scope: 'all_automation' })).status).toBe(200)
    await open('other:OWNER')
    expect(status()).toBe('running')
    expect(metric('social')).toBe(1)
    const res = await call('other:OWNER', 'POST', '/api/automation/resume', { scope: 'all_automation', idempotencyKey: 'k3' })
    expect(await res.json()).toMatchObject({ paused: false })
    expect(await switches('acme:OWNER')).toMatchObject([{ scope: 'ALL', resumed: false }])
    await open('acme:OWNER')
    expect(status()).toBe('paused')
  })

  it('a pause set by the platform is shown and is not reported as resumed', async () => {
    await asPlatform("INSERT INTO automation_switch (tenant_id, scope, paused_by_type, reason) VALUES ($1, 'ALL', 'PLATFORM', 'Account review in progress')", [
      person('acme:OWNER').tenantId,
    ])
    await open('acme:OWNER')
    expect(status()).toBe('paused')
    await resumeOnPage()
    expect(text('[data-resume-failure-alert]')).toContain('Account review in progress')
    expect(status()).toBe('paused')
    expect((await call('acme:OWNER', 'POST', '/api/automation/resume', { scope: 'all_automation', idempotencyKey: 'k4' })).status).toBe(409)
    expect(await switches('acme:OWNER')).toMatchObject([{ paused_by_type: 'PLATFORM', resumed: false }])
  })

  it.each([
    ['en', /scheduled social posts/i, /comment repl/i, /follow-up|weekly report/i, /Preserved/],
    ['zh-CN', /社媒.*(?:排期|定时)|(?:排期|定时).*社媒/, /评论.*回复|回复.*评论/, /跟进|周报/, /保留项/],
  ] as const)('the "pause everything" choice names what really stops (%s)', async (locale, posts, replies, notStopped, keptMarker) => {
    await open('acme:OWNER', locale)
    const [stops = ''] = text('[data-scope-option="all_automation"]').split(keptMarker)
    expect(stops).toMatch(posts)
    expect(stops).toMatch(replies)
    expect(stops).not.toMatch(notStopped)
    const [socialStops = ''] = text('[data-scope-option="social_dispatch"]').split(keptMarker)
    expect(socialStops).toMatch(posts)
  })
})
