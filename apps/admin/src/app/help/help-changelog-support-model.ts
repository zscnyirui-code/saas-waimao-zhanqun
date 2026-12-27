// RSC 安全纯领域模型：帮助中心指南检索、产品更新日志解析与支持工单校验/时间线/脱敏（严禁标记为客户端模块或包含硬编码色值）。
import { z } from 'zod'
import { analyzeHelpRedaction, HELP_CONTEXT_KEY_RE } from '@/components/ui/help-redaction'

export type HelpWorkbenchLocale = 'zh-CN' | 'en'

export const HELP_GUIDE_CATEGORIES = [
  'task:account_support',
  'task:edit_site',
  'task:bind_domain',
  'task:publish_site',
  'task:manage_products',
  'task:manage_inquiries',
  'task:connect_payments',
  'task:connect_social',
  'wizard:FACTS',
] as const

export type HelpGuideCategoryKey = (typeof HELP_GUIDE_CATEGORIES)[number]

export const CHANGELOG_CATEGORIES = ['all', 'feature', 'improvement', 'fix', 'security', 'release'] as const
export type ChangelogFilterCategory = (typeof CHANGELOG_CATEGORIES)[number]
export type ChangelogEntryCategory = Exclude<ChangelogFilterCategory, 'all'>

export const TICKET_CATEGORIES = ['GENERAL', 'SITE'] as const
export type SupportTicketCategory = (typeof TICKET_CATEGORIES)[number]

export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type SupportTicketPriority = (typeof TICKET_PRIORITIES)[number]

