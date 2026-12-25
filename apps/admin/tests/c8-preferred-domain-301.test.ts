// C8-07 首选域：真实绑定 + 核验 + 发布后，买家站点服务把同一租户的其余主机名 301 到首选域。
// 证书状态由测试注入（生产未接证书服务商，域名到不了 ACTIVE）。

import { mkdtemp, rm } from 'node:fs/promises'
import { get } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { readPublicPreferredHostname } from '../../../packages/db-repositories/src/public-inquiry-target-read.ts'
import { POST as verifySiteDomainRoute } from '../src/app/api/site/domains/[domainId]/verify/route'
import { POST as bindSiteDomainRoute } from '../src/app/api/site/domains/route'
import { configureSiteApiRuntimeDeps } from '../src/app/api/site/runtime-config'
import { resetDefaultStorefrontPublishBundle, runPublishRelease } from '../src/server/editor-publish'
import { createHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const ORIGIN = 'https://admin.neutral-host.test'
// Loaded at run time: the storefront server is type checked by its own package
const STOREFRONT_SERVER = new URL('../../storefront-worker/src/server-runtime.ts', import.meta.url).pathname
const id = (t: string, n: number) => `${t}8c70000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const A = { tenant: id('a', 1), site: id('a', 2), owner: id('a', 11), slug: 'alpha-pref', custom: 'www.alpha-pref.example', apex: 'alpha-pref.example' }
const B = { tenant: id('b', 1), site: id('b', 2), owner: id('b', 11), slug: 'beta-pref', custom: 'www.beta-pref.example' }
const platform = (slug: string) => `${slug}.sites.neutral-host.test`

function buildHomePage(headline: string, staffFactId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} verified industrial storefront.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-site-api-1',
          _v: 1,
          headline,
          subheadline: 'Direct B2B export manufacturing.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-site-api-1',
          _v: 1,
          title: 'Factory Capacity',
          items: [{ label: 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-site-api-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process business contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

function post(pathname: string, body: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('C8-07 preferred domain 301', () => {
  let fixture: TestDb
  let root = ''
  let server: { readonly port: number; close(): Promise<void> }

  const visit = (host: string, pathname = '/') =>
    new Promise<{ status: number; location: string | undefined }>((resolve, reject) => {
      get({ host: '127.0.0.1', port: server.port, path: pathname, headers: { host } }, (res) => {
        res.resume()
        resolve({ status: res.statusCode ?? 0, location: res.headers.location })
      }).on('error', reject)
    })

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'c8-preferred-'))
    fixture = await createTestDb({ files: loadMigrations(), cache: false })
    const adminDb = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(adminDb)
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    resetDefaultStorefrontPublishBundle()

    for (const t of [A, B]) {
      await fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, 'Export Co., Ltd.', '出口公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [t.tenant, t.slug],
        )
        await tx.query(
          `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
           VALUES ($1, 'APPROVED', 'CN', $2, 'Export Co., Ltd.', 'Rep', 'Shenzhen', now(), now(), now())`,
          [t.tenant, t.slug],
        )
        await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1`, [t.tenant])
        await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')`, [t.owner, `owner@${t.slug}.example`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [t.tenant, t.owner])
        await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])`, [t.site, t.tenant])
      })
      const session = { tenantId: t.tenant, userId: t.owner }
      sessionRef.current = session
      const repos = createPgDatabaseRepositories(adminDb)
      const draft = await repos.createDraftFactInDb({
        ...session,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'employee_count',
        origin: 'OWNER_INPUT',
        value: { t: 'number', n: 320 },
      })
      const fact = (await repos.confirmFactInDb({ tenantId: t.tenant, actor: { type: 'USER', id: t.owner }, factId: draft.id })).confirmed.id
      const page = buildHomePage(`${t.slug} storefront`, fact)
      const home = await createHomeDraft(adminDb, session, t.site, 'en', page)
      const published = await runPublishRelease(page, 'en', { target: { siteId: t.site, pageId: home.pageId, expectedDraftVersion: 1 } })
      expect(published.ok, JSON.stringify(published)).toBe(true)
    }

    // Only tenant A binds a domain and makes it the preferred one
    sessionRef.current = { tenantId: A.tenant, userId: A.owner }
    configureSiteApiRuntimeDeps({
      systemDb: createEntryDb(fixture.appDriver, 'worker'),
      staticRootDir: root,
      dnsResolver: async ({ expected }) => ({
        probeAvailable: true,
        txtRecords: [expected.txtRecordValue],
        cnameRecords: [expected.cnameTarget],
        certificateStatus: 'ACTIVE',
      }),
    })
    for (const [hostname, isPrimary] of [
      [A.custom, true],
      [A.apex, false],
    ] as const) {
      const bound = await (await bindSiteDomainRoute(post('/api/site/domains', { hostname, isPrimary }))).json()
      const verified = await (
        await verifySiteDomainRoute(post(`/api/site/domains/${bound.domain.id}/verify`, {}), {
          params: Promise.resolve({ domainId: bound.domain.id }),
        })
      ).json()
      expect(verified.verificationState).toBe('ACTIVE')
    }

    const { startStorefrontServer } = await import(STOREFRONT_SERVER)
    server = await startStorefrontServer({
      staticRootDir: root,
      env: { APP_PROFILE: 'local' },
      pgEdge: { edgeDb: createEntryDb(fixture.appDriver, 'edge') },
    })
  }, 240_000)

  afterAll(async () => {
    await server?.close()
    configureSiteApiRuntimeDeps(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await fixture?.close()
    if (root) await rm(root, { recursive: true, force: true })
  }, 60_000)

  it('redirects the platform subdomain once, keeping path and query, and serves the preferred host', async () => {
    expect(await visit(platform(A.slug), '/products?utm_source=x&q=led')).toEqual({
      status: 301,
      location: `https://${A.custom}/products?utm_source=x&q=led`,
    })
    expect(await visit(A.custom)).toEqual({ status: 200, location: undefined })
    expect(await visit(A.apex, '/about')).toEqual({ status: 301, location: `https://${A.custom}/about` })
  })

  it('leaves the other tenant alone', async () => {
    expect(await visit(platform(B.slug))).toEqual({ status: 200, location: undefined })
    const edge = createEntryDb(fixture.appDriver, 'edge')
    const lookup = (tenantId: string, hostname: string) =>
      readPublicPreferredHostname(edge, { tenantId, hostname, platformSiteRootDomain: 'sites.neutral-host.test' })
    expect(await lookup(A.tenant, platform(A.slug))).toBe(A.custom)
    // a brand site of the same tenant keeps its own address, and B's context never learns A's domain
    expect(await lookup(A.tenant, platform('alpha-brand'))).toBeNull()
    expect(await lookup(B.tenant, platform(A.slug))).toBeNull()
  })

  it('stops redirecting when the merchant turns the preference off', async () => {
    sessionRef.current = { tenantId: A.tenant, userId: A.owner }
    expect((await bindSiteDomainRoute(post('/api/site/domains', { hostname: A.custom, isPrimary: false }))).status).toBe(200)
    expect(await visit(platform(A.slug))).toEqual({ status: 200, location: undefined })
  })
})
