// D3-07：两位管理者各自打开同一旧版，分步保存不同字段；串行覆盖两种顺序，不模拟多连接并发。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { getManagedReplyTemplateContentInDb, updateManagedReplyTemplateContentInDb } from '@platform/db-repositories/reply-template-content'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/replies/templates/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = 'd3078000-0000-4000-8000-000000000001'
const owner = 'd3078000-0000-4000-8000-000000000002'
const admin = 'd3078000-0000-4000-8000-000000000003'
const sales = 'd3078000-0000-4000-8000-000000000004'
const initial = { name: 'Sample', purpose: 'SAMPLE_CONFIRMATION', language: 'en' }
const original = { subject: 'Sample request', body: 'Hello {{buyer_name}},\nPlease confirm the size.' }
const newName = 'Sample · finish & size'
const revised = { subject: 'Your sample · {{finish}}', body: ' Hello {{buyer_name}},\nPlease confirm {{finish}} and the size in mm.  ' }

// 独立核对最终行与审计，包含版本和流水 ID，排除旧编辑产生的隐性保存。
async function snapshot(t: TestDb) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE app_platform')
    const rows = await tx.query('SELECT id,name,purpose,language,subject,body,created_by,xmin::text AS revision FROM reply_template WHERE tenant_id=$1', [
      tenantId,
    ])
    const audits = await tx.query('SELECT id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY action,id', [
      tenantId,
    ])
    const effects = await tx.query(
      `SELECT
        (SELECT count(*)::int FROM reply_draft WHERE tenant_id=$1) AS drafts,
        (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS messages,
        (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events`,
      [tenantId],
    )
    return { templates: rows.rows, audits: audits.rows, effects: effects.rows }
  })
}

it.each(['改名', '修文'])(
  '先%s：店主改名与管理员修文互不覆盖，销售仍按同一编号看见模板',
  async (first) => {
    const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    try {
      await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','sample-desk','Sample Desk','合成样品商户','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner}','owner@example.test','Owner'),('${admin}','admin@example.test','Admin'),('${sales}','sales@example.test','Sales');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantId}','${owner}','OWNER'),('${tenantId}','${admin}','ADMIN'),('${tenantId}','${sales}','SALES');`)
      const entry = () => createEntryDb(t.appDriver, 'admin')
      currentSession.mockResolvedValue({ tenantId, userId: sales })
      getDb.mockImplementation(async () => entry())
      const created = await createManagedReplyTemplateInDb(entry(), tenantId, owner, { ...initial, ...original })
      const { id } = created
      const baseline = await getManagedReplyTemplateContentInDb(entry(), tenantId, admin, id)
      expect(created).toStrictEqual({ id, ...initial })
      expect(baseline).toStrictEqual({ id, ...original })

      const check = async (name: string, text: typeof original) => {
        const response = await GET(new Request('https://merchant.example.invalid/api/replies/templates'))
        expect(response.status).toBe(200)
        expect(response.headers.get('Cache-Control')).toBe('private, no-store')
        expect(await response.json()).toStrictEqual({ items: [{ id, ...initial, name }], nextCursor: null })
        expect(await getManagedReplyTemplateContentInDb(entry(), tenantId, owner, id)).toStrictEqual({ id, ...text })
      }
      const rename = (name: string) => renameManagedReplyTemplateInDb(entry(), tenantId, owner, { templateId: id, expectedName: created.name, name })
      const edit = (text: typeof original) =>
        updateManagedReplyTemplateContentInDb(entry(), tenantId, admin, {
          templateId: id,
          expectedSubject: baseline.subject,
          expectedBody: baseline.body,
          ...text,
        })
      await check(initial.name, original)
      if (first === '改名') {
        expect(await rename(newName)).toStrictEqual({ ...created, name: newName })
        await check(newName, original)
        expect(await edit(revised)).toStrictEqual({ id, ...revised })
      } else {
        expect(await edit(revised)).toStrictEqual({ id, ...revised })
        await check(initial.name, revised)
        expect(await rename(newName)).toStrictEqual({ ...created, name: newName })
      }
      await check(newName, revised)
      const saved = await snapshot(t)
      expect(saved.templates).toStrictEqual([{ id, ...initial, name: newName, ...revised, created_by: owner, revision: expect.any(String) }])
      const audit = (actor_id: string, action: string) => ({
        id: expect.any(String),
        actor_type: 'USER',
        actor_id,
        action,
        target_type: 'REPLY_TEMPLATE',
        target_id: id,
        metadata: {},
      })
      expect(saved.audits).toStrictEqual([
        audit(owner, 'reply_template.create'),
        audit(owner, 'reply_template.rename'),
        audit(admin, 'reply_template.update_content'),
      ])
      expect(saved.effects).toStrictEqual([{ drafts: 0, messages: 0, events: 0 }])

      // 第二个窗口仍保存旧字段基线；两次同字段冲突都不应回写另一位管理者的工作。
      await expect(rename('Size only')).rejects.toMatchObject({ code: 'conflict' })
      await expect(edit({ ...original, subject: 'Size in mm' })).rejects.toMatchObject({ code: 'conflict' })
      await check(newName, revised)
      expect(await snapshot(t)).toStrictEqual(saved)
    } finally {
      await t.close()
    }
  },
  120_000,
)
