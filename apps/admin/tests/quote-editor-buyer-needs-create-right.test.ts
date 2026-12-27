// A member who may not create quotes gets no buyer filled into the quote editor from a ?contact= link. Real migrations.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import QuotesEditorPage from '../src/app/quotes/editor/page'

const { requireSession, getDb } = vi.hoisted(() => ({ requireSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession, currentSession: requireSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('@/components/desktop/sales-quotes', () => ({ SalesQuotesDesktop: () => null }))

describe('buyer on /quotes/editor?contact=', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let owner: Member
  let viewer: Member
  let contactId: string

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('buyer-right', 'buyer-right', 'buyer-right', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [],
      )
      const member = async (name: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${name}@buyer.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        return { tenantId, userId }
      }
      owner = await member('owner', 'OWNER')
      viewer = await member('viewer', 'VIEWER')
      contactId = await id("INSERT INTO contact (tenant_id, name, email, country) VALUES ($1, 'Ann', 'ann@buyer.test', 'DE') RETURNING id", [tenantId])
    })
    getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const open = () => QuotesEditorPage({ searchParams: Promise.resolve({ contact: contactId }) })

  it('fills the buyer for a member who may create quotes', async () => {
    requireSession.mockResolvedValue(owner)
    const page = (await open()) as { props: { children: { props: { buyer: { id: string } | null } } } }
    expect(page.props.children.props.buyer?.id).toBe(contactId)
  })

  it('answers not found to a viewer', async () => {
    requireSession.mockResolvedValue(viewer)
    await expect(open()).rejects.toThrow('NEXT_NOT_FOUND')
  })
})
