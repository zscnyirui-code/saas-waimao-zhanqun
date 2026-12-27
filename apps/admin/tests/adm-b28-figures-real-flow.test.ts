// Lane D of batch 28: a customer's own counts, one inquiry rate on Home and Analytics, and trend text that matches the
// days counted. Real migrations and `admin` database entry; only the signed-in session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { inquiryRate } from '@/app/analytics/inquiry-rate'
import en from '@/app/analytics/weekly/messages.en.json'
import zhCN from '@/app/analytics/weekly/messages.zh-CN.json'
import { GET as dueFollowUps } from '@/app/api/crm/deals/due-followups/route'
import { GET as editBaselines } from '@/app/api/crm/deals/edit-baselines/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'
import {
  buildCrmLiveSnapshot,
  buildPrivacyExportPackage,
  customerCrmFigures,
  parseDueFollowUpsPayload,
  parseEditBaselinesPayload,
} from '@/app/customers/customers-crm-model'
import { readDailyPageviews, readOverviewFigures } from '@/server/analytics-measurements'
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'

type Member = { tenantId: string; userId: string }

describe('batch 28 figures', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let owner: Member
  let viewer: Member
  let other: Member
  const today = new Date().toISOString().slice(0, 10)

  async function snapshotFor(who: Member) {
    browser.session = who
    const due = await dueFollowUps(new Request(`https://admin.neutral-host.test/api/crm/deals/due-followups?throughOn=${today}`))
    const base = await editBaselines(new Request('https://admin.neutral-host.test/api/crm/deals/edit-baselines'))
    const dueItems = parseDueFollowUpsPayload(await due.json(), today)
    const parsed = parseEditBaselinesPayload(await base.json())
    if (!dueItems || !parsed) return null
    return buildCrmLiveSnapshot({ throughOn: today, dueItems, baselineItems: parsed.items, nextCursor: parsed.nextCursor })
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const member = async (tenantId: string, email: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
        const membershipId = await id("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [
          tenantId,
          userId,
          role,
        ])
        return { tenantId, userId, membershipId }
      }
      const tenant = (slug: string) =>
        id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
      const acme = await tenant('acme')
      const first = await member(acme, 'owner@acme.test', 'OWNER')
      owner = first
      viewer = await member(acme, 'viewer@acme.test', 'VIEWER')
      other = await member(await tenant('other'), 'owner@other.test', 'OWNER')

      const contact = (tenantId: string, email: string) =>
        id("INSERT INTO contact (tenant_id, email, source) VALUES ($1, $2, 'MANUAL') RETURNING id", [tenantId, email])
      const withDeal = await contact(acme, 'buyer@zeta.test')
      await contact(acme, 'nodeal@eta.test')
      await contact(other.tenantId, 'away@theta.test')
      await tx.query(
        `INSERT INTO deal (tenant_id, contact_id, title, stage, owner_membership_id, next_follow_up_on)
         VALUES ($1, $2, 'Zeta order', 'IN_PROGRESS', $3, $4::date)`,
        [acme, withDeal, first.membershipId, today],
      )

      // Two inquiries and six page views in the last week, plus two events that are not page views
      for (const email of ['one@buyer.test', 'two@buyer.test']) {
        await tx.query("INSERT INTO inquiry (tenant_id, channel, message, buyer_email) VALUES ($1, 'WEB_FORM', 'quote please', $2)", [acme, email])
      }
      for (const type of [...Array(6).fill('PAGE_VIEW'), 'FORM_START', 'FORM_SUBMIT']) {
        await tx.query("INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path) VALUES ($1, $2, repeat('a', 64), '/')", [acme, type])
      }
      await tx.query("INSERT INTO analytics_daily (tenant_id, day, metric, dimension, value) VALUES ($1, $2::date, 'PAGEVIEWS', 'TOTAL', 6)", [acme, today])
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows and exports only the customer’s own due follow-ups and open deals', async () => {
    const snapshot = await snapshotFor(owner)
    const rows = (await loadCustomerRows(owner))?.rows ?? []
    expect(snapshot?.openDealsCount).toBe(1)
    const own = (email: string) => {
      const row = rows.find((r) => r.email === email)
      if (!row || !snapshot) throw new Error(`missing ${email}`)
      const figures = customerCrmFigures(row, snapshot)
      return { shown: [figures.due.length, figures.open.length], exported: buildPrivacyExportPackage(row, snapshot, `${today}T00:00:00.000Z`).crmSummary }
    }
    expect(own('nodeal@eta.test')).toMatchObject({ shown: [0, 0], exported: { dueFollowUpsCount: 0, openDealsCount: 0, linkedDealId: null } })
    expect(own('buyer@zeta.test')).toMatchObject({ shown: [1, 1], exported: { dueFollowUpsCount: 1, openDealsCount: 1, linkedFollowUpOn: today } })
    expect(own('buyer@zeta.test').exported.linkedDealId).not.toBeNull()

    // Controls: a viewer gets no deal figures, and the other workspace sees neither contact nor deal
    const viewerSnapshot = await snapshotFor(viewer)
    expect(viewerSnapshot?.openDealsCount ?? 0).toBe(0)
    const away = (await loadCustomerRows(other))?.rows ?? []
    expect(away.map((r) => r.email)).toEqual(['away@theta.test'])
    expect(away[0]?.dealIds).toEqual([])
    expect((await snapshotFor(other))?.openDealsCount).toBe(0)
  })

  it('shows the same inquiry rate on Home and Analytics', async () => {
    const week = (await readOverviewFigures(owner))['7d']
    expect(inquiryRate(week)).toBe('33.3%')
    expect((await loadAdminHomeLiveSnapshot(db, owner))?.stats.conversionPct).toBe('33.3%')
    expect((await loadAdminHomeLiveSnapshot(db, viewer))?.stats.conversionPct).toBe(inquiryRate((await readOverviewFigures(viewer))['7d']))
    expect((await loadAdminHomeLiveSnapshot(db, other))?.stats.conversionPct).toBe('—')
  })

  it('says the pageview trend includes today, as the page’s figures do', async () => {
    expect((await readDailyPageviews(owner))?.map((row) => row.day)).toEqual([today])
    for (const text of [en.pageviews.scope, en.pageviews.emptyAll]) expect(text).toContain('today included')
    for (const text of [zhCN.pageviews.scope, zhCN.pageviews.emptyAll]) expect(text).toContain('含今天')
    expect(await readDailyPageviews(other)).toEqual([])
  })
})
