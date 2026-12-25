// C8-02 / C8-06 / C8-08 证书任务：真实路由绑定与检查 → 平台角色任务 → 根脚本（假 nginx、假 certbot、临时目录，不发任何外部请求）。

import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTlsCertificateHelper } from '../../../packages/adapters/src/tls-certificate-helper.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { runSiteDomainCertificates } from '../../../packages/db-repositories/src/site-domain-certificates.ts'
import type { SiteDomainDnsResolver } from '../../../packages/db-repositories/src/site-domain-rollback.ts'
import { POST as verifySiteDomainRoute } from '../src/app/api/site/domains/[domainId]/verify/route'
import { DELETE as unbindSiteDomainRoute } from '../src/app/api/site/domains/[domainId]/route'
import { GET as listSiteDomainRoute, POST as bindSiteDomainRoute } from '../src/app/api/site/domains/route'
import { configureSiteApiRuntimeDeps } from '../src/app/api/site/runtime-config'
import { resetDefaultStorefrontPublishBundle, runPublishRelease } from '../src/server/editor-publish'
import { createHomeDraft } from '../src/server/pages'
import { certificateDaysLeft, hydrateCustomDomainItem } from '../src/app/site/domains/domain-rules'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const SCRIPT = new URL('../../../infra/deploy/waimao-cert.cjs', import.meta.url).pathname
const helperScript = createRequire(import.meta.url)(SCRIPT) as {
  run(argv: string[], config: Record<string, unknown>): { ok: boolean; reason?: string }
  allowedHostname(value: string): boolean
}

const ORIGIN = 'https://admin.neutral-host.test'
const id = (t: string, n: number) => `${t}8c60000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const A = { tenant: id('a', 1), site: id('a', 2), owner: id('a', 11), sales: id('a', 12), slug: 'alpha-cert', host: 'www.alpha-cert.com' }
const B = { tenant: id('b', 1), site: id('b', 2), owner: id('b', 11), slug: 'beta-cert', host: 'www.beta-cert.com' }

const PAGE: PageData = {
  root: { props: { title: 'Storefront', description: 'Verified industrial storefront.' } },
  content: [
    {
      type: 'Hero',
      props: { id: 'hero-1', _v: 1, headline: 'Storefront', subheadline: 'Direct export.', media: { kind: 'none' }, align: 'start' },
    },
    {
      type: 'InquiryForm',
      props: {
        id: 'inq-1',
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

function request(method: string, pathname: string, body?: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const params = (domainId: string) => ({ params: Promise.resolve({ domainId }) })

describe('C8 certificate job', () => {
  let fixture: TestDb
  let root = ''
  let jobDb: Db
  let dirs: { conf: string; live: string; static: string; control: string; log: string; wrapper: string; config: Record<string, unknown> }
  const domainIds = new Map<string, string>()
  /** what public DNS answers: 'right', 'wrong' or 'none' */
  let dns: 'right' | 'wrong' | 'none' = 'right'

  const resolver: SiteDomainDnsResolver = async ({ expected }) => ({
    probeAvailable: true,
    txtRecords: dns === 'none' ? [] : [dns === 'right' ? expected.txtRecordValue : 'something-else'],
    cnameRecords: dns === 'none' ? [] : [expected.cnameTarget],
    certificateStatus: 'UNAVAILABLE',
  })

  const as = (tenant: { tenant: string; owner: string }) => {
    sessionRef.current = { tenantId: tenant.tenant, userId: tenant.owner }
  }
  const bind = async (tenant: typeof B) => {
    as(tenant)
    const res = await bindSiteDomainRoute(request('POST', '/api/site/domains', { hostname: tenant.host, isPrimary: true }))
    const json = await res.json()
    expect(res.status, JSON.stringify(json)).toBeLessThan(300)
    domainIds.set(tenant.host, json.domain.id)
    return json.domain.id as string
  }
  const check = async (domainId: string) => (await verifySiteDomainRoute(request('POST', `/api/site/domains/${domainId}/verify`, {}), params(domainId))).json()
  const reload = async (tenant: typeof B) => {
    as(tenant)
    const json = await (await listSiteDomainRoute(request('GET', '/api/site/domains'))).json()
    return (json.domains as Array<Record<string, unknown>>).find((d) => d.hostname === tenant.host)
  }
  const row = async (host: string) =>
    (await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query(
        `SELECT d.status, d.ssl_status, d.failure_reason, d.provider_ref, (SELECT count(*)::int FROM edge_route e WHERE e.domain_id = d.id) AS routes
           FROM site_domain d WHERE d.hostname = $1`,
        [host],
      )).rows[0]
    })) as { status: string; ssl_status: string | null; failure_reason: string | null; provider_ref: string | null; routes: number }
  const runJob = (mode: string, helperCommand?: [string, ...string[]], now?: () => Date) =>
    writeFile(dirs.control, mode).then(() =>
      runSiteDomainCertificates({
        db: jobDb,
        helper: createTlsCertificateHelper(helperCommand ?? [process.execPath, dirs.wrapper]),
        resolver,
        staticRootDir: dirs.static,
        now,
      }),
    )
  let validTo = ''
  const commands = async () => (await readFile(dirs.log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
  const conf = (host: string) => path.join(dirs.conf, `waimao-cert-${host}.conf`)

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'c8-cert-'))
    const at = (name: string) => path.join(root, name)
    for (const name of ['conf', 'live', 'static', 'webroot']) await mkdir(at(name))
    // A throwaway self-signed certificate with 10 days left, so the helper reports a real expiry date
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '10', '-subj', '/CN=test', '-keyout', at('key.pem'), '-out', at('cert.pem')], { stdio: 'ignore' })
    validTo = new Date(new X509Certificate(await readFile(at('cert.pem'), 'utf8')).validTo).toISOString()
    // Fake nginx and certbot: they only read the control file, write into the temporary directories and log
    await writeFile(
      at('fake.cjs'),
      `const fs = require('node:fs'), path = require('node:path')
