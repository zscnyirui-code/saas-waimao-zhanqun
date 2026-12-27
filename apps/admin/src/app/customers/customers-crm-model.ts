// 客户工作台实时随访与商机基线聚合、详情抽屉深链与隐私合规导出/删除确认纯领域模块（无 'use client'，零硬编码色值）。
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'

export const CRM_DRAWER_DEEP_LINKS = ['/customers/follow-ups', '/customers/open-deals', '/customers/import', '/customers/reschedule'] as const

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/
const INT64_DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,18})$/
const MAX_INT64_DECIMAL = '9223372036854775807'

export interface CrmDueFollowUpItem {
  readonly id: string
  readonly expectedNextFollowUpOn: string
}

export interface CrmExpectedMoney {
  readonly amountMinor: string
  readonly currency: string
}

export interface CrmDealEditBaselineItem {
  readonly id: string
  readonly expectedNextFollowUpOn: string | null
  readonly expected: CrmExpectedMoney | null
}

export interface CrmCurrencyTotal {
  readonly currency: string
  readonly totalMinor: string
  readonly dealsCount: number
}

export interface CrmLiveSnapshot {
  readonly throughOn: string
  readonly dueFollowUps: readonly CrmDueFollowUpItem[]
  readonly editBaselines: readonly CrmDealEditBaselineItem[]
  readonly hasMoreBaselines: boolean
  readonly dueCount: number
  readonly openDealsCount: number
  readonly scheduledCount: number
  readonly unscheduledCount: number
  readonly earliestDueOn: string | null
  readonly forecastByCurrency: readonly CrmCurrencyTotal[]
}

export type CrmLiveErrorKind = 'unauthenticated' | 'forbidden' | 'unavailable'

export interface CustomerPrivacyExportPackage {
  readonly schema: 'crm.customer.privacy-export.v1'
  readonly generatedAtIso: string
  readonly customer: {
    readonly id: string
    readonly company: string
    readonly contact: string
    readonly email: string
    readonly country: string
    readonly domain: string
    readonly stage: string
    readonly tag: string
    readonly source: string
    readonly owner: string
  }
  readonly crmSummary: {
    readonly dueFollowUpsCount: number | null
    readonly openDealsCount: number | null
    readonly linkedDealId: string | null
    readonly linkedFollowUpOn: string | null
    readonly linkedExpectedAmount: CrmExpectedMoney | null
  }
}

export interface CustomerPrivacyExportReceipt {
  readonly receiptId: string
  readonly exportedAtIso: string
  readonly customerId: string
  readonly company: string
  readonly byteLength: number
  readonly jsonText: string
}

export interface CustomerPrivacyEraseReceipt {
  readonly auditReceiptId: string
  readonly requestedAtIso: string
  readonly customerId: string
  readonly company: string
  readonly matchedPhrase: string
  readonly persistenceStatus: 'PENDING_BACKEND_ERASURE' | 'SUBMITTED'
}

export function isValidUuidString(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

export function isValidIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDayByMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  const maxDay = maxDayByMonth[month - 1] ?? 0
  return day <= maxDay
}

