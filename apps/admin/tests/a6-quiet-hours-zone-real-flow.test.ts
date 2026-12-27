// @vitest-environment node
// A6-04 "send by the user's own time zone": the zone the quiet-hours form shows when the member saves is the zone the alerts
// are held in. Real form, real route handlers and migrations; only the session is stood in for.
import { act, createElement } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import copy from '@/app/settings/notify-preferences/messages.en.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a6000000-1249-4000-8000-${String(n).padStart(12, '0')}`
const NEW_YORK = 'America/New_York'
const [A, B, MEMBER, COLLEAGUE, OTHER, EDITS] = [1, 2, 11, 12, 13, 14].map(uid) as [string, string, string, string, string, string]

describe('quiet hours are kept in the time zone the form shows', () => {
  let tdb: TestDb
  let env: { getVmContext: () => unknown; teardown: () => unknown }
  let dom: Window & typeof globalThis
  let host: HTMLElement
  let unmount: () => Promise<void> = async () => {}
  let failZoneSave = false
  let failLoad = false
  let loadGate: Promise<void> | null = null
  let sentZones: unknown[] = []
  let nextUser = 100

  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const zoneOf = async (userId: string) => (await sql<{ time_zone: string | null }>('SELECT time_zone FROM user_account WHERE id = $1', [userId]))[0]!.time_zone
  const windowOf = (userId: string) =>
    sql<{ quiet_start_minute: number; quiet_end_minute: number }>(
      `SELECT quiet_start_minute, quiet_end_minute FROM notification_pref WHERE user_id = $1 AND event_type = '*'`,
      [userId],
    )
  const el = <E extends Element>(selector: string) => {
    const found = host.querySelector<E>(selector)
    if (!found) throw new Error(`missing ${selector}`)
    return found
  }
  const until = (check: () => void) => act(async () => void (await vi.waitFor(check, { timeout: 5000, interval: 10 })))
  const mount = async (userId: string) => {
    await unmount()
    ctx.session = { tenantId: A, userId }
    const { createRoot } = await import('react-dom/client')
    const { NotifyPrefsWorkbench } = await import('@/app/settings/notify-preferences/notify-prefs-workbench')
    host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    unmount = async () => {
      await act(async () => root.unmount())
      host.remove()
      unmount = async () => {}
    }
    await act(async () => root.render(createElement(NotifyPrefsWorkbench, { locale: 'en', pushChannelConnected: false })))
  }
  // Waits in short steps: React shows an update only once the surrounding act() has ended.
  const settled = async () => {
    for (let i = 0; i < 500 && host.querySelector('[data-state="matrix-loading"]'); i++)
      await act(async () => void (await new Promise((done) => setTimeout(done, 10))))
    expect(host.querySelector('[data-state="matrix-loading"]')).toBeNull()
  }
  const open = async (userId: string) => {
    await mount(userId)
    await settled()
    expect(host.querySelector('[data-state="matrix-load-error"]')).toBeNull()
  }
  /** Opens the page with the preferences still on their way; the returned function lets them arrive. */
  const openWhileLoading = async (userId: string) => {
    let release = () => {}
    loadGate = new Promise<void>((resolve) => {
      release = resolve
    })
    await mount(userId)
    expect(host.querySelector('[data-state="matrix-loading"]')).not.toBeNull()
    return async () => {
      release()
      loadGate = null
      await settled()
      expect(host.querySelector('[data-state="matrix-load-error"]')).toBeNull()
    }
  }
  const openWithFailedLoad = async (userId: string) => {
    failLoad = true
    await mount(userId)
    await settled()
    expect(host.querySelector('[data-state="matrix-load-error"]')).not.toBeNull()
    return async () => {
      failLoad = false
      await act(async () => el<HTMLButtonElement>('button[data-action="reload-matrix-preferences"]').click())
      await settled()
      expect(host.querySelector('[data-state="matrix-load-error"]')).toBeNull()
    }
  }
  const choose = async (selector: string, value: string) => {
    const select = el<HTMLSelectElement>(selector)
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
      select.dispatchEvent(new dom.Event('change', { bubbles: true }))
    })
    expect(select.value).toBe(value)
  }
  const switchUrgent = () => act(async () => el<HTMLButtonElement>('button[data-action="toggle-urgent-bypass"]').click())
  const memberInNewYork = async () => {
    const id = uid(nextUser++)
    await sql(`INSERT INTO user_account (id, email, display_name, time_zone) VALUES ($1, $2, 'Member', $3)`, [id, `${id}@example.invalid`, NEW_YORK])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [A, id])
    return id
  }
  /** A member who already saved 20:00-06:00, through the real route. */
  const memberWithWindow = async () => {
    const id = await memberInNewYork()
    ctx.session = { tenantId: A, userId: id }
    const res = await fetch('/api/notifications/quiet-hours', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startHour: 20, endHour: 6 }),
    })
    expect(res.ok).toBe(true)
    expect(await windowOf(id)).toEqual([{ quiet_start_minute: 20 * 60, quiet_end_minute: 6 * 60 }])
    return id
  }
  const shownWindow = () => ['start', 'end'].map((side) => Number(el<HTMLSelectElement>(`#notify-prefs-quiet-${side}`).value))
  const shownZone = () => el<HTMLSelectElement>('#notify-prefs-timezone').value
  const save = async () => {
    await act(async () => el<HTMLButtonElement>('button[data-action="save-quiet-hours"]').click())
    await until(() => expect(el<HTMLButtonElement>('button[data-action="save-quiet-hours"]').disabled).toBe(false))
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'zone-a'],
      [B, 'zone-b'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    // none of them has a stored time zone, as after sign-up
    for (const [user, tenant, role] of [
      [MEMBER, A, 'SALES'],
      [COLLEAGUE, A, 'OWNER'],
      [EDITS, A, 'ADMIN'],
      [OTHER, B, 'OWNER'],
    ] as const) {
      await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Member')`, [user, `${user}@example.invalid`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }

    const setup = builtinEnvironments['happy-dom'].setupVM
    if (!setup) throw new Error('Expected the built-in DOM fixture')
    env = await setup({ happyDOM: { url: ORIGIN } })
    dom = env.getVmContext() as Window & typeof globalThis
    vi.stubGlobal('window', dom)
    vi.stubGlobal('document', dom.document)
    vi.stubGlobal('navigator', dom.navigator)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    const effective = await import('@/app/api/notifications/preferences/effective/route')
    const preferences = await import('@/app/api/notifications/preferences/route')
    const quiet = await import('@/app/api/notifications/quiet-hours/route')
    const devices = await import('@/app/api/notifications/push-devices/route')
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      headers.set('origin', ORIGIN)
      const req = new Request(new URL(String(input), ORIGIN), { method: init.method ?? 'GET', headers, body: init.body ?? null })
      const route = `${req.method} ${new URL(req.url).pathname}`
      if (route === 'GET /api/notifications/preferences/effective') {
        await loadGate
        return failLoad ? Response.json({ code: 'external_unavailable' }, { status: 503 }) : effective.GET(req)
      }
      if (route === 'GET /api/notifications/push-devices') return devices.GET(req)
      if (route === 'POST /api/notifications/quiet-hours') return quiet.POST(req)
      if (route === 'PUT /api/notifications/preferences') {
        const body = (await req.clone().json()) as { timeZone?: unknown }
        if (body.timeZone !== undefined) sentZones.push(body.timeZone)
        return failZoneSave ? Response.json({ code: 'external_unavailable' }, { status: 503 }) : preferences.PUT(req)
      }
      throw new Error(`unexpected ${route}`)
    })
  }, 120_000)
  beforeEach(() => {
    failZoneSave = false
    failLoad = false
    loadGate = null
    sentZones = []
  })
  afterEach(() => unmount())
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.teardown()
    await tdb?.close()
  })

  it('saving without touching the zone field stores the zone that was on screen', async () => {
    await open(MEMBER)
    const onScreen = shownZone()
    await save()
    expect(el('[data-state="quiet-save-receipt"]').textContent).toBe(copy.quietHours.savedReceipt)
    expect(await windowOf(MEMBER)).toEqual([{ quiet_start_minute: 22 * 60, quiet_end_minute: 7 * 60 }])
    // an empty zone is read as UTC when an alert is held back (migration 1211)
    expect((await zoneOf(MEMBER)) ?? 'UTC').toBe(onScreen)

    await open(MEMBER)
    expect(shownZone()).toBe(onScreen)
    expect((await zoneOf(MEMBER)) ?? 'UTC').toBe(shownZone())
  })

  it('saving again changes nothing and never touches another member or tenant', async () => {
    await open(MEMBER)
    const onScreen = shownZone()
    await save()
    await save()
    expect((await zoneOf(MEMBER)) ?? 'UTC').toBe(onScreen)
    expect(await windowOf(MEMBER)).toHaveLength(1)
    expect([await zoneOf(COLLEAGUE), await zoneOf(OTHER)]).toEqual([null, null])
    expect([await windowOf(COLLEAGUE), await windowOf(OTHER)]).toEqual([[], []])
  })

  it('does not say the time zone is saved when the server refused it', async () => {
    await open(EDITS)
    const select = el<HTMLSelectElement>('#notify-prefs-timezone')
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLSelectElement.prototype, 'value')?.set?.call(select, 'Asia/Tokyo')
      select.dispatchEvent(new dom.Event('change', { bubbles: true }))
    })
    expect(shownZone()).toBe('Asia/Tokyo')
    failZoneSave = true
    await save()
    expect(await zoneOf(EDITS)).toBeNull()
    expect(host.querySelector('[data-state="quiet-save-receipt"]')?.textContent ?? '').not.toBe(copy.quietHours.savedReceipt)

    // trying again once the server answers does store it
    failZoneSave = false
    await save()
    expect(await zoneOf(EDITS)).toBe('Asia/Tokyo')
    expect(el('[data-state="quiet-save-receipt"]').textContent).toBe(copy.quietHours.savedReceipt)
  })

  describe.each([
    ['before the preferences have loaded', openWhileLoading],
    ['after a failed load, then Reload', openWithFailedLoad],
  ])('edits made %s', (_when, openUnloaded) => {
    it('changing only the start hour keeps the stored zone and the typed hour, also when saved twice', async () => {
      const member = await memberInNewYork()
      const load = await openUnloaded(member)
      await choose('#notify-prefs-quiet-start', '20')
      await load()
      expect.soft(shownZone()).toBe(NEW_YORK)
      expect(el<HTMLSelectElement>('#notify-prefs-quiet-start').value).toBe('20')
      await save()
      await save()
      expect.soft(sentZones.filter((zone) => zone !== NEW_YORK)).toEqual([])
      expect.soft(await zoneOf(member)).toBe(NEW_YORK)
      expect(await windowOf(member)).toEqual([{ quiet_start_minute: 20 * 60, quiet_end_minute: 7 * 60 }])

      await open(member)
      expect(shownZone()).toBe(NEW_YORK)
      expect(el<HTMLSelectElement>('#notify-prefs-quiet-start').value).toBe('20')
    })

    it('a zone the member chose is kept and saved', async () => {
      const member = await memberInNewYork()
      const load = await openUnloaded(member)
      await choose('#notify-prefs-timezone', 'Asia/Tokyo')
      await choose('#notify-prefs-quiet-start', '20')
      await load()
      expect(shownZone()).toBe('Asia/Tokyo')
      expect(el<HTMLSelectElement>('#notify-prefs-quiet-start').value).toBe('20')
      await save()
      expect(await zoneOf(member)).toBe('Asia/Tokyo')
      expect(await windowOf(member)).toEqual([{ quiet_start_minute: 20 * 60, quiet_end_minute: 7 * 60 }])
      await open(member)
      expect(shownZone()).toBe('Asia/Tokyo')
    })

    it.each([
      { changed: 'only the start hour', start: '21', end: null, kept: [21, 6] },
      { changed: 'only the end hour', start: null, end: '5', kept: [20, 5] },
      { changed: 'both hours', start: '21', end: '5', kept: [21, 5] },
    ])('changing $changed of a stored 20:00-06:00 window keeps the rest of it', async ({ start, end, kept }) => {
      const member = await memberWithWindow()
      const load = await openUnloaded(member)
      if (start) await choose('#notify-prefs-quiet-start', start)
      if (end) await choose('#notify-prefs-quiet-end', end)
      await load()
      expect.soft(shownWindow()).toEqual(kept)
      const [keptStart = -1, keptEnd = -1] = kept
      const stored = [{ quiet_start_minute: keptStart * 60, quiet_end_minute: keptEnd * 60 }]
      for (let i = 0; i < 2; i++) {
        await save()
        expect(await windowOf(member)).toEqual(stored)
        expect(shownWindow()).toEqual(kept)
      }
      await open(member)
      expect(shownWindow()).toEqual(kept)
    })

    it('switching only the urgent alerts keeps the stored zone', async () => {
      const member = await memberInNewYork()
      const load = await openUnloaded(member)
      await switchUrgent()
      await load()
      expect.soft(shownZone()).toBe(NEW_YORK)
      await save()
      expect.soft(sentZones.filter((zone) => zone !== NEW_YORK)).toEqual([])
      expect(await zoneOf(member)).toBe(NEW_YORK)
    })
  })

  it.each([
    ['before the preferences have loaded', openWhileLoading],
    ['after a failed load', openWithFailedLoad],
  ])('an untouched form saved %s does not say that the time zone is saved', async (_when, openUnloaded) => {
    const member = uid(nextUser++)
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Member')`, [member, `${member}@example.invalid`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [A, member])
    const load = await openUnloaded(member)
    await act(async () => el<HTMLButtonElement>('button[data-action="save-quiet-hours"]').click())
    for (let i = 0; i < 500 && (await windowOf(member)).length === 0; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 10))))
    await load()
    await until(() => expect(el('[data-state="quiet-save-receipt"]').textContent).toBe(copy.quietHours.savedPartialReceipt))
    expect(await windowOf(member)).toEqual([{ quiet_start_minute: 22 * 60, quiet_end_minute: 7 * 60 }])
    expect(await zoneOf(member)).toBeNull()
  })

  it('switching only the urgent alerts on a loaded form keeps the stored zone', async () => {
    const member = await memberInNewYork()
    await open(member)
    await switchUrgent()
    expect(shownZone()).toBe(NEW_YORK)
    await save()
    expect(sentZones.filter((zone) => zone !== NEW_YORK)).toEqual([])
    expect(await zoneOf(member)).toBe(NEW_YORK)
  })
})
