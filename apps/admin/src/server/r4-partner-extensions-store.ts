import { getDb } from './db'
import type { AdminSession } from './session'

export const EXTENSION_CATALOG: readonly {
  readonly code: string
  readonly specId: string
  readonly zhName: string
  readonly enName: string
  readonly zhDesc: string
  readonly enDesc: string
  /** Page where the working feature lives; absent = not connected */
  readonly href?: string
}[] = [
  {
    code: 'A6_12_ZALO_NOTIFY',
    specId: 'A6-12',
    zhName: '越南 Zalo 官方账号询盘通知',
    enName: 'Vietnam Zalo OA Inquiry Alerts',
    zhDesc: '绑定越南主体 Zalo Official Account 推送高优新询盘提醒',
    enDesc: 'Deliver high-priority RFQ notifications via Vietnam Zalo OA',
  },
  {
    code: 'B3_09_MULTI_BRAND',
    specId: 'B3-09',
    zhName: '多品牌',
    enName: 'Multiple brands',
    zhDesc: '每个品牌有自己的标志、语气和站点',
    enDesc: 'Separate logo, tone and site for each brand',
    href: '/brands',
  },
  {
    code: 'C4_10_VOICE_EDIT',
    specId: 'C4-10',
    zhName: '语音输入',
    enName: 'Voice input',
    zhDesc: '在编辑器的 AI 改稿框里按住说话',
    enDesc: 'Hold to talk in the editor’s AI edit box',
    href: '/editor',
  },
  {
    code: 'C5_07_MT_PREFILL',
    specId: 'C5-07',
    zhName: '从右到左布局',
    enName: 'Right-to-left layout',
    zhDesc: '给网站添加阿拉伯语，发布镜像布局的页面',
    enDesc: 'Add Arabic to your site and publish mirrored pages',
    href: '/site/languages',
  },
  {
    code: 'C9_08_GSC_SYNC',
    specId: 'C9-08',
    zhName: 'Google Search Console 与 Bing 自动同步',
    enName: 'Search Console & Bing Telemetry Sync',
    zhDesc: '自动同步站点索引覆盖率、高曝光低点击页面与自然搜索词排名',
    enDesc: 'Sync organic search impressions, CTR diagnostics, and index coverage',
  },
  {
    code: 'D3_12_MAIL_LIVE_THREAD',
    specId: 'D3-12',
    zhName: '商户邮箱接入',
    enName: 'Connect your mailbox',
    zhDesc: '用 Gmail 或 Outlook 授权收发询盘邮件',
    enDesc: 'Send and receive inquiry email through Gmail or Outlook',
  },
  {
    code: 'D4_07_CARD_OCR',
    specId: 'D4-07',
    zhName: '名片识别',
    enName: 'Business card scan',
    zhDesc: '拍名片，核对后存为联系人',
    enDesc: 'Photograph a card, check the details, save the contact',
    href: '/customers/card-scan',
  },
  {
    code: 'E2_15_LOCAL_PSP',
    specId: 'E2-15',
    zhName: '越南本地收款',
    enName: 'Vietnam local payments',
    zhDesc: '越南境内买家的本地收款方式',
    enDesc: 'Local payment methods for buyers in Vietnam',
  },
  {
    code: 'F1_09_REGIONAL_SOCIAL',
    specId: 'F1-09',
    zhName: '自托管社媒发布',
    enName: 'Self-hosted social publishing',
    zhDesc: '接入自托管的 Postiz 发布社媒',
    enDesc: 'Publish through a self-hosted Postiz',
  },
  {
    code: 'F4_08_AVATAR_VIDEO',
    specId: 'F4-08',
    zhName: 'AI 配音（带 AI 标识）',
    enName: 'AI narration with an AI label',
    zhDesc: '为产品视频生成多语配音并标明由 AI 生成',
    enDesc: 'Multilingual product narration, labelled as AI-generated',
  },
  {
    code: 'I5_11_WHISTLEBLOWER_PORTAL',
    specId: 'I5-11',
    zhName: 'SOC 2 / ISO 27001 认证',
    enName: 'SOC 2 / ISO 27001',
    zhDesc: '第三方审计认证，尚未开始',
    enDesc: 'Third-party audit certification, not started',
  },
]

