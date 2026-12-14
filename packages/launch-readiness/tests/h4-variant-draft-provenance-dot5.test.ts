// H4-01 × B2-01/03/11 × D3-06. The merchant explicitly selects a variant and
// copies its confirmed socket into a manual draft. No model, autosave or sender.
import { randomUUID } from 'node:crypto'
import { createKnowledgeRetrievalEngine } from '@platform/ai-gateway'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMerchantProductVariants } from '@platform/db-repositories/merchant-product-variants'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftContextInDb } from '@platform/db-repositories/own-manual-draft-context'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('同系列两条询盘按所选规格查灯头：重开后各自的手写草稿、问题与引用事实一致', async () => {
  const fixture = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  try {
    const { appDriver, breakConnections } = fixture
    if (!breakConnections) throw new Error('Expected a local database protocol bridge')
    const tenantId = randomUUID()
    const owner = { tenantId, userId: randomUUID() }
    const sales = randomUUID()
    const membership = randomUUID()
    const productId = randomUUID()
    const largeId = randomUUID()
    const smallId = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','lamp-studio','Lighting Studio','灯具工坊','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner.userId}','owner@studio.example','Owner'), ('${sales}','sales@studio.example','Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        (gen_random_uuid(),'${tenantId}','${owner.userId}','OWNER'), ('${membership}','${tenantId}','${sales}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenantId}',1,'${membership}');
      INSERT INTO product(id,tenant_id,model_no,name_zh,slug) VALUES ('${productId}','${tenantId}','AL-10','台灯','table-lamp');
      INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order) VALUES
        ('${smallId}','${tenantId}','${productId}','AL-10S','LAMP-S','{"size":"small"}',2),
        ('${largeId}','${tenantId}','${productId}','AL-10L','LAMP-L','{"size":"large"}',1);`)

    const worker = createEntryDb(appDriver, 'worker')
    const admin = createEntryDb(appDriver, 'admin')
    const repo = createPgDatabaseRepositories(admin)
    const socketKey = 'lamp_base_type'
    async function confirmSocket(subjectId: string, code: string) {
      const scope = { ...owner, subjectType: 'VARIANT', subjectId, origin: 'OWNER_INPUT' } as const
      const socket = await repo.createDraftFactInDb({ ...scope, attributeKey: socketKey, value: { t: 'enum', code } })
      const voltage = await repo.createDraftFactInDb({ ...scope, attributeKey: 'input_voltage', value: { t: 'text', text: '220–240 V' } })
      for (const fact of [socket, voltage]) {
        await repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: owner.userId }, factId: fact.id })
      }
      return socket.id
    }
    const smallSocket = await confirmSocket(smallId, 'e14')
    const largeSocket = await confirmSocket(largeId, 'e27')

    const ask = async (question: string) => {
      const { inquiry } = await createPgDatabaseRepositories(worker).insertInquiryInDb({
        tenantId,
        channel: 'WEB_FORM',
        externalRef: randomUUID(),
        buyerName: 'Sample Buyer',
        buyerEmail: 'buyer@fixture.example',
        buyerCountry: 'DE',
        message: question,
      })
      expect(await autoAssignInquiryInDb(worker, tenantId, inquiry.id)).toBe(sales)
      return inquiry
    }
    const questionS = await ask('Which socket does AL-10S take?')
    const questionL = await ask('Which socket does AL-10L take?')
    const { items } = await listMerchantProductVariants(admin, owner, productId)
    expect(items.map((v) => v.modelNo)).toEqual(['AL-10L', 'AL-10S'])
    const [large, small] = items
    if (!large || !small) throw new Error('Both models must be available')
    const search = createKnowledgeRetrievalEngine()
    const factReader = repo.factReaderForTenant(tenantId, owner.userId)
    const recorder = repo.factUsageRecorderForTenant(tenantId, owner.userId)
    async function prepare(question: typeof questionS, selected: (typeof items)[number]) {
      // The member supplies the subject from the catalog, not a free-text model matcher.
      const result = await search.search({
        tenantId,
        query: question.message,
        mode: 'MERCHANT_INTERNAL',
        factReader,
        structuredIntent: { kind: 'SPEC_OR_CERT_OR_TERM', subjectType: 'VARIANT', subjectId: selected.id, attributeKeys: [socketKey] },
      })
      expect(result.routeUsed).toBe('FACT_LEDGER_DIRECT')
      expect(result.chunks).toEqual([])
      expect(result.citedChunkIds).toEqual([])
      expect(result.facts).toEqual([
        expect.objectContaining({
          subjectId: selected.id,
          subjectType: 'VARIANT',
          attributeKey: socketKey,
          status: 'CONFIRMED',
        }),
      ])
      const [socket] = result.facts
      if (socket?.value.t !== 'enum') throw new Error('Expected a confirmed socket type')
      const draft = await saveOwnManualDraftInDb(admin, tenantId, sales, {
        inquiryId: question.id,
        language: 'en',
        subject: selected.modelNo,
        body: `${selected.modelNo} takes an ${socket.value.code.toUpperCase()} lamp base.`,
        idempotencyKey: randomUUID(),
      })
      expect(draft.status).toBe('DRAFT')
      // Recording a source link is an explicit second operation, not a side effect of saving.
      await recorder.replaceUsages({ type: 'REPLY', id: draft.id }, [{ factId: socket.id, pointer: '/body' }])
      return draft.id
    }
    const draftL = await prepare(questionL, large)
    const draftS = await prepare(questionS, small)

    await breakConnections()
    const reopened = createEntryDb(appDriver, 'admin')
    expect(await getOwnManualDraftContextInDb(reopened, tenantId, sales, questionS.id, draftS)).toEqual({
      inquiry: { id: questionS.id, message: 'Which socket does AL-10S take?' },
      draft: { id: draftS, subject: 'AL-10S', language: 'en', body: 'AL-10S takes an E14 lamp base.' },
    })
    expect(await getOwnManualDraftContextInDb(reopened, tenantId, sales, questionL.id, draftL)).toEqual({
      inquiry: { id: questionL.id, message: 'Which socket does AL-10L take?' },
      draft: { id: draftL, subject: 'AL-10L', language: 'en', body: 'AL-10L takes an E27 lamp base.' },
    })
    await reopened.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const rows = await tx.query(`
        SELECT d.id, d.inquiry_id, d.status, u.json_pointer, f.id AS fact_id, f.variant_id, v.model_no,
               f.attribute_key, f.value->>'code' AS socket
          FROM reply_draft d
          LEFT JOIN fact_usage u ON u.tenant_id=d.tenant_id AND u.reply_draft_id=d.id
          LEFT JOIN fact f ON f.tenant_id=u.tenant_id AND f.id=u.fact_id
          LEFT JOIN product_variant v ON v.tenant_id=f.tenant_id AND v.id=f.variant_id
          ORDER BY v.model_no`)
      const shared = { status: 'DRAFT', json_pointer: '/body', attribute_key: socketKey }
      expect(rows.rows).toEqual([
        { ...shared, id: draftL, inquiry_id: questionL.id, fact_id: largeSocket, variant_id: largeId, model_no: 'AL-10L', socket: 'e27' },
        { ...shared, id: draftS, inquiry_id: questionS.id, fact_id: smallSocket, variant_id: smallId, model_no: 'AL-10S', socket: 'e14' },
      ])
      expect((await tx.query('SELECT id FROM outbound_message')).rows).toEqual([])
      expect((await tx.query('SELECT id FROM inquiry WHERE first_replied_at IS NOT NULL')).rows).toEqual([])
    })
  } finally {
    await fixture.close()
  }
}, 120_000)
