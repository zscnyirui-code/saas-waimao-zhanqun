// @vitest-environment happy-dom
// A5-03 / A5-11: a new draft can start as a copy of the version in force, the fee codes the product charges under are
// offered as choices, and publishing (which cannot be undone) asks for confirmation first. Real routes on PGlite.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/wallet-metering/price-lists/route'
import { PriceListPanel } from '../src/app/wallet-metering/price-list-panel'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-price-draft-test-secret-00000001'
const ORIGIN = 'https://ops.example.test'
const OPS = '0f9a0000-0000-4000-8000-000000000001'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb
let root: Root
let host: HTMLDivElement
const posted: Record<string, unknown>[] = []

async function post(body: Record<string, unknown>) {
  const request = new Request(`${ORIGIN}/api/ops/wallet-metering/price-lists`, { method: 'POST', body: JSON.stringify(body) })
  // the DOM environment drops Origin from a constructed Request; a browser sends it
  Object.defineProperty(request, 'headers', { value: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }) })
  const res = await POST(request)
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}
const lists = async () => ((await (await GET()).json()) as { lists: any[] }).lists
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  tdb = await createTestDb({ engine: 'pglite' })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES ('${OPS}', 'ops@platform.test', 'Ops', now());
    INSERT INTO staff_account(user_id, role) VALUES ('${OPS}', 'PLATFORM_ADMIN');
    RESET ROLE;
  `)
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      { staffId: OPS, email: 'ops@platform.test', role: 'PLATFORM_ADMIN' as OpsStaffRole, mfaVerified: true, iat: now, exp: now + 3600 },
      SECRET,
    ),
  )
  const first = (await post({ action: 'create', markupBps: 3000, note: 'first list' })).body.id as string
  for (const [code, feeType, unitCost] of [
    ['aggregator_post', 'AGGREGATOR_POST', '0.1'],
    ['sms:my', 'SMS', '0.5'],
  ]) {
    await post({ action: 'add_item', priceListId: first, kind: 'THIRD_PARTY', feeType, code, unitCost })
  }
  expect((await post({ action: 'publish', priceListId: first, reason: 'go live' })).status).toBe(200)
}, 180_000)

afterAll(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

describe('price list drafts', () => {
  it('starts as a copy of the version in force, priced at the new markup', async () => {
    const id = (await post({ action: 'create', markupBps: 4000, note: 'copy of v1', copyFromInForce: true })).body.id as string
    const draft = (await lists()).find((l) => l.id === id)
    expect(draft.items.map((i: any) => [i.code, i.unitCost, i.unitPrice])).toEqual([
      ['aggregator_post', '100000', '140000'],
      ['sms:my', '500000', '700000'],
    ])
    expect(draft.status).toBe('DRAFT')
  })

  it('offers the charged fee code and confirms before publishing, naming removed and raised prices', async () => {
    const id = (await post({ action: 'create', markupBps: 3000, note: 'new supplier price' })).body.id as string
    await post({ action: 'add_item', priceListId: id, kind: 'THIRD_PARTY', feeType: 'AGGREGATOR_POST', code: 'aggregator_post', unitCost: '0.2' })
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') return GET()
      posted.push(JSON.parse(String(init.body)))
      const result = await post(JSON.parse(String(init.body)))
      return Response.json(result.body, { status: result.status })
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(h(PriceListPanel, { locale: 'en' })))
    await settle()

    const draft = [...host.querySelectorAll('article')].find((a) => a.textContent?.includes('new supplier price'))!
    const choices = draft.querySelector('input[name="code"]')!.getAttribute('list')!
    expect([...host.querySelectorAll(`datalist[id="${choices}"] option`)].map((o) => o.getAttribute('value'))).toEqual(['aggregator_post'])

    const form = draft.querySelector<HTMLFormElement>('form[aria-label="Publish version"]')!
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 16)
    form.querySelector<HTMLInputElement>('input[name="effectiveFrom"]')!.value = later
    form.querySelector<HTMLInputElement>('input[name="reason"]')!.value = 'supplier raised'
    await act(async () => form.requestSubmit())
    await settle()

    expect(posted).toEqual([])
    const dialog = host.querySelector('dialog[open]')!
    expect(dialog.querySelector('[data-price-change="raised"]')?.textContent).toContain('aggregator_post')
    expect(dialog.querySelector('[data-price-change="removed"]')?.textContent).toContain('sms:my')
    // without a default text price, any model that has no price of its own cannot be charged
    expect(dialog.querySelector('[data-no-default-price]')?.textContent).toContain('platform-text-v1')

    const confirm = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Publish now')!
    await act(async () => confirm.click())
    await settle()
    expect(posted).toMatchObject([{ action: 'publish', priceListId: id, reason: 'supplier raised' }])
    expect((await lists()).find((l) => l.id === id).status).toBe('PUBLISHED')
  })

  it('publishes only what the dialog listed', async () => {
    const id = (await post({ action: 'create', markupBps: 3000, note: 'edited meanwhile', copyFromInForce: true })).body.id as string
    await act(async () => root.unmount())
    host.remove()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(h(PriceListPanel, { locale: 'en' })))
    await settle()
    const draft = () => [...host.querySelectorAll('article')].find((a) => a.textContent?.includes('edited meanwhile'))!
    const form = draft().querySelector<HTMLFormElement>('form[aria-label="Publish version"]')!
    form.querySelector<HTMLInputElement>('input[name="reason"]')!.value = 'monthly prices'
    await act(async () => form.requestSubmit())
    await settle()

    // another administrator adds a price while the dialog is open
    expect((await post({ action: 'add_item', priceListId: id, kind: 'THIRD_PARTY', feeType: 'SMS', code: 'sms:sg', unitCost: '9' })).status).toBe(201)
    posted.length = 0
    const confirm = [...host.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Publish now') as HTMLButtonElement
    await act(async () => confirm.click())
    await settle()

    expect(posted).toHaveLength(1)
    expect((await lists()).find((l) => l.id === id).status).toBe('DRAFT')
    expect(draft().textContent).toContain('sms:sg')
    expect(draft().textContent).toContain('changed while you were reviewing')
  })
})