export interface OutsideConnectorCatalogItem {
  readonly code: string
  readonly connected: boolean
  readonly href?: string
  readonly countKind?: 'open_api_keys' | 'webhooks'
  readonly enName: string
  readonly zhName: string
  readonly enDesc: string
  readonly zhDesc: string
}

export const OUTSIDE_CONNECTOR_CATALOG: readonly OutsideConnectorCatalogItem[] = [
  {
    code: 'G6_OPEN_API_V1',
    connected: true,
    href: '/settings/data-api',
    countKind: 'open_api_keys',
    enName: 'Read-Only Open API v1 (X-API-Key)',
    zhName: '只读开放接口 Open API v1（X-API-Key）',
    enDesc: 'Live PostgreSQL-backed read-only REST & CSV pulls across facts, products, inquiries, customers, quotes, ledger, and trade-show leads.',
    zhDesc: '已接通 PostgreSQL 真实只读密钥鉴权，支持拉取事实、产品、询盘、客户、报价、流水与展会线索 JSON/CSV。',
  },
  {
    code: 'G6_STANDARD_WEBHOOKS_HMAC',
    connected: true,
    href: '/settings/data-api',
    countKind: 'webhooks',
    enName: 'Standard Webhooks HTTPS Delivery (HMAC-SHA256)',
    zhName: 'Standard Webhooks 签名事件推送（HMAC-SHA256）',
    enDesc: 'Live DNS-SSRF-guarded HTTPS POST delivery signed with X-Webhook-Timestamp + X-Webhook-Signature on inquiry, quote, publish, and payment events.',
    zhDesc: '已接通防 SSRF 签发投递（X-Webhook-Timestamp + X-Webhook-Signature），实时推送新询盘、报价、发布与收款事件。',
  },
  {
    code: 'I8_HUBSPOT_OAUTH',
    connected: false,
    enName: 'HubSpot CRM Native OAuth Connector',
    zhName: 'HubSpot CRM 原生 OAuth 双向连接器',
    enDesc: 'Native HubSpot OAuth two-way sync is not connected. Bridge events via Trigger.dev (Apache-2.0) or self-hosted n8n using Standard Webhooks.',
    zhDesc: '平台内置 HubSpot OAuth 双向同步尚未接入；建议使用 Trigger.dev（Apache-2.0）或自托管 n8n 订阅本工作区签名 Webhook 对接。',
  },
  {
    code: 'I8_SALESFORCE_OAUTH',
    connected: false,
    enName: 'Salesforce CRM Native OAuth Connector',
    zhName: 'Salesforce CRM 原生 OAuth 双向连接器',
    enDesc: 'Native Salesforce OAuth sync is not connected. Route signed webhook events and Open API v1 reads through Trigger.dev (Apache-2.0) or n8n.',
    zhDesc: '平台内置 Salesforce OAuth 同步尚未接入；建议通过 Trigger.dev（Apache-2.0）或 n8n 消费签名 Webhook 与只读 Open API v1。',
  },
  {
    code: 'I8_ERP_TWO_WAY',
    connected: false,
    enName: 'SAP / NetSuite / Odoo Two-Way ERP Sync',
    zhName: 'SAP / NetSuite / Odoo ERP 原生双向同步',
    enDesc:
      'Direct bi-directional ERP adapter is not connected. Run governed Trigger.dev (Apache-2.0) jobs or n8n workflows against Open API v1 & CSV exports.',
    zhDesc: '内置 ERP 双向适配器尚未接入；建议使用受治理开源方案 Trigger.dev（Apache-2.0）或 n8n 调用只读 Open API v1 与签名 Webhook。',
  },
  {
    code: 'I8_MANAGED_IPAAS',
    connected: false,
    enName: 'Managed Zapier / Make App Directory Listing',
    zhName: 'Zapier / Make 官方应用市场托管连接器',
    enDesc: 'Public Zapier / Make marketplace OAuth app is not connected. Point any HTTPS webhook trigger in n8n or Trigger.dev to your workspace endpoints.',
    zhDesc: 'Zapier / Make 市场托管 OAuth 应用尚未接入；可将工作区签名 HTTPS Webhook 直接投递至 n8n 或 Trigger.dev 的 Webhook 触发器。',
  },
]

