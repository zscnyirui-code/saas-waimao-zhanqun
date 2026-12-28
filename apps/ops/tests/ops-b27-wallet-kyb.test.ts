// @vitest-environment happy-dom
// Ops faults from the batch 27 walk: the top-up card showed no slip file, and the KYB case page showed zero counts
// until a tab was clicked and no declared owner. Real migrations and database entry.
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as listCases } from '../src/app/api/ops/kyb/cases/route'
import { GET as readSlip } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/slip/route'
import { GET as listTopups } from '../src/app/api/ops/wallet-metering/topups/route'
import KybCasePage from '../src/app/kyb/[caseId]/page'
import { BankTopupPanel } from '../src/app/wallet-metering/bank-topup-panel'
import { changeKybViewAccessInDb } from '../src/server/ops-kyb-manual-screening'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const uid = (n: number) => `0f270000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OPS, SUPPORT, TENANT_A, TENANT_B, CASE_A, CASE_B, OWNER_A, TOPUP_A, TOPUP_B, TOPUP_FOREIGN, OPS_2] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(uid) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const ref = (id: string) => id.replaceAll('-', '')
const SLIP = Buffer.from('%PDF-1.4 transfer slip of A')
const SLIP_KEY = `wallets/${TENANT_A}/transfer-slips/${createHash('sha256').update(SLIP).digest('hex')}.pdf`

const state = vi.hoisted(() => ({ db: vi.fn(), token: '' }))
vi.mock('@/server/db', () => ({ getOpsDb: state.db, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { name, value: state.token } : undefined) }),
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
let root: string
const secret = randomBytes(32).toString('hex')

async function as(staffId: string, role: 'PLATFORM_ADMIN' | 'SUPPORT') {
  const now = Math.floor(Date.now() / 1000)
  state.token = await signOpsSession(
    { staffId, email: `${role === 'PLATFORM_ADMIN' ? 'ops' : 'support'}@example.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 },
    secret,
  )
}
const rows = <T>(sql: string) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows
  })
const slip = (topupId: string) => readSlip(new Request('http://ops.test/x'), { params: Promise.resolve({ topupRef: ref(topupId) }) })
const topups = async () => (await (await listTopups()).json()) as { topups: { topupRef: string; hasSlip?: boolean }[] }

