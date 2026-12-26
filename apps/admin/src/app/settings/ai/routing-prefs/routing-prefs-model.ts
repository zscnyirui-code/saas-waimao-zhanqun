// 纯同构领域模型（无 'use client'，供服务端 RSC 与客户端工作台共用）：
// 覆盖七类核心任务路由偏好矩阵、无损 BigInt 最小货币单位月预算解析与格式化、建站连续性硬拦截守卫、未开通密钥诚实降级与 36 位 UUID 脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'

export const AI_ROUTING_API_ENDPOINTS = {
  routes: '/api/merchant/ai/routes',
  budgets: '/api/merchant/ai/budgets',
} as const

export const AI_ROUTING_TASK_KEYS = [
  'inquiry_reply',
  'multilingual_translation',
  'site_generation',
  'social_content',
  'doc_parsing',
  'live_chat_cs',
  'weekly_report',
] as const

export type AiRoutingTaskKey = (typeof AI_ROUTING_TASK_KEYS)[number]

export const AI_ROUTING_PREFS = ['quality', 'balanced', 'cost_saver', 'pinned_model'] as const
export type AiRoutingPreference = (typeof AI_ROUTING_PREFS)[number]

export const AI_ROUTE_STATES = ['normal', 'nearing_cap', 'blocked', 'fallback_unavailable'] as const
export type AiRouteState = (typeof AI_ROUTE_STATES)[number]

export const AI_OVER_CAP_ACTIONS = ['downgrade', 'block'] as const
export type AiOverCapAction = (typeof AI_OVER_CAP_ACTIONS)[number]

export type AppliedActionCopyKey = 'blocked' | 'autoDowngraded' | 'nearingCap' | 'fallbackUnavailable' | 'normalPlatformDefault' | 'normalActive'

export interface PinnedModelOption {
  readonly id: string
  readonly label: string
  readonly tier: 'flagship' | 'balanced' | 'economy'
}

export const PINNED_MODEL_CATALOG: readonly PinnedModelOption[] = [
  { id: 'qwen-max-enterprise-sg', label: 'Qwen-Max-Enterprise (SG)', tier: 'flagship' },
  { id: 'mistral-large-eu', label: 'Mistral-Large-Enterprise (EU)', tier: 'flagship' },
  { id: 'qwen-plus-intl-sg', label: 'Qwen-Plus-Intl (SG)', tier: 'balanced' },
  { id: 'qwen-turbo-intl-sg', label: 'Qwen-Turbo-Intl (SG)', tier: 'economy' },
] as const

export const MAX_MONTHLY_CAP_FEN = 99_999_999_999_999_99n

const RAW_UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const READONLY_ROLES = new Set(['viewer', 'readonly', 'read_only', 'finance', 'auditor', 'sales', 'guest'])

export interface RoutingWorkspaceSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly scopeKey: string
}

export interface AiTaskRouteItem {
  readonly taskKey: AiRoutingTaskKey
  readonly preference: AiRoutingPreference
  readonly pinnedModelId: string | null
  readonly effectiveModelLabel: string | null
  readonly fallbackModelLabel: string | null
  readonly monthlyCapFen: bigint
  readonly usedThisMonthFen: bigint
  readonly overCapAction: AiOverCapAction
  readonly allowHardBlock: boolean
  readonly routeState: AiRouteState
  readonly primaryModelAvailable: boolean
  /** Said by the server. Left out means it did not say, and the task is treated as supported. */
  readonly routingSupported?: boolean | undefined
  readonly budgetSupported?: boolean | undefined
  readonly pinnableModels?: readonly { readonly id: string; readonly label: string }[] | undefined
  readonly unavailablePreferences?: readonly AiRoutingPreference[] | undefined
  /** Why no model, or not the stored one, can be used for this task */
  readonly modelNotice?: 'none_callable' | 'pinned_not_callable' | null | undefined
}

