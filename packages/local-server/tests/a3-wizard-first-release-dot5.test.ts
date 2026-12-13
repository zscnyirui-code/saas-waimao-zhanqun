// A3-02/14 + C6-01: progress RPCs record synthetic checkpoints. The template,
// compile, local storage, route and buyer GET are real in-process implementations.
// No model generation, top-up, live publishing, database or browser is involved.
import { randomUUID } from 'node:crypto'
import { ONBOARDING_STEP_CODES, type OnboardingSessionState, type OnboardingStepCode } from '@platform/orchestration'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

function template(headline: string): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Expected registered home page blocks')
  return {
    root: { props: { title: headline } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('matches each resumed wizard to its own first release while a second owner pauses with a draft', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Use the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  let now = Date.parse('2026-12-13T09:00:00Z')
  const clock = () => new Date(now)
  const cluster = createLocalPlatformCluster({ now: clock })
  const { adapters, tenancy, orchestration, growthOps } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])

  async function prepare(slug: string, headline: string, unitMs: number) {
    const ip = '192.0.2.60'
    const otp = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const userId = 'owner-' + slug
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      ip,
      userId,
      tenantName: headline,
      tenantSlug: slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const domainHostname = slug + '.sites.neutral-host.test'
    const pageId = randomUUID()
    const ctx = () => tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
    function open() {
      const session = randomUUID()
      cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
      return async <T>(method: string, input: Record<string, unknown> = {}): Promise<T> => {
        const response = await cluster.fetch(
          new Request('https://admin.platform.local/api/rpc/' + method, {
            method: 'POST',
            headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
            body: JSON.stringify(input),
          }),
        )
        expect(response.status, method).toBe(200)
        const result = (await response.json()) as { ok: boolean; data: T }
        expect(result.ok).toBe(true)
        return result.data
      }
    }
    let rpc = open()
    const startedAtIso = clock().toISOString()
    const first = await rpc<OnboardingSessionState>('onboarding.startOrResume', { industryCode: 'lighting' })
    expect(first).toMatchObject({ tenantId, startedAtIso, currentStep: 'SELECT_INDUSTRY', publishedReleaseId: null })
    const durations: Record<string, number> = {}
    const steps: OnboardingStepCode[] = []
    async function advance(completedStep: OnboardingStepCode) {
      const elapsedMs = unitMs * (steps.length + 1)
      now += elapsedMs
      const state = await rpc<OnboardingSessionState>('onboarding.advanceStep', { completedStep, elapsedMs })
      steps.push(completedStep)
      durations[completedStep] = elapsedMs
      expect(state.completedSteps).toEqual(steps)
      expect(state.stepDurationMsByCode).toEqual(durations)
      return state
    }
    for (const code of ONBOARDING_STEP_CODES.slice(0, 6)) await advance(code)
    const initialData = template(headline)
    await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })
    const paused = await advance('GENERATE_SITE_DRAFT')
    expect(paused).toMatchObject({ tenantId, currentStep: 'PREVIEW_SAMPLE_GUARD', publishedReleaseId: null })
    const draft = cluster.editor.getPage(ctx(), pageId)
    expect(draft).toMatchObject({ tenantId, status: 'DRAFT', hasEverPublished: false, draftVersion: 1, locales: { en: initialData } })

    async function reopen(expected: OnboardingSessionState) {
      rpc = open()
      const actual = await rpc<OnboardingSessionState>('onboarding.startOrResume')
      expect(actual).toEqual({ ...expected, lastActiveAtIso: clock().toISOString() })
    }
    const pointer = () => adapters.edgeKv.resolveHost(domainHostname)
    async function continueDraft() {
      await reopen(paused)
      expect(cluster.editor.getPage(ctx(), pageId)).toStrictEqual(draft)
      expect(await pointer()).toBeNull()
    }
    async function publish() {
      await advance('PREVIEW_SAMPLE_GUARD')
      await advance('CONFIGURE_SUBDOMAIN')
      const ready = await advance('RUN_RELEASE_QA')
      expect(ready).toMatchObject({ currentStep: 'PUBLISH_FIRST_SITE', publishedReleaseId: null })
      orchestration.assertPublishAllowedFromWizard(tenantId)
      const receipt = await rpc<{ domainHostname: string; releaseId: string; storagePrefix: string }>('site.compileAndPublish', {
        domainHostname,
        industry: 'lighting',
      })
      expect(receipt).toMatchObject({ domainHostname, releaseId: expect.any(String), storagePrefix: expect.any(String) })
      const { releaseId, storagePrefix } = receipt
      const completed = await advance('PUBLISH_FIRST_SITE')
      expect(completed.completedSteps).toEqual(ONBOARDING_STEP_CODES)
      expect(completed).toMatchObject({ tenantId, startedAtIso, publishedReleaseId: releaseId })
      async function verify() {
        await reopen(completed)
        expect(await pointer()).toEqual({ hostname: domainHostname, tenantId, releaseId, storagePrefix })
        expect(cluster.editor.getPage(ctx(), pageId)).toMatchObject({ status: 'PUBLISHED', hasEverPublished: true, locales: { en: initialData } })
        const saved = await adapters.storage.getObject({ tenantId, path: storagePrefix + '/index.html' })
        if (!saved) throw new Error('Expected a stored home page under the receipt prefix')
        const buyer = await cluster.fetch(new Request('https://' + domainHostname + '/'))
        expect(buyer.status).toBe(200)
        const html = await buyer.text()
        expect(html).toEqual(new TextDecoder().decode(saved.body))
        expect(html.match(/<h1>[^<]*<\/h1>/g)).toEqual(['<h1>' + headline + '</h1>'])
        const events = growthOps.auditLedger.queryForTenant(tenantId)
        expect(events.filter((e) => e.action === 'onboarding.step_advanced').map((e) => e.safeMetadata.completedStep)).toEqual(ONBOARDING_STEP_CODES)
        expect(events.some((e) => e.action === 'model.gateway_invoked')).toBe(false)
      }
      return { releaseId, verify }
    }
    return { continueDraft, publish }
  }

  const amber = await prepare('amber-fixture', 'Amber workshop lights', 110)
  const blue = await prepare('blue-fixture', 'Blue studio lights', 230)
  const first = await amber.publish()
  await first.verify()
  now += 3_600_000
  await blue.continueDraft()
  const second = await blue.publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  await second.verify()
  await first.verify()
  expect(network).not.toHaveBeenCalled()
})
