// @vitest-environment happy-dom
// A4-12: the owner of a refused verification reads the note staff wrote for them, never the internal review reason.
// The decision goes through the ops write path; page component, migrations and both database entries are real.
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { decideKybCaseInDb } from '../../../packages/db-repositories/src/ops-kyb-case-version-repo.ts'

type Who = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import VerificationPage from '@/app/settings/verification/page'

const uid = (n: number) => `a4120000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, STAFF] = [uid(1), uid(2), uid(91)]
const OWNER: Who = { tenantId: A, userId: uid(11) }
const ADMIN: Who = { tenantId: A, userId: uid(12) }
const OTHER: Who = { tenantId: B, userId: uid(13) }
const INTERNAL = 'Possible sanctions list hit, do not tell the applicant'

describe('why a verification was refused', () => {
  let tdb: TestDb
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const text = async (who: Who) => {
    ctx.session = who
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(await VerificationPage())
    return host.textContent ?? ''
  }
  const decide = (caseId: string, decision: 'REJECTED' | 'NEEDS_INFO', merchantGuidanceNote: string) => {
    const input = { staffId: STAFF, caseId, expectedVersion: 1, decision, reason: INTERNAL, idempotencyKey: `kyb-note-${caseId}`, merchantGuidanceNote }
    return decideKybCaseInDb(createEntryDb(tdb.appDriver, 'ops'), input)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@platform.test', 'Ops')", [STAFF])
    await platform("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [STAFF])
    for (const [tenant, slug, caseId] of [
      [A, 'acme', uid(31)],
      [B, 'globex', uid(32)],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await platform(
        `INSERT INTO kyb_case (id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at)
         VALUES ($1, $2, $3, 'MY', '201801012345', 'Tan', '8 Jalan Ampang', 'IN_REVIEW', now() - interval '1 hour')`,
        [caseId, tenant, slug],
      )
    }
    for (const [who, role] of [
      [OWNER, 'OWNER'],
      [ADMIN, 'ADMIN'],
      [OTHER, 'OWNER'],
    ] as const) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [who.userId, `${who.userId}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [who.tenantId, who.userId, role])
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows each owner the note for their own case and keeps the internal reason private', async () => {
    expect(await decide(uid(31), 'REJECTED', 'The registration certificate has expired <see page 2>.')).toMatchObject({ ok: true, status: 'EFFECTIVE' })
    expect(await decide(uid(32), 'NEEDS_INFO', 'Please add the shareholder list.')).toMatchObject({ ok: true, status: 'EFFECTIVE' })

    const own = await text(OWNER)
    expect(own).toContain('The registration certificate has expired <see page 2>.')
    expect(own).not.toContain('Please add the shareholder list.')
    expect(own).not.toContain(INTERNAL)

    const other = await text(OTHER)
    expect(other).toContain('Please add the shareholder list.')
    expect(other).not.toContain('The registration certificate has expired')
  })

  it('does not show the note to a member who may not see the verification', async () => {
    const seen = await text(ADMIN)
    expect(seen).not.toContain('The registration certificate has expired')
    expect(seen).not.toContain(INTERNAL)
  })
})