const [tool, ...args] = process.argv.slice(2)
const mode = fs.readFileSync(${JSON.stringify(at('control'))}, 'utf8')
fs.appendFileSync(${JSON.stringify(at('log'))}, [tool, ...args].join(' ') + '\\n')
const files = fs.readdirSync(${JSON.stringify(at('conf'))})
if (tool === 'nginx' && mode === 'nginx-broken' && files.some((f) => fs.readFileSync(path.join(${JSON.stringify(at('conf'))}, f), 'utf8').includes('beta'))) process.exit(1)
if (tool === 'certbot' && args[0] === 'certonly') {
  if (mode === 'challenge-fails') { console.error('Some challenges have failed.'); process.exit(1) }
  const dir = path.join(${JSON.stringify(at('live'))}, args[args.indexOf('--cert-name') + 1])
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(${JSON.stringify(at('cert.pem'))}, path.join(dir, 'fullchain.pem'))
}
if (tool === 'certbot' && args[0] === 'delete') fs.rmSync(path.join(${JSON.stringify(at('live'))}, args[args.indexOf('--cert-name') + 1]), { recursive: true, force: true })
`,
    )
    const fake = (tool: string) => [process.execPath, at('fake.cjs'), tool]
    const config = {
      nginx: fake('nginx'),
      reload: fake('reload'),
      certbot: fake('certbot'),
      confDir: at('conf'),
      liveDir: at('live'),
      webroot: at('webroot'),
      lockFile: at('lock'),
      upstream: 'http://127.0.0.1:3400',
    }
    await writeFile(
      at('helper.cjs'),
      `const { run } = require(${JSON.stringify(SCRIPT)})
