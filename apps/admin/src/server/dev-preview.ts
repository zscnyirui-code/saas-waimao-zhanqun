// 本机预览库：只在 APP_PROFILE=local 且 ADMIN_DB=pglite 时启用。进程内 PGlite 跑全量迁移，再给本机演示租户
// （LOCAL_DEV_TENANT_ID）造一批演示数据，用来在没有 PostgreSQL 的容器里看页面、截图对照。
// 这不是真实数据库：重启即清空；任何其他档位都拒绝启用。演示数据全部是虚构的买家与公司。
import type { Db } from '@platform/db'
import { LOCAL_DEV_TENANT_ID, localUserIdFor } from './auth'

export const PREVIEW_OWNER_EMAIL = 'owner@demo.local'

export function previewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const local = env.APP_PROFILE === undefined || env.APP_PROFILE === '' || env.APP_PROFILE === 'local'
  // 生产构建（含 APP_PROFILE=local 的测试服）一律不启用，预审 P3
  return local && env.ADMIN_DB === 'pglite' && env.NODE_ENV !== 'production'
}

export async function createPreviewDb(): Promise<Db> {
  if (!previewEnabled()) throw new Error('预览库只在 APP_PROFILE=local 且 ADMIN_DB=pglite 时可用')
  const { createTestDb } = await import('@platform/db/testing')
  const t = await createTestDb()
  await seedPreview(t.admin)
  await seedPreviewQuotes(t.db, t.admin)
  return t.db
}

/** 报价演示数据：走真实仓库函数（同样过触发器），买家接受用 app_public 角色凭令牌模拟 */
async function seedPreviewQuotes(db: Db, admin: Q): Promise<void> {
  const Q = await import('./quotes')
  const s = { tenantId: LOCAL_DEV_TENANT_ID, userId: localUserIdFor(PREVIEW_OWNER_EMAIL) }
  const days = (n: number) => new Date(Date.now() + n * 86_400_000)
  const draft = await Q.createQuote(db, s, {
    kind: 'QUOTE',
    currency: 'USD',
    inquiryId: '00000000-0000-4000-8000-0000000d0001',
    incoterm: 'FOB',
    incotermPlace: 'Ningbo',
    paymentTerms: '30% deposit, 70% before shipment',
    leadTime: '25 days',
    validUntil: days(12),
  })
  await Q.addQuoteLine(db, s, draft, {
    description: 'DL-12 · 12W 3000K',
    quantity: '3000',
    unit: 'pcs',
    unitPriceMinor: 350,
    productId: '00000000-0000-4000-8000-00000000c001',
  })
  await Q.addQuoteLine(db, s, draft, {
    description: 'DL-12 · 12W 4000K',
    quantity: '2000',
    unit: 'pcs',
    unitPriceMinor: 350,
    productId: '00000000-0000-4000-8000-00000000c001',
  })
  await Q.addQuoteLine(db, s, draft, { description: 'Packaging: custom color box', quantity: '5000', unit: 'pcs', unitPriceMinor: null })
  const sent = await Q.createQuote(db, s, {
    kind: 'QUOTE',
    currency: 'USD',
    inquiryId: '00000000-0000-4000-8000-0000000d0002',
    incoterm: 'CIF',
    incotermPlace: 'Los Angeles',
    validUntil: days(7),
  })
  await Q.addQuoteLine(db, s, sent, { description: 'T3 desk lamp, UL version', quantity: '1200', unit: 'pcs', unitPriceMinor: 1530 })
  await Q.sendQuote(db, s, sent)
  const acc = await Q.createQuote(db, s, {
    kind: 'PROFORMA',
    currency: 'USD',
    inquiryId: '00000000-0000-4000-8000-0000000d0003',
    incoterm: 'DDP',
    incotermPlace: 'Dubai',
    validUntil: days(20),
  })
  await Q.addQuoteLine(db, s, acc, { description: 'LED panel 600x600 40W', quantity: '800', unit: 'pcs', unitPriceMinor: 1200 })
  await Q.addQuoteLine(db, s, acc, { kind: 'SHIPPING', description: 'Sea freight + duties (DDP)', quantity: '1', unitPriceMinor: 120000 })
  const { token } = await Q.sendQuote(db, s, acc)
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_public')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.buyer_token', $2, true)`, [LOCAL_DEV_TENANT_ID, token])
    await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1`, [acc])
  })
}

type Q = { transaction(fn: (tx: { query(sql: string, params?: unknown[]): Promise<unknown> }) => Promise<void>): Promise<void> }

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

