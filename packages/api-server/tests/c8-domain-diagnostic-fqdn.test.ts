// C8-06 / A7-03: diagnostics for a named FQDN must not use the tenant-wide result.
// All registration, TXT acknowledgement, hosting and session state is in the local fixture.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('local diagnostics only')
    }),
  )
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T10:00:00Z') })
  const { adapters, siteEngine, tenancy } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.customDomain.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toStrictEqual(['builtin', 'builtin'])
  const sessions = new Map<string, SessionResolverResult>()
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  return async (label: string) => {
    const userId = randomUUID(),
      session = randomUUID(),
      ip = '192.0.2.14'
    const otp = await tenancy.requestLoginOtp({ email: label + '@fixture.test', ip })
    const {
      tenant: { id: tenantId },
    } = await tenancy.registerWithOtp({
      userId,
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: 'Fixture ' + label,
      tenantSlug: 'fixture-' + label,
      idempotencyKey: 'register-' + label,
    })
    sessions.set(session, { userId, tenantId })
    const call = (domainHostname?: string) =>
      api.handleAdminFetch(
        new Request('https://admin.fixture.test/api/rpc/diagnostics.run', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
          body: JSON.stringify({ domainHostname }),
        }),
      )
    async function item(response: Response) {
      expect(response.status).toBe(200)
      const { ok, data } = (await response.json()) as { ok: boolean; data: SelfServiceDiagnosticReport }
      expect(ok).toBe(true)
      expect(data.tenantId).toBe(tenantId)
      const domain = data.items.find((row) => row.check === 'DOMAIN_DNS_SSL')
      if (!domain) throw new Error('missing DOMAIN_DNS_SSL')
      return domain
    }
    const check = async (name?: string) => item(await call(name))
    const bind = async (hostname: string) => {
      const pending = await siteEngine.requestCustomDomain({ tenantId, trustLevel: 'T1', hostname })
      expect(pending.txtVerified).toBe(false)
      return async () => {
        const active = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [pending.txtRecordValue] })
        expect(active).toMatchObject({ tenantId, txtVerified: true, sslStatus: 'ACTIVE' })
        return active.hostname
      }
    }
    const platform = () => siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-' + label)
    const publish = () =>
      siteEngine.publishStaticRelease({
        tenantId,
        releaseId: 'fixture-release-' + label,
        trustLevel: 'T1',
        files: { 'index.html': { content: 'Fixture', contentType: 'text/html' } },
      })
    return { check, call, item, bind, platform, publish }
  }
}
const absolute = ' Catalog.Fixture.Test. '
const canonical = 'catalog.fixture.test'

it('matches the name used at registration before and after local TXT activation', async () => {
  const { bind, check } = await fixture()('birch')
  const activate = await bind(absolute)
  expect((await check(absolute)).healthy).toBe(false)
  expect((await check(canonical)).healthy).toBe(false)
  expect(await activate()).toBe(canonical)
  const ready = await check(canonical)
  expect(ready).toMatchObject({ healthy: true, fixSteps: [] })
  expect(await check(absolute)).toMatchObject({ healthy: true, fixSteps: [] })
})

it('keeps release guidance rather than customer TXT instructions for an allocated platform FQDN', async () => {
  const { bind, check, platform } = await fixture()('cedar')
  const host = platform()
  await (await bind(canonical))()
  expect((await check()).healthy).toBe(true)
  const named = await check(' ' + host.toUpperCase() + '. ')
  expect(named.healthy).toBe(false)
  expect(named.fixSteps.join(' ')).toMatch(/发布|挂接|挂载|上线|publish|attach/i)
  expect([named.summary, ...named.fixSteps].join(' ')).not.toMatch(/TXT|_cf-custom-hostname/i)
})

it('finds an attached platform FQDN once its synthetic release is ready', async () => {
  const { check, platform, publish } = await fixture()('maple')
  const host = platform()
  await publish()
  expect((await check(host)).healthy).toBe(true)
  expect(await check(host.toUpperCase() + '.')).toMatchObject({ healthy: true, fixSteps: [] })
})

it('does not turn malformed or unrelated names into the healthy default or another merchant’s binding', async () => {
  const merchant = fixture()
  const one = await merchant('hazel'),
    two = await merchant('willow')
  await (await one.bind(canonical))()
  const foreign = await (await two.bind('catalog.other.test'))()
  expect((await two.check(foreign)).healthy).toBe(true)
  const fallback = await one.check()
  expect(fallback.healthy).toBe(true)
  for (const name of [canonical + '..', '[' + canonical + ']', '.', foreign, foreign + '.', 'missing.fixture.test.']) {
    const response = await one.call(name)
    if (response.status === 200) expect((await one.item(response)).healthy, name).toBe(false)
    else expect([400, 404, 422]).toContain(response.status)
  }
  expect(await one.check()).toStrictEqual(fallback)
  expect(globalThis.fetch).not.toHaveBeenCalled()
})