export const TICKET_STATUSES = ['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const
export type SupportTicketStatus = (typeof TICKET_STATUSES)[number]

export type HelpHttpErrorKind = 'login' | 'forbidden' | 'not_found' | 'conflict' | 'invalid_input' | 'unavailable'

export type TicketValidationErrorCode = 'category_invalid' | 'priority_invalid' | 'subject_required' | 'subject_too_long' | 'body_required' | 'body_too_long'

export interface HelpGuideEntry {
  readonly slug: string
  readonly title: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly categoryKey: string
}

export interface ChangelogFeedEntry {
  readonly slug: string
  readonly title: string
  readonly cleanTitle: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly version: string
  readonly category: ChangelogEntryCategory
}

export interface SupportTicketListEntry {
  readonly id: string
  readonly subject?: string
  readonly category?: SupportTicketCategory
  readonly priority?: SupportTicketPriority
  readonly status: SupportTicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}

export interface TicketTimelineStep {
  readonly key: 'submitted' | 'first_response' | 'waiting_customer' | 'resolved'
  readonly state: 'completed' | 'current' | 'upcoming'
  readonly timestamp: string | null
}

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const SLUG_RE = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isValidStrictIsoTimestamp(val: string): boolean {
  const m = ISO_DATETIME_RE.exec(val)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false
  const checkUtc = new Date(Date.UTC(year, month - 1, day))
  if (checkUtc.getUTCFullYear() !== year || checkUtc.getUTCMonth() + 1 !== month || checkUtc.getUTCDate() !== day) {
    return false
  }
  return !Number.isNaN(Date.parse(val))
}

const strictIsoDateTimeSchema = z.string().refine(isValidStrictIsoTimestamp, {
  message: 'invalid_calendar_datetime',
})

const nullableIsoDateTimeSchema = strictIsoDateTimeSchema.nullable()

const rawArticleRowSchema = z.strictObject({
  slug: z.string().min(1).max(160).regex(SLUG_RE),
  title: z
    .string()
    .min(1)
    .max(400)
    .refine((v) => v.trim().length > 0),
  bodyMd: z.string(),
  publishedAt: strictIsoDateTimeSchema,
})

const rawGuidesResponseSchema = z.strictObject({
  locale: z.enum(['zh-CN', 'en']),
  items: z.array(rawArticleRowSchema).max(100),
})

const rawChangelogResponseSchema = z.strictObject({
  locale: z.enum(['zh-CN', 'en']),
  items: z
    .array(rawArticleRowSchema)
    .max(50)
    .refine((items) => new Set(items.map((item) => item.slug)).size === items.length),
})

const rawTicketReceiptSchema = z.strictObject({
  id: z.string().regex(UUID_EXACT_RE),
  status: z.enum(TICKET_STATUSES),
})

const rawTicketProgressSchema = z.strictObject({
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoDateTimeSchema,
  firstRespondedAt: nullableIsoDateTimeSchema,
})

const rawTicketListItemSchema = z.object({
  id: z.string().regex(UUID_EXACT_RE),
  subject: z.string().min(1).max(200).optional(),
  category: z.enum(TICKET_CATEGORIES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoDateTimeSchema.optional(),
  firstRespondedAt: nullableIsoDateTimeSchema.optional(),
})

const rawTicketListResponseSchema = z.object({
  items: z.array(rawTicketListItemSchema).max(100),
})

export function isValidHelpContextKey(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 128 && HELP_CONTEXT_KEY_RE.test(trimmed)
}

const TICKET_REFERENCE_RE = /^(?:Ref\s+)?TKT-(?:\d{1,4}-)?([0-9a-f]{6,12})$/i

export function isValidTicketUuid(value: string): boolean {
  return UUID_EXACT_RE.test(value.trim())
}

export function isValidTicketLookupInput(value: string): boolean {
  const trimmed = value.trim()
  return UUID_EXACT_RE.test(trimmed) || TICKET_REFERENCE_RE.test(trimmed)
}

export function extractTicketReferenceSuffix(value: string): string | null {
  const trimmed = value.trim()
  if (UUID_EXACT_RE.test(trimmed)) {
    return trimmed.replace(/-/g, '').slice(-6).toUpperCase()
  }
  const match = TICKET_REFERENCE_RE.exec(trimmed)
  return match?.[1] ? match[1].toUpperCase() : null
}

const BUILTIN_HELP_GUIDES: Readonly<
  Record<
    HelpGuideCategoryKey,
    ReadonlyArray<{
      readonly slug: string
      readonly publishedAt: string
      readonly zhTitle: string
      readonly zhBody: string
      readonly enTitle: string
      readonly enBody: string
    }>
  >
> = {
  'task:account_support': [
    {
      slug: 'workspace-roles-and-two-factor-security',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '成员角色权限与双因素安全核验指引',
      zhBody:
        '1. 进入设置中心检查成员角色分配（所有者、管理员、编辑、业务、财务与只读成员）。\n2. 涉及询盘导出、域名切换与敏感账单操作时，请先在账号安全页启用双因素验证。\n3. 如遇权限受限提示，请联系工作区所有者调整对应角色授权。',
      enTitle: 'Workspace Member Roles and Two-Factor Verification Guide',
      enBody:
        '1. Open Settings to review member role assignments across owner, admin, editor, sales, finance, and viewer roles.\n2. Enable two-factor verification before running inquiry exports, custom domain switches, or billing updates.\n3. Contact a workspace owner whenever an action requires elevated write access.',
    },
    {
      slug: 'submit-and-track-own-support-tickets',
      publishedAt: '2026-11-14T08:00:00Z',
      zhTitle: '提交支持工单与按参考编号查询处理进度',
      zhBody:
        '1. 在下方支持工单表单选择问题分类与优先级，开启敏感信息自动脱敏后提交。\n2. 提交成功后系统会生成简短工单参考号（如 TKT-01-XXXXXX），可随时输入该编号刷新进度。\n3. 支持团队回复后，你也可前往工单中心查看完整对话并补充说明。',
      enTitle: 'Submitting Support Tickets and Checking Progress by Reference Number',
      enBody:
        '1. Pick a category and priority in the support form below, keep automatic sensitive-data redaction enabled, and submit.\n2. Use the displayed short ticket reference (such as TKT-01-XXXXXX) in the lookup box at any time to refresh response milestones.\n3. Open Tickets Center whenever you need to read full replies or close a resolved request.',
    },
  ],
  'task:edit_site': [
    {
      slug: 'arrange-homepage-and-product-sections',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '在可视化站点编辑器中编排首页与产品展示区块',
      zhBody:
        '1. 打开站点编辑器选择目标语言与页面，按需调整主视觉、优势亮点与主推产品区块顺序。\n2. 所有公开参数只引用已确认的事实台账条目，避免手工粘贴未核实承诺。\n3. 保存草稿后可在预览窗口检查桌面端与移动端排版。',
      enTitle: 'Arranging Homepage and Product Showcase Blocks in Site Editor',
      enBody:
        '1. Open Site Editor, select the target page and locale, and order your hero banner, factory highlights, and featured product blocks.\n2. Bind public specifications directly from confirmed fact ledger records rather than unverified text.\n3. Save your draft and inspect both desktop and mobile layouts before publishing.',
    },
  ],
  'task:bind_domain': [
    {
      slug: 'connect-custom-domain-dns-and-tls',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '绑定企业自定义域名与配置 DNS 解析记录',
      zhBody:
        '1. 在站点域名设置页输入企业自有域名，获取平台分配的 CNAME 与 TXT 验证记录。\n2. 前往域名注册商控制台添加解析记录，通常在 5 至 30 分钟内完成全球生效。\n3. 解析核验通过后平台会自动签发 HTTPS 证书并接管买家站点访问。',
      enTitle: 'Connecting a Custom Domain and Verifying DNS Records',
      enBody:
        '1. Enter your company domain under Site Domain settings to obtain the required CNAME and TXT verification records.\n2. Add those records at your DNS provider and allow 5 to 30 minutes for propagation.\n3. Once verified, TLS certificates are provisioned automatically for your live storefront.',
    },
  ],
  'task:publish_site': [
    {
      slug: 'preflight-qa-and-static-site-release',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '站点上线前质检门禁与一键静态发布流程',
      zhBody:
        '1. 在站点发布台运行上线前质检，核查是否存在未确认高风险参数、缺失主图或空白多语文案。\n2. 根据质检清单逐项修复阻断项后，点击编译并发布新版本。\n3. 如需回退线上内容，可在发布历史中选择任一稳定快照恢复。',
      enTitle: 'Pre-Release QA Checks and Storefront Publishing Workflow',
      enBody:
        '1. Run pre-release QA in Release Console to detect unconfirmed high-risk claims, missing primary photos, or incomplete locale copy.\n2. Resolve any blocking checks and trigger a clean storefront release.\n3. Previous release snapshots remain available in Release Console if you ever need to roll back.',
    },
  ],
  'task:manage_products': [
    {
      slug: 'maintain-product-specs-packaging-and-copy',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '维护产品目录、外箱毛重起订量与多语种详情',
      zhBody:
        '1. 在产品目录或新建 SKU 页填写产品型号、最小起订量、外箱尺寸与整箱毛重。\n2. 上传经安全扫描的实拍主图，并补充英文买家站展示标题与应用场景说明。\n3. 将产品切换为正式上架前，请先在资料与事实台账确认关联技术参数。',
      enTitle: 'Maintaining Product Catalog Specs, Carton Packaging, and Storefront Copy',
      enBody:
        '1. Record SKU codes, minimum order quantity, carton size, and gross weight in Products Catalog or the New SKU workbench.\n2. Attach scanned product photos and complete localized English buyer titles and descriptions.\n3. Confirm technical specifications in Facts Ledger before switching a draft product to active listing.',
    },
  ],
  'task:manage_inquiries': [
    {
      slug: 'claim-inquiries-and-prepare-verified-quotes',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '认领买家询盘、核对商业条款与生成关联报价单',
      zhBody:
        '1. 打开询盘收件箱直接查看最新买家进件，点击认领接单将状态流转为跟进中。\n2. 在回复工作台核清交期、单价与认证条款后，方可批准排入外发队列。\n3. 需要正式报价时，可从询盘详情一键带上下文跳转至报价工作台建单。',
      enTitle: 'Claiming Buyer Inquiries and Preparing Verified Quotes',
      enBody:
        '1. Open Inquiry Inbox to review incoming buyer requests immediately and claim unassigned leads into active follow-up.\n2. Verify unit pricing, lead time, and certification commitments in the reply studio before queuing outbound mail.\n3. Hand off qualified inquiries directly to Quote Workbench with buyer context preserved.',
    },
  ],
  'task:connect_payments': [
    {
      slug: 'configure-payment-collection-and-invoice-links',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '配置收款通道与针对已确认报价发起收款请求',
      zhBody:
        '1. 在收款与财务设置中核对企业收款账户状态与支持币种。\n2. 仅针对已发送且金额核对无误的报价单创建收款请求链接。\n3. 每笔收款状态变更均会同步记录在财务审计日志中以便对账。',
      enTitle: 'Configuring Payment Channels and Creating Quote Payment Requests',
      enBody:
        '1. Verify your workspace settlement account status and supported currencies in Payment Settings.\n2. Create buyer payment links only from verified quotes with confirmed totals and currency.\n3. Track payment status updates and reconciliation records in the billing audit trail.',
    },
  ],
  'task:connect_social': [
    {
      slug: 'bind-social-accounts-and-schedule-posts',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '连接海外社媒主页与编排合规产品推广帖',
      zhBody:
        '1. 在社媒渠道授权页绑定企业官方主页，并定期检查访问令牌有效期。\n2. 推广文案引用产品库已确认卖点与实拍素材，避免夸大或未经核实的认证表述。\n3. 授权到期或受限时系统会暂停自动排期并提示重新授权。',
      enTitle: 'Connecting Social Accounts and Scheduling Verified Product Posts',
      enBody:
        '1. Authorize your official company pages under Social Channels and monitor token expiration dates.\n2. Build social posts from confirmed catalog highlights and approved media assets.\n3. Scheduled posts pause safely whenever a channel token expires until re-authorized.',
    },
  ],
  'wizard:FACTS': [
    {
      slug: 'verify-extracted-facts-and-high-risk-certificates',
      publishedAt: '2026-11-15T08:00:00Z',
      zhTitle: '核验文档抽取事实与高风险原产地认证单证',
      zhBody:
        '1. 上传检测报告或规格书后，前往事实台账与冲突裁决页逐条核对候选参数。\n2. 原产地声明与法规认证属于高风险项，确认前必须绑定有效证书或报关单证编号。\n3. 暂时缺少原件的条目可点击稍后核实保留在待核实队列，不会误写入线上台账。',
      enTitle: 'Verifying Extracted Facts and High-Risk Origin or Certificate Claims',
      enBody:
        '1. After uploading test reports or datasheets, review candidate claims in Facts Ledger and Conflict Adjudication.\n2. Country-of-origin and regulatory certification claims require a valid certificate or customs document number before confirmation.\n3. Use Verify Later to hold items awaiting paperwork in your deferred queue without altering active public records.',
    },
  ],
}

export function getBuiltinHelpGuides(locale: HelpWorkbenchLocale, categoryKey: HelpGuideCategoryKey): readonly HelpGuideEntry[] {
  const templates = BUILTIN_HELP_GUIDES[categoryKey] ?? []
  return templates.map((tpl) => ({
    slug: tpl.slug,
    title: locale === 'en' ? tpl.enTitle : tpl.zhTitle,
    bodyMd: locale === 'en' ? tpl.enBody : tpl.zhBody,
    publishedAt: tpl.publishedAt,
    categoryKey,
  }))
}

export function classifyHelpHttpError(status: number): HelpHttpErrorKind {
  if (status === 401) return 'login'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'invalid_input'
  return 'unavailable'
}

/** 彻底剥离可见文案中可能夹带的原始 36 位内部 UUID，防止向用户界面泄露内部标识符。 */
export function stripInternalUuids(text: string, replacement = '[REF]'): string {
  if (!text) return ''
  return text.replace(UUID_GLOBAL_RE, replacement)
}

/** 将工单内部 UUID 转换为简短可读的参考编码（绝不包含原始 36 位 UUID）。 */
export function formatTicketReferenceCode(ticketId: string, ordinal?: number): string {
  const compact = ticketId.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  const suffix = compact.length >= 6 ? compact.slice(-6) : compact.padStart(6, '0')
  if (typeof ordinal === 'number' && Number.isInteger(ordinal) && ordinal > 0) {
    return `TKT-${String(ordinal).padStart(2, '0')}-${suffix}`
  }
  return `TKT-${suffix}`
}

/** 以固定 UTC 格式渲染经校验的 ISO 时间戳，避免不同时区环境跳变。 */
export function formatUtcDateTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return ''
  return `${parsed.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function parseHelpGuidesResponse(
  raw: unknown,
  expectedLocale?: HelpWorkbenchLocale,
  categoryKey: string = 'task:account_support',
): { readonly ok: true; readonly items: readonly HelpGuideEntry[] } | { readonly ok: false } {
  const parsed = rawGuidesResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  if (expectedLocale && parsed.data.locale !== expectedLocale) return { ok: false }

  const items: HelpGuideEntry[] = parsed.data.items.map((row) => ({
    slug: row.slug,
    title: stripInternalUuids(row.title),
    bodyMd: stripInternalUuids(row.bodyMd),
    publishedAt: row.publishedAt,
    categoryKey,
  }))
  return { ok: true, items }
}

export function filterHelpGuides(items: readonly HelpGuideEntry[], filter: { readonly query: string; readonly category?: string }): readonly HelpGuideEntry[] {
  const category = (filter.category ?? '').trim()
  const tokens = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  return items.filter((item) => {
    if (category && category !== 'ALL' && item.categoryKey !== category) {
      return false
    }
    if (tokens.length === 0) return true
    const haystack = `${item.title}\n${item.bodyMd}\n${item.slug}`.toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

const TITLE_TAG_RE = /^\s*\[([^\]]+)\]\s*/
const SEMVER_IN_TEXT_RE = /\bv?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?\b/i
const SLUG_VER_RE = /\bv-(\d+)-(\d+)(?:-(\d+))?\b/i

export function deriveChangelogMeta(input: { readonly slug: string; readonly title: string; readonly bodyMd: string; readonly publishedAt: string }): {
  readonly version: string
  readonly category: ChangelogEntryCategory
  readonly cleanTitle: string
} {
  const sanitizedTitle = stripInternalUuids(input.title).trim()
  const tagMatch = TITLE_TAG_RE.exec(sanitizedTitle)
  const rawTag = (tagMatch?.[1] ?? '').trim().toLowerCase()
  const slugLower = input.slug.toLowerCase()

  let category: ChangelogEntryCategory = 'release'
  if (rawTag.includes('sec') || rawTag.includes('安全') || slugLower.startsWith('sec-') || slugLower.startsWith('security-')) {
    category = 'security'
  } else if (
    rawTag.includes('fix') ||
    rawTag.includes('bug') ||
    rawTag.includes('hotfix') ||
    rawTag.includes('修复') ||
    slugLower.startsWith('fix-') ||
    slugLower.startsWith('hotfix-')
  ) {
    category = 'fix'
  } else if (rawTag.includes('feat') || rawTag.includes('new') || rawTag.includes('新增') || slugLower.startsWith('feat-')) {
    category = 'feature'
  } else if (
    rawTag.includes('improv') ||
    rawTag.includes('perf') ||
    rawTag.includes('enhance') ||
    rawTag.includes('优化') ||
    slugLower.startsWith('improv-') ||
    slugLower.startsWith('perf-')
  ) {
    category = 'improvement'
  }

  const withoutTag = tagMatch ? sanitizedTitle.slice(tagMatch[0].length).trim() : sanitizedTitle
  const titleVerMatch = SEMVER_IN_TEXT_RE.exec(withoutTag)
  const slugVerMatch = SLUG_VER_RE.exec(input.slug)

  let version = ''
  if (titleVerMatch?.[0]) {
    const rawVer = titleVerMatch[0]
    version = rawVer.toLowerCase().startsWith('v') ? `v${rawVer.slice(1)}` : `v${rawVer}`
  } else if (slugVerMatch) {
    const patch = slugVerMatch[3] ? `.${slugVerMatch[3]}` : '.0'
    version = `v${slugVerMatch[1]}.${slugVerMatch[2]}${patch}`
  } else {
    const datePrefix = input.publishedAt.slice(0, 10).replace(/-/g, '.')
    version = `v${datePrefix}`
  }

  const strippedVerTitle = withoutTag.replace(/^\s*v?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?\s*[-:：·]?\s*/i, '').trim()
  const cleanTitle = strippedVerTitle || withoutTag || sanitizedTitle

  return { version, category, cleanTitle }
}

export function parseChangelogResponse(
  raw: unknown,
  expectedLocale?: HelpWorkbenchLocale,
): { readonly ok: true; readonly items: readonly ChangelogFeedEntry[] } | { readonly ok: false } {
  const parsed = rawChangelogResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  if (expectedLocale && parsed.data.locale !== expectedLocale) return { ok: false }

  const items: ChangelogFeedEntry[] = parsed.data.items.map((row) => {
    const cleanBody = stripInternalUuids(row.bodyMd)
    const cleanRawTitle = stripInternalUuids(row.title)
    const meta = deriveChangelogMeta({
      slug: row.slug,
      title: cleanRawTitle,
      bodyMd: cleanBody,
      publishedAt: row.publishedAt,
    })
    return {
      slug: row.slug,
      title: cleanRawTitle,
      cleanTitle: meta.cleanTitle,
      bodyMd: cleanBody,
      publishedAt: row.publishedAt,
      version: meta.version,
      category: meta.category,
    }
  })

  return { ok: true, items }
}

export function filterChangelogEntries(items: readonly ChangelogFeedEntry[], category: string): readonly ChangelogFeedEntry[] {
  if (!category || category === 'all') return items
  return items.filter((item) => item.category === category)
}

export function validateSupportTicketDraft(input: { readonly category: string; readonly priority: string; readonly subject: string; readonly body: string }): {
  readonly valid: boolean
  readonly errors: Partial<Record<'category' | 'priority' | 'subject' | 'body', TicketValidationErrorCode>>
} {
  const errors: Partial<Record<'category' | 'priority' | 'subject' | 'body', TicketValidationErrorCode>> = {}

  if (!TICKET_CATEGORIES.includes(input.category as SupportTicketCategory)) {
    errors.category = 'category_invalid'
  }
  if (!TICKET_PRIORITIES.includes(input.priority as SupportTicketPriority)) {
    errors.priority = 'priority_invalid'
  }

  const trimmedSubject = input.subject.trim()
  if (trimmedSubject.length === 0) {
    errors.subject = 'subject_required'
  } else if (trimmedSubject.length > 200) {
    errors.subject = 'subject_too_long'
  }

  const trimmedBody = input.body.trim()
  if (trimmedBody.length === 0) {
    errors.body = 'body_required'
  } else if (trimmedBody.length > 8000) {
    errors.body = 'body_too_long'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

/** 构造严格符合 POST /api/support/tickets z.strictObject 的五键载荷，并在开启脱敏时自动打码敏感片段。 */
export function buildSupportTicketCreatePayload(input: {
  readonly category: SupportTicketCategory
  readonly priority: SupportTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
  readonly redactSensitive?: boolean
}): {
  readonly category: SupportTicketCategory
  readonly priority: SupportTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
} {
  const shouldRedact = input.redactSensitive !== false
  const trimmedSubject = input.subject.trim()
  const trimmedBody = input.body.trim()
  const finalSubject = shouldRedact ? analyzeHelpRedaction(trimmedSubject).redactedText : trimmedSubject
  const finalBody = shouldRedact ? analyzeHelpRedaction(trimmedBody).redactedText : trimmedBody

  return {
    category: input.category,
    priority: input.priority,
    subject: finalSubject,
    body: finalBody,
    idempotencyKey: input.idempotencyKey.trim(),
  }
}

export function parseSupportTicketReceipt(
  raw: unknown,
): { readonly ok: true; readonly id: string; readonly status: SupportTicketStatus } | { readonly ok: false } {
  const parsed = rawTicketReceiptSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return { ok: true, id: parsed.data.id, status: parsed.data.status }
}

export function parseSupportTicketListResponse(
  raw: unknown,
): { readonly ok: true; readonly items: readonly SupportTicketListEntry[] } | { readonly ok: false } {
  const parsed = rawTicketListResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  const items: SupportTicketListEntry[] = parsed.data.items.map((item) => ({
    id: item.id,
    subject: item.subject ? stripInternalUuids(item.subject) : undefined,
    category: item.category,
    priority: item.priority,
    status: item.status,
    firstResponseDueAt: item.firstResponseDueAt ?? null,
    firstRespondedAt: item.firstRespondedAt ?? null,
  }))
  return { ok: true, items }
}

export function parseSupportTicketProgressResponse(raw: unknown):
  | {
      readonly ok: true
      readonly status: SupportTicketStatus
      readonly firstResponseDueAt: string | null
      readonly firstRespondedAt: string | null
    }
  | { readonly ok: false } {
  const parsed = rawTicketProgressSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return {
    ok: true,
    status: parsed.data.status,
    firstResponseDueAt: parsed.data.firstResponseDueAt,
    firstRespondedAt: parsed.data.firstRespondedAt,
  }
}

/** 将工单状态与 SLA 时间戳映射为 4 阶段处理时间线，绝不伪造未发生的响应时间。 */
export function buildTicketTimelineSteps(ticket: {
  readonly status: SupportTicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}): readonly TicketTimelineStep[] {
  const { status, firstResponseDueAt, firstRespondedAt } = ticket
  const hasResponded = Boolean(firstRespondedAt) || status === 'WAITING_CUSTOMER' || status === 'RESOLVED' || status === 'CLOSED'

  if (status === 'RESOLVED' || status === 'CLOSED') {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt ?? firstResponseDueAt },
      { key: 'waiting_customer', state: 'completed', timestamp: null },
      { key: 'resolved', state: 'completed', timestamp: null },
    ]
  }

  if (status === 'WAITING_CUSTOMER') {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt ?? firstResponseDueAt },
      { key: 'waiting_customer', state: 'current', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  if (hasResponded) {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt },
      { key: 'waiting_customer', state: 'current', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  if (firstResponseDueAt) {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'current', timestamp: firstResponseDueAt },
      { key: 'waiting_customer', state: 'upcoming', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  return [
    { key: 'submitted', state: 'current', timestamp: null },
    { key: 'first_response', state: 'upcoming', timestamp: null },
    { key: 'waiting_customer', state: 'upcoming', timestamp: null },
    { key: 'resolved', state: 'upcoming', timestamp: null },
  ]
}
