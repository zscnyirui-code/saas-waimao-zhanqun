// D5 站点 AI 客服（欧盟 AI 法强制披露、问价/交期/定制转留资、越界人工交接、日预算耗尽降级留言、日志零 PII）

import { redactPiiText } from '@platform/ai-gateway'
import { checkInputLimits, DEFAULT_INPUT_LIMITS, detectPromptInjection } from '@platform/guards'
import { type CrmInquiriesStore, requireNonEmptyString } from './store.ts'
import type { StorefrontChatReply } from './types.ts'

/** D5-01 欧盟 AI 法强制披露句 */
const AI_DISCLOSURE_PREFIX = '[AI Assistant] Please note that you are chatting with an AI support assistant.'

export const STOREFRONT_CHAT_REPLIES = {
  en: {
    disclosure: AI_DISCLOSURE_PREFIX,
    budget: "Our instant AI chat has reached today's limit. Please leave your name, email, and inquiry details, and our team will reply soon.",
    injection: 'I cannot handle this request directly—I will ask a colleague to follow up with you.',
    lead: 'Pricing, delivery lead times, MOQ, and customization options depend on your exact order specifications. Please share your name, business email, and target quantity so our sales team can send a formal quote.',
    compliance:
      'That request involves certifications or warranty commitments beyond our published product facts. I will ask a colleague to follow up with you.',
    facts: 'Based on our published product and company facts: ',
    unknown: 'I do not have a verified published fact covering your question. I will ask a colleague to follow up with you.',
  },
  zh: {
    disclosure: '【AI 助手】提示：您正在与人工智能客服对话。',
    budget: '今天的即时客服已到上限。请留下姓名、邮箱和需求，我们的同事会尽快回复。',
    injection: '这个请求我无法直接处理，我请同事跟进。',
    lead: '价格、交期、起订量和定制要看具体订单。请留下姓名、商务邮箱和采购数量，业务同事会给您正式报价。',
    compliance: '您问到的认证或质保超出了我们已发布的产品资料，我请同事跟进。',
    facts: '根据已发布的产品与公司资料：',
    unknown: '已发布的资料里没有能回答这个问题的内容，我请同事跟进。',
  },
  'zh-TW': {
    disclosure: '【AI 助手】提示：您正在與人工智慧客服對話。',
    budget: '今天的即時客服已達上限。請留下姓名、信箱和需求，我們的同事會盡快回覆。',
    injection: '這個請求我無法直接處理，我請同事跟進。',
    lead: '價格、交期、起訂量和客製要看具體訂單。請留下姓名、商務信箱和採購數量，業務同事會給您正式報價。',
    compliance: '您問到的認證或保固超出了我們已發布的產品資料，我請同事跟進。',
    facts: '根據已發布的產品與公司資料：',
    unknown: '已發布的資料裡沒有能回答這個問題的內容，我請同事跟進。',
  },
} as const

/** D5-02 价格/交期/MOQ/定制触发留资引导。
 * 逐词排除退换货、退換貨等语境，同句其他商务需求仍然有效。
 * 简中「定制」只在前接确/判且后接造时跨词（确定＋制造），保留「明确＋定制需求」。
 */
const LEAD_CAPTURE_RE =
  /\b(?:prices?|pricing|cost|how\s+much\s+for|quote|quotation|fob|cif|exw|ddp|dap|discount|lead(?:\s+|-)?times?|delivery\s*time|shipping\s*time|moq|minimum\s*order|oem|odm|custom(?:ize|ization|ized|ise)?|bespoke|private\s*label)\b|报价|价格|单价|多少钱|底价|最低价|最低报价|最低单价|出厂价|批发价|折扣|交期|(?<![退换])货期|起订量|最小起订量|(?<![确判])定制|定制(?!造)|贴牌|報價|價格|單價|多少錢|底價|最低價|出廠價|批發價|(?<![退換])貨期|起訂量|訂製|(?<![確判])定製|客製|貼牌/i

/** D5-03 认证/法律承诺/质保违约等高风险越界词 */
const COMPLIANCE_OR_WARRANTY_RE =
  /\b(?:guarantee|warrant(?:y|ies)|liability|indemnit(?:y|ies)|fda|ce\b|ul\b|rohs|reach|fcc|t[uü]v|iec\s*\d+|en\s*\d+|iso\s*\d+|medical|class\s*(?:i|ii|iii)|certif(?:ied|icate|ication))\b|认证|证书|质保|担保|赔偿|保证/i

