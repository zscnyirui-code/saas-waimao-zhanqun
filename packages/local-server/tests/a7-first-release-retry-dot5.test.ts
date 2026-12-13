// A7-03 / A3-02: first publish has no previous release to fall back to.
// Local wizard milestones are synthetic. Only the first in-memory upload fails;
// the editor, publish RPC, self-service advice, edge route and buyer Worker are real local calls.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { ONBOARDING_STEP_CODES, type OnboardingSessionState, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const label = 'studio-lamps'
const domainHostname = label + '.sites.neutral-host.test'
const headline = 'Studio lighting kits'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps an interrupted first release unpublished and clears platform routing advice only after a same-name retry', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('In-process only')
  })
  vi.stubGlobal('fetch', outbound)
  let now = Date.parse('2026-12-13T10:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { tenancy, adapters, siteEngine, orchestration, growthOps } = cluster.runtime
  const { storage, edgeKv } = adapters
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.customDomain.sandbox).toBe(true)
  expect([storage.impl, edgeKv.impl]).toEqual(['builtin', 'builtin'])

  const userId = randomUUID()
  const identity = { email: 'owner@studio-lamps.test', ip: '192.0.2.74' }
  async function localChallenge() {
    const challenge = await tenancy.requestLoginOtp(identity)
    return { userId, ip: identity.ip, challengeId: challenge.challengeId, code: challenge.codeForLocalDevOnly ?? '' }
  }
  const registration = await tenancy.registerWithOtp({
    ...(await localChallenge()),
    tenantName: 'Studio Lamps',
    tenantSlug: label,
    idempotencyKey: 'register-studio-lamps',
  })
  const tenantId = registration.tenant.id
  async function open(sessionTokenHash: string) {
    const principal = await adapters.auth.verifySession(sessionTokenHash)
    if (!principal) throw new Error('Local merchant session not established')
    expect(principal).toEqual({ userId, tenantId })
    const session = randomUUID()
    cluster.registerAdminBearerToken(session, { ...principal, locale: 'zh-CN' })
    return async <T>(method: string, input: object = {}, status = 200): Promise<T> => {
      const result = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/' + method, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      )
      expect(result.status, method).toBe(status)
      const body = (await result.json()) as { ok: true; data: T } | { ok: false; error: T }
      expect(body.ok).toBe(status === 200)
      return body.ok ? body.data : body.error
    }
  }
  let rpc = await open(registration.sessionTokenHash)
  const initial = await rpc<OnboardingSessionState>('onboarding.startOrResume', { industryCode: 'lighting' })
  const pageId = randomUUID()
  const hero = coreRegistry.get('Hero'),
    form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing home template')
  const initialData: PageData = {
    root: { props: { title: headline } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
  let ready = initial
  for (const completedStep of ONBOARDING_STEP_CODES.slice(0, -1)) {
    if (completedStep === 'GENERATE_SITE_DRAFT') {
      await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
    }
    now += 1500
    ready = await rpc<OnboardingSessionState>('onboarding.advanceStep', { completedStep, elapsedMs: 1500 })
  }
  expect(ready).toMatchObject({ currentStep: 'PUBLISH_FIRST_SITE', completedSteps: ONBOARDING_STEP_CODES.slice(0, -1), publishedReleaseId: null })
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  const draft = cluster.editor.getPage(ctx, pageId)
  expect(draft).toMatchObject({ status: 'DRAFT', hasEverPublished: false, locales: { en: initialData } })
  const buyer = () => cluster.fetch(new Request('https://' + domainHostname + '/'))
  const publish = { domainHostname, industry: 'lighting' }
  const allocation = vi.spyOn(siteEngine, 'allocatePlatformSubdomain')
  const routes = vi.spyOn(edgeKv, 'putRoute')
  const upload = vi.spyOn(storage, 'putObject').mockRejectedValueOnce(new AppError('external_unavailable', 'Temporary local storage fault'))
  orchestration.assertPublishAllowedFromWizard(tenantId)
  expect(await rpc('site.compileAndPublish', publish, 503)).toMatchObject({ code: 'external_unavailable' })
  expect(allocation).toHaveReturnedWith(domainHostname)
  expect(allocation).toHaveBeenCalledBefore(upload)
  expect(upload).toHaveBeenCalledTimes(1)
  const failed = upload.mock.calls[0]?.[0]
  if (!failed) throw new Error('Expected a rejected first upload')
  expect(failed.tenantId).toBe(tenantId)
  expect(failed.path.startsWith('releases/' + tenantId + '/')).toBe(true)
  expect(await storage.getObject({ tenantId, path: failed.path })).toBeNull()

  now += 600_000
  const login = await tenancy.loginWithOtp({ ...(await localChallenge()), tenantId })
  rpc = await open(login.sessionTokenHash)
  const resumed = await rpc<OnboardingSessionState>('onboarding.startOrResume')
  expect(resumed).toEqual({ ...ready, lastActiveAtIso: new Date(now).toISOString() })
  expect(cluster.editor.getPage(login.context, pageId)).toStrictEqual(draft)
  expect(await edgeKv.resolveHost(domainHostname)).toBeNull()
  const missing = await buyer()
  expect(missing.status).toBe(404)
  expect(await missing.text()).not.toContain(headline)

  async function diagnose(mounted: boolean) {
    for (const input of [{}, { domainHostname }]) {
      const report = await rpc<SelfServiceDiagnosticReport>('diagnostics.run', input)
      expect(report.tenantId).toBe(tenantId)
      const item = report.items.find((x) => x.check === 'DOMAIN_DNS_SSL')
      if (!item) throw new Error('Missing domain diagnostic')
      expect(item.healthy).toBe(mounted)
      if (mounted) {
        expect(item.summary).toContain(domainHostname)
        expect(item.fixSteps).toEqual([])
      } else {
        expect(item.fixSteps.join(' ')).toMatch(/发布|挂接|挂载|publish|attach/i)
        expect([item.summary, ...item.fixSteps].join(' ')).not.toMatch(/TXT|_cf-custom-hostname/i)
      }
    }
  }
  await diagnose(false)
  expect(routes).not.toHaveBeenCalled()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(await edgeKv.resolveHost(domainHostname)).toBeNull()
  expect(await rpc('onboarding.startOrResume')).toEqual(resumed)

  orchestration.assertPublishAllowedFromWizard(tenantId)
  const receipt = await rpc<{ releaseId: string; domainHostname: string; storagePrefix: string }>('site.compileAndPublish', publish)
  const { releaseId, storagePrefix } = receipt
  expect(receipt).toMatchObject({ domainHostname, releaseId: expect.any(String), storagePrefix: 'releases/' + tenantId + '/' + releaseId })
  expect(failed.path.startsWith(storagePrefix + '/')).toBe(false)
  const finished = await rpc<OnboardingSessionState>('onboarding.advanceStep', { completedStep: 'PUBLISH_FIRST_SITE', elapsedMs: 1700 })
  expect(finished).toMatchObject({ startedAtIso: initial.startedAtIso, completedSteps: ONBOARDING_STEP_CODES, publishedReleaseId: releaseId })
  expect(await rpc('onboarding.startOrResume')).toEqual(finished)
  expect(cluster.editor.getPage(login.context, pageId)).toMatchObject({ status: 'PUBLISHED', hasEverPublished: true, locales: { en: initialData } })
  const pointer = { hostname: domainHostname, tenantId, releaseId, storagePrefix }
  expect(await edgeKv.resolveHost(domainHostname)).toEqual(pointer)
  const attached = routes.mock.calls.length
  expect(attached).toBeGreaterThan(0)
  await diagnose(true)
  expect(routes).toHaveBeenCalledTimes(attached)
  expect(await edgeKv.resolveHost(domainHostname)).toEqual(pointer)
  const page = await buyer()
  expect(page.status).toBe(200)
  const html = await page.text()
  const saved = await storage.getObject({ tenantId, path: storagePrefix + '/index.html' })
  if (!saved) throw new Error('Missing retried home page')
  expect(html).toBe(new TextDecoder().decode(saved.body))
  expect(html.match(/<h1>[^<]*<\/h1>/g)).toEqual(['<h1>' + headline + '</h1>'])
  const events = growthOps.auditLedger.queryForTenant(tenantId)
  expect(events.filter((e) => e.action === 'onboarding.step_advanced').map((e) => e.safeMetadata.completedStep)).toEqual(ONBOARDING_STEP_CODES)
  expect(outbound).not.toHaveBeenCalled()
})
