// B2-10 / B2-11: expiry reminders and "where is this fact used" computed from stored rows, then page drafts moved to the new value.
// Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFactTracking, syncFactPages } from '@/server/fact-tracking'
import { confirmMerchantDraftFact, createMerchantDraftFact } from '@/server/merchant-catalog-ledger'
import { createHomeDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe('fact expiry reminders and usage tracking', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}
  const siteId = '5a000000-0000-4000-8000-000000000001'

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['viewer', 'acme', 'VIEWER'],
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
  })
  afterAll(async () => {
    await tdb.close()
  })

  const as = (who: string) => sessions[who] as AdminSession
  const confirmed = async (attributeKey: string, n: number, validUntil: string | null = null) => {
    const draft = await createMerchantDraftFact(db, as('owner'), {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      value: { t: 'number', n },
      validUntil,
    })
    await confirmMerchantDraftFact(db, as('owner'), draft.id)
    return draft.id
  }

  it('reminds at 30 and 7 days, lists the pages that use a changed fact and moves their drafts', async () => {
    const soon = await confirmed('employee_count', 80, day(5))
    await confirmed('production_lines', 4, day(20))
    await confirmed('annual_capacity', 900, day(90))
    const { pageId } = await createHomeDraft(db, as('owner'), siteId, 'en', {
      root: { props: { title: 'Home' } },
      content: [{ type: 'FactoryStats', props: { id: 'stats', title: 'Numbers', items: [{ label: 'Staff', value: { $fact: soon } }] } }],
    })

    const before = await readFactTracking(db, as('owner'))
    expect(before.expiring.map((f) => [f.attributeKey, f.daysLeft, f.useCount])).toEqual([
      ['employee_count', 5, 1],
      ['production_lines', 20, 0],
    ])
    expect(before.used).toMatchObject([{ factId: soon, state: 'current', uses: [{ kind: 'page', id: pageId, label: '/' }] }])
    await expect(syncFactPages(db, as('owner'), soon)).rejects.toMatchObject({ code: 'conflict' })

    const next = await confirmed('employee_count', 95)
    const changed = await readFactTracking(db, as('owner'))
    expect(changed.used).toMatchObject([{ factId: soon, state: 'replaced', replacement: { factId: next, value: '95' }, uses: [{ id: pageId }] }])

    expect(await readFactTracking(db, as('other'))).toMatchObject({ expiring: [], used: [] })
    await expect(syncFactPages(db, as('other'), soon)).rejects.toMatchObject({ code: 'conflict' })
    await expect(syncFactPages(db, as('viewer'), soon)).rejects.toMatchObject({ code: 'forbidden' })

    expect(await syncFactPages(db, as('owner'), soon)).toEqual({ pages: 1 })
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ draft_version: number; draft: string }>('SELECT draft_version, draft_data::text AS draft FROM page WHERE id=$1', [pageId]))
        .rows[0]
    })
    expect(stored?.draft_version).toBe(2)
    expect(stored?.draft).toContain(next)
    expect(stored?.draft).not.toContain(soon)
    expect((await readFactTracking(db, as('owner'))).used).toMatchObject([{ factId: next, state: 'current' }])
  })

  it('counts a fact as expired from its expiry date on', async () => {
    const id = await confirmed('founded_year', 2001, day(1))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE fact SET valid_until = $2::date WHERE id = $1', [id, day(0)])
    })
    expect((await readFactTracking(db, as('owner'))).expiring[0]).toMatchObject({ factId: id, daysLeft: 0 })
  })
})
