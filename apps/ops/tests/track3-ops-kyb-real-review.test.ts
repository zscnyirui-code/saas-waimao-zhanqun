// @vitest-environment happy-dom
import { randomBytes, randomUUID } from 'node:crypto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as decide } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as list } from '../src/app/api/ops/kyb/cases/route'
import Page from '../src/app/kyb/[caseId]/page'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const staff = 'e1000000-0000-4000-8000-000000000301'
const caseA = 'a1110000-0000-4000-8000-000000000301'
const caseB = 'b1110000-0000-4000-8000-000000000302'
const origin = 'https://ops.example.test'
const { dbMock, token } = vi.hoisted(() => ({ dbMock: vi.fn(), token: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(target)
  },
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let fx: TestDb
let priorSecret: string | undefined
let priorProfile: string | undefined
beforeAll(async () => {
  priorSecret = process.env.OPS_SESSION_SECRET
  priorProfile = process.env.APP_PROFILE
  const key = randomBytes(32).toString('hex')
  process.env.OPS_SESSION_SECRET = key
  process.env.APP_PROFILE = 'local'
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id','00000000-0000-4000-8000-000000000000',true)")
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'qa-kyb@example.test','QA Operator',now())", [staff])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
    for (const [caseId, name, slug] of [
      [caseA, 'QA Real Alpha', 'qa-real-alpha'],
      [caseB, 'QA Real Beta', 'qa-real-beta'],
    ]) {
      const tenantId = randomUUID(),
        uboId = randomUUID()
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$3,$3,'MY','lighting','1.0','ACTIVE')",
        [tenantId, slug, name],
      )
      await tx.query("INSERT INTO kyb_case(id,tenant_id,status) VALUES ($1,$2,'NOT_SUBMITTED')", [caseId, tenantId])
      await tx.query(
        "INSERT INTO beneficial_owner(id,tenant_id,case_id,full_name,is_ubo,ownership_pct,nationality,residence_country) VALUES ($1,$2,$3,'QA Owner',true,100,'MY','MY')",
        [uboId, tenantId, caseId],
      )
      await tx.query(
        "INSERT INTO kyb_document(tenant_id,case_id,doc_type,storage_key,file_name,mime_type,size_bytes,sha256) VALUES ($1,$2,'REGISTRATION_CERT',$3,'reg.pdf','application/pdf',16384,repeat('b',64))",
        [tenantId, caseId, 'qa/' + slug + '/reg.pdf'],
      )
      await tx.query(
        "INSERT INTO sanction_screening(tenant_id,case_id,review_round,subject_type,screened_name,provider,scope_version,idempotency_key,status,completed_at) VALUES ($1,$2,1,'COMPANY',$3,'SYNTH_SCREEN','2026.1',$4,'CLEAR',now())",
        [tenantId, caseId, name, slug + '-company'],
      )
      await tx.query(
        "INSERT INTO sanction_screening(tenant_id,case_id,review_round,subject_type,beneficial_owner_id,screened_name,provider,scope_version,idempotency_key,status,completed_at) VALUES ($1,$2,1,'PERSON',$3,'QA Owner','SYNTH_SCREEN','2026.1',$4,'CLEAR',now())",
        [tenantId, caseId, uboId, slug + '-owner'],
      )
      await tx.query(
        "UPDATE kyb_case SET status='IN_REVIEW',registration_country='MY',registration_no=$2,legal_name=$3,legal_representative='QA Owner',registered_address='QA Test Address',risk_level='LOW' WHERE id=$1",
        [caseId, 'TEST-REG-' + slug, name],
      )
    }
  })
  const now = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId: staff, email: 'qa-kyb@example.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
    key,
  )
}, 180000)
afterAll(async () => {
  await fx?.close()
  if (priorSecret === undefined) delete process.env.OPS_SESSION_SECRET
  else process.env.OPS_SESSION_SECRET = priorSecret
  if (priorProfile === undefined) delete process.env.APP_PROFILE
  else process.env.APP_PROFILE = priorProfile
})
const read = async (id: string) => {
  const response = await list(new Request(origin + '/api/ops/kyb/cases?caseId=' + id))
  expect(response.status).toBe(200)
  return (await response.json()).cases[0]
}
async function mount(caseId: string, forceWriteFailure = false) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (forceWriteFailure) return new Response('{}', { status: 501 })
      const id = decodeURIComponent(url.split('/').at(-2) ?? '')
      const headers = new Headers(init.headers)
      headers.set('origin', origin)
      // Happy DOM drops the browser-controlled Origin when constructing a
      // client Request; the server receives it from the network. Model the
      // incoming server headers, retaining the actual CSRF check.
      const incoming = new Request(origin + url, { ...init, headers })
      Object.defineProperty(incoming, 'headers', { value: headers })
      expect(incoming.headers.get('origin')).toBe(origin)
      return decide(incoming, { params: Promise.resolve({ caseId: id }) })
    }
    return list(new Request(origin + url, { ...init }))
  })
  vi.stubGlobal('fetch', fetcher)
  const page = await Page({ params: Promise.resolve({ caseId }) })
  await act(async () => root.render(page))
  return {
    host,
    fetcher,
    dispose: async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    },
  }
}
async function reject(host: HTMLElement) {
  const radio = host.querySelector<HTMLInputElement>('input[name="decision"][value="REJECT"]')
  const reason = host.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
  const form = host.querySelector('form[data-kyb-decision-form]')
  if (!radio || !reason || !form) throw new Error('Missing actual decision controls')
  await act(async () => {
    radio.click()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'QA rejection reason')
    reason.dispatchEvent(new Event('input', { bubbles: true }))
    reason.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}
describe('Track 3 #11 actual KYB review', () => {
  it('loads the real selected case, never the demo or unrelated case, and rejects an unknown ID', async () => {
    const a = await mount(caseA)
    try {
      await vi.waitFor(() => expect(a.host.textContent).toContain('QA Real Alpha'), { timeout: 10000 })
      expect(a.host.innerHTML).not.toContain(caseA)
      expect(a.host.textContent).not.toContain('TEST-REG-qa-real-alpha')
      expect(a.fetcher).toHaveBeenCalled()
    } finally {
      await a.dispose()
    }
    const missing = await mount('c1110000-0000-4000-8000-000000000399')
    try {
      await vi.waitFor(() => expect(missing.host.querySelector('[data-kyb-review-state="empty"]')).not.toBeNull(), { timeout: 10000 })
      expect(missing.host.querySelector('form[data-kyb-decision-form]')).toBeNull()
    } finally {
      await missing.dispose()
    }
  }, 60000)
  it('writes a normal rejection with actual ID/version/idempotency and reads back committed case and staff action', async () => {
    const before = await read(caseA)
    const a = await mount(caseA)
    try {
      await vi.waitFor(() => expect(a.host.textContent).toContain('QA Real Alpha'), { timeout: 10000 })
      await reject(a.host)
      await vi.waitFor(() => expect(a.host.querySelector('[data-kyb-server-receipt]')).not.toBeNull(), { timeout: 10000 })
      const after = await read(caseA)
      expect(after.status).toBe('REJECTED')
      expect(after.version).toBe(before.version + 1)
      expect(after.decisionReason).toContain('QA rejection reason')
      const action = await fx.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return tx.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM staff_action WHERE action_type='KYB_DECISION' AND target_ref=$1 AND status='EFFECTIVE'",
          [caseA],
        )
      })
      expect(action.rows[0]?.count).toBe(1)
      expect(a.host.innerHTML).not.toContain(caseA)
    } finally {
      await a.dispose()
    }
  }, 60000)
  it('501 from the actual decision path never displays a local receipt or changes persisted case', async () => {
    const before = await read(caseB)
    const b = await mount(caseB, true)
    try {
      await vi.waitFor(() => expect(b.host.textContent).toContain('QA Real Beta'), { timeout: 10000 })
      await reject(b.host)
      expect(b.fetcher).toHaveBeenCalledWith(expect.stringContaining('/decision'), expect.objectContaining({ method: 'POST' }))
      expect(b.host.querySelector('[data-kyb-server-receipt]')).toBeNull()
      expect(b.host.querySelector('[data-kyb-decision-receipt]')).toBeNull()
      const after = await read(caseB)
      expect(after.status).toBe(before.status)
      expect(after.version).toBe(before.version)
    } finally {
      await b.dispose()
    }
  }, 60000)
})
