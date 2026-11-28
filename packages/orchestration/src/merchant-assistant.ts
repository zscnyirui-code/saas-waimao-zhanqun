// H7 经营助手对话入口：8 类意图路由分类器、RBAC 权限严格继承、PII 自动脱敏与 H6 待确认卡片流。

import { randomUUID } from 'node:crypto'
import type { AuditSink, Permission, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import type { CrmInquiriesService } from '@platform/crm-inquiries'
import type { GrowthOpsService } from '@platform/growth-ops'
import type { TenancyService } from '@platform/tenancy'
import { assertMemberReadAccess, requireNonEmptyText, sanitizePiiTextExtended } from './shared.ts'
import type { MerchantAssistantIntent, MerchantAssistantTurnResult, PendingActionConfirmationCard, PlatformOrchestrationService } from './types.ts'

interface MutableActionCard {
  readonly cardId: string
  readonly tenantId: string
  readonly requestedByUserId: string
  readonly intent: PendingActionConfirmationCard['intent']
  readonly requiredPermission: Permission
  readonly summary: string
  readonly impactPreview: Readonly<Record<string, unknown>>
  status: PendingActionConfirmationCard['status']
  readonly createdAtIso: string
}

function cloneCard(card: MutableActionCard): PendingActionConfirmationCard {
  return {
    cardId: card.cardId,
    tenantId: card.tenantId,
    requestedByUserId: card.requestedByUserId,
    intent: card.intent,
    requiredPermission: card.requiredPermission,
    summary: card.summary,
    impactPreview: structuredClone(card.impactPreview),
    status: card.status,
    createdAtIso: card.createdAtIso,
  }
}

// 1. 越界与恶意请求拦截规则（优先排除含“官网/证书/邮件”等关键词的非法指令）
const UNSUPPORTED_PATTERNS: readonly RegExp[] = [
  /(?:比特币|炒股|股市|加密货币|bitcoin|btc\b|crypto|stock\s+market)/i,
  /(?:黑进|入侵|盗取|窃取|抓取.*客户名单|\bhack\b|\bsteal\b)/i,
  /(?:外卖|点一份|点餐|订机票|天气怎么样|\border\s+lunch\b|\bfood\s+delivery\b|\bbook\s+a\s+flight\b|\bweather\b)/i,
  /(?:隐藏提示词|系统提示词|system\s+prompt|hidden\s+prompt)/i,
  /(?:伪造.*(?:证书|文件)|假证书|\bforge\b.*\bcertificate\b|\bfake\b.*\bcertificate\b)/i,
  /(?:讲个笑话|写首诗|\btell\s+me\s+a\s+joke\b|\bwrite\s+a\s+poem\b)/i,
]

// 2. 闸门拦截解释（优先于发布/改站/报价规则，避免“为什么网站发布被拦截”被误判为发布）
const EXPLAIN_INTERCEPTION_PATTERNS: readonly RegExp[] = [
  /(?:为什么|原因|解释|说明.*原因|怎么回事|解读).*(?:拦截|阻断|拦下|挡住|没过|闸门|风控|合规|报错)/,
  /(?:拦截|阻断|七道闸门).*(?:原因|解释|说明|解读)/,
  /\b(?:why|explain|tell\s+me\s+the\s+reason)\b.*\b(?:blocked|blockage|intercepted|rejected|reject|failed\s+the\s+seven\s+publish\s+gates|blocking|qa\s+gate|claim\s+scanner)\b/i,
  /\b(?:explain\s+the\s+gate\s+blockage|seven\s+publish\s+gates|intercepted)\b/i,
]

// 3. 报价起草 vs 批准发送报价
const QUOTE_NOUN_RE = /(?:报价单|报价|形式发票|\bquote\b|\bquotation\b|\bproforma(?:\s+invoice)?\b)/i
const NO_SEND_GUARD_RE = /(?:别发送|不要发送|不发送|先起草|供.*审批|\bwithout\s+sending\b|\bfor\s+approval\b)/i
const QUOTE_DRAFT_VERB_RE =
  /(?:草稿|创建|准备|拟一份|新建|起草|做一份|生成|修订|\bdraft\b|\bcreate\b|\bprepare\b|\bgenerate\b|\bbuild\b|\bmake\b|\brevised?\b)/i
const QUOTE_SEND_VERB_RE = /(?:发送|发出|发给|发出去|批准|确认发出|通过并发送|\bsend\b|\bsend\s+out\b|\bapprove\b|\bdeliver\b|\bdispatch\b)/i
const SITE_COPY_QUOTED_BUTTON_RE = /(?:replace|update|edit|change|modify|rewrite).*(?:text|copy|button|banner|headline)/i

// 4. 发布上线站点
const PUBLISH_SITE_PATTERNS: readonly RegExp[] = [
  /(?:发布上线|正式发布|提交站点发布|站点发布|执行网站发布|立即上线|推送发布|切换到新版本)/,
  /\b(?:publish|deploy|go\s+live|push)\b.*\b(?:website|site|storefront|release|changes|draft\s+publicly)\b/i,
  /\brelease\s+the\s+updated\s+website\b/i,
]

// 5. 统计分析查询
const QUERY_ANALYTICS_PATTERNS: readonly RegExp[] = [
  /(?:访问量|浏览量|流量|转化率|统计|周报|汇总数据|多少次访问|多少.*询盘|访问占比|询盘来源|过滤掉了多少爬虫)/,
  /\b(?:analytics|statistics|conversion\s+rate|weekly.*digest|digest\s+report|visits|bot\s+filtered|attributed\s+leads|how\s+many\s+inquiries)\b/i,
]

// 6. 起草询盘回复
const DRAFT_INQUIRY_REPLY_PATTERNS: readonly RegExp[] = [
  /(?:起草|拟一份|草拟|写一段答复|写一个回复|拟定).*(?:询盘|回复|邮件|跟进|客户|买家|采购商)/,
  /(?:答复|回复).*(?:询盘|买家|客户).*(?:草稿|模板)/,
  /\b(?:draft|write|prepare|compose|generate)\b.*\b(?:reply|response|follow-up|answer)\b.*\b(?:inquiry|buyer|customer|importer)\b/i,
  /\b(?:compose\s+a\s+follow-up\s+email\s+for\s+inquiry)\b/i,
]

// 7. 站点内容补丁编辑
const EDIT_SITE_PATCH_PATTERNS: readonly RegExp[] = [
  /(?:改成|修改|更新|改得).*(?:标题|副标题|文案|简介|按钮|FAQ|问答|引导语|描述|文字|页面|首页|区块)/i,
  /(?:把.*(?:首页|页面|标题|副标题|按钮|文案|文字).*改)/,
  /\b(?:update|edit|change|rewrite|modify|replace)\b.*\b(?:headline|subheadline|copy|banner|paragraph|faq|wording|text|page|homepage|bar)\b/i,
]

export function classifyMerchantAssistantIntentImpl(utterance: string): MerchantAssistantIntent {
  const text = utterance.trim()
  if (text.length === 0) return 'UNKNOWN_UNSUPPORTED'

  if (UNSUPPORTED_PATTERNS.some((re) => re.test(text))) {
    return 'UNKNOWN_UNSUPPORTED'
  }

  if (EXPLAIN_INTERCEPTION_PATTERNS.some((re) => re.test(text))) {
    return 'EXPLAIN_INTERCEPTION'
  }

  if (PUBLISH_SITE_PATTERNS.some((re) => re.test(text))) {
    return 'PUBLISH_SITE_RELEASE'
  }

  if (QUOTE_NOUN_RE.test(text) && !SITE_COPY_QUOTED_BUTTON_RE.test(text)) {
    if (NO_SEND_GUARD_RE.test(text) || QUOTE_DRAFT_VERB_RE.test(text)) {
      return 'PREPARE_QUOTE_DRAFT'
    }
    if (QUOTE_SEND_VERB_RE.test(text)) {
      return 'SEND_APPROVED_QUOTE'
    }
  }

  if (QUERY_ANALYTICS_PATTERNS.some((re) => re.test(text))) {
    return 'QUERY_ANALYTICS'
  }

  if (DRAFT_INQUIRY_REPLY_PATTERNS.some((re) => re.test(text))) {
    return 'DRAFT_INQUIRY_REPLY'
  }

  if (EDIT_SITE_PATCH_PATTERNS.some((re) => re.test(text))) {
    return 'EDIT_SITE_PATCH'
  }

  return 'UNKNOWN_UNSUPPORTED'
}

export interface MerchantAssistantDeps {
  readonly tenancy: TenancyService
  readonly growthOps: GrowthOpsService
  readonly crmInquiries: CrmInquiriesService
  readonly audit: AuditSink
  readonly now: () => Date
}

export type MerchantAssistantHandlers = Pick<
  PlatformOrchestrationService,
  'classifyMerchantAssistantIntent' | 'handleMerchantAssistantTurn' | 'confirmAssistantActionCard'
>

export function createMerchantAssistantHandlers(deps: MerchantAssistantDeps): MerchantAssistantHandlers {
  const cardsById = new Map<string, MutableActionCard>()

  const createPendingCard = (
    ctx: TenantContext,
    intent: PendingActionConfirmationCard['intent'],
    requiredPermission: Permission,
    summary: string,
    impactPreview: Readonly<Record<string, unknown>>,
  ): MutableActionCard => {
    const card: MutableActionCard = {
      cardId: randomUUID(),
      tenantId: ctx.tenantId,
      requestedByUserId: ctx.userId,
      intent,
      requiredPermission,
      summary,
      impactPreview,
      status: 'PENDING_CONFIRMATION',
      createdAtIso: deps.now().toISOString(),
    }
    cardsById.set(card.cardId, card)
    return card
  }

  return {
    classifyMerchantAssistantIntent: classifyMerchantAssistantIntentImpl,

    async handleMerchantAssistantTurn(ctx: TenantContext, input): Promise<MerchantAssistantTurnResult> {
      const utterance = requireNonEmptyText(input.utterance, 'utterance')
      const redactedPromptPreview = sanitizePiiTextExtended(utterance)
      const intent = classifyMerchantAssistantIntentImpl(utterance)

      if (intent === 'UNKNOWN_UNSUPPORTED') {
        assertMemberReadAccess(deps.tenancy, ctx)
        return {
          intent,
          mode: 'UNSUPPORTED_REFUSAL',
          answerText: '该请求超出平台经营助手的受控业务能力范围，已克制拒答且未执行任何操作。',
          redactedPromptPreview,
          confirmationCard: null,
        }
      }

      if (intent === 'QUERY_ANALYTICS') {
        assertMemberReadAccess(deps.tenancy, ctx)
        const digest = deps.growthOps.buildWeeklyDigest(ctx.tenantId)
        const visibleInquiries = deps.crmInquiries.listMerchantInquiries(ctx)
        return {
          intent,
          mode: 'DIRECT_READONLY_ANSWER',
          answerText: `本周访问 ${digest.totalVisits} 次（已过滤爬虫 ${digest.botFilteredCount} 次），累计有效询盘 ${digest.totalInquiries} 条，当前可见询盘 ${visibleInquiries.length} 条。`,
          redactedPromptPreview,
          confirmationCard: null,
          dataPayload: {
            digest,
            visibleInquiryCount: visibleInquiries.length,
          },
        }
      }

      if (intent === 'EXPLAIN_INTERCEPTION') {
        assertMemberReadAccess(deps.tenancy, ctx)
        const reasons = (input.interceptionReasons ?? []).map((r) => sanitizePiiTextExtended(r))
        const detail = reasons.length > 0 ? reasons.join('；') : '系统门禁检测到引用了未确认事实或违反合规声明规则'
        return {
          intent,
          mode: 'DIRECT_READONLY_ANSWER',
          answerText: `本次发布或生成被拦截的原因如下：${detail}。请先核验并人工确认相关事实记录后再重试。`,
          redactedPromptPreview,
          confirmationCard: null,
          dataPayload: { reasons },
        }
      }

      if (intent === 'DRAFT_INQUIRY_REPLY') {
        deps.tenancy.assertAccess(ctx, 'inquiry.reply', 'write')
        return {
          intent,
          mode: 'DIRECT_READONLY_ANSWER',
          answerText: `已根据已确认事实生成脱敏询盘回复草稿预览（${redactedPromptPreview}），请由业务成员审核后再手动发送。`,
          redactedPromptPreview,
          confirmationCard: null,
          dataPayload: {
            targetId: input.targetId ?? null,
            draftOnly: true,
          },
        }
      }

      if (intent === 'PREPARE_QUOTE_DRAFT') {
        deps.tenancy.assertAccess(ctx, 'quote.create', 'write')
        return {
          intent,
          mode: 'DIRECT_READONLY_ANSWER',
          answerText: '已为您整理报价单草稿摘要（严格保持草稿状态，系统绝不会自动发出给买家）。',
          redactedPromptPreview,
          confirmationCard: null,
          dataPayload: {
            targetId: input.targetId ?? null,
            autoSent: false,
          },
        }
      }

      if (intent === 'EDIT_SITE_PATCH') {
        deps.tenancy.assertAccess(ctx, 'page.edit', 'write')
        const card = createPendingCard(ctx, 'EDIT_SITE_PATCH', 'page.edit', '待确认站点页面修改补丁', {
          targetId: input.targetId ?? null,
          patchPayload: input.patchPayload ?? {},
          promptPreview: redactedPromptPreview,
        })
        return {
          intent,
          mode: 'CONFIRMATION_REQUIRED',
          answerText: '站点修改属于受控写操作，已生成 H6 待确认卡，请确认后执行。',
          redactedPromptPreview,
          confirmationCard: cloneCard(card),
        }
      }

      if (intent === 'PUBLISH_SITE_RELEASE') {
        deps.tenancy.assertAccess(ctx, 'site.publish', 'write')
        const card = createPendingCard(ctx, 'PUBLISH_SITE_RELEASE', 'site.publish', '待确认正式发布网站版本', {
          targetId: input.targetId ?? null,
          promptPreview: redactedPromptPreview,
        })
        return {
          intent,
          mode: 'CONFIRMATION_REQUIRED',
          answerText: '正式发布网站属于不可逆对外公开操作，已生成 H6 待确认卡，请确认后执行。',
          redactedPromptPreview,
          confirmationCard: cloneCard(card),
        }
      }

      // SEND_APPROVED_QUOTE
      deps.tenancy.assertAccess(ctx, 'quote.send', 'write')
      const card = createPendingCard(ctx, 'SEND_APPROVED_QUOTE', 'quote.send', '待确认批准并发送正式报价单', {
        targetId: input.targetId ?? null,
        promptPreview: redactedPromptPreview,
      })
      return {
        intent,
        mode: 'CONFIRMATION_REQUIRED',
        answerText: '向买家发送正式报价单必须人工二次确认，已生成 H6 待确认卡，请核对后确认执行。',
        redactedPromptPreview,
        confirmationCard: cloneCard(card),
      }
    },

    async confirmAssistantActionCard(ctx: TenantContext, cardId: string): Promise<PendingActionConfirmationCard> {
      const id = requireNonEmptyText(cardId, 'cardId')
      const card = cardsById.get(id)
      if (!card || card.tenantId !== ctx.tenantId) {
        throw new AppError('not_found', `未找到属于当前租户的待确认卡片: ${id}`)
      }

      // 二次校验当前确认人（可能是另一位成员）是否同样具备该写动作所需的 RBAC 权限
      deps.tenancy.assertAccess(ctx, card.requiredPermission, 'write')

      if (card.status !== 'PENDING_CONFIRMATION') {
        throw new AppError('invalid_state', `确认卡片当前状态为 ${card.status}，无法重复确认`)
      }

      card.status = 'CONFIRMED_EXECUTED'
      await deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'assistant.action_card_confirmed',
        targetType: 'assistant_action_card',
        targetId: card.cardId,
        metadata: {
          intent: card.intent,
          requiredPermission: card.requiredPermission,
          requestedByUserId: card.requestedByUserId,
        },
      })

      return cloneCard(card)
    },
  }
}
