// DSN-AUTO 纯函数状态模型（SITE-GAP-AUDIT A6–A7 · 模块 H2 / H6 / D1-01 / D1-12）：
// - H6-01：严格仅提供 L0 / L1 / L2 三档自主度，严禁 L3 完全无人值守；
// - H6-02：回复询盘（reply_inquiry）锁定 L1、确认事实（confirm_fact）锁定 L0，TikTok 社媒发帖固定 L1；
// - H6-04：商户级“暂停全部自动化”一键挂起全部 L2 执行，恢复时保留各配方原本的 enabled 配置；
// - D1-01 / Figma DSN-AUTO（2309:3908..2311:4439）：商务邮箱锁定必填，数量/单位/目标价/目的港/买家类型支持必填/选填/隐藏切换与英/简/繁 390px 买家预览。

export const AUTONOMY_LEVELS = ['L0', 'L1', 'L2'] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export type AutomationActionKind = 'confirm_fact' | 'reply_inquiry' | 'social_post' | 'cert_expiry_site_sync' | 'buyer_auto_receipt'

export type BuiltinRecipeId = 'inquiry-2h-sla-reminder' | 'expo-14d-countdown-post' | 'cert-30d-expiry-badge' | 'buyer-instant-ack-receipt'

export type DsnAutoFieldKey = 'email' | 'quantity' | 'unit' | 'targetPrice' | 'destinationPort' | 'buyerType'
export type DsnAutoFieldMode = 'required' | 'optional' | 'hidden'
export type DsnAutoPreviewLocale = 'en' | 'zh-CN' | 'zh-TW'

export type AutomationGuardCode = 'l3_forbidden' | 'level_locked' | 'tiktok_fixed_l1' | 'email_locked_required' | 'unknown_recipe'

export interface AutomationRecipeDefinition {
  readonly id: BuiltinRecipeId
  readonly workflowId: 'W5' | 'W9' | 'W11'
  readonly actionKind: AutomationActionKind
  readonly defaultEnabled: boolean
  readonly defaultLevel: AutonomyLevel
  readonly allowedLevels: readonly AutonomyLevel[]
  readonly supportsChannelOverride?: boolean
}

export interface RecipeRuntimeConfig {
  readonly id: BuiltinRecipeId
  readonly enabled: boolean
  readonly level: AutonomyLevel
  readonly includeTiktokChannel: boolean
}

export interface DsnAutoFieldSpec {
  readonly key: DsnAutoFieldKey
  readonly lockedRequired: boolean
  readonly defaultMode: DsnAutoFieldMode
  readonly labels: Readonly<Record<DsnAutoPreviewLocale, string>>
  readonly placeholders: Readonly<Record<DsnAutoPreviewLocale, string>>
}

export interface AutomationWorkbenchState {
  readonly globalPaused: boolean
  readonly selectedRecipeId: BuiltinRecipeId
  readonly previewLocale: DsnAutoPreviewLocale
  readonly recipes: Readonly<Record<BuiltinRecipeId, RecipeRuntimeConfig>>
  readonly fieldModes: Readonly<Record<DsnAutoFieldKey, DsnAutoFieldMode>>
}

export interface AutomationTransitionResult {
  readonly ok: boolean
  readonly code?: AutomationGuardCode
  readonly state: AutomationWorkbenchState
}

export const BUILTIN_AUTOMATION_RECIPES: readonly AutomationRecipeDefinition[] = [
  {
    id: 'inquiry-2h-sla-reminder',
    workflowId: 'W5',
    actionKind: 'reply_inquiry',
    defaultEnabled: true,
    defaultLevel: 'L1',
    // H6-02：回复询盘固定 L1（AI 预填草稿与内部提醒，必须人工批准才发送买家）
    allowedLevels: ['L1'],
  },
  {
    id: 'expo-14d-countdown-post',
    workflowId: 'W11',
    actionKind: 'social_post',
    defaultEnabled: false,
    defaultLevel: 'L2',
    // H6-02：社媒发帖支持 L1 / L2（需常设授权），但 TikTok 渠道固定 L1
    allowedLevels: ['L1', 'L2'],
    supportsChannelOverride: true,
  },
  {
    id: 'cert-30d-expiry-badge',
    workflowId: 'W9',
    actionKind: 'cert_expiry_site_sync',
    defaultEnabled: true,
    defaultLevel: 'L1',
    // H6-02：证书到期撤下可由 L1 授权升为 L2
    allowedLevels: ['L1', 'L2'],
  },
  {
    id: 'buyer-instant-ack-receipt',
    workflowId: 'W5',
    actionKind: 'buyer_auto_receipt',
    defaultEnabled: true,
    defaultLevel: 'L2',
    // H6-02：给买家的自动回执默认 L2，可随时关闭
    allowedLevels: ['L2'],
  },
] as const

