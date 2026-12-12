import { readFileSync } from 'node:fs'
import { type Db, DB_ENTRIES } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
const other = 'bbbbbbbb-0000-0000-0000-000000000002'
const postId = 'a7000000-0000-0000-0000-000000000001'
const missing = 'a7000000-0000-4000-8000-000000000099'
const past = '2026-12-05T16:00:00.000Z'
const later = '2026-12-06T00:01:00.000Z'
const base = { tenantId, postId, day: '2026-12-04', fetchedAt: past, reach: '9007199254740993', engagements: null, clicks: '0' }
let t: TestDb
let worker: Db
let store: (db: Db, data: Record<string, unknown>) => Promise<{ status: 'stored' | 'unchanged' | 'not_found' }>

async function rows(day: string) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{
        tenant: string
        post: string
        reach: string | null
        engagements: string | null
        clicks: string | null
        source: string | null
        at: string
        version: string
      }>(
        `SELECT tenant_id::text AS tenant, social_post_id::text AS post, reach::text, engagements::text, clicks::text,source_ref AS source,
      to_char(fetched_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,xmin::text AS version
      FROM social_post_metric WHERE as_of_date=$1::date ORDER BY tenant_id,social_post_id`,
        [day],
      )
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  worker = createDb(t.appDriver, { roles: DB_ENTRIES.worker.roles })
  // The existing fully synthetic DB scenario leaves a genuine PUBLISHED post after all gates and the successful recorded attempt.
  // No provider calls, real posting or schema/trigger bypass; RESET ALL clears fixture-only session GUCs.
  const fixture = new URL('../../db/tests/sql/0730_f3_publish_gates.sql', import.meta.url)
  await t.execWithNotices(`${readFileSync(fixture, 'utf8')}\nRESET ALL;`)
  await t.admin.exec(`SET ROLE app_platform; UPDATE tenant SET status='ACTIVE' WHERE id IN ('${tenantId}','${other}'); RESET ROLE;`)
  const path = '../src/social-post-metric-snapshot.ts'
  store = (await import(path)).storeSocialPostMetricSnapshot
}, 120_000)
afterAll(async () => {
  await t?.close()
})

describe('G3-01/G3-05 isolated daily cumulative snapshot write', () => {
  it('retains the actual published-post identity, exact bigint, NULL and zero', async () => {
    expect(await store(worker, base)).toEqual({ status: 'stored' })
    const [row, ...more] = await rows(base.day)
    expect(more).toEqual([])
    expect(row).toMatchObject({ tenant: tenantId, post: postId, reach: base.reach, engagements: null, clicks: '0', source: null, at: past })
  })
  it('equal observation and older observations cannot change the row even when payload differs', async () => {
    const data = { ...base, day: '2026-12-03', fetchedAt: later }
    expect(await store(worker, data)).toEqual({ status: 'stored' })
    const before = await rows(data.day)
    for (const when of [later, past]) expect(await store(worker, { ...data, fetchedAt: when, reach: '1' })).toEqual({ status: 'unchanged' })
    expect(await rows(data.day)).toEqual(before)
  })
  it('a newer observation replaces, not adds, counts and preserves unavailable versus zero', async () => {
    const data = { ...base, day: '2026-12-02' }
    await store(worker, data)
    expect(await store(worker, { ...data, fetchedAt: later, reach: '0', engagements: '9223372036854775807', clicks: null })).toEqual({ status: 'stored' })
    expect(await rows(data.day)).toMatchObject([{ reach: '0', engagements: '9223372036854775807', clicks: null, at: later }])
  })
  it('overlapping calls cannot regress a newer observation or create duplicate rows', async () => {
    const data = { ...base, day: '2026-12-01' }
    await Promise.all([store(worker, { ...data, fetchedAt: later, reach: '3' }), store(worker, data)])
    expect(await rows(data.day)).toMatchObject([{ at: later, reach: '3' }])
  })
  it('absent, unpublished, foreign, and suspended-tenant inputs do not create orphan metrics', async () => {
    const data = { ...base, day: '2026-11-30' }
    for (const target of [
      { tenantId, postId: missing },
      { tenantId, postId: 'a7000000-0000-0000-0000-000000000002' },
      { tenantId: other, postId },
    ]) {
      expect(await store(worker, { ...data, ...target })).toEqual({ status: 'not_found' })
    }
    await t.admin.exec(`SET ROLE app_platform; UPDATE tenant SET status='SUSPENDED' WHERE id='${tenantId}'; RESET ROLE;`)
    try {
      expect(await store(worker, data)).toEqual({ status: 'not_found' })
    } finally {
      await t.admin.exec(`SET ROLE app_platform; UPDATE tenant SET status='ACTIVE' WHERE id='${tenantId}'; RESET ROLE;`)
    }
    expect(await rows(data.day)).toEqual([])
  })
  it('refuses all other DB entry role sets, including unrestricted db', async () => {
    const data = { ...base, day: '2026-11-29' }
    for (const entry of ['all', 'edge', 'admin', 'ops'] as const) {
      await expect(store(createDb(t.appDriver, { roles: DB_ENTRIES[entry].roles }), data)).rejects.toThrow()
    }
    expect(await rows(data.day)).toEqual([])
  })
  it('rejects malformed IDs, non-calendar dates, future relative days, or noncanonical timestamps', async () => {
    for (const patch of [
      { tenantId: 'not-an-id' },
      { postId: 'not-an-id' },
      { day: '2026-02-29' },
      { day: '2026-12-06' },
      { fetchedAt: '2026-02-31T12:00:00.000Z' },
      { fetchedAt: '2026-12-05T16:00:00.000+00:00' },
    ]) {
      await expect(store(worker, { ...base, day: '2026-11-28', ...patch })).rejects.toThrow()
    }
    expect(await rows('2026-11-28')).toEqual([])
  })
  it('rejects missing, negative, fractional, padded, over-range, or JS-number counters', async () => {
    for (const invalid of [undefined, '-1', '1.5', '01', '9223372036854775808', 2]) {
      for (const key of ['reach', 'engagements', 'clicks']) await expect(store(worker, { ...base, day: '2026-11-27', [key]: invalid })).rejects.toThrow()
    }
    expect(await rows('2026-11-27')).toEqual([])
  })
})
