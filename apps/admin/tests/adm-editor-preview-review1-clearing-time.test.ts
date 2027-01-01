// Clearing old previews has a limited time: the save that it follows never waits longer than some seconds for it. When it is
// stopped the save is stored all the same, whoever runs the server can read about it, and whatever runs later in that
// transaction has the time limits it had before. Real save, real migrations on PGlite.
//
// PGlite has no timer, so it does not stop a statement by itself: the clearing here reads the limits it was given and, when
// they are there, ends the way PostgreSQL ends a statement that ran out of time.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { saveDraft } from '../src/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let rule: string
let session: { tenantId: string; userId: string }
let home: { id: string; version: number; page: PageData }
let shops = 0

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const replaceRule = (sql: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('GRANT CREATE ON SCHEMA public TO app_platform')
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(sql)
    await tx.query('RESET ROLE')
    await tx.query('REVOKE CREATE ON SCHEMA public FROM app_platform')
  })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  rule = (await platform<{ def: string }>("SELECT pg_get_functiondef('c3_clear_preview_versions'::regproc) AS def"))[0]?.def as string
}, 120_000)
afterAll(() => tdb?.close())
beforeEach(async () => {
  session = { tenantId: randomUUID(), userId: randomUUID() }
  const slug = `clearing-time-${++shops}`
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'T', 'T', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [session.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  await platform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const [row] = await platform<{ id: string; version: number; page: PageData }>(
    "SELECT id, draft_version AS version, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND route = '/'",
    [session.tenantId],
  )
  home = row as typeof home
}, 60_000)
afterEach(async () => {
  vi.restoreAllMocks()
  await replaceRule(rule)
})

const LIMITS = `SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock`
type Limits = { statement: string; lock: string }

/** Saves the page in a transaction that has limits of its own; gives back the limits behind the save, in that transaction */
async function save(own: Limits) {
  const seen: { before?: Limits; after?: Limits } = {}
  const watched = {
    ...db,
    asTenant: ((ctx: Parameters<Db['asTenant']>[0], run: Parameters<Db['asTenant']>[1]) =>
      db.asTenant(ctx, async (tx) => {
        await tx.query("SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)", [own.statement, own.lock])
        const query = tx.query.bind(tx)
        const done = await run({
          ...tx,
          query: (async (sql: string, params?: unknown[]) => {
            // what the save itself runs with
            if (sql.includes('INSERT INTO page_version')) seen.before = (await query<Limits>(LIMITS)).rows[0]
            return query(sql, params as never)
          }) as typeof tx.query,
        })
        seen.after = (await query<Limits>(LIMITS)).rows[0]
        return done
      })) as Db['asTenant'],
  } as unknown as Db
  const doc = structuredClone(home.page)
  doc.root = { props: { ...doc.root.props, title: 'Words that must not be lost' } } as typeof doc.root
  const saved = await saveDraft(watched, session, {
    pageId: home.id,
    locale: 'en',
    baseVersion: home.version,
    data: doc,
    requiredBlockIds: [],
    forPreview: true,
  } as never)
  const [draft] = await platform<{ version: number; data: unknown }>(
    'SELECT p.draft_version AS version, v.data FROM page p JOIN page_version v ON v.page_id = p.id AND v.version = p.draft_version WHERE p.id = $1',
    [home.id],
  )
  return { saved, draft, ...seen }
}
const listen = () => {
  const said: string[] = []
  const hear = (...words: unknown[]) => void said.push(words.map((w) => (w instanceof Error ? w.message : String(w))).join(' '))
  vi.spyOn(console, 'error').mockImplementation(hear)
  vi.spyOn(console, 'warn').mockImplementation(hear)
  return said
}
const OWN: Limits[] = [
  { statement: '47s', lock: '11s' },
  { statement: '0', lock: '0' },
]
/** the clearing says which limits it was given */
const RUNS_OUT_OF_TIME = `CREATE OR REPLACE FUNCTION c3_clear_preview_versions() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ BEGIN RAISE EXCEPTION 'canceling statement: statement=% lock=%', current_setting('statement_timeout'), current_setting('lock_timeout')
    USING ERRCODE = '57014'; END $$`
/** as PostgreSQL shows a time limit: 0, 1500ms, 2s, 1min */
const milliseconds = (shown = '') => Number.parseInt(shown, 10) * (shown.endsWith('ms') ? 1 : shown.endsWith('s') ? 1000 : shown.endsWith('min') ? 60_000 : 1)

describe.each(OWN)('in a transaction with statement_timeout $statement and lock_timeout $lock', (own) => {
  it('a clearing that runs out of its few seconds: the save is stored, it is said, and the limits are as before', async () => {
    await replaceRule(RUNS_OUT_OF_TIME)
    const said = listen()
    const { saved, draft, before, after } = await save(own)
    expect(saved).toEqual({ ok: true, draftVersion: home.version + 1 })
    expect(draft?.version).toBe(home.version + 1)
    expect(JSON.stringify(draft?.data)).toContain('Words that must not be lost')
    expect(after).toEqual(before)
    const given = /statement=(\w+) lock=(\w+)/.exec(said.join('\n'))
    expect(given, said.join('\n')).not.toBeNull()
    // about two seconds; 0 is no limit at all
    for (const shown of [given?.[1], given?.[2]]) {
      expect(milliseconds(shown), given?.[0]).toBeGreaterThan(0)
      expect(milliseconds(shown), given?.[0]).toBeLessThanOrEqual(3000)
    }
  }, 60_000)

  it('a clearing that ends in time: the limits are as before too', async () => {
    const said = listen()
    const { saved, before, after } = await save(own)
    expect(saved).toEqual({ ok: true, draftVersion: home.version + 1 })
    expect(before).toBeDefined()
    expect(after).toEqual(before)
    expect(said).toEqual([])
  }, 60_000)
})
