// C6-10: a scheduled publish is stored, published once at its time by the runner as the member who booked it,
// stopped (and reported) by the same gates as the button, and never accepted while no runner is alive.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as runnerPost } from '@/app/api/internal/scheduled-publish/route'
import { POST as schedulePost } from '@/app/api/releases/schedule/route'
import { ScheduledPublishPanel } from '@/app/site/releases/scheduled-publish-panel'
import { getDb } from '@/server/db'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { changeScheduledPublish, readScheduledPublishes } from '@/server/scheduled-publish'
import { executeScheduledPublish } from '@/server/scheduled-publish-execute'
import { recordRunnerHeartbeat, runDueScheduledPublishes, type ScheduledPublishJob } from '@/server/scheduled-publish-runner'
import { RUNNER_TOKEN_HEADER, scheduledPublishRunnerToken } from '@/server/scheduled-publish-token'
import type { AdminSession } from '@/server/session'
import { currentSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

vi.mock('@/server/session', () => ({ currentSession: vi.fn(), requireSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const id = (n: number) => `c6100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T1 = id(1)
const T2 = id(2)
const OWNER = id(11)
const OWNER2 = id(12)
const SALES = id(13)
const session = (tenantId: string, userId: string) => ({ tenantId, userId }) as AdminSession
const one = session(T1, OWNER)
const two = session(T2, OWNER2)
// Asia/Shanghai is UTC+8, so 12:00 there is 04:00Z
const NOW = new Date('2026-12-25T02:00:00.000Z')
const at = (iso: string) => () => new Date(iso)

let fixture: TestDb
let admin: ReturnType<typeof createEntryDb>
let worker: ReturnType<typeof createEntryDb>
let root: string

async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return fixture.admin.transaction(async (q) => {
    await q.query('SET LOCAL ROLE app_platform')
    return (await q.query(text, params)).rows as T[]
  })
}

const publish = (job: ScheduledPublishJob) => executeScheduledPublish(admin, { tenantId: job.tenantId, userId: job.userId, scheduleId: job.id })
const releases = async (tenant: string) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM site_release WHERE tenant_id = $1`, [tenant]))[0]?.n
const statusOf = async (scheduleId: string) =>
  (await sql<{ status: string; reason_code: string | null }>(`SELECT status, reason_code FROM scheduled_publish WHERE id = $1`, [scheduleId]))[0]

async function book(who: AdminSession, time: string, now = NOW, date = '2026-12-25') {
  await recordRunnerHeartbeat(worker, now)
  const before = new Set((await readScheduledPublishes(admin, who, now)).items.map((i) => i.id))
  const outcome = await changeScheduledPublish(admin, who, { action: 'create', date, time, locale: 'en' }, now)
  if (!outcome.ok) throw new Error(`not booked: ${outcome.code}`)
  return outcome.view.items.find((i) => !before.has(i.id))?.id as string
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'c6-sched-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  configureStorefrontPublishTarget(null)
  resetDefaultStorefrontPublishBundle()
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
  admin = createEntryDb(fixture.appDriver, 'admin')
  worker = createEntryDb(fixture.appDriver, 'worker')
  await sql(`INSERT INTO industry_pack (code, names) VALUES ('lighting','{"en":"Lighting","zh-CN":"照明"}') ON CONFLICT DO NOTHING`)
  await sql(`INSERT INTO pack_version (pack_id, version) SELECT id, '1.0' FROM industry_pack WHERE code = 'lighting' ON CONFLICT DO NOTHING`)
  for (const [tenant, owner, slug, n] of [
    [T1, OWNER, 'sched-one', 1],
    [T2, OWNER2, 'sched-two', 2],
  ] as const) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, time_zone) VALUES ($1,$2,$2,$2,'CN','lighting','1.0','ACTIVE','Asia/Shanghai')`,
      [tenant, slug],
    )
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1,$2,$2)`, [owner, `${slug}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1,$2,'OWNER','ACTIVE')`, [tenant, owner])
    await sql(`INSERT INTO site (id, tenant_id) VALUES ($1,$2)`, [id(20 + n), tenant])
    await sql(`INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1,$2,$3,NULL,'SUBDOMAIN_ONLY')`, [
      `${slug}.residential-agent.com`,
      tenant,
      id(20 + n),
    ])
  }
  await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1,'sales@example.test','Sales')`, [SALES])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1,$2,'SALES','ACTIVE')`, [T1, SALES])
}, 180_000)

