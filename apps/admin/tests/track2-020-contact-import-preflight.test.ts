import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/crm/contacts/import/route'
import {
  applyDryRunOverlayToPreview,
  buildDryRunRequestPayload,
  buildInitialImportRequestPayload,
  evaluateMappedCsvRows,
  parseImportApiResponse,
} from '../src/app/customers/import/preview/import-preview-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a5200000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const B = { tenantId: id(2), userId: id(21) }
const SCOPED = { tenantId: A.tenantId, userId: id(12) }
const VIEWER = { tenantId: A.tenantId, userId: id(13) }
const ORIGIN = 'https://merchant.example.test'
const PATH = '/api/crm/contacts/import'
const CSV = [
  ['a-only@example.test', 'Replacement A'],
  ['b-only@example.test', 'Replacement B'],
  ['fresh@example.test', 'Fresh'],
]
const MAPPED = evaluateMappedCsvRows(CSV, ['email', 'name'])
const send = (path: string, body: string) =>
  POST(new Request(ORIGIN + path, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body }))

describe('Track 2 #020 authenticated contact import dry-run', () => {
  let fx: TestDb
  let db: Db
  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
        ('${A.tenantId}','preview-a','Preview A','A','SG','lighting','1.0','ACTIVE',true),
        ('${B.tenantId}','preview-b','Preview B','B','SG','lighting','1.0','ACTIVE',false);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${A.userId}','owner-a@preview.example','A'), ('${B.userId}','owner-b@preview.example','B'),
        ('${SCOPED.userId}','sales@preview.example','Sales'), ('${VIEWER.userId}','viewer@preview.example','Viewer');
      INSERT INTO membership(tenant_id,user_id,role,status) VALUES
        ('${A.tenantId}','${A.userId}','OWNER','ACTIVE'), ('${B.tenantId}','${B.userId}','OWNER','ACTIVE'),
        ('${A.tenantId}','${SCOPED.userId}','SALES','ACTIVE'), ('${A.tenantId}','${VIEWER.userId}','VIEWER','ACTIVE');
      INSERT INTO contact(tenant_id,email,name,source,created_by) VALUES
        ('${A.tenantId}','a-only@example.test','Private A name','MANUAL','${A.userId}'),
        ('${B.tenantId}','b-only@example.test','Private B name','MANUAL','${B.userId}'); COMMIT;`)
    getDb.mockResolvedValue(db)
  }, 180_000)
  afterAll(() => fx?.close())
  const snapshot = (session: typeof A) =>
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => ({
      contacts: (
        await tx.query('SELECT id,email,name,source,data_source,created_by,updated_at FROM contact WHERE tenant_id=$1 ORDER BY email', [session.tenantId])
      ).rows,
      audits: (await tx.query("SELECT metadata FROM audit_log WHERE tenant_id=$1 AND action='contact.csv_import'", [session.tenantId])).rows,
      effects: (
        await tx.query(
          'SELECT (SELECT count(*) FROM outbound_message WHERE tenant_id=$1)::int AS outbound, (SELECT count(*) FROM workflow_run WHERE tenant_id=$1)::int AS workflows, (SELECT count(*) FROM notification WHERE tenant_id=$1)::int AS notices',
          [session.tenantId],
        )
      ).rows,
    }))

  it('real preview payload produces submitted per-row statuses and exact counts with no writes; later explicit commit remains tenant isolated', async () => {
    const built = buildDryRunRequestPayload(MAPPED.allRows, 'Synthetic preview')
    if (!built.ok) throw new Error('Expected valid preview')
    const beforeA = await snapshot(A),
      beforeB = await snapshot(B)
    for (const [session, duplicate] of [
      [A, 'a-only@example.test'],
      [B, 'b-only@example.test'],
    ] as const) {
      currentSession.mockResolvedValue(session)
      const res = await send(built.url, built.body)
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('private, no-store')
      const body = await res.json()
      expect(body).toMatchObject({ dryRun: true, imported: 2, skipped: 1, failed: 0 })
      expect(body.rows).toEqual(CSV.map(([email]) => ({ email, status: email === duplicate ? 'skipped_duplicate' : 'valid' })))
      expect(JSON.stringify(body)).not.toMatch(/Private [AB] name|a5200000/)
      const parsed = parseImportApiResponse(res.status, body)
      if (parsed.kind !== 'ok') throw new Error('Preview API response must be consumable by the real workbench')
      const shown = applyDryRunOverlayToPreview(MAPPED.previewRows, parsed.rows)
      expect(shown.map((row) => [row.fields.email, row.status])).toEqual(CSV.map(([email]) => [email, email === duplicate ? 'skipped_duplicate' : 'valid']))
      const replay = await send(built.url, built.body)
      expect(replay.status).toBe(200)
      expect(await replay.json()).toEqual(body)
      expect(await snapshot(A)).toEqual(beforeA)
      expect(await snapshot(B)).toEqual(beforeB)
    }
    currentSession.mockResolvedValue(A)
    const commit = buildInitialImportRequestPayload(MAPPED.allRows, 'Synthetic preview')
    if (!commit.ok) throw new Error('Expected valid commit')
    const final = await send(commit.url, commit.body)
    expect(final.status).toBe(200)
    expect(await final.json()).toEqual({ imported: 2, skipped: 1 })
    const afterA = await snapshot(A)
    expect(afterA.contacts).toHaveLength(3)
    expect(afterA.contacts[0]).toEqual(beforeA.contacts[0])
    expect(afterA.contacts.slice(1)).toMatchObject([
      { email: 'b-only@example.test', name: 'Replacement B', source: 'IMPORT', data_source: 'Synthetic preview', created_by: A.userId },
      { email: 'fresh@example.test', name: 'Fresh', source: 'IMPORT', data_source: 'Synthetic preview', created_by: A.userId },
    ])
    expect(afterA.audits).toEqual([{ metadata: { imported: 2, skipped: 1 } }])
    expect(afterA.effects).toEqual(beforeA.effects)
    expect(await snapshot(B)).toEqual(beforeB)
  })

  it('strict dry-run selector and existing role guards cannot disclose restricted tenant duplicate information or mutate data', async () => {
    const body = JSON.stringify({ csv: 'email,name\na-only@example.test,Attempt', dataSource: 'Synthetic preview' })
    const before = await snapshot(A)
    currentSession.mockResolvedValue(null)
    expect((await send(PATH + '?dryRun=1', body)).status).toBe(401)
    for (const session of [SCOPED, VIEWER, { tenantId: A.tenantId, userId: B.userId }]) {
      currentSession.mockResolvedValue(session)
      const denied = await send(PATH + '?dryRun=1', body)
      expect(denied.status).toBe(403)
      expect(await denied.json()).toEqual({ code: 'forbidden' })
    }
    currentSession.mockResolvedValue(A)
    for (const query of ['?dryRun=0', '?dryRun=1&dryRun=1', '?dryRun=1&tenantId=' + B.tenantId, '?tenantId=' + B.tenantId])
      expect((await send(PATH + query, body)).status).toBe(400)
    const duplicates = await send(
      PATH + '?dryRun=1',
      JSON.stringify({ csv: 'email,name\nnew-duplicate@example.test,First\nnew-duplicate@example.test,Later', dataSource: 'Synthetic preview' }),
    )
    expect(duplicates.status).toBe(200)
    expect(await duplicates.json()).toEqual({
      dryRun: true,
      imported: 1,
      skipped: 1,
      failed: 0,
      rows: [{ email: 'new-duplicate@example.test', status: 'valid' }],
    })
    expect(await snapshot(A)).toEqual(before)
  })
})