export interface AiRoutingWorkbenchSnapshot {
  readonly providerKeysConfigured: boolean
  readonly canManageRoutes: boolean
  readonly actorRole: string
  readonly billingCycle: string
  readonly updatedAtIso: string | null
  readonly receiptRef: string | null
  readonly tasks: readonly AiTaskRouteItem[]
  /** Wallet currency; null while no wallet is opened, left out when the server did not say */
  readonly currency?: string | null | undefined
  readonly walletOpened?: boolean | undefined
  /** This role may not see wallet figures, so no caps or spend were read */
  readonly budgetsHidden?: boolean | undefined
  /** This role reads budgets but may not change them */
  readonly budgetsReadOnly?: boolean | undefined
}

export interface AiTaskRouteDraft {
  readonly taskKey: AiRoutingTaskKey
  readonly preference: AiRoutingPreference
  readonly pinnedModelId: string
  readonly monthlyCapInput: string
  readonly overCapAction: AiOverCapAction
}

export interface SerializedTaskRouteUpdate {
  readonly taskKey: AiRoutingTaskKey
  readonly preference?: AiRoutingPreference
  readonly pinnedModelId?: string | null
  readonly monthlyCapFen?: string
  readonly overCapAction?: AiOverCapAction
}

/** Same ceiling as the server, in minor units */
const SERVER_MAX_CAP = 1_000_000_000n

export type CnyParseResult =
  | { readonly ok: true; readonly fen: bigint }
  | { readonly ok: false; readonly reason: 'EMPTY' | 'NEGATIVE' | 'INVALID_FORMAT' | 'OVER_MAX' }

export type RoutingFetchClient = (input: string, init?: RequestInit) => Promise<Response>

/** Shown before anything is loaded: no caps, no usage, no chosen model. */
const EMPTY_TASK = { preference: 'balanced', monthlyCapFen: 0n, usedThisMonthFen: 0n, overCapAction: 'downgrade' } as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isRoutingTaskKey(raw: unknown): raw is AiRoutingTaskKey {
  return typeof raw === 'string' && (AI_ROUTING_TASK_KEYS as readonly string[]).includes(raw)
}

function isRoutingPreference(raw: unknown): raw is AiRoutingPreference {
  return typeof raw === 'string' && (AI_ROUTING_PREFS as readonly string[]).includes(raw)
}

function isRouteState(raw: unknown): raw is AiRouteState {
  return typeof raw === 'string' && (AI_ROUTE_STATES as readonly string[]).includes(raw)
}

function fnv1aHex32(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toMaskedShortRef(rawId: string, prefix: 'WS' | 'OP' | 'RT' = 'WS'): string {
  const trimmed = rawId.trim()
  if (!trimmed) return `${prefix}-00000000`
  const h1 = fnv1aHex32(trimmed, 0x811c9dc5).slice(0, 4)
  const h2 = fnv1aHex32(trimmed, 0x9e3779b9).slice(0, 4)
  return `${prefix}-${h1}${h2}`
}

export function redactRawUuids(value: string, prefix: 'WS' | 'OP' | 'RT' = 'RT'): string {
  if (!value) return ''
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toMaskedShortRef(matched, prefix))
}

export function buildRoutingWorkspaceSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly locale?: EnabledAdminLocale
}): RoutingWorkspaceSummary {
  const workspaceRef = toMaskedShortRef(input.rawTenantId, 'WS')
  const operatorRef = toMaskedShortRef(input.rawUserId, 'OP')
  const localeSuffix = input.locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceRef,
    operatorRef,
    scopeKey: `${workspaceRef}:${operatorRef}:${localeSuffix}`,
  }
}

/** 建站类核心任务（site_generation）受站点连续性保护，默认策略严禁超预算硬拦截，仅允许自动降级。 */
export function allowsHardBlock(taskKey: AiRoutingTaskKey, policyOverride?: boolean): boolean {
  if (taskKey === 'site_generation') {
    return policyOverride === true
  }
  return policyOverride !== false
}

