import { randomUUID } from 'node:crypto'
import { resolveAppProfile } from '@platform/adapters'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function publishStore(cluster: LocalPlatformCluster, name: string, ip: string) {
  const host = name + '.sites.neutral-host.test'
  const { tenancy } = cluster.runtime
  const otp = await tenancy.requestLoginOtp({ email: 'owner@' + name + '.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: name + '-owner',
    tenantName: name,
    tenantSlug: name,
    idempotencyKey: name + '-registration',
    ip,
  })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
  async function rpc(procedure: string, body: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, procedure).toBe(200)
    const result = await response.json()
    expect(result, procedure).toMatchObject({ ok: true })
    return result
  }
  const headline = name + ' workshop lights'
  const initialData: PageData = {
    root: { props: { title: name } },
    content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline, media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  const release = await rpc('site.compileAndPublish', { domainHostname: host, industry: 'lighting' })
  expect(release).toMatchObject({ data: { domainHostname: host, releaseId: expect.any(String) } })
  const home = await cluster.fetch(new Request('https://' + host + '/'))
  expect(home.status).toBe(200)
  expect(home.headers.get('set-cookie')).toBeNull()
  expect(await home.text()).toContain(headline)

  // Send the actual buyer API request. A plain page GET is not an analytics beacon.
  async function visit(userAgent: string, socialPostId?: string) {
    const response = await cluster.fetch(
      new Request('https://' + host + '/_api/pageview', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': userAgent },
        body: JSON.stringify({ pathname: '/', socialPostId }),
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    return response.json()
  }
  async function checkDigest(totalVisits: number, socialAttributedVisits: number, botFilteredCount: number) {
    const result = await rpc('analytics.weeklyDigest', {})
    expect(result).toMatchObject({ data: { tenantId: tenant.id, totalVisits, socialAttributedVisits, botFilteredCount } })
  }
  return { visit, checkDigest, tenantId: tenant.id }
}

it('G1 → G4: buyer pageview receipts reach only the matching admin digest and roll off by UTC date without another beacon', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external fetch in local analytics test')
  })
  vi.stubGlobal('fetch', network)
  expect(resolveAppProfile()).toBe('local')
  let instant = '2026-12-01T23:59:59.999Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(instant) })
  expect(cluster.runtime.adapters.mail.sandbox).toBe(true)
  const a = await publishStore(cluster, 'amber-lights', '192.0.2.50')
  const b = await publishStore(cluster, 'blue-lights', '192.0.2.51')
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.checkDigest(0, 0, 0)
  await b.checkDigest(0, 0, 0)

  const browser = 'Mozilla/5.0 Chrome/126.0 Safari/537.36'
  expect(await a.visit(browser, 'demo-post')).toMatchObject({ ok: true, counted: true })
  await a.checkDigest(1, 1, 0)
  await b.checkDigest(0, 0, 0)
  instant = '2026-12-02T00:00:00.000Z'
  expect(await a.visit(browser)).toMatchObject({ ok: true, counted: true })
  expect(await a.visit('Googlebot/2.1', 'demo-post')).toMatchObject({ ok: true, counted: false })
  expect(await b.visit(browser)).toMatchObject({ ok: true, counted: true })
  await a.checkDigest(2, 1, 1)
  await b.checkDigest(1, 0, 0)

  instant = '2026-12-07T23:59:59.999Z'
  await a.checkDigest(2, 1, 1)
  instant = '2026-12-08T00:00:00.000Z'
  await a.checkDigest(1, 0, 1)
  await b.checkDigest(1, 0, 0)
  instant = '2026-12-09T00:00:00.000Z'
  await a.checkDigest(0, 0, 0)
  await b.checkDigest(0, 0, 0)
  expect(network).not.toHaveBeenCalled()
})
