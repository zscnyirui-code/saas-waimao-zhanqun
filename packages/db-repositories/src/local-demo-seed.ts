// P1-1 本机演示租户幂等种子：
// 仅在 APP_PROFILE 未设、local 或 test 时运行；使用 asSystem 幂等写入演示租户、成员、3 个产品与 2 条询盘，
// 全部 ON CONFLICT DO NOTHING，绝不覆盖用户在本机后台做出的修改。

import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'

/** 与 apps/admin/src/server/auth.ts 的 LOCAL_DEV_TENANT_ID 一致 */
export const LOCAL_DEMO_TENANT_ID = '00000000-0000-4000-8000-00000000a001'
export const LOCAL_DEMO_TENANT_SLUG = 'local-demo-lighting'
export const DEFAULT_LOCAL_DEMO_EMAIL = 'demo@local.test'

export interface LocalDemoSeedOptions {
  /** 运行档位，默认读取 process.env.APP_PROFILE */
  readonly appProfile?: string
  /** 逗号分隔的邮箱列表（第 1 个为 OWNER，其余为 ADMIN），默认读取 process.env.LOCAL_DEMO_OWNER_EMAILS */
  readonly ownerEmailsRaw?: string
  /** 显式传入邮箱列表时优先于 ownerEmailsRaw */
  readonly ownerEmails?: readonly string[]
}