export function formatIsoCalendarDate(now: Date = new Date()): string {
  const year = String(now.getUTCFullYear()).padStart(4, '0')
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function isValidAmountMinor(value: unknown): value is string {
  if (typeof value !== 'string' || !INT64_DECIMAL_PATTERN.test(value)) return false
  if (value.length < 19) return true
  return value <= MAX_INT64_DECIMAL
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function parseDueFollowUpsPayload(payload: unknown, throughOn: string): readonly CrmDueFollowUpItem[] | null {
  if (!isPlainRecord(payload) || !isValidIsoCalendarDate(throughOn)) return null
  const keys = Object.keys(payload)
  if (keys.length !== 1 || keys[0] !== 'items' || !Array.isArray(payload.items) || payload.items.length > 50) {
    return null
  }
  const seen = new Set<string>()
  const out: CrmDueFollowUpItem[] = []
  for (const raw of payload.items) {
    if (!isPlainRecord(raw)) return null
    const itemKeys = Object.keys(raw)
    if (itemKeys.length !== 2 || !isValidUuidString(raw.id) || !isValidIsoCalendarDate(raw.expectedNextFollowUpOn)) {
      return null
    }
    if (raw.expectedNextFollowUpOn > throughOn) return null
    const lowerId = raw.id.toLowerCase()
    if (seen.has(lowerId)) return null
    seen.add(lowerId)
    out.push({ id: raw.id, expectedNextFollowUpOn: raw.expectedNextFollowUpOn })
  }
  return out
}

export function parseEditBaselinesPayload(payload: unknown): { items: readonly CrmDealEditBaselineItem[]; nextCursor: string | null } | null {
  if (!isPlainRecord(payload)) return null
  const keys = Object.keys(payload)
  if (keys.length !== 2 || !Array.isArray(payload.items) || payload.items.length > 50) return null
  const nextCursor = payload.nextCursor
  if (nextCursor !== null && !isValidUuidString(nextCursor)) return null

  const seen = new Set<string>()
  const out: CrmDealEditBaselineItem[] = []
  for (const raw of payload.items) {
    if (!isPlainRecord(raw)) return null
    const itemKeys = Object.keys(raw)
    if (itemKeys.length !== 3 || !isValidUuidString(raw.id)) return null
    const lowerId = raw.id.toLowerCase()
    if (seen.has(lowerId)) return null
    seen.add(lowerId)

    const followUpRaw = raw.expectedNextFollowUpOn
    if (followUpRaw !== null && !isValidIsoCalendarDate(followUpRaw)) return null

    const expectedRaw = raw.expected
    let expected: CrmExpectedMoney | null = null
    if (expectedRaw !== null) {
      if (!isPlainRecord(expectedRaw) || Object.keys(expectedRaw).length !== 2) return null
      if (!isValidAmountMinor(expectedRaw.amountMinor)) return null
      if (typeof expectedRaw.currency !== 'string' || !CURRENCY_CODE_PATTERN.test(expectedRaw.currency)) return null
      expected = { amountMinor: expectedRaw.amountMinor, currency: expectedRaw.currency }
    }

    out.push({
      id: raw.id,
      expectedNextFollowUpOn: followUpRaw,
      expected,
    })
  }
  return { items: out, nextCursor }
}

export function classifyCrmHttpFailure(dueStatus: number, baselineStatus: number): CrmLiveErrorKind {
  if (dueStatus === 401 || baselineStatus === 401) return 'unauthenticated'
  if (dueStatus === 403 || baselineStatus === 403) return 'forbidden'
  return 'unavailable'
}

export function buildCrmLiveSnapshot(params: {
  throughOn: string
  dueItems: readonly CrmDueFollowUpItem[]
  baselineItems: readonly CrmDealEditBaselineItem[]
  nextCursor: string | null
}): CrmLiveSnapshot {
  let scheduledCount = 0
  let unscheduledCount = 0
  const sumByCurrency = new Map<string, { sum: bigint; dealsCount: number }>()

  for (const deal of params.baselineItems) {
    if (deal.expectedNextFollowUpOn) scheduledCount += 1
    else unscheduledCount += 1

    if (deal.expected) {
      const prev = sumByCurrency.get(deal.expected.currency) ?? { sum: 0n, dealsCount: 0 }
      sumByCurrency.set(deal.expected.currency, {
        sum: prev.sum + BigInt(deal.expected.amountMinor),
        dealsCount: prev.dealsCount + 1,
      })
    }
  }

  let earliestDueOn: string | null = null
  for (const due of params.dueItems) {
    if (earliestDueOn === null || due.expectedNextFollowUpOn < earliestDueOn) {
      earliestDueOn = due.expectedNextFollowUpOn
    }
  }

  const forecastByCurrency: CrmCurrencyTotal[] = Array.from(sumByCurrency.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entry]) => ({
      currency,
      totalMinor: entry.sum.toString(),
      dealsCount: entry.dealsCount,
    }))

  return {
    throughOn: params.throughOn,
    dueFollowUps: params.dueItems,
    editBaselines: params.baselineItems,
    hasMoreBaselines: params.nextCursor !== null,
    dueCount: params.dueItems.length,
    openDealsCount: params.baselineItems.length,
    scheduledCount,
    unscheduledCount,
    earliestDueOn,
    forecastByCurrency,
  }
}

