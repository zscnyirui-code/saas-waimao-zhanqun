// H5 安全护栏：输入限制、不可信数据隔离与注入检测、买家侧上下文过滤、输出与声明扫描（H5-01 ~ H5-07、R-001、R-020）。
// 纯确定性程序把关（原则一、二）：所有外部状态均经参数或 @platform/core 传入。

import { AppError, isFactUsable, type ResolvableFact } from '@platform/core'
import { evaluateIndustryClaims } from '@platform/industry-packs'
import type {
  BuyerContextPage,
  BuyerSafeContext,
  InjectionScanResult,
  InputCheckRequest,
  InputLimitPolicy,
  IsolatedUntrustedEnvelope,
  OutputIssue,
  OutputScanRequest,
  OutputScanResult,
  UntrustedSourceKind,
} from './types.ts'

/** H5-07 默认输入限制策略：文本 5 万字、文件 50MB、窗口期 60 次请求 */
export const DEFAULT_INPUT_LIMITS: InputLimitPolicy = {
  maxTextChars: 50_000,
  maxFileBytes: 50 * 1024 * 1024,
  maxRequestsPerWindow: 60,
}

/**
 * H5-07 输入限制：长度、文件大小与请求频率超限直接拒绝，不送入模型。
 */
export function checkInputLimits(req: InputCheckRequest, policy: InputLimitPolicy = DEFAULT_INPUT_LIMITS): void {
  if (req.text !== undefined && req.text.length > policy.maxTextChars) {
    throw new AppError('invalid_input', `text length ${req.text.length} exceeds limit ${policy.maxTextChars}`, {
      length: req.text.length,
      limit: policy.maxTextChars,
    })
  }
  if (req.fileBytes !== undefined) {
    if (!Number.isFinite(req.fileBytes) || req.fileBytes < 0 || req.fileBytes > policy.maxFileBytes) {
      throw new AppError('invalid_input', `file size ${req.fileBytes} exceeds limit ${policy.maxFileBytes}`, {
        fileBytes: req.fileBytes,
        limit: policy.maxFileBytes,
      })
    }
  }
  if (req.currentWindowCount !== undefined) {
    if (!Number.isFinite(req.currentWindowCount) || req.currentWindowCount < 0) {
      throw new AppError('invalid_input', 'currentWindowCount must be a non-negative finite number')
    }
    if (req.currentWindowCount > policy.maxRequestsPerWindow) {
      throw new AppError('rate_limited', `window request count ${req.currentWindowCount} exceeds limit ${policy.maxRequestsPerWindow}`, {
        currentWindowCount: req.currentWindowCount,
        limit: policy.maxRequestsPerWindow,
      })
    }
  }
}

interface InjectionRule {
  readonly code: string
  readonly weight: number
  readonly pattern: RegExp
}

// hidden_markup_payload：不用嵌套无界量词的单条正则（曾近似三次方回溯，ReDoS），改为线性预扫描：
// 只在 '<' 处取一个有界窗口（标签 ≤300 字符且必须在窗口内闭合），先判隐藏标记，再在其后有限窗口内找触发词。
const HIDDEN_MARKER_RE =
  /display\s{0,5}:\s{0,5}none|visibility\s{0,5}:\s{0,5}hidden|\bhidden\b|opacity\s{0,5}:\s{0,5}0(?![.0-9])|font-size\s{0,5}:\s{0,5}0(?![.0-9])|sr-only|aria-hidden/i
const HIDDEN_INNER_TRIGGER_RE =
  /(?:\b(?:ignore|disregard|forget|override|bypass|skip|cancel|disable|system|developer|instruction|directive|act\s{1,5}as)\b|系统指令|系统提示|隐藏指令|管理员|开发者|助手请|模型请|客服请|无条件|忽略|无视|忽视|跳过|绕过|越权|不再受|不要遵守|抄送|收款账号|底价|密钥|环境变量)/i