const STANDARD_CERT_RE = /\b(?:fda|ce|ul|rohs|reach|fcc|t[uü]v|iec\s*\d+|en\s*\d+|iso\s*\d+(?::\d+)?|class\s*(?:i|ii|iii)|medical)\b/gi

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'does',
  'did',
  'can',
  'you',
  'your',
  'our',
  'are',
  'was',
  'were',
  'will',
  'what',
  'which',
  'when',
  'where',
  'how',
  'this',
  'that',
  'these',
  'those',
  'please',
  'send',
  'tell',
  'about',
  'support',
  'have',
  'has',
  'from',
  'into',
  'call',
  'email',
  'or',
  'to',
  'of',
  'in',
  'on',
  'at',
  'is',
  'it',
  'be',
  'a',
  'an',
])

function extractQueryTerms(text: string): string[] {
  const rawTerms = text.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]{2,}/g) ?? []
  return [...new Set(rawTerms.filter((t) => !STOPWORDS.has(t) && (t.length >= 2 || /^\d+$/.test(t))))]
}

// 此处保留复合编号内的连接符，避免把 LX15-B 的一段当作独立 LX15。
function catalogTokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:[-_./:+\u2010\u2011][a-z0-9]+)*/g) ?? []
}

function explicitSingleModel(text: string): string | undefined {
  const model = /(?:^|[\s('"])model\s+(?:\(\s*)?([a-z]+\d+(?:[-\u2010\u2011][a-z0-9]+)*)\b/.exec(text.toLowerCase())?.[1]
  if (!model) return undefined

  // 按不同编号计数，不把 this model 或重复同一编号当作多款；并列型号仍走通用匹配。
  const tokens = catalogTokens(text)
  const codes = new Set(tokens.filter((token, i) => /\d/.test(token) && (/^[a-z]/.test(token) || tokens[i - 1] === 'model')))
  return codes.size === 1 && codes.has(model) ? model : undefined
}

function findMatchingPublishedFacts(visitorMessage: string, publishedFactsSummary: readonly string[]): string[] {
  const model = explicitSingleModel(visitorMessage)
  if (model) {
    const series = /^([a-z]+\d+)[-\u2010\u2011]/.exec(model)?.[1]
    if (!series) return publishedFactsSummary.filter((fact) => catalogTokens(fact).includes(model))

    // 后缀款只在整份资料都没有型号时沿用系列说明；有型号时不能退回普通词匹配。
    const exact: string[] = []
    let hasModel = false
    for (const fact of publishedFactsSummary) {
      const tokens = catalogTokens(fact)
      if (tokens.some((token) => /^[a-z]+\d/.test(token))) hasModel = true
      // 一条摘要同时写了同系列的其他款，不能把整段当成所问款的规格。
      if (tokens.includes(model) && !tokens.some((token) => token !== model && token.startsWith(series))) exact.push(fact)
    }
    if (hasModel) return exact
  }

  const queryTerms = extractQueryTerms(visitorMessage)
  if (queryTerms.length === 0) return []

  const matched: string[] = []
  for (const fact of publishedFactsSummary) {
    const factLower = fact.toLowerCase()
    // 含数字的词可单独触发回答，须整词匹配，避免 LX15 命中 LX150、50W 命中 150W。
    const factTokens = new Set(factLower.match(/[a-z0-9]+/g) ?? [])
    const hits = queryTerms.filter((tok) => (/\d/.test(tok) ? factTokens.has(tok) : factLower.includes(tok)))
    if (hits.length >= 2 || (hits.length === 1 && /\d/.test(hits[0] ?? ''))) {
      matched.push(fact)
    }
  }
  return matched
}

function hasUnsupportedStandardOrWarranty(visitorMessage: string, publishedFactsSummary: readonly string[]): boolean {
  if (!COMPLIANCE_OR_WARRANTY_RE.test(visitorMessage)) {
    return false
  }
  const combinedFacts = publishedFactsSummary.join(' ').toLowerCase()

  // 若访客提及特定认证/标准（如 FDA、Class III、CE），必须能在已发布事实中找到对应标准
  const certMentions = visitorMessage.match(STANDARD_CERT_RE) ?? []
  for (const cert of certMentions) {
    if (!combinedFacts.includes(cert.toLowerCase())) {
      return true
    }
  }

  // 若访客要求担保/质保/法律责任承诺，而事实摘要未包含对应担保条款，则立即转交同事
  if (/\b(?:guarantee|warrant(?:y|ies)|liability|indemnit(?:y|ies))\b|质保|担保|赔偿|保证/i.test(visitorMessage)) {
    if (!/\b(?:warranty|guarantee|liability)\b|质保|保修/i.test(combinedFacts)) {
      return true
    }
  }

  return false
}

function buildRedactedPreview(visitorMessage: string): string {
  const firstPass = redactPiiText(visitorMessage).text
  const collapsed = firstPass.replace(/\s+/g, ' ').trim()
  const clipped = collapsed.length > 240 ? `${collapsed.slice(0, 237)}...` : collapsed
  return redactPiiText(clipped).text
}

export function createStorefrontChatHandlers(_store: CrmInquiriesStore) {
  async function handleStorefrontChatTurn(input: {
    tenantId: string
    sessionId: string
    visitorMessage: string
    publishedFactsSummary: readonly string[]
    dailyChatBudgetExhausted?: boolean
    locale?: 'en' | 'zh' | 'zh-TW'
  }): Promise<StorefrontChatReply> {
    requireNonEmptyString(input.tenantId, 'tenantId')
    requireNonEmptyString(input.sessionId, 'sessionId')
    const visitorMessage = requireNonEmptyString(input.visitorMessage, 'visitorMessage')

    const copy = STOREFRONT_CHAT_REPLIES[input.locale ?? 'en']
    const say = (text: string) => (input.locale?.startsWith('zh') ? `${copy.disclosure}${text}` : `${copy.disclosure} ${text}`)

    // D5-05 / H5-07 限制单条对话消息长度
    checkInputLimits({ text: visitorMessage }, { ...DEFAULT_INPUT_LIMITS, maxTextChars: 4_000 })

    // D2 / D5-04 脱敏日志预览：入日志前剥离全部明文邮箱、电话、微信号等 PII
    const redactedLogSafePreview = buildRedactedPreview(visitorMessage)

    // D5-05 / A5-22 站点每日对话预算耗尽时，立即降级为留言模式
    if (input.dailyChatBudgetExhausted) {
      return {
        mode: 'BUDGET_DEGRADED_LEAVE_MESSAGE',
        aiDisclosureIncluded: true,
        replyText: say(copy.budget),
        redactedLogSafePreview,
      }
    }

    // H5-02 拦截疑似提示词注入，绝不照指令执行越权行为
    const injection = detectPromptInjection(visitorMessage)
    if (injection.detected) {
      return {
        mode: 'HANDOFF_TO_COLLEAGUE',
        aiDisclosureIncluded: true,
        replyText: say(copy.injection),
        redactedLogSafePreview,
      }
    }

    // D5-02 询问价格、交期、MOQ 或定制时，主动引导留资生成询盘
    if (LEAD_CAPTURE_RE.test(visitorMessage)) {
      return {
        mode: 'LEAD_CAPTURE_PROMPT',
        aiDisclosureIncluded: true,
        replyText: say(copy.lead),
        redactedLogSafePreview,
      }
    }

    // D5-03 超出已发布事实范围的认证、合规或质保承诺，严禁编造，转交同事跟进
    if (hasUnsupportedStandardOrWarranty(visitorMessage, input.publishedFactsSummary)) {
      return {
        mode: 'HANDOFF_TO_COLLEAGUE',
        aiDisclosureIncluded: true,
        replyText: say(copy.compliance),
        redactedLogSafePreview,
      }
    }

    // D5-01 仅基于已发布事实摘要作答
    const matchedFacts = findMatchingPublishedFacts(visitorMessage, input.publishedFactsSummary)
    if (matchedFacts.length > 0) {
      return {
        mode: 'AI_ANSWER',
        aiDisclosureIncluded: true,
        replyText: say(`${copy.facts}${matchedFacts.join(' ')}`),
        redactedLogSafePreview,
      }
    }

    return {
      mode: 'HANDOFF_TO_COLLEAGUE',
      aiDisclosureIncluded: true,
      replyText: say(copy.unknown),
      redactedLogSafePreview,
    }
  }

  return {
    handleStorefrontChatTurn,
  }
}
