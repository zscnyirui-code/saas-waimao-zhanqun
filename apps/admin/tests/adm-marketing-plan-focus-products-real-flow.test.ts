// @vitest-environment happy-dom
// F2-08 merchant settings of the content plan: focus products ("重点产品"), next to topics to avoid and dates without posts.
// The rendered form talks to the real route handlers on migrated tables through the `admin` database entry.
// Contract: PUT /api/merchant/content-plan takes an optional `focusProductIds: string[]`; left out, the stored choice is kept.
// GET returns `setting.focusProductIds` when at least one product is chosen. The form offers input[name="focusProductIds"].
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import * as planRoute from '@/app/api/merchant/content-plan/route'
import * as productsRoute from '@/app/api/merchant/products/route'
import { PlanSettings } from '@/app/marketing/plans/plan-settings'

const ORIGIN = 'https://admin.neutral-host.test'
const PLAN = '/api/merchant/content-plan'
const ROUTES: Record<string, object> = { [PLAN]: planRoute, '/api/merchant/products': productsRoute }

describe('F2-08 focus products of the content plan', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  const people: Record<string, Person> = {}
  const products: Record<string, string> = {}

  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET'
    const route = ROUTES[path.split('?')[0] as string] as Record<string, (req: Request) => Promise<Response>> | undefined
    const handler = route?.[method]
    if (!handler) return new Response(null, { status: route ? 405 : 404 })
    const request = new Request(ORIGIN + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    })
    // The browser adds Origin itself; the DOM Request constructor drops it when a script passes it.
    request.headers.set('origin', ORIGIN)
    return handler(request)
  }
  const as = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    ctx.session = found
  }
  const base = { weeklyFrequency: { LINKEDIN: 3 }, avoidTopics: ['prices'], blackoutDates: ['2027-10-01'] }
  const save = (body: unknown) => send(PLAN, { method: 'PUT', body: JSON.stringify(body) })
  const stored = async (who: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ ids: string[] }>('SELECT focus_product_ids::text[] AS ids FROM content_plan_setting WHERE tenant_id = $1', [
        people[who]?.tenantId,
      ])
      return res.rows.map((r) => r.ids)
    })
  const settle = async (ready: () => boolean) => {
    for (let i = 0; i < 300; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      if (ready()) return
    }
    throw new Error(`page did not settle: ${host.textContent}`)
  }
  const close = async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  }
  /** Opens the form from scratch, as a browser reload does. */
  const open = async (who: string) => {
    await close()
    as(who)
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(h(PlanSettings, { locale: 'en' })))
    await settle(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled === false)
  }
  const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[name="focusProductIds"]')]
  const box = (key: string) => boxes().find((el) => el.value === products[key])

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => send(input, init))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id::text AS id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'EDITOR', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
        for (const name of ['Desk lamp', 'Track light']) {
          products[`${slug}:${name}`] = await one("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, $2, $3, 'ACTIVE')", [
            tenantId,
            `${name} ${slug}`,
            name.toLowerCase().replace(' ', '-'),
          ])
        }
      }
    })
  }, 120_000)
  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('an editor picks a focus product on the page; it is stored and still picked after a reload', async () => {
    await open('acme:EDITOR')
    await settle(() => boxes().length > 0).catch(() => undefined)
    expect(
      boxes()
        .map((el) => el.value)
        .sort(),
    ).toEqual([products['acme:Desk lamp'], products['acme:Track light']].sort())
    expect(host.textContent).toContain('Desk lamp acme')
    expect(host.textContent).not.toContain('Desk lamp other')

    await act(async () => box('acme:Desk lamp')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    await settle(() => host.querySelector('[role="status"]')?.textContent === 'Saved.')
    expect(await stored('acme:EDITOR')).toEqual([[products['acme:Desk lamp']]])

    await open('acme:EDITOR')
    await settle(() => boxes().length > 0)
    expect([box('acme:Desk lamp')?.checked, box('acme:Track light')?.checked]).toEqual([true, false])
  })

  it('the stored choice reads back, a repeated save changes nothing, a save without the field keeps it, an empty list clears it', async () => {
    as('acme:OWNER')
    const focus = [products['acme:Track light'] as string]
    for (let i = 0; i < 2; i += 1) expect((await save({ ...base, focusProductIds: focus })).status).toBe(200)
    expect(await stored('acme:OWNER')).toEqual([focus])
    expect((await (await send(PLAN)).json()).setting).toEqual({ ...base, focusProductIds: focus })
    expect((await save(base)).status).toBe(200)
    expect(await stored('acme:OWNER')).toEqual([focus])
    expect((await save({ ...base, focusProductIds: [] })).status).toBe(200)
    expect(await stored('acme:OWNER')).toEqual([[]])
  })

  it('refuses a product of another workspace, a value that is no product id, and a role without the right', async () => {
    as('acme:OWNER')
    const focus = [products['acme:Desk lamp'] as string]
    expect((await save({ ...base, focusProductIds: focus })).status).toBe(200)
    for (const bad of [[products['other:Desk lamp']], ['not-an-id'], 'Desk lamp']) {
      const res = await save({ ...base, focusProductIds: bad })
      expect([bad, res.status, (await res.json()).code]).toEqual([bad, 400, 'invalid_input'])
    }
    as('acme:SALES')
    expect((await save({ ...base, focusProductIds: [] })).status).toBe(403)
    expect(await stored('acme:OWNER')).toEqual([focus])

    as('other:OWNER')
    expect((await (await send(PLAN)).json()).setting).toBeNull()
    expect(await stored('other:OWNER')).toEqual([])
  })
})
