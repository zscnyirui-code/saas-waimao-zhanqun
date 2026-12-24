// Page item #28 /facts/adjudicate: the chosen value is stored, competing drafts are rejected, each row shows its origin.
// Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chooseFactValue, withFactSources } from '@/server/fact-adjudication'
import { confirmMerchantDraftFact, createMerchantDraftFact, listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('#28 fact adjudication is stored', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
        const { rows } = await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@x.test`, role],
        )
        sessions[name as string] = rows[0] as unknown as AdminSession
      }
    })
  })
  afterAll(async () => {
    await tdb.close()
  })

  const draft = (n: number) =>
    createMerchantDraftFact(db, sessions.owner as AdminSession, {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'lead_time_days',
      value: { t: 'number', n },
    })
  const rows = async (who: string) => {
    const session = sessions[who] as AdminSession
    const snapshot = await withFactSources(db, session, await listMerchantFactsSnapshot(db, session))
    return snapshot.items.map((i) => `${i.valueDisplay}:${i.status}:${'origin' in i ? i.origin : ''}`).sort()
  }

  it('keeping the baseline rejects the competing draft, for this workspace only and only with the right', async () => {
    const baseline = await draft(30)
    await confirmMerchantDraftFact(db, sessions.owner as AdminSession, baseline.id)
    await draft(45)

    await expect(chooseFactValue(db, sessions.sales as AdminSession, baseline.id)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(chooseFactValue(db, sessions.other as AdminSession, baseline.id)).rejects.toMatchObject({ code: 'not_found' })
    expect(await rows('owner')).toEqual(['30:CONFIRMED:OWNER_INPUT', '45:DRAFT:OWNER_INPUT'])
    expect(await rows('other')).toEqual([])

    await chooseFactValue(db, sessions.owner as AdminSession, baseline.id)
    expect(await rows('owner')).toEqual(['30:CONFIRMED:OWNER_INPUT', '45:REJECTED:OWNER_INPUT'])
  })
})
