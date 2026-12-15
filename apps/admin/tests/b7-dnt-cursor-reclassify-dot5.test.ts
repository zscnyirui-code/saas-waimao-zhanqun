// B7-01/02: switching one term to an ordinary translation must not invalidate an already issued inventory cursor.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { lookupDoNotTranslateTerms } from '@platform/db-repositories/do-not-translate-repo'
import { listMerchantGlossaryTerms } from '@platform/db-repositories/merchant-glossary-list'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET, POST } from '../src/app/api/glossary/do-not-translate/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.invalid'
const url = origin + '/api/glossary/do-not-translate'
const en = { sourceLocale: 'zh-CN', targetLocale: 'en' }
const fr = { ...en, targetLocale: 'fr' }
const prefix = 'b7020051-0000-4000-8000-'
const id = (n: number) => prefix + String(n).padStart(12, '0')
const tenantId = id(100)
const viewer = { tenantId, userId: id(101) }
const editor = { tenantId, userId: id(102) }
const term = (n: number) => ({ id: id(n), sourceTerm: '星灯 ' + n })
const target = 'Star Lamp 50'

async function seed(t: TestDb) {
  // Insert in reverse UUID order. The same source term in French must keep its own classification.
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${tenantId}', 'b7-cursor', 'Fixture', '示例', 'SG', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES
      ('${viewer.userId}', 'viewer@example.invalid', 'Viewer'), ('${editor.userId}', 'editor@example.invalid', 'Editor');
    INSERT INTO membership (tenant_id, user_id, role) VALUES
      ('${tenantId}', '${viewer.userId}', 'VIEWER'), ('${tenantId}', '${editor.userId}', 'EDITOR');
    INSERT INTO glossary_term (id, tenant_id, source_locale, source_term, locale, target, do_not_translate, origin)
      SELECT ('${prefix}' || lpad(n::text,12,'0'))::uuid,'${tenantId}','zh-CN','星灯 '||n,'en','星灯 '||n,true,'MERCHANT'
      FROM generate_series(51,1,-1) n;
    INSERT INTO glossary_term (id, tenant_id, source_locale, source_term, locale, target, do_not_translate, origin)
      VALUES ('${id(52)}','${tenantId}','zh-CN','星灯 50','fr','星灯 50',true,'MERCHANT');
    RESET ROLE;
  `)
}

async function inventory(pair: typeof en, after?: string): Promise<{ items: ReturnType<typeof term>[]; nextCursor: string | null }> {
  currentSession.mockResolvedValueOnce(viewer)
  const query = new URLSearchParams(pair)
  if (after) query.set('after', after)
  const res = await GET(new Request(url + '?' + query))
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  return res.json()
}

it('查看者以旧游标续读第 51 词，刷新后由它补位，编辑者指定的新译法只在英语普通词表生效', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await seed(t)
    const db = createEntryDb(t.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const first = await inventory(en)
    const initial = Array.from({ length: 50 }, (_, i) => term(i + 1))
    expect(first).toEqual({ items: initial, nextCursor: id(50) })
    const boundary = first.items.at(-1)
    if (!boundary || !first.nextCursor) throw new Error('Missing glossary page boundary')
    const { sourceTerm } = boundary
    const candidates = [term(51).sourceTerm, sourceTerm, term(49).sourceTerm]
    const matches = (pair: typeof en) => lookupDoNotTranslateTerms(db, viewer, { ...pair, candidates })
    const ordinary = (pair: typeof en) => listMerchantGlossaryTerms(db, viewer, pair)
    const empty = { terms: [], nextSourceTerm: null }
    async function checkFrench() {
      expect(await inventory(fr)).toEqual({ items: [{ id: id(52), sourceTerm }], nextCursor: null })
      expect(await matches(fr)).toEqual([sourceTerm])
      expect(await ordinary(fr)).toEqual(empty)
    }
    expect(await matches(en)).toEqual(candidates)
    expect(await ordinary(en)).toEqual(empty)
    await checkFrench()

    currentSession.mockResolvedValueOnce(editor)
    const updated = await POST(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ ...en, sourceTerm, locked: false, target }),
      }),
    )
    expect(updated.status).toBe(200)
    expect(await updated.json()).toEqual({ changed: true })

    // Continue from the actual, now absent, page boundary rather than calculating an offset.
    expect(await inventory(en, first.nextCursor)).toEqual({ items: [term(51)], nextCursor: null })
    expect(await inventory(en)).toEqual({ items: [...initial.slice(0, 49), term(51)], nextCursor: null })
    expect(await matches(en)).toEqual([term(51).sourceTerm, term(49).sourceTerm])
    expect(await ordinary(en)).toEqual({ terms: [{ sourceTerm, target }], nextSourceTerm: null })
    await checkFrench()

    const audit = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query("SELECT actor_id, target_id, metadata FROM audit_log WHERE tenant_id=$1 AND action='glossary.set_lock'", [tenantId])
    })
    expect(audit.rows).toEqual([{ actor_id: editor.userId, target_id: boundary.id, metadata: { ...en, locked: false } }])
  } finally {
    getDb.mockReset()
    currentSession.mockReset()
    await t.close()
  }
}, 120_000)
