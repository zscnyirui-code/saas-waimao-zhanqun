// FRZ-06 / ADR-0003 / J5：其余七个核心开源系统的确定性 builtin 适配器实现
// 覆盖：LiteLLM (modelGateway)、Lago (billing)、Novu (notification)、Chatwoot (inbox)、
//       Trigger.dev (workflow)、Umami (analytics)、Langfuse (observability)。

import { randomUUID } from 'node:crypto'
import { AppError, type DataLevel } from '@platform/core'
import {
  type AdapterClock,
  assertValidCutoff,
  assertValidTenantId,
  buildTenantExport,
  createCreationStamps,
  createTenantOrgTracker,
  noRetentionPurge,
  retentionProofId,
  sha256Hex,
} from './guards.ts'
import type {
  BillingMeterAdapter,
  InboxSyncAdapter,
  LlmObservabilityAdapter,
  ModelGatewayAdapter,
  NotificationHubAdapter,
  SiteAnalyticsAdapter,
  WorkflowRuntimeAdapter,
} from './types.ts'
import { MIN_TOPUP_MICROS_USD } from './wallet-types.ts'

// ---------------------------------------------------------------- 1. LiteLLM (modelGateway builtin)

export function createBuiltinModelGatewayAdapter(opts?: { now?: AdapterClock }): ModelGatewayAdapter {
  const orgs = createTenantOrgTracker('litellm')
  const stamps = createCreationStamps(opts?.now)
  const vkeysByIdem = new Map<string, { tenantId: string; keyId: string; maskedKey: string }>()
  const callsByTenant = new Map<string, { callId: string; taskKey: string; modelUsed: string }[]>()

  return {
    systemCode: 'litellm',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 LiteLLM 时：实现 createRemoteLiteLlmAdapter 对接 LITELLM_BASE_URL (/key/generate 与 /v1/chat/completions)，并在 createAdapterSuite 按 LITELLM_MASTER_KEY 切换注入，业务调用侧零改动。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const calls = callsByTenant.get(tenantId)
      if (calls) {
        deletedCount += calls.length
        callsByTenant.delete(tenantId)
      }
      for (const [k, rec] of [...vkeysByIdem.entries()]) {
        if (rec.tenantId === tenantId) {
          vkeysByIdem.delete(k)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-litellm-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      const tenantId = assertValidTenantId(rawTenantId)
      const cutoffMs = assertValidCutoff(olderThan, opts?.now)
      let purgedCount = 0
      const calls = callsByTenant.get(tenantId)
      if (calls) {
        const keep = calls.filter((c) => !stamps.olderThan(c, cutoffMs))
        purgedCount = calls.length - keep.length
        callsByTenant.set(tenantId, keep)
      }
      return { purgedCount, proofId: retentionProofId('litellm', tenantId, cutoffMs) }
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const c of callsByTenant.get(tenantId) ?? []) records.push({ kind: 'call', tenantId, ...c })
      for (const [k, rec] of vkeysByIdem.entries()) {
        if (rec.tenantId === tenantId) records.push({ kind: 'virtual_key', idempotencyKey: k.slice(tenantId.length + 1), ...rec })
      }
      return buildTenantExport('litellm', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      if ((callsByTenant.get(tenantId)?.length ?? 0) > 0) return true
      for (const rec of vkeysByIdem.values()) {
        if (rec.tenantId === tenantId) return true
      }
      return false
    },

    async issueTenantVirtualKey(input: { tenantId: string; monthlyBudgetMinor: number; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!Number.isFinite(input.monthlyBudgetMinor) || input.monthlyBudgetMinor < 0 || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '虚拟网关密钥预算或幂等键非法')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = vkeysByIdem.get(idemKey)
      if (existing) {
        return { keyId: existing.keyId, maskedKey: existing.maskedKey, deduplicated: true }
      }
      const digest = sha256Hex(`${tid}:${input.idempotencyKey}`)
      const keyId = `vkey-${digest.slice(0, 14)}`
      const maskedKey = `sk-gw-****${digest.slice(-4)}`
      vkeysByIdem.set(idemKey, { tenantId: tid, keyId, maskedKey })
      return { keyId, maskedKey, deduplicated: false }
    },

    async completeChat(input: {
      tenantId: string
      taskKey: string
      primaryModel: string
      fallbackModel: string
      dataLevel: DataLevel
      promptText: string
      simulatePrimaryFailure?: boolean
    }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (input.dataLevel === 'RESTRICTED') {
        throw new AppError('forbidden', 'RESTRICTED 级别敏感载荷严禁进入外部大模型网关')
      }
      const modelUsed = input.simulatePrimaryFailure ? input.fallbackModel : input.primaryModel
      const fallbackTriggered = Boolean(input.simulatePrimaryFailure)
      const promptTokens = Math.max(1, Math.ceil(input.promptText.length / 4))
      const completionTokens = Math.max(8, Math.ceil(promptTokens * 0.6))
      const callId = `call-${randomUUID()}`

      let list = callsByTenant.get(tid)
      if (!list) {
        list = []
        callsByTenant.set(tid, list)
      }
      list.push(stamps.stamp({ callId, taskKey: input.taskKey, modelUsed }))

      return {
        modelUsed,
        fallbackTriggered,
        promptTokens,
        completionTokens,
        callId,
      }
    },

    listTenantCalls(tenantId: string) {
      const list = callsByTenant.get(tenantId)
      return list ? [...list] : []
    },
  }
}

// ---------------------------------------------------------------- 2. Lago (billing builtin)

export function createBuiltinBillingMeterAdapter(opts?: { now?: AdapterClock }): BillingMeterAdapter {
  const orgs = createTenantOrgTracker('lago')
  const balances = new Map<string, bigint>()
  const creditIdem = new Map<string, { tenantId: string; amountMicros: bigint }>()
  const usageIdem = new Map<string, { tenantId: string; chargeId: string; costMicros: bigint; remainingMicros: bigint }>()

  return {
    systemCode: 'lago',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Lago 时：在 createRemoteLagoAdapter 中对接 LAGO_API_URL (/api/v1/customers、/wallets、/events) 并配置 LAGO_API_KEY，保留本地 PostgreSQL wallet_ledger 对账镜像。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      if (balances.delete(tenantId)) deletedCount += 1
      for (const [k, v] of [...creditIdem.entries()]) {
        if (v.tenantId === tenantId) {
          creditIdem.delete(k)
          deletedCount += 1
        }
      }
      for (const [k, v] of [...usageIdem.entries()]) {
        if (v.tenantId === tenantId) {
          usageIdem.delete(k)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-lago-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan, opts?.now)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      const bal = balances.get(tenantId)
      if (bal !== undefined) records.push({ kind: 'balance', tenantId, balanceMicros: bal })
      for (const [k, v] of creditIdem.entries()) {
        if (v.tenantId === tenantId) records.push({ kind: 'credit', idempotencyKey: k.slice(tenantId.length + 1), ...v })
      }
      for (const [k, v] of usageIdem.entries()) {
        if (v.tenantId === tenantId) records.push({ kind: 'usage', idempotencyKey: k.slice(tenantId.length + 1), ...v })
      }
      return buildTenantExport('lago', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      if (balances.has(tenantId)) return true
      for (const v of creditIdem.values()) {
        if (v.tenantId === tenantId) return true
      }
      for (const v of usageIdem.values()) {
        if (v.tenantId === tenantId) return true
      }
      return false
    },

    async creditTenantWallet(input: { tenantId: string; currency: 'USD'; amountMicros: bigint; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      if (!input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '充值 idempotencyKey 不能为空')
      }
      if (input.amountMicros < BigInt(MIN_TOPUP_MICROS_USD)) {
        throw new AppError('validation_failed', `最低充值额不得低于 $10 (${MIN_TOPUP_MICROS_USD} micros)`)
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      if (creditIdem.has(idemKey)) {
        return { balanceMicros: balances.get(tid) ?? 0n, deduplicated: true }
      }
      const next = (balances.get(tid) ?? 0n) + input.amountMicros
      balances.set(tid, next)
      creditIdem.set(idemKey, { tenantId: tid, amountMicros: input.amountMicros })
      return { balanceMicros: next, deduplicated: false }
    },

    async recordMeteredUsage(input: { tenantId: string; metricCode: string; costMicros: bigint; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      if (!input.metricCode.trim() || !input.idempotencyKey.trim() || input.costMicros <= 0n) {
        throw new AppError('invalid_input', '计量扣费参数非法')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = usageIdem.get(idemKey)
      if (existing) {
        return {
          chargeId: existing.chargeId,
          remainingMicros: balances.get(tid) ?? existing.remainingMicros,
          deduplicated: true,
        }
      }
      const current = balances.get(tid) ?? 0n
      if (current < input.costMicros) {
        throw new AppError('gate_blocked', '租户钱包余额不足，已拦截透支扣费')
      }
      const remainingMicros = current - input.costMicros
      const chargeId = `chg-${sha256Hex(`${tid}:${input.metricCode}:${input.idempotencyKey}`).slice(0, 14)}`
      balances.set(tid, remainingMicros)
      usageIdem.set(idemKey, { tenantId: tid, chargeId, costMicros: input.costMicros, remainingMicros })
      return { chargeId, remainingMicros, deduplicated: false }
    },

    async getTenantBalance(tenantId: string, _currency?: 'USD') {
      const tid = assertValidTenantId(tenantId)
      return balances.get(tid) ?? 0n
    },
  }
}

// ---------------------------------------------------------------- 3. Novu (notification builtin)

interface StoredDelivery {
  readonly deliveryId: string
  readonly tenantId: string
  readonly eventKey: string
  readonly status: 'SENT' | 'DEFERRED_QUIET_HOURS'
}

export function createBuiltinNotificationHubAdapter(opts?: { now?: AdapterClock }): NotificationHubAdapter {
  const orgs = createTenantOrgTracker('novu')
  const quietHoursByTenant = new Map<string, boolean>()
  const deliveriesByTenant = new Map<string, StoredDelivery[]>()
  const idemMap = new Map<string, StoredDelivery>()

  return {
    systemCode: 'novu',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Novu 时：在 createRemoteNovuAdapter 中对接 NOVU_API_URL (/v1/events/trigger 与 /v1/subscribers) 并注入 NOVU_API_KEY，保留免打扰安全事件穿透规则。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      if (quietHoursByTenant.delete(tenantId)) deletedCount += 1
      const list = deliveriesByTenant.get(tenantId)
      if (list) {
        deletedCount += list.length
        deliveriesByTenant.delete(tenantId)
      }
      const prefix = `${tenantId}\0`
      for (const k of [...idemMap.keys()]) {
        if (k.startsWith(prefix)) idemMap.delete(k)
      }
      return {
        deletedCount,
        proofId: `proof-novu-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan, opts?.now)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      const quiet = quietHoursByTenant.get(tenantId)
      if (quiet !== undefined) records.push({ kind: 'quiet_hours', tenantId, enabled: quiet })
      for (const d of deliveriesByTenant.get(tenantId) ?? []) records.push({ kind: 'delivery', ...d })
      return buildTenantExport('novu', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      if (quietHoursByTenant.has(tenantId)) return true
      return (deliveriesByTenant.get(tenantId)?.length ?? 0) > 0
    },

    async setQuietHours(tenantId: string, enabled: boolean) {
      const tid = assertValidTenantId(tenantId)
      quietHoursByTenant.set(tid, enabled)
    },

    async triggerWorkflow(input: {
      tenantId: string
      eventKey: string
      recipient: string
      channel: 'EMAIL' | 'IN_APP' | 'SMS' | 'WHATSAPP'
      isSecurityCritical?: boolean
      idempotencyKey: string
    }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!input.eventKey.trim() || !input.recipient.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '通知工作流参数不能为空')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = idemMap.get(idemKey)
      if (existing) {
        return { deliveryId: existing.deliveryId, status: existing.status, deduplicated: true }
      }
      const quiet = quietHoursByTenant.get(tid) === true
      const status: 'SENT' | 'DEFERRED_QUIET_HOURS' = quiet && !input.isSecurityCritical ? 'DEFERRED_QUIET_HOURS' : 'SENT'
      const deliveryId = `nv-${sha256Hex(`${tid}:${input.eventKey}:${input.idempotencyKey}`).slice(0, 14)}`
      const rec: StoredDelivery = {
        deliveryId,
        tenantId: tid,
        eventKey: input.eventKey,
        status,
      }
      idemMap.set(idemKey, rec)
      let list = deliveriesByTenant.get(tid)
      if (!list) {
        list = []
        deliveriesByTenant.set(tid, list)
      }
      list.push(rec)
      return { deliveryId, status, deduplicated: false }
    },

    listDeliveries(tenantId: string) {
      const list = deliveriesByTenant.get(tenantId)
      if (!list) return []
      return list.map(({ deliveryId, eventKey, status }) => ({ deliveryId, eventKey, status }))
    },
  }
}

// ---------------------------------------------------------------- 4. Chatwoot (inbox builtin)

interface StoredConversation {
  readonly conversationId: string
  readonly tenantId: string
  readonly channel: 'WEB' | 'WHATSAPP' | 'EMAIL' | 'TELEGRAM'
  readonly buyerHandle: string
  readonly messageIds: string[]
}

export function createBuiltinInboxSyncAdapter(opts?: { now?: AdapterClock }): InboxSyncAdapter {
  const orgs = createTenantOrgTracker('chatwoot')
  const stamps = createCreationStamps(opts?.now)
  const conversations = new Map<string, StoredConversation>()
  // 键级墓碑：只存幂等键 → 编号，不含任何正文；保留期清理不删，租户整体清除才删
  const convIdem = new Map<string, { tenantId: string; conversationId: string }>()
  const messageTimes = new Map<string, number>()
  const clock = opts?.now ?? (() => new Date())
  const msgIdem = new Map<string, { tenantId: string; messageId: string }>()

  return {
    systemCode: 'chatwoot',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Chatwoot 时：排除 enterprise 目录构建镜像，在 createRemoteChatwootAdapter 中对接 CHATWOOT_BASE_URL (/api/v1/accounts/:id/conversations) 并按 ext_tenant_map 映射账户。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [cid, conv] of [...conversations.entries()]) {
        if (conv.tenantId === tenantId) {
          deletedCount += 1 + conv.messageIds.length
          conversations.delete(cid)
        }
      }
      const prefix = `${tenantId}\0`
      for (const k of [...convIdem.keys()]) {
        if (k.startsWith(prefix)) convIdem.delete(k)
      }
      for (const [k, v] of [...msgIdem.entries()]) {
        if (v.tenantId === tenantId) msgIdem.delete(k)
      }
      return {
        deletedCount,
        proofId: `proof-chatwoot-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      const tenantId = assertValidTenantId(rawTenantId)
      const cutoffMs = assertValidCutoff(olderThan, clock)
      let purgedCount = 0
      for (const [cid, conv] of [...conversations.entries()]) {
        if (conv.tenantId !== tenantId) continue
        const kept = conv.messageIds.filter((mid) => {
          const t = messageTimes.get(mid)
          if (t !== undefined && t < cutoffMs) {
            messageTimes.delete(mid)
            purgedCount += 1
            return false
          }
          return true
        })
        conv.messageIds.splice(0, conv.messageIds.length, ...kept)
        if (kept.length === 0 && stamps.olderThan(conv, cutoffMs)) {
          conversations.delete(cid)
          purgedCount += 1
        }
      }
      return { purgedCount, proofId: retentionProofId('chatwoot', tenantId, cutoffMs) }
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const conv of conversations.values()) {
        if (conv.tenantId === tenantId) records.push({ kind: 'conversation', ...conv, messageIds: [...conv.messageIds] })
      }
      return buildTenantExport('chatwoot', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      for (const conv of conversations.values()) {
        if (conv.tenantId === tenantId) return true
      }
      return false
    },

    async openConversation(input: { tenantId: string; channel: 'WEB' | 'WHATSAPP' | 'EMAIL' | 'TELEGRAM'; buyerHandle: string; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      if (!input.buyerHandle.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '会话创建参数不能为空')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = convIdem.get(idemKey)
      if (existing) {
        return { conversationId: existing.conversationId, deduplicated: true }
      }
      const conversationId = `cw-conv-${sha256Hex(`${tid}:${input.channel}:${input.idempotencyKey}`).slice(0, 14)}`
      const conv: StoredConversation = stamps.stamp({
        conversationId,
        tenantId: tid,
        channel: input.channel,
        buyerHandle: input.buyerHandle.trim(),
        messageIds: [],
      })
      conversations.set(conversationId, conv)
      convIdem.set(idemKey, { tenantId: tid, conversationId })
      return { conversationId, deduplicated: false }
    },

    async appendMessage(input: { tenantId: string; conversationId: string; sender: 'BUYER' | 'AI' | 'AGENT'; body: string; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      const conv = conversations.get(input.conversationId)
      if (!conv) {
        const tomb = msgIdem.get(`${tid}\0${input.conversationId}\0${input.idempotencyKey}`)
        if (tomb) return { messageId: tomb.messageId, deduplicated: true }
        throw new AppError('not_found', `会话不存在: ${input.conversationId}`)
      }
      if (conv.tenantId !== tid) {
        throw new AppError('forbidden', '禁止跨租户向其他商户会话写入消息')
      }
      orgs.assertActive(tid)
      const idemKey = `${tid}\0${input.conversationId}\0${input.idempotencyKey}`
      const existing = msgIdem.get(idemKey)
      if (existing) {
        return { messageId: existing.messageId, deduplicated: true }
      }
      const messageId = `cw-msg-${sha256Hex(`${idemKey}:${input.sender}`).slice(0, 14)}`
      conv.messageIds.push(messageId)
      messageTimes.set(messageId, clock().getTime())
      msgIdem.set(idemKey, { tenantId: tid, messageId })
      return { messageId, deduplicated: false }
    },

    listConversations(tenantId: string) {
      const out: { conversationId: string; buyerHandle: string; messageCount: number }[] = []
      for (const conv of conversations.values()) {
        if (conv.tenantId === tenantId) {
          out.push({
            conversationId: conv.conversationId,
            buyerHandle: conv.buyerHandle,
            messageCount: conv.messageIds.length,
          })
        }
      }
      return out
    },
  }
}

// ---------------------------------------------------------------- 5. Trigger.dev (workflow builtin)

interface StoredWorkflowRun {
  readonly runId: string
  readonly tenantId: string
  readonly workflowKey: string
  status: 'COMPLETED' | 'WAITING_APPROVAL'
}

export function createBuiltinWorkflowRuntimeAdapter(opts?: { now?: AdapterClock }): WorkflowRuntimeAdapter {
  const orgs = createTenantOrgTracker('triggerdev')
  const runsById = new Map<string, StoredWorkflowRun>()
  const runIdem = new Map<string, StoredWorkflowRun>()

  return {
    systemCode: 'triggerdev',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Trigger.dev 时：在 createRemoteTriggerDevAdapter 中对接 TRIGGER_API_URL (/api/v1/tasks/:id/trigger) 与 Waitpoint Token 审批回调，业务侧工作流状态机保持不变。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [rid, run] of [...runsById.entries()]) {
        if (run.tenantId === tenantId) {
          runsById.delete(rid)
          deletedCount += 1
        }
      }
      const prefix = `${tenantId}\0`
      for (const k of [...runIdem.keys()]) {
        if (k.startsWith(prefix)) runIdem.delete(k)
      }
      return {
        deletedCount,
        proofId: `proof-triggerdev-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan, opts?.now)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const run of runsById.values()) {
        if (run.tenantId === tenantId) records.push({ kind: 'run', ...run })
      }
      return buildTenantExport('triggerdev', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      for (const run of runsById.values()) {
        if (run.tenantId === tenantId) return true
      }
      return false
    },

    async triggerTask(input: { tenantId: string; workflowKey: string; payload: Record<string, unknown>; requiresApproval?: boolean; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!input.workflowKey.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', 'workflowKey 与 idempotencyKey 不能为空')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = runIdem.get(idemKey)
      if (existing) {
        return { runId: existing.runId, status: existing.status, deduplicated: true }
      }
      const runId = `tr-run-${sha256Hex(`${tid}:${input.workflowKey}:${input.idempotencyKey}`).slice(0, 14)}`
      const run: StoredWorkflowRun = {
        runId,
        tenantId: tid,
        workflowKey: input.workflowKey,
        status: input.requiresApproval ? 'WAITING_APPROVAL' : 'COMPLETED',
      }
      runsById.set(runId, run)
      runIdem.set(idemKey, run)
      return { runId: run.runId, status: run.status, deduplicated: false }
    },

    async approveRun(input: { tenantId: string; runId: string; approvedByUserId: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!input.approvedByUserId.trim()) {
        throw new AppError('invalid_input', '审批人 ID 不能为空')
      }
      const run = runsById.get(input.runId)
      if (!run) {
        throw new AppError('not_found', `工作流运行实例不存在: ${input.runId}`)
      }
      if (run.tenantId !== tid) {
        throw new AppError('forbidden', '禁止跨租户审批其他商户的工作流任务')
      }
      run.status = 'COMPLETED'
      return { runId: run.runId, status: 'COMPLETED' }
    },

    listRuns(tenantId: string) {
      const out: { runId: string; workflowKey: string; status: 'COMPLETED' | 'WAITING_APPROVAL' }[] = []
      for (const run of runsById.values()) {
        if (run.tenantId === tenantId) {
          out.push({ runId: run.runId, workflowKey: run.workflowKey, status: run.status })
        }
      }
      return out
    },
  }
}

// ---------------------------------------------------------------- 6. Umami (analytics builtin)

const IPV4_LIKE_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/

export function createBuiltinSiteAnalyticsAdapter(opts?: { now?: AdapterClock }): SiteAnalyticsAdapter {
  const orgs = createTenantOrgTracker('umami')
  const now = opts?.now ?? (() => new Date())
  // 每次访问带一条时间戳与访客日哈希，供保留期清理按明细删除；seenVisitorHashes 独立保存以免清理明细后重复计 UV
  const eventsByTenantSite = new Map<
    string,
    { tenantId: string; siteId: string; views: { atMs: number; hash: string }[]; seenVisitorHashes: Set<string>; pageViews: number; uniqueVisitors: number }
  >()
  const visitorsOf = (b: { views: readonly { hash: string }[] }): Set<string> => new Set(b.views.map((v) => v.hash))

  return {
    systemCode: 'umami',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Umami 时：在 createRemoteUmamiAdapter 中对接 UMAMI_API_URL (/api/send 与 /api/websites/:id/stats)，继续保持边缘层日盐哈希脱敏、不向 Umami 传递原始访客 IP。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [key, bucket] of [...eventsByTenantSite.entries()]) {
        if (bucket.tenantId === tenantId) {
          deletedCount += bucket.views.length
          bucket.seenVisitorHashes.clear()
          eventsByTenantSite.delete(key)
        }
      }
      return {
        deletedCount,
        proofId: `proof-umami-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      const tenantId = assertValidTenantId(rawTenantId)
      const cutoffMs = assertValidCutoff(olderThan, now)
      let purgedCount = 0
      for (const [key, bucket] of [...eventsByTenantSite.entries()]) {
        if (bucket.tenantId !== tenantId) continue
        const keep = bucket.views.filter((v) => v.atMs >= cutoffMs)
        purgedCount += bucket.views.length - keep.length
        // 累计汇总（pageViews / uniqueVisitors）与 seenVisitorHashes 不随明细清理递减
        bucket.views = keep
      }
      return { purgedCount, proofId: retentionProofId('umami', tenantId, cutoffMs) }
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const bucket of eventsByTenantSite.values()) {
        if (bucket.tenantId !== tenantId) continue
        records.push({ kind: 'site_stats', tenantId, siteId: bucket.siteId, pageViews: bucket.pageViews, uniqueVisitors: bucket.uniqueVisitors })
        for (const v of visitorsOf(bucket)) records.push({ kind: 'visitor', tenantId, siteId: bucket.siteId, visitorDailyHash: v })
      }
      return buildTenantExport('umami', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      for (const bucket of eventsByTenantSite.values()) {
        if (bucket.tenantId === tenantId && (bucket.views.length > 0 || bucket.pageViews > 0)) return true
      }
      return false
    },

    async recordPageView(input: {
      tenantId: string
      siteId: string
      pathname: string
      visitorDailyHash: string
      countryCode?: string
      rawIpOrEmailForbidden?: string
    }) {
      const tid = assertValidTenantId(input.tenantId)
      const vhash = input.visitorDailyHash.trim()
      if (
        (input.rawIpOrEmailForbidden !== undefined && input.rawIpOrEmailForbidden.trim().length > 0) ||
        !vhash ||
        vhash.includes('@') ||
        IPV4_LIKE_RE.test(vhash)
      ) {
        throw new AppError('validation_failed', 'Umami 无 Cookie 统计严禁写入原始 IP 或邮箱等个人身份信息')
      }
      const key = `${tid}\0${input.siteId}`
      let bucket = eventsByTenantSite.get(key)
      if (!bucket) {
        bucket = { tenantId: tid, siteId: input.siteId, views: [], seenVisitorHashes: new Set<string>(), pageViews: 0, uniqueVisitors: 0 }
        eventsByTenantSite.set(key, bucket)
      }
      if (!bucket.seenVisitorHashes.has(vhash)) {
        bucket.seenVisitorHashes.add(vhash)
        bucket.uniqueVisitors += 1
      }
      bucket.pageViews += 1
      bucket.views.push({ atMs: now().getTime(), hash: vhash })
      return { eventId: `um-ev-${randomUUID()}` }
    },

    async summarizeSite(tenantId: string, siteId: string) {
      const tid = assertValidTenantId(tenantId)
      const bucket = eventsByTenantSite.get(`${tid}\0${siteId}`)
      if (!bucket) {
        return { pageViews: 0, uniqueVisitors: 0 }
      }
      return { pageViews: bucket.pageViews, uniqueVisitors: bucket.uniqueVisitors }
    },
  }
}

// ---------------------------------------------------------------- 7. Langfuse (observability builtin)

interface StoredTrace {
  readonly traceId: string
  readonly tenantId: string
  readonly traceName: string
  readonly scores: Record<string, number>
}

export function createBuiltinLlmObservabilityAdapter(opts?: { now?: AdapterClock }): LlmObservabilityAdapter {
  const orgs = createTenantOrgTracker('langfuse')
  const stamps = createCreationStamps(opts?.now)
  const promptCounters = new Map<string, number>()
  const promptIdem = new Map<string, { tenantId: string; versionId: string; versionNumber: number }>()
  const tracesById = new Map<string, StoredTrace>()

  return {
    systemCode: 'langfuse',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Langfuse 时：在 createRemoteLangfuseAdapter 中配置 LANGFUSE_HOST / PUBLIC_KEY / SECRET_KEY 对接 /api/public/ingestion，确保入库前经 PII 脱敏守卫过滤。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const prefix = `${tenantId}\0`
      for (const k of [...promptCounters.keys()]) {
        if (k.startsWith(prefix)) promptCounters.delete(k)
      }
      for (const [k, v] of [...promptIdem.entries()]) {
        if (v.tenantId === tenantId) {
          promptIdem.delete(k)
          deletedCount += 1
        }
      }
      for (const [tid, trace] of [...tracesById.entries()]) {
        if (trace.tenantId === tenantId) {
          tracesById.delete(tid)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-langfuse-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      const tenantId = assertValidTenantId(rawTenantId)
      const cutoffMs = assertValidCutoff(olderThan, opts?.now)
      let purgedCount = 0
      for (const [id, trace] of [...tracesById.entries()]) {
        if (trace.tenantId === tenantId && stamps.olderThan(trace, cutoffMs)) {
          tracesById.delete(id)
          purgedCount += 1
        }
      }
      return { purgedCount, proofId: retentionProofId('langfuse', tenantId, cutoffMs) }
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const [k, n] of promptCounters.entries()) {
        if (k.startsWith(`${tenantId}\0`)) records.push({ kind: 'prompt_counter', key: k.slice(tenantId.length + 1), tenantId, count: n })
      }
      for (const [k, v] of promptIdem.entries()) {
        if (v.tenantId === tenantId) records.push({ kind: 'prompt_version', idempotencyKey: k.slice(tenantId.length + 1), ...v })
      }
      for (const trace of tracesById.values()) {
        if (trace.tenantId === tenantId) records.push({ kind: 'trace', ...trace })
      }
      return buildTenantExport('langfuse', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      for (const v of promptIdem.values()) {
        if (v.tenantId === tenantId) return true
      }
      for (const trace of tracesById.values()) {
        if (trace.tenantId === tenantId) return true
      }
      return false
    },

    async registerPromptVersion(input: { tenantId: string; promptName: string; template: string; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      const name = input.promptName.trim()
      if (!name || !input.template.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '提示词版本参数不能为空')
      }
      const idemKey = `${tid}\0${name}\0${input.idempotencyKey}`
      const existing = promptIdem.get(idemKey)
      if (existing) {
        return {
          versionId: existing.versionId,
          versionNumber: existing.versionNumber,
          deduplicated: true,
        }
      }
      const counterKey = `${tid}\0${name}`
      const versionNumber = (promptCounters.get(counterKey) ?? 0) + 1
      promptCounters.set(counterKey, versionNumber)
      const versionId = `lf-pv-${sha256Hex(`${idemKey}:${versionNumber}`).slice(0, 14)}`
      promptIdem.set(idemKey, { tenantId: tid, versionId, versionNumber })
      return { versionId, versionNumber, deduplicated: false }
    },

    async recordTrace(input: { tenantId: string; traceName: string; model: string; redactedInput: string; latencyMs: number }) {
      const tid = assertValidTenantId(input.tenantId)
      const traceId = `lf-tr-${randomUUID()}`
      tracesById.set(
        traceId,
        stamps.stamp({
          traceId,
          tenantId: tid,
          traceName: input.traceName,
          scores: {},
        }),
      )
      return { traceId }
    },

    async recordEvalScore(input: { tenantId: string; traceId: string; metric: string; score: number }) {
      const tid = assertValidTenantId(input.tenantId)
      const trace = tracesById.get(input.traceId)
      if (!trace) {
        throw new AppError('not_found', `Langfuse Trace 不存在: ${input.traceId}`)
      }
      if (trace.tenantId !== tid) {
        throw new AppError('forbidden', '禁止跨租户对其他商户的调用轨迹写入评估打分')
      }
      trace.scores[input.metric] = input.score
    },

    listTraces(tenantId: string) {
      const out: { traceId: string; traceName: string; scores: Record<string, number> }[] = []
      for (const trace of tracesById.values()) {
        if (trace.tenantId === tenantId) {
          out.push({
            traceId: trace.traceId,
            traceName: trace.traceName,
            scores: { ...trace.scores },
          })
        }
      }
      return out
    },
  }
}
