// A1-09 / R-066. Synthetic version identifiers only. Both drivers run in memory;
// only fixture setup uses the system entry, all receipts use real MEMBER transactions.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

const alpha = { tenantId: 'a1090000-0000-4000-8000-000000000001', userId: 'a1090000-0000-4000-8000-000000000011' }
const beta = { tenantId: 'a1090000-0000-4000-8000-000000000002', userId: 'a1090000-0000-4000-8000-000000000012' }
type Owner = typeof alpha
const original = 'fixture-v1'
const revision = 'fixture-v2'

async function seed(fixture: TestDb) {
  await fixture.db.asSystem({ workflowKey: 'a1.fixture', runId: 'workspaces' }, async (tx) => {
    for (const [slug, { tenantId, userId }] of [
      ['alpha', alpha],
      ['beta', beta],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0')`,
        [tenantId, 'terms-' + slug],
      )
      await tx.query("INSERT INTO user_account (id,email,display_name) VALUES ($1,$2,'Fixture Owner')", [userId, slug + '@example.test'])
      await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
    }
    await tx.query(
      `INSERT INTO legal_document_version (doc_type, version, effective_at)
      VALUES ('TERMS',$1,now() - interval '1 day')`,
      [original],
    )
  })
}

it.each(['pglite', 'bridge'] as const)(
  '同版条款重试返回原回执，甲确认新版时保留两户各自的历史（%s）',
  async (engine) => {
    const fixture = await createTestDb({ engine, files: loadMigrations(), cache: false })
    try {
      await seed(fixture)
      const db = createEntryDb(fixture.appDriver, 'admin')
      const repository = () => createExtendedPgRepositories(db)
      const record = (owner: Owner, docVersion: string) => repository().recordLegalAcceptanceInDb({ ...owner, docType: 'TERMS', docVersion })
      const history = ({ tenantId, userId }: Owner) => repository().listLegalAcceptancesFromDb(tenantId, userId)
      const row = ({ userId }: Owner, docVersion: string) => ({ docType: 'TERMS', docVersion, acceptedBy: userId })
      // The list endpoint deliberately omits receipt IDs and timestamps. Observe
      // both through a separate read-only member transaction to detect rewrites.
      const receipts = (owner: Owner) =>
        db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
          const result = await tx.query<{ id: string; version: string; signer: string; stamp: string }>(
            `SELECT id, doc_version AS version, accepted_by AS signer, accepted_at::text AS stamp
           FROM legal_acceptance WHERE doc_type = 'TERMS' ORDER BY doc_version`,
          )
          return result.rows
        })

      const a1 = await record(alpha, original)
      const b1 = await record(beta, original)
      expect(a1.id).not.toBe(b1.id)
      const firstA = await receipts(alpha)
      const firstB = await receipts(beta)
      expect(firstA).toEqual([{ id: a1.id, version: original, signer: alpha.userId, stamp: expect.any(String) }])
      expect(firstB).toEqual([{ id: b1.id, version: original, signer: beta.userId, stamp: expect.any(String) }])

      await fixture.db.asSystem({ workflowKey: 'a1.fixture', runId: 'revision' }, async (tx) => {
        await tx.query(
          `INSERT INTO legal_document_version(doc_type,version,effective_at,requires_reacceptance)
        VALUES ('TERMS',$1,now(),true)`,
          [revision],
        )
      })
      // Registering a new version alone does not create receipts for either workspace.
      expect(await history(alpha)).toEqual([row(alpha, original)])
      expect(await history(beta)).toEqual([row(beta, original)])
      const a2 = await record(alpha, revision)
      expect(a2).toMatchObject({ docType: 'TERMS', docVersion: revision })
      expect(new Set([a1.id, b1.id, a2.id]).size).toBe(3)
      const updatedA = await receipts(alpha)
      expect(updatedA).toEqual([...firstA, { id: a2.id, version: revision, signer: alpha.userId, stamp: expect.any(String) }])

      expect(await record(alpha, revision)).toEqual(a2)
      expect(await record(alpha, original)).toEqual(a1)
      expect(await record(beta, original)).toEqual(b1)
      expect(await receipts(alpha)).toEqual(updatedA)
      expect(await receipts(beta)).toEqual(firstB)
      const readBack = await history(alpha)
      expect(readBack).toHaveLength(2)
      expect(readBack).toEqual(expect.arrayContaining([row(alpha, original), row(alpha, revision)]))
      expect(await history(beta)).toEqual([row(beta, original)])
    } finally {
      await fixture.close()
    }
  },
  120_000,
)