export function deriveLiveCustomerRows(snapshot: CrmLiveSnapshot, explicitItems: readonly DesktopCustomerRow[], locale: string): DesktopCustomerRow[] {
  if (explicitItems.length > 0) {
    return [...explicitItems]
  }
  const c = getCustomersCrmLiveCopy(locale)
  const dueMap = new Map<string, string>()
  for (const due of snapshot.dueFollowUps) {
    dueMap.set(due.id.toLowerCase(), due.expectedNextFollowUpOn)
  }

  const baselineMap = new Map<string, CrmDealEditBaselineItem>()
  for (const deal of snapshot.editBaselines) {
    baselineMap.set(deal.id.toLowerCase(), deal)
  }

  const orderedIds: string[] = []
  const seen = new Set<string>()
  for (const due of snapshot.dueFollowUps) {
    const key = due.id.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      orderedIds.push(due.id)
    }
  }
  for (const deal of snapshot.editBaselines) {
    const key = deal.id.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      orderedIds.push(deal.id)
    }
  }

  return orderedIds.map((rawId, idx) => {
    const key = rawId.toLowerCase()
    const isDue = dueMap.has(key)
    const baseline = baselineMap.get(key)
    const followUpOn = baseline?.expectedNextFollowUpOn ?? dueMap.get(key) ?? null
    const expected = baseline?.expected ?? null
    const seqNum = String(idx + 1).padStart(2, '0')
    const safeSortAmount = expected ? Number(BigInt(expected.amountMinor) > 9007199254740991n ? 9007199254740991n : BigInt(expected.amountMinor)) : 0

    return {
      id: rawId,
      company: isDue ? `${c.derivedRow.dueDealPrefix}${seqNum}` : `${c.derivedRow.openDealPrefix}${seqNum}`,
      contact: c.derivedRow.unlinkedContact,
      email: '—',
      country: '—',
      domain: '—',
      inquiriesCount: 0,
      revenueAmount: safeSortAmount,
      revenueDisplay: expected ? `${expected.amountMinor} ${expected.currency}` : '—',
      lastInteraction: followUpOn ?? '—',
      stage: 'active',
      tag: isDue ? c.derivedRow.dueTag : c.derivedRow.openTag,
      source: c.derivedRow.baselineSource,
      owner: c.derivedRow.currentMember,
    }
  })
}

export function getRequiredEraseConfirmPhrase(target: DesktopCustomerRow | null, locale: string): string {
  const c = getCustomersCrmLiveCopy(locale)
  const trimmed = target?.company.trim() ?? ''
  if (trimmed && trimmed !== '—') return trimmed
  return c.privacyErase.fallbackPhrase
}

export function isErasePhraseExactMatch(typed: string, requiredPhrase: string): boolean {
  return Boolean(requiredPhrase) && typed === requiredPhrase
}

/** This customer's part of the member's deal lists. A list cut off at its page size leaves the count a lower bound. */
export function customerCrmFigures(target: Pick<DesktopCustomerRow, 'id' | 'dealIds'> | null, snapshot: CrmLiveSnapshot) {
  const ids = new Set((target ? (target.dealIds ?? [target.id]) : []).map((id) => id.toLowerCase()))
  const due = snapshot.dueFollowUps.filter((d) => ids.has(d.id.toLowerCase()))
  const open = snapshot.editBaselines.filter((d) => ids.has(d.id.toLowerCase()))
  return { due, open, dueMayBeMore: snapshot.dueFollowUps.length >= 50, openMayBeMore: snapshot.hasMoreBaselines }
}