export interface LocalDemoSeedResult {
  readonly seeded: boolean
  readonly skippedReason?: 'profile_not_allowed'
  readonly tenantId: string
  readonly members: readonly { readonly email: string; readonly userId: string; readonly role: 'OWNER' | 'ADMIN' }[]
  readonly productsInserted: number
  readonly inquiriesInserted: number
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isLocalDemoSeedAllowed(appProfile: string | undefined): boolean {
  const normalized = (appProfile ?? '').trim().toLowerCase()
  return normalized === '' || normalized === 'local' || normalized === 'test'
}

/** 与 apps/admin/src/server/auth.ts 的 localUserIdFor 完全一致的确定性 UUID 计算公式 */
export function localDemoUserIdFor(email: string): string {
  const normalized = email.trim().toLowerCase()
  const h = createHash('sha256').update(`admin-local-user:${normalized}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export function parseLocalDemoOwnerEmails(raw: string | undefined): string[] {
  const seen = new Set<string>()
  const emails: string[] = []
  for (const part of (raw ?? '').split(/[,;\s]+/)) {
    const normalized = part.trim().toLowerCase()
    if (!normalized || !EMAIL_RE.test(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    emails.push(normalized)
  }
  return emails.length > 0 ? emails : [DEFAULT_LOCAL_DEMO_EMAIL]
}

const DEMO_PRODUCTS = [
  {
    id: '00000000-0000-4000-8000-00000000b101',
    sku: 'DEMO-HB-150W',
    modelNo: 'LD-HB150',
    nameZh: '150W 工业 LED 工矿灯',
    slug: 'demo-led-high-bay-150w',
    status: 'ACTIVE',
    sortOrder: 10,
  },
  {
    id: '00000000-0000-4000-8000-00000000b102',
    sku: 'DEMO-SL-100W',
    modelNo: 'LD-SL100',
    nameZh: '100W 户外防水 LED 路灯',
    slug: 'demo-led-street-light-100w',
    status: 'ACTIVE',
    sortOrder: 20,
  },
  {
    id: '00000000-0000-4000-8000-00000000b103',
    sku: 'DEMO-PN-40W',
    modelNo: 'LD-PN40',
    nameZh: '40W 无频闪办公 LED 面板灯',
    slug: 'demo-led-panel-light-40w',
    status: 'ACTIVE',
    sortOrder: 30,
  },
] as const

const DEMO_INQUIRIES = [
  {
    id: '00000000-0000-4000-8000-00000000c101',
    channel: 'WEB_FORM',
    externalRef: 'local-demo-inq-001',
    buyerName: 'Alex Tan',
    buyerEmail: 'alex.tan@buyer-demo.example',
    buyerCountry: 'SG',
    subject: 'RFQ for 150W LED High Bay (500 pcs)',
    message: 'Hi, we need 500 units of 150W LED high bay lights with IP65 rating for a warehouse project in Singapore. Please share FOB quote and lead time.',
    productIds: ['00000000-0000-4000-8000-00000000b101'],
  },
  {
    id: '00000000-0000-4000-8000-00000000c102',
    channel: 'EMAIL',
    externalRef: 'local-demo-inq-002',
    buyerName: 'Maria Santos',
    buyerEmail: 'maria@euro-lighting.example',
    buyerCountry: 'DE',
    subject: 'CE/RoHS Datasheet Request - 100W Street Light',
    message: 'Could you send the IES file, CE certificate, and MOQ pricing for your 100W outdoor LED street light?',
    productIds: ['00000000-0000-4000-8000-00000000b102'],
  },
] as const

export async function seedLocalDemoTenant(db: Db, options: LocalDemoSeedOptions = {}): Promise<LocalDemoSeedResult> {
  const appProfile = options.appProfile !== undefined ? options.appProfile : process.env.APP_PROFILE
  if (!isLocalDemoSeedAllowed(appProfile)) {
    return {
      seeded: false,
      skippedReason: 'profile_not_allowed',
      tenantId: LOCAL_DEMO_TENANT_ID,
      members: [],
      productsInserted: 0,
      inquiriesInserted: 0,
    }
  }

  const emails = options.ownerEmails
    ? parseLocalDemoOwnerEmails(options.ownerEmails.join(','))
    : parseLocalDemoOwnerEmails(options.ownerEmailsRaw !== undefined ? options.ownerEmailsRaw : process.env.LOCAL_DEMO_OWNER_EMAILS)

  return db.asSystem({ workflowKey: 'local.demo_seed', runId: 'local-demo-seed' }, async (tx) => {
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, $2, $3, $4, 'MY', 'lighting', '1.0', 'ACTIVE')
       ON CONFLICT DO NOTHING`,
      [LOCAL_DEMO_TENANT_ID, LOCAL_DEMO_TENANT_SLUG, 'Local Demo Lighting Sdn Bhd', '本机演示灯饰'],
    )

    const members: { readonly email: string; readonly userId: string; readonly role: 'OWNER' | 'ADMIN' }[] = []
    for (let i = 0; i < emails.length; i++) {
      const email = emails[i] as string
      const deterministicId = localDemoUserIdFor(email)
      const role: 'OWNER' | 'ADMIN' = i === 0 ? 'OWNER' : 'ADMIN'
      const displayName = i === 0 ? '演示负责人' : `演示管理员 ${i}`

      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, $2, $3)
         ON CONFLICT DO NOTHING`,
        [deterministicId, email, displayName],
      )

      const userRes = await tx.query<{ id: string }>(`SELECT id FROM user_account WHERE lower(email) = $1 LIMIT 1`, [email])
      const resolvedUserId = userRes.rows[0]?.id ?? deterministicId

      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role)
         VALUES ($1::uuid, $2::uuid, $3)
         ON CONFLICT DO NOTHING`,
        [LOCAL_DEMO_TENANT_ID, resolvedUserId, role],
      )
      members.push({ email, userId: resolvedUserId, role })
    }

    let productsInserted = 0
    for (const p of DEMO_PRODUCTS) {
      const res = await tx.query(
        `INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status, sort_order)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)
         ON CONFLICT DO NOTHING`,
        [p.id, LOCAL_DEMO_TENANT_ID, p.sku, p.modelNo, p.nameZh, p.slug, p.status, p.sortOrder],
      )
      productsInserted += res.rowCount ?? 0
    }

    let inquiriesInserted = 0
    for (const inq of DEMO_INQUIRIES) {
      const res = await tx.query(
        `INSERT INTO inquiry (id, tenant_id, channel, external_ref, buyer_name, buyer_email, buyer_country, subject, message, product_ids, status)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10::uuid[], 'NEW')
         ON CONFLICT DO NOTHING`,
        [
          inq.id,
          LOCAL_DEMO_TENANT_ID,
          inq.channel,
          inq.externalRef,
          inq.buyerName,
          inq.buyerEmail,
          inq.buyerCountry,
          inq.subject,
          inq.message,
          [...inq.productIds],
        ],
      )
      inquiriesInserted += res.rowCount ?? 0
    }

    return {
      seeded: true,
      tenantId: LOCAL_DEMO_TENANT_ID,
      members,
      productsInserted,
      inquiriesInserted,
    }
  })
}
