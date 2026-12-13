// B7-01/02：检验同一个行业包词条在三个词库入口的分类，不运行翻译器或假定最终译文。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { lookupDoNotTranslateTerms } from '@platform/db-repositories/do-not-translate-repo'
import { listMerchantGlossaryTerms } from '@platform/db-repositories/merchant-glossary-list'
import { upsertMerchantGlossaryTerm } from '@platform/db-repositories/merchant-glossary-term'
import { seedGlossaryFromSelectedPack } from '@platform/db-repositories/pack-glossary-seed'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET, POST } from '../src/app/api/glossary/do-not-translate/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.invalid'
const url = origin + '/api/glossary/do-not-translate'
const pair = { sourceLocale: 'en', targetLocale: 'fr' }
const sourceTerm = 'Luma Lens'
const member = { tenantId: randomUUID(), userId: randomUUID() }

async function fixture(t: TestDb) {
  const { tenantId, userId } = member
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO pack_version (pack_id, version) SELECT id, '2.0' FROM industry_pack WHERE code='lighting';
    INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target, do_not_translate)
      SELECT id, 'en', 'Luma Lens', 'fr', 'Optique', false FROM pack_version WHERE pack_code='lighting' AND version='2.0';
    UPDATE pack_version SET status='PUBLISHED', published_at=now(), changelog='{"en":"Fixture"}'
      WHERE pack_code='lighting' AND version='2.0';
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${tenantId}', 'qa-glossary', 'Fixture', '示例', 'MY', 'lighting', '2.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES ('${userId}', 'editor@example.invalid', 'Editor');
    INSERT INTO membership (tenant_id, user_id, role) VALUES ('${tenantId}', '${userId}', 'EDITOR');
    RESET ROLE;
  `)
}

async function change(input: { locked: true } | { locked: false; target: string }) {
  const response = await POST(
    new Request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ...pair, sourceTerm, ...input }),
    }),
  )
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ changed: true })
}

it('行业包普通词经商户锁定后只进禁译清单，显式同文解锁后可改写，重播种不覆盖商户选择', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await fixture(t)
    const db = createEntryDb(t.appDriver, 'admin')
    currentSession.mockResolvedValue(member)
    getDb.mockResolvedValue(db)
    const reader = { ...member, actor: 'MEMBER', readOnly: true } as const
    const version = () =>
      db.asTenant(
        reader,
        async (tx) =>
          (await tx.query<{ id: string; revision: string }>('SELECT id, xmin::text AS revision FROM glossary_term WHERE tenant_id=$1', [member.tenantId])).rows,
      )
    expect(await seedGlossaryFromSelectedPack(db, member)).toBe(1)
    const initial = await version()
    expect(initial).toHaveLength(1)
    const id = initial[0]?.id

    async function check(ordinaryTarget: string | null) {
      const locked = ordinaryTarget === null
      const response = await GET(new Request(url + '?' + new URLSearchParams(pair)))
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ items: locked ? [{ id, sourceTerm }] : [], nextCursor: null })
      expect(await lookupDoNotTranslateTerms(db, member, { ...pair, candidates: ['luma lens', sourceTerm, sourceTerm] })).toEqual(locked ? [sourceTerm] : [])
      expect(await listMerchantGlossaryTerms(db, member, pair)).toEqual({ terms: locked ? [] : [{ sourceTerm, target: ordinaryTarget }], nextSourceTerm: null })
    }
    async function checkReseed(target: string | null) {
      const before = await version()
      expect(before).toEqual([{ id, revision: expect.any(String) }])
      expect(await seedGlossaryFromSelectedPack(db, member)).toBe(0)
      await check(target)
      expect(await version()).toEqual(before)
    }

    await check('Optique')
    await change({ locked: true })
    const edit = () => upsertMerchantGlossaryTerm(db, member, { ...pair, sourceTerm, target: 'Nouvelle optique' })
    expect(await edit()).toBe(false)
    await checkReseed(null)

    // 译法恰好与原词相同，不等于仍然禁译；同一笔普通改写现在应当成功。
    await change({ locked: false, target: sourceTerm })
    await checkReseed(sourceTerm)
    expect(await edit()).toBe(true)
    await checkReseed('Nouvelle optique')

    const audit = await db.asTenant(reader, (tx) =>
      tx.query("SELECT action, count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND action LIKE 'glossary.%' GROUP BY action ORDER BY action", [
        member.tenantId,
      ]),
    )
    expect(audit.rows).toEqual([
      { action: 'glossary.seed_from_pack', n: 1 },
      { action: 'glossary.set_lock', n: 2 },
      { action: 'glossary.upsert_term', n: 1 },
    ])
  } finally {
    await t.close()
  }
}, 60000)