export function getSupportedOverCapActions(taskKey: AiRoutingTaskKey, policyOverride?: boolean): readonly AiOverCapAction[] {
  return allowsHardBlock(taskKey, policyOverride) ? ['downgrade', 'block'] : ['downgrade']
}

export function normalizeOverCapAction(taskKey: AiRoutingTaskKey, rawAction: unknown, policyOverride?: boolean): AiOverCapAction {
  if (!allowsHardBlock(taskKey, policyOverride)) {
    return 'downgrade'
  }
  return rawAction === 'block' ? 'block' : 'downgrade'
}

export function currencyDecimals(currency: string | null | undefined): 0 | 2 {
  return currency === 'VND' ? 0 : 2
}

export function parseCnyInputToFen(rawInput: string, decimals: 0 | 2 = 2): CnyParseResult {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return { ok: false, reason: 'EMPTY' }
  }
  const withoutCurrency = trimmed.replace(/^(?:CNY|¥|￥)\s*/i, '').trim()
  if (!withoutCurrency) {
    return { ok: false, reason: 'EMPTY' }
  }
  if (withoutCurrency.startsWith('-')) {
    return { ok: false, reason: 'NEGATIVE' }
  }
  const normalized = withoutCurrency.replace(/,/g, '')
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized)
  if (!match) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  const wholePart = BigInt(match[1] ?? '0')
  const fracPart = BigInt((match[2] ?? '').padEnd(2, '0'))
  if (decimals === 0 && match[2] !== undefined) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  const fen = decimals === 0 ? wholePart : wholePart * 100n + fracPart
  if (fen > MAX_MONTHLY_CAP_FEN) {
    return { ok: false, reason: 'OVER_MAX' }
  }
  return { ok: true, fen }
}

export function parseFenValue(raw: unknown, fallbackFen = 0n): bigint {
  if (typeof raw === 'bigint') {
    return raw >= 0n && raw <= MAX_MONTHLY_CAP_FEN ? raw : fallbackFen
  }
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw >= 0) {
      const asBig = BigInt(raw)
      return asBig <= MAX_MONTHLY_CAP_FEN ? asBig : fallbackFen
    }
    return fallbackFen
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      const asBig = BigInt(trimmed)
      return asBig <= MAX_MONTHLY_CAP_FEN ? asBig : fallbackFen
    }
    const parsedYuan = parseCnyInputToFen(trimmed)
    if (parsedYuan.ok) return parsedYuan.fen
  }
  return fallbackFen
}