export function buildPrivacyExportPackage(target: DesktopCustomerRow, snapshot: CrmLiveSnapshot | null, generatedAtIso: string): CustomerPrivacyExportPackage {
  const own = snapshot ? customerCrmFigures(target, snapshot) : null
  const matchedBaseline = own?.open[0] ?? null
  const matchedDue = own?.due[0] ?? null
  return {
    schema: 'crm.customer.privacy-export.v1',
    generatedAtIso,
    customer: {
      id: target.id,
      company: target.company,
      contact: target.contact,
      email: target.email || '—',
      country: target.country,
      domain: target.domain || '—',
      stage: target.stage,
      tag: target.tag,
      source: target.source,
      owner: target.owner,
    },
    crmSummary: {
      // Unknown rather than too small when the lists were cut off
      dueFollowUpsCount: own && !own.dueMayBeMore ? own.due.length : null,
      openDealsCount: own && !own.openMayBeMore ? own.open.length : null,
      linkedDealId: matchedBaseline?.id ?? matchedDue?.id ?? null,
      linkedFollowUpOn: matchedBaseline?.expectedNextFollowUpOn ?? matchedDue?.expectedNextFollowUpOn ?? null,
      linkedExpectedAmount: matchedBaseline?.expected ?? null,
    },
  }
}

export function buildPrivacyExportReceipt(pkg: CustomerPrivacyExportPackage): CustomerPrivacyExportReceipt {
  const jsonText = JSON.stringify(pkg, null, 2)
  const byteLength = new TextEncoder().encode(jsonText).length
  const compactTs = pkg.generatedAtIso.replace(/[^0-9]/g, '').slice(0, 14) || '20261215000000'
  return {
    receiptId: `EXP-${compactTs}`,
    exportedAtIso: pkg.generatedAtIso,
    customerId: pkg.customer.id,
    company: pkg.customer.company,
    byteLength,
    jsonText,
  }
}

export function buildPrivacyEraseAuditReceipt(params: {
  target: DesktopCustomerRow
  matchedPhrase: string
  requestedAtIso: string
  persistenceStatus: 'PENDING_BACKEND_ERASURE' | 'SUBMITTED'
}): CustomerPrivacyEraseReceipt {
  const compactTs = params.requestedAtIso.replace(/[^0-9]/g, '').slice(0, 14) || '20261215000000'
  return {
    auditReceiptId: `AUD-${compactTs}`,
    requestedAtIso: params.requestedAtIso,
    customerId: params.target.id,
    company: params.target.company,
    matchedPhrase: params.matchedPhrase,
    persistenceStatus: params.persistenceStatus,
  }
}

