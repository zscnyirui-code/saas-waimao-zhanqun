// @vitest-environment happy-dom
// Batch 33 round 2: what step 1 shows ticked is what gets stored, also after choosing the business type.
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ refresh: vi.fn(), session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as generate } from '@/app/api/onboarding/generate/route'
import { POST as changePack } from '@/app/api/onboarding/industry-pack/route'
import { POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as startSession } from '@/app/api/onboarding/session/route'
import { POST as remember } from '@/app/api/onboarding/wizard/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { IndustryPackChoice } from '@/app/onboarding/industry-pack-choice'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { runPublishRelease } from '@/server/editor-publish'
import { readIndustryPackChoice } from '@/server/industry-pack-choice'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { readWizardState } from '@/server/onboarding-wizard'
import { loadHomeDraft } from '@/server/pages'

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  '/api/onboarding/industry-pack': changePack,
  '/api/onboarding/markets': saveMarkets,
  '/api/onboarding/session': startSession,
  '/api/onboarding/wizard': remember,
  '/api/onboarding/generate': generate,
}

function post(url: string, body?: string): Promise<Response> {
  const route = ROUTES[url]
  if (!route) return Promise.resolve(Response.json({ code: 'not_found' }, { status: 404 }))
  const request = new Request(`http://admin.test${url}`, { method: 'POST', body })
  // happy-dom drops Origin from a Request's own headers
  Object.defineProperty(request, 'headers', { value: new Headers({ origin: 'http://admin.test', 'content-type': 'application/json' }) })
  return route(request)
}

const uid = (n: number) => `34000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('onboarding step 1 keeps the choices', () => {
  let tdb: TestDb
  let root: Root | null = null
  let host: HTMLDivElement
  const rows = <T>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  // a workspace as sign-up leaves it: an industry pack, no business type and no progress record
  async function fresh(n: number) {
    const shop = { tenantId: uid(n), userId: uid(n + 1) }
    await rows(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Fresh Lighting', '新', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, `fresh-${n}`],
    )
    await rows('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `o${n}@fresh.test`])
    await rows("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await rows('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    return shop
  }

  async function open() {
    const saved = await readWizardState(createEntryDb(tdb.appDriver, 'admin'), env.session as never)
    await act(async () => root?.unmount())
    host?.remove()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(OnboardingWizard, { locale: 'en', saved })))
  }
  const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)?.click())
  const ticked = (attr: string) => [...host.querySelectorAll<HTMLInputElement>(`[${attr}]`)].filter((x) => x.checked).map((x) => x.getAttribute(attr))
  const stored = async (tenantId: string) =>
    (
      await rows<{ target_markets: string[]; site_locales: string[]; locales: string[] }>(
        `SELECT s.target_markets, s.site_locales, w.locales FROM onboarding_session s JOIN site w ON w.tenant_id = s.tenant_id WHERE s.tenant_id = $1`,
        [tenantId],
      )
    )[0]
  const onStep = (step: string) =>
    vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector(`[data-onboarding-step="${step}"]`)).toBeTruthy()
    }, 15_000)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => post(url, init?.body as string | undefined))
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    host?.remove()
  })

  it('Next without a business type stays and says so next to that choice', async () => {
    env.session = await fresh(10)
    await open()
    await click('[data-onboarding-action="next"]')
    await onStep('industry')
    const alert = host.querySelector('[data-onboarding-model-missing]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.closest('fieldset')?.querySelector('[data-onboarding-adopt-model]')).toBeTruthy()
  }, 60_000)

  it('a market ticked before the industry is changed stays ticked', async () => {
    env.session = await fresh(50)
    const db = createEntryDb(tdb.appDriver, 'admin')
    const page = async () => {
      const [saved, choice] = [await readWizardState(db, env.session as never), await readIndustryPackChoice(db, env.session as never)]
      if (!choice) throw new Error('no industry choice')
      return h(
        AppRouterContext.Provider,
        { value: { refresh: env.refresh } as never },
        h(OnboardingWizard, { locale: 'en', saved, directory: h(IndustryPackChoice, { locale: 'en', choice }) }),
      )
    }
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const first = await page()
    await act(async () => root?.render(first))
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    await click('[data-onboarding-market-code="VN"]')
    await click('input[name="industry-pack"]:not(:checked)')
    await click('[data-action="change-industry-pack"]')
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(env.refresh).toHaveBeenCalled()
    }, 15_000)
    expect(reload).not.toHaveBeenCalled()
    reload.mockRestore()
    // the refreshed page arrives as new props
    const next = await page()
    await act(async () => root?.render(next))
    expect(ticked('data-onboarding-market-code')).toEqual(['DE', 'US', 'VN'])
    expect(host.querySelector<HTMLButtonElement>('[data-action="change-industry-pack"]')?.textContent).toBe('Change industry')
  }, 60_000)

  it('a market ticked before the business type stays, Next stores what is shown, and the first publish holds both languages', async () => {
    const shop = await fresh(20)
    env.session = shop
    await open()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    await click('[data-onboarding-market-code="VN"]')
    await click('[data-onboarding-adopt-model="oem"]')
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-onboarding-adopt-model]')).toBeNull()
    }, 15_000)
    expect(reload).not.toHaveBeenCalled()
    expect(ticked('data-onboarding-market-code')).toEqual(['DE', 'US', 'VN'])
    await click('[data-onboarding-action="next"]')
    await onStep('upload')
    expect(await stored(shop.tenantId)).toEqual({ target_markets: ['DE', 'US', 'VN'], site_locales: ['en', 'zh-CN'], locales: ['en', 'zh-CN'] })
    // back on step 1 the stored choice shows, not the defaults
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Previous')?.click())
    expect(ticked('data-onboarding-market-code')).toEqual(['DE', 'US', 'VN'])
    reload.mockRestore()

    expect((await post('/api/onboarding/wizard', JSON.stringify({ theme: 'technical' }))).status).toBe(200)
    const made = await post(
      '/api/onboarding/generate',
      JSON.stringify({ scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' }),
    )
    expect(made.status).toBe(201)
    const db = createEntryDb(tdb.appDriver, 'admin')
    const draft = await loadHomeDraft(db, shop, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    const files: string[] = []
    const storefrontTarget = {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, unknown> }) => {
          files.push(...Object.keys(input.files))
          return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget
    const result = await runPublishRelease(draft.page, 'en', {
      target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
      storefrontTarget,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    expect(requiredBlockIdsOf(draft.page).length).toBeGreaterThan(0)
    expect(files.some((file) => file.startsWith('zh-CN/'))).toBe(true)
    expect(files).toContain('index.html')
  }, 90_000)

  it('leaving the shown defaults alone still stores them, and a reload shows them', async () => {
    const shop = await fresh(30)
    env.session = shop
    expect((await post('/api/onboarding/wizard', JSON.stringify({ businessType: 'brand' }))).status).toBe(200)
    await open()
    await click('[data-onboarding-action="next"]')
    await onStep('upload')
    expect(await stored(shop.tenantId)).toEqual({ target_markets: ['DE', 'US'], site_locales: ['en', 'zh-CN'], locales: ['en', 'zh-CN'] })
    await open()
    await click('[data-onboarding-action="next"]')
    expect(await stored(shop.tenantId)).toMatchObject({ target_markets: ['DE', 'US'] })
  }, 60_000)
})
