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
  const t = await createTestDb({ engine: 'pglite' })
  await seedPreview(t.admin)
  await seedPreviewQuotes(t.db, t.admin)
  await seedPreviewProducts(t.db, t.admin)
  await seedPreviewMarketing(t.admin)
  await seedPreviewWallet(t.admin)
  await seedPreviewSettings(t.db, t.admin)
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

/** 产品演示数据：分类（带行业包品类）由平台角色写，其余走真实仓库函数；参数事实是 ADM-FACT 的事，这里临时关触发器直接写成已确认 */
async function seedPreviewProducts(db: Db, admin: Q): Promise<void> {
  const P = await import('./products')
  const s = { tenantId: LOCAL_DEV_TENANT_ID, userId: localUserIdFor(PREVIEW_OWNER_EMAIL) }
  const p1 = '00000000-0000-4000-8000-00000000c001'
  const p2 = '00000000-0000-4000-8000-00000000c002'
  const cat = (n: number) => `00000000-0000-4000-8000-0000000ca00${n}`
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const cats: [string, string | null, string, string, string | null, number][] = [
      [cat(1), null, '商业照明', 'commercial', 'commercial_lighting', 0],
      [cat(2), cat(1), '筒灯', 'downlights', 'commercial_lighting', 0],
      [cat(3), cat(1), '面板灯', 'panel-lights', 'commercial_lighting', 1],
      [cat(4), null, '家居照明', 'residential', 'residential_decorative', 1],
      [cat(5), cat(4), '台灯', 'desk-lamps', 'residential_decorative', 0],
      [cat(6), null, '户外与工业', 'outdoor', 'outdoor_industrial', 2],
    ]
    for (const c of cats) {
      await tx.query(
        `INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, pack_category_code, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [c[0], LOCAL_DEV_TENANT_ID, c[1], c[2], c[3], c[4], c[5]],
      )
    }
  })
  await P.updateProduct(db, s, p1, { modelNo: 'DL-12', sku: 'ACM-DL12', categoryId: cat(2) })
  await P.updateProduct(db, s, p2, { modelNo: 'T3', categoryId: cat(5), priceDisplay: 'INQUIRY' })
  const variants: [string, string][] = [
    ['DL-12-30', '3000K'],
    ['DL-12-40', '4000K'],
    ['DL-12-57', '5700K'],
  ]
  for (const [m, cct] of variants) await P.addVariant(db, s, p1, { modelNo: m, optionValues: { color_temperature_cct: cct } })
  await P.addPrice(db, s, p1, { kind: 'TIER', currency: 'USD', minQty: 500, priceMinor: 380 })
  await P.addPrice(db, s, p1, { kind: 'TIER', currency: 'USD', minQty: 2000, priceMinor: 350 })
  await P.addPrice(db, s, p1, { kind: 'TIER', currency: 'USD', minQty: 10000, priceMinor: 320 })
  await P.addPrice(db, s, p1, { kind: 'COST', currency: 'USD', priceMinor: 245 })
  await P.addPrice(db, s, p1, { kind: 'FLOOR', currency: 'USD', priceMinor: 300 })
  await P.saveCopy(db, s, p1, 'en', {
    title: '12W LED Downlight DL-12',
    description: 'Recessed LED downlight for offices, hotels and retail. Anti-glare reflector and flicker-free driver.',
    sellingPoints: ['Flicker-free driver', 'Anti-glare reflector', 'Three color temperatures'],
    applications: ['Office', 'Hotel', 'Retail'],
  })
  await P.saveCopy(db, s, p1, 'zh-CN', {
    title: '12W LED 筒灯 DL-12',
    description: '嵌入式 LED 筒灯，适合办公、酒店与零售。',
    sellingPoints: ['无频闪驱动', '防眩光反光杯'],
  })
  await P.saveCopy(db, s, p2, 'en', { title: 'T3 Eye-care Desk Lamp', sellingPoints: ['Stepless dimming', 'USB-C power'] })
  const panel = await P.createProduct(db, s, { nameZh: 'LED 面板灯 600×600 40W', modelNo: 'PL-6060-40', categoryId: cat(3) })
  await P.addPrice(db, s, panel, { kind: 'RANGE', currency: 'USD', priceMinor: 1150, priceMaxMinor: 1350 })
  await P.addPrice(db, s, panel, { kind: 'TIER', currency: 'EUR', minQty: 200, priceMinor: 1100 })
  await P.saveCopy(db, s, panel, 'en', { title: 'LED Panel Light 600x600 40W' })
  await P.createProduct(db, s, { nameZh: '200W LED 投光灯 FL-200', modelNo: 'FL-200', categoryId: cat(6) })
  const old = await P.createProduct(db, s, { nameZh: '9W 球泡灯 A60（旧款）', modelNo: 'A60-9' })
  await P.addPrice(db, s, old, { kind: 'TIER', currency: 'USD', minQty: 1000, priceMinor: 65 })
  await P.setProductStatus(db, s, old, 'DISCONTINUED')
  // 参数事实：DL-12 补到能上架的程度，T3 只给一部分
  const facts: [string, string, unknown, string | null, string][] = [
    [p1, 'model_number', { t: 'text', text: 'DL-12' }, null, 'CONFIRMED'],
    [p1, 'wattage', { t: 'number', n: 12, unit: 'W' }, null, 'CONFIRMED'],
    [p1, 'luminous_flux', { t: 'number', n: 1080, unit: 'lm' }, null, 'CONFIRMED'],
    [p1, 'luminous_efficacy', { t: 'number', n: 90, unit: 'lm/W' }, null, 'CONFIRMED'],
    [p1, 'color_temperature_cct', { t: 'text', text: '3000K / 4000K / 5700K' }, null, 'CONFIRMED'],
    [p1, 'input_voltage', { t: 'text', text: 'AC 100–240V' }, null, 'CONFIRMED'],
    [p1, 'lifespan_hours', { t: 'number', n: 30000, unit: 'h' }, null, 'CONFIRMED'],
    [p1, 'warranty_months', { t: 'number', n: 36 }, null, 'CONFIRMED'],
    [p1, 'dimensions', { t: 'text', text: 'Ø120 × 55 mm' }, null, 'DRAFT'],
    [p2, 'wattage', { t: 'number', n: 8, unit: 'W' }, null, 'CONFIRMED'],
    [p2, 'color_temperature_cct', { t: 'text', text: '2700–6500K' }, null, 'DRAFT'],
  ]
  await admin.transaction(async (tx) => {
    await tx.query('ALTER TABLE fact DISABLE TRIGGER USER')
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [pid, key, value, unit, status] of facts) {
      await tx.query(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, $3, $4::jsonb, $5, 'OWNER_INPUT', $6, $7, CASE WHEN $6 = 'CONFIRMED' THEN now() END)`,
        [LOCAL_DEV_TENANT_ID, pid, key, JSON.stringify(value), unit, status, status === 'CONFIRMED' ? s.userId : null],
      )
    }
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE fact ENABLE TRIGGER USER')
  })
  // 资料与事实演示：两份资料、一批从资料抽出的候选事实（含冲突与高风险）、一张证书
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const f1 = '00000000-0000-4000-8000-0000000f1001'
    const f2 = '00000000-0000-4000-8000-0000000f1002'
    const f3 = '00000000-0000-4000-8000-0000000f1003'
    const files: [string, string, string, string, string, number | null][] = [
      [f1, 'PDF', '2026 产品目录.pdf', 'application/pdf', 'DONE', 48],
      [f2, 'IMAGE', 'CE 证书 DL-12.jpg', 'image/jpeg', 'DONE', 1],
      [f3, 'DOCUMENT', '工厂介绍.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'PROCESSING', null],
    ]
    for (const [id, kind, name, mime, st, pages] of files) {
      await tx.query(
        `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, parse_status, page_count, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, 1024, $6, $7, $8, $9, $10)`,
        [id, LOCAL_DEV_TENANT_ID, kind, name, mime, id.replace(/-/g, '').padEnd(64, '0'), `preview/${id}`, st, pages, s.userId],
      )
    }
    const cert = '00000000-0000-4000-8000-0000000ce001'
    await tx.query(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, standard, issuer, holder_name, holder_is_self, claim_scope, applicable_models, valid_from, valid_until, source_file_id)
       VALUES ($1, $2, 'CE', 'CE-2025-08812', 'EN 60598-1:2015', NULL, 'Acme Lighting Co.', true, 'AS_HOLDER', ARRAY['DL-12'], current_date - 300, current_date + 17, $3)`,
      [cert, LOCAL_DEV_TENANT_ID, f2],
    )
    const drafts: [string, string, string | null, string, unknown, string | null, number, string, number][] = [
      ['PRODUCT', p1, f1, 'cri_ra', { t: 'enum', code: 'ra80' }, '显色指数 Ra>80', 14, '0.950', 0],
      ['PRODUCT', p1, f1, 'ip_rating', { t: 'enum', code: 'ip44' }, 'IP44 防护', 14, '0.910', 0],
      ['PRODUCT', p1, f1, 'dimensions', { t: 'text', text: 'Ø118 × 55 mm' }, '尺寸 Ø118×55mm', 15, '0.620', 0],
      ['PRODUCT', p2, f1, 'wattage', { t: 'number', n: 9, unit: 'W' }, 'T3 功率 9W', 22, '0.880', 0],
      ['COMPANY', '', f1, 'moq', { t: 'number', n: 1000, unit: 'pcs' }, '起订量 1,000 pcs', 3, '0.760', 0],
      ['COMPANY', '', f3, 'factory_area', { t: 'number', n: 12000, unit: 'm²' }, '厂房面积 12,000 平方米', 1, '0.700', 0],
      ['CERTIFICATE', cert, f2, 'certificate_number', { t: 'text', text: 'CE-2025-08812' }, 'No. CE-2025-08812', 1, '0.910', 1],
    ]
    for (const [st, sid, file, key, value, quote, page, conf, withEvidence] of drafts) {
      const r = (await tx.query(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, source_file_id, source_page, source_quote, confidence, status, extract_model)
         VALUES ($1, $2, $3, $4, $5::jsonb, 'EXTRACTED', $6, $7, $8, $9::numeric, 'DRAFT', 'preview') RETURNING id`,
        [LOCAL_DEV_TENANT_ID, st, sid || null, key, JSON.stringify(value), file, page, quote, conf],
      )) as { rows: { id: string }[] }
      const fid = r.rows[0]?.id
      if (withEvidence && fid) {
        await tx.query(
          `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at)
           VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', '{"number":"match"}'::jsonb, now())`,
          [LOCAL_DEV_TENANT_ID, fid, cert],
        )
      }
    }
  })
  // 素材库演示（Figma D11）：实拍、AI 生成、图库、视频、证书扫描件；含待确认权利、重复文件、派生图与字幕
  const A = await import('./assets')
  const aid = (n: number) => `00000000-0000-4000-8000-0000000a${String(n).padStart(4, '0')}`
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const sha = (n: number) => String(n).padStart(64, 'a')
    const rows: [number, string, string, string, string, number, number | null, number | null, string | null, string[], string | null, string[], number][] = [
      [1, 'IMAGE', 'UPLOADED', 'assets/DL-12-front.jpg', 'image/jpeg', 820_000, 2400, 1800, null, ['DL-12', 'white'], null, [], 1],
      [2, 'IMAGE', 'AI_GENERATED', 'assets/DL-12-lifestyle.jpg', 'image/jpeg', 1_240_000, 2048, 1536, 'image-model-x', ['DL-12', 'scene'], null, [], 2],
      [3, 'IMAGE', 'UPLOADED', 'assets/factory-line-03.jpg', 'image/jpeg', 2_100_000, 4000, 3000, null, ['factory'], 'WORKSHOP', [], 3],
      [4, 'DOCUMENT', 'UPLOADED', 'assets/CE-DL-12.pdf', 'application/pdf', 340_000, null, null, null, ['CE'], null, [], 4],
      [5, 'IMAGE', 'UPLOADED', 'assets/T3-white.png', 'image/png', 610_000, 2000, 2000, null, ['T3'], null, [], 5],
      [6, 'VIDEO', 'UPLOADED', 'assets/showroom.mp4', 'video/mp4', 48_000_000, 1920, 1080, null, ['showroom'], null, [], 6],
      [7, 'IMAGE', 'LICENSED_STOCK', 'assets/W8-outdoor.jpg', 'image/jpeg', 1_800_000, 3600, 2400, null, ['outdoor'], null, [], 7],
      [8, 'IMAGE', 'UPLOADED', 'assets/team-2026.jpg', 'image/jpeg', 2_600_000, 4000, 2667, null, ['team'], 'TEAM', ['FACE'], 8],
      [9, 'IMAGE', 'AI_EDITED', 'assets/AF-2-kitchen.jpg', 'image/jpeg', 1_100_000, 2048, 1365, 'image-model-x', ['kitchen'], null, [], 9],
      [10, 'IMAGE', 'UPLOADED', 'assets/PL-66-office.jpg', 'image/jpeg', 1_500_000, 3000, 2000, null, ['PL-6060', 'office'], null, ['THIRD_PARTY_LOGO'], 10],
      [11, 'IMAGE', 'UPLOADED', 'assets/DL-12-front-copy.jpg', 'image/jpeg', 820_000, 2400, 1800, null, ['DL-12'], null, [], 1],
    ]
    for (const [n, kind, origin, key, mime, size, w, h, model, tags, group, issues, shaN] of rows) {
      await tx.query(
        `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model, tags, gallery_group, rights_issues,
                            is_factual_depiction, alt_text, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, now() - make_interval(hours => $17))`,
        [
          aid(n),
          LOCAL_DEV_TENANT_ID,
          kind,
          origin,
          key,
          mime,
          size,
          sha(shaN),
          w,
          h,
          model,
          tags,
          group,
          issues,
          origin === 'UPLOADED' && kind === 'IMAGE',
          JSON.stringify(
            n === 1
              ? { en: '12W recessed LED downlight DL-12, front view', 'zh-CN': '12W 嵌入式 LED 筒灯 DL-12 正面' }
              : n === 3
                ? { en: 'SMT production line' }
                : {},
          ),
          n,
        ],
      )
    }
    await tx.query(
      `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, 'RESPONSIVE', 'WEBP', 1200, 900, 'assets/r/1-1200.webp', 'image/webp', 96000),
              ($1, $2, 'RESPONSIVE', 'AVIF', 1200, 900, 'assets/r/1-1200.avif', 'image/avif', 71000)`,
      [LOCAL_DEV_TENANT_ID, aid(1)],
    )
    await tx.query(
      `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, locale, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, 'SUBTITLE', 'VTT', 'en', 'assets/r/6-en.vtt', 'text/vtt', 2400)`,
      [LOCAL_DEV_TENANT_ID, aid(6)],
    )
  })
  await A.attachToProduct(db, s, aid(1), { productId: p1, role: 'MAIN' })
  await A.attachToProduct(db, s, aid(2), { productId: p1, role: 'GALLERY' })
  await A.attachToProduct(db, s, aid(4), { productId: p1, role: 'CERTIFICATE' })
  await A.attachToProduct(db, s, aid(5), { productId: p2, role: 'MAIN' })
  await A.attachToProduct(db, s, aid(5), { productId: panel, role: 'GALLERY' })
  await A.attachToProduct(db, s, aid(7), { productId: panel, role: 'GALLERY' })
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

