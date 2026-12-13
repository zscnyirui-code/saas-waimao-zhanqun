// B2-02/03/04/05/14 + B3-01. Synthetic extracted values and check receipts, not OCR or real documents.
// Both member confirmations, the risk floor, the audit trail and the merchant GET use the same migrated database.
import { createHash, randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/company/numeric-facts/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

async function seed(t: TestDb) {
  const tenantId = randomUUID(),
    owner = randomUUID(),
    editor = randomUUID(),
    versionId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO pack_version(id,pack_id,version) SELECT $1,id,'2.0' FROM industry_pack WHERE code='lighting'", [versionId])
    await tx.query(
      `INSERT INTO attribute_def(pack_version_id,key,layer,subject_types,value_type,risk_level,names)
       VALUES ($1,'founded_year','COMMON','{COMPANY}','number','HIGH','{"zh-CN":"成立年份","en":"Year founded"}')`,
      [versionId],
    )
    await tx.query('UPDATE pack_version SET status=\'PUBLISHED\',published_at=now(),changelog=\'{"en":"Fixture"}\' WHERE id=$1', [versionId])
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'b2-year-review','Fixture Lighting','示例','MY','lighting','2.0','ACTIVE')",
      [tenantId],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@founding.example','Owner'),($2,'editor@founding.example','Editor')", [
      owner,
      editor,
    ])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'EDITOR')", [tenantId, owner, editor])
  })
  return { tenantId, owner, editor }
}

it('成立年份更正：登记证明通过检查仍保留原档案，成员确认才切换并保留两版材料和审计', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const { tenantId, owner, editor } = await seed(t)
    const db = createEntryDb(t.appDriver, 'admin')
    const member = { tenantId, userId: editor }
    const ctx = { ...member, actor: 'MEMBER' as const }
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue({ tenantId, userId: owner })
    const repo = createPgDatabaseRepositories(db)
    const key = 'founded_year'
    const value = (n: number) => ({ t: 'number' as const, n })
    async function register(kind: 'profile' | 'registration', year: number) {
      const bytes = Buffer.from('Fixture ' + kind + '; year=' + year)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const { sourceFileId } = await repo.registerSourceFileInDb({
        ...member,
        fileName: kind + '.txt',
        mimeType: 'text/plain',
        sizeBytes: bytes.length,
        sha256,
        storageKey: 'fixture/' + sha256,
      })
      return { sourceFileId, sha256 }
    }
    async function propose(year: number) {
      const source = await register('profile', year)
      const proof = await register('registration', year)
      const { id } = await repo.createDraftFactInDb({
        ...member,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: key,
        value: value(year),
        origin: 'EXTRACTED',
        sourceFileId: source.sourceFileId,
      })
      const { rows } = await db.asTenant(ctx, (tx) =>
        tx.query(
          "INSERT INTO fact_evidence(tenant_id,fact_id,kind,source_file_id,created_by) VALUES($1,$2,'REGISTRATION',$3,$4) RETURNING check_status,checked_at",
          [tenantId, id, proof.sourceFileId, editor],
        ),
      )
      expect(rows).toEqual([{ check_status: 'PENDING', checked_at: null }])
      return { id, year, source, proof }
    }
    type Revision = Awaited<ReturnType<typeof propose>>
    async function profile(active: Revision | null, pending?: Revision) {
      const response = await GET()
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toMatch(/private.*no-store/i)
      expect(await response.json()).toStrictEqual({ numericFacts: active ? { founded_year: value(active.year) } : {} })
      const reader = createPgDatabaseRepositories(db).factReaderForTenant(tenantId, owner)
      const current = await reader.confirmedFor('COMPANY', null)
      expect(current).toMatchObject(active ? [{ id: active.id, status: 'CONFIRMED', riskLevel: 'HIGH', value: value(active.year) }] : [])
      if (pending) {
        const draft = (await reader.getMany([pending.id])).get(pending.id)
        expect(draft).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH', value: value(pending.year) })
      }
    }
    async function confirmAfterCheck(next: Revision, previous: Revision | null, userId: string) {
      await profile(previous, next)
      // Only the check provider's response is simulated. It cannot confirm on behalf of a member.
      await t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const { rows } = await tx.query(
          'UPDATE fact_evidence SET check_status=\'PASSED\',checked_at=now(),check_result=\'{"founded":"match"}\' WHERE tenant_id=$1 AND fact_id=$2 AND source_file_id=$3 RETURNING check_status',
          [tenantId, next.id, next.proof.sourceFileId],
        )
        expect(rows).toEqual([{ check_status: 'PASSED' }])
      })
      await profile(previous, next)
      const { confirmed, supersededFactId } = await repo.confirmFactInDb({ tenantId, factId: next.id, actor: { type: 'USER', id: userId } })
      expect(supersededFactId).toBe(previous?.id ?? null)
      expect(confirmed).toMatchObject({
        id: next.id,
        sourceFileId: next.source.sourceFileId,
        confirmedBy: userId,
        status: 'CONFIRMED',
        value: value(next.year),
      })
      expect(confirmed.confirmedAtIso).toBeTruthy()
      await profile(next)
    }
    const first = await propose(2011)
    await confirmAfterCheck(first, null, editor)
    const revised = await propose(2009)
    expect(new Set([first.source.sourceFileId, first.proof.sourceFileId, revised.source.sourceFileId, revised.proof.sourceFileId]).size).toBe(4)
    await confirmAfterCheck(revised, first, owner)

    const snapshot = await db.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const history = await tx.query(
        `SELECT f.id, f.value, f.status, f.supersedes_id, f.confirmed_by, f.origin, f.risk_level,
              s.sha256 AS source_hash, p.sha256 AS proof_hash, e.kind, e.check_status, e.created_by
         FROM fact f
         JOIN fact_evidence e ON (e.tenant_id, e.fact_id) = (f.tenant_id, f.id)
         JOIN source_file s ON (s.tenant_id, s.id) = (f.tenant_id, f.source_file_id)
         JOIN source_file p ON (p.tenant_id, p.id) = (e.tenant_id, e.source_file_id)
        WHERE f.tenant_id=$1 AND f.attribute_key=$2 ORDER BY f.supersedes_id NULLS FIRST`,
        [tenantId, key],
      )
      const audit = await tx.query("SELECT actor_id,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='fact.confirm' AND target_type='FACT'", [
        tenantId,
      ])
      return { history: history.rows, audit: audit.rows }
    })
    const record = (rev: Revision) => ({
      id: rev.id,
      value: value(rev.year),
      risk_level: 'HIGH',
      origin: 'EXTRACTED',
      kind: 'REGISTRATION',
      created_by: editor,
      check_status: 'PASSED',
      source_hash: rev.source.sha256,
      proof_hash: rev.proof.sha256,
    })
    expect(snapshot.history).toEqual([
      { ...record(first), status: 'SUPERSEDED', supersedes_id: null, confirmed_by: editor },
      { ...record(revised), status: 'CONFIRMED', supersedes_id: first.id, confirmed_by: owner },
    ])
    const auditEntry = (actor_id: string, target_id: string, supersededFactId: string | null) => ({
      actor_id,
      target_id,
      metadata: { subjectType: 'COMPANY', attributeKey: key, supersededFactId },
    })
    expect(snapshot.audit).toHaveLength(2)
    expect(snapshot.audit).toEqual(expect.arrayContaining([auditEntry(editor, first.id, null), auditEntry(owner, revised.id, first.id)]))
  } finally {
    await t.close()
  }
}, 150_000)
