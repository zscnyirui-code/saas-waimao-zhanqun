// /facts: a draft can be corrected and stays corrected; where each value came from is read from stored rows.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current }))

import { PATCH } from '../src/app/api/merchant/facts/[factId]/route'
import { readFactReviewDetails } from '../src/server/merchant-fact-review'

const uid = (n: number) => `9a000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OWNER = { tenantId: uid(1), userId: uid(2) }
const SALES = { tenantId: uid(1), userId: uid(3) }
const OTHER = { tenantId: uid(4), userId: uid(5) }
const TEXT = uid(11)
const NUMBER = uid(12)
const CONFIRMED = uid(13)
const WITH_EVIDENCE = uid(14)
const ORIGIN = 'https://admin.example.test'

describe('/facts draft editing and sources', () => {
  let fx: TestDb
  let db: Db
  const patch = async (who: AdminSession, id: string, body: unknown) => {
    sessionRef.current = who
    const res = await PATCH(
      new Request(`${ORIGIN}/api/merchant/facts/${id}`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ factId: id }) },
    )
    return res.status
  }
  const stored = async (id: string) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ value: unknown; origin: string; status: string }>('SELECT value, origin, status FROM fact WHERE id = $1', [id])).rows[0]
    })

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)
    await fx.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${OWNER.tenantId}', 'facts-a', 'Facts A Ltd.', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${OTHER.tenantId}', 'facts-b', 'Facts B Ltd.', '乙', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${OWNER.userId}', 'owner@a.invalid', 'Owner A', now()), ('${SALES.userId}', 'sales@a.invalid', 'Sales A', now()),
        ('${OTHER.userId}', 'owner@b.invalid', 'Owner B', now());
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${OWNER.tenantId}', '${OWNER.userId}', 'OWNER', 'ACTIVE'), ('${SALES.tenantId}', '${SALES.userId}', 'SALES', 'ACTIVE'),
        ('${OTHER.tenantId}', '${OTHER.userId}', 'OWNER', 'ACTIVE');
      RESET ROLE;
      SET ROLE app_user; SET app.tenant_id = '${OWNER.tenantId}'; SET app.user_id = '${OWNER.userId}';
      INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
        ('${TEXT}', '${OWNER.tenantId}', 'COMPANY', 'workshop_summary', '{"t":"text","text":"6 lines"}', 'OWNER_INPUT'),
        ('${NUMBER}', '${OWNER.tenantId}', 'COMPANY', 'factory_area_sqm', '{"t":"number","n":5000}', 'OWNER_INPUT'),
        ('${WITH_EVIDENCE}', '${OWNER.tenantId}', 'COMPANY', 'employee_count', '{"t":"number","n":40}', 'OWNER_INPUT');
      INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name) VALUES ('${uid(21)}', '${OWNER.tenantId}', 'CE', 'CE-1', 'Facts A Ltd.');
      INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id) VALUES ('${OWNER.tenantId}', '${WITH_EVIDENCE}', 'CERTIFICATE', '${uid(21)}');
      INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at) VALUES
        ('${CONFIRMED}', '${OWNER.tenantId}', 'COMPANY', 'founded_year', '{"t":"number","n":2012}', 'OWNER_INPUT', 'CONFIRMED', '${OWNER.userId}', now());
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;`)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('stores a corrected text and number, and refuses everything else', async () => {
    expect(await patch(OWNER, TEXT, { valueText: '8 SMT lines', validUntil: '2030-01-31' })).toBe(200)
    expect((await stored(TEXT))?.value).toEqual({ t: 'text', text: '8 SMT lines' })
    expect(await patch(OWNER, NUMBER, { valueText: 'about five thousand', validUntil: null })).toBe(400)
    expect(await patch(OWNER, NUMBER, { valueText: '5200', validUntil: null })).toBe(200)
    expect((await stored(NUMBER))?.value).toEqual({ t: 'number', n: 5200 })
    expect(await patch(SALES, NUMBER, { valueText: '1', validUntil: null })).toBe(403)
    expect(await patch(OTHER, NUMBER, { valueText: '1', validUntil: null })).toBe(404)
    expect(await patch(OWNER, CONFIRMED, { valueText: '1999', validUntil: null })).toBe(404)
    expect((await stored(CONFIRMED))?.value).toEqual({ t: 'number', n: 2012 })
  })

  it('refuses to change a draft that already has evidence', async () => {
    expect(await patch(OWNER, WITH_EVIDENCE, { valueText: '45' })).toBe(409)
    expect((await stored(WITH_EVIDENCE))?.value).toEqual({ t: 'number', n: 40 })
  })

  it('reads source and reviewer from stored rows, for the own tenant only', async () => {
    const own = await readFactReviewDetails(db, OWNER)
    expect(own.sources[NUMBER]).toMatchObject({ origin: 'OWNER_INPUT', sourceFileName: null, editableText: '5200' })
    expect(own.sources[CONFIRMED]).toMatchObject({ reviewedBy: 'Owner A', editableText: null })
    expect((await readFactReviewDetails(db, OTHER)).sources).toEqual({})
  })
})
