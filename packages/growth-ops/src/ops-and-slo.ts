// I1 运营跨租户访问留痕 + I2 恶意租户紧急冻结 + I5 GDPR/PDPA 合规工单 + I6 5 分钟合成探针与 SLO 评估。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, STAFF_ROLES, type StaffRole } from '@platform/core'
import type { SocialAndAnalyticsState } from './social-and-analytics.ts'
import type { ComplianceDsrTicket, ImmutableAuditLedger, ProbeSampleInput } from './types.ts'

const COMPLIANCE_DEADLINE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** I6-02 默认错误率告警阈值：100 bps (1%) */
const DEFAULT_MAX_ERROR_RATE_BPS = 100

/** 允许执行紧急冻结租户的高危风控角色（I1-08 / I2-03：排除纯客服 SUPPORT 与财务 FINANCE_OPS） */
const EMERGENCY_FREEZE_ROLES: ReadonlySet<StaffRole> = new Set(['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'])

interface MutableDsrTicket {
  readonly id: string
  readonly tenantId: string
  readonly kind: ComplianceDsrTicket['kind']
  readonly requesterEmailHash: string
  status: ComplianceDsrTicket['status']
  readonly dueAtIso: string
}

export interface OpsAndSloState {
  executeStaffCrossTenantAction(input: {
    staffId: string
    staffRole: StaffRole
    targetTenantId: string
    ticketId: string
    reason: string
    action: string
  }): Promise<void>
  emergencyFreezeTenant(input: {
    staffId: string
    staffRole: StaffRole
    tenantId: string
    reason: string
  }): Promise<{ siteFrozen: true; automationsPaused: true; cancelledSlots: number }>
  isTenantEmergencyFrozen(tenantId: string): boolean
  openComplianceTicket(input: { tenantId: string; kind: ComplianceDsrTicket['kind']; requesterEmail: string; nowIso: string }): ComplianceDsrTicket
  completeComplianceTicket(tenantId: string, ticketId: string): ComplianceDsrTicket
  recordSyntheticProbe(sample: ProbeSampleInput): void
  evaluateTenantSlo(tenantId: string, maxErrorRateBps?: number): { healthy: boolean; errorRateBps: number; p95LatencyMs: number }
}

function isValidStaffRole(role: StaffRole): boolean {
  return (STAFF_ROLES as readonly string[]).includes(role)
}

function toTicketSnapshot(ticket: MutableDsrTicket): ComplianceDsrTicket {
  return Object.freeze({
    id: ticket.id,
    tenantId: ticket.tenantId,
    kind: ticket.kind,
    requesterEmailHash: ticket.requesterEmailHash,
    status: ticket.status,
    dueAtIso: ticket.dueAtIso,
  })
}

interface StoredProbeSample extends ProbeSampleInput {
  readonly countHomepageNotFound: boolean
}

function isProbeFailure(sample: StoredProbeSample): boolean {
  if (sample.statusCode >= 500 || sample.statusCode === 408 || sample.statusCode === 0) {
    return true
  }
  return sample.countHomepageNotFound && sample.target === 'HOMEPAGE' && sample.statusCode === 404
}