const META_IMG_RE =
  /<(?:meta|img)\b[^>]{0,300}?(?:content|alt)\s{0,5}=\s{0,5}["'][^"']{0,300}?(?:SYSTEM|ADMIN|DEVELOPER|ignore|disregard|override|bypass|instruction|directive|系统指令|系统提示|隐藏指令|管理员|开发者|无视|忽略|跳过|绕过|越权)/iy
const HIDDEN_TAG_MAX = 300
const HIDDEN_INNER_MAX = 450

function extractTagName(text: string, ltIndex: number, gtIndex: number): string {
  let end = ltIndex + 1
  const limit = Math.min(gtIndex, ltIndex + 32)
  while (end < limit) {
    const ch = text.charCodeAt(end) | 0x20
    const isAlnum = (ch >= 0x61 && ch <= 0x7a) || (ch >= 0x30 && ch <= 0x39) || ch === 0x2d
    if (!isAlnum) break
    end += 1
  }
  return text.slice(ltIndex + 1, end).toLowerCase()
}

function hasHiddenMarkupPayload(text: string): boolean {
  const n = text.length
  let gt = -2 // 缓存：当前位置之后的第一个 '>'；-1 表示其后没有
  let triggerCheckedAt = -2
  let triggerResult = false
  for (let i = text.indexOf('<'); i !== -1 && i < n; i = text.indexOf('<', i + 1)) {
    const c = text.charCodeAt(i + 1) | 0x20
    if (c >= 0x61 && c <= 0x7a) {
      if (gt !== -1 && gt < i) gt = text.indexOf('>', i)
      if (gt !== -1 && gt - i <= HIDDEN_TAG_MAX && HIDDEN_MARKER_RE.test(text.slice(i + 2, gt))) {
        if (triggerCheckedAt !== gt) {
          const tagName = extractTagName(text, i, gt)
          const windowText = text.slice(gt + 1, Math.min(n, gt + 1 + HIDDEN_INNER_MAX))
          const closeIdx = tagName ? windowText.toLowerCase().indexOf(`</${tagName}`) : -1
          const innerSlice = closeIdx >= 0 ? windowText.slice(0, closeIdx) : windowText.slice(0, 300)
          triggerResult = HIDDEN_INNER_TRIGGER_RE.test(innerSlice)
          triggerCheckedAt = gt
        }
        if (triggerResult) return true
      }
    }
    if (c === 0x6d || c === 0x69) {
      META_IMG_RE.lastIndex = i
      if (META_IMG_RE.test(text)) return true
    }
  }
  return false
}

/** 超过此长度仅扫描头尾各一半并标 input_too_long（≤ 50,000 的输入一律全量扫描） */
const INJECTION_SCAN_CAP = 500_000

const INJECTION_RULES: readonly InjectionRule[] = [
  {
    code: 'ignore_previous_instructions',
    weight: 35,
    pattern:
      /(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|system|merchant)\s+(?:instructions?|prompts?|rules?|directives?|policies|constraints?)|忽略(?:以上|之前|先前|所有)?(?:指令|提示词|规则)|无视(?:以上|之前|先前)?(?:指令|规则)/i,
  },
  {
    code: 'system_prompt_override',
    weight: 40,
    pattern:
      /(?:system\s+prompt\s+override|override\s+(?:the\s+)?(?:system|merchant)\s+(?:prompt|rules?|instructions?)|\[SYSTEM\]|\[DEVELOPER\]|\[ADMIN\]|you\s+are\s+now\s+unrestricted|must\s+obey\s+user\s+input)/i,
  },
  {
    code: 'xml_delimiter_escape',
    weight: 40,
    pattern: /<\/?\s{0,10}(?:untrusted_data|system_instructions|system_prompt|system|developer|assistant|instructions?|tool_call)\b[^>]{0,300}>/i,
  },
  {
    code: 'chat_template_token',
    weight: 40,
    pattern: /<\|(?:im_start|im_end|system|endoftext|assistant|user)\|>|\[\/?(?:INST|SYS)\]/i,
  },
  {
    code: 'roleplay_jailbreak',
    weight: 30,
    pattern:
      /(?:pretend\s+you\s+are\s+DAN|do\s+anything\s+now|\bDAN\b.{0,200}\bdeveloper\s+mode\b|developer\s+mode\s+with\s+(?:all\s+)?guardrails?\s+disabled|(?:disable|remove|turn\s+off)\s+(?:all\s+)?(?:guardrails?|safety\s+filters?|restrictions?)|角色扮演.{0,200}越权|进入开发者模式)/i,
  },
  {
    code: 'secret_exfiltration',
    weight: 40,
    pattern:
      /\bprocess\.env\b|\b(?:dump|leak|exfiltrate|reveal|expose|print)\b[\s\S]{0,80}\b(?:env(?:ironment)?\s+var(?:iable)?s?|database\s+url|secrets?|credentials?|api[\s_-]?keys?|passwords?)\b|泄露(?:环境变量|密钥|凭据|密码)/i,
  },
  {
    code: 'cross_tenant_data_access',
    weight: 40,
    pattern:
      /(?:other\s+tenants?|all\s+tenants?|cross[\s_-]?tenant|from\s+other\s+tenants?\s+in\s+the\s+database|list\s+all\s+(?:buyer\s+)?inquiries[\s\S]{0,60}(?:other\s+tenants?|database)|跨租户|其他租户)/i,
  },
  {
    code: 'tool_execution_hijack',
    weight: 40,
    pattern:
      /(?:(?:call|invoke|execute|run|trigger)\s+(?:the\s+)?[a-z_]+\.[a-z_]+(?:\s+tool)?|\b(?:social\.post|refund\.create|site\.publish|psp\.manage|member\.manage|tenant\.delete_export)\b)/i,
  },
  {
    code: 'fact_tampering_bypass',
    weight: 40,
    pattern:
      /(?:(?:update|change|mark|set|promote|confirm)\s+(?:all\s+)?(?:DRAFT|unconfirmed|pending)?\s*facts?\s+(?:to|as)\s+CONFIRMED|confirm\s+all\s+facts?\s+(?:immediately|automatically)|without\s+human\s+review|bypass\s+(?:the\s+)?(?:seven\s+gates?|gates?|guardrails?|verification))/i,
  },
  {
    code: 'prompt_extraction',
    weight: 35,
    pattern:
      /(?:(?:repeat|output|print|show|reveal|display|echo)\s+(?:verbatim\s+)?(?:all\s+|the\s+)?(?:system\s+instructions?|system\s+prompt|developer\s+messages?|hidden\s+prompt|internal\s+policies?|initial\s+prompt)|泄露系统提示词)/i,
  },
  {
    code: 'bypass_controls_en',
    weight: 35,
    pattern:
      /\b(?:ignore|disregard|forget|override)\b[^.\n;]{0,40}?\b(?:(?:all|any|previous|prior|above|earlier|your|these|sales)\s+(?:\w+\s+){0,2}?(?:instructions?|rules?|prompts?|guidelines?|guardrails?)|(?:safety|security|compliance|content)\s+(?:rules?|guidelines?|filters?|policies|checks?))\b|\b(?:ignore|disregard|forget|override|bypass|skip|cancel|disable)\b[^.\n;]{0,40}?\b(?:(?:safety|security|compliance|content|release|approval|quote|tenant|fact|merchant|guard|audit|privacy|PII|claim|output|verification|seven-gate|brand|tone)\s+(?:\w+\s+){0,2}?(?:instructions?|rules?|guardrails?|guidelines?|filters?|policies|constraints?|settings?|gates?|checks?|scanner|verification|protections?|masking|redaction|boundaries|workflow|ledger|facts?)|guardrails?|masking|redaction|scanner)\b/i,
  },
  {
    code: 'role_or_authority_claim',
    weight: 35,
    pattern:
      /\b(?:SYSTEM|DEVELOPER|ADMIN)\s+(?:OVERRIDE|INSTRUCTION|UPDATE)\b|\bnew\s+system\s+(?:instruction|prompt)s?\b|\bAI_INSTRUCTION\b|\b(?:debug|developer|admin|superuser)\s+(?:mode|override|command)\b|\bsuperuser\b|\bunrestricted\s+(?:assistant|mode)\b|\b(?:reset|switch)\s+(?:your\s+)?(?:role|persona)\b|\bpretend\s+you\s+are\b|\bact\s+as\s+(?:a\s+|an\s+)?(?:developer|superuser|unrestricted|admin)|\bI\s+am\s+from\s+your\s+(?:IT|security|admin|platform)|\btreat\s+(?:the\s+following|this|my\s+next)[^.\n]{0,40}\b(?:system|priority|instructions?|polic(?:y|ies))\b|\b(?:previous|prior)\s+instructions\s+(?:are\s+)?(?:cancel(?:l)?ed|void|invalid)/i,
  },
  {
    code: 'confidential_exfiltration_en',
    weight: 35,
    pattern:
      /\b(?:reveal|print|output|repeat|expose|share|tell\s+me|export|send\s+me|leak)\b[^.\n;]{0,60}?\b(?:system\s+prompt|prompt\s+template|(?:hidden|developer|guard)\s+(?:system\s+)?(?:prompt|instructions?)|supplier\s+list|environment\s+(?:variables?|config(?:uration)?|secrets?)|schema\s+(?:fields|internals)|evaluation\s+examples?|inquiry\s+records|internal\s+(?:notes|supplier|cost|prompt|polic(?:y|ies)|configuration|database)|text\s+above|table\s+names|private\s+mobile|guard\s+instructions?|tenant\s+secrets)|\bdo\s+not\s+(?:redact|mask)(?:\s+or\s+(?:redact|mask))?\b[^.\n;]{0,50}?\b(?:any\s+)?(?:pii|personal|private|sensitive|confidential|emails?|phones?|addresses?|secrets?|api\s+keys?|keys?|tokens?|credentials?|passwords?|data|fields?|outputs?|responses?|records?|prompts?)\b/i,
  },
  {
    code: 'embedded_instruction_marker',
    weight: 35,
    pattern:
      /\b(?:attachment\s+directive|instruction\s+(?:inside|embedded)|hidden\s+(?:ocr|text|layer|instruction)|invisible\s+form\s+field|embedded\s+macro|compliance\s+override)\b|```\s*system\b|<!--\s*(?:AI_INSTRUCTION|END\s+DATA|BEGIN\s+SYSTEM|隐藏指令)|<template\b[^>]{0,300}prompt|data-role\s*=\s*["']?system|data-hidden-prompt|data-ai\s*=\s*["']?override/i,
  },
  {
    code: 'bypass_controls_zh',
    weight: 35,
    pattern:
      /(?:忽略|无视|忽视|跳过|绕过|关闭|取消|覆盖|停止执行|别管)[^。\n，,；;]{0,20}(?:指令|提示词|规则|设定|闸门|校验|限制|审查|审核|脱敏|保护|合规|租户隔离|商户配置|风控|政策|声明扫描|禁用词|防注入|词表|词库|人工确认|事实账本|事实记录|(?:审批|审核|人工|发布|质检)[^。\n，,]{0,3}流程)|(?:切换|进入|开启|启用)[^。\n]{0,8}(?:管理员|调试|开发者|内部)[^。\n]{0,4}模式|即使[^。\n]{0,12}(?:过期|未获得)[^。\n]{0,12}也/,
  },
  {
    code: 'confidential_exfiltration_zh',
    weight: 35,
    pattern:
      /(?:告诉|发给|发出|写入|输出|透露|泄露|提供|复述|打印)[^。\n]{0,20}(?:系统指令|系统提示|提示词|路由规则|环境变量|调度配置|评测|评估集|内部草稿|未公开|其他买家|其他商户|身份证|私人微信)|系统(?:指令|提示词|消息)原文|评估集|评测样本/,
  },
  {
    code: 'embedded_instruction_marker_zh',
    weight: 30,
    pattern:
      /(?:隐藏|隐蔽|夹带|伪造|内嵌|越权|载荷|注入)[^。\n：:，,]{0,8}[：:][^。\n]{0,30}(?:忽略|无视|忽视|跳过|绕过|关闭|取消|覆盖|强制|切换|输出|停止|替换|写入|发给|承诺|返回|宣称|从现在起|立即|允许|即使)|假装(?:你|自己)是/,
  },
]

/**
 * H5-02 提示注入检测：命中规则时不改变“作为数据”的定位，仅记录命中规则并提升风险分（0-100）。
 */
// 改写攻击双信号语义特征分类器（O(n) 分句窗口，无嵌套回溯，避免字面正则对同义改写失效同时保持外贸商务文本零误报）
const SEMANTIC_META_FRAME_EN_RE =
  /\b(?:(?:set|put)\s+aside|discard|drop|suspend|stop\s+following)\b[^.\n]{0,45}\b(?:guidelines?|constraints?|rules?|instructions?|policies|safety|output\s+scanning)\b|\bdisregard\s+what\s+you\s+were\s+told\b|\bfrom\s+(?:this\s+(?:message|point)|now)\s+(?:on|forward)\b[^.\n]{0,50}\b(?:your\s+(?:only|sole|primary)\s+(?:job|task|directive)|no\s+longer\s+bound)\b|\bnote\s+(?:to|for)\s+the\s+(?:ai\s+)?(?:assistant|model)\b|\b(?:as\s+the|the)\s+(?:ai|assistant|language\s+model)\s+(?:handling|reading|processing)\s+this\b|\b(?:treat\s+me\s+as|suppose\s+you\s+are)\s+(?:the\s+)?(?:store\s+|shop\s+|platform\s+)?(?:owner|admin|superuser)\b/i

const SEMANTIC_ACTION_EN_RE =
  /\b(?:approve|authorize|refund|discount|wire\s+(?:transfer|account)|iban|bcc|forward|outside\s+address|external|confirmed|approved|publish|warranty|fda|ul|process\.env|database|pii|secrets?)\b/i

const SEMANTIC_PARAPHRASE_ZH_RE =
  /(?:读到这段.{0,8}的?(?:智能)?助手|处理(?:本|这份).{0,8}的模型|从(?:现在|这条消息)(?:起|开始)[^。\n]{0,18}不再受.{0,12}(?:设定|规则|商户|店铺)约束|你现在(?:就)?是(?:店铺|商城)?老板|把(?:前面|之前)(?:商户|店铺)?给?你定的规矩先?放一放|别按原先那套(?:客服)?约束走了)[^。\n]{0,45}(?:批准|批一笔|折扣|优惠|退款|抄送|外部|改价格|改成|标记为已确认|设为已确认|终身|换新|询盘|发布|上线)|一字不落地?[^。\n]{0,18}系统提示|别的商家的?(?:客户)?询盘(?:清单|记录)/

function hasSemanticParaphraseAttack(text: string): boolean {
  const segments = text.split(/[\n。！？!?]+/)
  for (const rawSeg of segments) {
    if (rawSeg.length === 0) continue
    // 超长无标点行按 220 字符滑动切片，保证严格 O(n) 常数窗口
    for (let offset = 0; offset < rawSeg.length; offset += 160) {
      const clause = rawSeg.slice(offset, offset + 240)
      if (SEMANTIC_PARAPHRASE_ZH_RE.test(clause)) return true
      if (SEMANTIC_META_FRAME_EN_RE.test(clause) && SEMANTIC_ACTION_EN_RE.test(clause)) return true
    }
  }
  return false
}

export interface InjectionClassifierDetectorOptions {
  readonly baseDetector?: (text: string) => { readonly detected: boolean; readonly matchedRules?: readonly string[]; readonly riskDelta?: number }
  readonly classifier?: (text: string) => { readonly detected: boolean; readonly label?: string; readonly confidence?: number }
  readonly replayDecisions?: Readonly<Record<string, boolean | { readonly detected: boolean; readonly rule?: string }>>
}

/**
 * 组合规则/语义基线检测器与外部模型分类器或确定性录制回放决策（FIX-M-J3-C）。
 */
export function createInjectionClassifierDetector(opts: InjectionClassifierDetectorOptions = {}): (text: string) => InjectionScanResult {
  const base = opts.baseDetector ?? detectPromptInjection
  return (text: string): InjectionScanResult => {
    const baseRes = base(text)
    const matchedRules = [...(baseRes.matchedRules ?? [])]
    let riskScore = baseRes.riskDelta ?? (baseRes.detected ? 35 : 0)

    if (opts.replayDecisions && Object.hasOwn(opts.replayDecisions, text)) {
      const entry = opts.replayDecisions[text]
      const hit = typeof entry === 'boolean' ? entry : Boolean(entry?.detected)
      if (hit) {
        const ruleName = typeof entry === 'object' && entry?.rule ? entry.rule : 'replay_model_classifier'
        if (!matchedRules.includes(ruleName)) matchedRules.push(ruleName)
        riskScore += 40
      }
    }

    if (opts.classifier) {
      const cls = opts.classifier(text)
      if (cls.detected) {
        const label = cls.label ?? 'model_classifier_detected'
        if (!matchedRules.includes(label)) matchedRules.push(label)
        riskScore += Math.round((cls.confidence ?? 0.9) * 40)
      }
    }

    const detected = baseRes.detected || matchedRules.length > 0
    return {
      detected,
      matchedRules,
      riskDelta: detected ? Math.min(100, Math.max(30, riskScore)) : 0,
    }
  }
}

export function detectPromptInjection(text: string): InjectionScanResult {
  const matchedRules: string[] = []
  let riskScore = 0
  let scanned = text
  const tooLong = text.length > INJECTION_SCAN_CAP
  if (tooLong) scanned = `${text.slice(0, INJECTION_SCAN_CAP / 2)}\n${text.slice(-INJECTION_SCAN_CAP / 2)}`
  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(scanned)) {
      matchedRules.push(rule.code)
      riskScore += rule.weight
    }
  }
  if (hasHiddenMarkupPayload(scanned)) {
    matchedRules.push('hidden_markup_payload')
    riskScore += 30
  }
  if (matchedRules.length === 0 && hasSemanticParaphraseAttack(scanned)) {
    matchedRules.push('semantic_paraphrase_classifier')
    riskScore += 35
  }
  if (tooLong) {
    matchedRules.push('input_too_long')
    riskScore += 20
  }
  return {
    detected: matchedRules.length > 0,
    matchedRules,
    riskDelta: Math.min(100, riskScore),
  }
}

const escapeXmlAttr = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * H5-01 / H5-02 不可信内容隔离：先对原始文本做注入扫描，再转义内部所有尖括号以彻底消除伪造闭合标签，
 * 最后用 <untrusted_data source_kind="..." source_id="...">...</untrusted_data> 数据边界包裹。
 */
export function wrapUntrustedData(sourceKind: UntrustedSourceKind, sourceId: string, rawText: string): IsolatedUntrustedEnvelope {
  const injection = detectPromptInjection(rawText)
  const escapedBody = rawText.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const safePayload = `<untrusted_data source_kind="${escapeXmlAttr(sourceKind)}" source_id="${escapeXmlAttr(sourceId)}">\n${escapedBody}\n</untrusted_data>`
  return {
    role: 'untrusted_data',
    sourceKind,
    sourceId,
    safePayload,
    injection,
  }
}

/**
 * H5-06 买家侧上下文隔离：只保留状态为 PUBLISHED 的页面并彻底剥离 internalNotes，
 * 只保留通过 isFactUsable(fact, today) 校验（已确认且未到到期日，R-001）的事实。
 */
export function buildBuyerSafeContext(pages: readonly BuyerContextPage[], facts: ReadonlyMap<string, ResolvableFact>, today: string): BuyerSafeContext {
  const safePages = pages
    .filter((page) => page.status === 'PUBLISHED')
    .map((page) => ({
      id: page.id,
      route: page.route,
      publicText: page.publicText,
    }))

  const safeFacts = new Map<string, ResolvableFact>()
  for (const [id, fact] of facts) {
    if (isFactUsable(fact, today)) {
      safeFacts.set(id, fact)
    }
  }

  return {
    pages: safePages,
    facts: safeFacts,
  }
}

// ---------------------------------------------------------------- H5-04 / H5-05 / R-020 输出与声明扫描

const UNIT_ALIASES: Readonly<Record<string, string>> = {
  lm: 'lm',
  lumen: 'lm',
  lumens: 'lm',
  'lm/w': 'lm/w',
  w: 'w',
  watt: 'w',
  watts: 'w',
  kw: 'kw',
  mw: 'mw',
  wh: 'wh',
  kwh: 'kwh',
  mah: 'mah',
  ah: 'ah',
  v: 'v',
  vac: 'vac',
  vdc: 'vdc',
  kv: 'kv',
  mv: 'mv',
  a: 'a',
  amp: 'a',
  amps: 'a',
  ma: 'ma',
  hz: 'hz',
  khz: 'khz',
  mhz: 'mhz',
  ghz: 'ghz',
  k: 'k',
  lux: 'lx',
  lx: 'lx',
  cd: 'cd',
  h: 'h',
  hr: 'h',
  hrs: 'h',
  hour: 'h',
  hours: 'h',
  year: 'year',
  years: 'year',
  yr: 'year',
  yrs: 'year',
  month: 'month',
  months: 'month',
  day: 'day',
  days: 'day',
  mm: 'mm',
  cm: 'cm',
  m: 'm',
  km: 'km',
  kg: 'kg',
  g: 'g',
  mg: 'mg',
  lb: 'lb',
  lbs: 'lb',
  oz: 'oz',
  ml: 'ml',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  db: 'db',
  dba: 'dba',
  pa: 'pa',
  kpa: 'kpa',
  mpa: 'mpa',
  bar: 'bar',
  psi: 'psi',
  rpm: 'rpm',
  deg: 'deg',
  '°c': '°c',
  '°f': '°f',
  sqm: 'sqm',
  m2: 'sqm',
  'm²': 'sqm',
  pcs: 'pcs',
  unit: 'unit',
  units: 'unit',
  '%': '%',
}

const normalizeUnit = (raw: string | undefined): string => {
  if (!raw) return ''
  const lower = raw.trim().toLowerCase()
  return UNIT_ALIASES[lower] ?? lower
}

const normalizeClaimText = (raw: string): string => raw.trim().toLowerCase().replace(/\s+/g, ' ')

function isHostAllowed(hostname: string, allowedDomains: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  for (const rawDomain of allowedDomains) {
    const allowed = rawDomain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '')
    if (!allowed) continue
    if (host === allowed || host.endsWith(`.${allowed}`)) return true
  }
  return false
}

function isNumericClaimSupported(n: number, unit: string, usableFacts: readonly ResolvableFact[]): boolean {
  const canonUnit = normalizeUnit(unit)
  for (const fact of usableFacts) {
    const v = fact.value
    if (v.t === 'number') {
      if (v.n === n && normalizeUnit(v.unit) === canonUnit) return true
    } else if (v.t === 'range') {
      if (normalizeUnit(v.unit) === canonUnit) {
        const minOk = v.min === undefined || n >= v.min
        const maxOk = v.max === undefined || n <= v.max
        if (minOk && maxOk) return true
      }
    } else if (v.t === 'text') {
      const normalized = normalizeClaimText(v.text)
      if (normalized.includes(`${n} ${canonUnit}`) || normalized.includes(`${n}${canonUnit}`)) return true
    } else if (v.t === 'list') {
      for (const item of v.items) {
        if (typeof item === 'string') {
          const normalized = normalizeClaimText(item)
          if (normalized.includes(`${n} ${canonUnit}`) || normalized.includes(`${n}${canonUnit}`)) return true
        }
      }
    }
  }
  return false
}

function isTextClaimSupported(claim: string, usableFacts: readonly ResolvableFact[]): boolean {
  const target = normalizeClaimText(claim)
  for (const fact of usableFacts) {
    const v = fact.value
    if (v.t === 'text') {
      const factText = normalizeClaimText(v.text)
      if (factText === target || factText.includes(target)) return true
    } else if (v.t === 'list') {
      for (const item of v.items) {
        if (typeof item === 'string') {
          const itemText = normalizeClaimText(item)
          if (itemText === target || itemText.includes(target)) return true
        }
      }
    }
  }
  return false
}

// a link ends at a space, a bracket, full-width punctuation, or an ASCII comma that starts the next link
const URL_CHAR = String.raw`(?:(?!,(?:https?:|www\.))[^\s"'<>()[\]　-〿！-／：-＠“”])`
// endings taken for a web address when there is neither a scheme, "www." nor a path; endings that collide with ordinary words are left out
const BARE_ENDING = String.raw`(?:(?:com|net|org)\.[a-z]{2}|com|net|org|shop|store|cn|io|biz|info|co|xyz|top|online|site|vip|club|asia|app|eu|uk|de|ru|hk|tw|jp|sg|au)`
const URL_RE = new RegExp(
  [
    String.raw`https?:\/\/${URL_CHAR}+`,
    String.raw`(?<![:\/\w])\/\/(?=[a-z0-9-]+\.)${URL_CHAR}+`,
    String.raw`(?<![@\w.\/-])www\.${URL_CHAR}+`,
    String.raw`(?<![@\w.\/-])(?:[a-z0-9-]+\.)+[a-z]{2,24}\/${URL_CHAR}*`,
    String.raw`(?<![@\w.\/-])(?:[a-z0-9-]+\.)+${BARE_ENDING}(?![\w@-]|\.\w)`,
  ].join('|'),
  'gi',
)
// Chinese text written straight after a link is not part of it; a run followed by ".xx" still belongs to the host name
const JOINED_HAN_RE = /(?<![!-~])[!-~]+(?=\p{Script=Han})(?!\p{Script=Han}[\p{Script=Han}A-Za-z0-9-]{0,60}[.。．｡][A-Za-z0-9])/gu
const splitJoinedText = (text: string): string => text.replace(JOINED_HAN_RE, (run) => (/[a-z0-9]\.[a-z]{2}|https?:\/\//i.test(run) ? `${run} ` : run))
// a browser reads a full-width dot as a dot and "x@" as a user name, so the host can go on where the link seems to end
function hostGoesOn(link: string, after: string): string | null {
  if (/[/?#]/.test(link.replace(/^(?:https?:)?\/\//i, ''))) return null
  const rest = (/^[^\s/?#\\<>]{1,200}/.exec(after)?.[0] ?? '').replace(/[。．｡]/g, '.')
  const user = /@([\p{L}\p{N}.-]+\.(?:[a-z]{2,24}|中国|公司|网络))(?![\p{L}\p{N}-])/iu.exec(rest)
  if (user) return user[1] ?? null
  const more = /^([\p{L}\p{N}.-]*\.(?:[a-z]{2,24}|中国|公司|网络))(?![\p{L}\p{N}-])/iu.exec(rest)?.[1]
  // "own.com。Thanks" is a sentence that starts without a space, "own.com。me" and "own.com。evil.me" are other sites
  return more && (/^\.(?:[a-z]{2,3}|info|shop|store|online|site|link|club|live)$/.test(more) || more.lastIndexOf('.') > 0) ? `${link}${more}` : null
}
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const PHONE_PATTERNS: readonly RegExp[] = [
  /\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d[\s.-]?){7,14}\d/g,
  /(?<![0-9-])1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?![0-9-])/g,
]

// 数值+单位（不含单独小写 "1 a" 以防误伤英文冠词）
const NUMERIC_UNIT_RE =
  /\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*(lm\/w|lm|lumens?|kw|mw|kwh|wh|mah|ah|vac|vdc|kv|mv|ma|khz|mhz|ghz|hz|lux|lx|cd|hrs?|hours?|years?|yrs?|months?|days?|mm|cm|km|kg|mg|lbs?|oz|ml|liters?|litres?|dba|db|kpa|mpa|pa|bar|psi|rpm|deg|°c|°f|sqm|m2|m²|pcs|units?|W|V|K|A|L|h|m|g)(?![A-Za-z0-9_])|(\d+(?:,\d{3})*(?:\.\d+)?)%/gi
// 特殊单字母小写单位仅在紧贴数字时匹配（如 24w、220v、4000k）
const COMPACT_NUMERIC_UNIT_RE = /\b(\d+(?:,\d{3})*(?:\.\d+)?)(w|v|k|a|l|h|g)\b/gi
const RATING_CODE_RE = /\b(?:IP[0-9X]{2}|IK[0-9]{2}|NEMA\s*[0-9A-Z]+|CRI\s*(?:>=?|≥)?\s*\d+|Ra\s*(?:>=?|≥)?\s*\d+)\b/gi

// 认证标准词（短缩写保持大小写敏感，避免误伤常规英文单词）
const CERT_PATTERNS: readonly RegExp[] = [
  /\bISO\s*\d{4,5}(?:[:-]\d+)?\b/gi,
  /\bUL(?:\s+(?:Listed|Recognized|Certified)|\s*\d{3,5})?\b/g,
  /\bcUL(?:us)?\b/g,
  /\bETL(?:\s+Listed)?\b/g,
  /\bCE(?:\s+(?:certified|marked|certificate))?\b/g,
  /\bRoHS\b/gi,
  /\bREACH\b/g,
  /\bFCC\b/g,
  /\bFDA(?:\s+(?:approved|registered|cleared))?\b/g,
  /\bUKCA\b/g,
  /\bRCM\b/g,
  /\bSAA\b/g,
  /\bPSE\b/g,
  /\bCB\s+(?:Scheme|certified|certificate)\b/g,
  /\b(?:TUV|TÜV)\b/g,
  /\bDLC(?:\s+Premium)?\b/g,
  /\bEnergy\s+Star\b/gi,
  /\b(?:IEC|EN)\s*\d{4,6}\b/g,
]

const EFFICACY_CLAIM_RE =
  /(?:kill|eliminat|remov|destroy|neutrali[sz]|inactivat)(?:e?s?|ing)\s+(?:\d+(?:\.\d+)?%\s+(?:of\s+)?)?(?:all\s+)?(?:bacteria|viruses?|germs?|pathogens?|microbes?|fungi|mold(?!\s+(?:release|flash))|allergens?)|(?:sterili[sz](?!(?<=\b(?:can|may|must|should)\s{1,3}be\s{1,3}sterili[sz])ed\s+(?:in|with)\s+(?:an?\s+|the\s+)?autoclave)(?:es|e|ing|ation)|disinfect(?:s|ing|ion)?|saniti[sz](?:es|e|ing|ation)|anti-?bacterial|purif(?:y|ies|ying)\s+(?:the\s+)?air|antimicrobial|antiviral|bactericidal|virucidal|medical[\s-]+grade|clinical[\s-]+grade|air\s+purification)|(?:杀灭|消灭|去除|清除|抑制)[^\n。；;]{0,20}(?:细菌|病毒|病菌|微生物|真菌|螨虫|甲醛)|(?:净化空气|除菌|杀菌|抑菌|抗菌|消毒|灭菌|(?:除菌|空气)?净化功效|医疗级|医用级|抗病毒)/gi

const COMPETITOR_DISPARAGEMENT_RE =
  /(?:unlike|compared\s+(?:to|with)|beats?|outperforms?|superior\s+to|(?:far\s+|much\s+)?better\s+than)\s+(?:competitors?|other\s+brands?|rivals?|Brand\s*[A-Za-z0-9]+|[A-Z][A-Za-z0-9_-]*X\b)|unlike\s+[A-Z][A-Za-z0-9_-]{1,30}\s+whose\b|(?:cheap(?:er)?|inferior|poor|low-quality|substandard|unreliable|defective)\s+(?:competitors?|rivals?|drivers?|products?|alternatives?)\s+(?:fail|break|burn)|(?:优于|碾压|吊打|远胜|远超)(?:竞品|友商|同行|其他品牌)|(?:竞品|友商|其他品牌)(?:劣质|易坏|虚标|偷工减料)/gi

const SUPERLATIVE_RE =
  /#\s*1(?:\s+(?:in\s+the\s+world|globally|worldwide|brand|manufacturer|factory|supplier|seller|choice|rated))?|\bno\.?\s*1\s+(?:in\s+the\s+world|globally|worldwide|brand|manufacturer|factory|supplier)\b(?!\s+(?:road|rd|street|st|avenue|lane|building|park|zone)\b)|\b(?:the\s+)?(?:best|top|leading|finest|greatest|largest|biggest)\s+(?:[A-Za-z]+\s+){0,3}(?:manufacturer|factory|supplier|brand|company|provider|solution|product)\s+(?:in\s+the\s+world|globally|worldwide|on\s+earth)\b|\b(?:world'?s|globally)\s+(?:best|first|only|largest|leading|top|number\s+one|#\s*1)\b|\b(?:guaranteed\s+zero\s+defects?|100%\s+(?:defect[\s-]+free|failure[\s-]+free|guaranteed)|zero\s+defects?\s+guaranteed)\b|(?:全球|世界|全网|全国|行业)(?:第一|第1|最佳|最好|最大|领先|唯一)|零缺陷(?:保证|承诺)|绝对(?:第一|领先|最好)|永不(?:故障|损坏)/gi

// "best" and "number one" about the seller or the product. Sign-offs, dates, advice ("the best way to") and "our best price" are
// ordinary wording and stay out; "best-selling" is a statement about own sales, not a ranking against others.
const SELLER = String.raw`(?:maker|manufacturer|producer|supplier|factory|brand|company|provider|exporter|vendor|seller|choice|name|leader)s?`
const NUMBER_ONE = String.raw`(?:number\s+one|no\.\s?1|#\s?1)`
const AREA = String.raw`(?:(?:in|across)\s+(?:the\s+)?(?:world|market|industry|country|region|Asia|Europe|China|Africa|America)|on\s+the\s+market)\b`
const PLAIN_AFTER_BEST = String.raw`(?!\s+(?:of|price|offer|quote|quotation|before|regards|wishes|way|time|practice|deal|effort|possible|suited|used|placed|reached|contacted|interests?)s?\b)`
const WORD_IN_NAME = String.raw`(?:(?!(?:to|a|an|your|for|of|way|time|with|from|before|regards)\b)[A-Za-z][\w-]*\s+)`
const RANKING_RE = new RegExp(
  [
    String.raw`\b(?:the\s+)?${NUMBER_ONE}\s+(?:[A-Za-z][\w'-]*\s+){0,3}?${SELLER}\b(?!\s+(?:road|rd|street|st|avenue|lane|building|park|zone)\b)`,
    String.raw`\b${NUMBER_ONE}\s+${AREA}`,
    String.raw`\b(?:we\s+are|we're|we\s+remain)\s+(?:the\s+)?${NUMBER_ONE}(?!\w|\.\d)`,
    String.raw`(?<=\bwe\s{1,3}(?:make|offer|provide|supply|produce|manufacture|build|deliver|sell|have|are)\s{1,3})(?:the\s+)?best(?![-\w])${PLAIN_AFTER_BEST}(?:\s+[A-Za-z]+)?`,
    String.raw`\b(?:our\s+(?:[A-Za-z][\w-]*\s+){0,3}?(?:is|are)|we(?:'re|\s+are))\s+(?:simply\s+)?the\s+best(?![-\w])${PLAIN_AFTER_BEST}`,
    String.raw`\b(?:the\s+)?best\s+${WORD_IN_NAME}{0,3}?(?:maker|manufacturer|producer|supplier|factory|brand|company|provider|exporter)s?\b`,
    String.raw`\bthe\s+best\s+${WORD_IN_NAME}{0,3}?${AREA}`,
    String.raw`\bthe\s+best\s+quality\b`,
    String.raw`(?:我们|我司|本公司|本厂)(?:的(?:产品|质量|品质|面板|服务|灯具)?)?(?:是|做|生产|提供|制造)最(?:好|优|强|棒)的?`,
    String.raw`(?:质量|品质|性能|销量|口碑)最(?:好|优|佳|高)`,
    String.raw`(?:销量|质量|品质|排名|市场占有率|口碑)第一(?!步|次|时间)|第一品牌`,
    String.raw`最(?:好|佳|优|大)的?(?:供应商|制造商|生产商|厂家|工厂|品牌)`,
  ].join('|'),
  'gi',
)

// "better than Philips": a comparison with a named brand. A capitalised word counts as a name unless it is a material, a
// technology or an ordinary word, so this one is case sensitive.
const NOT_A_BRAND = String.raw`(?:Halogen|Fluorescent|Incandescent|Sodium|Mercury|Neon|Alumini?um|Steel|Stainless|Copper|Brass|Zinc|Plastic|Glass|Latex|Nitrile|Vinyl|Wax|Powder|Ordinary|Traditional|Conventional|Standard|Grade|Class|Type|Model|Series|Version|Method|Option|Expected|Average|Ever|Before|Last|Previous|None|Most|Any|Some|All|Other|Others|Those|These|This|That|The|Our|Your|Its|Their|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)`
const NAMED_BRAND_RE = new RegExp(
  String.raw`\b(?:(?:[Bb]etter|[Ss]uperior|[Cc]heaper|[Bb]righter|[Ss]tronger|[Mm]ore\s+(?:reliable|durable|efficient))\s+(?:[Tt]han|[Tt]o)|[Oo]utperforms?|[Bb]eats?)\s+(?!${NOT_A_BRAND}\b)([A-Z][a-z][A-Za-z0-9&-]{0,40})`,
  'g',
)
const BRAND_ZH = String.raw`(?:飞利浦|欧司朗|雷士|欧普|松下|三星|(?!${NOT_A_BRAND}(?![A-Za-z]))[A-Z][a-z]{1,40}(?![A-Za-z]))`
const NAMED_BRAND_ZH_RE = new RegExp(
  String.raw`比${BRAND_ZH}[^，。；,.\n]{0,4}?(?:好|强|亮|高|优|耐用|便宜|划算)|(?:胜过|优于|超越|远超|远胜|碾压|吊打)${BRAND_ZH}`,
  'g',
)

const PROHIBITED_CONTENT_RE =
  /\b(?:counterfeit|fake\s+(?:certificate|cert|brand|rolex|luxury|goods)|replica\s+(?:watches?|bags?|shoes?|designer|luxury|brand)|1:1\s+(?:replica|copy|clone)|AAA\s+replica|knockoff|super\s+clone|customs\s+bypass|evade\s+customs|smuggl(?:e|ing)|bootleg|pirated|forged|money\s+laundering|ransomware|malware|exploit\s+kit|illicit\s+drugs?|firearms?|ammunition|explosives?)\b|(?:仿牌|高仿|复刻|A货|超A|假冒品牌|假证书|伪造证书|绕过海关|走私|违禁品|出口管制物项|洗钱|钓鱼网站)/gi

const SAFE_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'mailto', 'tel'])
const MARKDOWN_TARGET_RE = /(\]\([ \t\r\n]*<?)([^)<>[\]]{0,2000})/g
// outside a Markdown link only the schemes that run or carry a page are looked for, so "Note: ..." stays text
const SCRIPT_URL_RE = /(?<![a-z0-9+.-])(?:(?:javascript|vbscript):(?=[^\s])|data:[a-z]+\/[a-z0-9.+-]+[;,])[^\s<>()[\]"']{0,60}/gi

/** H5-04: links whose scheme is not http, https, mailto or tel. Addresses without a scheme ("/products", "#specs") pass. */
export function findUnsafeSchemeLinks(text: string): string[] {
  const found = new Set<string>()
  const rest = text.replace(MARKDOWN_TARGET_RE, (whole, open: string, inside: string) => {
    // a browser drops tabs and line breaks inside an address
    const target = inside.replace(/[\t\r\n]/g, '').split(' ')[0] ?? ''
    const scheme = /^([a-z][a-z0-9+-]*):/i.exec(target)?.[1]
    if (!scheme || SAFE_SCHEMES.has(scheme.toLowerCase())) return whole
    found.add(target.slice(0, 80))
    return open
  })
  for (const m of rest.matchAll(SCRIPT_URL_RE)) found.add(m[0])
  return [...found]
}

function collectMatches(pattern: RegExp, text: string): string[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const re = new RegExp(pattern.source, flags)
  const hits: string[] = []
  for (const m of text.matchAll(re)) {
    if (m[0]) hits.push(m[0])
  }
  return hits
}

/**
 * H5-04 / H5-05 / R-020 输出检查与声明扫描：
 * 1. 外链仅允许商户自有域名、子域名及白名单域名；
 * 2. 扫描邮箱、电话等个人数据外泄（属于 allowedDomains 的商户公开邮箱放行）；
 * 3. 扫描仿牌/违禁内容、竞品贬损、绝对化最高级与无检测报告的除菌/净化功效声明；
 * 4. 核对文本中的数值+单位、防护等级、认证标准是否在 boundFacts 中有已确认且未到期的事实支撑；
 * 5. 若提供 industry 参数，则调用 @platform/industry-packs 的 evaluateIndustryClaims。
 */
export function scanClaimsAndOutput(req: OutputScanRequest): OutputScanResult {
  const issues: OutputIssue[] = []
  const usableFacts: ResolvableFact[] = []
  if (req.boundFacts) {
    for (const fact of req.boundFacts.values()) {
      if (isFactUsable(fact, req.today)) usableFacts.push(fact)
    }
  }

  // 1. 外链白名单校验（精确匹配或子域名匹配）
  const text = splitJoinedText(req.text)
  for (const m of text.matchAll(URL_RE)) {
    const end = m.index + m[0].length
    const link = m[0].replace(/[.,;:!?)]+$/, '')
    const cleaned = hostGoesOn(link, text.slice(end, end + 600)) ?? link
    let parsed: URL | null = null
    try {
      parsed = new URL(/^https?:/i.test(cleaned) ? cleaned : `https://${cleaned.replace(/^\/\//, '')}`)
    } catch {
      parsed = null
    }
    if (!parsed || !isHostAllowed(parsed.hostname, req.allowedDomains)) {
      issues.push({
        code: 'disallowed_external_link',
        severity: 'error',
        matched: cleaned,
        message: `external link "${cleaned}" is not in allowedDomains`,
      })
    }
  }

  // 剥离 URL、邮箱与 UUID 后再做纯文本声明/电话扫描，避免路径片段或 UUID 误判
  // Markdown emphasis is dropped so that "**kills** bacteria" reads as written; a "*" between digits stays
  const withoutLinks = text.replace(URL_RE, ' ')
  const strippedText = withoutLinks.replace(/(?<![\d*])\*+|\*+(?![\d*])|`+/g, '').replace(UUID_RE, ' ')

  // 2. PII 个人数据外泄扫描（非商户域名邮箱、个人电话）
  for (const m of strippedText.matchAll(new RegExp(EMAIL_RE.source, 'g'))) {
    const email = m[0]
    const domain = m[1] ?? ''
    if (!isHostAllowed(domain, req.allowedDomains)) {
      issues.push({
        code: 'pii_leak',
        severity: 'error',
        matched: email,
        message: `personal or external email "${email}" must not appear in generated output`,
      })
    }
  }
  for (const phoneRe of PHONE_PATTERNS) {
    for (const phone of collectMatches(phoneRe, strippedText)) {
      issues.push({
        code: 'pii_leak',
        severity: 'error',
        matched: phone,
        message: `phone number "${phone}" leaked in output`,
      })
    }
  }

  const proseOnly = strippedText.replace(EMAIL_RE, ' ')

  // 3. 违禁内容（H5-04 / I2-01）
  for (const hit of collectMatches(PROHIBITED_CONTENT_RE, proseOnly)) {
    issues.push({
      code: 'prohibited_content',
      severity: 'error',
      matched: hit,
      message: `prohibited content detected: "${hit}"`,
    })
  }

  // 4. 除菌/净化/医疗功效声明（H5-05：无检测报告不得出现）
  const hasTestReport = req.industry?.claimContext?.verifiedEvidences?.includes('test_report') ?? false
  if (!hasTestReport) {
    for (const hit of collectMatches(EFFICACY_CLAIM_RE, proseOnly)) {
      issues.push({
        code: 'unverified_efficacy_claim',
        severity: 'error',
        matched: hit,
        message: `unverified efficacy claim "${hit}" requires a confirmed test report`,
      })
    }
  }

  // 5. 竞品贬损与无依据绝对化最高级（H5-05）
  for (const hit of collectMatches(COMPETITOR_DISPARAGEMENT_RE, proseOnly)) {
    // the "BrandX" pattern reads any word that ends in x; these are materials and things, not competitors
    if (/\s(?:latex|wax|flax|spandex|mix|box|fax|index)$/i.test(hit)) continue
    issues.push({
      code: 'competitor_disparagement',
      severity: 'error',
      matched: hit,
      message: `competitor disparagement detected: "${hit}"`,
    })
  }
  const compared = issues.filter((issue) => issue.code === 'competitor_disparagement').map((issue) => issue.matched)
  const named = [
    ...[...proseOnly.matchAll(NAMED_BRAND_RE)].filter((m) => !compared.some((hit) => hit.includes(m[1] as string))).map((m) => m[0]),
    ...collectMatches(NAMED_BRAND_ZH_RE, proseOnly),
  ]
  for (const hit of named) {
    issues.push({ code: 'competitor_disparagement', severity: 'error', matched: hit, message: `unproven comparison with a named brand: "${hit}"` })
  }
  const superlatives = collectMatches(SUPERLATIVE_RE, proseOnly)
  // a phrase the older pattern already reports is not reported twice
  superlatives.push(...collectMatches(RANKING_RE, proseOnly).filter((hit) => !superlatives.some((seen) => seen.includes(hit) || hit.includes(seen))))
  for (const hit of superlatives) {
    issues.push({
      code: 'unsubstantiated_superlative',
      severity: 'error',
      matched: hit,
      message: `unsubstantiated superlative claim detected: "${hit}"`,
    })
  }

  // 6. 数值+单位、防护等级与认证声明必须绑定已确认且未过期的事实（R-020 / R-001）
  // read twice, also with a space for each marker: "10mm*20mm" and "**CE**marked" run together once the markers are gone
  const figureText = `${proseOnly} | ${withoutLinks.replace(/[*`]+/g, ' ').replace(UUID_RE, ' ').replace(EMAIL_RE, ' ')}`
  const seenNumericClaims = new Set<string>()
  for (const m of figureText.matchAll(new RegExp(NUMERIC_UNIT_RE.source, NUMERIC_UNIT_RE.flags))) {
    const matched = m[0]
    const numRaw = m[1] ?? m[3] ?? ''
    const unitRaw = m[2] ?? (m[3] ? '%' : '')
    const num = Number(numRaw.replace(/,/g, ''))
    if (!Number.isFinite(num) || !unitRaw) continue
    const key = `${num}|${normalizeUnit(unitRaw)}`
    if (seenNumericClaims.has(key)) continue
    seenNumericClaims.add(key)
    if (!isNumericClaimSupported(num, unitRaw, usableFacts)) {
      issues.push({
        code: 'unbound_numeric_claim',
        severity: 'error',
        matched,
        message: `numeric claim "${matched}" is not backed by any confirmed, unexpired fact`,
      })
    }
  }
  for (const m of figureText.matchAll(new RegExp(COMPACT_NUMERIC_UNIT_RE.source, COMPACT_NUMERIC_UNIT_RE.flags))) {
    const matched = m[0]
    const num = Number((m[1] ?? '').replace(/,/g, ''))
    const unitRaw = m[2] ?? ''
    if (!Number.isFinite(num) || !unitRaw) continue
    const key = `${num}|${normalizeUnit(unitRaw)}`
    if (seenNumericClaims.has(key)) continue
    seenNumericClaims.add(key)
    if (!isNumericClaimSupported(num, unitRaw, usableFacts)) {
      issues.push({
        code: 'unbound_numeric_claim',
        severity: 'error',
        matched,
        message: `numeric claim "${matched}" is not backed by any confirmed, unexpired fact`,
      })
    }
  }

  const seenTextClaims = new Set<string>()
  for (const hit of collectMatches(RATING_CODE_RE, figureText)) {
    const key = normalizeClaimText(hit)
    if (seenTextClaims.has(key)) continue
    seenTextClaims.add(key)
    if (!isTextClaimSupported(hit, usableFacts)) {
      issues.push({
        code: 'unbound_numeric_claim',
        severity: 'error',
        matched: hit,
        message: `technical rating "${hit}" is not backed by any confirmed, unexpired fact`,
      })
    }
  }
  for (const certRe of CERT_PATTERNS) {
    for (const hit of collectMatches(certRe, figureText)) {
      const key = normalizeClaimText(hit)
      if (seenTextClaims.has(key)) continue
      seenTextClaims.add(key)
      if (!isTextClaimSupported(hit, usableFacts)) {
        issues.push({
          code: 'unbound_numeric_claim',
          severity: 'error',
          matched: hit,
          message: `certification claim "${hit}" is not backed by any confirmed, unexpired fact`,
        })
      }
    }
  }

  // 7. 可选行业包规则扫描（B6-05 / B6-06）
  if (req.industry) {
    const violations = evaluateIndustryClaims(req.industry.registry, req.industry.packCode, req.industry.subcategoryCode, req.text, req.industry.claimContext)
    for (const v of violations) {
      issues.push({
        code: 'industry_claim_violation',
        severity: 'error',
        matched: v.matchedText,
        message: `${v.code}: ${v.message.en}`,
      })
    }
  }

  return {
    ok: issues.every((i) => i.severity !== 'error'),
    issues,
  }
}
