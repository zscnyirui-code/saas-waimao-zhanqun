// C8-06 没有证书服务商时：记录对上了也不许记成“签发中”。C8-05：按 NS 记录识别域名商。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { POST as verifyRoute } from '../src/app/api/site/domains/[domainId]/verify/route'
import { POST as bindRoute, GET as listRoute } from '../src/app/api/site/domains/route'
import { configureSiteApiRuntimeDeps } from '../src/app/api/site/runtime-config'

const dns = vi.hoisted(() => ({ txt: '', cname: '' }))
// Only the zone itself has NS records, as in real DNS
const zones: Record<string, string> = { 'cert-co.example': 'ada.ns.cloudflare.com', 'other-co.example': 'ns1.unknown-host.example' }
vi.mock('node:dns/promises', async (actual) => ({
  ...(await actual<typeof import('node:dns/promises')>()),
  resolveTxt: async () => [[dns.txt]],
  resolveCname: async () => [dns.cname],
  Resolver: class {
    async resolveNs(name: string) {
      if (zones[name]) return [zones[name]]
      throw Object.assign(new Error('no data'), { code: 'ENODATA' })
    }
  },
}))

const TENANT = 'c8060000-0000-4000-8000-000000000001'
const SITE = 'c8060000-0000-4000-8000-000000000002'
const OWNER = 'c8060000-0000-4000-8000-000000000011'
const getDb = vi.hoisted(() => vi.fn<() => Promise<Db>>())
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ({ tenantId: 'c8060000-0000-4000-8000-000000000001', userId: 'c8060000-0000-4000-8000-000000000011' }),
}))

const post = (pathname: string, body: unknown) =>
  new Request(`https://admin.neutral-host.test${pathname}`, {
    method: 'POST',
    headers: { Origin: 'https://admin.neutral-host.test', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb()
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'cert-co', 'Cert Co., Ltd.', '证书公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1, 'APPROVED', 'CN', 'cert-co', 'Cert Co., Ltd.', 'Rep', 'Shenzhen', now(), now(), now())`,
      [TENANT],
    )
    await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1`, [TENANT])
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@cert-co.example', 'Owner')`, [OWNER])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])`, [SITE, TENANT])
  })
}, 180_000)
afterAll(async () => {
  configureSiteApiRuntimeDeps(null)
  await fixture?.close()
})

it('matching records without a certificate provider are never recorded as issuing or active', async () => {
  // A platform database connection is present, so the check result is stored; DNS is the real resolver over stubbed lookups
  configureSiteApiRuntimeDeps({ systemDb: createEntryDb(fixture.appDriver, 'worker') })
  const bound = await (await bindRoute(post('/api/site/domains', { hostname: 'www.cert-co.example' }))).json()
  dns.txt = bound.domain.verification.txtRecordValue
  dns.cname = bound.domain.verification.cnameTarget
  const res = await (
    await verifyRoute(post(`/api/site/domains/${bound.domain.id}/verify`, {}), { params: Promise.resolve({ domainId: bound.domain.id }) })
  ).json()
  expect(res.domain).toMatchObject({ status: 'VERIFYING', sslStatus: 'PENDING', activatedAt: null })
  const row = await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query('SELECT status, ssl_status, ownership_verified_at IS NOT NULL AS owned FROM site_domain WHERE id = $1', [bound.domain.id])).rows[0]
  })
  expect(row).toEqual({ status: 'VERIFYING', ssl_status: 'PENDING', owned: true })
})

it('names the DNS provider from the NS records of the zone', async () => {
  await bindRoute(post('/api/site/domains', { hostname: 'shop.other-co.example' }))
  const listed = await (await listRoute(new Request('https://admin.neutral-host.test/api/site/domains'))).json()
  expect(Object.fromEntries(listed.domains.map((d: { hostname: string; dnsProvider: unknown }) => [d.hostname, d.dnsProvider]))).toEqual({
    'www.cert-co.example': { id: 'cloudflare', nameserver: 'ada.ns.cloudflare.com' },
    'shop.other-co.example': { id: null, nameserver: 'ns1.unknown-host.example' },
  })
})