const zhCNCopy = {
  liveSummary: {
    heading: '本人随访与商机基线实时概览',
    cutoffPrefix: '截止日历日：',
    refreshAction: '刷新随访与基线',
    refreshingLabel: '正在同步…',
    dueCardLabel: '到期需跟进',
    dueEarliestPrefix: '最早到期：',
    dueNone: '当前无逾期或今日到期项',
    openDealsLabel: '未关闭商机基线',
    hasMoreSuffix: '（含后续分页）',
    scheduledPrefix: '已排期：',
    unscheduledPrefix: '未排期：',
    forecastLabel: '预计金额基线（最小货币单位）',
    forecastEmpty: '尚未登记预计金额',
    emptyNotice: '当前会话名下暂无到期跟进或未关闭商机基线；你可导入联系人或回复买家询盘建档。',
  },
  errors: {
    unauthenticated: '当前登录会话已过期或未认证，请重新登录后查看客户随访与商机基线。',
    forbidden: '当前成员角色缺少商机随访读取权限，请联系企业管理员核对授权范围。',
    unavailable: '随访与商机基线服务暂时不可用，筛选条件已保留，请点击下方按钮重试。',
    signInAction: '前往重新登录',
    retryAction: '重试加载',
  },
  derivedRow: {
    dueDealPrefix: '到期跟进商机·',
    openDealPrefix: '未关闭商机·',
    unlinkedContact: '待关联主要联系人',
    dueTag: '到期需跟进',
    openTag: '跟进基线',
    baselineSource: '本人商机基线',
    currentMember: '当前成员',
  },
  drawerLinks: {
    heading: '关联随访与商机快捷入口',
    description: '跳转至对应专页执行按日随访核查、全量未关闭商机浏览、名片导入或跟进日改期。',
    followUps: '查看本人到期跟进',
    openDeals: '查看未关闭商机基线',
    importContacts: '批量导入买家联系人',
    rescheduleDeals: '修改商机下次跟进日',
    liveSummaryHeading: '该客户的商机跟进',
    liveNotLoaded: '当前为离线档案视图，未加载实时商机基线。',
  },
  privacyExport: {
    dialogTitle: '确认导出客户隐私档案',
    dialogDescription: '导出包仅汇总当前工作台已核实的客户摘要与随访基线结构化数据，不包含系统内部凭据。',
    previewLabel: '结构化导出内容预览',
    scopeNotice: '当前后端全量联系人归档导出通道尚未接入，本次生成当前工作台客户摘要结构化快照回执。',
    cancelAction: '取消',
    confirmAction: '确认生成导出回执',
    confirmingAction: '正在生成…',
    errorFallback: '生成导出回执失败，请稍后重试。',
    receiptTitle: '已生成客户隐私数据导出回执',
    receiptMetaPrefix: '回执参考号：',
    receiptBytesSuffix: '字节',
  },
  privacyErase: {
    dialogTitle: '二次确认申请擦除客户个人数据',
    dialogDescription: '此操作属于高危隐私合规申请。为防止误删客户档案，请完整输入下方目标名称以完成核验。',
    degradedNotice: '诚实说明：后端联系人永久删除接口当前尚未接入。确认后仅在当前会话登记可核验的隐私删除申请审计回执，数据库记录尚未永久擦除。',
    phraseLabel: '请输入目标客户名称以确认删除申请',
    phraseHintPrefix: '需精确输入：',
    phraseMismatchError: '输入的确认词与目标客户名称不一致，未触发任何删除操作。',
    fallbackPhrase: '确认申请删除',
    cancelAction: '取消并保留数据',
    confirmAction: '确认提交删除申请',
    confirmingAction: '正在登记…',
    errorFallback: '提交隐私删除申请失败，未做任何更改。',
    receiptTitle: '已登记隐私删除申请审计回执（待后端接口执行）',
    receiptDegradedBody: '已核验确认词并记录本次申请回执；因后端删除通道尚未接入，数据库原始记录尚未永久擦除，请交由合规管理员归档处理。',
    receiptSubmittedBody: '已提交隐私删除申请回执，最终擦除状态以服务端合规队列审计记录为准。',
    receiptMetaPrefix: '审计回执号：',
  },
} as const

