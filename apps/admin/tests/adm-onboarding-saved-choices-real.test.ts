// #67-#69: what a merchant chose on the onboarding pages is still there on the next visit, read from the database
// by the real page components. Real migrations, handlers and `admin` database entry.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getRequestConfig: (config: unknown) => config }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import PlanEstimatePage from '@/app/onboarding/plan-estimate/page'
import PreflightPage from '@/app/onboarding/preflight/page'
import ResumeImportPage from '@/app/onboarding/resume-import/page'
import { recordTenantLegalAcceptancesInDb } from '@/server/legal-resign-gate'
import { saveOnboardingMarkets } from '@/server/onboarding-markets'
import { saveWizardState } from '@/server/onboarding-wizard'

const ORIGIN = 'https://admin.neutral-host.test'

/** The props the page hands to the element that has `key`. */
function propOf(node: ReactNode, key: string): unknown {
  if (Array.isArray(node)) return node.map((n) => propOf(n, key)).find((v) => v !== undefined)
  if (!isValidElement<Record<string, unknown>>(node)) return undefined
  return key in node.props ? node.props[key] : propOf(node.props.children as ReactNode, key)
}

describe('onboarding choices survive the next visit', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    env.session = who[name] ?? null
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO legal_document_version (doc_type, version, effective_at) SELECT d, 'v2.0', now() - interval '1 day' FROM unnest(ARRAY['TERMS','PRIVACY','DPA']) d",
      )
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ONBOARDING') RETURNING id`,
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

  it('plan estimate opens with the theme saved earlier, per workspace', async () => {
    as('acme')
    const res = await saveWizard(
      new Request(`${ORIGIN}/api/onboarding/wizard`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ theme: 'catalog' }),
      }),
    )
    expect(res.status).toBe(200)
    expect(propOf(await PlanEstimatePage(), 'initialTheme')).toBe('catalog')
    as('other')
    expect(propOf(await PlanEstimatePage(), 'initialTheme')).toBe('technical')
  })

  it('resume import starts from the saved site languages', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const owner = who.acme
    if (!owner) throw new Error('seed')
    await saveWizardState(db, owner, { businessType: 'oem' })
    const { rows } = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ id: string }>('SELECT id FROM onboarding_session WHERE tenant_id = $1', [owner.tenantId])
    })
    await saveOnboardingMarkets(db, owner, { sessionId: String(rows[0]?.id), targetMarkets: ['DE'], siteLocales: ['en', 'de'], defaultLocale: 'en' })
    as('acme')
    expect(propOf(await ResumeImportPage(), 'savedLanguages')).toMatchObject({ siteLocales: ['en', 'de'], targetMarkets: ['DE'] })
    as('other')
    expect(propOf(await ResumeImportPage(), 'savedLanguages')).toBeNull()
  })

  it('preflight accepts the stored agreements without the signing cookie, per workspace', async () => {
    const owner = who.acme
    if (!owner) throw new Error('seed')
    as('acme')
    expect(propOf(await PreflightPage(), 'legalConsentActive')).toBe(false)
    await recordTenantLegalAcceptancesInDb({
      db: createEntryDb(tdb.appDriver, 'admin'),
      session: owner,
      kinds: ['TERMS', 'DPA', 'PRIVACY'],
      ip: null,
    })
    expect(propOf(await PreflightPage(), 'legalConsentActive')).toBe(true)
    as('other')
    expect(propOf(await PreflightPage(), 'legalConsentActive')).toBe(false)
  })
})
