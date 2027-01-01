// @vitest-environment happy-dom
// Page item #54 /mobile/analytics/funnel: every stage shows this workspace's stored records for the chosen period.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))

import { loadFunnelStoredCounts } from '@/app/mobile/analytics/funnel/load-stored-counts'
import { MobileFunnelWorkbench } from '@/app/mobile/analytics/funnel/mobile-funnel-workbench'

describe('#54 mobile funnel stored counts', () => {
  let tdb: TestDb
  const sessions: { tenantId: string; userId: string }[] = []

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    // the events below may fall in last month; a new database only has partitions from the current month on
    await tdb.admin.exec("SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 20)")
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id`, [`owner@${slug}.test`])
        const session = { tenantId: t.rows[0]?.id ?? '', userId: u.rows[0]?.id ?? '' }
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [session.tenantId, session.userId])
        sessions.push(session)
      }
      const [acme] = sessions
      for (const age of [2, 20, 60])
        await tx.query(
          `INSERT INTO inquiry (tenant_id, channel, message, created_at, received_at)
           VALUES ($1, 'WEB_FORM', 'hi', now() - make_interval(days => $2), now() - make_interval(days => $2))`,
          [acme?.tenantId, age],
        )
      for (const age of [1, 50])
        await tx.query(`INSERT INTO deal (tenant_id, title, created_at) VALUES ($1, 'd', now() - make_interval(days => $2))`, [acme?.tenantId, age])
      // 2 page views today, 1 ten days ago, 3 twenty days ago
      for (const [age, count] of [
        [0, 2],
        [10, 1],
        [20, 3],
      ])
        await tx.query(
          `INSERT INTO analytics_event (tenant_id, event_type, occurred_at, visitor_hash, page_path)
           SELECT $1, 'PAGE_VIEW', now() - make_interval(days => $2), repeat('a', 64), '/' FROM generate_series(1, $3::int)`,
          [acme?.tenantId, age, count],
        )
    })
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('counts per window and keeps the other workspace at zero', async () => {
    const [acme, other] = await Promise.all(sessions.map((s) => loadFunnelStoredCounts(s as never)))
    expect(acme?.windows['7d']).toMatchObject({ visits: 2, productViews: 0, inquiries: 1, quotes: 0, deals: 1, wonDeals: 0 })
    expect(acme?.windows['30d']).toMatchObject({ visits: 6, inquiries: 2, deals: 1 })
    expect(acme?.windows['90d']).toMatchObject({ visits: 6, inquiries: 3, deals: 2 })
    expect(acme?.days.map((d) => d.pageviews)).toEqual(['2', '1', '3'])
    expect(other?.days).toEqual([])
    expect(other?.windows['90d']).toMatchObject({ visits: 0, productViews: 0, inquiries: 0, quotes: 0, deals: 0, wonDeals: 0 })
  })

  it('shows them on the page for the chosen period', async () => {
    const stored = await loadFunnelStoredCounts(sessions[0] as never)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ items: [], sources: [], products: [] })),
    )
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(h(MobileFunnelWorkbench, { locale: 'en', stored })))
    const value = (name: string) => host.querySelector(`[data-funnel-value="${name}"]`)?.textContent
    const stages = () => ['stage-pageviews', 'observed-sum', 'stage-inquiries', 'stage-quotes', 'stage-deals'].map(value)
    expect(stages()).toEqual(['6', '6', '2', '0', '1'])
    await act(async () => host.querySelector<HTMLButtonElement>('[data-funnel-period="90d"]')?.click())
    expect(stages()).toEqual(['6', '6', '3', '0', '2'])
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
})
