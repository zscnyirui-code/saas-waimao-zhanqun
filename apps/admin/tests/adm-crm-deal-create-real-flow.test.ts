// Page items #19 /customers/follow-ups and #22 /customers/open-deals: a member records a deal and both lists show it.
// Real route handlers, migrations and `admin` database entry; only the signed-in session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { loadOwnDealWorkspaceInDb } from '../../../packages/db-repositories/src/own-deal-create.ts'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { GET as due } from '@/app/api/crm/deals/due-followups/route'
import { GET as baselines } from '@/app/api/crm/deals/edit-baselines/route'
import { POST as create } from '@/app/api/crm/deals/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('deal creation', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  type Member = { tenantId: string; userId: string }
  let a: Member
  let b: Member
  let viewer: Member
  let contactA = ''
  let contactB = ''

  const post = (who: Member | null, body: unknown, origin = ORIGIN) => {
    browser.session = who
    return create(
      new Request(`${ORIGIN}/api/crm/deals`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    )
  }
  const open = async (who: Member) => {
    browser.session = who
    return (await baselines(new Request(`${ORIGIN}/api/crm/deals/edit-baselines`))).json()
  }
  const deal = {
    title: 'LED panels, 500 units',
    contactId: null as string | null,
    followUpOn: '2027-01-15',
    forecast: { amount: '12500.50', currency: 'USD' },
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const workspace = async (slug: string) => {
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const member = async (role: string) => {
          const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          return { tenantId, userId }
        }
        const contact = await id('INSERT INTO contact (tenant_id, email, name) VALUES ($1, $2, $3) RETURNING id', [
          tenantId,
          `buyer@${slug}.test`,
          `Buyer ${slug}`,
        ])
        return { owner: await member('OWNER'), viewer: await member('VIEWER'), contact }
      }
      const acme = await workspace('acme')
      const other = await workspace('other')
      a = acme.owner
      b = other.owner
      viewer = acme.viewer
      contactA = acme.contact
      contactB = other.contact
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('saves a deal that open deals, due follow-ups and the deal names then show', async () => {
    const res = await post(a, { ...deal, contactId: contactA })
    expect(res.status).toBe(201)
    const { id } = await res.json()
    expect((await open(a)).items).toEqual([{ id, expectedNextFollowUpOn: '2027-01-15', expected: { amountMinor: '1250050', currency: 'USD' } }])
    browser.session = a
    const list = await due(new Request(`${ORIGIN}/api/crm/deals/due-followups?throughOn=2027-02-01`))
    expect((await list.json()).items).toEqual([{ id, expectedNextFollowUpOn: '2027-01-15' }])
    const names = await loadOwnDealWorkspaceInDb(db, a.tenantId, a.userId)
    expect(names?.labels[id]).toBe('LED panels, 500 units · Buyer acme · USD 12,500.50')
    expect(names?.contacts).toEqual([{ id: contactA, label: 'Buyer acme' }])
  })

  it('names each amount with its currency decimals, exactly', async () => {
    const labelFor = async (forecast: { amount: string; currency: string }) => {
      const { id } = await (await post(a, { ...deal, forecast })).json()
      return (await loadOwnDealWorkspaceInDb(db, a.tenantId, a.userId))?.labels[id]
    }
    expect(await labelFor({ amount: '1250000', currency: 'JPY' })).toBe('LED panels, 500 units · JPY 1,250,000')
    expect(await labelFor({ amount: '0.05', currency: 'USD' })).toBe('LED panels, 500 units · USD 0.05')
    expect(await labelFor({ amount: '90071992547409.91', currency: 'USD' })).toBe('LED panels, 500 units · USD 90,071,992,547,409.91')
  })

  it("keeps another workspace's deals and contacts out", async () => {
    expect((await open(b)).items).toEqual([])
    expect(await loadOwnDealWorkspaceInDb(db, b.tenantId, b.userId)).toEqual({ labels: {}, contacts: [{ id: contactB, label: 'Buyer other' }] })
    expect((await post(a, { ...deal, contactId: contactB })).status).toBe(404)
  })

  it('refuses a viewer, a signed-out or cross-site request and bad input without writing', async () => {
    const before = (await open(a)).items.length
    expect((await post(viewer, deal)).status).toBe(403)
    expect(await loadOwnDealWorkspaceInDb(db, viewer.tenantId, viewer.userId)).toBeNull()
    expect((await post(null, deal)).status).toBe(401)
    expect((await post(a, deal, 'https://elsewhere.test')).status).toBe(403)
    for (const bad of [
      { ...deal, title: '  ' },
      { ...deal, followUpOn: '2027-02-30' },
      { ...deal, forecast: { amount: '1.234', currency: 'USD' } },
    ]) {
      expect((await post(a, bad)).status).toBe(400)
    }
    expect((await open(a)).items).toHaveLength(before)
  })
})
