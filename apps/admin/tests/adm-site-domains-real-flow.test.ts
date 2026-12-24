// Page item #117 /site/domains on the real `admin` database entry (no platform role): platform subdomain and its state,
// add a domain, records survive a reload, a DNS check that finds nothing says so, refusal for another workspace and for
// sales, removal. Only the DNS answer is stubbed; no provider activates the domain.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }) }))
vi.mock('node:dns/promises', () => ({
  resolveTxt: async () => Promise.reject(Object.assign(new Error('no data'), { code: 'ENODATA' })),
  resolveCname: async () => Promise.reject(Object.assign(new Error('not found'), { code: 'ENOTFOUND' })),
}))

import { DELETE as remove } from '@/app/api/site/domains/[domainId]/route'
import { POST as verify } from '@/app/api/site/domains/[domainId]/verify/route'
import { POST as bind, GET as list } from '@/app/api/site/domains/route'

const ORIGIN = 'https://admin.neutral-host.test'
const HOST = 'www.factory-one.com'
const A = { tenantId: '11700000-0000-4000-8000-00000000000a', userId: '11700000-0000-4000-8000-0000000000a1' }
const B = { tenantId: '11700000-0000-4000-8000-00000000000b', userId: '11700000-0000-4000-8000-0000000000b1' }
const SALES = { tenantId: A.tenantId, userId: '11700000-0000-4000-8000-0000000000a2' }

describe('#117 custom domains', () => {
  let tdb: TestDb
  const req = (method: string, body?: unknown) =>
    new Request(`${ORIGIN}/api/site/domains`, {
      method,
      headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  const of = (domainId: string) => ({ params: Promise.resolve({ domainId }) })
  const snapshot = async () => (await list(req('GET'))).json()

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'merchants.test-root.com')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}','a@x.test','a'), ('${B.userId}','b@x.test','b'), ('${SALES.userId}','s@x.test','s')`,
      )
      await tx.query(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES
          ('${A.tenantId}','alpha','Alpha','甲','CN'), ('${B.tenantId}','bravo','Bravo','乙','CN')`)
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES
          ('${A.tenantId}','${A.userId}','OWNER'), ('${B.tenantId}','${B.userId}','OWNER'), ('${A.tenantId}','${SALES.userId}','SALES')`)
      await tx.query(`INSERT INTO site (tenant_id) VALUES ('${A.tenantId}'), ('${B.tenantId}')`)
      // custom domains need approved enterprise verification (T1)
      for (const [i, id] of [A.tenantId, B.tenantId].entries()) {
        await tx.query(
          `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
           VALUES ($1, 'APPROVED', 'CN', $2, 'Factory', 'Rep', 'Addr', now(), now(), now())`,
          [id, `91440000999900011${i}`],
        )
        await tx.query("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1", [id])
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('owner adds, reloads, checks, and removes; others are refused', async () => {
    ctx.session = A
    const first = await snapshot()
    expect(first, JSON.stringify(first)).toHaveProperty('platformSite')
    expect(first.platformSite).toEqual({ hostname: 'alpha.merchants.test-root.com', liveVersion: null })

    const added = await bind(req('POST', { hostname: HOST }))
    expect(added.status).toBe(201)
    const id = (await added.json()).domain.id as string
    const [row] = (await snapshot()).domains
    expect(row).toMatchObject({ hostname: HOST, status: 'PENDING_DNS', activatedAt: null })
    expect(row.verification).toMatchObject({ txtRecordName: `_platform-verify.${HOST}`, cnameTarget: 'edge.merchants.test-root.com' })

    const checked = await (await verify(req('POST', {}), of(id))).json()
    expect(checked).toMatchObject({
      probeExecuted: true,
      verificationState: 'PENDING_DNS',
      dnsFindings: { txtFound: false, cnameFound: false, lookupFailed: false },
      domain: { status: 'PENDING_DNS', activatedAt: null },
    })

    // Another workspace cannot take, see or remove it
    ctx.session = B
    expect((await bind(req('POST', { hostname: HOST }))).status).toBe(409)
    expect((await snapshot()).domains).toEqual([])
    expect((await remove(req('DELETE', {}), of(id))).status).toBe(404)

    ctx.session = SALES
    expect((await list(req('GET'))).status).toBe(403)
    expect((await bind(req('POST', { hostname: 'sales.factory-one.com' }))).status).toBe(403)
    expect((await verify(req('POST', {}), of(id))).status).toBe(403)
    expect((await remove(req('DELETE', {}), of(id))).status).toBe(403)

    ctx.session = A
    expect((await remove(req('DELETE', { confirmHostname: HOST }), of(id))).status).toBe(200)
    expect((await snapshot()).domains).toEqual([])
  })
})
