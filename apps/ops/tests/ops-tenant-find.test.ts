// @vitest-environment happy-dom
// OPS tenant search: by the codes the merchant sees, all matches when two tenants share a code, and no dead detail link.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { makeShortCode } from '../../admin/src/app/settings/verification/verification-model'
import { filterTenantDirectoryItems, parseTenantDirectoryPayload } from '../src/app/tenant-directory/tenant-directory-model'
import zh from '../src/components/messages/zh-CN.json'
import { TenantsWorkbench } from '../src/components/workbench/overview-tenants'
import { queryOpsTenantDirectoryRawFromDb } from '../src/server/ops-tenant-directory-loader'
import { resolveOpsTenantIdentifierInDb } from '../src/server/ops-tenant-short-ref'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tenant-find-secret-0123456789abc'
const STAFF_ID = 'e7930000-0000-4000-8000-000000000001'
// the first two share a short code
const SHARED_A = 'c7800000-0000-4000-8000-000000046249'
const SHARED_B = 'c7800000-0000-4000-8000-000000067928'
const OTHER = 'c7800000-0000-4000-8000-000000000003'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }), redirect: vi.fn(), usePathname: () => '/tenants' }))

let tdb: TestDb
let remittance = ''
const db = () => createEntryDb(tdb.appDriver, 'ops')

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(db())
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'admin@find.example', 'Ops', now())`, [STAFF_ID])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'shared-a', 'Shared A', 'Shared A', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'shared-b', 'Shared B', 'Shared B', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($3, 'other-co', 'Other Co', 'Other Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [SHARED_A, SHARED_B, OTHER],
    )
    const wallet = await tx.query<{ remittance_code: string }>(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD') RETURNING remittance_code`, [OTHER])
    remittance = wallet.rows[0]?.remittance_code ?? ''
  })
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: STAFF_ID, email: 'admin@find.example', role: 'PLATFORM_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 }, SECRET),
  )
}, 180_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

/** what the /tenant-directory page shows: the server's answer, filtered again in the browser */
async function directory(q: string) {
  const rows = await queryOpsTenantDirectoryRawFromDb(db(), { staffId: STAFF_ID, search: q })
  const parsed = parseTenantDirectoryPayload({ tenants: rows })
  if (!parsed.ok) throw new Error('payload')
  return filterTenantDirectoryItems(parsed.tenants, { q, status: 'ALL', tier: 'ALL' })
    .map((item) => item.merchantName)
    .sort()
}

describe('tenant directory search', () => {
  it('finds a tenant by the workspace code and the remittance code', async () => {
    for (const q of [makeShortCode(OTHER, 'TNT'), makeShortCode(OTHER, 'WSP'), makeShortCode(OTHER, 'ORG'), remittance]) {
      expect(await directory(q), q).toEqual(['Other Co'])
    }
  })

  it('lists every tenant that shares a code instead of picking one', async () => {
    const shared = makeShortCode(SHARED_A, 'TNT')
    expect(makeShortCode(SHARED_B, 'TNT')).toBe(shared)
    expect(await directory(shared)).toEqual(['Shared A', 'Shared B'])
    await expect(resolveOpsTenantIdentifierInDb(db(), { staffId: STAFF_ID, rawIdentifier: shared, reason: 'collision check' })).rejects.toMatchObject({
      code: 'conflict',
    })
  })
})

describe('the Tenants page', () => {
  let host: HTMLDivElement
  let root: Root

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function open() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const liveData = await loadOpsLiveSectionData('tenants')
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(h(TenantsWorkbench, { wb: zh.workbench, locale: 'en', liveData })))
  }

  async function search(value: string) {
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')
    if (!input) throw new Error('search box')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return {
      names: [...host.querySelectorAll('tbody a[href^="/tenants/"]')].map((a) => a.textContent),
      link: host.querySelector('a[data-ops-tenant-drilldown]')?.getAttribute('href') ?? null,
    }
  }

  it('finds a tenant by the codes the merchant sees', async () => {
    await open()
    for (const q of [makeShortCode(OTHER, 'TNT'), makeShortCode(OTHER, 'WSP'), remittance.toLowerCase()]) {
      expect((await search(q)).names.join(), q).toContain('Other Co')
      expect((await search(q)).names.join(), q).not.toContain('Shared')
    }
  })

  it('offers a detail link only where it leads somewhere', async () => {
    await open()
    expect((await search('')).link).toBeNull()
    expect((await search('other-co')).link).toBe(`/tenants/${OTHER}`)
    expect((await search('shared')).link).toBeNull()
    expect((await search('no such name')).link).toBe('/tenant-directory?q=no%20such%20name')
  })
})