async function mounted(element: () => Promise<Parameters<ReturnType<typeof createRoot>['render']>[0]>, check: (host: HTMLElement) => void) {
  const host = document.createElement('div')
  document.body.append(host)
  const reactRoot = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string) =>
    url.startsWith('/api/ops/kyb/cases')
      ? listCases(new Request(`http://ops.test${url}`))
      : url.endsWith('/topups')
        ? listTopups()
        : new Response('{}', { status: 404 }),
  )
  try {
    const node = await element()
    await act(async () => reactRoot.render(node))
    await vi.waitFor(async () => {
      await act(async () => {})
      check(host)
    }, 10_000)
  } finally {
    await act(async () => reactRoot.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ops-b27-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('OPS_SESSION_SECRET', secret)
  vi.stubEnv('APP_PROFILE', 'local')
  // where the admin app's disk-mirrored object storage puts an uploaded slip
  const file = path.join(root, 'objects', ...SLIP_KEY.split('/'))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, SLIP)
  fx = await createTestDb()
  state.db.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true)")
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@example.test', 'ops'), ($2, 'support@example.test', 'support'), ($3, 'a@shop.test', 'a'), ($4, 'ops2@example.test', 'ops2')`,
      [OPS, SUPPORT, OWNER_A, OPS_2],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'SUPPORT'), ($3, 'PLATFORM_ADMIN')`, [OPS, SUPPORT, OPS_2])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b27-ops-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'b27-ops-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [TENANT_A, TENANT_B])
    // B has no slip; the third row names A's file from B's workspace
    await tx.query(
      `INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, note)
       VALUES ($1, $4, 'USD', 'MANUAL', 50000, $6, 'REF-A'), ($2, $5, 'USD', 'MANUAL', 70000, NULL, 'REF-B'), ($3, $5, 'USD', 'MANUAL', 100, $6, 'REF-C')`,
      [TOPUP_A, TOPUP_B, TOPUP_FOREIGN, TENANT_A, TENANT_B, SLIP_KEY],
    )
    for (const [caseId, tenantId, name] of [
      [CASE_A, TENANT_A, 'A Co'],
      [CASE_B, TENANT_B, 'B Co'],
    ]) {
      await tx.query("INSERT INTO kyb_case (id, tenant_id, status) VALUES ($1, $2, 'NOT_SUBMITTED')", [caseId, tenantId])
      await tx.query(
        `INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country)
         VALUES ($1, $2, 'QA Owner', true, 100, 'MY', 'MY')`,
        [tenantId, caseId],
      )
      await tx.query(
        `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
         VALUES ($1, $2, 'REGISTRATION_CERT', $3, 'reg.pdf', 'application/pdf', 16384, repeat('b', 64))`,
        [tenantId, caseId, `kyb/${tenantId}/reg.pdf`],
      )
      await tx.query(
        `UPDATE kyb_case SET status = 'IN_REVIEW', submitted_at = now(), registration_country = 'MY', registration_no = $2, legal_name = $3,
                legal_representative = 'QA Owner', registered_address = 'QA address', risk_level = 'LOW' WHERE id = $1`,
        [caseId, `REG-${name}`, name],
      )
    }
    await tx.query("UPDATE kyb_case SET status = 'REJECTED', decided_at = now(), decision_reason = 'QA test rejection' WHERE id = $1", [CASE_B])
  })
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
  await rm(root, { recursive: true, force: true })
})

describe('top-up slip on the Ops confirmation card', () => {
  it('opens for staff who confirm top-ups, is audited and shown on the card', async () => {
    await as(OPS, 'PLATFORM_ADMIN')
    const list = await topups()
    expect(list.topups.find((t) => t.topupRef === ref(TOPUP_A))?.hasSlip).toBe(true)
    expect(list.topups.find((t) => t.topupRef === ref(TOPUP_B))?.hasSlip).toBe(false)

    const response = await slip(TOPUP_A)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="transfer-slip.pdf"')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(SLIP)
    expect(
      await rows(
        `SELECT tenant_id::text AS tenant, actor_type, actor_id::text AS actor, target_id::text AS target FROM audit_log WHERE action = 'wallet.transfer_slip.open'`,
      ),
    ).toEqual([{ tenant: TENANT_A, actor_type: 'STAFF', actor: OPS, target: TOPUP_A }])

    await mounted(
      async () => createElement(BankTopupPanel, { locale: 'en' }),
      (host) => {
        const links = [...host.querySelectorAll('a[data-topup-slip]')].map((a) => a.getAttribute('href'))
        expect(links).toContain(`/api/ops/wallet-metering/topups/${ref(TOPUP_A)}/slip`)
        expect(links).not.toContain(`/api/ops/wallet-metering/topups/${ref(TOPUP_B)}/slip`)
      },
    )
  }, 60_000)

  it('is refused to other roles and never crosses workspaces', async () => {
    await as(SUPPORT, 'SUPPORT')
    expect((await slip(TOPUP_A)).status).toBe(403)
    expect((await topups()).topups.some((t) => t.hasSlip)).toBe(false)

    await as(OPS, 'PLATFORM_ADMIN')
    expect((await slip(TOPUP_B)).status).toBe(404)
    expect((await slip(TOPUP_FOREIGN)).status).toBe(404)
    expect(await rows(`SELECT 1 AS one FROM audit_log WHERE action = 'wallet.transfer_slip.open' AND tenant_id = '${TENANT_B}'`)).toEqual([])
  })
})

describe('KYB case page figures', () => {
  const ownerText = (host: HTMLElement) => host.querySelector('[data-kyb-ubo-summary] dd')?.textContent
  const casePage = (check: (host: HTMLElement) => void) => mounted(() => KybCasePage({ params: Promise.resolve({ caseId: CASE_A }) }), check)

  it('counts every queue before any tab is clicked, and the declared owners once a view is approved', async () => {
    await as(OPS, 'PLATFORM_ADMIN')
    await casePage((host) => {
      const count = (bucket: string) => host.querySelector(`[data-kyb-queue-filter="${bucket}"] span:last-child`)?.textContent
      expect([count('PENDING'), count('NEEDS_INFO'), count('RESOLVED')]).toEqual(['1', '0', '1'])
      // the owner rows are closed until another staff member approves the view
      expect(ownerText(host)).toBe('Shown after an approved view request')
    })

    const db = await state.db()
    await changeKybViewAccessInDb(db, { staffId: OPS, caseId: CASE_A, body: { op: 'request', reason: 'review the declared owners' } })
    await changeKybViewAccessInDb(db, { staffId: OPS_2, caseId: CASE_A, body: { op: 'approve', reason: 'needed for the review' } })
    await casePage((host) => expect(ownerText(host)).toMatch(/^1 /))

    // the other workspace's case stays closed
    const other = (await (await listCases(new Request(`http://ops.test/api/ops/kyb/cases?caseId=${CASE_B}`))).json()) as {
      cases: { uboCount: number | null }[]
    }
    expect(other.cases.map((c) => c.uboCount)).toEqual([null])

    await as(SUPPORT, 'SUPPORT')
    const seen = (await (await listCases(new Request(`http://ops.test/api/ops/kyb/cases?caseId=${CASE_A}`))).json()) as { cases: { uboCount: number | null }[] }
    expect(seen.cases.map((c) => c.uboCount)).toEqual([null])
  }, 60_000)
})
