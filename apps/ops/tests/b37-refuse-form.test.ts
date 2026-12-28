// @vitest-environment happy-dom
// The refuse form on the ops top-up card, in both languages, submitted against the real routes and migrations.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as REFUSE } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/refuse/route'
import { GET } from '../src/app/api/ops/wallet-metering/topups/route'
import { BankTopupPanel } from '../src/app/wallet-metering/bank-topup-panel'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const OPS = '0f510000-0000-4000-8000-000000000001'
const SUPPORT = '0f510000-0000-4000-8000-000000000003'
const OWNER_A = '0f510000-0000-4000-8000-0000000000a1'
const OWNER_B = '0f510000-0000-4000-8000-0000000000b1'
const TENANT_A = '0f510000-0000-4000-8000-0000000000aa'
const TENANT_B = '0f510000-0000-4000-8000-0000000000bb'
const ORIGIN = 'http://ops.test'

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'topup-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'topup-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'ops'), ($2, '3@staff.test', 'support'), ($3, 'a@shop.test', 'a'), ($4, 'b@shop.test', 'b')`,
      [OPS, SUPPORT, OWNER_A, OWNER_B],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'SUPPORT')`, [OPS, SUPPORT])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
      TENANT_A,
      OWNER_A,
      TENANT_B,
      OWNER_B,
    ])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [TENANT_A, TENANT_B])
    await tx.query(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', 50000, 'REF-1'), ($2, 'USD', 'MANUAL', 70000, 'REF-2')`,
      [TENANT_A, TENANT_B],
    )
  })
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 150)))

describe('the refuse form', () => {
  it.each([
    ['en', TENANT_A, 'Refuse this transfer', 'Internal reason', 'Note the merchant will read', 'Enter an internal reason'],
    ['zh-CN', TENANT_B, '拒绝这笔转账', '内部原因', '给商户看的说明', '请填写内部原因'],
  ])('%s: names its fields, holds back an empty submit, then refuses that transfer', async (locale, tenantId, open, reason, note, invalid) => {
    await as(OPS, 'FINANCE_OPS')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const posts: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/ops/wallet-metering/topups') return GET()
      posts.push(url)
      const request = new Request(`${ORIGIN}${url}`, { method: 'POST', body: String(init?.body) })
      const headers = new Map([
        ['origin', ORIGIN],
        ['content-type', 'application/json'],
      ])
      Object.defineProperty(request, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
      return REFUSE(request, { params: Promise.resolve({ topupRef: url.split('/').at(-2) ?? '' }) })
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(BankTopupPanel, { locale })))
    await settle()

    // the card of this language's merchant
    const card = [...host.querySelectorAll('article')].find((a) => a.textContent?.includes(tenantId === TENANT_A ? 'A Co' : 'B Co')) as HTMLElement
    const form = card.querySelector('[data-topup-refuse]') as HTMLElement
    expect(form.querySelector('summary')?.textContent).toBe(open)
    const [first, second] = [...form.querySelectorAll('input')] as [HTMLInputElement, HTMLInputElement]
    expect(first.labels?.[0]?.textContent).toContain(reason)
    expect(second.labels?.[0]?.textContent).toContain(note)

    const submit = () => act(async () => void form.querySelector('form')?.requestSubmit())
    await submit()
    expect(form.querySelector('[role="alert"]')?.textContent).toContain(invalid)
    expect(posts).toEqual([])

    first.value = 'bank statement shows nothing'
    second.value = 'No money arrived.'
    await submit()
    await settle()
    expect(posts).toHaveLength(1)
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT status, refusal_note FROM topup WHERE tenant_id = $1', [tenantId])).rows
    })
    expect(stored).toEqual([{ status: 'FAILED', refusal_note: 'No money arrived.' }])
    // the refused card leaves the waiting list
    expect(host.textContent).not.toContain(tenantId === TENANT_A ? 'A Co' : 'B Co')
    await act(async () => root.unmount())
    host.remove()
  })
})
