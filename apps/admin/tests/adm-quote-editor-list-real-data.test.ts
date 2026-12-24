// Item #81: /quotes/editor hands the workbench this workspace's stored quotes and enables its actions.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('@/components/desktop/sales-quotes', () => ({ SalesQuotesDesktop: () => null }))

import QuotesEditorPage from '@/app/quotes/editor/page'

const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const ownerA = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const ownerB = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }
const quoteA = 'cccccccc-1111-4111-8111-111111111111'

describe('#81 /quotes/editor', () => {
  let tdb: TestDb
  const workbench = async () => (await QuotesEditorPage({})).props.children.props

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgres://test'
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quote-a','A','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quote-b','B','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${ownerA.userId}','owner@a.example.test','a'), ('${ownerB.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantA}','${ownerA.userId}','OWNER'), ('${tenantB}','${ownerB.userId}','OWNER');
      INSERT INTO quote(id,tenant_id,kind,currency,locale,incoterm,incoterm_place) VALUES ('${quoteA}','${tenantA}','QUOTE','USD','en','FOB','Ningbo');`)
  }, 120_000)

  afterAll(async () => {
    delete process.env.DATABASE_URL
    await tdb?.close()
  })

  it('passes the stored quotes of this workspace only, with actions on', async () => {
    ctx.session = ownerA
    const a = await workbench()
    expect(a.liveEnabled).toBe(true)
    expect(a.initialSnapshot.quotes.map((q: { id: string }) => q.id)).toEqual([quoteA])

    ctx.session = ownerB
    expect((await workbench()).initialSnapshot.quotes).toEqual([])
  })
})