const enCopy = {
  liveSummary: {
    heading: 'Live Follow-ups & Open Deal Baselines',
    cutoffPrefix: 'Cutoff calendar date:',
    refreshAction: 'Refresh follow-ups & baselines',
    refreshingLabel: 'Syncing…',
    dueCardLabel: 'Due follow-ups',
    dueEarliestPrefix: 'Earliest due:',
    dueNone: 'No overdue or due-today deals',
    openDealsLabel: 'Open deal baselines',
    hasMoreSuffix: '(more pages available)',
    scheduledPrefix: 'Scheduled:',
    unscheduledPrefix: 'Unscheduled:',
    forecastLabel: 'Forecast baselines (minor currency units)',
    forecastEmpty: 'No forecast amounts set',
    emptyNotice: 'No due follow-ups or open deal baselines under your membership yet. Import contacts or reply to buyer inquiries to build records.',
  },
  errors: {
    unauthenticated: 'Your session has expired or is unauthenticated. Sign in again to load follow-ups and deal baselines.',
    forbidden: 'Your current membership role does not have permission to read deal follow-up baselines. Contact your workspace administrator.',
    unavailable: 'Follow-ups and deal baselines are temporarily unavailable. Your filters are preserved; retry below.',
    signInAction: 'Sign in again',
    retryAction: 'Retry loading',
  },
  derivedRow: {
    dueDealPrefix: 'Due Follow-up Deal #',
    openDealPrefix: 'Open Deal #',
    unlinkedContact: 'Unlinked primary contact',
    dueTag: 'Due follow-up',
    openTag: 'Deal baseline',
    baselineSource: 'Own deal baseline',
    currentMember: 'Current member',
  },
  drawerLinks: {
    heading: 'Related Follow-up & Deal Shortcuts',
    description: 'Open dedicated workspaces to inspect due dates, browse open deal baselines, import buyer contacts, or reschedule follow-ups.',
    followUps: 'Inspect due follow-ups',
    openDeals: 'Browse open deal baselines',
    importContacts: 'Import buyer contacts',
    rescheduleDeals: 'Reschedule deal follow-up date',
    liveSummaryHeading: 'This customer’s deal follow-ups',
    liveNotLoaded: 'Offline profile preview — live deal baselines have not been loaded.',
  },
  privacyExport: {
    dialogTitle: 'Confirm customer privacy data export',
    dialogDescription:
      'This export package contains verified customer profile fields and follow-up baseline metadata from the current workbench without internal credentials.',
    previewLabel: 'Structured export package preview',
    scopeNotice: 'Full backend contact archive export is not connected yet; confirming generates a structured workbench snapshot and verifiable receipt.',
    cancelAction: 'Cancel',
    confirmAction: 'Confirm & generate export receipt',
    confirmingAction: 'Generating…',
    errorFallback: 'Could not generate privacy export receipt. Try again.',
    receiptTitle: 'Customer privacy export receipt generated',
    receiptMetaPrefix: 'Receipt reference:',
    receiptBytesSuffix: 'bytes',
  },
  privacyErase: {
    dialogTitle: 'Confirm personal data erasure request',
    dialogDescription: 'Personal data erasure is a high-impact privacy action. Type the exact customer name below to verify your request.',
    degradedNotice:
      'Honest disclosure: the backend permanent contact erasure endpoint is not connected yet. Confirming records a verifiable audit receipt in this session without permanently erasing database rows.',
    phraseLabel: 'Type the exact customer name to confirm erasure request',
    phraseHintPrefix: 'Exact match required:',
    phraseMismatchError: 'Confirmation text does not match the customer name. No erasure request was triggered.',
    fallbackPhrase: 'CONFIRM ERASE',
    cancelAction: 'Cancel & keep record',
    confirmAction: 'Confirm erasure request',
    confirmingAction: 'Recording…',
    errorFallback: 'Could not submit privacy erasure request. Nothing was changed.',
    receiptTitle: 'Privacy erasure request audit receipt recorded (pending backend erasure)',
    receiptDegradedBody:
      'Confirmation phrase verified and audit receipt logged. Because the backend erasure endpoint is not connected yet, database records have not been permanently erased.',
    receiptSubmittedBody: 'Privacy erasure request receipt submitted; final erasure follows server compliance queue verification.',
    receiptMetaPrefix: 'Audit receipt ID:',
  },
} as const

export const CUSTOMERS_CRM_LIVE_COPY = {
  'zh-CN': zhCNCopy,
  en: enCopy,
} as const

export type CustomersCrmLiveCopy = (typeof CUSTOMERS_CRM_LIVE_COPY)[keyof typeof CUSTOMERS_CRM_LIVE_COPY]

export function getCustomersCrmLiveCopy(locale: string): CustomersCrmLiveCopy {
  return locale === 'en' ? CUSTOMERS_CRM_LIVE_COPY.en : CUSTOMERS_CRM_LIVE_COPY['zh-CN']
}