export type CommissionPolicyReadState = 'verified' | 'missing_row' | 'query_failed'
export type TenantDomainReadState = 'verified' | 'query_failed'

export interface R4PartnerRecord {
  readonly id: string
  readonly agencyName: string
  readonly agencyContactEmail: string
  readonly accessScope: string
  readonly whiteLabelDomain: string | null
  readonly revenueShareBps: number
  readonly status: string
}

export interface R4BrandRecord {
  readonly id: string
  readonly brandCode: string
  readonly brandName: string
  readonly tone: string
  readonly isPrimary: boolean
}

export interface R4PartnersAndExtensionsSnapshot {
  readonly partners: readonly R4PartnerRecord[]
  readonly partnersReadState: TenantDomainReadState
  /** Agency grants are member management: only roles with member.manage may see or change them */
  readonly canManagePartners: boolean
  readonly brands: readonly R4BrandRecord[]
  readonly brandsReadState: TenantDomainReadState
  readonly enabledMap: Readonly<Record<string, boolean>>
  readonly extensionsReadState: TenantDomainReadState
  readonly commissionPolicyState: CommissionPolicyReadState
  readonly commissionPolicyReadable: boolean
  readonly commissionEnabled: boolean | null
  readonly commissionRateBps: number | null
  readonly commissionCollectionMode: string
  readonly commissionAdvanceNoticeDays: number | null
  readonly activeOpenApiKeysCount: number | null
  readonly activeWebhooksCount: number | null
}

/**
 * 故障隔离聚合读取（Dot5 #1834）：
 * - 平台佣金策略（platform_commission_config）与租户代理商、多品牌、扩展能力分别在独立只读事务中读取；
 * - 佣金策略缺行或查询异常绝不清空已存代理商、多品牌或已启用扩展，严格区分 verified / missing_row / query_failed 三态；
 * - 扩展表自身读取异常时标记 extensionsReadState = 'query_failed'，页面禁止以默认假状态（未启用）开放修改按钮。
 */
