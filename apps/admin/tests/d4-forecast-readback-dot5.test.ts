// @vitest-environment node
// D4-02: OpenDeals is read-only. A separate merchant client corrects internal forecasts;
// the component only asks for GETs. Keep Node Request/Response and isolate the DOM.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import type { OwnDealEditBaseline as Row } from '@platform/db-repositories/own-deal-edit-baselines'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import zh from '@/app/customers/open-deals/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = '/api/crm/deals/'
const path = endpoint + 'edit-baselines'
// These adjacent PostgreSQL values would be indistinguishable as JS numbers.
const a = { id: 'd4020000-0000-4000-8000-000000000001', expectedNextFollowUpOn: '2032-03-01', expected: { amountMinor: '9007199254740992', currency: 'USD' } }
const b = { id: 'd4020000-0000-4000-8000-000000000002', expectedNextFollowUpOn: '2032-02-29', expected: { amountMinor: '9007199254740993', currency: 'USD' } }
const zero = { amountMinor: '0', currency: 'JPY' }

it('刷新本人商机，精确保留相邻旧预计值；独立更正后按编号区分未设置与零日元', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a local DOM fixture')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const member = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'forecast-desk','Fixture','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'sales@fixture.example.test','Sales')", [userId])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES ($1,$2,$3,'SALES')", [member, tenantId, userId])
      for (const row of [b, a]) {
        await tx.query(
          `INSERT INTO deal (id,tenant_id,title,stage,owner_membership_id,next_follow_up_on,amount_minor,currency)
          VALUES ($1,$2,'Same fixture title','NEGOTIATING',$3,$4,$5::bigint,$6)`,
          [row.id, tenantId, member, row.expectedNextFollowUpOn, row.expected.amountMinor, row.expected.currency],
        )
      }
    })
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const deals = await tx.query(
          `SELECT id,stage,next_follow_up_on::text AS day,amount_minor::text AS amount,currency,xmin::text AS revision
        FROM deal WHERE tenant_id=$1 ORDER BY id`,
          [tenantId],
        )
        const audits = await tx.query(`SELECT id,actor_id,target_id,action FROM audit_log WHERE tenant_id=$1 AND target_type='deal' ORDER BY target_id`, [
          tenantId,
        ])
        return { deals: deals.rows, audits: audits.rows }
      })
    const before = await snapshot()
    expect(before.audits).toEqual([])
    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { OpenDeals } = await import('@/app/customers/open-deals/open-deals')
      const { GET } = await import('@/app/api/crm/deals/edit-baselines/route')
      const { PUT } = await import('@/app/api/crm/deals/[dealId]/forecast/route')
      const pages: { items: Row[]; nextCursor: string | null }[] = []
      const route = vi.fn<typeof fetch>(async (input, init) => {
        if (input !== path || init?.mode !== 'same-origin' || init.cache !== 'no-store' || (init.method ?? 'GET') !== 'GET')
          throw new Error('Unexpected transport')
        const response = await GET(new Request(new URL(path, origin), init))
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('private, no-store')
        pages.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', route)
      const host = document.createElement('div')
      dom.document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => root.render(createElement(OpenDeals, { t: zh })))
        expect(route).not.toHaveBeenCalled()
        async function load(rows: Row[]) {
          const index = pages.length
          const button = host.querySelector('button')
          expect(button?.textContent).toBe(index === 0 ? zh.view : zh.refresh)
          if (!button) throw new Error('Missing explicit query')
          await act(async () => {
            button.click()
            await vi.waitFor(() => expect(pages).toHaveLength(index + 1), { timeout: 10_000 })
          })
          expect(route).toHaveBeenCalledTimes(index + 1)
          expect(pages[index]).toStrictEqual({ items: rows, nextCursor: null })
          const list = host.querySelectorAll('li')
          expect(list).toHaveLength(rows.length)
          for (const [i, row] of rows.entries()) {
            const line = list[i]
            const displayed = row.expected ? row.expected.amountMinor + ' ' + row.expected.currency : zh.unset
            expect(line?.querySelector('time')?.dateTime).toBe(row.expectedNextFollowUpOn)
            expect(line?.textContent).toContain(row.id)
            expect(line?.textContent?.split(zh.amount).at(1)?.trim()).toBe(displayed)
          }
        }
        await load([a, b])
        expect(await snapshot()).toStrictEqual(before)
        const [left, right] = pages[0]?.items ?? []
        if (!left || !right) throw new Error('Missing initial edit baselines')
        // Use those two original GET values for both writes and both retries, never a reconstructed number.
        const correct = async (row: Row, forecast: Row['expected']) => {
          const response = await PUT(
            new Request(origin + endpoint + row.id + '/forecast', {
              method: 'PUT',
              headers: { origin, 'content-type': 'application/json' },
              body: JSON.stringify({ expected: row.expected, forecast }),
            }),
            { params: Promise.resolve({ dealId: row.id }) },
          )
          expect(response.status).toBe(200)
          expect(response.headers.get('cache-control')).toBe('private, no-store')
          expect(await response.json()).toStrictEqual({ forecast })
        }
        await correct(right, zero)
        await load([a, { ...b, expected: zero }])
        await correct(left, null)
        const committed = await snapshot()
        const expectedAudit = (target_id: string) => ({ id: expect.any(String), actor_id: userId, target_id, action: 'crm.deal_forecast_updated' })
        expect(committed.audits).toStrictEqual([expectedAudit(a.id), expectedAudit(b.id)])
        expect(committed.deals).toMatchObject([
          { id: a.id, stage: 'NEGOTIATING', day: a.expectedNextFollowUpOn, amount: null, currency: null },
          { id: b.id, stage: 'NEGOTIATING', day: b.expectedNextFollowUpOn, amount: '0', currency: 'JPY' },
        ])
        await correct(left, null)
        await correct(right, zero)
        await load([
          { ...a, expected: null },
          { ...b, expected: zero },
        ])
        expect(await snapshot()).toStrictEqual(committed)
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
