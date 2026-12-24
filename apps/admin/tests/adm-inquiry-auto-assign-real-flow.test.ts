// Page item #40 /inquiries/rules: saved rules assign a new website inquiry. The inquiry goes in through the real public intake
// (`edge` database entry); the rule is saved through the real admin handler and `admin` entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET, PUT } from '@/app/api/merchant/inquiry-rules/route'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), sales: id(12), membership: id(22) }
const B = { tenant: id(2), owner: id(13) }

describe('#40 saved rules assign new inquiries', () => {
  let tdb: TestDb
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES
        ('${A.tenant}', 'assign-a', 'A', '甲', 'CN', 'ONBOARDING'), ('${B.tenant}', 'assign-b', 'B', '乙', 'CN', 'ONBOARDING');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.owner}', 'o@a.example', 'O'), ('${A.sales}', 's@a.example', 'S'), ('${B.owner}', 'o@b.example', 'O');
      INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
        (gen_random_uuid(), '${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'), ('${A.membership}', '${A.tenant}', '${A.sales}', 'SALES', 'ACTIVE'),
        (gen_random_uuid(), '${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it('assigns a new inquiry from the configured country to the configured member', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    const rules = {
      assignmentMode: 'RULES',
      fallbackAssigneeId: null,
      rules: ['DE', 'SEA', 'MEA', 'LATAM'].map((regionCode) => ({ regionCode, categoryCode: 'ALL', assigneeId: A.membership, enabled: true })),
    }
    const saved = await PUT(
      new Request(`${ORIGIN}/api/x`, { method: 'PUT', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(rules) }),
    )
    expect(saved.status).toBe(200)
    const listed = (await (await GET(new Request(`${ORIGIN}/api/x`))).json()) as { rules: { regionCode: string }[] }
    expect(listed.rules.map((rule) => rule.regionCode)).toEqual(['DE', 'SEA', 'MEA', 'LATAM'])

    const edge = createEntryDb(tdb.appDriver, 'edge')
    for (const [tenantId, country, key] of [
      [A.tenant, 'DE', 'intake-key-germany-a'],
      [A.tenant, 'JP', 'intake-key-japan-aaa'],
      [B.tenant, 'DE', 'intake-key-germany-b'],
      [A.tenant, 'TH', 'intake-key-thailand-a'],
      [A.tenant, 'AE', 'intake-key-emirates-a'],
      [A.tenant, 'BR', 'intake-key-brazil-aaa'],
    ] as const) {
      await acceptPublicInquiryInDb(edge, { tenantId }, { idempotencyKey: key, message: 'quote please', consent: {}, buyerCountry: country })
    }

    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT tenant_id, buyer_country, assignee_id FROM inquiry ORDER BY tenant_id, buyer_country')).rows
    })
    expect(rows).toEqual([
      { tenant_id: A.tenant, buyer_country: 'AE', assignee_id: A.sales },
      { tenant_id: A.tenant, buyer_country: 'BR', assignee_id: A.sales },
      { tenant_id: A.tenant, buyer_country: 'DE', assignee_id: A.sales },
      { tenant_id: A.tenant, buyer_country: 'JP', assignee_id: null },
      { tenant_id: A.tenant, buyer_country: 'TH', assignee_id: A.sales },
      { tenant_id: B.tenant, buyer_country: 'DE', assignee_id: null },
    ])
  })
})
