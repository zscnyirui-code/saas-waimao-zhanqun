// B6-15 / A1：平台发布行业包新版之后，自助注册的新商户锁定当时可选的最新发布版，不是写死的 1.0；老商户不动。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as preview } from '../src/app/api/merchant/industry-pack/upgrade-preview/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

it('a merchant who signs up after 1.0 was retired gets 2.0, and an earlier merchant keeps 1.0', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const ops = createEntryDb(db.appDriver, 'ops')
    getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
    const signUp = (name: string) =>
      db.db.asAuth({}, async (tx) => {
        const { rows } = await tx.query<{ tenantId: string; userId: string }>(
          `SELECT out_tenant_id AS "tenantId", out_user_id AS "userId"
             FROM a1_self_service_provision_workspace($1, $2, $3, 'lighting', 'en', NULL)`,
          [`${name}@example.test`, name, name],
        )
        return rows[0]
      })
    const pinned = async (member: unknown) => {
      currentSession.mockResolvedValue(member)
      const response = await preview(new Request('https://merchant.example.test/api/merchant/industry-pack/upgrade-preview'))
      expect(response.status).toBe(200)
      return (await response.json()).pinned
    }

    const early = await signUp('early-lamps')
    await ops.asPlatform({ staffId: randomUUID(), reason: '发布灯饰 2.0 并退役 1.0' }, async (tx) => {
      await tx.query(
        `INSERT INTO pack_version(pack_id, version, status, based_on_version_id, changelog, published_at)
         SELECT pack_id, '2.0', 'PUBLISHED', id, '{"en":"Wall lights","zh-CN":"新增壁灯"}', published_at + interval '1 minute'
           FROM pack_version WHERE pack_code = 'lighting' AND version = '1.0'`,
      )
      await tx.query(`UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = 'lighting' AND version = '1.0'`)
    })
    const late = await signUp('late-lamps')

    expect(await pinned(late)).toMatchObject({ packCode: 'lighting', version: '2.0', status: 'PUBLISHED' })
    expect(await pinned(early)).toMatchObject({ packCode: 'lighting', version: '1.0', status: 'RETIRED' })
  } finally {
    await db.close()
  }
}, 180_000)
