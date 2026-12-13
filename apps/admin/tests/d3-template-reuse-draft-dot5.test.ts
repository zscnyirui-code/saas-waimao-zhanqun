// D3-01/06/07: management repositories and the sales inventory GET are real.
// The unsent bilingual draft is saved explicitly under a MEMBER transaction, not through a compose UI.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { getLatestOwnReplyDeliveryInDb } from '@platform/db-repositories/own-reply-delivery'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/replies/templates/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

async function inventory() {
  const response = await GET(new Request('https://merchant.example.invalid/api/replies/templates'))
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return response.json()
}

it('销售草稿仍关联原模板：管理员改名后在同语言和用途下复用旧名，既有中英草稿不会换内容或产生首响', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const manager = randomUUID()
    const sales = randomUUID()
    const memberId = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','demo-lighting','Demo Lighting','示例灯具','CN','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${manager}','admin@example.test','Manager'), ('${sales}','sales@example.test','Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        (gen_random_uuid(),'${tenantId}','${manager}','ADMIN'), ('${memberId}','${tenantId}','${sales}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenantId}',1,'${memberId}');`)
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const admin = createEntryDb(fixture.appDriver, 'admin')
    currentSession.mockResolvedValue({ tenantId, userId: sales })
    getDb.mockResolvedValue(admin)
    const { inquiry } = await createPgDatabaseRepositories(worker).insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef: 'lamp-finish',
      buyerEmail: 'buyer@example.test',
      buyerName: 'Fixture Buyer',
      buyerCountry: 'VN',
      message: 'When can you prepare a sample lamp?',
    })
    expect(await autoAssignInquiryInDb(worker, tenantId, inquiry.id)).toBe(sales)
    const checkInbox = async () => {
      expect(await listMemberInquiryInboxInDb(admin, tenantId, sales)).toMatchObject([{ id: inquiry.id }])
      expect(await getLatestOwnReplyDeliveryInDb(admin, tenantId, sales, inquiry.id)).toBeNull()
    }
    await checkInbox()
    const metadata = { name: 'Availability', purpose: 'FIRST_REPLY', language: 'en' }
    const subject = 'Sample lead time'
    const body = 'Estimated lead time: [lead_time].'
    const original = await createManagedReplyTemplateInDb(admin, tenantId, manager, { ...metadata, subject, body })
    expect(await inventory()).toStrictEqual({ items: [{ ...metadata, id: original.id }], nextCursor: null })

    const member = { tenantId, userId: sales, actor: 'MEMBER' } as const
    const draftId = randomUUID()
    const extra = ' Please confirm the finish.'
    const translation = '预计交期：[lead_time]。请确认表面处理。'
    const pending = [{ key: 'lead_time', kind: 'LEAD_TIME', label: 'Estimated lead time' }]
    await admin.asTenant(member, (tx) =>
      tx.query(
        `INSERT INTO reply_draft(id,tenant_id,inquiry_id,template_id,author_type,tone,language,subject,body,translation,translation_locale,pending_fields,created_by)
       SELECT $1,tenant_id,$2,id,'USER','DETAILED',language,subject,body || $3::text,$4,'zh-CN',$5::jsonb,$6
         FROM reply_template WHERE tenant_id=$7 AND id=$8`,
        [draftId, inquiry.id, extra, translation, JSON.stringify(pending), sales, tenantId, original.id],
      ),
    )
    // Read all drafts for this inquiry, not just the original ID. Include the row version so
    // that a same-value rewrite would also be visible.
    const snapshot = () =>
      admin.asTenant({ ...member, readOnly: true }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT d.id,d.inquiry_id,d.template_id,d.created_by,d.author_type,d.tone,d.subject,d.language,d.body,d.translation,d.translation_locale,
                d.pending_fields,d.status,d.sent_by,d.sent_at,d.sent_via,d.xmin::text AS revision,i.first_replied_at,
                (SELECT count(*)::int FROM outbound_message WHERE tenant_id=d.tenant_id AND inquiry_id=i.id) AS messages
           FROM reply_draft d JOIN inquiry i ON i.tenant_id=d.tenant_id AND i.id=d.inquiry_id
          WHERE d.tenant_id=$1 AND d.inquiry_id=$2`,
          [tenantId, inquiry.id],
        )
        return rows
      })
    const before = await snapshot()
    expect(before).toStrictEqual([
      {
        id: draftId,
        inquiry_id: inquiry.id,
        template_id: original.id,
        created_by: sales,
        author_type: 'USER',
        tone: 'DETAILED',
        subject,
        language: 'en',
        body: body + extra,
        translation,
        translation_locale: 'zh-CN',
        pending_fields: pending,
        status: 'DRAFT',
        sent_by: null,
        sent_at: null,
        sent_via: null,
        revision: expect.any(String),
        first_replied_at: null,
        messages: 0,
      },
    ])

    const renamed = { ...metadata, id: original.id, name: 'Sample availability' }
    expect(
      await renameManagedReplyTemplateInDb(admin, tenantId, manager, {
        templateId: original.id,
        expectedName: metadata.name,
        name: renamed.name,
      }),
    ).toStrictEqual(renamed)
    expect(await inventory()).toStrictEqual({ items: [renamed], nextCursor: null })
    expect(await snapshot()).toStrictEqual(before)
    const replacement = await createManagedReplyTemplateInDb(admin, tenantId, manager, {
      ...metadata,
      subject: 'Catalog availability',
      body: 'Which catalog do you need?',
    })
    expect(replacement.id).not.toBe(original.id)
    expect(await inventory()).toStrictEqual({
      items: [renamed, { ...metadata, id: replacement.id }].sort((a, b) => a.id.localeCompare(b.id)),
      nextCursor: null,
    })
    await checkInbox()
    expect(await snapshot()).toStrictEqual(before)
  } finally {
    await fixture.close()
  }
}, 120_000)
