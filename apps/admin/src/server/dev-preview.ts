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
  return t.db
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
  })
}
