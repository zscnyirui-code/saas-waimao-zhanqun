// Wave 4 P0-3 BUYER-QUOTE-CHECKOUT-PG 独立 PostgreSQL / PGlite 只读报价核验仓储验收测试：
// 基于全量迁移 PGlite + DB_ENTRY=edge（仅 app_public）验证 readPublicQuoteByTokenInDb：
//   1) 严格要求 edge 入口（非 edge 入口抛 forbidden），非法 tenantId / siteId 抛 invalid_input，过短/超长/含空白令牌抛 not_found；
//   2) 只读事务（SET TRANSACTION READ ONLY）+ set_config('app.buyer_token', token, true) 经 0610/0620 RLS 读取已发送/已查看/已接受报价及收款里程碑，
//      绝不修改 quote.status / last_viewed_at，且绝不暴露 pdf_files / public_token_hash / approved_by / created_by / inquiry_id / contact_id；
//   3) 跨租户令牌、伪造令牌、DRAFT 草稿、REVISED 旧版（新版沿用令牌可读最新版）、EXPIRED 已过期与超 valid_until 的未接受报价一律返回 not_found；
//   4) 0620 payment_request 仅返回对买家可见的有效里程碑（隐藏 review_status = PENDING/REJECTED 等不可见请求）；
//   5) edge_route 站点绑定核验：主机名归属他租户、site_status 为 FROZEN/OFFLINE 或 requireLiveEdgeRoute 缺失路由时一律返回 not_found。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { readPublicQuoteByTokenInDb } from '../src/public-quote-read.ts'

