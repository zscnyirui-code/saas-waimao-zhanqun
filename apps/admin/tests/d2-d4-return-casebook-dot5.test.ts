// D2-01/02/06 + D4-01/03. Real inbox and original-message actions. History, tags and notes
// are repository operations, not a claim that the merchant page has those controls.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listContactInquiryHistoryInDb } from '@platform/db-repositories/contact-inquiry-history'
import { listMemberInquiryTimelineInDb } from '@platform/db-repositories/inquiry-member-timeline'
import { addOwnInquiryNoteInDb, getOwnInquiryNoteInDb } from '@platform/db-repositories/own-inquiry-notes'
import { getOwnInquiryTagsInDb, setOwnInquiryTagsInDb } from '@platform/db-repositories/own-inquiry-tags'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { readAssignedAction } from '../src/app/inquiries/assigned-action'
import { readMessageAction } from '../src/app/inquiries/message-action'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const sample = { ref: 'sample', message: 'Can we see the blue sample first?', tags: ['样品', '蓝色'], note: '核对样品色卡。\n先不安排发货。' }
const carton = { ref: 'carton', message: 'Which cartons fit the new lamp?', tags: ['包装', '待核尺寸'], note: '请仓库核对新款外箱尺寸。' }

it('销售从复询找回原单的协作记录，两单分别记事后仍按原编号、原文和时间线打开', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: null }), cache: false })
  const network = vi.fn((): never => {
    throw Error('Unexpected network call')
  })
  vi.stubGlobal('fetch', network)
  try {
    const tenantId = randomUUID(),
      userId = randomUUID(),
      memberId = randomUUID()
    // Only the shop, sales membership and routing rule are fixtures. No direct inquiry/event writes.
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','fixture-return','Fixture','示例','MY','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','sales@example.test','Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES ('${memberId}','${tenantId}','${userId}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','RULES');
      INSERT INTO inquiry_assignment_rule(id,tenant_id,position,match_country,membership_id)
        VALUES ('${randomUUID()}','${tenantId}',1,'VN','${memberId}');`)
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const repo = createPgDatabaseRepositories(worker)
    const fresh = () => createEntryDb(fixture.appDriver, 'admin')
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockImplementation(async () => fresh())

    // Two separate, already admitted projects at the persistence boundary, not a test of the web merge window.
    async function admit(project: typeof sample) {
      const result = await repo.insertInquiryInDb({
        tenantId,
        channel: 'WEB_FORM',
        externalRef: project.ref,
        buyerEmail: 'buyer@fixture.example',
        buyerName: 'Fixture buyer',
        buyerCountry: 'VN',
        message: project.message,
      })
      expect(result.deduplicated).toBe(false)
      const id = result.inquiry.id
      expect(await autoAssignInquiryInDb(worker, tenantId, id)).toBe(userId)
      return id
    }

    async function inbox() {
      const page = await readAssignedAction()
      if (page.kind !== 'page' || page.nextCursor !== null) throw Error('Expected a single assigned page')
      return page.items
    }
    const history = (id: string) => listContactInquiryHistoryInDb(fresh(), tenantId, userId, id)
    const timeline = (id: string) => listMemberInquiryTimelineInDb(fresh(), tenantId, userId, id)
    const tags = (id: string) => getOwnInquiryTagsInDb(fresh(), tenantId, userId, id)

    async function annotate(inquiryId: string, project: typeof sample) {
      const current = await tags(inquiryId)
      expect(current).toEqual({ id: inquiryId, tags: [] })
      expect((await timeline(inquiryId)).map((e) => e.type)).toEqual(['ASSIGN'])
      await setOwnInquiryTagsInDb(fresh(), tenantId, userId, { inquiryId, expectedTags: current.tags, tags: project.tags })
      return addOwnInquiryNoteInDb(fresh(), tenantId, userId, { inquiryId, body: project.note, idempotencyKey: randomUUID() })
    }

    async function reopen(inquiryId: string, project: typeof sample) {
      expect(await readMessageAction(inquiryId)).toStrictEqual({ kind: 'ready', text: project.message })
      expect(await tags(inquiryId)).toStrictEqual({ id: inquiryId, tags: project.tags })
      const events = await timeline(inquiryId)
      expect(events.map((e) => e.type).sort()).toEqual(['ASSIGN', 'NOTE', 'TAGS_CHANGED'])
      const entry = events.find((e) => e.type === 'NOTE')
      if (!entry) throw Error('Note missing from timeline')
      const note = await getOwnInquiryNoteInDb(fresh(), tenantId, userId, inquiryId, entry.id)
      expect(note).toStrictEqual({ id: entry.id, createdAtIso: entry.createdAtIso, body: project.note })
      return { events, note }
    }

    const original = await admit(sample)
    const [first] = await inbox()
    if (!first) throw Error('Expected the sample inquiry')
    expect(first.id).toBe(original)
    expect(await readMessageAction(first.id)).toEqual({ kind: 'ready', text: sample.message })
    const sampleReceipt = await annotate(first.id, sample)

    const returning = await admit(carton)
    const assigned = await inbox()
    expect(assigned).toHaveLength(2)
    const next = assigned.find((item) => item.id !== first.id)
    if (!next) throw Error('Expected a distinct return inquiry')
    expect(next.id).toBe(returning)
    expect(await readMessageAction(next.id)).toEqual({ kind: 'ready', text: carton.message })
    const earlier = await history(next.id)
    expect(earlier).toStrictEqual([first])
    const prior = earlier[0]
    if (!prior) throw Error('Missing previous inquiry')
    const saved = await reopen(prior.id, sample)
    expect(saved.note).toStrictEqual(sampleReceipt)
    const cartonReceipt = await annotate(next.id, carton)

    expect(await inbox()).toStrictEqual(assigned)
    const linked = await history(prior.id)
    expect(linked).toStrictEqual([next])
    if (!linked[0]) throw Error('Missing return inquiry')
    const latest = await reopen(linked[0].id, carton)
    expect(latest.note).toStrictEqual(cartonReceipt)
    expect(await reopen(prior.id, sample)).toStrictEqual(saved)
    expect(new Set([...saved.events, ...latest.events].map((e) => e.id)).size).toBe(6)

    await worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const result = await tx.query(`SELECT id, status, first_replied_at, assignee_id FROM inquiry WHERE tenant_id=$1`, [tenantId])
      expect(result.rows).toHaveLength(2)
      for (const id of [original, returning]) {
        expect(result.rows).toContainEqual({ id, status: 'NEW', first_replied_at: null, assignee_id: userId })
        const audits = await tx.query('SELECT action, actor_id FROM audit_log WHERE tenant_id=$1 AND target_id=$2 ORDER BY action', [tenantId, id])
        expect(audits.rows).toStrictEqual([
          { action: 'inquiry.auto_assigned', actor_id: null },
          { action: 'inquiry.internal_note_added', actor_id: userId },
          { action: 'inquiry.tags_changed', actor_id: userId },
        ])
      }
      const effects = await tx.query(
        `SELECT
        (SELECT count(*)::int FROM reply_draft WHERE tenant_id=$1) AS drafts,
        (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS outbound,
        (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS notices,
        (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS queued`,
        [tenantId],
      )
      expect(effects.rows).toStrictEqual([{ drafts: 0, outbound: 0, notices: 0, queued: 0 }])
    })
    expect(network).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
