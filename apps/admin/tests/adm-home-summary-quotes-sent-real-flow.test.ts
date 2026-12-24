// #24 /dashboard-summary "Quotes sent": counted from the workspace's stored quotes through the real `admin` database entry.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/home/summary/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

const id = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [id(1, 1), id(1, 2)]
const [OWNER_A, OWNER_B, EDITOR_A] = [id(2, 1), id(2, 2), id(2, 3)]
let tdb: TestDb

/** Two-decimal amounts, one line each; `sent` of them are issued the way the product issues a quote. */
const seed = (tenant: string, owner: string, first: number, sent: number, drafts: number) => {
  const ids = Array.from({ length: sent + drafts }, (_, i) => `('${id(8, first + i)}','${tenant}','PROFORMA','USD')`)
  const issued = Array.from({ length: sent }, (_, i) => `'${id(8, first + i)}'`).join(',')
  return `
    SET ROLE app_user; SET app.tenant_id='${tenant}'; SET app.user_id='${owner}';
    INSERT INTO quote (id, tenant_id, kind, currency) VALUES ${ids.join(',')};
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      SELECT tenant_id, id, 'LED panel', 10, 100000, 'MANUAL' FROM quote;
    BEGIN;
    UPDATE quote SET status='SENT',approved_by='${owner}',valid_until=now()+interval '30 days',public_token_hash=sha256(convert_to(id::text,'UTF8')) WHERE id IN (${issued});
    INSERT INTO quote_version (tenant_id, quote_id, document) SELECT tenant_id, id, '{}' FROM quote WHERE id IN (${issued});
    COMMIT;
    RESET ROLE; RESET app.tenant_id; RESET app.user_id;`
}

beforeAll(async () => {
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${A}','sent-a','Alpha','Alpha','VN','lighting','1.0','ACTIVE'), ('${B}','sent-b','Bravo','Bravo','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id, email, display_name)
      VALUES ('${OWNER_A}','a@sent.test','A'), ('${OWNER_B}','b@sent.test','B'), ('${EDITOR_A}','e@sent.test','E');
    INSERT INTO membership (tenant_id, user_id, role, status)
      VALUES ('${A}','${OWNER_A}','OWNER','ACTIVE'), ('${B}','${OWNER_B}','OWNER','ACTIVE'), ('${A}','${EDITOR_A}','EDITOR','ACTIVE');
    RESET ROLE;
    ${seed(A, OWNER_A, 1, 2, 1)}
    ${seed(B, OWNER_B, 11, 1, 0)}
  `)
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

const quotesSent = async (tenantId: string, userId: string) => {
  ctx.session = { tenantId, userId }
  const res = await GET(new Request('https://admin.example.test/api/merchant/home/summary'))
  expect(res.status).toBe(200)
  return ((await res.json()) as { stats: { quotesSent: number | null } }).stats.quotesSent
}

it('counts only the sent quotes of this workspace, and stays unknown for a role without quotes', async () => {
  expect(await quotesSent(A, OWNER_A)).toBe(2)
  expect(await quotesSent(B, OWNER_B)).toBe(1)
  expect(await quotesSent(A, EDITOR_A)).toBeNull()
})