afterAll(async () => {
  await fixture?.close()
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('C6-10 scheduled publish', () => {
  it('refuses a booking while no runner has been seen recently', async () => {
    const input = { action: 'create', date: '2026-12-25', time: '12:00', locale: 'en' } as const
    expect(await changeScheduledPublish(admin, one, input, NOW)).toEqual({ ok: false, code: 'runner_unavailable' })
    await recordRunnerHeartbeat(worker, new Date(NOW.getTime() - 11 * 60_000))
    expect(await changeScheduledPublish(admin, one, input, NOW)).toEqual({ ok: false, code: 'runner_unavailable' })
    expect((await readScheduledPublishes(admin, one, NOW)).runnerAlive).toBe(false)
  })

  it('refuses a non-owner in the app and in the database, and another workspace cannot touch a schedule', async () => {
    await recordRunnerHeartbeat(worker, NOW)
    await expect(changeScheduledPublish(admin, session(T1, SALES), { action: 'create', date: '2026-12-26', time: '12:00', locale: 'en' }, NOW)).rejects.toThrow(
      /owner or admin/,
    )
    await expect(
      admin.asTenant({ tenantId: T1, userId: SALES, actor: 'MEMBER' }, (tx) =>
        tx.query(`INSERT INTO scheduled_publish (tenant_id, requested_by, scheduled_at, time_zone, locale) VALUES ($1,$2,now(),'UTC','en')`, [T1, SALES]),
      ),
    ).rejects.toThrow(/owner or admin/)
    const booked = await book(one, '12:00', NOW, '2026-12-27')
    expect((await readScheduledPublishes(admin, two, NOW)).items).toHaveLength(0)
    // row level security alone, without the workspace filter the app adds
    const seen = await admin.asTenant({ tenantId: T2, userId: OWNER2, actor: 'MEMBER' }, async (tx) => ({
      read: (await tx.query('SELECT id FROM scheduled_publish')).rows.length,
      changed: (await tx.query(`UPDATE scheduled_publish SET status = 'CANCELLED' WHERE id = $1 RETURNING id`, [booked])).rows.length,
    }))
    expect(seen).toEqual({ read: 0, changed: 0 })
    expect(await changeScheduledPublish(admin, two, { action: 'cancel', id: booked }, NOW)).toEqual({ ok: false, code: 'not_pending' })
    const moved = await changeScheduledPublish(admin, one, { action: 'move', id: booked, date: '2026-12-28', time: '09:30' }, NOW)
    expect(moved.ok && moved.view.items.find((i) => i.id === booked)?.scheduledAt).toBe('2026-12-28T01:30:00.000Z')
    expect((await changeScheduledPublish(admin, one, { action: 'cancel', id: booked }, NOW)).ok).toBe(true)
    expect((await statusOf(booked))?.status).toBe('CANCELLED')
  })

  it('publishes once at its time with two workers, for that workspace only, recording who booked it', async () => {
    const booked = await book(one, '12:00')
    const spy = vi.fn(publish)
    expect(await runDueScheduledPublishes(worker, spy, at('2026-12-25T03:59:00.000Z'))).toEqual({ published: 0, notPublished: 0 })
    const results = await Promise.all([
      runDueScheduledPublishes(worker, spy, at('2026-12-25T04:00:30.000Z')),
      runDueScheduledPublishes(worker, spy, at('2026-12-25T04:00:30.000Z')),
    ])
    expect(results[0].published + results[1].published).toBe(1)
    expect(spy).toHaveBeenCalledTimes(1)
    expect((await statusOf(booked))?.status).toBe('PUBLISHED')
    expect(await releases(T1)).toBe(1)
    expect(await releases(T2)).toBe(0)
    const by = await sql<{ published_by: string }>(`SELECT published_by FROM site_release WHERE tenant_id = $1`, [T1])
    expect(by[0]?.published_by).toBe(OWNER)
    // the same claimed row cannot be handed to the publisher again
    await expect(executeScheduledPublish(admin, { tenantId: T1, userId: OWNER, scheduleId: booked })).rejects.toThrow()
    expect(await releases(T1)).toBe(1)
  }, 120_000)

  it('publishes late once within a day, and marks it missed after more than a day', async () => {
    const late = await book(two, '12:00')
    const missed = await book(two, '12:00', NOW, '2026-12-26')
    expect(await runDueScheduledPublishes(worker, publish, at('2026-12-26T03:00:00.000Z'))).toEqual({ published: 1, notPublished: 0 })
    expect((await statusOf(late))?.status).toBe('PUBLISHED')
    const spy = vi.fn(publish)
    expect(await runDueScheduledPublishes(worker, spy, at('2026-12-27T04:00:01.000Z'))).toEqual({ published: 0, notPublished: 1 })
    expect(await statusOf(missed)).toMatchObject({ status: 'MISSED', reason_code: 'missed' })
    expect(spy).not.toHaveBeenCalled()
  }, 120_000)

  it('publishes nothing when frozen or paused, and tells the owner', async () => {
    const before = await releases(T1)
    const spy = vi.fn(publish)
    const frozen = await book(one, '12:00', NOW, '2026-12-29')
    await sql(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1`, [T1])
    await runDueScheduledPublishes(worker, spy, at('2026-12-29T04:01:00.000Z'))
    expect(await statusOf(frozen)).toMatchObject({ status: 'BLOCKED', reason_code: 'frozen' })
    await sql(`UPDATE tenant SET site_status = 'SUBDOMAIN_ONLY' WHERE id = $1`, [T1])
    const paused = await book(one, '12:00', NOW, '2026-12-30')
    await admin.asTenant({ tenantId: T1, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query(`INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason) VALUES ($1,'ALL','TENANT',$2,'holiday')`, [T1, OWNER]),
    )
    await runDueScheduledPublishes(worker, spy, at('2026-12-30T04:01:00.000Z'))
    expect(await statusOf(paused)).toMatchObject({ status: 'BLOCKED', reason_code: 'paused' })
    expect(spy).not.toHaveBeenCalled()
    expect(await releases(T1)).toBe(before)
    const told = await sql<{ user_id: string }>(
      `SELECT user_id FROM notification WHERE tenant_id = $1 AND event_type = 'site.publish_failed' ORDER BY user_id`,
      [T1],
    )
    expect(told.map((r) => r.user_id)).toEqual([OWNER, OWNER])
  }, 120_000)

  it('does not publish for a booker who has since lost the role', async () => {
    const booked = await book(one, '12:00', NOW, '2026-12-31')
    await sql(`UPDATE membership SET role = 'SALES' WHERE tenant_id = $1 AND user_id = $2`, [T1, OWNER])
    await sql(`UPDATE automation_switch SET resumed_at = now(), resumed_by = $2 WHERE tenant_id = $1`, [T1, OWNER])
    await runDueScheduledPublishes(worker, publish, at('2026-12-31T04:01:00.000Z'))
    expect(await statusOf(booked)).toMatchObject({ status: 'BLOCKED', reason_code: 'forbidden' })
  }, 120_000)

  // the tests above leave the stop switch resumed and the T1 owner demoted; put the owner back for the rest
  const restoreOwner = () => sql(`UPDATE membership SET role = 'OWNER' WHERE tenant_id = $1 AND user_id = $2`, [T1, OWNER])

  it('reads the chosen time in the workspace time zone, on both sides of a daylight saving change', async () => {
    await sql(`UPDATE tenant SET time_zone = 'America/New_York' WHERE id = $1`, [T2])
    const summer = new Date('2026-10-20T00:00:00.000Z')
    await recordRunnerHeartbeat(worker, summer)
    const stored = async (date: string) => {
      const out = await changeScheduledPublish(admin, two, { action: 'create', date, time: '12:00', locale: 'en' }, summer)
      if (!out.ok) throw new Error(out.code)
      return out.view.items.filter((i) => i.status === 'PENDING').map((i) => i.scheduledAt)
    }
    await stored('2026-10-31')
    expect((await stored('2026-11-02')).sort()).toEqual(['2026-10-31T16:00:00.000Z', '2026-11-02T17:00:00.000Z'])
    await sql(`UPDATE scheduled_publish SET status = 'CANCELLED' WHERE tenant_id = $1 AND status = 'PENDING'`, [T2])
    await sql(`UPDATE tenant SET time_zone = 'Asia/Shanghai' WHERE id = $1`, [T2])
  })

  it('shows a failed or interrupted run with its reason and never runs it again', async () => {
    await restoreOwner()
    const thrown = await book(one, '12:00', NOW, '2027-01-02')
    const fail = vi.fn(async () => {
      throw new Error('boom')
    })
    await runDueScheduledPublishes(worker, fail, at('2027-01-02T04:01:00.000Z'))
    expect(await statusOf(thrown)).toMatchObject({ status: 'FAILED', reason_code: 'unknown' })
    const stuck = await book(one, '12:00', NOW, '2027-01-03')
    await sql(`UPDATE scheduled_publish SET status = 'RUNNING', started_at = '2027-01-03T04:00:00Z' WHERE id = $1`, [stuck])
    await runDueScheduledPublishes(worker, fail, at('2027-01-03T04:20:00.000Z'))
    expect(await statusOf(stuck)).toMatchObject({ status: 'FAILED', reason_code: 'interrupted' })
    expect(fail).toHaveBeenCalledTimes(1)
    const shown = (await readScheduledPublishes(admin, one, NOW)).items.filter((i) => i.status === 'FAILED')
    expect(shown.map((i) => i.reasonCode).sort()).toEqual(['interrupted', 'unknown'])
    const view = await readScheduledPublishes(admin, one, NOW)
    for (const [lang, text] of [
      ['en', 'The run was interrupted; check the release history'],
      ['zh-CN', '执行中断，请查看发布历史'],
    ] as const) {
      expect(renderToStaticMarkup(createElement(ScheduledPublishPanel, { lang, initialView: view }))).toContain(text)
    }
    const quality = { ...view, items: view.items.slice(0, 1).map((i) => ({ ...i, reasonCode: 'quality', reasonDetail: 'unconfirmed_fact' })) }
    expect(renderToStaticMarkup(createElement(ScheduledPublishPanel, { lang: 'en', initialView: quality }))).toContain(
      'A page cites a fact that is not confirmed',
    )
    expect(renderToStaticMarkup(createElement(ScheduledPublishPanel, { lang: 'zh-CN', initialView: quality }))).toContain('页面引用了未确认或已过期的事实')
  }, 120_000)

  it('refuses a sales member and a foreign origin on the route, and a runner call without the token or for another workspace', async () => {
    await restoreOwner()
    vi.stubEnv('SESSION_SECRET', 'test-session-secret-for-runner-token')
    vi.mocked(getDb).mockResolvedValue(admin)
    const url = 'http://localhost/api/releases/schedule'
    const post = (origin: string) =>
      schedulePost(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ action: 'create', date: '2027-01-05', time: '12:00', locale: 'en' }),
        }),
      )
    vi.mocked(currentSession).mockResolvedValue(session(T1, SALES))
    expect((await post('http://localhost')).status).toBe(403)
    vi.mocked(currentSession).mockResolvedValue(one)
    expect((await post('http://elsewhere.example')).status).toBe(403)

    const booked = await book(one, '12:00', NOW, '2027-01-06')
    await sql(`UPDATE scheduled_publish SET status = 'RUNNING', started_at = now() WHERE id = $1`, [booked])
    const before = await releases(T1)
    const call = (token: string, body: object) =>
      runnerPost(
        new Request('http://127.0.0.1/api/internal/scheduled-publish', {
          method: 'POST',
          headers: { [RUNNER_TOKEN_HEADER]: token },
          body: JSON.stringify(body),
        }),
      )
    const good = scheduledPublishRunnerToken('test-session-secret-for-runner-token')
    expect((await call('', { ping: true })).status).toBe(401)
    expect((await call('wrong', { tenantId: T1, userId: OWNER, scheduleId: booked })).status).toBe(401)
    expect((await call(good, { ping: true })).status).toBe(200)
    expect((await call(good, { tenantId: T2, userId: OWNER2, scheduleId: booked })).status).toBe(503)
    expect(await releases(T1)).toBe(before)
    const sent = await call(good, { tenantId: T1, userId: OWNER, scheduleId: booked })
    expect(await sent.json()).toMatchObject({ kind: 'published' })
    expect((await call(good, { tenantId: T1, userId: OWNER, scheduleId: booked })).status).toBe(503)
    expect(await releases(T1)).toBe((before ?? 0) + 1)
  }, 120_000)
})