console.log(JSON.stringify(run(process.argv.slice(2), ${JSON.stringify(config)})))
`,
    )
    dirs = { conf: at('conf'), live: at('live'), static: at('static'), control: at('control'), log: at('log'), wrapper: at('helper.cjs'), config }
    await writeFile(dirs.control, 'ok')

    fixture = await createTestDb({ files: loadMigrations(), cache: false })
    const adminDb = createEntryDb(fixture.appDriver, 'admin')
    jobDb = createEntryDb(fixture.appDriver, 'worker')
    getDbMock.mockResolvedValue(adminDb)
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', dirs.static)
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
    }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales@alpha-cert.example', 'Sales')`, [A.sales])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [A.tenant, A.sales])
    })
    as(A)
    const home = await createHomeDraft(adminDb, sessionRef.current!, A.site, 'en', PAGE)
    const published = await runPublishRelease(PAGE, 'en', { target: { siteId: A.site, pageId: home.pageId, expectedDraftVersion: 1 } })
    expect(published.ok, JSON.stringify(published)).toBe(true)
    // As deployed: the admin app has no platform role
    configureSiteApiRuntimeDeps({ staticRootDir: dirs.static, dnsResolver: resolver })
  }, 240_000)

  afterAll(async () => {
    configureSiteApiRuntimeDeps(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await fixture?.close()
    if (root) await rm(root, { recursive: true, force: true })
  }, 60_000)

  it('keeps the reason of a failed check after a reload, only for the own workspace and a role that manages domains', async () => {
    const domainId = await bind(A)
    dns = 'none'
    expect((await check(domainId)).verificationState).toBe('PENDING_DNS')
    expect(await reload(A)).toMatchObject({ status: 'PENDING_DNS', failureReason: null })

    dns = 'wrong'
    as(B)
    expect((await verifySiteDomainRoute(request('POST', `/api/site/domains/${domainId}/verify`, {}), params(domainId))).status).toBe(404)
    sessionRef.current = { tenantId: A.tenant, userId: A.sales }
    expect((await verifySiteDomainRoute(request('POST', `/api/site/domains/${domainId}/verify`, {}), params(domainId))).status).toBe(403)
    const call = (tenantId: string, userId: string) =>
      createEntryDb(fixture.appDriver, 'admin').asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) =>
        (await tx.query<{ ok: boolean }>(`SELECT c8_record_domain_failure($1::uuid, 'DNS_RECORD_MISMATCH') AS ok`, [domainId])).rows[0]?.ok,
      )
    expect(await call(B.tenant, B.owner)).toBe(false)
    expect(await call(A.tenant, A.sales)).toBe(false)
    expect(await row(A.host)).toMatchObject({ status: 'PENDING_DNS', failure_reason: null })

    as(A)
    expect((await check(domainId)).verificationState).toBe('FAILED')
    expect(await reload(A)).toMatchObject({ status: 'FAILED', failureReason: 'DNS_RECORD_MISMATCH' })

    dns = 'right'
    await check(domainId)
    expect(await row(A.host)).toMatchObject({ status: 'VERIFYING', failure_reason: null })
  })

  it('leaves the domain pending when the helper is not installed', async () => {
    const results = await runJob('ok', [path.join(root, 'no-such-helper')])
    expect(results).toEqual([{ hostname: A.host, outcome: 'deferred', reason: 'NOT_INSTALLED' }])
    expect(await row(A.host)).toMatchObject({ status: 'VERIFYING', ssl_status: 'PENDING', routes: 0 })
  })

  it('issues a certificate and only then marks the domain live, with its route', async () => {
    expect(await runJob('ok')).toEqual([{ hostname: A.host, outcome: 'issued' }])
    expect(await row(A.host)).toEqual({ status: 'ACTIVE', ssl_status: 'ACTIVE', failure_reason: null, provider_ref: 'waimao-cert', routes: 1 })
    expect(existsSync(path.join(dirs.static, 'routes', `${A.host}.json`))).toBe(true)
    const site = await readFile(conf(A.host), 'utf8')
    expect(site).toContain(`server_name ${A.host};`)
    expect(site).toContain('listen 443 ssl;')
    expect(site).toContain('/.well-known/acme-challenge/')
    expect((await commands()).some((c) => c.startsWith('certbot certonly') && c.includes(`-d ${A.host}`))).toBe(true)
    // Nothing more to do until the daily renewal check
    expect(await runJob('ok')).toEqual([])
    expect(await runJob('ok', undefined, () => new Date(Date.now() + 25 * 3600_000))).toEqual([{ hostname: A.host, outcome: 'renewed' }])
  })

  it('returns the certificate expiry to its own workspace only, and the page treats a passed date as expired', async () => {
    as(A)
    const issued = await reload(A)
    expect(issued).toMatchObject({ status: 'ACTIVE', certificateNotAfter: validTo })
    expect(certificateDaysLeft(validTo, new Date())).toBeLessThanOrEqual(10)

    as(B)
    const other = (await (await listSiteDomainRoute(request('GET', '/api/site/domains'))).json()) as { domains: Array<{ hostname: string }>; recentChecks: unknown[] }
    expect(JSON.stringify(other)).not.toContain(validTo)

    as(A)
    const item = issued as unknown as Parameters<typeof hydrateCustomDomainItem>[0]
    expect(hydrateCustomDomainItem(item)).toMatchObject({ sslStatus: 'ACTIVE', certificateNotAfter: validTo })
    expect(hydrateCustomDomainItem({ ...item, certificateNotAfter: '2000-01-01T00:00:00.000Z' })).toMatchObject({ sslStatus: 'EXPIRED' })
  })

  it('records a failed certificate with its reason, restores nginx, and waits before asking again', async () => {
    const domainId = await bind(B)
    const before = await readFile(conf(A.host), 'utf8')
    expect(await runJob('challenge-fails')).toEqual([{ hostname: B.host, outcome: 'failed', reason: 'CERTIFICATE_FAILED' }])
    expect(await row(B.host)).toMatchObject({ status: 'FAILED', failure_reason: 'CERTIFICATE_FAILED', ssl_status: 'FAILED', routes: 0 })
    expect(await readdir(dirs.conf)).toEqual([`waimao-cert-${A.host}.conf`])
    expect(await readFile(conf(A.host), 'utf8')).toBe(before)

    await check(domainId)
    expect(await row(B.host)).toMatchObject({ status: 'VERIFYING' })
    expect(await runJob('ok')).toEqual([])
    // After the pause: a broken nginx test is the server's problem, not the domain's
    const later = () => new Date(Date.now() + 2 * 3600_000)
    expect(await runJob('nginx-broken', undefined, later)).toEqual([{ hostname: B.host, outcome: 'deferred', reason: 'SERVER_CONFIG' }])
    expect(await row(B.host)).toMatchObject({ status: 'VERIFYING', failure_reason: null, ssl_status: 'PENDING' })
    expect(await readdir(dirs.conf)).toEqual([`waimao-cert-${A.host}.conf`])
  })

  it('removes the nginx site, certificate and route after the merchant unbinds', async () => {
    as(A)
    const domainId = domainIds.get(A.host)!
    const res = await unbindSiteDomainRoute(request('DELETE', `/api/site/domains/${domainId}`, { confirmHostname: A.host }), params(domainId))
    expect(res.status).toBe(200)
    expect(await runJob('ok')).toContainEqual({ hostname: A.host, outcome: 'removed' })
    expect(existsSync(conf(A.host))).toBe(false)
    expect(existsSync(path.join(dirs.live, `waimao-${A.host}`))).toBe(false)
    expect(existsSync(path.join(dirs.static, 'routes', `${A.host}.json`))).toBe(false)
    expect(await row(A.host)).toMatchObject({ status: 'REMOVED', provider_ref: null, routes: 0 })
  })

  it('the root helper refuses anything but issue and remove of a plain merchant hostname, one at a time', async () => {
    for (const bad of [
      'residential-agent.com', 'admin.residential-agent.com', 'localhost', 'a.local', '10.0.0.1', 'WWW.Example.com',
      'a.com;rm -rf /', 'a.com\nserver{', '../../etc/x.com', 'a.com/..', '*.shop.com', '$(id).com', '-a.com', 'a..com', `${'a.'.repeat(120)}com`,
    ]) {
      expect(helperScript.allowedHostname(bad), bad).toBe(false)
      expect(helperScript.run(['issue', bad], dirs.config)).toEqual({ ok: false, reason: 'INVALID_HOSTNAME' })
    }
    expect(helperScript.run(['renew', 'www.shop.com'], dirs.config)).toEqual({ ok: false, reason: 'USAGE' })
    expect(helperScript.run(['issue', 'www.shop.com', 'extra'], dirs.config)).toEqual({ ok: false, reason: 'USAGE' })
    await writeFile(path.join(root, 'lock'), String(process.pid))
    expect(helperScript.run(['issue', 'www.shop.com'], dirs.config)).toEqual({ ok: false, reason: 'BUSY' })
    await rm(path.join(root, 'lock'))
  })
})