export async function seedPreview(admin: Q): Promise<void> {
  const tenant = LOCAL_DEV_TENANT_ID
  const owner = localUserIdFor(PREVIEW_OWNER_EMAIL)
  const sales = localUserIdFor('sales@demo.local')
  const viewer = localUserIdFor('viewer@demo.local')
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, 'acme-lighting', 'Acme Lighting Co.', '艾克米照明', 'CN', 'lighting', '1.0')`,
      [tenant],
    )
    const users: [string, string, string, string][] = [
      [owner, PREVIEW_OWNER_EMAIL, '王经理', 'OWNER'],
      [sales, 'sales@demo.local', '李业务', 'SALES'],
      [viewer, 'viewer@demo.local', '赵只读', 'VIEWER'],
    ]
    for (const [id, email, name, role] of users) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, email, name])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenant, id, role])
    }
    const site = '00000000-0000-4000-8000-00000000b001'
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])`, [site, tenant])
    const p1 = '00000000-0000-4000-8000-00000000c001'
    const p2 = '00000000-0000-4000-8000-00000000c002'
    await tx.query(
      `INSERT INTO product (id, tenant_id, name_zh, slug, status) VALUES ($1, $2, '12W LED 筒灯 DL-12', 'downlight-12w', 'ACTIVE'), ($3, $2, 'T3 护眼台灯', 't3-desk-lamp', 'ACTIVE')`,
      [p1, tenant, p2],
    )
    const rows: {
      name: string
      company: string | null
      email: string | null
      country: string | null
      subject: string
      message: string
      status: string
      tier: string | null
      mins: number
      assignee: string | null
      products: string[]
      zh?: string
    }[] = [
      {
        name: 'Jonas Weber',
        company: 'Lichtwerk GmbH',
        email: 'j.weber@lichtwerk.example',
        country: 'DE',
        subject: '5000 pcs 12W downlight, CE/RoHS',
        message:
          'Hello, we are a lighting distributor in Germany. We need 5,000 pcs of 12W LED downlights, 3000K/4000K, CE and RoHS certified. Please quote FOB Ningbo and sample lead time.',
        zh: '你好，我们是德国照明分销商，需要 5,000 件 12W LED 筒灯，色温 3000K/4000K，要求 CE、RoHS 认证，希望 FOB 宁波报价和样品时间。',
        status: 'NEW',
        tier: 'HIGH_INTENT',
        mins: 25,
        assignee: null,
        products: [p1],
      },
      {
        name: 'Emily Carter',
        company: 'BrightHome',
        email: 'emily@brighthome.example',
        country: 'US',
        subject: 'Is there a UL version of the T3 desk lamp?',
        message: 'Do you have a UL certified version of the T3 desk lamp?',
        status: 'IN_PROGRESS',
        tier: 'NORMAL',
        mins: 190,
        assignee: sales,
        products: [p2],
      },
      {
        name: 'Ahmed Al-Sayed',
        company: null,
        email: 'ahmed@example.ae',
        country: 'AE',
        subject: 'Received the quotation, want to discuss terms',
        message: 'We received your quotation and would like to discuss payment terms.',
        status: 'QUOTED',
        tier: 'NORMAL',
        mins: 60 * 26,
        assignee: owner,
        products: [],
      },
      {
        name: 'Nguyen Van An',
        company: null,
        email: 'an.nguyen@example.vn',
        country: 'VN',
        subject: 'OEM small appliances, what is the MOQ?',
        message: 'We want OEM small appliances. What is your MOQ?',
        status: 'NEGOTIATING',
        tier: 'NORMAL',
        mins: 60 * 72,
        assignee: sales,
        products: [],
      },
      {
        name: 'Maria Rossi',
        company: 'Casa Luce Srl',
        email: 'maria@casaluce.example',
        country: 'IT',
        subject: 'Catalogue request',
        message: 'Could you send your latest catalogue and price list?',
        status: 'NEW',
        tier: 'NORMAL',
        mins: 300,
        assignee: null,
        products: [],
      },
      {
        name: 'Unknown',
        company: null,
        email: 'promo@spam.example',
        country: null,
        subject: 'Buy cheap followers now!!!',
        message: 'Buy cheap followers now!!!',
        status: 'SPAM',
        tier: 'SUSPICIOUS',
        mins: 60 * 30,
        assignee: null,
        products: [],
      },
    ]
    let i = 0
    for (const r of rows) {
      i++
      const id = `00000000-0000-4000-8000-0000000d00${String(i).padStart(2, '0')}`
      await tx.query(
        `INSERT INTO inquiry (id, tenant_id, site_id, channel, buyer_name, buyer_company, buyer_email, buyer_country, language, subject, message, status, quality_tier, quality_reasons, assignee_id, received_at, product_ids, translations, landing_url, referrer_url)
         VALUES ($1, $2, $3, 'WEB_FORM', $4, $5, $6, $7, 'en', $8, $9, $10, $11, CASE WHEN $11::text IS NULL THEN NULL ELSE '[]'::jsonb END, $12, $13, $14::uuid[], $15::jsonb, $16, $17)`,
        [
          id,
          tenant,
          site,
          r.name,
          r.company,
          r.email,
          r.country,
          r.subject,
          r.message,
          r.status,
          r.tier,
          r.assignee,
          minutesAgo(r.mins),
          r.products,
          JSON.stringify(r.zh ? { 'zh-CN': { message: r.zh, summary: '德国分销商询 5000 件 12W 筒灯，要 CE/RoHS，问 FOB 宁波价和样品时间。' } } : {}),
          r.products.length ? 'https://acme-lighting.example/products/downlight-12w' : null,
          r.products.length ? 'https://www.google.com/' : null,
        ],
      )
    }
    // 客户与线索：三家公司、四个联系人、几条商机、任务和备注，挂到上面的询盘上
    const ms = (await tx.query(`SELECT id, user_id FROM membership WHERE tenant_id = $1`, [tenant])) as { rows: { id: string; user_id: string }[] }
    const mOf = (u: string) => ms.rows.find((r) => r.user_id === u)?.id ?? null
    const co = (n: number) => `00000000-0000-4000-8000-0000000e00${String(n).padStart(2, '0')}`
    const ct = (n: number) => `00000000-0000-4000-8000-0000000f00${String(n).padStart(2, '0')}`
    const companies: [string, string, string | null, string, string[], number][] = [
      [co(1), 'Lichtwerk GmbH', 'lichtwerk.example', 'DE', ['分销商', '高意向'], 60 * 24 * 200],
      [co(2), 'BrightHome', 'brighthome.example', 'US', ['电商'], 60 * 24 * 10],
      [co(3), 'Casa Luce Srl', 'casaluce.example', 'IT', ['零售'], 60 * 24 * 120],
    ]
    for (const [id, name, domain, country, tags, mins] of companies) {
      await tx.query(
        `INSERT INTO company (id, tenant_id, name, email_domain, country, tags, source, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6::text[], 'INQUIRY', $7, $8)`,
        [id, tenant, name, domain, country, tags, owner, minutesAgo(mins)],
      )
    }
    const contacts: [string, string, string, string, string | null, string][] = [
      [ct(1), co(1), 'Jonas Weber', 'j.weber@lichtwerk.example', '+4930123456', '00000000-0000-4000-8000-0000000d0001'],
      [ct(2), co(1), 'Petra Lang', 'p.lang@lichtwerk.example', null, ''],
      [ct(3), co(2), 'Emily Carter', 'emily@brighthome.example', '+12125550100', '00000000-0000-4000-8000-0000000d0002'],
      [ct(4), co(3), 'Maria Rossi', 'maria@casaluce.example', null, '00000000-0000-4000-8000-0000000d0005'],
    ]
    for (const [id, company, name, email, phone, inquiry] of contacts) {
      await tx.query(`INSERT INTO contact (id, tenant_id, company_id, name, email, phone, source, created_by) VALUES ($1, $2, $3, $4, $5, $6, 'INQUIRY', $7)`, [
        id,
        tenant,
        company,
        name,
        email,
        phone,
        owner,
      ])
      if (inquiry) await tx.query(`UPDATE inquiry SET contact_id = $1 WHERE id = $2`, [id, inquiry])
    }
    const deals: [string, string, string, number | null, string | null, string | null, string, string | null][] = [
      ['00000000-0000-4000-8000-0000000a0d01', co(1), '2024 年框架订单 · 筒灯', 4_250_000, 'USD', 'WON', owner, '价格与认证齐全'],
      ['00000000-0000-4000-8000-0000000a0d02', co(1), '5000 件 12W 筒灯', 3_100_000, 'USD', 'QUOTED', sales, null],
      ['00000000-0000-4000-8000-0000000a0d03', co(2), 'T3 台灯 UL 版', 980_000, 'USD', 'IN_PROGRESS', sales, null],
    ]
    for (const [id, company, title, amount, currency, stage, who, reason] of deals) {
      await tx.query(
        `INSERT INTO deal (id, tenant_id, company_id, title, amount_minor, currency, stage, owner_membership_id, close_reason, closed_at, next_follow_up_on, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $7 IN ('WON','LOST') THEN now() ELSE NULL END, CASE WHEN $7 IN ('WON','LOST') THEN NULL ELSE (now() + interval '3 days')::date END, $10)`,
        [id, tenant, company, title, amount, currency, stage, mOf(who), reason, owner],
      )
    }
    await tx.query(
      `INSERT INTO task (tenant_id, title, status, due_at, assignee_membership_id, contact_id, deal_id, created_by) VALUES
       ($1, '发 DL-12 样品与 CE 证书', 'OPEN', now() + interval '1 day', $2, $4, '00000000-0000-4000-8000-0000000a0d02', $5),
       ($1, '确认 FOB 宁波运费', 'OPEN', now() + interval '3 days', $3, $4, NULL, $5),
       ($1, '寄送 2024 目录', 'DONE', now() - interval '20 days', $2, $4, NULL, $5)`,
      [tenant, mOf(owner), mOf(sales), ct(1), owner],
    )
    await tx.query(
      `INSERT INTO activity (tenant_id, kind, company_id, note, actor_type, actor_id, occurred_at) VALUES
       ($1, 'NOTE', $2, '电话沟通：对方下季度有新项目，关注 UGR<19 的型号。', 'USER', $3, now() - interval '2 days'),
       ($1, 'NOTE', $4, '展会上交换过名片，偏好意大利语沟通。', 'USER', $3, now() - interval '100 days')`,
      [tenant, co(1), owner, co(3)],
    )
  })
}