const uid = (n: number) => `b9c00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const OWNER_A = uid(21)
const OWNER_B = uid(22)
const LINK_A = uid(31)
const LINK_B = uid(32)

const QUOTE_A_ACTIVE = uid(101)
const QUOTE_A_DRAFT = uid(102)
const QUOTE_A_PAST_DUE = uid(103)
const QUOTE_A_REV1 = uid(104)
const QUOTE_A_REV2 = uid(105)
const QUOTE_B_ACTIVE = uid(201)

const PLAN_A = uid(301)
const PAY_REQ_A_DEPOSIT = uid(401)
const PAY_REQ_A_REVIEW_HOLD = uid(402)
const REL_A_UUID = uid(501)
const REL_B_UUID = uid(502)
const QA_A_UUID = uid(601)
const QA_B_UUID = uid(602)

const TOKEN_A_ACTIVE = 'test-buyer-quote-token-alpha-active-0123'
const TOKEN_A_PAST_DUE = 'test-buyer-quote-token-alpha-pastdue-012'
const TOKEN_A_REVISED_CHAIN = 'test-buyer-quote-token-alpha-revised-012'
const TOKEN_B_ACTIVE = 'test-buyer-quote-token-bravo-active-9876'

describe('BUYER-QUOTE-CHECKOUT-PG · readPublicQuoteByTokenInDb 真库只读核验与 RLS 隔离验收', () => {
  let fx: TestDb
  let edgeDb: Db
  let adminDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    fx = await createTestDb({ files })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'bqc-alpha-led', 'Alpha LED Manufacturing Ltd.', '阿尔法光电', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'bqc-bravo-mach', 'Bravo Machinery Sdn. Bhd.', '布拉沃工业照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'owner.alpha@bqc.example', 'Alpha Owner', now()),
           ($2::uuid, 'owner.bravo@bqc.example', 'Bravo Owner', now())`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $3::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($2::uuid, $4::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, SITE_B, TENANT_A, TENANT_B],
      )

      for (const [relId, qaId, tenantId, siteId, ownerId, prefix] of [
        [REL_A_UUID, QA_A_UUID, TENANT_A, SITE_A, OWNER_A, `releases/${TENANT_A}/${REL_A_UUID}/`],
        [REL_B_UUID, QA_B_UUID, TENANT_B, SITE_B, OWNER_B, `releases/${TENANT_B}/${REL_B_UUID}/`],
      ] as const) {
        await tx.query(
          `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, '{"schemaVersion":1}'::jsonb, '[]'::jsonb, $4::uuid)`,
          [relId, tenantId, siteId, ownerId],
        )
        await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1::uuid, $2::uuid, $3::uuid, 'bqc-seed')`, [
          qaId,
          tenantId,
          relId,
        ])
        await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid`, [qaId])
        await tx.query(
          `UPDATE site_release SET qa_report_id = $2::uuid, status = 'READY', storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1::uuid`,
          [relId, qaId, prefix],
        )
        await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [relId])
        await tx.query(`UPDATE site SET current_release_id = $2::uuid WHERE id = $1::uuid`, [siteId, relId])
      }

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES
           ('bqc-alpha.sites.example', $1::uuid, $3::uuid, $5::uuid, 'SUBDOMAIN_ONLY'),
           ('bqc-alpha-frozen.sites.example', $1::uuid, $3::uuid, $5::uuid, 'FROZEN'),
           ('bqc-bravo.sites.example', $2::uuid, $4::uuid, $6::uuid, 'SUBDOMAIN_ONLY')`,
        [TENANT_A, TENANT_B, SITE_A, SITE_B, REL_A_UUID, REL_B_UUID],
      )
      await tx.query(`UPDATE edge_route SET site_status = 'FROZEN' WHERE hostname = 'bqc-alpha-frozen.sites.example'`)
      await tx.query(
        `INSERT INTO payment_link_domain (host, provider_label, enabled)
         VALUES ('pay.bqc.invalid', 'Synthetic BQC Pay', true)
         ON CONFLICT (host) DO NOTHING`,
      )
      await tx.query(
        `INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
         VALUES
           ($1::uuid, $3::uuid, 'URL', 'Alpha Deposit Link', 'https://pay.bqc.invalid/alpha-deposit', $5::uuid),
           ($2::uuid, $4::uuid, 'URL', 'Bravo Deposit Link', 'https://pay.bqc.invalid/bravo-deposit', $6::uuid)`,
        [LINK_A, LINK_B, TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
    })

    // 租户 A：签发有效报价 + 待付定金里程碑 + 风控待审里程碑；另有草稿报价、即将过期报价与版本修订链
    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      // 1) 有效 PROFORMA 报价
      await tx.query(
        `INSERT INTO quote (id, tenant_id, kind, locale, currency, incoterm, incoterm_place, payment_terms, lead_time, terms, created_by)
         VALUES ($1::uuid, $2::uuid, 'PROFORMA', 'en', 'USD', 'FOB', 'Port Klang', '30% deposit, 70% before shipment', '25 days', '12-month factory warranty', $3::uuid)`,
        [QUOTE_A_ACTIVE, TENANT_A, OWNER_A],
      )
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES
           ($1::uuid, $2::uuid, 0, 'ITEM', 'Industrial Highbay 200W IP65', 100, 'pcs', 4800, 'MANUAL'),
           ($1::uuid, $2::uuid, 1, 'SHIPPING', 'Sea Freight FOB Handling', 1, 'lot', 20000, 'MANUAL')`,
        [TENANT_A, QUOTE_A_ACTIVE],
      )
      const issuedActive = await tx.query<{ number: string; revision: number; total_minor: string }>(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid
          RETURNING number, revision, total_minor::text AS total_minor`,
        [OWNER_A, TOKEN_A_ACTIVE, TENANT_A, QUOTE_A_ACTIVE],
      )
      const docActive = {
        schemaVersion: 1,
        sellerLegalName: 'Alpha LED Manufacturing Ltd.',
        kind: 'PROFORMA',
        number: issuedActive.rows[0]?.number,
        revision: issuedActive.rows[0]?.revision,
        currency: 'USD',
        totalMinor: issuedActive.rows[0]?.total_minor,
        incoterm: 'FOB',
        incotermPlace: 'Port Klang',
        paymentTerms: '30% deposit, 70% before shipment',
        leadTime: '25 days',
        terms: '12-month factory warranty',
        lines: [
          {
            position: 0,
            kind: 'ITEM',
            sku: 'HB-200W-IP65',
            description: 'Industrial Highbay 200W IP65',
            quantity: '100.000',
            unit: 'pcs',
            unit_price_minor: '4800',
            amount_minor: '480000',
          },
          {
            position: 1,
            kind: 'SHIPPING',
            description: 'Sea Freight FOB Handling',
            quantity: '1.000',
            unit: 'lot',
            unit_price_minor: '20000',
            amount_minor: '20000',
          },
        ],
      }
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1::uuid, $2::uuid, $3::jsonb)`, [
        TENANT_A,
        QUOTE_A_ACTIVE,
        JSON.stringify(docActive),
      ])

      await tx.query(
        `INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'USD', 500000, $4::jsonb, $5::uuid)`,
        [
          PLAN_A,
          TENANT_A,
          QUOTE_A_ACTIVE,
          JSON.stringify([
            { seq: 1, kind: 'DEPOSIT', label: '30% Production Deposit', percent_bps: 3000, amount_minor: 150000 },
            { seq: 2, kind: 'BALANCE', label: '70% Pre-Shipment Balance', percent_bps: 7000, amount_minor: 350000 },
          ]),
          OWNER_A,
        ],
      )
      await tx.query(
        `INSERT INTO payment_request (
           id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label,
           method, payment_link_id, currency, amount_minor, expires_at, note, idempotency_key, created_by
         ) VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 1, 'DEPOSIT', '30% Production Deposit',
           'PAYMENT_LINK', $5::uuid, 'USD', 150000, now() + interval '7 days', 'Pay deposit before tooling', 'idem-bqc-alpha-dep-0001', $6::uuid
         )`,
        [PAY_REQ_A_DEPOSIT, TENANT_A, PLAN_A, QUOTE_A_ACTIVE, LINK_A, OWNER_A],
      )
      // 第 2 个里程碑进入人工风控复核（review_status = 'PENDING'），买家端 RLS 必须不可见
      await tx.query(
        `INSERT INTO payment_request (
           id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label,
           method, payment_link_id, currency, amount_minor, expires_at, review_status, review_reasons, idempotency_key, created_by
         ) VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 2, 'BALANCE', '70% Pre-Shipment Balance',
           'PAYMENT_LINK', $5::uuid, 'USD', 350000, now() + interval '7 days', 'PENDING', '["LARGE_AMOUNT_HOLD"]'::jsonb, 'idem-bqc-alpha-bal-0002', $6::uuid
         )`,
        [PAY_REQ_A_REVIEW_HOLD, TENANT_A, PLAN_A, QUOTE_A_ACTIVE, LINK_A, OWNER_A],
      )

      // 2) 未发送 DRAFT 草稿
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
        QUOTE_A_DRAFT,
        TENANT_A,
        OWNER_A,
      ])

      // 3) 短有效期报价（随后拨回 valid_until 模拟已过有效期）
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
        QUOTE_A_PAST_DUE,
        TENANT_A,
        OWNER_A,
      ])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Short-lived Sample Lamp', 10, 'pcs', 2500, 'MANUAL')`,
        [TENANT_A, QUOTE_A_PAST_DUE],
      )
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '10 seconds',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid`,
        [OWNER_A, TOKEN_A_PAST_DUE, TENANT_A, QUOTE_A_PAST_DUE],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Alpha LED Manufacturing Ltd.","lines":[]}'::jsonb)`,
        [TENANT_A, QUOTE_A_PAST_DUE],
      )

      // 4) E1-07 修订链：REV1 标为 REVISED，REV2 沿用同一个买家令牌
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
        QUOTE_A_REV1,
        TENANT_A,
        OWNER_A,
      ])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Floodlight v1', 50, 'pcs', 3000, 'MANUAL')`,
        [TENANT_A, QUOTE_A_REV1],
      )
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid`,
        [OWNER_A, TOKEN_A_REVISED_CHAIN, TENANT_A, QUOTE_A_REV1],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Alpha LED Manufacturing Ltd.","lines":[{"position":0,"kind":"ITEM","description":"Floodlight v1","quantity":"50","unit":"pcs","unit_price_minor":"3000","amount_minor":"150000"}]}'::jsonb)`,
        [TENANT_A, QUOTE_A_REV1],
      )

      await tx.query(
        `INSERT INTO quote (id, tenant_id, kind, currency, revises_quote_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid, $4::uuid)`,
        [QUOTE_A_REV2, TENANT_A, QUOTE_A_REV1, OWNER_A],
      )
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Floodlight v2 Upgraded Driver', 50, 'pcs', 3200, 'MANUAL')`,
        [TENANT_A, QUOTE_A_REV2],
      )
      await tx.query(`UPDATE quote SET status = 'REVISED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [TENANT_A, QUOTE_A_REV1])
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days'
          WHERE tenant_id = $2::uuid AND id = $3::uuid`,
        [OWNER_A, TENANT_A, QUOTE_A_REV2],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Alpha LED Manufacturing Ltd.","lines":[{"position":0,"kind":"ITEM","description":"Floodlight v2 Upgraded Driver","quantity":"50","unit":"pcs","unit_price_minor":"3200","amount_minor":"160000"}]}'::jsonb)`,
        [TENANT_A, QUOTE_A_REV2],
      )
    })

    // 将 QUOTE_A_PAST_DUE 的 valid_until 拨回过去时刻，验证 RLS 对超期未接受报价的拦截
    await fx.admin.transaction(async (tx) => {
      await tx.query(`ALTER TABLE quote DISABLE TRIGGER quote_guard`)
      await tx.query(`SET LOCAL ROLE app_platform`)
      await tx.query(`UPDATE quote SET valid_until = now() - interval '2 hours' WHERE id = $1::uuid`, [QUOTE_A_PAST_DUE])
      await tx.query(`RESET ROLE`)
      await tx.query(`ALTER TABLE quote ENABLE TRIGGER quote_guard`)
    })

    // 租户 B：签发独立有效报价
    await adminDb.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
        QUOTE_B_ACTIVE,
        TENANT_B,
        OWNER_B,
      ])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'CNC Spindle Unit', 2, 'sets', 120000, 'MANUAL')`,
        [TENANT_B, QUOTE_B_ACTIVE],
      )
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid`,
        [OWNER_B, TOKEN_B_ACTIVE, TENANT_B, QUOTE_B_ACTIVE],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Bravo Machinery Sdn. Bhd.","lines":[{"position":0,"kind":"ITEM","description":"CNC Spindle Unit","quantity":"2","unit":"sets","unit_price_minor":"120000","amount_minor":"240000"}]}'::jsonb)`,
        [TENANT_B, QUOTE_B_ACTIVE],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 最小权限入口守卫与入参边界校验：非 edge 入口抛 forbidden，非法 UUID 抛 invalid_input，非法令牌抛 not_found', async () => {
    await expect(readPublicQuoteByTokenInDb(adminDb, { tenantId: TENANT_A }, TOKEN_A_ACTIVE)).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: 'not-a-uuid' }, TOKEN_A_ACTIVE)).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A, siteId: 'bad-site-id' }, TOKEN_A_ACTIVE)).rejects.toMatchObject({
      code: 'invalid_input',
    })

    for (const badToken of ['', 'short-token-123', 'a'.repeat(257), 'token with spaces 0123456789', 'token\u0000null0123456789']) {
      await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A }, badToken)).rejects.toMatchObject({
        code: 'not_found',
      })
    }
  })

  it('2. 有效报价只读核验：返回冻结单据明细与可见收款请求，不改写报价状态且绝不泄露内部敏感列', async () => {
    const view = await readPublicQuoteByTokenInDb(
      edgeDb,
      { tenantId: TENANT_A, siteId: SITE_A, hostname: 'bqc-alpha.sites.example', requireLiveEdgeRoute: true },
      TOKEN_A_ACTIVE,
    )

    expect(view.quoteId).toBe(QUOTE_A_ACTIVE)
    expect(view.tenantId).toBe(TENANT_A)
    expect(view.kind).toBe('PROFORMA')
    expect(view.quoteNumber).toMatch(/^PI-\d{4}-0001$/)
    expect(view.revision).toBe(1)
    expect(view.status).toBe('SENT')
    expect(view.currency).toBe('USD')
    expect(Number(view.totalMinor)).toBe(500000)
    expect(view.totalAmountMinor).toBe(500000)
    expect(view.sellerLegalName).toBe('Alpha LED Manufacturing Ltd.')
    expect(view.incoterm).toBe('FOB')
    expect(view.incotermPlace).toBe('Port Klang')
    expect(view.paymentTerms).toBe('30% deposit, 70% before shipment')
    expect(view.leadTime).toBe('25 days')
    expect(view.contentSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(view.lines).toHaveLength(2)
    expect(view.lines[0]?.description).toBe('Industrial Highbay 200W IP65')
    expect(Number(view.lines[0]?.amountMinor)).toBe(480000)

    // 仅返回未进人工风控锁定的第 1 笔收款请求，隐藏 review_status = PENDING 的第 2 笔请求
    expect(view.paymentRequests).toHaveLength(1)
    expect(view.paymentRequests[0]?.id).toBe(PAY_REQ_A_DEPOSIT)
    expect(view.paymentRequests[0]?.milestoneSeq).toBe(1)
    expect(Number(view.paymentRequests[0]?.amountMinor)).toBe(150000)

    // 严禁泄露任何内部敏感字段
    const rawJson = JSON.stringify(view)
    expect(rawJson).not.toContain('pdf_files')
    expect(rawJson).not.toContain('pdfFiles')
    expect(rawJson).not.toContain('public_token_hash')
    expect(rawJson).not.toContain('publicTokenHash')
    expect(rawJson).not.toContain(OWNER_A)

    // 确认只读事务没有改写 quote.status 或 first_viewed_at
    const afterStatus = await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ status: string; first_viewed_at: Date | null }>(
        `SELECT status, first_viewed_at FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [TENANT_A, QUOTE_A_ACTIVE],
      )
      return r.rows[0]
    })
    expect(afterStatus?.status).toBe('SENT')
    expect(afterStatus?.first_viewed_at).toBeNull()
  })

  it('3. 跨租户隔离、过有效期拦截、修订链指向最新版与 edge_route 冻结/跨站拦截', async () => {
    // 跨租户：拿租户 B 的真实令牌在租户 A 下查询（或反之）一律 404 not_found
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A }, TOKEN_B_ACTIVE)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_B }, TOKEN_A_ACTIVE)).rejects.toMatchObject({
      code: 'not_found',
    })

    // 伪造令牌与已过 valid_until 的未接受报价一律 not_found
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A }, 'forged-nonexistent-token-0123456789')).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A }, TOKEN_A_PAST_DUE)).rejects.toMatchObject({
      code: 'not_found',
    })

    // E1-07 版本修订链：旧版已 REVISED 不可读，同一令牌自动命中 revision=2 最新版
    const latestRev = await readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A }, TOKEN_A_REVISED_CHAIN)
    expect(latestRev.quoteId).toBe(QUOTE_A_REV2)
    expect(latestRev.revision).toBe(2)
    expect(latestRev.lines[0]?.description).toBe('Floodlight v2 Upgraded Driver')

    // edge_route 站点绑定：冻结站点、跨站主机名、强制要求 live 路由但主机不存在均返回 not_found
    await expect(
      readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A, siteId: SITE_A, hostname: 'bqc-alpha-frozen.sites.example' }, TOKEN_A_ACTIVE),
    ).rejects.toMatchObject({ code: 'not_found' })

    await expect(
      readPublicQuoteByTokenInDb(edgeDb, { tenantId: TENANT_A, siteId: SITE_A, hostname: 'bqc-bravo.sites.example' }, TOKEN_A_ACTIVE),
    ).rejects.toMatchObject({ code: 'not_found' })

    await expect(
      readPublicQuoteByTokenInDb(
        edgeDb,
        { tenantId: TENANT_A, siteId: SITE_A, hostname: 'unregistered-host.sites.example', requireLiveEdgeRoute: true },
        TOKEN_A_ACTIVE,
      ),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})
