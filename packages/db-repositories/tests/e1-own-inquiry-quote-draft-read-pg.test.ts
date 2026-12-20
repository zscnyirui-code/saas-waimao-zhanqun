// E1-01 (E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG):
// 商户按询盘编号与报价编号只读精确查找本人未发送的 QUOTE/DRAFT 最小摘要（id, status, currency），
// 严格沿用 #970 同一业务权限与当前询盘分配校验，零业务写入、零审计写入，错误不泄露草稿内容。
import { randomUUID } from 'node:crypto'
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import {
  createOwnInquiryQuoteDraftInDb,
  type OwnInquiryQuoteDraftSummary,
  type ReadOwnInquiryQuoteDraftInput,
  readOwnInquiryQuoteDraftInDb,
} from '@platform/db-repositories/own-inquiry-quote-draft'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

let fixture: TestDb
const memberDb = () => createEntryDb(fixture.appDriver, 'admin')
const execPlatform = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)

beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations() })
}, 120_000)

afterAll(async () => {
  await fixture?.close()
}, 30_000)

async function setupSample() {
  const tenantA = randomUUID()
  const tenantB = randomUUID()
  const rep = randomUUID()
  const colleague = randomUUID()
  const owner = randomUUID()
  const contact = randomUUID()
  const inquiry1 = randomUUID()
  const inquiry2 = randomUUID()
  const peerInquiryB = randomUUID()

  await execPlatform(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${tenantA}','${tenantA}','Supplier A','甲','VN','lighting','1.0','ACTIVE',true),
      ('${tenantB}','${tenantB}','Supplier B','乙','VN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${rep}','${rep}@example.test','Rep'),
      ('${colleague}','${colleague}@example.test','Colleague'),
      ('${owner}','${owner}@example.test','Owner');
    INSERT INTO membership(tenant_id,user_id,role,status) VALUES
      ('${tenantA}','${rep}','SALES','ACTIVE'),
      ('${tenantA}','${colleague}','SALES','ACTIVE'),
      ('${tenantA}','${owner}','OWNER','ACTIVE'),
      ('${tenantB}','${rep}','SALES','ACTIVE');
    INSERT INTO contact(id,tenant_id,email) VALUES
      ('${contact}','${tenantA}','buyer-read-draft@example.test');
    INSERT INTO inquiry(id,tenant_id,assignee_id,contact_id,channel,message,buyer_email) VALUES
      ('${inquiry1}','${tenantA}','${rep}','${contact}','WEB_FORM','Need LED panel quote','buyer-read-draft@example.test'),
      ('${inquiry2}','${tenantA}','${rep}','${contact}','WEB_FORM','Need floodlight quote','buyer-read-draft@example.test'),
      ('${peerInquiryB}','${tenantB}','${rep}',NULL,'WEB_FORM','Tenant B request','peer-b@example.test');
  `)

  const snapshot = () =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const scope = [tenantA, tenantB]
      const quotes = (
        await tx.query(
          `SELECT id, tenant_id, inquiry_id, created_by, kind, status, currency, revision, xmin::text AS stamp, updated_at::text AS updated
             FROM quote WHERE tenant_id IN ($1,$2) ORDER BY id`,
          scope,
        )
      ).rows
      const audits = (await tx.query('SELECT id, tenant_id, action, target_id FROM audit_log WHERE tenant_id IN ($1,$2) ORDER BY id', scope)).rows
      const outbox = (
        await tx.query(
          `SELECT
             (SELECT count(*)::int FROM outbound_message WHERE tenant_id IN ($1,$2)) AS messages,
             (SELECT count(*)::int FROM event_outbox WHERE tenant_id IN ($1,$2)) AS events,
             (SELECT count(*)::int FROM payment_request WHERE tenant_id IN ($1,$2)) AS payments`,
          scope,
        )
      ).rows
      return { quotes, audits, outbox }
    })

  return {
    tenantA,
    tenantB,
    rep,
    colleague,
    owner,
    contact,
    inquiry1,
    inquiry2,
    peerInquiryB,
    snapshot,
  }
}

describe('E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG 商户按询盘和报价编号只读回查本人未发送草稿', () => {
  it('跨独立只读会话精确读回本人当前接单询盘下的未发送 QUOTE/DRAFT 最小字段（id, status, currency），零业务与审计副作用', async () => {
    const f = await setupSample()
    const createdEur = await createOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      currency: 'EUR',
      idempotencyKey: 'draft-read-eur-0001',
    })
    const createdJpy = await createOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry2,
      currency: 'JPY',
      idempotencyKey: 'draft-read-jpy-0002',
    })
    const stateBeforeReads = await f.snapshot()

    const observedContexts: TenantCtx[] = []
    const baseDb = memberDb()
    const observedDb: Db = {
      ...baseDb,
      asTenant(ctx, fn) {
        observedContexts.push(ctx)
        return baseDb.asTenant(ctx, fn)
      },
    }

    // 换新会话 / 刷新重复读回同一草稿：使用 readOnly 成员事务，仅返回 { id, status, currency }
    const firstRead = await readOwnInquiryQuoteDraftInDb(observedDb, f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      quoteId: createdEur.id,
    })
    const refreshedRead = await readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      quoteId: createdEur.id,
    })
    const siblingRead = await readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry2,
      quoteId: createdJpy.id,
    })

    expect(observedContexts).toMatchObject([{ tenantId: f.tenantA, userId: f.rep, actor: 'MEMBER', readOnly: true }])
    expect(Object.keys(firstRead).sort()).toStrictEqual(['currency', 'id', 'status'])
    expect(firstRead).toStrictEqual<OwnInquiryQuoteDraftSummary>({
      id: createdEur.id,
      status: 'DRAFT',
      currency: 'EUR',
    })
    expect(refreshedRead).toStrictEqual(firstRead)
    expect(siblingRead).toStrictEqual<OwnInquiryQuoteDraftSummary>({
      id: createdJpy.id,
      status: 'DRAFT',
      currency: 'JPY',
    })

    // 只读查询不写任何 quote 行版本、audit_log、发信、事件或收款请求
    expect(await f.snapshot()).toStrictEqual(stateBeforeReads)
  })

  it('询盘非本人当前接单、跨租户、转派他人、标垃圾/测试或角色/成员状态无报价权限时一律拒绝且不泄露草稿币种与内容', async () => {
    const f = await setupSample()
    const secretCurrency = 'CHF'
    const draft = await createOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      currency: secretCurrency,
      idempotencyKey: 'draft-read-secret-chf-0001',
    })
    const before = await f.snapshot()

    async function expectForbiddenWithoutLeak(tenantId: string, userId: string, inquiryId: string, quoteId: string) {
      let caught: unknown
      try {
        await readOwnInquiryQuoteDraftInDb(memberDb(), tenantId, userId, { inquiryId, quoteId })
      } catch (err) {
        caught = err
      }
      expect(caught).toMatchObject({ name: 'AppError', code: 'forbidden' })
      expect(JSON.stringify(caught)).not.toContain(secretCurrency)
      expect(JSON.stringify(caught)).not.toContain(draft.id)
      expect(JSON.stringify(caught)).not.toContain('buyer-read-draft@example.test')
    }

    // 1. 店主/同事未接手该询盘、跨租户会话读取
    await expectForbiddenWithoutLeak(f.tenantA, f.owner, f.inquiry1, draft.id)
    await expectForbiddenWithoutLeak(f.tenantA, f.colleague, f.inquiry1, draft.id)
    await expectForbiddenWithoutLeak(f.tenantB, f.rep, f.inquiry1, draft.id)

    // 2. 询盘改派给店主后，原创建人 rep 立即失去该草稿读取权
    await execPlatform(`UPDATE inquiry SET assignee_id='${f.owner}' WHERE id='${f.inquiry1}'`)
    await expectForbiddenWithoutLeak(f.tenantA, f.rep, f.inquiry1, draft.id)
    // 店主虽已接手询盘，但并非该草稿的创建人（后面由 not_found 用例进一步覆盖），恢复给 rep 继续验证状态与角色门禁
    await execPlatform(`UPDATE inquiry SET assignee_id='${f.rep}' WHERE id='${f.inquiry1}'`)

    // 3. 询盘标为 SPAM 或测试询盘（is_test 写定后不可改，单独建一条测试询盘与草稿核验）
    await execPlatform(`UPDATE inquiry SET status='SPAM' WHERE id='${f.inquiry1}'`)
    await expectForbiddenWithoutLeak(f.tenantA, f.rep, f.inquiry1, draft.id)
    await execPlatform(`UPDATE inquiry SET status='NEW' WHERE id='${f.inquiry1}'`)

    const testInquiryId = randomUUID()
    const testDraftId = randomUUID()
    await execPlatform(`
      INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test)
        VALUES ('${testInquiryId}','${f.tenantA}','${f.rep}','WEB_FORM','Test probe','buyer-read-draft@example.test',true);
      INSERT INTO quote(id,tenant_id,created_by,inquiry_id,currency,kind,status)
        VALUES ('${testDraftId}','${f.tenantA}','${f.rep}','${testInquiryId}','${secretCurrency}','QUOTE','DRAFT');
    `)
    await expectForbiddenWithoutLeak(f.tenantA, f.rep, testInquiryId, testDraftId)

    // 4. 成员降权为 VIEWER / FINANCE、成员停用或租户停用
    for (const role of ['VIEWER', 'FINANCE'] as const) {
      await execPlatform(`UPDATE membership SET role='${role}' WHERE tenant_id='${f.tenantA}' AND user_id='${f.rep}'`)
      await expectForbiddenWithoutLeak(f.tenantA, f.rep, f.inquiry1, draft.id)
    }
    await execPlatform(`UPDATE membership SET role='SALES', status='SUSPENDED', suspended_at=now() WHERE tenant_id='${f.tenantA}' AND user_id='${f.rep}'`)
    await expectForbiddenWithoutLeak(f.tenantA, f.rep, f.inquiry1, draft.id)
    await execPlatform(`UPDATE membership SET status='ACTIVE', suspended_at=NULL WHERE tenant_id='${f.tenantA}' AND user_id='${f.rep}'`)

    await execPlatform(`UPDATE tenant SET status='SUSPENDED' WHERE id='${f.tenantA}'`)
    await expectForbiddenWithoutLeak(f.tenantA, f.rep, f.inquiry1, draft.id)
    await execPlatform(`UPDATE tenant SET status='ACTIVE' WHERE id='${f.tenantA}'`)

    // 恢复权限与分配后仍可正常读回，且全程未写入任何新审计或改动草稿
    const recovered = await readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      quoteId: draft.id,
    })
    expect(recovered).toStrictEqual({ id: draft.id, status: 'DRAFT', currency: secretCurrency })
    expect((await f.snapshot()).audits).toStrictEqual(before.audits)
  })

  it('仅匹配同询盘、本人创建且未发送的 QUOTE/DRAFT：错配询盘、他人/AI 创建、PROFORMA/SAMPLE、已发送或编号修订草稿均返回 not_found 且不暴露币种', async () => {
    const f = await setupSample()
    const ownDraft = await createOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, {
      inquiryId: f.inquiry1,
      currency: 'GBP',
      idempotencyKey: 'draft-read-own-gbp-0001',
    })

    const colleagueCreatedId = randomUUID()
    const aiPrefilledId = randomUUID()
    const proformaDraftId = randomUUID()
    const sampleDraftId = randomUUID()
    const sentQuoteId = randomUUID()
    const revisionDraftId = randomUUID()

    await execPlatform(`
      INSERT INTO quote(id,tenant_id,created_by,inquiry_id,contact_id,currency,kind,status) VALUES
        ('${colleagueCreatedId}','${f.tenantA}','${f.colleague}','${f.inquiry1}','${f.contact}','CAD','QUOTE','DRAFT'),
        ('${aiPrefilledId}','${f.tenantA}',NULL,'${f.inquiry1}','${f.contact}','AUD','QUOTE','DRAFT'),
        ('${proformaDraftId}','${f.tenantA}','${f.rep}','${f.inquiry1}','${f.contact}','SGD','PROFORMA','DRAFT'),
        ('${sampleDraftId}','${f.tenantA}','${f.rep}','${f.inquiry1}','${f.contact}','HKD','SAMPLE','DRAFT'),
        ('${sentQuoteId}','${f.tenantA}','${f.rep}','${f.inquiry1}','${f.contact}','NZD','QUOTE','DRAFT');
      INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit,unit_price_minor,price_source) VALUES
        ('${f.tenantA}','${sentQuoteId}','LED Panel 18W',10,'pcs',1500,'MANUAL');
    `)
    await memberDb().asTenant({ tenantId: f.tenantA, userId: f.owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1,
                valid_until = now() + interval '7 days',
                public_token_hash = decode(repeat('ab', 32), 'hex')
          WHERE tenant_id = $2 AND id = $3`,
        [f.owner, f.tenantA, sentQuoteId],
      )
      await tx.query(`INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ($1,$2,'{"lines":[]}'::jsonb)`, [f.tenantA, sentQuoteId])
    })
    await execPlatform(`
      INSERT INTO quote(id,tenant_id,created_by,inquiry_id,contact_id,currency,kind,status,revises_quote_id) VALUES
        ('${revisionDraftId}','${f.tenantA}','${f.rep}','${f.inquiry1}','${f.contact}','SEK','QUOTE','DRAFT','${sentQuoteId}');
    `)

    const before = await f.snapshot()

    for (const [inquiryId, quoteId, hiddenCurrency] of [
      // 报价草稿存在且属本人，但传成了另一条本人询盘 inquiry2
      [f.inquiry2, ownDraft.id, 'GBP'],
      // 不存在的草稿编号
      [f.inquiry1, randomUUID(), 'GBP'],
      // 同询盘下非本人创建（同事创建 / AI 预填 created_by IS NULL）
      [f.inquiry1, colleagueCreatedId, 'CAD'],
      [f.inquiry1, aiPrefilledId, 'AUD'],
      // 非 QUOTE 单据类型（PROFORMA / SAMPLE）
      [f.inquiry1, proformaDraftId, 'SGD'],
      [f.inquiry1, sampleDraftId, 'HKD'],
      // 已发送单据（SENT）与已分配单据号的修订草稿（revision=2）
      [f.inquiry1, sentQuoteId, 'NZD'],
      [f.inquiry1, revisionDraftId, 'SEK'],
    ] as const) {
      let caught: unknown
      try {
        await readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, { inquiryId, quoteId })
      } catch (err) {
        caught = err
      }
      expect(caught).toMatchObject({ name: 'AppError', code: 'not_found' })
      expect(JSON.stringify(caught)).not.toContain(hiddenCurrency)
    }

    expect(await f.snapshot()).toStrictEqual(before)
  })

  it('严格校验 UUID 与精确入参结构，拒绝缺失参数、非法 UUID 或多余枚举/筛选字段', async () => {
    const f = await setupSample()
    const validQuoteId = randomUUID()
    const before = await f.snapshot()

    await expect(readOwnInquiryQuoteDraftInDb(memberDb(), 'bad-tenant', f.rep, { inquiryId: f.inquiry1, quoteId: validQuoteId })).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await expect(readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, 'bad-user', { inquiryId: f.inquiry1, quoteId: validQuoteId })).rejects.toMatchObject({
      code: 'invalid_input',
    })

    for (const badInput of [
      null,
      [],
      {},
      { inquiryId: f.inquiry1 },
      { quoteId: validQuoteId },
      { inquiryId: 'not-a-uuid', quoteId: validQuoteId },
      { inquiryId: f.inquiry1, quoteId: 'not-a-uuid' },
      { inquiryId: f.inquiry1, quoteId: validQuoteId, extra: true },
    ]) {
      await expect(readOwnInquiryQuoteDraftInDb(memberDb(), f.tenantA, f.rep, badInput as ReadOwnInquiryQuoteDraftInput)).rejects.toMatchObject({
        code: 'invalid_input',
      })
    }

    expect(await f.snapshot()).toStrictEqual(before)
  })
})