/** 无损 BigInt 分值格式化为规范人民币展示字符串（如 `¥ 0.00`、`¥ 1,580.50`），严禁经由 Number 浮点中转。 */
export function formatCnyAmount(fen: bigint): string {
  const negative = fen < 0n
  const absFen = negative ? -fen : fen
  const whole = (absFen / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const cents = (absFen % 100n).toString().padStart(2, '0')
  return `${negative ? '-¥ ' : '¥ '}${whole}.${cents}`
}

/** An amount in minor units of the wallet currency */
export function formatBudgetAmount(minor: bigint, currency: string | null | undefined): string {
  if (currency === undefined) return formatCnyAmount(minor)
  const number = currencyDecimals(currency) === 0 ? minor.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') : formatCnyAmount(minor).replace('¥ ', '')
  return currency ? `${currency} ${number}` : number
}

export function formatFenToEditableYuan(fen: bigint, decimals: 0 | 2 = 2): string {
  const safeFen = fen < 0n ? 0n : fen
  if (decimals === 0) return safeFen.toString()
  const whole = (safeFen / 100n).toString()
  const cents = (safeFen % 100n).toString().padStart(2, '0')
  return `${whole}.${cents}`
}

export function computeUsagePercentDisplay(usedFen: bigint, capFen: bigint): number {
  if (capFen <= 0n || usedFen <= 0n) return 0
  const pct = (usedFen * 100n) / capFen
  if (pct > 999n) return 999
  return Number(pct)
}

export function resolveModelLabelById(modelId: string | null | undefined): string {
  if (!modelId) return PINNED_MODEL_CATALOG[2]?.label ?? 'Qwen-Plus-Intl (SG)'
  const matched = PINNED_MODEL_CATALOG.find((m) => m.id === modelId)
  if (matched) return matched.label
  return redactRawUuids(modelId, 'RT')
}

export function resolveConfiguredModelLabel(input: {
  readonly preference: AiRoutingPreference
  readonly pinnedModelId: string | null
  readonly overCapAction: AiOverCapAction
  readonly monthlyCapFen: bigint
  readonly usedThisMonthFen: bigint
  readonly routeState: AiRouteState
  readonly fallbackModelLabel: string | null
}): string | null {
  if (input.routeState === 'fallback_unavailable' && input.fallbackModelLabel) {
    return input.fallbackModelLabel
  }
  // Only a pinned model has a name of its own; presets are named by the server.
  return input.preference === 'pinned_model' && input.pinnedModelId ? resolveModelLabelById(input.pinnedModelId) : null
}

export function deriveEffectiveRouteState(input: {
  readonly taskKey: AiRoutingTaskKey
  readonly allowHardBlock: boolean
  readonly rawState?: unknown
  readonly primaryModelAvailable: boolean
  readonly usedThisMonthFen: bigint
  readonly monthlyCapFen: bigint
  readonly overCapAction: AiOverCapAction
}): AiRouteState {
  if (isRouteState(input.rawState)) {
    if (input.rawState === 'blocked' && !input.allowHardBlock) {
      return 'nearing_cap'
    }
    return input.rawState
  }
  if (!input.primaryModelAvailable) {
    return 'fallback_unavailable'
  }
  if (input.monthlyCapFen > 0n && input.usedThisMonthFen >= input.monthlyCapFen) {
    return input.allowHardBlock && input.overCapAction === 'block' ? 'blocked' : 'nearing_cap'
  }
  if (input.monthlyCapFen > 0n && input.usedThisMonthFen * 100n >= input.monthlyCapFen * 80n) {
    return 'nearing_cap'
  }
  return 'normal'
}

export function resolveAppliedActionCopyKey(row: AiTaskRouteItem, providerKeysConfigured: boolean): AppliedActionCopyKey {
  if (row.routeState === 'blocked') {
    return 'blocked'
  }
  if (row.routeState === 'fallback_unavailable') {
    return 'fallbackUnavailable'
  }
  if (row.monthlyCapFen > 0n && row.usedThisMonthFen >= row.monthlyCapFen && row.overCapAction === 'downgrade') {
    return 'autoDowngraded'
  }
  if (row.routeState === 'nearing_cap') {
    return 'nearingCap'
  }
  if (!providerKeysConfigured) {
    return 'normalPlatformDefault'
  }
  return 'normalActive'
}

export function buildDefaultAiRoutingSnapshot(overrides?: {
  readonly providerKeysConfigured?: boolean
  readonly canManageRoutes?: boolean
  readonly actorRole?: string
  readonly billingCycle?: string
  readonly updatedAtIso?: string | null
  readonly receiptRef?: string | null
  readonly taskOverrides?: Partial<Record<AiRoutingTaskKey, Partial<AiTaskRouteItem>>>
}): AiRoutingWorkbenchSnapshot {
  const providerKeysConfigured = overrides?.providerKeysConfigured ?? false
  const actorRole = typeof overrides?.actorRole === 'string' && overrides.actorRole.trim() ? overrides.actorRole.trim().toLowerCase() : 'owner'
  const canManageRoutes = overrides?.canManageRoutes ?? !READONLY_ROLES.has(actorRole)
  const billingCycle = overrides?.billingCycle ?? '2026-12'
  const updatedAtIso = overrides?.updatedAtIso ?? null
  const receiptRef = overrides?.receiptRef ? redactRawUuids(overrides.receiptRef, 'RT') : null

  const tasks: AiTaskRouteItem[] = AI_ROUTING_TASK_KEYS.map((taskKey) => {
    const base = EMPTY_TASK
    const patch = overrides?.taskOverrides?.[taskKey]
    const allowHardBlock = allowsHardBlock(taskKey, patch?.allowHardBlock)
    const preference = patch?.preference && isRoutingPreference(patch.preference) ? patch.preference : base.preference
    const pinnedModelId =
      preference === 'pinned_model'
        ? typeof patch?.pinnedModelId === 'string' && patch.pinnedModelId.trim()
          ? patch.pinnedModelId.trim()
          : (PINNED_MODEL_CATALOG[2]?.id ?? 'qwen-plus-intl-sg')
        : null
    const monthlyCapFen = patch?.monthlyCapFen !== undefined ? parseFenValue(patch.monthlyCapFen, base.monthlyCapFen) : base.monthlyCapFen
    const usedThisMonthFen = patch?.usedThisMonthFen !== undefined ? parseFenValue(patch.usedThisMonthFen, base.usedThisMonthFen) : base.usedThisMonthFen
    const overCapAction = normalizeOverCapAction(taskKey, patch?.overCapAction ?? base.overCapAction, allowHardBlock)
    const primaryModelAvailable = patch?.primaryModelAvailable ?? patch?.routeState !== 'fallback_unavailable'
    const fallbackModelLabel = patch?.fallbackModelLabel ?? null

    const routeState = deriveEffectiveRouteState({
      taskKey,
      allowHardBlock,
      rawState: patch?.routeState,
      primaryModelAvailable,
      usedThisMonthFen,
      monthlyCapFen,
      overCapAction,
    })

    const effectiveModelLabel = providerKeysConfigured
      ? (patch?.effectiveModelLabel ??
        resolveConfiguredModelLabel({
          preference,
          pinnedModelId,
          overCapAction,
          monthlyCapFen,
          usedThisMonthFen,
          routeState,
          fallbackModelLabel,
        }))
      : null

    return {
      taskKey,
      preference,
      pinnedModelId,
      effectiveModelLabel,
      fallbackModelLabel,
      monthlyCapFen,
      usedThisMonthFen,
      overCapAction,
      allowHardBlock,
      routeState,
      primaryModelAvailable,
    }
  })

  return {
    providerKeysConfigured,
    canManageRoutes,
    actorRole,
    billingCycle,
    updatedAtIso,
    receiptRef,
    tasks,
  }
}

export function mergeRemoteRoutingAndBudgets(
  routesPayload: unknown,
  budgetsPayload?: unknown,
  fallback?: AiRoutingWorkbenchSnapshot,
): AiRoutingWorkbenchSnapshot {
  const base = fallback ?? buildDefaultAiRoutingSnapshot()
  const routesObj = isPlainRecord(routesPayload) ? routesPayload : {}
  const budgetsObj = isPlainRecord(budgetsPayload) ? budgetsPayload : {}

  const directModels = Array.isArray(routesObj.availableDirectModels) ? routesObj.availableDirectModels : null
  const providerKeysConfigured =
    typeof routesObj.providerKeysConfigured === 'boolean'
      ? routesObj.providerKeysConfigured && (directModels === null || directModels.length > 0)
      : directModels !== null
        ? directModels.length > 0
        : base.providerKeysConfigured

  const actorRole = typeof routesObj.actorRole === 'string' && routesObj.actorRole.trim() ? routesObj.actorRole.trim().toLowerCase() : base.actorRole

  const canManageRoutes =
    typeof routesObj.canManageRoutes === 'boolean'
      ? routesObj.canManageRoutes && !READONLY_ROLES.has(actorRole)
      : READONLY_ROLES.has(actorRole)
        ? false
        : base.canManageRoutes

  const billingCycle =
    typeof budgetsObj.billingCycle === 'string' && budgetsObj.billingCycle.trim()
      ? budgetsObj.billingCycle.trim()
      : typeof routesObj.billingCycle === 'string' && routesObj.billingCycle.trim()
        ? routesObj.billingCycle.trim()
        : base.billingCycle

  const updatedAtIso =
    typeof routesObj.updatedAt === 'string' && routesObj.updatedAt.trim()
      ? routesObj.updatedAt.trim()
      : typeof routesObj.updatedAtIso === 'string' && routesObj.updatedAtIso.trim()
        ? routesObj.updatedAtIso.trim()
        : base.updatedAtIso

  const rawReceipt =
    typeof routesObj.receiptRef === 'string' && routesObj.receiptRef.trim()
      ? routesObj.receiptRef.trim()
      : typeof routesObj.receiptId === 'string' && routesObj.receiptId.trim()
        ? routesObj.receiptId.trim()
        : null
  const receiptRef = rawReceipt ? redactRawUuids(rawReceipt, 'RT') : base.receiptRef

  const routeMap = new Map<AiRoutingTaskKey, Record<string, unknown>>()
  if (Array.isArray(routesObj.routes)) {
    for (const item of routesObj.routes) {
      if (isPlainRecord(item) && isRoutingTaskKey(item.taskKey)) {
        routeMap.set(item.taskKey, item)
      }
    }
  }

  const budgetMap = new Map<AiRoutingTaskKey, Record<string, unknown>>()
  if (Array.isArray(budgetsObj.budgets)) {
    for (const item of budgetsObj.budgets) {
      if (isPlainRecord(item) && isRoutingTaskKey(item.taskKey)) {
        budgetMap.set(item.taskKey, item)
      }
    }
  }

  const tasks: AiTaskRouteItem[] = AI_ROUTING_TASK_KEYS.map((taskKey) => {
    const defaultTask = buildDefaultAiRoutingSnapshot().tasks.find((t) => t.taskKey === taskKey)
    const prevTask: AiTaskRouteItem = base.tasks.find((t) => t.taskKey === taskKey) ??
      defaultTask ?? {
        taskKey,
        preference: 'balanced',
        pinnedModelId: null,
        effectiveModelLabel: null,
        fallbackModelLabel: null,
        monthlyCapFen: 0n,
        usedThisMonthFen: 0n,
        overCapAction: 'downgrade',
        allowHardBlock: allowsHardBlock(taskKey),
        routeState: 'normal',
        primaryModelAvailable: true,
      }
    const rItem = routeMap.get(taskKey)
    const bItem = budgetMap.get(taskKey)

    const policyRaw = typeof rItem?.allowHardBlock === 'boolean' ? rItem.allowHardBlock : prevTask.allowHardBlock
    const allowHardBlock = allowsHardBlock(taskKey, policyRaw)

    const preference = isRoutingPreference(rItem?.preference) ? rItem.preference : prevTask.preference
    const rawPinned = typeof rItem?.pinnedModelId === 'string' && rItem.pinnedModelId.trim() ? rItem.pinnedModelId.trim() : prevTask.pinnedModelId
    const pinnedModelId = preference === 'pinned_model' ? rawPinned : null

    const rawCap = bItem?.monthlyCapFen ?? rItem?.monthlyCapFen
    const monthlyCapFen = rawCap !== undefined ? parseFenValue(rawCap, prevTask.monthlyCapFen) : prevTask.monthlyCapFen

    const rawUsed = bItem?.usedThisMonthFen ?? rItem?.usedThisMonthFen
    const usedThisMonthFen = rawUsed !== undefined ? parseFenValue(rawUsed, prevTask.usedThisMonthFen) : prevTask.usedThisMonthFen

    const rawAction = rItem?.overCapAction ?? bItem?.overCapAction ?? prevTask.overCapAction
    const overCapAction = normalizeOverCapAction(taskKey, rawAction, allowHardBlock)

    const primaryModelAvailable =
      typeof rItem?.primaryModelAvailable === 'boolean'
        ? rItem.primaryModelAvailable
        : rItem?.routeState === 'fallback_unavailable'
          ? false
          : prevTask.primaryModelAvailable

    const fallbackModelLabel =
      typeof rItem?.fallbackModelLabel === 'string' && rItem.fallbackModelLabel.trim()
        ? redactRawUuids(rItem.fallbackModelLabel.trim(), 'RT')
        : prevTask.fallbackModelLabel

    const hasExplicitState = isRouteState(rItem?.routeState) || isRouteState(bItem?.routeState)
    const explicitState = isRouteState(rItem?.routeState) ? rItem.routeState : isRouteState(bItem?.routeState) ? bItem.routeState : undefined

    const routeState = deriveEffectiveRouteState({
      taskKey,
      allowHardBlock,
      rawState: hasExplicitState ? explicitState : undefined,
      primaryModelAvailable,
      usedThisMonthFen,
      monthlyCapFen,
      overCapAction,
    })

    const effectiveModelLabel = providerKeysConfigured
      ? typeof rItem?.effectiveModelLabel === 'string' && rItem.effectiveModelLabel.trim()
        ? redactRawUuids(rItem.effectiveModelLabel.trim(), 'RT')
        : resolveConfiguredModelLabel({
            preference,
            pinnedModelId,
            overCapAction,
            monthlyCapFen,
            usedThisMonthFen,
            routeState,
            fallbackModelLabel,
          })
      : null

    return {
      taskKey,
      preference,
      pinnedModelId,
      effectiveModelLabel,
      fallbackModelLabel,
      monthlyCapFen,
      usedThisMonthFen,
      overCapAction,
      allowHardBlock,
      routeState,
      primaryModelAvailable,
      routingSupported: typeof rItem?.routingSupported === 'boolean' ? rItem.routingSupported : prevTask.routingSupported,
      budgetSupported: typeof rItem?.budgetSupported === 'boolean' ? rItem.budgetSupported : prevTask.budgetSupported,
      pinnableModels: Array.isArray(rItem?.pinnableModels)
        ? rItem.pinnableModels.flatMap((m: unknown) =>
            isPlainRecord(m) && typeof m.id === 'string' && typeof m.label === 'string' ? [{ id: m.id, label: m.label }] : [],
          )
        : prevTask.pinnableModels,
      unavailablePreferences: Array.isArray(rItem?.unavailablePreferences)
        ? rItem.unavailablePreferences.filter(isRoutingPreference)
        : prevTask.unavailablePreferences,
      modelNotice:
        rItem?.modelNotice === 'none_callable' || rItem?.modelNotice === 'pinned_not_callable' || rItem?.modelNotice === null
          ? rItem.modelNotice
          : prevTask.modelNotice,
    }
  })

  const money = 'currency' in budgetsObj ? budgetsObj : routesObj
  return {
    providerKeysConfigured,
    canManageRoutes,
    actorRole,
    billingCycle,
    updatedAtIso,
    receiptRef,
    tasks,
    currency: typeof money.currency === 'string' || money.currency === null ? money.currency : base.currency,
    walletOpened: typeof money.walletOpened === 'boolean' ? money.walletOpened : base.walletOpened,
    budgetsReadOnly: base.budgetsReadOnly,
  }
}

/** Whether this task's model choice can be saved */
export function canRoute(task: AiTaskRouteItem): boolean {
  return task.routingSupported !== false
}

/** Whether this task's budget can be saved: it needs a budget category and an opened wallet */
export function canBudget(snapshot: AiRoutingWorkbenchSnapshot, task: AiTaskRouteItem): boolean {
  return task.budgetSupported !== false && snapshot.walletOpened !== false
}

export function createDraftsFromSnapshot(snapshot: AiRoutingWorkbenchSnapshot): readonly AiTaskRouteDraft[] {
  return snapshot.tasks.map((task) => ({
    taskKey: task.taskKey,
    preference: task.preference,
    pinnedModelId: task.pinnedModelId ?? (task.pinnableModels ? (task.pinnableModels[0]?.id ?? '') : (PINNED_MODEL_CATALOG[2]?.id ?? '')),
    monthlyCapInput: formatFenToEditableYuan(task.monthlyCapFen, currencyDecimals(snapshot.currency)),
    overCapAction: normalizeOverCapAction(task.taskKey, task.overCapAction, task.allowHardBlock),
  }))
}

export function isDraftListDirty(snapshot: AiRoutingWorkbenchSnapshot, drafts: readonly AiTaskRouteDraft[]): boolean {
  for (const task of snapshot.tasks) {
    const draft = drafts.find((d) => d.taskKey === task.taskKey)
    if (!draft) continue
    if (draft.preference !== task.preference) return true
    if (task.preference === 'pinned_model' && draft.pinnedModelId !== (task.pinnedModelId ?? '')) return true
    if (draft.preference === 'pinned_model' && task.preference !== 'pinned_model') return true
    if (draft.overCapAction !== task.overCapAction) return true
    const parsed = parseCnyInputToFen(draft.monthlyCapInput, currencyDecimals(snapshot.currency))
    if (!parsed.ok || parsed.fen !== task.monthlyCapFen) return true
  }
  return false
}

export function findNewlyHardBlockedTasks(snapshot: AiRoutingWorkbenchSnapshot, drafts: readonly AiTaskRouteDraft[]): readonly AiRoutingTaskKey[] {
  const newlyBlocked: AiRoutingTaskKey[] = []
  for (const task of snapshot.tasks) {
    if (!task.allowHardBlock) continue
    const draft = drafts.find((d) => d.taskKey === task.taskKey)
    if (!draft) continue
    if (task.overCapAction !== 'block' && draft.overCapAction === 'block') {
      newlyBlocked.push(task.taskKey)
    }
  }
  return newlyBlocked
}

export function serializeRoutesUpdatePayload(
  snapshot: AiRoutingWorkbenchSnapshot,
  drafts: readonly AiTaskRouteDraft[],
):
  | { readonly ok: true; readonly payload: { readonly routes: readonly SerializedTaskRouteUpdate[] } }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<AiRoutingTaskKey, 'EMPTY' | 'NEGATIVE' | 'INVALID_FORMAT' | 'OVER_MAX'>>> } {
  const errors: Partial<Record<AiRoutingTaskKey, 'EMPTY' | 'NEGATIVE' | 'INVALID_FORMAT' | 'OVER_MAX'>> = {}
  const serialized: SerializedTaskRouteUpdate[] = []

  for (const task of snapshot.tasks) {
    const draft = drafts.find((d) => d.taskKey === task.taskKey)
    // A server that says what it supports gets only the changed, supported fields.
    const partial = task.routingSupported !== undefined
    const item: { -readonly [K in keyof SerializedTaskRouteUpdate]: SerializedTaskRouteUpdate[K] } = { taskKey: task.taskKey }

    const preference = draft?.preference ?? task.preference
    const pinnedModelId = preference === 'pinned_model' ? (draft?.pinnedModelId ?? task.pinnedModelId) : null
    if (canRoute(task) && (!partial || preference !== task.preference || pinnedModelId !== task.pinnedModelId)) {
      item.preference = preference
      item.pinnedModelId = pinnedModelId
    }

    if (canBudget(snapshot, task)) {
      const capParse = parseCnyInputToFen(draft?.monthlyCapInput ?? '', currencyDecimals(snapshot.currency))
      if (!capParse.ok || (partial && capParse.fen > SERVER_MAX_CAP)) {
        errors[task.taskKey] = capParse.ok ? 'OVER_MAX' : capParse.reason
        continue
      }
      const overCapAction = normalizeOverCapAction(task.taskKey, draft?.overCapAction ?? task.overCapAction, task.allowHardBlock)
      if (!partial || capParse.fen !== task.monthlyCapFen) item.monthlyCapFen = capParse.fen.toString()
      if (!partial || overCapAction !== task.overCapAction) item.overCapAction = overCapAction
    }
    if (Object.keys(item).length > 1) serialized.push(item)
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }
  return {
    ok: true,
    payload: {
      routes: serialized,
    },
  }
}
