import { getDb } from './db'
import type { AdminSession } from './session'

export const EXTENSION_CATALOG: readonly {
  readonly code: string
  readonly specId: string
  readonly zhName: string
  readonly enName: string
  readonly zhDesc: string
  readonly enDesc: string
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
    zhName: '单租户多品牌独立语调矩阵',
    enName: 'Multi-Brand Profiles & Tones',
    zhDesc: '同一工厂维护多个出口子品牌标志、语调与独立产品线站点',
    enDesc: 'Manage multiple export sub-brands, logos, and brand tones',
  },
  {
    code: 'C4_10_VOICE_EDIT',
    specId: 'C4-10',
    zhName: '建站编辑器语音口述改稿',
    enName: 'Voice-to-Edit Page Assistant',
    zhDesc: '支持语音口述修改意见转文字指令并交由 AI 预览改稿',
    enDesc: 'Dictate page edits by voice into structured AI edit instructions',
  },
  {
    code: 'C5_07_MT_PREFILL',
    specId: 'C5-07',
    zhName: '小语种机器翻译预填与术语锁',
    enName: 'Neural MT Prefill + Glossary Guard',
    zhDesc: '先走专有术语表机器预译，再由模型润色以降低多语种 token 成本',
    enDesc: 'Pre-translate with locked glossary terms before LLM refinement',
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
    zhName: '邮件往来与实时聊天同屏合并',
    enName: 'Unified Email & Live Chat Timeline',
    zhDesc: '同一买家邮箱的邮件回复与网站在线会话合并至同一时间轴',
    enDesc: 'Merge buyer email threads and live storefront chat into one view',
  },
  {
    code: 'D4_07_CARD_OCR',
    specId: 'D4-07',
    zhName: '展会纸质名片拍照 OCR 自动建档',
    enName: 'Trade Show Business Card OCR Intake',
    zhDesc: '拍照识别海外买家纸质名片字段并自动去重归入客户名录与询盘池',
    enDesc: 'Extract buyer contact fields from scanned business cards into CRM',
  },
  {
    code: 'E2_15_LOCAL_PSP',
    specId: 'E2-15',
    zhName: '东南亚与拉美本地直连收款方式',
    enName: 'Regional Local Payment Methods (PIX / PromptPay / FPX)',
    zhDesc: '通过商户自有持牌支付机构扩展新兴市场本地币直连收款选项',
    enDesc: 'Enable regional buyer payment methods via your direct PSP account',
  },
  {
    code: 'F1_09_REGIONAL_SOCIAL',
    specId: 'F1-09',
    zhName: '区域社媒与行业社区连接器',
    enName: 'Regional Social Connectors (Pinterest / Threads / VK)',
    zhDesc: '在七道发布安全闸门下扩展更多海外区域垂直社媒渠道',
    enDesc: 'Extend seven-gate social publishing to regional platforms',
  },
  {
    code: 'F4_08_AVATAR_VIDEO',
    specId: 'F4-08',
    zhName: '产品展示数字人口播视频生成（强制 AI 标识）',
    enName: 'AI Presenter Product Video (Mandatory Provenance Label)',
    zhDesc: '基于已确认产品参数脚本合成多语产品讲解视频并强制写入 AI 生成标识',
    enDesc: 'Generate multilingual product explainer clips with mandatory AI disclosure',
  },
  {
    code: 'I5_11_WHISTLEBLOWER_PORTAL',
    specId: 'I5-11',
    zhName: '供应链合规与匿名吹哨人举报入口',
    enName: 'Supply-Chain Compliance & Whistleblower Intake',
    zhDesc: '满足欧洲大客户 ESG 尽调要求的独立合规申诉与匿名反馈通道',
    enDesc: 'EU supply-chain due-diligence compliant reporting channel',
  },
]

export async function loadR4PartnersAndExtensions(session: AdminSession) {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const partners = await tx.query<Record<string, unknown>>(
        'SELECT id, agency_name, agency_contact_email, access_scope, white_label_domain, revenue_share_bps, status FROM partner_agency_link WHERE tenant_id = $1::uuid ORDER BY created_at DESC',
        [session.tenantId],
      )
      const brands = await tx.query<Record<string, unknown>>(
        'SELECT id, brand_code, brand_name, tone, is_primary FROM tenant_brand_profile WHERE tenant_id = $1::uuid ORDER BY created_at DESC',
        [session.tenantId],
      )
      const exts = await tx.query<{ capability_code: string; enabled: boolean }>(
        'SELECT capability_code, enabled FROM tenant_extension_capability WHERE tenant_id = $1::uuid',
        [session.tenantId],
      )
      const comm = await tx.query<{ commission_enabled: boolean; default_rate_bps: number; collection_mode: string; advance_notice_days: number }>(
        'SELECT commission_enabled, default_rate_bps, collection_mode, advance_notice_days FROM platform_commission_config LIMIT 1',
      )
      const enabledMap = new Map(exts.rows.map((r) => [r.capability_code, Boolean(r.enabled)]))
      const commRow = comm.rows[0]
      return {
        partners: partners.rows.map((r) => ({
          id: String(r.id),
          agencyName: String(r.agency_name),
          agencyContactEmail: String(r.agency_contact_email),
          accessScope: String(r.access_scope),
          whiteLabelDomain: typeof r.white_label_domain === 'string' ? r.white_label_domain : null,
          revenueShareBps: Number(r.revenue_share_bps ?? 1500),
          status: String(r.status),
        })),
        brands: brands.rows.map((r) => ({
          id: String(r.id),
          brandCode: String(r.brand_code),
          brandName: String(r.brand_name),
          tone: String(r.tone),
          isPrimary: Boolean(r.is_primary),
        })),
        enabledMap: Object.fromEntries(enabledMap),
        commissionPolicyReadable: Boolean(commRow),
        commissionEnabled: Boolean(commRow?.commission_enabled ?? false),
        commissionRateBps: Number(commRow?.default_rate_bps ?? 0),
        commissionCollectionMode: String(commRow?.collection_mode ?? 'DISABLED'),
        commissionAdvanceNoticeDays: Number(commRow?.advance_notice_days ?? 30),
      }
    })
  } catch {
    return {
      partners: [],
      brands: [],
      enabledMap: {},
      commissionPolicyReadable: false,
      commissionEnabled: false,
      commissionRateBps: 0,
      commissionCollectionMode: 'UNKNOWN',
      commissionAdvanceNoticeDays: 30,
    }
  }
}
