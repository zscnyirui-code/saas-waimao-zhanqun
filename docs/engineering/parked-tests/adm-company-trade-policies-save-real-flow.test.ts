// @vitest-environment node
// B3-02 /content/company: a merchant can record loading ports, the sample policy, the warranty and the after-sales service.
// Real route handlers and database (PGlite); only the session source and the database factory are substituted.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { act, createElement } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { PUT as savePaymentMethods } from '@/app/api/company/trade-terms/payment-methods/route'
import * as termsRoute from '@/app/api/company/trade-terms/route'
import { GET as readIncoterms, PUT as saveIncoterms } from '@/app/api/merchant/company/trade-terms/incoterms/route'

const ORIGIN = 'https://merchant.neutral-host.test'
const TERMS = '/api/company/trade-terms'
const saveTerms = (termsRoute as { PUT?: (request: Request) => Promise<Response> }).PUT

type Policies = { ports: string[] | null; samplePolicy: string | null; warranty: string | null; afterSales: string | null }
const EMPTY: Policies = { ports: null, samplePolicy: null, warranty: null, afterSales: null }
const FILLED: Policies = {
  ports: ['Ningbo', 'Shanghai'],
  samplePolicy: 'Samples ship in 5 working days, buyer pays freight.',
  warranty: '24 months on the driver',
  afterSales: 'Spare parts are shipped with the next order.',
}
const KEPT = { incoterms: ['FOB', 'CIF'], payment_methods: ['T/T'] }
const STORED = {
  ...KEPT,
  ports: FILLED.ports,
  sample_policy: FILLED.samplePolicy,
  warranty: FILLED.warranty,
  after_sales: FILLED.afterSales,
}

let tdb: TestDb
type Member = { tenantId: string; userId: string }

async function workspace(role = 'OWNER', terms: object = KEPT): Promise<Member> {
  const member = { tenantId: randomUUID(), userId: randomUUID() }
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Fixture Co', '示例', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [member.tenantId, `policies-${member.tenantId.slice(0, 8)}`],
    )
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [member.userId, `${member.userId}@neutral-host.test`, role])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [member.tenantId, member.userId, role])
    await tx.query('INSERT INTO company_profile (tenant_id, trade_terms) VALUES ($1, $2::jsonb)', [member.tenantId, JSON.stringify(terms)])
  })
  return member
}

const stored = (tenantId: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const profile = await tx.query<{ terms: Record<string, unknown> }>('SELECT trade_terms AS terms FROM company_profile WHERE tenant_id = $1', [tenantId])
    const audit = await tx.query<{ actor_id: string }>('SELECT actor_id FROM audit_log WHERE tenant_id = $1', [tenantId])
    return { terms: profile.rows[0]?.terms, audit: audit.rows }
  })

async function put(body: unknown, origin = ORIGIN): Promise<Response> {
  expect(saveTerms, 'PUT /api/company/trade-terms must exist').toBeTypeOf('function')
  return (saveTerms as NonNullable<typeof saveTerms>)(
    new Request(ORIGIN + TERMS, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  )
}

beforeAll(async () => {
  tdb = await createTestDb()
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(tdb.db)
})

describe('PUT /api/company/trade-terms', () => {
  it('stores the four terms for this workspace only, keeps the other terms, and a replay changes nothing', async () => {
    const a = await workspace()
    const b = await workspace()
    currentSession.mockResolvedValue(a)

    const res = await put({ expected: EMPTY, terms: FILLED })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toMatchObject({ changed: true })
    const written = await stored(a.tenantId)
    expect(written.terms).toEqual(STORED)
    expect(written.audit.length).toBeGreaterThan(0)
    expect(new Set(written.audit.map((row) => row.actor_id))).toEqual(new Set([a.userId]))
    expect(await (await termsRoute.GET()).json()).toEqual({ tradeTerms: STORED })

    const replay = await put({ expected: EMPTY, terms: FILLED })
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ changed: false })
    expect(await stored(a.tenantId)).toEqual(written)

    expect(await stored(b.tenantId)).toEqual({ terms: KEPT, audit: [] })
    currentSession.mockResolvedValue({ tenantId: b.tenantId, userId: a.userId })
    const foreign = await put({ expected: EMPTY, terms: FILLED })
    expect(foreign.status).toBe(403)
    expect(await stored(b.tenantId)).toEqual({ terms: KEPT, audit: [] })
  })

  it('refuses a stale form as a whole: nothing of it is stored', async () => {
    const member = await workspace('OWNER', { ...KEPT, warranty: '12 months' })
    currentSession.mockResolvedValue(member)
    const res = await put({ expected: EMPTY, terms: FILLED })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict' })
    expect(await stored(member.tenantId)).toEqual({ terms: { ...KEPT, warranty: '12 months' }, audit: [] })
  })

  it('clears a term the merchant empties', async () => {
    const member = await workspace('EDITOR', STORED)
    currentSession.mockResolvedValue(member)
    const res = await put({ expected: FILLED, terms: { ...FILLED, ports: null, warranty: null } })
    expect(res.status).toBe(200)
    expect((await stored(member.tenantId)).terms).toEqual({ ...KEPT, sample_policy: FILLED.samplePolicy, after_sales: FILLED.afterSales })
  })

  it('refuses a role without fact.manage write, a missing session, another origin and malformed terms', async () => {
    const viewer = await workspace('VIEWER')
    currentSession.mockResolvedValue(viewer)
    const denied = await put({ expected: EMPTY, terms: FILLED })
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ code: 'forbidden' })
    expect(await stored(viewer.tenantId)).toEqual({ terms: KEPT, audit: [] })

    currentSession.mockResolvedValue(null)
    expect((await put({ expected: EMPTY, terms: FILLED })).status).toBe(401)

    const owner = await workspace()
    currentSession.mockResolvedValue(owner)
    expect((await put({ expected: EMPTY, terms: FILLED }, 'https://elsewhere.test')).status).toBe(403)
    const malformed = await put({ expected: EMPTY, terms: { ...FILLED, ports: ['  '] } })
    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toEqual({ code: 'invalid_input' })
    expect(await stored(owner.tenantId)).toEqual({ terms: KEPT, audit: [] })
  })
})

