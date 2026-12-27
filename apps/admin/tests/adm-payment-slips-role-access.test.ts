// A role the slip list refuses gets no slip panel, so it sees no failing load or retry under the access message.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (factory: unknown) => factory,
}))

import { GET as listSlips } from '@/app/api/payment-requests/[requestId]/bank-slips/route'
import { BankSlipPanel } from '@/app/quotes/payments/[requestId]/bank-slip-panel'
import Page from '@/app/quotes/payments/[requestId]/page'

const ID = '00000000-0000-4000-8000-000000000001'
const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
const who = {} as Record<(typeof ROLES)[number], { tenantId: string; userId: string }>
let tdb: TestDb

const one = async (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
  })

/** Walks the server element tree for the slip panel. */
function hasPanel(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasPanel)
  if (typeof node !== 'object' || node === null) return false
  const element = node as { type?: unknown; props?: { children?: unknown } }
  return element.type === BankSlipPanel || hasPanel(element.props?.children)
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const tenantId = await one(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ('slips', 'slips', 'slips', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
  )
  for (const role of ROLES) {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role.toLowerCase()}@slips.test`])
    await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [tenantId, userId, role])
    who[role] = { tenantId, userId }
  }
}, 180_000)
afterAll(async () => {
  await tdb?.close()
})

it('shows the slip panel exactly to the roles the slip list does not refuse', async () => {
  const refused: string[] = []
  for (const role of ROLES) {
    mocks.session.mockResolvedValue(who[role])
    const params = Promise.resolve({ requestId: ID })
    const status = (await listSlips(new Request(`http://admin.test/api/payment-requests/${ID}/bank-slips`), { params })).status
    if (status === 403) refused.push(role)
    expect([role, hasPanel(await Page({ params }))]).toEqual([role, status !== 403])
  }
  expect(refused).toContain('VIEWER')
  for (const role of ['OWNER', 'FINANCE', 'SALES']) expect(refused).not.toContain(role)
})
