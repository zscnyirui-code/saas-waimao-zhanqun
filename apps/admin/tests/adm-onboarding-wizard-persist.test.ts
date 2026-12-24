// @vitest-environment node
// ADMIN #66: what a new owner enters in /onboarding is stored, read back after a reload, ends in draft pages, and is
// invisible to other workspaces. Real handlers, migrations and `admin` database entry.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { POST as generate } from '@/app/api/onboarding/generate/route'
import { POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as addSource } from '@/app/api/onboarding/sources/route'
import { POST as remember } from '@/app/api/onboarding/wizard/route'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { readWizardState } from '@/server/onboarding-wizard'

const ORIGIN = 'https://admin.neutral-host.test'
const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
  handler(
    new Request(`${ORIGIN}/api/onboarding`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('#66 onboarding wizard persistence', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, status) VALUES ($1, $1 || ' Lighting Sdn Bhd', $1, 'MY', 'ONBOARDING') RETURNING id`,
          [slug],
        )
        const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id])
        who[slug] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('keeps step, style, material and draft across a reload, for this workspace only', async () => {
    const acme = who.acme
    const other = who.other
    if (!acme || !other) throw new Error('seed')
    env.session = acme
    const db = createEntryDb(tdb.appDriver, 'admin')

    expect((await post(addSource, { kind: 'website_url', url: 'https://old.acme.example' })).status).toBe(201)
    expect((await post(remember, { theme: 'architectural' })).status).toBe(200)
    expect((await post(generate, { scheme: 'B', theme: 'architectural', builtinThemeId: 'lighting-architectural', locale: 'en' })).status).toBe(201)

    const saved = await readWizardState(db, acme)
    expect(saved).toMatchObject({ theme: 'architectural' })
    expect(saved.sources.map((s) => s.url)).toEqual(['https://old.acme.example'])
    expect(saved.pages).toEqual(expect.arrayContaining(['/', '/company', '/contact']))

    const shown = renderToStaticMarkup(h(OnboardingWizard, { locale: 'en', saved, step: 'generate' }))
    expect(shown).toContain('data-onboarding-status="draft-ready"')
    // the starter home page that sign-up creates is not a generated draft
    const untouched = { ...saved, pages: ['/'], session: null }
    expect(renderToStaticMarkup(h(OnboardingWizard, { locale: 'en', saved: untouched, step: 'generate' }))).not.toContain('draft-ready')

    // no industry chosen yet, so a fresh visit resumes there
    expect(renderToStaticMarkup(h(OnboardingWizard, { locale: 'en', saved }))).toContain('data-onboarding-step="industry"')

    expect(await readWizardState(db, other)).toMatchObject({ session: null, industryCode: null, theme: null, sources: [], pages: [] })
  })

  it('saves the business type on a workspace whose industry pack was set at sign-up, and markets can then follow', async () => {
    const other = who.other
    if (!other) throw new Error('seed')
    env.session = other
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET industry_pack = 'lighting', industry_pack_version = '1.0', status = 'ACTIVE' WHERE id = $1", [other.tenantId])
    })
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await readWizardState(db, other)).toMatchObject({ industryCode: 'lighting', industrySaved: false, businessType: null })
    expect((await post(remember, { businessType: 'hybrid' })).status).toBe(200)
    const saved = await readWizardState(db, other)
    expect(saved).toMatchObject({ industrySaved: true, businessType: 'hybrid', session: { completedSteps: ['INDUSTRY'], currentStep: 'MARKETS' } })
    const markets = await post(saveMarkets, { sessionId: saved.session?.id, targetMarkets: ['DE'], siteLocales: ['en'], defaultLocale: 'en' })
    expect(markets.status).toBe(200)
    expect(await readWizardState(db, other)).toMatchObject({ targetMarkets: ['DE'], siteLocales: ['en'] })
    expect((await post(remember, { businessType: 'brand' })).status).toBe(409)
  })
  it('shows stored values instead of the browser-only pickers', async () => {
    const saved = await readWizardState(createEntryDb(tdb.appDriver, 'admin'), who.acme as { tenantId: string; userId: string })
    const html = renderToStaticMarkup(h(OnboardingWizard, { locale: 'en', saved }))
    expect(html).toContain('data-onboarding-saved-choices')
    expect(html).not.toContain('Content Import Sources')
  })
})
