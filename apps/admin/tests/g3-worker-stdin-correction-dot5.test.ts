// G3-01/05: import the one-record worker in this Vitest process. Only process I/O,
// a shared local worker connection, and the admin session/connection are fixtures.
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { SocialPostMetricSnapshot } from '@platform/db-repositories/social-post-metric-snapshot'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb, connectFromEnv } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn(), connectFromEnv: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@platform/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db')>()), connectFromEnv }))

const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
const userId = 'aaaaaaaa-1111-0000-0000-000000000001'
const postId = 'a7000000-0000-0000-0000-000000000001'

async function fixture(t: TestDb, admin: Db) {
  // Only the synthetic seed from 0730; no external publication or account.
  const sql = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
  const end = sql.indexOf('-- ---------- 1. 闸门结果')
  if (end <= 0) throw new Error('Missing 0730 seed boundary')
  await t.admin.exec(sql.slice(0, end) + '\nRESET ALL;')
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id=$1", [tenantId])
    await tx.query(
      `INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
      SELECT tenant_id,id,content_revision,id,g,true,'rules@1' FROM social_post
      CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
      WHERE tenant_id=$1 AND id=$2`,
      [tenantId, postId],
    )
    await tx.query("UPDATE social_post SET status='GATE_PASSED',autopilot_grant_id=$2 WHERE id=$1", [postId, 'a6600000-0000-0000-0000-000000000001'])
  })
  await admin.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [postId])
  })
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('INSERT INTO post_attempt(tenant_id,post_id,attempt_no) VALUES ($1,$2,1)', [tenantId, postId])
    await tx.query("UPDATE post_attempt SET status='SUCCEEDED',external_post_id='local-observation' WHERE post_id=$1", [postId])
    const result = await tx.query<{ published_at: Date }>("UPDATE social_post SET status='PUBLISHED' WHERE id=$1 RETURNING published_at", [postId])
    const row = result.rows[0]
    if (!row) throw new Error('Missing fixture post')
    return row.published_at.toISOString()
  })
}

async function runRecord(worker: Db, record: SocialPostMetricSnapshot, status: 'stored' | 'unchanged') {
  // Re-evaluate the actual top-level script once per stdin stream. Never use a
  // database URL; the script closes only its local handle, not the shared test DB.
  vi.resetModules()
  expect((await import('@platform/db')).connectFromEnv).toBe(connectFromEnv)
  const close = vi.fn(async () => {})
  connectFromEnv.mockClear().mockResolvedValueOnce({ ...worker, close })
  const bytes = Buffer.from(JSON.stringify(record) + '\n')
  const segments: Buffer[] = []
  for (let offset = 0; offset < bytes.length; offset += 7) segments.push(bytes.subarray(offset, offset + 7))
  const stdin = Readable.from(segments)
  const stdout = vi.fn(() => true)
  const stderr = vi.fn(() => true)
  const io = { env: {}, stdin, stdout: { write: stdout }, stderr: { write: stderr }, exitCode: 0 }
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    vi.stubGlobal('process', Object.create(process, Object.getOwnPropertyDescriptors(io)))
    await import('../../../packages/db-repositories/scripts/store-social-post-metric.ts')
    expect(process.exitCode).toBe(0)
    expect(stdin.readableEnded).toBe(true)
    expect(connectFromEnv.mock.calls).toEqual([[{ entry: 'worker' }]])
    expect(close).toHaveBeenCalledTimes(1)
    expect(output.mock.calls).toEqual([[JSON.stringify({ status })]])
    expect(stdout).not.toHaveBeenCalled()
    expect(stderr).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    output.mockRestore()
  }
}

async function readHistory() {
  currentSession.mockResolvedValueOnce({ tenantId, userId })
  const response = await GET(new Request(`https://merchant.example.test/api/merchant/social-posts/${postId}/metric-history`), {
    params: Promise.resolve({ postId }),
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

it('carries a chunked correction through the stdin worker to metric history and replays without another audit', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Local worker fixture'))
  try {
    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    const fetchedAt = await fixture(t, admin)
    const day = fetchedAt.slice(0, 10)
    const state = () =>
      admin.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const records = await tx.query(
          `SELECT id,as_of_date,fetched_at,updated_at,reach::text,engagements::text,clicks::text
        FROM social_post_metric WHERE tenant_id=$1 AND social_post_id=$2`,
          [tenantId, postId],
        )
        const audits = await tx.query(
          `SELECT id,metadata->>'day' AS day FROM audit_log
        WHERE tenant_id=$1 AND target_id=$2 AND actor_type='SYSTEM' AND action='social.metric.store' ORDER BY id`,
          [tenantId, postId],
        )
        return { records: records.rows, audits: audits.rows }
      })
    const first = { reach: '9007199254740995', engagements: '0', clicks: null }
    const original = { tenantId, postId, day, fetchedAt, ...first }
    await runRecord(worker, original, 'stored')
    expect(await readHistory()).toEqual({ snapshots: [{ asOfDate: day, ...first }] })
    const baseline = await state()
    expect(baseline.records).toMatchObject([{ id: expect.any(String), as_of_date: day, ...first }])
    expect(baseline.audits).toMatchObject([{ day }])

    const [clock] = (await t.admin.query<{ stamp: Date }>('SELECT statement_timestamp() AS stamp')).rows
    if (!clock) throw new Error('Missing observation time')
    const revised = { reach: '9007199254740993', engagements: null, clicks: '0' }
    const correction = { ...original, fetchedAt: clock.stamp.toISOString(), ...revised }
    expect(correction.fetchedAt > fetchedAt).toBe(true)
    await runRecord(worker, correction, 'stored')
    const expected = { snapshots: [{ asOfDate: day, ...revised }] }
    expect(await readHistory()).toEqual(expected)
    const corrected = await state()
    expect(corrected.records).toMatchObject([{ id: baseline.records[0]?.id, as_of_date: day, fetched_at: clock.stamp, ...revised }])
    expect(corrected.audits).toMatchObject([{ day }, { day }])
    expect(corrected.audits).toContainEqual(baseline.audits[0])

    await runRecord(worker, correction, 'unchanged')
    expect(await readHistory()).toEqual(expected)
    expect(await state()).toEqual(corrected)
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    fetchSpy.mockRestore()
    await t.close()
  }
}, 120_000)
