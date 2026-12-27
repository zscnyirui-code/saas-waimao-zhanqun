// ADM-LEGAL-PAGES-REAL: the onboarding check names the agreement versions actually waiting for a signature.
// Real migrations, `admin` database entry and page component; the checklist is evaluated with the page's own props.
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

import PreflightPage from '@/app/onboarding/preflight/page'
import { evaluatePreflightChecklist, type PreflightEvaluationInput } from '@/app/onboarding/preflight/preflight-done-model'
import { recordTenantLegalAcceptancesInDb } from '@/server/legal-resign-gate'

function propOf(node: ReactNode, key: string): unknown {
  if (Array.isArray(node)) return node.map((n) => propOf(n, key)).find((v) => v !== undefined)
  if (!isValidElement<Record<string, unknown>>(node)) return undefined
  return key in node.props ? node.props[key] : propOf(node.props.children as ReactNode, key)
}

/** The agreement blocker a merchant sees for the props the page hands over; undefined when nothing is waiting. */
async function agreementBlocker() {
  const page = await PreflightPage()
  const input = {
    qaPhase: 'loading',
    releasesSnapshot: null,
    qaReport: null,
    serverPublishBlockers: [],
    legalConsentActive: propOf(page, 'legalConsentActive') as boolean,
    pendingAgreements: propOf(page, 'pendingAgreements') as string | null | undefined,
    domainsPhase: 'loading',
    domainsSnapshot: null,
    inquirySettingsPhase: 'loading',
    inquirySettings: null,
    externalChannelsDisabled: false,
    fallbackMessages: {
      missingReleaseCandidate: '',
      missingQaReport: '',
      qaBlockedSummary: '',
      legalPending: '',
      domainUnprovisioned: '',
      domainFailedPrefix: '',
      contactUnconfigured: '',
    },
  } satisfies PreflightEvaluationInput & { pendingAgreements?: string | null }
  return evaluatePreflightChecklist(input).blockers.find((b) => b.code === 'LEGAL_AGREEMENT_PENDING')
}

describe('preflight agreement versions', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const sign = (name: string) =>
    recordTenantLegalAcceptancesInDb({
      db: createEntryDb(tdb.appDriver, 'admin'),
      session: who[name] as { tenantId: string; userId: string },
      kinds: ['TERMS', 'DPA', 'PRIVACY'],
      ip: null,
    })
  const publish = (docTypes: string[], version: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO legal_document_version (doc_type, version, effective_at) SELECT d, $2, now() - interval '1 minute' FROM unnest($1::text[]) d",
        [docTypes, version],
      )
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await publish(['TERMS', 'DPA', 'PRIVACY'], 'v3.0')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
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

  it('names the stored current versions, and only the ones this workspace has not signed', async () => {
    env.session = who.acme ?? null
    expect((await agreementBlocker())?.location).toBe('TERMS v3.0 / DPA v3.0 / PRIVACY v3.0')
    await sign('acme')
    expect(await agreementBlocker()).toBeUndefined()

    await publish(['DPA'], 'v4.0')
    expect((await agreementBlocker())?.location).toBe('DPA v4.0')
    env.session = who.other ?? null
    expect((await agreementBlocker())?.location).toBe('TERMS v3.0 / DPA v4.0 / PRIVACY v3.0')
  })
})
