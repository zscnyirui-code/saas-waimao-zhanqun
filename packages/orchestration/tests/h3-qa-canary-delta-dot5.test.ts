// H3-05/07 + C6-02/03: the caller records QA outcomes explicitly, without
// model responses, automatic signal collection, live traffic or a rollout.

import { randomUUID } from 'node:crypto'
import { REQUIRED_LEGAL_DOCS, runSiteReleaseQa } from '@platform/guards'
import { coreRegistry } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

type Draft = 'clean' | 'duplicate-title' | 'removed-destination'

function inspect(draft: Draft) {
  const homeId = randomUUID()
  const aboutId = randomUUID()
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  const page = (id: string, type: string, route: string, title: string, content: unknown[] = []) => ({
    id,
    type,
    route,
    document: { schemaVersion: 1, locales: { en: { root: { props: { title } }, content } } },
  })
  const button = {
    type: 'CtaBanner',
    props: { id: 'tour', _v: 1, headline: 'Tour our studio', action: { label: 'About us', link: { kind: 'page', pageId: aboutId } } },
  }
  const pages = [
    page(homeId, 'HOME', '/', 'Studio Lamps', [button]),
    page(randomUUID(), 'CONTACT', '/contact', 'Contact'),
    page(privacyPageId, 'PRIVACY', '/privacy', 'Privacy'),
    page(termsPageId, 'TERMS', '/terms', 'Terms'),
    page(randomUUID(), 'NOT_FOUND', '/404', 'Page not found'),
  ]
  if (draft !== 'removed-destination') pages.push(page(aboutId, 'ABOUT', '/about', draft === 'duplicate-title' ? 'Studio Lamps' : 'About our studio'))
  const settings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en'],
    header: { logo: null, nav: [], languageSwitcher: false, inquiryButton: { enabled: true, label: { en: 'Inquiry' } } },
    footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Studio Lamps' }, social: [], aiNotice: false },
    contact: { email: 'sales@studio.example' },
    seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Lighting' } },
    analytics: {},
  }
  const qa = runSiteReleaseQa({
    profile: 'NORMAL',
    today: '2026-12-13',
    site: { settings, pages },
    blockRegistry: coreRegistry,
    facts: new Map(),
    allowedDomains: ['studio.example'],
    acceptedLegalDocs: new Set(REQUIRED_LEGAL_DOCS),
    formDeliveryProbeOk: true,
  })
  return { qa, homeId, aboutId }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('distinguishes title warnings from broken links in the canary comparison at and above five percentage points', () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Local QA reports only')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T12:00:00Z') })
  const { adapters, promptEval } = runtime
  expect(adapters.profile).toBe('local')
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const release = vi.spyOn(runtime.siteEngine, 'publishStaticRelease')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const taskKey = 'site.copy'
  const bucket = (tenantId: string) => promptEval.selectCanaryVariant({ tenantId, taskKey, canaryPercent: 25 })

  // Fixed sample sizes, not a traffic distribution estimate. One site per synthetic tenant.
  const tenants = Array.from({ length: 160 }, (_, i) => 'qa-lamps-' + i)
  const control = tenants.filter((id) => bucket(id) === 'control').slice(0, 20)
  const canary = tenants.filter((id) => bucket(id) === 'canary').slice(0, 21)
  expect(control).toHaveLength(20)
  expect(canary).toHaveLength(21)
  expect(new Set([...control, ...canary]).size).toBe(41)

  function record(tenantId: string, draft: Draft) {
    const { qa, homeId, aboutId } = inspect(draft)
    expect(qa.profile).toBe('NORMAL')
    if (draft === 'removed-destination') {
      expect(qa.passed).toBe(false)
      expect(qa.blockers).toMatchObject([
        {
          code: 'broken_link',
          severity: 'blocker',
          pointer: '/pages/' + homeId + '/document/locales/en/content/0/props/action/link',
          message: expect.stringContaining(aboutId),
        },
      ])
    } else {
      expect(qa.passed).toBe(true)
      expect(qa.blockers).toEqual([])
    }
    if (draft === 'duplicate-title') {
      expect(qa.warnings).toHaveLength(2)
      for (const id of [homeId, aboutId])
        expect(qa.warnings).toContainEqual(
          expect.objectContaining({
            code: 'duplicate_page_title',
            severity: 'warning',
            pointer: '/pages/' + id + '/document/locales/en/root/props/title',
          }),
        )
    } else expect(qa.warnings).toEqual([])

    // Keep merchant edits and feedback constant. Only the actual QA decision can move this delta.
    promptEval.recordQualitySignal(taskKey, { tenantId, variant: bucket(tenantId), editDistanceRatio: 0, dissatisfied: false, gateBlocked: !qa.passed })
  }

  const compare = () => promptEval.compareCanarySignals(taskKey)
  for (const id of control) record(id, 'clean')
  expect(compare()).toMatchObject({ controlCount: 20, canaryCount: 0, canaryRolloutAllowed: false, reason: expect.stringContaining('样本不足') })
  const [warning, ...others] = canary
  if (!warning) throw new Error('Missing canary tenant')
  record(warning, 'duplicate-title')
  expect(compare()).toMatchObject({ controlCount: 20, canaryCount: 1, gateBlockRateDelta: 0, canaryRolloutAllowed: true })

  for (const id of others.slice(0, 18)) record(id, 'clean')
  const [missingPage, anotherMissingPage] = others.slice(18)
  if (!missingPage || !anotherMissingPage) throw new Error('Missing canary boundary examples')
  record(missingPage, 'removed-destination')
  expect(compare()).toMatchObject({
    controlCount: 20,
    canaryCount: 20,
    gateBlockRateDelta: 1 / 20,
    avgEditRatioDelta: 0,
    dissatisfiedRateDelta: 0,
    canaryRolloutAllowed: true,
  })
  record(anotherMissingPage, 'removed-destination')
  const report = compare()
  expect(report).toMatchObject({
    controlCount: 20,
    canaryCount: 21,
    gateBlockRateDelta: 2 / 21,
    avgEditRatioDelta: 0,
    dissatisfiedRateDelta: 0,
    canaryRolloutAllowed: false,
  })
  expect(report.reason).toContain('闸门拦截率')
  expect(report.reason).not.toContain('商户修改幅度')
  expect(report.reason).not.toContain('不满意率')
  expect(compare()).toStrictEqual(report)
  expect(model).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
  expect(mail).not.toHaveBeenCalled()
  expect(external).not.toHaveBeenCalled()
})
