// C7-09 / I1-03 / I2-03: what Ops decides reaches the public site at once, without the merchant publishing again.
// Real Ops routes write to PGlite; the real storefront server serves releases published to a static root beforehand.
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { buildDemoCompileInput } from '../../../apps/renderer/src/demo-site.ts'
import { writeCompiledReleaseToStaticRoot } from '../../../apps/renderer/src/release-writer.ts'
import { startStorefrontServer } from '../../../apps/storefront-worker/src/server-runtime.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as enforce } from '../src/app/api/ops/enforcement/route'
import { POST as resolveReport } from '../src/app/api/ops/reports/[reportId]/resolve/route'
import { POST as govern } from '../src/app/api/ops/tenants/[tenantId]/status/route'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-takedown-public-site-test-secret-001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f440000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const OTHER = uid(2)
const SITE = uid(11)
const OTHER_SITE = uid(12)
const ADMIN = uid(21)
const SECOND = uid(22)
const OWNER = uid(31)
const HOST = 'frozen-lamp.sites.neutral-host.test'
const OWN_DOMAIN = 'www.frozen-lamp.example'
const OTHER_HOST = 'quiet-lamp.sites.neutral-host.test'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb
let staticRoot: string
let server: Awaited<ReturnType<typeof startStorefrontServer>>

const rows = async <T>(sql: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows as T[]
  })

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asAdmin = () => signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')
const asSecond = () => signIn(SECOND, 'second@platform.test', 'OPERATIONS')

