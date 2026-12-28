// 商户后台全局快捷搜索与命令面板同构领域模型：
// - 五大业务分组聚合目录、跨语关键词过滤与最近访问（上限 5 条）纯函数；
// - 站内路由白名单净化（拦截协议相对路径、伪协议与未登记路径，防开放重定向）；
// - 成员角色权限裁剪（只读成员自动隐藏发布站点、创建报价等写操作命令）；
// - 36 位原始 UUID 全量脱敏与远程搜索 HTTP 响应（含 404/501 本地平滑降级与 500 故障态）归一化。

export const COMMAND_GROUPS = ['navigation', 'inquiries_customers', 'products_models', 'quotes_payments', 'settings_compliance'] as const

export const MERCHANT_ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const

export const MAX_RECENT_VISITS = 5

export const MERCHANT_SEARCH_API_PATH = '/api/merchant/search'

export const ALLOWED_INTERNAL_ROUTE_PREFIXES: readonly string[] = [
  '/',
  '/search/command-palette',
  '/inquiries',
  '/live-chat',
  '/customers',
  '/quotes',
  '/payments',
  '/site',
  '/editor',
  '/seo',
  '/products',
  '/facts',
  '/assets',
  '/marketing',
  '/automation',
  '/analytics',
  '/wallet',
  '/settings',
  '/legal-hold',
  '/help',
  '/onboarding',
  '/team',
  '/dialogs',
  '/mobile',
  '/more',
]

export type CommandPaletteLocale = 'zh-CN' | 'en'
export type CommandGroupId = (typeof COMMAND_GROUPS)[number]
export type MerchantMemberRole = (typeof MERCHANT_ROLES)[number]
export type RemoteSearchStatus = 'idle' | 'loading' | 'ready' | 'fallback_local' | 'error'

export interface CommandCatalogItem {
  readonly id: string
  readonly group: CommandGroupId
  readonly href: string
  readonly displayPath: string
  readonly title: string
  readonly subtitle: string
  readonly keywords: readonly string[]
  readonly requiresWrite: boolean
  readonly source: 'local' | 'remote'
  readonly maskedRef?: string
}

export interface SearchWorkspaceSummary {
  readonly scopeKey: string
  readonly workspaceShortRef: string
  readonly memberShortRef: string
  readonly role: MerchantMemberRole
}

export interface ResolvedSearchResponse {
  readonly status: 'ready' | 'fallback_local' | 'error'
  readonly items: readonly CommandCatalogItem[]
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const NON_ROOT_PREFIXES = ALLOWED_INTERNAL_ROUTE_PREFIXES.filter((prefix) => prefix !== '/')

function hasUnsafePathCharacters(value: string): boolean {
  if (/\s/.test(value) || value.includes('\\')) return true
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

function compactShortToken(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (cleaned.length >= 8) {
    return `${prefix}-${cleaned.slice(0, 4)}${cleaned.slice(-4)}`
  }
  if (cleaned.length > 0) {
    return `${prefix}-${cleaned}`
  }
  return `${prefix}-LOCAL`
}

export function redactRawUuids(value: string, prefix = 'REF'): string {
  if (!value) return ''
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => compactShortToken(matched, prefix))
}

export function parseMerchantRole(raw: unknown): MerchantMemberRole {
  if (typeof raw !== 'string') return 'VIEWER'
  const normalized = raw.trim().toUpperCase()
  if (normalized === 'READ_ONLY' || normalized === 'READONLY' || normalized === 'VIEWER') {
    return 'VIEWER'
  }
  if (normalized === 'OWNER' || normalized === 'ADMIN' || normalized === 'EDITOR' || normalized === 'SALES' || normalized === 'FINANCE') {
    return normalized
  }
  return 'VIEWER'
}

export function canExecuteWriteCommands(role: MerchantMemberRole): boolean {
  return role !== 'VIEWER'
}

export function buildSearchWorkspaceSummary(input: {
  rawTenantId: string
  rawUserId: string
  role?: MerchantMemberRole
  locale: CommandPaletteLocale
}): SearchWorkspaceSummary {
  const workspaceShortRef = compactShortToken(input.rawTenantId, 'WS')
  const memberShortRef = compactShortToken(input.rawUserId, 'MBR')
  const role = input.role ?? 'OWNER'
  const localeTag = input.locale === 'en' ? 'EN' : 'ZH'
  return {
    scopeKey: `${workspaceShortRef}:${memberShortRef}:${role}:${localeTag}`,
    workspaceShortRef,
    memberShortRef,
    role,
  }
}

/**
 * 严格校验并净化站内目标路由，阻断协议相对路径（//evil）、伪协议（javascript:/data:）、反斜杠绕过、目录穿越与未登记前缀。
 */
export function sanitizeInternalHref(rawHref: unknown): string | null {
  if (typeof rawHref !== 'string') return null
  const trimmed = rawHref.trim()
  if (trimmed.length === 0 || trimmed.length > 256) return null
  if (hasUnsafePathCharacters(trimmed)) return null
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    return null
  }
  if (hasUnsafePathCharacters(decoded)) return null
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return null

