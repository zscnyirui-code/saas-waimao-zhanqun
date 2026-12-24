// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as audit } from '../src/app/api/ops/audit/route'
import { GET as tenants } from '../src/app/api/ops/tenants/route'
import StaffAuditPage from '../src/app/staff-audit/page'
import { buildTenantsDirectoryUrl, filterTenantDirectoryItems, parseTenantDirectoryPayload } from '../src/app/tenant-directory/tenant-directory-model'
import { TenantDirectoryWorkbench } from '../src/app/tenant-directory/tenant-directory-workbench'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const staff = 'e1000000-0000-4000-8000-000000000101'
const alpha = 'a1000000-0000-4000-8000-000000000101'
const secret = 'track3-local-fixture-signing-secret-not-production'
const { dbMock, token } = vi.hoisted(() => ({ dbMock: vi.fn(), token: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (destination: string) => {
    throw new Error(destination)
  },
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (k: string) => k }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
const request = (url: string) => new Request('https://ops.example.test' + url)
const setValue = (control: HTMLInputElement | HTMLSelectElement, value: string) => {
  Object.getOwnPropertyDescriptor(control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')?.set?.call(
    control,
    value,
  )
  control.dispatchEvent(new Event('input', { bubbles: true }))
  control.dispatchEvent(new Event('change', { bubbles: true }))
}
let fixture: TestDb
let savedSecret: string | undefined
let savedProfile: string | undefined

beforeAll(async () => {
  savedSecret = process.env.OPS_SESSION_SECRET
  savedProfile = process.env.APP_PROFILE
  process.env.OPS_SESSION_SECRET = secret
  process.env.APP_PROFILE = 'local'
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const db = createEntryDb(fixture.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id',$1,true),set_config('app.access_reason','Track 3 QA fixture',true)", [staff])
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'qa-staff@example.test','QA Staff',now())", [staff])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,trust_level) VALUES ($1,'qa-alpha','Alpha Lamp','Alpha Lamp','MY','lighting','1.0','ACTIVE','T0')",
      [alpha],
    )
    await tx.query(
      "INSERT INTO kyb_case (tenant_id,status,registration_country,registration_no,legal_name,legal_representative,registered_address,submitted_at,decided_at,approved_at) VALUES ($1,'APPROVED','MY','QA-123','Alpha Lamp','QA Rep','QA Address',now(),now(),now())",
      [alpha],
    )
    await tx.query("UPDATE tenant SET trust_level='T1',kyc_verified_at=now() WHERE id=$1", [alpha])
    await tx.query(
      "INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,request_id) SELECT $1,'STAFF',$2,'qa.audit.match','tenant',$1,'qa-old-match' FROM generate_series(1,3)",
      [alpha, staff],
    )
  })
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id',$1,true),set_config('app.access_reason','Track 3 QA fixture',true)", [staff])
    await tx.query(
      "INSERT INTO tenant(slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,trust_level,updated_at) SELECT 'qa-other-'||i,'Other Tenant '||i,'Other Tenant '||i,'MY','lighting','1.0','ACTIVE','T0',now() FROM generate_series(1,51) i",
    )
    await tx.query(
      "INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,request_id) SELECT $1,'STAFF',$2,'qa.audit.noise','tenant',$1,'qa-noise-'||i FROM generate_series(1,201) i",
      [alpha, staff],
    )
  })
  const now = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId: staff, email: 'qa-staff@example.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
    secret,
  )
}, 180000)
afterAll(async () => {
  await fixture?.close()
  if (savedSecret === undefined) delete process.env.OPS_SESSION_SECRET
  else process.env.OPS_SESSION_SECRET = savedSecret
  if (savedProfile === undefined) delete process.env.APP_PROFILE
  else process.env.APP_PROFILE = savedProfile
})

describe('Track 3 staff audit and tenant directory actual read contracts', () => {
  it('#16 returns three old filtered records across two distinct cursor pages despite 201 newer logs', async () => {
    const path = '/api/ops/audit?view=staff&requestId=qa-old-match&actionType=QA_AUDIT_MATCH&limit=2'
    const first = await audit(request(path))
    expect(first.status).toBe(200)
    const p1 = await first.json()
    expect(p1.items).toHaveLength(2)
    expect(p1.hasMore).toBe(true)
    expect(p1.nextCursor).toBeTruthy()
    const second = await audit(request(path + '&cursor=' + encodeURIComponent(p1.nextCursor)))
    expect(second.status).toBe(200)
    const p2 = await second.json()
    expect(p2.items).toHaveLength(1)
    expect(p2.hasMore).toBe(false)
    expect(new Set([...p1.items, ...p2.items].map((x) => x.safeKey)).size).toBe(3)
    expect([...p1.items, ...p2.items].every((x) => x.requestId === 'qa-old-match')).toBe(true)
    expect(JSON.stringify(p1)).not.toContain(staff)
  }, 60000)

  it('#16 populated SSR page issues a real filtered API request after form submit', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetcher = vi.fn(async (url: string) => audit(request(url)))
    vi.stubGlobal('fetch', fetcher)
    try {
      const page = await StaffAuditPage({})
      await act(async () => root.render(page))
      expect(host.querySelector('[data-staff-audit-state="ready"]')).not.toBeNull()
      expect(fetcher).not.toHaveBeenCalled()
      await act(async () => {
        setValue(host.querySelector<HTMLInputElement>('input[name="requestId"]')!, 'qa-old-match')
      })
      await act(async () => {
        host.querySelector('form[data-staff-audit-filter-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await vi.waitFor(() => expect(host.textContent).toContain('qa-old-match'), { timeout: 10000 })
      expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('requestId=qa-old-match'), expect.anything())
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  }, 60000)

  it('#17 q and tier query selects the matching older tenant before limit and renders the real row', async () => {
    const filters = { q: 'Alpha Lamp', status: 'ACTIVE', tier: 'T1' }
    const url = buildTenantsDirectoryUrl(filters)
    const response = await tenants(request(url))
    expect(response.status).toBe(200)
    const raw = await response.json()
    expect(raw.tenants.map((x: { tenantId: string }) => x.tenantId)).toEqual([alpha])
    const parsed = parseTenantDirectoryPayload(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('Unparseable tenants')
    expect(filterTenantDirectoryItems(parsed.tenants, filters)).toHaveLength(1)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (path: string) =>
      path.startsWith('/api/ops/tenants/overview') ? new Response('{}', { status: 503 }) : tenants(request(path)),
    )
    try {
      await act(async () =>
        root.render(
          h(TenantDirectoryWorkbench, {
            locale: 'en',
            currentStaffId: staff,
            currentStaffRole: 'OPS_SUPER_ADMIN',
            initialFilters: filters,
            autoFetchOnMount: true,
          }),
        ),
      )
      await vi.waitFor(() => expect(host.querySelectorAll('[data-tenant-row]')).toHaveLength(1), { timeout: 10000 })
      expect(host.querySelector('[data-tenant-row]')?.textContent).toContain('Alpha Lamp')
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  }, 60000)
})