const json = (url: string, body: unknown) =>
  new Request(`${ORIGIN}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) })
let keySeq = 0
const key = () => `takedown-test-key-${String(++keySeq).padStart(6, '0')}`
async function status(operation: string, extra: Record<string, unknown> = {}) {
  const res = await govern(json(`/api/ops/tenants/${TENANT}/status`, { operation, reason: 'Public site test', idempotencyKey: key(), ...extra }), {
    params: Promise.resolve({ tenantId: TENANT }),
  })
  const text = await res.text()
  expect(res.status, text).toBe(200)
  return (JSON.parse(text).data ?? JSON.parse(text)) as { tenant: { siteStatus: string; siteFreezeActive?: boolean } }
}
async function enforcement(body: Record<string, unknown>) {
  const res = await enforce(json('/api/ops/enforcement', { reason: 'Public site test', idempotencyKey: key(), ...body }))
  expect(res.status, await res.clone().text()).toBe(200)
}
const pendingAction = async (type: string) =>
  (await rows<{ id: string }>(`SELECT id FROM staff_action WHERE status = 'PENDING_REVIEW' AND action_type = '${type}'`))[0]?.id

let ipSeq = 0
function call(host: string, pathname: string, body?: unknown): Promise<{ status: number; body: string }> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      new URL(pathname, server.url),
      {
        method: payload === undefined ? 'GET' : 'POST',
        // one address per call keeps the form's per-address limit out of this test
        headers: {
          host,
          'x-real-ip': `198.51.${(++ipSeq >> 8) % 256}.${ipSeq % 256}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json', origin: `https://${host}` }),
        },
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => {
          text += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

let inquirySeq = 0
const inquire = (host: string) => {
  inquirySeq += 1
  return call(host, '/_api/inquiry', {
    name: 'Buyer',
    email: `buyer${inquirySeq}@example.invalid`,
    message: 'Please quote 500 pieces of the desk lamp.',
    consent: true,
    turnstileToken: 'sandbox-pass',
    idempotencyKey: `inq-takedown-${String(inquirySeq).padStart(8, '0')}`,
  })
}
const inquiryCount = async (tenantId: string) => (await rows(`SELECT id FROM inquiry WHERE tenant_id = '${tenantId}'`)).length

async function expectOnline(host: string, tenantId: string) {
  expect((await call(host, '/')).status).toBe(200)
  const before = await inquiryCount(tenantId)
  const sent = await inquire(host)
  expect(sent.status, sent.body).toBeLessThan(300)
  expect(await inquiryCount(tenantId)).toBe(before + 1)
}

async function expectDown(statusCode: 451 | 503) {
  const before = await inquiryCount(TENANT)
  for (const host of [HOST, OWN_DOMAIN]) {
    for (const pathname of ['/', '/zh-CN/', '/robots.txt']) {
      const page = await call(host, pathname)
      expect(page.status, `${host}${pathname}`).toBe(statusCode)
      expect(page.body).not.toContain('/_api/inquiry')
    }
    expect((await inquire(host)).status).toBe(statusCode)
    expect((await call(host, '/_api/subscribe', { email: 'a@example.invalid', consent: true })).status).toBe(statusCode)
  }
  expect(await inquiryCount(TENANT)).toBe(before)
  await expectOnline(OTHER_HOST, OTHER)
}

const siteStatus = async () => (await rows<{ site_status: string }>(`SELECT site_status FROM tenant WHERE id = '${TENANT}'`))[0]?.site_status

async function freezeSite() {
  await asAdmin()
  await enforcement({ operation: 'request_freeze', tenantId: TENANT, policyCode: 'FRAUD', merchantNotice: 'Frozen while the report is checked.' })
  await asSecond()
  await enforcement({ operation: 'approve', staffActionId: await pendingAction('SITE_FREEZE') })
}
async function liftFreeze() {
  const [action] = await rows<{ id: string }>(`SELECT id FROM enforcement_action WHERE kind = 'SITE_FREEZE' AND status = 'ACTIVE'`)
  await enforcement({ operation: 'lift', actionId: action?.id })
}

async function publish(tenantId: string, releaseId: string, hostname: string) {
  const demo = buildDemoCompileInput()
  await writeCompiledReleaseToStaticRoot({
    staticRootDir: staticRoot,
    tenantId,
    releaseId,
    hostname,
    compileInput: { ...demo, tenantId, releaseId, baseUrl: `https://${hostname}`, trustLevel: 'T1', servingState: 'NORMAL' },
  })
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${TENANT}', 'frozen-lamp', 'Frozen Lamp Co.', 'Frozen', 'MY', 'lighting', '1.0', 'ACTIVE'),
      ('${OTHER}', 'quiet-lamp', 'Quiet Lamp Co.', 'Quiet', 'VN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name) VALUES
      ('${ADMIN}', 'admin@platform.test', 'Admin One'), ('${SECOND}', 'second@platform.test', 'Ops Two'), ('${OWNER}', 'owner@lamp.example', 'Owner');
    INSERT INTO staff_account(user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${SECOND}', 'OPERATIONS');
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE');
    INSERT INTO site(id, tenant_id, default_locale, locales, status) VALUES
      ('${SITE}', '${TENANT}', 'en', ARRAY['en'], 'LIVE'), ('${OTHER_SITE}', '${OTHER}', 'en', ARRAY['en'], 'LIVE');
    RESET ROLE;
  `)
  staticRoot = mkdtempSync(path.join(tmpdir(), 'takedown-'))
  await publish(TENANT, 'rel-frozen-1', HOST)
  await publish(TENANT, 'rel-frozen-1', OWN_DOMAIN)
  await publish(OTHER, 'rel-quiet-1', OTHER_HOST)
  server = await startStorefrontServer({
    port: 0,
    env: { APP_PROFILE: 'local' },
    staticRootDir: staticRoot,
    pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') },
  })
}, 180_000)

afterAll(async () => {
  await server?.close()
  await tdb?.close()
  if (staticRoot) rmSync(staticRoot, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('Ops enforcement and the public site', () => {
  it('serves both sites, and a warning changes nothing', async () => {
    await expectOnline(HOST, TENANT)
    await expectOnline(OWN_DOMAIN, TENANT)
    await expectOnline(OTHER_HOST, OTHER)
    await asAdmin()
    await enforcement({ operation: 'warn', tenantId: TENANT, policyCode: 'OTHER', merchantNotice: 'Please correct the lamp description.' })
    await expectOnline(HOST, TENANT)
  })

  it('emergency takedown takes pages and writes down, restore brings them back', async () => {
    await asAdmin()
    await status('EMERGENCY_OFFLINE')
    await expectDown(503)
    // the merchant's owner hears of it in the bell and by mail; the other tenant hears nothing
    expect(
      await rows(`SELECT n.tenant_id, n.user_id, d.channel, d.status FROM notification n
                    JOIN notification_delivery d ON d.notification_id = n.id WHERE n.event_type = 'site.suspended'`),
    ).toEqual([{ tenant_id: TENANT, user_id: OWNER, channel: 'EMAIL', status: 'QUEUED' }])
    await status('EMERGENCY_RESTORE')
    await expectOnline(HOST, TENANT)
    await expectOnline(OWN_DOMAIN, TENANT)
  })

  it('an approved site freeze takes it down, lifting brings it back', async () => {
    await asAdmin()
    await enforcement({ operation: 'request_freeze', tenantId: TENANT, policyCode: 'FRAUD', merchantNotice: 'Frozen while the report is checked.' })
    await expectOnline(HOST, TENANT)
    await asSecond()
    await enforcement({ operation: 'approve', staffActionId: await pendingAction('SITE_FREEZE') })
    await expectDown(451)
    // a release written while frozen carries the frozen state; it must not outlive the freeze
    const demo = buildDemoCompileInput()
    await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: TENANT,
      releaseId: 'rel-frozen-2',
      hostname: HOST,
      compileInput: { ...demo, tenantId: TENANT, releaseId: 'rel-frozen-2', baseUrl: `https://${HOST}`, trustLevel: 'T1', servingState: 'FROZEN_ABUSE' },
    })
    await publish(TENANT, 'rel-frozen-1', OWN_DOMAIN)
    const [action] = await rows<{ id: string }>(`SELECT id FROM enforcement_action WHERE kind = 'SITE_FREEZE'`)
    await enforcement({ operation: 'lift', actionId: action?.id })
    await expectOnline(HOST, TENANT)
    await expectOnline(OWN_DOMAIN, TENANT)
  })

  it('a suspended tenant stays off the web even after Restore site online, until unfrozen', async () => {
    await asAdmin()
    await status('REQUEST_FREEZE', { freezeKind: 'TENANT_FREEZE' })
    await asSecond()
    await status('APPROVE_FREEZE', { staffActionId: await pendingAction('TENANT_FREEZE') })
    await expectDown(503)
    await status('EMERGENCY_RESTORE')
    await expectDown(503)
    await status('UNFREEZE')
    await expectOnline(HOST, TENANT)
    await expectOnline(OWN_DOMAIN, TENANT)
  })

  it('Restore site online does not lift an active site freeze', async () => {
    await freezeSite()
    await status('EMERGENCY_OFFLINE')
    const restored = await status('EMERGENCY_RESTORE')
    expect(restored.tenant).toMatchObject({ siteStatus: 'FROZEN', siteFreezeActive: true })
    await expectDown(451)
    await liftFreeze()
    await expectOnline(HOST, TENANT)
    await expectOnline(OWN_DOMAIN, TENANT)
  })

  it('lifting a freeze does not undo a takedown, from the tenant page or from an abuse report', async () => {
    await freezeSite()
    await status('EMERGENCY_OFFLINE')
    await liftFreeze()
    await expectDown(503)
    await status('EMERGENCY_RESTORE')
    await expectOnline(HOST, TENANT)

    // the other order: taken down first, frozen afterwards
    await status('EMERGENCY_OFFLINE')
    await freezeSite()
    await liftFreeze()
    await expectDown(503)
    await status('EMERGENCY_RESTORE')
    await expectOnline(HOST, TENANT)

    await freezeSite()
    const report = uid(101)
    await tdb.admin.exec(`
      SET ROLE app_platform;
      SELECT set_config('app.staff_id', '${ADMIN}', false), set_config('app.access_reason', 'test fixture', false);
      INSERT INTO abuse_report(id, tenant_id, source, category, target_url, description)
      VALUES ('${report}', '${TENANT}', 'STAFF', 'FRAUD', 'https://${HOST}/', 'Reported fraud on this site');
      RESET app.staff_id;
      RESET app.access_reason;
      RESET ROLE;
    `)
    await asAdmin()
    const res = await resolveReport(
      json(`/api/ops/reports/${report}/resolve`, {
        nextStatus: 'ACTIONED',
        reason: 'Confirmed fraud',
        resolutionNote: 'Taken offline',
        emergencyOfflineTenant: true,
      }),
      { params: Promise.resolve({ reportId: report }) },
    )
    expect(res.status, await res.clone().text()).toBe(200)
    await liftFreeze()
    expect(await siteStatus()).toBe('OFFLINE')
    await expectDown(503)
    await status('EMERGENCY_RESTORE')
    await expectOnline(HOST, TENANT)
  })

  it('keeps a freeze requested from the tenant page through takedown and restore, until Unfreeze', async () => {
    await asAdmin()
    await status('REQUEST_FREEZE', { freezeKind: 'SITE_FREEZE' })
    await asSecond()
    await status('APPROVE_FREEZE', { staffActionId: await pendingAction('SITE_FREEZE') })
    await status('EMERGENCY_OFFLINE')
    await status('EMERGENCY_RESTORE')
    await expectDown(451)
    await status('EMERGENCY_OFFLINE')
    await status('UNFREEZE')
    await expectDown(503)
    await status('EMERGENCY_RESTORE')
    await expectOnline(HOST, TENANT)
  })

  it('records a freeze requested on the enforcement page and approved from the tenant page, so it can be lifted', async () => {
    await asAdmin()
    await enforcement({ operation: 'request_freeze', tenantId: TENANT, policyCode: 'FRAUD', merchantNotice: 'Approved from the tenant page.' })
    await asSecond()
    await status('APPROVE_FREEZE', { staffActionId: await pendingAction('SITE_FREEZE') })
    await expectDown(451)
    const [action] = await rows<{ id: string; merchant_notice: string }>(
      `SELECT id, merchant_notice FROM enforcement_action WHERE tenant_id = '${TENANT}' AND kind = 'SITE_FREEZE' AND status = 'ACTIVE'`,
    )
    expect(action?.merchant_notice).toBe('Approved from the tenant page.')
    expect(await rows(`SELECT user_id FROM notification WHERE dedupe_key = 'enforcement.issued:${action?.id}'`)).toEqual([{ user_id: OWNER }])
    await enforcement({ operation: 'lift', actionId: action?.id })
    await expectOnline(HOST, TENANT)
  })

  it('offers Unfreeze on the tenant page for a freeze that has no enforcement record', async () => {
    await asAdmin()
    await status('REQUEST_FREEZE', { freezeKind: 'SITE_FREEZE' })
    await asSecond()
    const approved = await status('APPROVE_FREEZE', { staffActionId: await pendingAction('SITE_FREEZE') })
    for (const locale of ['en', 'zh-CN']) {
      const html = renderToStaticMarkup(
        h(TenantDetailWorkbench, {
          tenantId: TENANT,
          locale,
          liveDetail: { connected: true, detail: { tenant: approved.tenant, edgeRoutes: [], pendingActions: [], recentAuditLogs: [] } },
        } as never),
      )
      expect(html).toContain('data-ops-action="unfreeze-site"')
    }
    const after = await status('UNFREEZE')
    expect(after.tenant).toMatchObject({ unrecordedSiteFreeze: false })
    await expectOnline(HOST, TENANT)
  })
})