describe('/content/company trade terms form', () => {
  it('lets the merchant type the four terms and shows them again after saving and reopening', async () => {
    const member = await workspace()
    currentSession.mockResolvedValue(member)
    const setup = builtinEnvironments['happy-dom'].setupVM
    if (!setup) throw new Error('Expected a DOM fixture')
    const env = await setup({ happyDOM: { url: `${ORIGIN}/content/company` } })
    const unmount: (() => void)[] = []
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const request = new Request(new URL(input, ORIGIN), init)
        if (request.method !== 'GET') request.headers.set('origin', ORIGIN)
        const key = `${request.method} ${new URL(request.url).pathname}`
        if (key === `GET ${TERMS}`) return termsRoute.GET()
        if (key === `PUT ${TERMS}` && saveTerms) return saveTerms(request)
        if (key === `PUT ${TERMS}/payment-methods`) return savePaymentMethods(request)
        if (key === 'GET /api/merchant/company/trade-terms/incoterms') return readIncoterms(request)
        if (key === 'PUT /api/merchant/company/trade-terms/incoterms') return saveIncoterms(request)
        return Response.json({ code: 'not_found' }, { status: 404 })
      })
      const { createRoot } = await import('react-dom/client')
      const { CompanyStoryTradeTermsWorkbench } = await import('@/app/content/company/company-workbench')

      const open = async () => {
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        unmount.push(() => root.unmount())
        await act(async () => root.render(createElement(CompanyStoryTradeTermsWorkbench, { locale: 'en' })))
        await act(async () => {
          await vi.waitFor(() => expect(host.querySelector('[data-action="save-trade-terms"]')).not.toBeNull(), { timeout: 5000 })
        })
        return host
      }
      const field = (host: HTMLElement, name: string) => {
        const el = host.querySelector<HTMLTextAreaElement>(`textarea[name="${name}"]`)
        expect(el, `the trade terms form has a "${name}" field`).not.toBeNull()
        return el as HTMLTextAreaElement
      }

      const typed = {
        ports: 'Ningbo\nShanghai',
        samplePolicy: FILLED.samplePolicy as string,
        warranty: FILLED.warranty as string,
        afterSales: FILLED.afterSales as string,
      }
      const host = await open()
      for (const [name, value] of Object.entries(typed)) {
        const el = field(host, name)
        expect(el.value).toBe('')
        expect(el.labels?.length || el.getAttribute('aria-label'), `"${name}" is labelled`).toBeTruthy()
        await act(async () => {
          Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')?.set?.call(el, value)
          el.dispatchEvent(new dom.Event('input', { bubbles: true }))
        })
      }
      await act(async () => host.querySelector<HTMLButtonElement>('[data-action="save-trade-terms"]')?.click())
      await act(async () => {
        await vi.waitFor(() => expect(host.querySelector('[data-trade-terms-status="saved"]')).not.toBeNull(), { timeout: 5000 })
      })
      expect((await stored(member.tenantId)).terms).toEqual(STORED)

      const reopened = await open()
      for (const [name, value] of Object.entries(typed)) expect(field(reopened, name).value).toBe(value)
    } finally {
      await act(async () => {
        for (const close of unmount) close()
      })
      vi.unstubAllGlobals()
      await env.teardown()
    }
  })
})