  const cutIndex = trimmed.search(/[?#]/)
  const pathname = cutIndex >= 0 ? trimmed.slice(0, cutIndex) : trimmed
  const decodedCutIndex = decoded.search(/[?#]/)
  const decodedPathname = decodedCutIndex >= 0 ? decoded.slice(0, decodedCutIndex) : decoded

  if (pathname.includes('//') || decodedPathname.includes('//')) return null
  if (pathname.includes(':') || decodedPathname.includes(':')) return null

  const rawSegments = pathname.split('/')
  const decodedSegments = decodedPathname.split('/')
  if (rawSegments.some((seg) => seg === '.' || seg === '..')) return null
  if (decodedSegments.some((seg) => seg === '.' || seg === '..')) return null

  const isAllowed = pathname === '/' || NON_ROOT_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  if (!isAllowed) return null

  return trimmed
}

interface CatalogSeed {
  readonly id: string
  readonly group: CommandGroupId
  readonly href: string
  readonly zhTitle: string
  readonly enTitle: string
  readonly zhSubtitle: string
  readonly enSubtitle: string
  readonly keywords: readonly string[]
  readonly requiresWrite: boolean
}

const LOCAL_CATALOG_SEEDS: readonly CatalogSeed[] = [
  {
    id: 'nav-home',
    group: 'navigation',
    href: '/',
    zhTitle: '经营概览首页',
    enTitle: 'Business Overview Home',
    zhSubtitle: '查看工作区核心待办、询盘动态与站点经营摘要',
    enSubtitle: 'View daily tasks, inquiry activity, and workspace highlights',
    keywords: ['dashboard', 'overview', '首页', '总览'],
    requiresWrite: false,
  },
  {
    id: 'nav-site-pages',
    group: 'navigation',
    href: '/site/pages',
    zhTitle: '站点页面管理',
    enTitle: 'Site Pages Management',
    zhSubtitle: '浏览多语言页面清单、路径结构与发布状态',
    enSubtitle: 'Inspect localized page structure, slugs, and publish status',
    keywords: ['site', 'pages', '页面', '网站'],
    requiresWrite: false,
  },
  {
    id: 'nav-editor',
    group: 'navigation',
    href: '/editor',
    zhTitle: '可视化页面编辑器',
    enTitle: 'Visual Page Editor',
    zhSubtitle: '进入页面区块编排、文案校对与预览工作台',
    enSubtitle: 'Open block layout composition, copy review, and live preview',
    keywords: ['editor', 'builder', '编辑器', '排版'],
    requiresWrite: false,
  },
  {
    id: 'publish-site',
    group: 'navigation',
    href: '/site/releases',
    zhTitle: '发布站点版本',
    enTitle: 'Publish Site Release',
    zhSubtitle: '执行生产站点上线发布、预检核验与历史版本回滚',
    enSubtitle: 'Run preflight checks, publish production site releases, or roll back',
    keywords: ['publish', 'release', 'deploy', '发布站点', '上线'],
    requiresWrite: true,
  },
  {
    id: 'nav-seo',
    group: 'navigation',
    href: '/seo',
    zhTitle: '搜索引擎优化配置',
    enTitle: 'Search Engine Optimization',
    zhSubtitle: '管理站点元信息、多语站点地图与重定向规则',
    enSubtitle: 'Manage page metadata, sitemaps, and redirect chains',
    keywords: ['seo', 'meta', 'sitemap', '搜索优化'],
    requiresWrite: false,
  },
  {
    id: 'nav-marketing',
    group: 'navigation',
    href: '/marketing',
    zhTitle: '社媒营销工作台',
    enTitle: 'Social Marketing Desk',
    zhSubtitle: '查看海外社媒账号授权、内容排期与帖文表现',
    enSubtitle: 'Review social channel grants, content schedules, and post metrics',
    keywords: ['marketing', 'social', '营销', '社媒'],
    requiresWrite: false,
  },
  {
    id: 'nav-live-chat',
    group: 'navigation',
    href: '/live-chat',
    zhTitle: '实时在线接待',
    enTitle: 'Live Chat Reception',
    zhSubtitle: '接待访客实时会话并转交人工业务跟进',
    enSubtitle: 'Handle visitor chat sessions and human handoffs',
    keywords: ['chat', 'reception', '在线接待', '客服'],
    requiresWrite: false,
  },
  {
    id: 'nav-automation',
    group: 'navigation',
    href: '/automation',
    zhTitle: '自动化与审批队列',
    enTitle: 'Automation & Approvals',
    zhSubtitle: '核查常设授权、自动化运行记录与人工审批项',
    enSubtitle: 'Inspect standing grants, automated runs, and pending approvals',
    keywords: ['automation', 'approval', '自动化', '审批'],
    requiresWrite: false,
  },
  {
    id: 'nav-analytics',
    group: 'navigation',
    href: '/analytics',
    zhTitle: '流量与转化分析',
    enTitle: 'Traffic & Conversion Analytics',
    zhSubtitle: '追踪海外访客来源、国家分布与询盘转化周报',
    enSubtitle: 'Monitor traffic sources, country breakdown, and inquiry conversion',
    keywords: ['analytics', 'traffic', 'report', '数据分析', '周报'],
    requiresWrite: false,
  },
  {
    id: 'inq-list',
    group: 'inquiries_customers',
    href: '/inquiries',
    zhTitle: '询盘工作台',
    enTitle: 'Inquiries Workbench',
    zhSubtitle: '集中查阅买家询盘、负责人分配与回复进度',
    enSubtitle: 'Browse buyer inquiries, owner assignments, and reply progress',
    keywords: ['inquiry', 'inquiries', 'rfq', 'lead', '询盘', '买家'],
    requiresWrite: false,
  },
  {
    id: 'inq-escalation',
    group: 'inquiries_customers',
    href: '/inquiries/escalation',
    zhTitle: '超时升级队列',
    enTitle: 'Inquiry Escalation Queue',
    zhSubtitle: '跟进即将超时或需主管介入的重点买家询盘',
    enSubtitle: 'Track overdue or escalated high-priority buyer inquiries',
    keywords: ['escalation', 'sla', 'overdue', '超时', '升级'],
    requiresWrite: false,
  },
  {
    id: 'configure-inquiry-rules',
    group: 'inquiries_customers',
    href: '/inquiries/rules',
    zhTitle: '配置询盘分配规则',
    enTitle: 'Configure Inquiry Routing Rules',
    zhSubtitle: '新增或修改按国家市场与产品线自动分单规则',
    enSubtitle: 'Create or update automated routing rules by market and product line',
    keywords: ['routing', 'assignment', 'rules', '分配规则', '分单'],
    requiresWrite: true,
  },
  {
    id: 'inq-customers',
    group: 'inquiries_customers',
    href: '/customers',
    zhTitle: '外贸客户名录',
    enTitle: 'Customer Directory',
    zhSubtitle: '检索采购商档案、跟进计划与历史沟通记录',
    enSubtitle: 'Search buyer company profiles, follow-up schedules, and history',
    keywords: ['customer', 'customers', 'crm', 'buyer', '客户', '联系人'],
    requiresWrite: false,
  },
  {
    id: 'prod-catalog',
    group: 'products_models',
    href: '/products',
    zhTitle: '产品与型号总览',
    enTitle: 'Products & Models Catalog',
    zhSubtitle: '查阅全部出口产品目录、技术参数与多语文案覆盖',
    enSubtitle: 'Browse export product catalog, technical specs, and locale coverage',
    keywords: ['product', 'products', 'sku', 'model', 'catalog', '产品', '型号'],
    requiresWrite: false,
  },
  {
    id: 'create-product',
    group: 'products_models',
    href: '/products/new-sku',
    zhTitle: '新建产品与型号',
    enTitle: 'Create Product & Model',
    zhSubtitle: '录入新产品规格型号、起订量与贸易参数草稿',
    enSubtitle: 'Add a new product specification model, MOQ, and trade attributes',
    keywords: ['new-sku', 'add-product', '新建产品', '新增型号'],
    requiresWrite: true,
  },
  {
    id: 'prod-variants',
    group: 'products_models',
    href: '/products/variants',
    zhTitle: '规格变体与媒体关联',
    enTitle: 'Specification Variants & Media',
    zhSubtitle: '核对多规格型号矩阵及对应实拍图集关联状态',
    enSubtitle: 'Review multi-variant matrices and linked product photography',
    keywords: ['variants', 'specs', '变体', '规格'],
    requiresWrite: false,
  },
  {
    id: 'prod-facts',
    group: 'products_models',
    href: '/facts',
    zhTitle: '企业事实与资质档案',
    enTitle: 'Verified Company Facts',
    zhSubtitle: '查阅工厂产能、港口贸易条款与认证证据库',
    enSubtitle: 'Inspect factory capacity, trade ports, Incoterms, and certificates',
    keywords: ['facts', 'incoterms', 'certificates', '企业事实', '资质'],
    requiresWrite: false,
  },
  {
    id: 'prod-assets',
    group: 'products_models',
    href: '/assets',
    zhTitle: '媒体素材与存储空间',
    enTitle: 'Media Assets & Storage',
    zhSubtitle: '检索产品图片视频、替代文本覆盖与存储配额',
    enSubtitle: 'Search media files, alt-text coverage, and workspace storage quota',
    keywords: ['assets', 'media', 'storage', '素材', '图片'],
    requiresWrite: false,
  },
  {
    id: 'quote-list',
    group: 'quotes_payments',
    href: '/quotes',
    zhTitle: '报价单列表',
    enTitle: 'Quotes Ledger',
    zhSubtitle: '查阅外贸报价单状态、有效期与买家确认进度',
    enSubtitle: 'View export quotes, validity dates, and buyer acceptance status',
    keywords: ['quote', 'quotes', 'quotation', '报价单', '报价列表'],
    requiresWrite: false,
  },
  {
    id: 'create-quote',
    group: 'quotes_payments',
    href: '/quotes/editor',
    zhTitle: '创建报价单',
    enTitle: 'Create Quote',
    zhSubtitle: '编制新外贸报价单、核算贸易条款单价并生成发送草稿',
    enSubtitle: 'Draft a new export quote with line items and Incoterms pricing',
    keywords: ['create-quote', 'quotes', 'new-quote', '创建报价', '新建报价单'],
    requiresWrite: true,
  },
  {
    id: 'quote-reconciliation',
    group: 'quotes_payments',
    href: '/quotes/reconciliation',
    zhTitle: '收款对账与退款核销',
    enTitle: 'Quote Payment Reconciliation',
    zhSubtitle: '核对银行水单凭证、报价实收差额与争议退款记录',
    enSubtitle: 'Verify bank slips, quote payment balances, and refund records',
    keywords: ['quotes', 'reconciliation', 'refund', '对账', '水单'],
    requiresWrite: false,
  },
  {
    id: 'quote-payments',
    group: 'quotes_payments',
    href: '/payments',
    zhTitle: '收款请求与流水',
    enTitle: 'Payment Requests & Ledger',
    zhSubtitle: '查看线上收款链接状态与到账结算明细',
    enSubtitle: 'Inspect payment request links and settlement transactions',
    keywords: ['payment', 'payments', 'settlement', '收款', '流水'],
    requiresWrite: false,
  },
  {
    id: 'quote-wallet',
    group: 'quotes_payments',
    href: '/wallet',
    zhTitle: '钱包余额与账单发票',
    enTitle: 'Wallet & Billing Invoices',
    zhSubtitle: '查阅工作区余额、预算上限提醒与月度发票下载',
    enSubtitle: 'Check workspace balance, budget alerts, and monthly billing invoices',
    keywords: ['wallet', 'billing', 'invoice', '钱包', '发票', '账单'],
    requiresWrite: false,
  },
  {
    id: 'set-general',
    group: 'settings_compliance',
    href: '/settings',
    zhTitle: '账户与工作区设置',
    enTitle: 'Account & Workspace Settings',
    zhSubtitle: '查阅主体信息、通知偏好、域名邮箱与安全策略',
    enSubtitle: 'Manage organization profile, notification preferences, and policies',
    keywords: ['settings', 'preferences', 'workspace', '设置', '偏好'],
    requiresWrite: false,
  },
  {
    id: 'invite-team-member',
    group: 'settings_compliance',
    href: '/settings/members',
    zhTitle: '邀请团队成员',
    enTitle: 'Invite Team Member',
    zhSubtitle: '发送成员协作邀请并分配后台角色权限',
    enSubtitle: 'Send workspace invitations and assign member role permissions',
    keywords: ['members', 'invite', 'team', 'roles', '邀请成员', '团队权限'],
    requiresWrite: true,
  },
  {
    id: 'set-two-factor',
    group: 'settings_compliance',
    href: '/settings/two-factor',
    zhTitle: '两步验证与通行密钥',
    enTitle: 'Two-Factor & Passkeys',
    zhSubtitle: '管理动态验证码、恢复备用码与登录设备受信状态',
    enSubtitle: 'Configure authenticator factors, recovery codes, and trusted devices',
    keywords: ['2fa', 'totp', 'passkey', 'security', '两步验证', '安全'],
    requiresWrite: false,
  },
  {
    id: 'set-audit',
    group: 'settings_compliance',
    href: '/settings/audit',
    zhTitle: '安全审计日志',
    enTitle: 'Security Audit Log',
    zhSubtitle: '追溯关键配置变更、敏感导出与成员登录审计轨迹',
    enSubtitle: 'Review configuration changes, exports, and sign-in audit events',
    keywords: ['audit', 'security-log', 'compliance', '审计日志'],
    requiresWrite: false,
  },
  {
    id: 'set-privacy-dsar',
    group: 'settings_compliance',
    href: '/settings/privacy-dsar',
    zhTitle: '数据主体合规请求',
    enTitle: 'Data Subject Privacy Requests',
    zhSubtitle: '办理个人数据查阅、可携带导出、资料更正与注销申请',
    enSubtitle: 'Handle personal data lookup, portability export, and rectification',
    keywords: ['privacy', 'dsar', 'gdpr', '数据合规', '隐私请求'],
    requiresWrite: false,
  },
  {
    id: 'set-legal-hold',
    group: 'settings_compliance',
    href: '/legal-hold',
    zhTitle: '法律保留状态核查',
    enTitle: 'Legal Hold Review',
    zhSubtitle: '查看工作区是否处于协议重签或合规保全冻结期',
    enSubtitle: 'Check workspace legal hold notices and compliance preservation status',
    keywords: ['legal-hold', 'preservation', '法律保留', '合规冻结'],
    requiresWrite: false,
  },
  {
    id: 'set-help',
    group: 'settings_compliance',
    href: '/help',
    zhTitle: '帮助中心与系统诊断',
    enTitle: 'Help Center & Diagnostics',
    zhSubtitle: '查阅操作指南、版本更新记录、工单与环境自检',
    enSubtitle: 'Browse user guides, product updates, support tickets, and diagnostics',
    keywords: ['help', 'support', 'diagnostics', '帮助中心', '工单'],
    requiresWrite: false,
  },
]

export function getLocalCommandCatalog(locale: CommandPaletteLocale): CommandCatalogItem[] {
  const isEn = locale === 'en'
  return LOCAL_CATALOG_SEEDS.map((seed) => ({
    id: seed.id,
    group: seed.group,
    href: seed.href,
    displayPath: seed.href,
    title: isEn ? seed.enTitle : seed.zhTitle,
    subtitle: isEn ? seed.enSubtitle : seed.zhSubtitle,
    keywords: [...seed.keywords, seed.zhTitle, seed.enTitle, seed.href],
    requiresWrite: seed.requiresWrite,
    source: 'local',
  }))
}

export function filterCommandsByRole(items: readonly CommandCatalogItem[], role: MerchantMemberRole): CommandCatalogItem[] {
  // Of the write commands, Finance may only create a quote
  if (role === 'FINANCE') return items.filter((item) => !item.requiresWrite || item.href === '/quotes/editor')
  if (canExecuteWriteCommands(role)) {
    return [...items]
  }
  return items.filter((item) => !item.requiresWrite)
}

export function filterCommandCatalog(items: readonly CommandCatalogItem[], query: string, groupFilter: CommandGroupId | 'all' = 'all'): CommandCatalogItem[] {
  const scoped = groupFilter === 'all' ? items : items.filter((item) => item.group === groupFilter)
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return [...scoped]

  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return scoped.filter((item) => {
    const haystack = [item.title, item.subtitle, item.displayPath, item.maskedRef ?? '', ...item.keywords].join(' ').toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

export function groupCommandItems(
  items: readonly CommandCatalogItem[],
): ReadonlyArray<{ readonly group: CommandGroupId; readonly items: readonly CommandCatalogItem[] }> {
  const buckets = new Map<CommandGroupId, CommandCatalogItem[]>()
  for (const group of COMMAND_GROUPS) {
    buckets.set(group, [])
  }
  for (const item of items) {
    buckets.get(item.group)?.push(item)
  }
  return COMMAND_GROUPS.map((group) => ({
    group,
    items: buckets.get(group) ?? [],
  })).filter((entry) => entry.items.length > 0)
}

export function recordRecentVisit(current: readonly CommandCatalogItem[], visited: CommandCatalogItem, maxItems = MAX_RECENT_VISITS): CommandCatalogItem[] {
  const safeHref = sanitizeInternalHref(visited.href)
  if (!safeHref) return [...current]

  const redactedHref = redactRawUuids(safeHref, 'REF')
  const finalizedHref = sanitizeInternalHref(redactedHref)
  if (!finalizedHref) return [...current]

  const sanitizedEntry: CommandCatalogItem = {
    ...visited,
    id: redactRawUuids(visited.id, 'REF'),
    href: finalizedHref,
    displayPath: redactRawUuids(visited.displayPath || finalizedHref, 'REF'),
    title: redactRawUuids(visited.title, 'REF'),
    subtitle: redactRawUuids(visited.subtitle, 'REF'),
    maskedRef: visited.maskedRef ? redactRawUuids(visited.maskedRef, 'REF') : undefined,
  }

  const deduped = current.filter((item) => item.id !== sanitizedEntry.id && item.href !== sanitizedEntry.href)
  return [sanitizedEntry, ...deduped].slice(0, Math.max(1, maxItems))
}

export function buildMerchantSearchUrl(query: string): string {
  return `${MERCHANT_SEARCH_API_PATH}?q=${encodeURIComponent(query.trim())}`
}

function normalizeGroupId(rawGroup: unknown, safeHref: string): CommandGroupId {
  if (typeof rawGroup === 'string') {
    const g = rawGroup.trim()
    if ((COMMAND_GROUPS as readonly string[]).includes(g)) {
      return g as CommandGroupId
    }
    const lower = g.toLowerCase()
    if (lower.includes('inquir') || lower.includes('customer') || lower.includes('crm')) return 'inquiries_customers'
    if (lower.includes('product') || lower.includes('sku') || lower.includes('fact') || lower.includes('asset')) {
      return 'products_models'
    }
    if (lower.includes('quote') || lower.includes('payment') || lower.includes('wallet')) return 'quotes_payments'
    if (lower.includes('setting') || lower.includes('compliance') || lower.includes('legal') || lower.includes('help')) {
      return 'settings_compliance'
    }
  }

  if (safeHref.startsWith('/inquiries') || safeHref.startsWith('/customers')) return 'inquiries_customers'
  if (safeHref.startsWith('/products') || safeHref.startsWith('/facts') || safeHref.startsWith('/assets')) {
    return 'products_models'
  }
  if (safeHref.startsWith('/quotes') || safeHref.startsWith('/payments') || safeHref.startsWith('/wallet')) {
    return 'quotes_payments'
  }
  if (safeHref.startsWith('/settings') || safeHref.startsWith('/legal-hold') || safeHref.startsWith('/help')) {
    return 'settings_compliance'
  }
  return 'navigation'
}

const OPEN_RESULT_PATHS: Readonly<Record<string, string>> = { inquiry: '/inquiries', contact: '/customers', quote: '/quotes' }

/** Shows where a record result leads instead of its reference */
function displayPathFor(href: string): string {
  const kind = href.match(/^\/search\/command-palette\/open\/([a-z]+)\//)?.[1]
  return (kind && OPEN_RESULT_PATHS[kind]) || href.replace(/#.*$/, '')
}

function extractRawItemsList(payload: unknown): readonly unknown[] {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    if (Array.isArray(obj.items)) return obj.items
    if (Array.isArray(obj.results)) return obj.results
  }
  return []
}

export function resolveRemoteSearchHttp(
  httpStatus: number,
  payload: unknown,
  options: { locale: CommandPaletteLocale; query: string; role: MerchantMemberRole },
): ResolvedSearchResponse {
  if (httpStatus === 404 || httpStatus === 501) {
    const localRoleScoped = filterCommandsByRole(getLocalCommandCatalog(options.locale), options.role)
    return {
      status: 'fallback_local',
      items: filterCommandCatalog(localRoleScoped, options.query),
    }
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      status: 'error',
      items: [],
    }
  }

  const rawList = extractRawItemsList(payload)
  const normalized: CommandCatalogItem[] = []

  rawList.forEach((rawEntry, idx) => {
    if (!rawEntry || typeof rawEntry !== 'object') return
    const record = rawEntry as Record<string, unknown>
    const validatedHref = sanitizeInternalHref(record.href)
    if (!validatedHref) return

    const redactedHref = redactRawUuids(validatedHref, 'REF')
    const safeFinalHref = sanitizeInternalHref(redactedHref)
    if (!safeFinalHref) return

    const rawIdStr = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `remote-hit-${idx}`
    const rawTitleStr = typeof record.title === 'string' ? record.title.trim() : ''
    if (!rawTitleStr) return
    const rawSubtitleStr = typeof record.subtitle === 'string' ? record.subtitle.trim() : ''

    const hasUuidRef = containsRawUuid(rawIdStr) || containsRawUuid(validatedHref)
    const maskedRef = hasUuidRef ? compactShortToken(containsRawUuid(rawIdStr) ? rawIdStr : validatedHref, 'REF') : undefined

    normalized.push({
      id: redactRawUuids(rawIdStr, 'REF').replace(/[^A-Za-z0-9_-]/g, '-'),
      group: normalizeGroupId(record.group, safeFinalHref),
      href: safeFinalHref,
      displayPath: displayPathFor(safeFinalHref),
      title: redactRawUuids(rawTitleStr, 'REF'),
      subtitle: redactRawUuids(rawSubtitleStr, 'REF'),
      keywords: [redactRawUuids(rawTitleStr, 'REF'), redactRawUuids(rawSubtitleStr, 'REF'), safeFinalHref],
      requiresWrite: Boolean(record.requiresWrite),
      source: 'remote',
      maskedRef,
    })
  })

  return {
    status: 'ready',
    items: filterCommandsByRole(normalized, options.role),
  }
}
