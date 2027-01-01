// @vitest-environment happy-dom
// I2-03 / I2-06: a sanctioned merchant reads the notice written for them and appeals each sanction once.
// Real page component, route handler, migrations and `admin` database entry; only the session is supplied.
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Who = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import VerificationPage from '@/app/settings/verification/page'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a2060000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, STAFF, REVIEWER] = [uid(1), uid(2), uid(91), uid(92)]
const OWNER: Who = { tenantId: A, userId: uid(11) }
const VIEWER: Who = { tenantId: A, userId: uid(12) }
const OTHER: Who = { tenantId: B, userId: uid(13) }
const [WARNING, LIFTED, FOREIGN] = [uid(41), uid(42), uid(43)]
const APPEAL = 'We own this brand. The registration certificate is attached to our file.'

describe('merchant view of platform sanctions', () => {
  let tdb: TestDb
  const platform = <T>(sql: string, params: unknown[] = [], staffId = STAFF) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'fixture', true)", [staffId])
      return (await tx.query<T>(sql, params)).rows
    })
  const stored = async (id: string) =>
    (
      await platform<{ appeal_text: string | null; appeal_submitted_by: string | null; status: string }>(
        'SELECT appeal_text, appeal_submitted_by, status FROM enforcement_action WHERE id = $1',
        [id],
      )
    )[0]
  const view = async (who: Who) => {
    ctx.session = who
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(await VerificationPage())
    return host
  }
  const appeal = async (who: Who | null, actionId: string, body: unknown = { appealText: APPEAL }, origin = ORIGIN) => {
    ctx.session = who
    const path = '../src/app/api/merchant/enforcement/[actionId]/appeal/route'
    const { POST } = (await import(/* @vite-ignore */ path)) as {
      POST: (request: Request, context: { params: Promise<{ actionId: string }> }) => Promise<Response>
    }
    const headers = new Headers({ 'content-type': 'application/json' })
    headers.set('origin', origin)
    const request = new Request(`${ORIGIN}/api/merchant/enforcement/${actionId}/appeal`, { method: 'POST', body: JSON.stringify(body) })
    // happy-dom drops the browser-controlled Origin header; the server does receive it
    Object.defineProperty(request, 'headers', { value: headers })
    return POST(request, { params: Promise.resolve({ actionId }) })
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, role] of [
      [STAFF, 'OPERATIONS'],
      [REVIEWER, 'REVIEWER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${role}@platform.test`])
      await platform('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [id, role])
    }
    for (const [tenant, slug] of [
      [A, 'acme'],
      [B, 'globex'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [who, role] of [
      [OWNER, 'OWNER'],
      [VIEWER, 'VIEWER'],
      [OTHER, 'OWNER'],
    ] as const) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [who.userId, `${who.userId}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [who.tenantId, who.userId, role])
    }
    for (const [id, tenant, notice] of [
      [WARNING, A, 'Remove the copied brand mark from the lamp page <within 48 hours>.'],
      [LIFTED, A, 'An earlier warning about a missing licence.'],
      [FOREIGN, B, 'Globex must remove the banned battery listing.'],
    ]) {
      const [action] = await platform<{ id: string }>(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
         VALUES ($1, $2, 'ENFORCEMENT_WARNING', 'tenant', $3, 'internal-staff-remark', 'NORMAL', 'NONE', $3) RETURNING id`,
        [STAFF, tenant, `enforcement-${id}`],
      )
      await platform(
        `INSERT INTO enforcement_action (id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
         VALUES ($1, $2, 'WARNING', 'TRADEMARK', $3, $4, $5)`,
        [id, tenant, action?.id, notice, STAFF],
      )
    }
    await platform("UPDATE enforcement_action SET status = 'LIFTED', lift_reason = 'Licence received' WHERE id = $1", [LIFTED])
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows the workspace its own notices with an appeal form only where an appeal is open', async () => {
    const page = await view(OWNER)
    expect(page.textContent).toContain('Remove the copied brand mark from the lamp page <within 48 hours>.')
    expect(page.textContent).toContain('An earlier warning about a missing licence.')
    expect(page.querySelector(`[data-enforcement-id="${WARNING}"] textarea[name="appealText"]`)).not.toBeNull()
    expect(page.querySelector(`[data-enforcement-id="${LIFTED}"]`)).not.toBeNull()
    expect(page.querySelector(`[data-enforcement-id="${LIFTED}"] textarea`)).toBeNull()
    // neither another merchant's sanction nor the staff member's internal remark
    expect(page.textContent).not.toContain('Globex')
    expect(page.textContent).not.toContain('internal-staff-remark')
    expect((await view(OTHER)).textContent).toContain('Globex must remove the banned battery listing.')
  })

  it('refuses anonymous, cross-origin, read-only, cross-tenant and too short appeals without writing', async () => {
    expect((await appeal(null, WARNING)).status).toBe(401)
    expect((await appeal(OWNER, WARNING, undefined, 'https://evil.test')).status).toBe(403)
    expect((await appeal(VIEWER, WARNING)).status).toBe(403)
    const foreign = await appeal(OTHER, WARNING)
    expect(foreign.status).toBe(404)
    expect(await foreign.json()).toMatchObject({ error: 'not_found' })
    expect((await appeal(OWNER, FOREIGN)).status).toBe(404)
    expect((await appeal(OWNER, WARNING, { appealText: ' short ' })).status).toBe(400)
    expect((await appeal(OWNER, LIFTED)).status).toBe(409)
    for (const id of [WARNING, LIFTED, FOREIGN]) expect(await stored(id)).toMatchObject({ appeal_text: null, appeal_submitted_by: null })
  })

  it('takes one appeal; sending it again is refused and changes nothing', async () => {
    expect((await appeal(OWNER, WARNING)).status).toBe(201)
    const again = await appeal(OWNER, WARNING, { appealText: 'A different text sent a second time.' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'conflict' })
    expect(await stored(WARNING)).toEqual({ appeal_text: APPEAL, appeal_submitted_by: OWNER.userId, status: 'ACTIVE' })
    const page = await view(OWNER)
    expect(page.querySelector(`[data-enforcement-id="${WARNING}"] textarea`)).toBeNull()
    expect(page.querySelector(`[data-enforcement-id="${WARNING}"]`)?.textContent).toContain(APPEAL)
  })

  it('shows the outcome of the appeal and the reviewer note', async () => {
    await platform(
      `UPDATE enforcement_action SET appeal_reviewed_by = $2, appeal_outcome = 'OVERTURNED', appeal_decision_note = 'Certificate checked; warning withdrawn.'
        WHERE id = $1`,
      [WARNING, REVIEWER],
      REVIEWER,
    )
    expect((await view(OWNER)).querySelector(`[data-enforcement-id="${WARNING}"]`)?.textContent).toContain('Certificate checked; warning withdrawn.')
  })
})
