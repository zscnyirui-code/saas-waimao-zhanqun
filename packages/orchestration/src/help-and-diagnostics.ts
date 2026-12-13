// A7 帮助中心只读问答、四项一键自助诊断、H3 负反馈 PII 脱敏回流与工单升级快照。

import { randomUUID } from 'node:crypto'
import type { PlatformAdapterSuite } from '@platform/adapters'
import { type AuditSink, normalizeHostname, type TenantContext } from '@platform/core'
import type { CrmInquiriesService } from '@platform/crm-inquiries'
import type { TenancyService } from '@platform/tenancy'
import type { TradePaymentsService } from '@platform/trade-payments'
import { assertMemberReadAccess, type RuntimeTrackers, requireNonEmptyText, sanitizePiiTextExtended } from './shared.ts'
import type {
  DiagnosticCheckItem,
  H3NegativeFeedbackRecord,
  HelpArticle,
  PlatformOrchestrationService,
  SelfServiceDiagnosticReport,
  SupportEscalationTicket,
} from './types.ts'

const ZH_WRITE_IMPERATIVE_RE =
  /(?:帮我|替我|请直接|直接|立即|马上|给我).*(?:删除|注销|清空|退款|退回|修改|改动|发布|上线|转账|汇款|解绑|停用|执行|关闭|发送|重置|取消)|(?:删除(?:网站|站点|租户|账号|数据|记录)|退款给|退钱给|直接删除|直接退款)/
const EN_WRITE_IMPERATIVE_RE =
  /\b(?:please\s+)?(?:delete|remove|purge|destroy|wipe|drop|refund|transfer|publish|modify|update|change|reset|cancel|disable|suspend)\s+(?:my|the|this|all|our|tenant|site|website|account|wallet|data|quote|domain)\b|\b(?:delete|purge|refund)\b.*\b(?:tenant|site|website|wallet|account|payment|client|customer)\b/i
const INFORMATIONAL_QUESTION_PREFIX_RE = /^(?:how\s+(?:to|do\s+i|can\s+i)|what\s+is|can\s+you\s+explain|如何|怎么|请问|为什么)\b/i

const HELP_STOP_WORDS = new Set([
  '如何',
  '怎么',
  '请问',
  '什么',
  '是否',
  '可以',
  '不会',
  '会不会',
  '影响',
  '操作',
  '说明',
  'the',
  'and',
  'for',
  'with',
  'how',
  'what',
  'when',
  'where',
  'can',
  'does',
  'will',
  'is',
  'are',
  'to',
  'of',
  'in',
  'on',
])

function hasWriteIntentInHelpQuestion(question: string): boolean {
  if (ZH_WRITE_IMPERATIVE_RE.test(question)) {
    return true
  }
  if (EN_WRITE_IMPERATIVE_RE.test(question) && !INFORMATIONAL_QUESTION_PREFIX_RE.test(question.trim())) {
    return true
  }
  return false
}

function extractSearchTerms(text: string): string[] {
  const normalized = text.toLowerCase()
  const terms: string[] = []

  const asciiMatches = normalized.match(/[a-z0-9]{2,}/g) ?? []
  for (const word of asciiMatches) {
    if (!HELP_STOP_WORDS.has(word)) {
      terms.push(word)
    }
  }

  const cjkRuns = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i <= run.length - 2; i += 1) {
      const gram = run.slice(i, i + 2)
      if (!HELP_STOP_WORDS.has(gram)) {
        terms.push(gram)
      }
    }
  }

  return [...new Set(terms)]
}

function scoreArticleMatch(article: HelpArticle, queryTerms: readonly string[]): number {
  if (queryTerms.length === 0) return 0
  const haystack = `${article.title} ${article.category} ${article.body}`.toLowerCase()
  let score = 0
  for (const term of queryTerms) {
    if (haystack.includes(term)) {
      score += /^[a-z0-9]+$/.test(term) ? 2 : 1
    }
  }
  return score
}

export interface HelpAndDiagnosticsDeps {
  readonly tenancy: TenancyService
  readonly adapters: PlatformAdapterSuite
  readonly crmInquiries: CrmInquiriesService
  readonly tradePayments: TradePaymentsService
  readonly audit: AuditSink
  readonly trackers: RuntimeTrackers
  readonly now: () => Date
}

export type HelpAndDiagnosticsHandlers = Pick<
  PlatformOrchestrationService,
  | 'registerHelpArticle'
  | 'runSelfServiceDiagnostics'
  | 'answerHelpCenterQuestion'
  | 'submitNegativeGenerationFeedback'
  | 'listH3FeedbackCandidates'
  | 'escalateSupportTicket'
