// B2/C3：使用完整迁移和真实编辑器读、存、发布预检；不调用实际发布服务，不改系统时间。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishAction, saveDraftAction } from '../src/app/editor/actions.ts'
import { createHomeDraft, loadHomeDraft, missingFactIssues } from '../src/server/pages.ts'

const { getDb, requireSession } = vi.hoisted(() => ({ getDb: vi.fn(), requireSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
let t: TestDb
type Kind = 'past' | 'today' | 'future' | 'never' | 'draft' | 'missing'
const keys = (kind: number, n: number) => `b200000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const message = (id: string) => MESSAGES.en.editor.factNotConfirmed.replace('{id}', id)
function doc(ids: readonly string[], title = 'Persisted home'): PageData {
  return {
    root: { props: { title } },
    content: [{ type: 'FactoryStats', props: { id: 'stats-1', title: 'Example', items: ids.map((id, i) => ({ label: 'Item ' + i, value: { $fact: id } })) } }],
  }
}
async function fixture(n: number, kinds: readonly Kind[]) {
  const tenantId = keys(1, n),
    userId = keys(2, n),
    siteId = keys(3, n),
    session = { tenantId, userId },
    ctx = { actor: 'MEMBER' as const, ...session }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'b2-expiry-' + n],
    )
    await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Fixture')`, [userId, 'b2-expiry-' + n + '@example.invalid'])
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')`, [tenantId, userId])
    await tx.query(`INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en','zh-CN'])`, [siteId, tenantId])
  })
  const ids = kinds.map((_k, i) => keys(4, n * 100 + i))
  await t.db.asTenant(ctx, async (tx) => {
    for (const [i, kind] of kinds.entries()) {
      if (kind === 'missing') continue
      const info = { t: 'text', text: 'fixture-' + kind }
      if (kind === 'draft')
        await tx.query(`INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin) VALUES($1,$2,'COMPANY',$3,$4::jsonb,'OWNER_INPUT')`, [
          ids[i],
          tenantId,
          'expiry_key_' + i,
          JSON.stringify(info),
        ])
      else
        await tx.query(
          `INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin,status,confirmed_by,confirmed_at)
        VALUES($1,$2,'COMPANY',$3,$4::jsonb,'OWNER_INPUT','CONFIRMED',$5,now())`,
          [ids[i], tenantId, 'expiry_key_' + i, JSON.stringify(info), userId],
        )
    }
  })
  // 首次创建有占位符是原有契约。有效期只在合法确认及建页之后收紧；不运行将状态改为 EXPIRED 的定时任务。
  const page = doc(ids),
    { pageId } = await createHomeDraft(t.db, session, siteId, 'en', page)
  await t.db.asTenant(ctx, async (tx) => {
    for (const [i, kind] of kinds.entries()) {
      const offset = kind === 'past' ? -1 : kind === 'today' ? 0 : kind === 'future' ? 1 : null
      if (offset !== null) await tx.query(`UPDATE fact SET valid_until=(now() AT TIME ZONE 'UTC')::date+$2::integer WHERE id=$1`, [ids[i], offset])
    }
  })
  requireSession.mockResolvedValue(session)
  return { ctx, session, ids, page, pageId }
}
async function snapshot(tenantId: string) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(
        `SELECT
      ARRAY(SELECT concat(id,':',draft_version,':',xmin::text) FROM page WHERE tenant_id=$1 ORDER BY id) AS pages,
      ARRAY(SELECT concat(id,':',version,':',xmin::text) FROM page_version WHERE tenant_id=$1 ORDER BY version) AS versions,
      ARRAY(SELECT concat(id,':',xmin::text) FROM fact WHERE tenant_id=$1 ORDER BY id) AS facts,
      (SELECT count(*)::int FROM site_release WHERE tenant_id=$1) AS releases`,
        [tenantId],
      )
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  getDb.mockReset().mockResolvedValue(t.db)
  requireSession.mockReset()
})
describe('B2/C3 编辑器事实可用性与数据库 UTC 日界', () => {
  it('展示层从已有首页只取将来或无期限的确认值，不读出今天到期及过期正文', async () => {
    const f = await fixture(1, ['past', 'today', 'future', 'never', 'draft', 'missing'])
    const before = await snapshot(f.ctx.tenantId)
    const loaded = await loadHomeDraft(t.db, f.session, 'en')
    expect(loaded.status).toBe('ok')
    if (loaded.status !== 'ok') throw Error('没有加载租户首页')
    expect(loaded.pageId).toBe(f.pageId)
    expect(loaded.factValues).toEqual({ [keys(4, 102)]: 'fixture-future', [keys(4, 103)]: 'fixture-never' })
    expect(await snapshot(f.ctx.tenantId)).toEqual(before)
  })
  it.each([
    [-1, 'past'],
    [0, 'today'],
  ] as const)('数据库仍是 CONFIRMED，距 UTC 今天 %i 天的记录视同不可用', async (offset, kind) => {
    const f = await fixture(offset === 0 ? 2 : 3, [kind])
    await t.db.asTenant({ ...f.ctx, readOnly: true }, async (tx) => {
      const state = (await tx.query(`SELECT status,valid_until-(now() AT TIME ZONE 'UTC')::date AS days FROM fact WHERE id=$1`, [f.ids[0]])).rows
      expect(state).toEqual([{ status: 'CONFIRMED', days: offset }])
      expect(await missingFactIssues(tx, f.ctx.tenantId, f.page, 'en')).toEqual([message(keys(4, offset === 0 ? 200 : 300))])
    })
  })
  it('租户会话时区可不同；同一 UTC 到期日与明天的结果不变', async () => {
    const f = await fixture(4, ['today', 'future'])
    for (const tz of ['Etc/GMT+12', 'Pacific/Kiritimati'])
      await t.db.asTenant({ ...f.ctx, readOnly: true }, async (tx) => {
        // 仅改变本测试事务的显示时区；数据库时钟及系统时区不变。
        await tx.query("SELECT set_config('TimeZone',$1,true)", [tz])
        expect(await missingFactIssues(tx, f.ctx.tenantId, f.page, 'en')).toEqual([message(keys(4, 400))])
      })
  })
  it('未确认及不存在的绑定仍可作为草稿占位符，不可显示或通过保存预检', async () => {
    const f = await fixture(5, ['draft', 'missing'])
    const loaded = await loadHomeDraft(t.db, f.session, 'en')
    if (loaded.status !== 'ok') throw Error('旧占位草稿未保留')
    expect(loaded.pageId).toBe(f.pageId)
    expect(loaded.factValues).toEqual({})
    expect(loaded.factBindings.map((b) => b.factId).sort()).toEqual([...f.ids].sort())
    const before = await snapshot(f.ctx.tenantId)
    expect(await saveDraftAction(f.pageId, 'en', 1, f.page)).toEqual({ ok: false, issues: f.ids.map(message) })
    expect(await snapshot(f.ctx.tenantId)).toEqual(before)
  })
  it('有效边界仍可用：未来一天和无期限均能显示，且保存新版本', async () => {
    const f = await fixture(6, ['future', 'never'])
    const loaded = await loadHomeDraft(t.db, f.session, 'en')
    if (loaded.status !== 'ok') throw Error('首页未加载')
    expect(loaded.factValues).toEqual({ [keys(4, 600)]: 'fixture-future', [keys(4, 601)]: 'fixture-never' })
    expect(await saveDraftAction(f.pageId, 'en', 1, doc(f.ids, 'Saved'))).toEqual({ ok: true, draftVersion: 2 })
    const saved = await loadHomeDraft(t.db, f.session, 'en')
    if (saved.status !== 'ok') throw Error('保存后首页未加载')
    expect(saved.page?.root.props.title).toBe('Saved')
  })
  it.each([
    [7, 'past'],
    [8, 'today'],
  ] as const)('编辑器保存已失效绑定不写页面或历史版本 (%i,%s)', async (n, kind) => {
    const f = await fixture(n, [kind]),
      before = await snapshot(f.ctx.tenantId)
    const result = await saveDraftAction(f.pageId, 'en', 1, doc(f.ids, 'Should not persist'))
    expect.soft(result).toEqual({ ok: false, issues: [message(keys(4, n * 100))] })
    expect(await snapshot(f.ctx.tenantId)).toEqual(before)
  })
  it.each([
    [9, 'past'],
    [10, 'today'],
  ] as const)('真实持久化首页的发布前检查拒绝失效引用，不产生发布或状态改变 (%i,%s)', async (n, kind) => {
    const f = await fixture(n, [kind]),
      before = await snapshot(f.ctx.tenantId)
    expect(await publishAction(f.page, 'en')).toEqual({ ok: false, issues: [message(keys(4, n * 100))] })
    expect(await snapshot(f.ctx.tenantId)).toEqual(before)
  })
  it('发布前检查的阳性对照：有效未来/无期限事实返回 ok，不进行发布', async () => {
    const f = await fixture(11, ['future', 'never']),
      before = await snapshot(f.ctx.tenantId)
    expect(await publishAction(f.page, 'en')).toEqual({ ok: true })
    expect(await snapshot(f.ctx.tenantId)).toEqual(before)
  })
})