export async function loadR4PartnersAndExtensions(session: AdminSession): Promise<R4PartnersAndExtensionsSnapshot> {
  let db: Awaited<ReturnType<typeof getDb>>
  try {
    db = await getDb()
  } catch {
    return {
      partners: [],
      partnersReadState: 'query_failed',
      canManagePartners: false,
      brands: [],
      brandsReadState: 'query_failed',
      enabledMap: {},
      extensionsReadState: 'query_failed',
      commissionPolicyState: 'query_failed',
      commissionPolicyReadable: false,
      commissionEnabled: null,
      commissionRateBps: null,
      commissionCollectionMode: 'UNKNOWN',
      commissionAdvanceNoticeDays: null,
      activeOpenApiKeysCount: null,
      activeWebhooksCount: null,
    }
  }

  const ctx = { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' as const, readOnly: true }

  let partners: R4PartnerRecord[] = []
  let partnersReadState: TenantDomainReadState = 'verified'
  let canManagePartners = false
  try {
    const can = await db.asTenant(ctx, (tx) => tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'member.manage') AS ok`, [session.tenantId]))
    canManagePartners = Boolean(can.rows[0]?.ok)
    const res = await db.asTenant(ctx, (tx) =>
      tx.query<Record<string, unknown>>(
        "SELECT id, agency_name, agency_contact_email, access_scope, white_label_domain, revenue_share_bps, status FROM partner_agency_link WHERE tenant_id = $1::uuid AND app_member_can($1::uuid, 'member.manage') ORDER BY created_at DESC",
        [session.tenantId],
      ),
    )
    partners = res.rows.map((r) => ({
      id: String(r.id),
      agencyName: String(r.agency_name),
      agencyContactEmail: String(r.agency_contact_email),
      accessScope: String(r.access_scope),
      whiteLabelDomain: typeof r.white_label_domain === 'string' ? r.white_label_domain : null,
      revenueShareBps: Number(r.revenue_share_bps ?? 1500),
      status: String(r.status),
    }))
  } catch {
    partnersReadState = 'query_failed'
  }

  let brands: R4BrandRecord[] = []
  let brandsReadState: TenantDomainReadState = 'verified'
  try {
    const res = await db.asTenant(ctx, (tx) =>
      tx.query<Record<string, unknown>>(
        'SELECT id, brand_code, brand_name, tone, is_primary FROM tenant_brand_profile WHERE tenant_id = $1::uuid ORDER BY created_at DESC',
        [session.tenantId],
      ),
    )
    brands = res.rows.map((r) => ({
      id: String(r.id),
      brandCode: String(r.brand_code),
      brandName: String(r.brand_name),
      tone: String(r.tone),
      isPrimary: Boolean(r.is_primary),
    }))
  } catch {
    brandsReadState = 'query_failed'
  }

  let enabledMap: Record<string, boolean> = {}
  let extensionsReadState: TenantDomainReadState = 'verified'
  try {
    const res = await db.asTenant(ctx, (tx) =>
      tx.query<{ capability_code: string; enabled: boolean }>('SELECT capability_code, enabled FROM tenant_extension_capability WHERE tenant_id = $1::uuid', [
        session.tenantId,
      ]),
    )
    enabledMap = Object.fromEntries(res.rows.map((r) => [r.capability_code, Boolean(r.enabled)]))
  } catch {
    extensionsReadState = 'query_failed'
  }

  let commissionPolicyState: CommissionPolicyReadState = 'missing_row'
  let commissionEnabled: boolean | null = null
  let commissionRateBps: number | null = null
  let commissionCollectionMode = 'UNKNOWN'
  let commissionAdvanceNoticeDays: number | null = null
  try {
    const res = await db.asTenant(ctx, (tx) =>
      tx.query<{ commission_enabled: boolean; default_rate_bps: number; collection_mode: string; advance_notice_days: number }>(
        'SELECT commission_enabled, default_rate_bps, collection_mode, advance_notice_days FROM platform_commission_config LIMIT 1',
      ),
    )
    const commRow = res.rows[0]
    if (commRow) {
      commissionPolicyState = 'verified'
      commissionEnabled = Boolean(commRow.commission_enabled)
      commissionRateBps = Number(commRow.default_rate_bps)
      commissionCollectionMode = String(commRow.collection_mode)
      commissionAdvanceNoticeDays = Number(commRow.advance_notice_days)
    } else {
      commissionPolicyState = 'missing_row'
    }
  } catch {
    commissionPolicyState = 'query_failed'
  }

  let activeOpenApiKeysCount: number | null = null
  let activeWebhooksCount: number | null = null
  if (canManagePartners) {
    try {
      const countsRes = await db.asTenant(ctx, (tx) =>
        tx.query<{ open_api_keys: number; webhooks: number }>(
          `SELECT (SELECT count(*)::int FROM tenant_open_api_key WHERE tenant_id = $1::uuid AND revoked_at IS NULL) AS open_api_keys,
                  (SELECT count(*)::int FROM tenant_webhook_endpoint WHERE tenant_id = $1::uuid AND active = true) AS webhooks`,
          [session.tenantId],
        ),
      )
      const row = countsRes.rows[0]
      if (row && typeof row.open_api_keys === 'number' && typeof row.webhooks === 'number') {
        activeOpenApiKeysCount = row.open_api_keys
        activeWebhooksCount = row.webhooks
      }
    } catch {
      activeOpenApiKeysCount = null
      activeWebhooksCount = null
    }
  }

  return {
    partners,
    partnersReadState,
    canManagePartners,
    brands,
    brandsReadState,
    enabledMap,
    extensionsReadState,
    commissionPolicyState,
    commissionPolicyReadable: commissionPolicyState === 'verified',
    commissionEnabled,
    commissionRateBps,
    commissionCollectionMode,
    commissionAdvanceNoticeDays,
    activeOpenApiKeysCount,
    activeWebhooksCount,
  }
}