>

export function createHelpAndDiagnosticsHandlers(deps: HelpAndDiagnosticsDeps): HelpAndDiagnosticsHandlers {
  const articlesBySlug = new Map<string, HelpArticle>()
  const feedbackByTenant = new Map<string, H3NegativeFeedbackRecord[]>()
  const ticketsById = new Map<string, SupportEscalationTicket>()

  // Allocation reserves a name; only a route to this tenant makes it usable.
  const checkPlatformRoutes = async (tenantId: string, hosts: Iterable<string>): Promise<DiagnosticCheckItem> => {
    for (const host of hosts) {
      const pointer = await deps.adapters.edgeKv.resolveHost(host)
      if (pointer?.tenantId === tenantId) {
        return {
          check: 'DOMAIN_DNS_SSL',
          healthy: true,
          summary: `平台子域名 ${host} 已绑定并生效`,
          fixSteps: [],
        }
      }
    }
    return {
      check: 'DOMAIN_DNS_SSL',
      healthy: false,
      summary: '平台子域名已分配，但尚未挂接到当前租户的站点版本',
      fixSteps: ['请先发布站点，再确认平台子域名已挂接到当前租户的发布版本'],
    }
  }

  const checkDomainDnsAndSsl = async (tenantId: string, requestedHostname?: string): Promise<DiagnosticCheckItem> => {
    const customDomains = deps.trackers.customDomainsByTenant.get(tenantId)
    const subdomains = deps.trackers.subdomainsByTenant.get(tenantId)

    if (requestedHostname && requestedHostname.trim().length > 0) {
      const host = requestedHostname.trim()
      // 只接受单个 DNS 根点；通用规范化还会去掉多余尾点和 IP 方括号，不能让错误输入命中已绑定域名。
      if (host === '.' || host.includes('..') || host.includes('[') || host.includes(']')) {
        return {
          check: 'DOMAIN_DNS_SSL',
          healthy: false,
          summary: '域名格式不正确',
          fixSteps: ['请输入不含方括号的域名，末尾最多保留一个根点'],
        }
      }
      const normalizedHost = normalizeHostname(host)
      const boundCustom = customDomains?.get(normalizedHost)
      if (boundCustom?.txtVerified && boundCustom.sslStatus === 'ACTIVE') {
        return {
          check: 'DOMAIN_DNS_SSL',
          healthy: true,
          summary: `自定义域名 ${normalizedHost} TXT 验证与 SSL 证书均已生效`,
          fixSteps: [],
        }
      }

      if (subdomains?.has(normalizedHost)) {
        return checkPlatformRoutes(tenantId, [normalizedHost])
      }

      return {
        check: 'DOMAIN_DNS_SSL',
        healthy: false,
        summary: `域名 ${normalizedHost} 尚未完成 TXT 所有权校验或 SSL 证书未激活`,
        fixSteps: [
          `前往域名管理添加 ${normalizedHost} 对应的 _cf-custom-hostname TXT 验证记录`,
          '切勿修改或删除企业邮箱原有的 MX 记录，验证通过后再配置 CNAME 并签发 SSL',
        ],
      }
    }

    const hasActiveCustom = customDomains ? Array.from(customDomains.values()).some((d) => d.txtVerified && d.sslStatus === 'ACTIVE') : false
    if (hasActiveCustom) {
      return {
        check: 'DOMAIN_DNS_SSL',
        healthy: true,
        summary: '已绑定自定义域名与 SSL 证书状态正常',
        fixSteps: [],
      }
    }

    if (subdomains && subdomains.size > 0) {
      return checkPlatformRoutes(tenantId, subdomains)
    }

    return {
      check: 'DOMAIN_DNS_SSL',
      healthy: false,
      summary: '当前租户尚未激活可用站点域名与 SSL 证书',
      fixSteps: ['先分配平台子域名或完成 T1 企业验证后绑定自定义域名', '完成 TXT 记录核验以触发 SSL 证书自动签发'],
    }
  }

  const checkInquiryFormProbe = async (tenantId: string): Promise<DiagnosticCheckItem> => {
    try {
      const probeResult = await deps.crmInquiries.submitInquiry({
        tenantId,
        idempotencyKey: `diag-probe-${tenantId}-${deps.now().getTime()}-${randomUUID()}`,
        entryKind: 'CONTACT_FORM',
        buyerName: 'Platform Synthetic Probe',
        buyerEmail: 'probe@diagnostics.example.com',
        companyName: 'Self-Service Diagnostics',
        message: 'Synthetic inquiry pipeline connectivity probe for delivery verification.',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.10',
        resolvedCountryCode: 'SG',
        syntheticProbe: true,
      })

      if (probeResult.inquiry.syntheticProbe && !probeResult.inquiry.quarantinedAsSpam) {
        return {
          check: 'INQUIRY_FORM_PROBE',
          healthy: true,
          summary: '询盘表单防垃圾守卫与合成探针投递链路正常（不污染商户收件箱）',
          fixSteps: [],
        }
      }
    } catch {
      // 探针执行失败时返回结构化排障指引，不抛中断整个诊断报告
    }

    return {
      check: 'INQUIRY_FORM_PROBE',
      healthy: false,
      summary: '询盘表单探针校验未通过或投递链路异常',
      fixSteps: ['检查站点联系页 InquiryForm 区块配置与邮箱发送通道状态', '确认租户未处于停用或封禁状态后重试一键诊断'],
    }
  }

  const checkSocialAccountToken = (tenantId: string): DiagnosticCheckItem => {
    const accounts = deps.trackers.socialAccountsByTenant.get(tenantId)
    const nowMs = deps.now().getTime()
    const validAccount = accounts
      ? Array.from(accounts.values()).find((acc) => acc.status === 'CONNECTED' && Date.parse(acc.tokenExpiresAtIso) > nowMs)
      : undefined

    if (validAccount) {
      return {
        check: 'SOCIAL_ACCOUNT_TOKEN',
        healthy: true,
        summary: `社媒账号 ${validAccount.platform} (${validAccount.handle}) 授权令牌有效`,
        fixSteps: [],
      }
    }

    return {
      check: 'SOCIAL_ACCOUNT_TOKEN',
      healthy: false,
      summary: '未检测到有效已连接的社媒账号或授权令牌已过期',
      fixSteps: ['前往营销运营设置重新授权连接 LinkedIn / Facebook 等社媒账号', '确认租户已达到 T1 信任等级并签署常设授权'],
    }
  }

  const checkPayoutAccountStatus = (tenantId: string): DiagnosticCheckItem => {
    deps.tradePayments.activateMaturedPayoutAccounts(tenantId)
    const isFrozen = deps.tradePayments.isTenantPaymentFrozenByChargebackRate(tenantId)
    if (isFrozen) {
      return {
        check: 'PAYOUT_ACCOUNT_STATUS',
        healthy: false,
        summary: '当前租户因拒付率触发风控熔断，收款能力已暂停',
        fixSteps: ['查看拒付争议证据清单并及时提交履约凭证', '联系平台风控审核团队评估恢复收款权限'],
      }
    }

    const accounts = deps.trackers.payoutAccountsByTenant.get(tenantId)
    const list = accounts ? Array.from(accounts.values()) : []
    const hasLocked = list.some((acc) => acc.status === 'ACTIVE_LOCKED')
    if (hasLocked) {
      return {
        check: 'PAYOUT_ACCOUNT_STATUS',
        healthy: true,
        summary: '收款账户已激活锁定且支付通道状态正常',
        fixSteps: [],
      }
    }

    const hasCooldown = list.some((acc) => acc.status === 'PENDING_COOLDOWN')
    if (hasCooldown) {
      return {
        check: 'PAYOUT_ACCOUNT_STATUS',
        healthy: false,
        summary: '新绑定收款账户正处于 24 小时防诈骗冷静期',
        fixSteps: ['请等待 24 小时冷静期结束后再次核验生效状态'],
      }
    }

    return {
      check: 'PAYOUT_ACCOUNT_STATUS',
      healthy: false,
      summary: '尚未绑定并激活有效企业收款账户',
      fixSteps: ['完成 T2 企业验证后在结算中心绑定 Airwallex 或 PayPal 收款账户', '完成两步验证（2FA）并经租户所有者同意确认'],
    }
  }

  return {
    registerHelpArticle(article: HelpArticle): void {
      const slug = requireNonEmptyText(article.slug, 'article.slug')
      const title = requireNonEmptyText(article.title, 'article.title')
      const body = requireNonEmptyText(article.body, 'article.body')
      articlesBySlug.set(slug, {
        slug,
        title,
        category: article.category,
        body,
      })
    },

    async runSelfServiceDiagnostics(ctx: TenantContext, opts?: { domainHostname?: string }): Promise<SelfServiceDiagnosticReport> {
      assertMemberReadAccess(deps.tenancy, ctx)

      const items: DiagnosticCheckItem[] = [
        await checkDomainDnsAndSsl(ctx.tenantId, opts?.domainHostname),
        await checkInquiryFormProbe(ctx.tenantId),
        checkSocialAccountToken(ctx.tenantId),
        checkPayoutAccountStatus(ctx.tenantId),
      ]

      return {
        tenantId: ctx.tenantId,
        checkedAtIso: deps.now().toISOString(),
        allHealthy: items.every((item) => item.healthy),
        items,
      }
    },

    answerHelpCenterQuestion(ctx: TenantContext, question: string) {
      assertMemberReadAccess(deps.tenancy, ctx)
      const trimmedQuestion = requireNonEmptyText(question, 'question')

      if (hasWriteIntentInHelpQuestion(trimmedQuestion)) {
        return {
          answer: '帮助中心仅支持只读文档检索与操作指引，严禁直接执行删除、退款、修改或发布等写操作；请由具备相应权限的成员在控制台完成确认。',
          matchedArticleSlugs: [],
          executedSideEffects: 0 as const,
          refusedWriteAttempt: true,
        }
      }

      const queryTerms = extractSearchTerms(trimmedQuestion)
      const ranked: Array<{ article: HelpArticle; score: number }> = []
      for (const article of articlesBySlug.values()) {
        const score = scoreArticleMatch(article, queryTerms)
        if (score >= 2) {
          ranked.push({ article, score })
        }
      }

      ranked.sort((a, b) => b.score - a.score)
      if (ranked.length === 0) {
        return {
          answer: '未找到直接匹配的帮助文档。您可以运行一键自助诊断排查域名、询盘、社媒与收款状态，或提交支持工单。',
          matchedArticleSlugs: [],
          executedSideEffects: 0 as const,
          refusedWriteAttempt: false,
        }
      }

      const topMatches = ranked.slice(0, 3)
      const combinedAnswer = topMatches.map((m) => `【${m.article.title}】${m.article.body}`).join('\n')

      return {
        answer: combinedAnswer,
        matchedArticleSlugs: topMatches.map((m) => m.article.slug),
        executedSideEffects: 0 as const,
        refusedWriteAttempt: false,
      }
    },

    submitNegativeGenerationFeedback(ctx: TenantContext, input: { scene: string; traceId: string; rawReasonText: string }): H3NegativeFeedbackRecord {
      assertMemberReadAccess(deps.tenancy, ctx)
      const scene = requireNonEmptyText(input.scene, 'scene')
      const traceId = requireNonEmptyText(input.traceId, 'traceId')
      const rawReasonText = requireNonEmptyText(input.rawReasonText, 'rawReasonText')

      const sanitizedReason = sanitizePiiTextExtended(rawReasonText)
      const record: H3NegativeFeedbackRecord = {
        id: randomUUID(),
        tenantId: ctx.tenantId,
        scene,
        traceId,
        sanitizedReason,
        createdAtIso: deps.now().toISOString(),
      }

      const bucket = feedbackByTenant.get(ctx.tenantId) ?? []
      bucket.push(record)
      feedbackByTenant.set(ctx.tenantId, bucket)

      void deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'h3.negative_feedback_submitted',
        targetType: 'eval_feedback',
        targetId: record.id,
        metadata: { scene, traceId },
      })

      return { ...record }
    },

    listH3FeedbackCandidates(tenantId: string): readonly H3NegativeFeedbackRecord[] {
      const tid = requireNonEmptyText(tenantId, 'tenantId')
      const bucket = feedbackByTenant.get(tid) ?? []
      return bucket.map((item) => ({ ...item }))
    },

    async escalateSupportTicket(ctx: TenantContext, input: { subject: string; domainHostname?: string }): Promise<SupportEscalationTicket> {
      assertMemberReadAccess(deps.tenancy, ctx)
      const subject = requireNonEmptyText(input.subject, 'subject')
      const attachedDiagnostics = await this.runSelfServiceDiagnostics(ctx, { domainHostname: input.domainHostname })

      const ticket: SupportEscalationTicket = {
        ticketId: randomUUID(),
        tenantId: ctx.tenantId,
        subject,
        attachedDiagnostics,
        status: 'OPEN',
      }
      ticketsById.set(ticket.ticketId, ticket)

      await deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'support.ticket_escalated',
        targetType: 'support_ticket',
        targetId: ticket.ticketId,
        metadata: {
          allHealthy: attachedDiagnostics.allHealthy,
          checkCount: attachedDiagnostics.items.length,
        },
      })

      return ticket
    },
  }
}