export const DSN_AUTO_FIELDS: readonly DsnAutoFieldSpec[] = [
  {
    key: 'email',
    lockedRequired: true,
    defaultMode: 'required',
    labels: {
      en: 'Business Email',
      'zh-CN': '商务邮箱',
      'zh-TW': '商務信箱',
    },
    placeholders: {
      en: 'buyer@company.example',
      'zh-CN': 'buyer@company.example',
      'zh-TW': 'buyer@company.example',
    },
  },
  {
    key: 'quantity',
    lockedRequired: false,
    defaultMode: 'optional',
    labels: {
      en: 'Order Quantity',
      'zh-CN': '预计采购数量',
      'zh-TW': '預計採購數量',
    },
    placeholders: {
      en: 'e.g. 2,000',
      'zh-CN': '例如 2,000',
      'zh-TW': '例如 2,000',
    },
  },
  {
    key: 'unit',
    lockedRequired: false,
    defaultMode: 'optional',
    labels: {
      en: 'Unit',
      'zh-CN': '计量单位',
      'zh-TW': '計量單位',
    },
    placeholders: {
      en: 'pcs / sets / cartons',
      'zh-CN': '件 / 套 / 箱',
      'zh-TW': '件 / 套 / 箱',
    },
  },
  {
    key: 'targetPrice',
    lockedRequired: false,
    defaultMode: 'optional',
    labels: {
      en: 'Target Unit Price (FOB)',
      'zh-CN': '目标单价（FOB）',
      'zh-TW': '目標單價（FOB）',
    },
    placeholders: {
      en: 'USD / unit',
      'zh-CN': 'USD / 件',
      'zh-TW': 'USD / 件',
    },
  },
  {
    key: 'destinationPort',
    lockedRequired: false,
    defaultMode: 'optional',
    labels: {
      en: 'Destination Port',
      'zh-CN': '目的港',
      'zh-TW': '目的港',
    },
    placeholders: {
      en: 'Rotterdam / Los Angeles',
      'zh-CN': '鹿特丹 / 洛杉矶',
      'zh-TW': '鹿特丹 / 洛杉磯',
    },
  },
  {
    key: 'buyerType',
    lockedRequired: false,
    defaultMode: 'optional',
    labels: {
      en: 'Buyer Business Type',
      'zh-CN': '买家类型',
      'zh-TW': '買家類型',
    },
    placeholders: {
      en: 'Distributor / Brand / Contractor',
      'zh-CN': '分销商 / 品牌方 / 工程商',
      'zh-TW': '分銷商 / 品牌方 / 工程商',
    },
  },
] as const

export const BUYER_PREVIEW_CHROME: Readonly<
  Record<
    DsnAutoPreviewLocale,
    {
      readonly formTitle: string
      readonly formLead: string
      readonly requiredLegend: string
      readonly optionalTag: string
      readonly submitCta: string
    }
  >
> = {
  en: {
    formTitle: 'Request Factory Quotation',
    formLead: 'Share your target specifications and order volume. Our export team replies directly by email.',
    requiredLegend: '* Required field',
    optionalTag: 'Optional',
    submitCta: 'Send Inquiry',
  },
  'zh-CN': {
    formTitle: '获取工厂报价方案',
    formLead: '填写目标规格与预计采购量，外贸团队将通过邮件与您对接。',
    requiredLegend: '* 为必填项',
    optionalTag: '选填',
    submitCta: '提交询盘',
  },
  'zh-TW': {
    formTitle: '取得工廠報價方案',
    formLead: '請填寫目標規格與預計採購量，外貿團隊將透過電子郵件與您對接。',
    requiredLegend: '* 為必填欄位',
    optionalTag: '選填',
    submitCta: '送出詢盤',
  },
}

