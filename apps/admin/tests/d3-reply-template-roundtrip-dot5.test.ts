// D3-07：管理写入经既有仓储，销售读取经真实 GET 处理器；仅替换会话和数据库连接。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/replies/templates/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = 'd3070000-0000-4000-8000-000000000001'
const manager = 'd3070000-0000-4000-8000-000000000002'
const sales = 'd3070000-0000-4000-8000-000000000003'
const purpose = 'QUOTE_FOLLOW_UP'
const name = 'Quote follow-up'
const english = { name, purpose, language: 'en', subject: 'Your quotation', body: 'Hello {{buyer_name}},\nAny questions about this quote?' }
const chinese = { name, purpose, language: 'zh-TW', subject: '您的報價單', body: '{{buyer_name}} 您好，請問對報價有疑問嗎？' }

async function inventory() {
  const response = await GET(new Request('https://merchant.example.invalid/api/replies/templates'))
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return response.json()
}

// 独立对照已提交记录。保留行版本和审计 ID，防止重放时同值重写被当成没有写入。
function snapshot(t: TestDb) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE app_platform')
    const templates = await tx.query(
      'SELECT id,name,purpose,language,subject,body,created_by,xmin::text AS revision FROM reply_template WHERE tenant_id=$1 ORDER BY language',
      [tenantId],
    )
    const audits = await tx.query('SELECT id,actor_id,action,target_id FROM audit_log WHERE tenant_id=$1 AND target_type=$2 ORDER BY target_id,action,id', [
      tenantId,
      'REPLY_TEMPLATE',
    ])
    const side = await tx.query(
      `SELECT (SELECT count(*) FROM reply_draft WHERE tenant_id=$1)::int AS drafts,
        (SELECT count(*) FROM outbound_message WHERE tenant_id=$1)::int AS messages,
        (SELECT count(*) FROM event_outbox WHERE tenant_id=$1)::int AS events`,
      [tenantId],
    )
    return { templates: templates.rows, audits: audits.rows, side: side.rows }
  })
}

it('管理员只改英文报价跟进模板，销售清单立即读回；重放不重复写入或影响同名繁中模板', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','template-shop','Demo Shop','示例商户','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${manager}','admin@example.test','Manager'), ('${sales}','sales@example.test','Sales');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantId}','${manager}','ADMIN'), ('${tenantId}','${sales}','SALES');`)
    const db = createEntryDb(t.appDriver, 'admin')
    currentSession.mockResolvedValue({ tenantId, userId: sales })
    getDb.mockResolvedValue(db)
    expect(await inventory()).toStrictEqual({ items: [], nextCursor: null })

    const en = await createManagedReplyTemplateInDb(db, tenantId, manager, english)
    const zh = await createManagedReplyTemplateInDb(db, tenantId, manager, chinese)
    expect(en.id).not.toBe(zh.id)
    const page = (englishName: string) => ({
      items: [
        { id: en.id, name: englishName, purpose, language: 'en' },
        { id: zh.id, name, purpose, language: 'zh-TW' },
      ].sort((a, b) => a.id.localeCompare(b.id)),
      nextCursor: null,
    })
    expect(await inventory()).toStrictEqual(page(name))
    const request = { templateId: en.id, expectedName: name, name: 'Quote follow-up · day 3' }
    const rename = () => renameManagedReplyTemplateInDb(db, tenantId, manager, request)
    const renamed = await rename()
    expect(renamed).toStrictEqual({ id: en.id, name: request.name, purpose, language: 'en' })
    expect(await inventory()).toStrictEqual(page(request.name))
    const saved = await snapshot(t)
    expect(saved.templates).toMatchObject([
      { ...english, id: en.id, name: request.name, created_by: manager },
      { ...chinese, id: zh.id, created_by: manager },
    ])
    const audit = (target_id: string, action: string) => ({ id: expect.any(String), actor_id: manager, target_id, action })
    expect(saved.audits).toHaveLength(3)
    expect(saved.audits).toEqual(
      expect.arrayContaining([audit(en.id, 'reply_template.create'), audit(en.id, 'reply_template.rename'), audit(zh.id, 'reply_template.create')]),
    )
    expect(saved.side).toEqual([{ drafts: 0, messages: 0, events: 0 }])

    expect(await rename()).toStrictEqual(renamed)
    expect(await inventory()).toStrictEqual(page(request.name))
    expect(await snapshot(t)).toStrictEqual(saved)
  } finally {
    await t.close()
  }
}, 120_000)