/** 营销演示数据：社媒账号、本周起的帖子（各状态）、闸门结果、常设授权。租户升 T1 只在这里临时关掉 tenant 的触发器（演示库专用） */
async function seedPreviewMarketing(admin: Q): Promise<void> {
  const tenant = LOCAL_DEV_TENANT_ID
  const owner = localUserIdFor(PREVIEW_OWNER_EMAIL)
  const DAY = 86_400_000
  const now = new Date()
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)))
  const future = (days: number, hour: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY + hour * 3_600_000)
    return d.toISOString()
  }
  const id = (n: number) => `00000000-0000-4000-8000-0000000e${String(n).padStart(4, '0')}`
  const GATES = ['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']
  await admin.transaction(async (tx) => {
    await tx.query('ALTER TABLE tenant DISABLE TRIGGER USER')
    await tx.query('SET LOCAL ROLE app_platform')
    const up = (await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1 RETURNING trust_level`, [tenant])) as {
      rows: { trust_level: string }[]
    }
    if (up.rows[0]?.trust_level !== 'T1') throw new Error(`preview: tenant trust not raised (${JSON.stringify(up.rows)})`)
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE tenant ENABLE TRIGGER USER')
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO legal_document_version (doc_type, version, effective_at) VALUES ('SOCIAL_AUTOMATION', '2026-11', now() - interval '10 days') ON CONFLICT DO NOTHING`,
    )
    await tx.query(`INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES ($1, 'SOCIAL_AUTOMATION', '2026-11', $2)`, [
      tenant,
      owner,
    ])
    const conn = id(1)
    await tx.query(`INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES ($1, $2, 'BUNDLE_SOCIAL', 'team-demo')`, [conn, tenant])
    const accounts: [number, string, string, string | null, number | null][] = [
      [11, 'TIKTOK', '@acmelighting', 'DRAFT_INBOX', 300],
      [12, 'FACEBOOK', 'Acme Lighting', null, 400],
      [13, 'INSTAGRAM', '@acme.lighting', null, 7],
      [14, 'LINKEDIN', 'Acme Lighting Co.', null, 200],
    ]
    for (const [n, platform, name, mode, days] of accounts) {
      await tx.query(
        `INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, display_name, tiktok_post_mode, auth_expires_at, connected_by)
         VALUES ($1, $2, $3, 'BUNDLE_SOCIAL', $4, $5, $6, $7, now() + make_interval(days => $8::int), $9)`,
        [id(n), tenant, conn, platform, `ext-${n}`, name, mode, days, owner],
      )
      await tx.query(`UPDATE social_account SET status = 'ACTIVE' WHERE id = $1`, [id(n)])
    }
    await tx.query(`UPDATE social_account SET status = 'EXPIRING' WHERE id = $1`, [id(13)])
    const grants: [number, string][] = [
      [21, 'TIKTOK'],
      [22, 'FACEBOOK'],
      [23, 'INSTAGRAM'],
      [24, 'LINKEDIN'],
    ]
    for (const [n, platform] of grants) {
      await tx.query(
        `INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, scope, limits, valid_until, signed_by)
         VALUES ($1, $2, 'social.post', $3, '{"mediaTypes":["SINGLE_IMAGE","MULTI_IMAGE","SHORT_VIDEO"],"allowAiImages":false}'::jsonb, '{"weeklyMax":3,"promoShareMax":0.3}'::jsonb,
                 now() + interval '85 days', $4)`,
        [id(n), tenant, platform, owner],
      )
    }
    await tx.query(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoke_reason = '换代理商' WHERE id = $1`, [
      id(24),
      owner,
    ])
    const plan = id(31)
    await tx.query(`INSERT INTO content_plan (id, tenant_id, week_start) VALUES ($1, $2, $3::date)`, [plan, tenant, monday.toISOString().slice(0, 10)])
    await tx.query(`UPDATE content_plan SET status = 'READY', generated_at = now() WHERE id = $1`, [plan])
    // [编号, 账号, 状态, 发布时间, 主题, 形式, 文案, 促销, 授权, 不通过的闸门]
    const posts: [number, number, string, string, string, string, string, boolean, number | null, string | null][] = [
      [
        41,
        11,
        'GATE_PASSED',
        future(1, 9),
        'DL-12 安装演示',
        'SHORT_VIDEO',
        '3 steps to install a DL-12 downlight. CE & RoHS certified. MOQ 1,000.',
        false,
        21,
        null,
      ],
      [42, 13, 'GATE_PASSED', future(2, 13), 'T3 台灯场景图', 'MULTI_IMAGE', 'Warm light for late-night work. Dimmable, USB-C.', false, 23, null],
      [43, 12, 'GATE_PASSED', future(3, 10), '客户案例：德国', 'SINGLE_IMAGE', 'How a Hamburg retailer cut returns by switching to DL-12.', false, 22, null],
      [44, 11, 'SCHEDULED', future(4, 9), '工厂产线实拍', 'SHORT_VIDEO', 'Inside our SMT line in Ningbo.', false, 21, null],
      [45, 14, 'GENERATED', future(5, 8), 'CE/RoHS 认证说明', 'TEXT_ONLY', 'What CE and RoHS mean for your import paperwork.', false, null, null],
      [46, 13, 'BLOCKED', future(6, 12), '黑五：面板灯 9 折', 'SINGLE_IMAGE', 'Black Friday: 10% off panel lights.', true, null, 'FACT'],
      [47, 12, 'PLANNED', future(8, 10), '产品对比 #2', 'TEXT_ONLY', '', false, null, null],
      [48, 11, 'PLANNED', future(10, 9), '产品对比 #4', 'SHORT_VIDEO', '', false, null, null],
    ]
    for (const [n, acc, status, when, topic, media, caption, promo, grant, failGate] of posts) {
      const platform = accounts.find((a) => a[0] === acc)?.[1]
      await tx.query(
        `INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, is_promotional, topic, language, target_market, hashtags, publish_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'product', $7, $8, 'en', 'DE', ARRAY['led','lighting'], $9::timestamptz)`,
        [id(n), tenant, plan, id(acc), platform, media, promo, topic, when],
      )
      const mediaOf: Record<number, number[]> = { 41: [6], 42: [5, 1], 43: [3], 44: [6], 46: [1], 48: [6] }
      for (const [i, a] of (mediaOf[n] ?? []).entries()) {
        await tx.query(`INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES ($1, $2, $3, $4)`, [
          tenant,
          id(n),
          i + 1,
          `00000000-0000-4000-8000-0000000a${String(a).padStart(4, '0')}`,
        ])
      }
      if (status === 'PLANNED') continue
      await tx.query(
        `UPDATE social_post SET status = 'GENERATED', caption = $2, generation_model = 'caption-model-1', prompt_version = 'social.caption@3' WHERE id = $1`,
        [id(n), caption],
      )
      if (status === 'GENERATED') continue
      const run = id(100 + n)
      const rev = ((await tx.query(`SELECT content_revision FROM social_post WHERE id = $1`, [id(n)])) as { rows: { content_revision: number }[] }).rows[0]
        ?.content_revision
      for (const g of GATES) {
        const failed = g === failGate
        await tx.query(
          `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version) VALUES ($1, $2, $3, $4, $5, $6, $7, 'rules@2026.12.1')`,
          [tenant, id(n), rev, run, g, !failed, failed ? 'unconfirmed_fact' : null],
        )
      }
      if (status === 'BLOCKED') {
        await tx.query(`UPDATE social_post SET status = 'BLOCKED', blocked_gate = $2 WHERE id = $1`, [id(n), failGate])
        continue
      }
      await tx.query(`UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = $2 WHERE id = $1`, [id(n), grant ? id(grant) : null])
      if (status === 'SCHEDULED') await tx.query(`UPDATE social_post SET status = 'SCHEDULED' WHERE id = $1`, [id(n)])
    }
  })
}

/** 钱包演示数据：价目表第 1 版（平台发布）、美元钱包、两笔已入账转账、一笔待入账、若干用量、预算、收据。
 *  价目表从“现在”起生效（发布不能溯及既往），所以演示用量都落在今天。 */
async function seedPreviewWallet(admin: Q): Promise<void> {
  const tenant = LOCAL_DEV_TENANT_ID
  const owner = localUserIdFor(PREVIEW_OWNER_EMAIL)
  const id = (n: number) => `00000000-0000-4000-8000-0000000f${String(n).padStart(4, '0')}`
  const staff = id(1)
  const PL = id(10)
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@platform.local', '运营同事')`, [staff])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [staff])
    const endpoints: [number, string, string, string, string][] = [
      [2, 'demo-deepseek-v4-flash-cn', 'deepseek', 'deepseek-v4-flash', 'CN'],
      [3, 'demo-qwen-plus-sg', 'alibaba-intl', 'qwen-plus', 'SG'],
      [4, 'demo-wan-image-sg', 'alibaba-intl', 'wan-image', 'SG'],
    ]
    for (const [n, key, provider, model, region] of endpoints)
      await tx.query(
        `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES ($1, $2, $3, $4, 'https://example.invalid/v1', 'VENDOR', $5)`,
        [id(n), key, provider, model, region],
      )
    await tx.query(`INSERT INTO price_list (id, version, effective_from, change_note) VALUES ($1, 1, now(), '首版价目表')`, [PL])
    const up = (c: number) => Math.floor((c * 13000 + 9999) / 10000)
    const tok: [number, number, string, number, number, number | null][] = [
      [11, 2, 'demo-deepseek-v4-flash-cn', 140000, 280000, 14000],
      [12, 3, 'demo-qwen-plus-sg', 400000, 1200000, null],
    ]
    for (const [n, ep, code, ic, oc, cc] of tok) {
      const e = endpoints.find((x) => x[0] === ep)!
      await tx.query(
        `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
           input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
           input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
         VALUES ($1, $2, 3000, 'MODEL', $3, 'TOKEN', $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint, $11::bigint, $12::bigint, $13::bigint)`,
        [id(n), PL, code, id(ep), e[2], e[3], e[4], ic, oc, cc, up(ic), up(oc), cc === null ? null : up(cc)],
      )
    }
    await tx.query(
      `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region, unit_cost_micros, unit_price_micros)
       VALUES ($1, $2, 3000, 'MODEL', 'demo-wan-image-sg', 'IMAGE', $3, 'alibaba-intl', 'wan-image', 'SG', 20000, $4::bigint)`,
      [id(13), PL, id(4), up(20000)],
    )
    const fees: [number, string, string, number][] = [
      [14, 'aggregator_post', 'AGGREGATOR_POST', 4000],
      [15, 'x_post', 'X_POST', 10000],
      [16, 'sms:my', 'SMS', 25000],
    ]
    for (const [n, code, fee, c] of fees)
      await tx.query(
        `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, $2, 3000, 'THIRD_PARTY', $3, 'COUNT', $4, $5::bigint, $6::bigint)`,
        [id(n), PL, code, fee, c, up(c)],
      )
    await tx.query(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1`, [PL, staff])
    await tx.query(
      `INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES (current_date, 'MYR', 4.45, 'demo'), (current_date, 'VND', 25400, 'demo')`,
    )
    await tx.query('RESET ROLE')

    // 商户侧：开钱包、申报转账（成员身份，过行级安全）
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenant, owner])
    await tx.query(`INSERT INTO wallet (tenant_id, currency, created_by, low_balance_threshold_micros) VALUES ($1, 'USD', $2, 20000000)`, [tenant, owner])
    const topups: [number, number, string | null][] = [
      [21, 20000, '转账 200 美元'],
      [22, 5000, null],
      [23, 10000, '本周补充'],
    ]
    for (const [n, amount, note] of topups)
      await tx.query(
        `INSERT INTO topup (id, tenant_id, currency, method, amount_minor, note, created_by) VALUES ($1, $2, 'USD', 'MANUAL', $3::bigint, $4, $5)`,
        [id(n), tenant, amount, note, owner],
      )
    await tx.query(
      `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by) VALUES
         ($1, 'USD', 'TOTAL', 'MONTHLY', 100000000, $2), ($1, 'USD', 'SOCIAL', 'MONTHLY', 30000000, $2), ($1, 'USD', 'INQUIRY', 'DAILY', 2000000, $2)`,
      [tenant, owner],
    )
    await tx.query('RESET ROLE')

    // 运营对着银行流水入账前两笔，并开收据
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'MBB-DEMO-0001', credited_by = $2 WHERE id = $1`, [id(21), staff])
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'MBB-DEMO-0002', credited_by = $2 WHERE id = $1`, [id(22), staff])
    await tx.query(
      `INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, topup_id, file_storage_key) VALUES
         ($1, 'RECEIPT', 'BUILTIN', 'demo-rcpt-1', 'R-DEMO-0001', 'USD', 20000, now(), $2, 'demo/receipts/1.pdf'),
         ($1, 'RECEIPT', 'BUILTIN', 'demo-rcpt-2', 'R-DEMO-0002', 'USD', 5000, now(), $3, NULL)`,
      [tenant, id(21), id(22)],
    )
    // 用量：按生效价目计价，成员发起的带 user_id；第三方按次费用不带 token
    type U = [string, string | null, number, number, number, number, number, boolean, boolean, boolean]
    const uses: U[] = [
      // task, scope, item, in, out, cached, qty, retry, blocked, byOwner
      ['inquiry.summarize', 'INQUIRY', 11, 3200, 600, 0, 0, false, false, false],
      ['inquiry.reply_draft', 'INQUIRY', 12, 5400, 1800, 0, 0, false, false, true],
      ['inquiry.reply_draft', 'INQUIRY', 12, 5400, 1700, 0, 0, true, false, true],
      ['social.post_draft', 'SOCIAL', 12, 8000, 2400, 0, 0, false, false, true],
      ['social.post_draft', 'SOCIAL', 12, 7600, 2600, 0, 0, false, true, false],
      ['social.image', 'SOCIAL', 13, 0, 0, 0, 4, false, false, true],
      ['social.publish', 'SOCIAL', 14, 0, 0, 0, 3, false, false, false],
      ['social.publish', 'SOCIAL', 15, 0, 0, 0, 1, false, false, false],
      ['site_chat.answer', 'SITE_CHAT', 11, 12000, 3000, 6000, 0, false, false, false],
      ['site_chat.answer', 'SITE_CHAT', 11, 9000, 2500, 4000, 0, false, false, false],
      ['report.weekly', 'WEEKLY_REPORT', 12, 22000, 5000, 0, 0, false, false, false],
      ['facts.extract', null, 12, 40000, 6000, 0, 0, false, false, true],
      ['inquiry.sms_notify', 'INQUIRY', 16, 0, 0, 0, 2, false, false, false],
    ]
    const cost: Record<number, [number, number, number]> = { 11: [140000, 280000, 14000], 12: [400000, 1200000, 0] }
    const unitCost: Record<number, number> = { 13: 20000, 14: 4000, 15: 10000, 16: 25000 }
    let i = 0
    for (const [task, scope, item, inT, outT, cached, qty, retry, blocked, byOwner] of uses) {
      i += 1
      const c = cost[item]
      const costMicros = c ? Math.ceil((inT * c[0] + outT * c[1] + cached * c[2]) / 1_000_000) : (unitCost[item] ?? 0) * qty
      const price = up(costMicros)
      await tx.query(
        `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, occurred_at, charge_kind, task_key, budget_scope, user_id, price_list_id, price_item_id,
           input_tokens, output_tokens, cached_tokens, quantity, is_retry, is_blocked, cost_micros, markup_bps, price_micros, amount_micros)
         VALUES ($1, 'USD', $2, now() + make_interval(secs => $3::int), $4, $5, $6, $7, $8, $9,
                 $10::bigint, $11::bigint, $12::bigint, $13::bigint, $14, $15, $16::bigint, 3000, $17::bigint, $17::bigint)`,
        [
          tenant,
          `demo-usage-${i}`,
          i * 10,
          item >= 14 ? 'THIRD_PARTY' : 'MODEL',
          task,
          scope,
          byOwner ? owner : null,
          PL,
          id(item),
          inT,
          outT,
          cached,
          qty,
          retry,
          blocked,
          costMicros,
          price,
        ],
      )
    }
    await tx.query('RESET ROLE')
  })
}

/** 设置页演示数据：再加管理员、编辑、财务三位成员（财务停用），经真实仓库函数发一张邀请、给编辑单独授权“发布”、
 *  建两条分配规则、改询盘设置；平台员工的代入申请以 app_platform 插入（只有平台能申请）。 */
async function seedPreviewSettings(db: Db, admin: Q): Promise<void> {
  const S = await import('./settings')
  const tenant = LOCAL_DEV_TENANT_ID
  const owner = localUserIdFor(PREVIEW_OWNER_EMAIL)
  const s = { tenantId: tenant, userId: owner }
  const more: [string, string, string][] = [
    ['admin@demo.local', '李管理员', 'ADMIN'],
    ['editor@demo.local', '陈编辑', 'EDITOR'],
    ['finance@demo.local', '周财务', 'FINANCE'],
  ]
  await admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [email, name, role] of more) {
      const id = localUserIdFor(email)
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, email, name])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenant, id, role])
    }
    await tx.query(
      `INSERT INTO support_access_grant (tenant_id, staff_user_id, reason) VALUES ($1, '00000000-0000-4000-8000-0000000f0001', '商户反馈询盘页加载慢，需要查看列表配置')`,
      [tenant],
    )
  })
  const members = await S.listMembers(db, s)
  const idOf = (email: string) => members.items.find((m) => m.email === email)?.membershipId as string
  await S.setMemberStatus(db, s, idOf('finance@demo.local'), 'SUSPENDED')
  await S.grantPermission(db, s, idOf('editor@demo.local'), 'site.publish')
  await S.inviteMember(db, s, { email: 'intern@demo.local', role: 'VIEWER' })
  await S.updateInquirySettings(db, s, { assignmentMode: 'RULES', firstResponseTargetMinutes: 60, replyToEmail: 'sales@acme-lighting.example' })
  await S.createAssignmentRule(db, s, { membershipId: idOf('sales@demo.local'), matchCountry: 'DE' })
  await S.createAssignmentRule(db, s, { membershipId: idOf(PREVIEW_OWNER_EMAIL) })
  await S.saveMyNotificationPrefs(db, s, {
    defaults: { channels: ['WEB_PUSH', 'EMAIL'], digest: false, quiet: { start: '22:00', end: '08:00' } },
    events: [{ eventType: 'content_plan.upcoming', channels: [], digest: true }],
    timeZone: 'Asia/Shanghai',
  })
}