const VALID_LEVEL_SET = new Set<string>(AUTONOMY_LEVELS)
const RECIPE_BY_ID = new Map<string, AutomationRecipeDefinition>(BUILTIN_AUTOMATION_RECIPES.map((r) => [r.id, r]))
const FIELD_BY_KEY = new Map<DsnAutoFieldKey, DsnAutoFieldSpec>(DSN_AUTO_FIELDS.map((f) => [f.key, f]))

export function createInitialAutomationWorkbenchState(opts?: {
  readonly initialPaused?: boolean
  readonly previewLocale?: DsnAutoPreviewLocale
}): AutomationWorkbenchState {
  const recipes = {} as Record<BuiltinRecipeId, RecipeRuntimeConfig>
  for (const def of BUILTIN_AUTOMATION_RECIPES) {
    recipes[def.id] = {
      id: def.id,
      enabled: def.defaultEnabled,
      level: def.defaultLevel,
      includeTiktokChannel: false,
    }
  }
  const fieldModes = {} as Record<DsnAutoFieldKey, DsnAutoFieldMode>
  for (const field of DSN_AUTO_FIELDS) {
    fieldModes[field.key] = field.defaultMode
  }
  return {
    globalPaused: opts?.initialPaused === true,
    selectedRecipeId: 'inquiry-2h-sla-reminder',
    previewLocale: opts?.previewLocale ?? 'en',
    recipes,
    fieldModes,
  }
}

export function toggleAutomationRecipe(state: AutomationWorkbenchState, recipeId: string, enabled?: boolean): AutomationTransitionResult {
  const def = RECIPE_BY_ID.get(recipeId)
  if (!def) {
    return { ok: false, code: 'unknown_recipe', state }
  }
  const current = state.recipes[def.id]
  const nextEnabled = typeof enabled === 'boolean' ? enabled : !current.enabled
  return {
    ok: true,
    state: {
      ...state,
      recipes: {
        ...state.recipes,
        [def.id]: {
          ...current,
          enabled: nextEnabled,
        },
      },
    },
  }
}

export function setRecipeAutonomyLevel(state: AutomationWorkbenchState, recipeId: string, level: AutonomyLevel, channel?: string): AutomationTransitionResult {
  const rawLevel = String(level ?? '')
  if (rawLevel === 'L3' || !VALID_LEVEL_SET.has(rawLevel)) {
    return { ok: false, code: 'l3_forbidden', state }
  }
  const def = RECIPE_BY_ID.get(recipeId)
  if (!def) {
    return { ok: false, code: 'unknown_recipe', state }
  }
  const normalizedChannel = typeof channel === 'string' ? channel.trim().toLowerCase() : ''
  const current = state.recipes[def.id]
  if (rawLevel === 'L2' && (normalizedChannel === 'tiktok' || current.includeTiktokChannel)) {
    return { ok: false, code: 'tiktok_fixed_l1', state }
  }
  if (!def.allowedLevels.includes(level)) {
    return { ok: false, code: 'level_locked', state }
  }
  return {
    ok: true,
    state: {
      ...state,
      recipes: {
        ...state.recipes,
        [def.id]: {
          ...current,
          level,
        },
      },
    },
  }
}

export function setGlobalAutomationPaused(state: AutomationWorkbenchState, paused: boolean): AutomationTransitionResult {
  return {
    ok: true,
    state: {
      ...state,
      globalPaused: Boolean(paused),
    },
  }
}

export function setDsnAutoFieldMode(state: AutomationWorkbenchState, fieldKey: DsnAutoFieldKey, mode: DsnAutoFieldMode): AutomationTransitionResult {
  const spec = FIELD_BY_KEY.get(fieldKey)
  if (!spec) {
    return { ok: false, state }
  }
  if (spec.lockedRequired && mode !== 'required') {
    return { ok: false, code: 'email_locked_required', state }
  }
  return {
    ok: true,
    state: {
      ...state,
      fieldModes: {
        ...state.fieldModes,
        [fieldKey]: mode,
      },
    },
  }
}
