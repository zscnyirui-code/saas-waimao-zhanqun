// Page item #30 /facts/intake-parse: the sole-evidence impact list comes from the pages and quotes that really use the fact.
// Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readIntakeImpact } from '@/server/fact-impact'
import { confirmMerchantDraftFact, createMerchantDraftFact } from '@/server/merchant-catalog-ledger'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { createHomeDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('#30 intake impact comes from stored usage', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}
  const siteId = '5a000000-0000-4000-8000-000000000001'
  const titles = { live: 'Published site', draft: 'Page draft' }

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
        const { rows } = await tx.query<AdminSession>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@x.test`, role],
        )
        sessions[name as string] = rows[0] as AdminSession
      }
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, sessions.owner?.tenantId])
    })
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  const as = (who: string) => sessions[who] as AdminSession

  it('lists the page draft and the open quote for the used fact only, for this workspace only', async () => {
    const fact = async (attributeKey: string, n: number) => {
      const draft = await createMerchantDraftFact(db, as('owner'), {
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey,
        value: { t: 'number', n },
      })
      await confirmMerchantDraftFact(db, as('owner'), draft.id)
      return draft.id
    }
    const used = await fact('employee_count', 80)
    await fact('production_lines', 4)
    expect(await readIntakeImpact(db, as('owner'), titles)).toEqual({})

    const { pageId } = await createHomeDraft(db, as('owner'), siteId, 'en', {
      root: { props: { title: 'Home' } },
      content: [{ type: 'FactoryStats', props: { id: 'stats', title: 'Numbers', items: [{ label: 'Staff', value: { $fact: used } }] } }],
    })
    const quote = await createMerchantQuoteDraft(db, as('owner'), {
      currency: 'USD',
      lines: [{ description: 'Lamp', quantity: '20', unitPriceMinor: '500' }],
    })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE quote_line SET source_refs = jsonb_build_object('unitPrice', jsonb_build_object('factId', $2::text)) WHERE quote_id = $1", [
        quote.id,
        used,
      ])
    })

    const impact = await readIntakeImpact(db, as('owner'), titles)
    expect(Object.keys(impact)).toEqual([used])
    expect(impact[used]?.pages).toEqual([{ pageRef: pageId, route: '/', titleLabel: 'Page draft', versionLabel: '' }])
    expect(impact[used]?.quotes).toMatchObject([{ quoteRef: quote.id }])
    expect(await readIntakeImpact(db, as('other'), titles)).toEqual({})
    await expect(readIntakeImpact(db, as('sales'), titles)).rejects.toMatchObject({ code: 'forbidden' })
  })
})