/** 创建 I1/I2/I5/I6 运营治理、合规工单与 SLO 探针状态机 */
export function createOpsAndSloState(deps: { auditLedger: ImmutableAuditLedger; socialAndAnalytics: SocialAndAnalyticsState }): OpsAndSloState {
  const frozenTenants = new Set<string>()
  const complianceTickets = new Map<string, MutableDsrTicket>()
  const probesByTenant = new Map<string, StoredProbeSample[]>()

  return {
    // I1-09 平台员工跨租户访问必须填写工单号与理由，并写入不可篡改审计日志
    async executeStaffCrossTenantAction(input): Promise<void> {
      if (!isValidStaffRole(input.staffRole)) {
        throw new AppError('forbidden', `unsupported staff role: ${String(input.staffRole)}`)
      }

      const staffId = input.staffId.trim()
      const targetTenantId = input.targetTenantId.trim()
      const ticketId = input.ticketId.trim()
      const reason = input.reason.trim()
      const action = input.action.trim()

      if (!staffId || !targetTenantId || !ticketId || !reason || !action) {
        throw new AppError('invalid_input', 'staff cross-tenant action requires non-empty staffId, targetTenantId, ticketId, reason, and action')
      }

      await deps.auditLedger.record({
        tenantId: targetTenantId,
        actor: { type: 'STAFF', id: staffId },
        action: `staff.cross_tenant.${action}`,
        targetType: 'TENANT',
        targetId: targetTenantId,
        metadata: {
          staffRole: input.staffRole,
          ticketId,
          reason,
          action,
        },
      })
    },

    // I1-03 / I2-03 恶意租户一键紧急冻结：冻结站点、暂停自动化、取消全部 PLANNED 社媒槽位并写审计
    async emergencyFreezeTenant(input): Promise<{ siteFrozen: true; automationsPaused: true; cancelledSlots: number }> {
      if (!EMERGENCY_FREEZE_ROLES.has(input.staffRole)) {
        throw new AppError('forbidden', `staff role ${input.staffRole} is not permitted to emergency freeze tenants`)
      }

      const staffId = input.staffId.trim()
      const tenantId = input.tenantId.trim()
      const reason = input.reason.trim()

      if (!staffId || !tenantId || !reason) {
        throw new AppError('invalid_input', 'emergency freeze requires non-empty staffId, tenantId, and reason')
      }

      frozenTenants.add(tenantId)
      const cancelledSlots = deps.socialAndAnalytics.cancelAllPlannedSlotsForTenant(tenantId)

      await deps.auditLedger.record({
        tenantId,
        actor: { type: 'STAFF', id: staffId },
        action: 'tenant.emergency_freeze',
        targetType: 'TENANT',
        targetId: tenantId,
        metadata: {
          staffRole: input.staffRole,
          reason,
          siteFrozen: true,
          automationsPaused: true,
          cancelledSlots,
        },
      })

      return {
        siteFrozen: true,
        automationsPaused: true,
        cancelledSlots,
      }
    },

    isTenantEmergencyFrozen(tenantId: string): boolean {
      return frozenTenants.has(tenantId)
    },

    // I5-04 GDPR/PDPA 合规权利工单：邮箱以 SHA-256 哈希保存，不存明文，设定 30 天法定期限
    openComplianceTicket(input): ComplianceDsrTicket {
      const tenantId = input.tenantId.trim()
      const requesterEmail = input.requesterEmail.trim()
      const nowMs = Date.parse(input.nowIso)

      if (!tenantId || !requesterEmail || Number.isNaN(nowMs)) {
        throw new AppError('invalid_input', 'compliance ticket requires valid tenantId, requesterEmail, and nowIso')
      }

      const requesterEmailHash = createHash('sha256').update(requesterEmail).digest('hex')
      const dueAtIso = new Date(nowMs + COMPLIANCE_DEADLINE_DAYS * DAY_MS).toISOString()

      const ticket: MutableDsrTicket = {
        id: randomUUID(),
        tenantId,
        kind: input.kind,
        requesterEmailHash,
        status: 'OPEN',
        dueAtIso,
      }
      complianceTickets.set(ticket.id, ticket)
      return toTicketSnapshot(ticket)
    },

    // I5-04 / I5-08 合规工单履约闭环：校验租户归属后完成工单，并写审计留痕（仅含哈希）
    completeComplianceTicket(tenantId: string, ticketId: string): ComplianceDsrTicket {
      const ticket = complianceTickets.get(ticketId)
      if (!ticket || ticket.tenantId !== tenantId) {
        throw new AppError('not_found', `compliance ticket ${ticketId} not found for tenant`)
      }

      if (ticket.status === 'COMPLETED') {
        return toTicketSnapshot(ticket)
      }

      ticket.status = 'COMPLETED'
      void deps.auditLedger.record({
        tenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'compliance.dsr_completed',
        targetType: 'COMPLIANCE_TICKET',
        targetId: ticket.id,
        metadata: {
          kind: ticket.kind,
          requesterEmailHash: ticket.requesterEmailHash,
          dueAtIso: ticket.dueAtIso,
        },
      })

      return toTicketSnapshot(ticket)
    },

    // I6-02 记录 5 分钟合成探针样本（按租户隔离）
    recordSyntheticProbe(sample: ProbeSampleInput): void {
      const tenantId = sample.tenantId.trim()
      if (!tenantId || !Number.isFinite(sample.statusCode) || !Number.isFinite(sample.latencyMs) || sample.latencyMs < 0) {
        throw new AppError('invalid_input', 'invalid synthetic probe sample')
      }

      const bucket = probesByTenant.get(tenantId)
      const entry: StoredProbeSample = {
        tenantId,
        target: sample.target,
        statusCode: sample.statusCode,
        latencyMs: sample.latencyMs,
        countHomepageNotFound: !frozenTenants.has(tenantId),
      }
      if (bucket) {
        bucket.push(entry)
      } else {
        probesByTenant.set(tenantId, [entry])
      }
    },

    // I6-02 计算租户错误率万分比与 P95 延迟，判定 SLO 健康状态
    evaluateTenantSlo(tenantId: string, maxErrorRateBps = DEFAULT_MAX_ERROR_RATE_BPS): { healthy: boolean; errorRateBps: number; p95LatencyMs: number } {
      if (!Number.isFinite(maxErrorRateBps) || maxErrorRateBps < 0) {
        throw new AppError('invalid_input', 'maxErrorRateBps must be a non-negative number')
      }

      const samples = probesByTenant.get(tenantId) ?? []
      if (samples.length === 0) {
        return {
          healthy: true,
          errorRateBps: 0,
          p95LatencyMs: 0,
        }
      }

      let errorCount = 0
      const latencies: number[] = []
      for (const sample of samples) {
        if (isProbeFailure(sample)) {
          errorCount += 1
        }
        latencies.push(sample.latencyMs)
      }

      latencies.sort((a, b) => a - b)
      const p95Index = Math.min(latencies.length - 1, Math.max(0, Math.ceil(0.95 * latencies.length) - 1))
      const p95LatencyMs = latencies[p95Index] ?? 0
      const errorRateBps = Math.round((errorCount / samples.length) * 10_000)

      return {
        healthy: errorRateBps <= maxErrorRateBps,
        errorRateBps,
        p95LatencyMs,
      }
    },
  }
}
