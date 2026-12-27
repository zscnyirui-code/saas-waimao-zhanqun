// @vitest-environment happy-dom
// A4-12: the note staff write for the merchant when refusing a verification is stored apart from the internal
// review reason (kyb_case.merchant_note), both on a direct decision and after a second person confirms.
// Real review page, decision route and migrations on the `ops` database entry.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as finalize } from '../src/app/api/ops/kyb/actions/[staffActionId]/finalize/route'
import { POST as decide } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as list } from '../src/app/api/ops/kyb/cases/route'
import Page from '../src/app/kyb/[caseId]/page'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const { dbMock, token } = vi.hoisted(() => ({ dbMock: vi.fn(), token: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(to)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const SECRET = 'ops-kyb-merchant-note-test-secret-0001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0a412000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [FIRST, SECOND] = [uid(21), uid(22)]
const [REFUSED, SUPPLEMENT, DUAL, VIA_PAGE] = [uid(31), uid(32), uid(33), uid(34)]
const INTERNAL = 'Possible sanctions list hit, do not tell the applicant'
const NOTE = 'The registration certificate has expired. Please upload the current one.'

let tdb: TestDb
const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
// the whole row, so a missing column reads as undefined instead of breaking the query
const stored = async (id: string) => (await platform<Record<string, unknown>>('SELECT * FROM kyb_case WHERE id = $1', [id]))[0]
async function signIn(staffId: string) {
  const iat = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId, email: `${staffId}@platform.test`, role: 'PLATFORM_ADMIN', mfaVerified: true, iat, exp: iat + 3600 },
    SECRET,
  )
}
function post(path: string, body: string) {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set('origin', ORIGIN)
  const request = new Request(ORIGIN + path, { method: 'POST', body })
  // happy-dom drops the browser-controlled Origin header; the server does receive it
  Object.defineProperty(request, 'headers', { value: headers })
  return request
}
const refuse = (caseId: string, extra: Record<string, unknown>) =>
  decide(
    post(
      `/api/ops/kyb/cases/${caseId}/decision`,
      JSON.stringify({ expectedVersion: 1, reason: INTERNAL, merchantGuidanceNote: NOTE, idempotencyKey: `kyb-merchant-note-${caseId}`, ...extra }),
    ),
    { params: Promise.resolve({ caseId }) },
  )

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  dbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  for (const id of [FIRST, SECOND]) {
    await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@platform.test`])
    await platform("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [id])
  }
  for (const [n, id] of [REFUSED, SUPPLEMENT, DUAL, VIA_PAGE].entries()) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [uid(n + 1), `applicant-${n}`],
    )
    await platform(
      `INSERT INTO kyb_case (id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at, risk_level)
       VALUES ($1, $2, $3, 'MY', '201801012345', 'Tan', '8 Jalan Ampang', 'IN_REVIEW', now() - interval '1 hour', 'LOW')`,
      [id, uid(n + 1), `Applicant ${n}`],
    )
    // what the database asks for before a case can go back into review
    await platform(
      `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, $2, 'REGISTRATION_CERT', $3, 'application/pdf', 3, repeat('a', 64))`,
      [uid(n + 1), id, `private/${n}/reg.pdf`],
    )
    await platform(
      `INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
       VALUES ($1, $2, 'Controller', true, 'MY', 'MY')`,
      [uid(n + 1), id],
    )
  }
}, 120_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('the merchant note on a verification decision', () => {
  it.each([
    [REFUSED, 'REJECTED'],
    [SUPPLEMENT, 'NEEDS_INFO'],
  ])('keeps the note apart from the internal reason (%s, %s)', async (caseId, decision) => {
    await signIn(FIRST)
    expect((await refuse(caseId, { decision })).status).toBe(200)
    expect(await stored(caseId)).toMatchObject({ status: decision, decision_reason: INTERNAL, merchant_note: NOTE })
  })

  it('does not carry an old note over to a later decision made without one', async () => {
    await signIn(FIRST)
    await platform("UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = $1", [REFUSED])
    const version = Number((await stored(REFUSED))?.version)
    const res = await refuse(REFUSED, {
      decision: 'REJECTED',
      expectedVersion: version,
      merchantGuidanceNote: undefined,
      idempotencyKey: 'kyb-merchant-note-second-round',
    })
    expect(res.status).toBe(200)
    expect(await stored(REFUSED)).toMatchObject({ status: 'REJECTED', decision_reason: INTERNAL, merchant_note: null })
  })

  it('refuses a note that is not text or is too long and leaves the case in review', async () => {
    await signIn(FIRST)
    expect((await refuse(DUAL, { decision: 'REJECTED', merchantGuidanceNote: { text: NOTE } })).status).toBe(400)
    expect((await refuse(DUAL, { decision: 'REJECTED', merchantGuidanceNote: 'x'.repeat(5000) })).status).toBe(400)
    expect(await stored(DUAL)).toMatchObject({ status: 'IN_REVIEW', version: 1 })
  })

  it('applies the proposed note only when a second person confirms', async () => {
    await signIn(FIRST)
    const proposed = await refuse(DUAL, { decision: 'REJECTED', staffRiskLevel: 'HIGH', reviewMode: 'SECOND_PERSON' })
    expect(proposed.status).toBe(200)
    const { staffActionId } = (await proposed.json()) as { staffActionId: string }
    expect(await stored(DUAL)).toMatchObject({ status: 'IN_REVIEW', merchant_note: null })
    await signIn(SECOND)
    const confirmed = await finalize(
      post(`/api/ops/kyb/actions/${staffActionId}/finalize`, JSON.stringify({ expectedVersion: 1, reviewNote: 'Checked the certificate too' })),
      { params: Promise.resolve({ staffActionId }) },
    )
    expect(confirmed.status).toBe(200)
    expect(await stored(DUAL)).toMatchObject({ status: 'REJECTED', decision_reason: INTERNAL, merchant_note: NOTE })
  })

  it('lets staff write the note on the review page when they reject a case', async () => {
    await signIn(FIRST)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      init?.method === 'POST' ? decide(post(url, String(init.body)), { params: Promise.resolve({ caseId: VIA_PAGE }) }) : list(new Request(ORIGIN + url)),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const fill = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }
    try {
      const page = await Page({ params: Promise.resolve({ caseId: VIA_PAGE }) })
      await act(async () => root.render(page))
      await vi.waitFor(() => expect(host.querySelector('input[name="decision"][value="REJECT"]')).not.toBeNull(), { timeout: 10_000 })
      await act(async () => host.querySelector<HTMLInputElement>('input[name="decision"][value="REJECT"]')?.click())
      const note = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="merchantGuidanceNote"]')
      expect(note, 'a field for the note to the merchant is offered when rejecting').not.toBeNull()
      await act(async () => {
        fill(note as HTMLInputElement, NOTE)
        fill(host.querySelector('textarea[name="reason"]') as HTMLTextAreaElement, INTERNAL)
      })
      await act(async () => {
        host.querySelector('form[data-kyb-decision-form]')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await vi.waitFor(async () => expect((await stored(VIA_PAGE))?.status).toBe('REJECTED'), { timeout: 10_000 })
      expect(await stored(VIA_PAGE)).toMatchObject({ decision_reason: INTERNAL, merchant_note: NOTE })
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})
