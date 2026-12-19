// A6-06：全渠道失败通知接入运营告警与恢复（基于 worker 单租户计数，去重更新、读失败保活、归零单次恢复、再次非零另起、写审计且不泄密）。

import { randomUUID } from 'node:crypto'
import { AppError, type AuditSink } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'
import { readAllChannelsFailedCount } from './notification-failed-count.ts'

export const ALL_CHANNELS_FAILED_ALERT_KIND = 'ALL_CHANNELS_FAILED_NOTIFICATION' as const

export type AllChannelsFailedOpsAlertStatus = 'OPEN' | 'RESOLVED'
export type AllChannelsFailedSyncTransition = 'UNCHANGED' | 'OPENED' | 'UPDATED' | 'RESOLVED'

export interface AllChannelsFailedOpsAlert {
  readonly alertId: string
  readonly tenantId: string
  readonly alertKind: typeof ALL_CHANNELS_FAILED_ALERT_KIND
  readonly status: AllChannelsFailedOpsAlertStatus
  readonly failedNotifications: number
  readonly openedAtIso: string
  readonly updatedAtIso: string
  readonly resolvedAtIso: string | null
}

export interface AllChannelsFailedSyncResult {
  readonly tenantId: string
  readonly alertKind: typeof ALL_CHANNELS_FAILED_ALERT_KIND
  readonly failedNotifications: number
  readonly transition: AllChannelsFailedSyncTransition
  readonly alert: AllChannelsFailedOpsAlert | null
}

export interface AllChannelsFailedOpsAlertDeps {
  readonly db: Db
  readonly audit: AuditSink
  readonly now?: () => Date
  readonly readCount?: (db: Db, tenantId: string) => Promise<{ failedNotifications: string }>
}

export interface AllChannelsFailedOpsAlertMonitor {
  syncTenant(tenantId: string): Promise<AllChannelsFailedSyncResult>
  getActiveAlert(tenantId: string): AllChannelsFailedOpsAlert | null
  listAlertHistory(tenantId: string): readonly AllChannelsFailedOpsAlert[]
}

interface MutableAlert {
  readonly alertId: string
  readonly tenantId: string
  readonly alertKind: typeof ALL_CHANNELS_FAILED_ALERT_KIND
  status: AllChannelsFailedOpsAlertStatus
  failedNotifications: number
  readonly openedAtIso: string
  updatedAtIso: string
  resolvedAtIso: string | null
}

function freezeAlert(alert: MutableAlert): AllChannelsFailedOpsAlert {
  return Object.freeze({
    alertId: alert.alertId,
    tenantId: alert.tenantId,
    alertKind: alert.alertKind,
    status: alert.status,
    failedNotifications: alert.failedNotifications,
    openedAtIso: alert.openedAtIso,
    updatedAtIso: alert.updatedAtIso,
    resolvedAtIso: alert.resolvedAtIso,
  })
}

function parseNormalizedCount(raw: unknown): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new AppError('internal', 'Invalid normalized failed notification count')
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppError('internal', 'Normalized failed notification count out of safe integer range')
  }
  return value
}

export function createAllChannelsFailedOpsAlertMonitor(deps: AllChannelsFailedOpsAlertDeps): AllChannelsFailedOpsAlertMonitor {
  const nowFn = deps.now ?? (() => new Date())
  const readCountFn = deps.readCount ?? readAllChannelsFailedCount
  const activeByTenant = new Map<string, MutableAlert>()
  const historyByTenant = new Map<string, MutableAlert[]>()

  const pushHistory = (tenantId: string, alert: MutableAlert): void => {
    const existing = historyByTenant.get(tenantId)
    if (existing) {
      existing.push(alert)
    } else {
      historyByTenant.set(tenantId, [alert])
    }
  }

  return {
    async syncTenant(tenantIdInput: string): Promise<AllChannelsFailedSyncResult> {
      const tenantId = assertUuidInput(tenantIdInput, 'tenantId')

      let failedNotifications: number
      try {
        const res = await readCountFn(deps.db, tenantId)
        failedNotifications = parseNormalizedCount(res?.failedNotifications)
      } catch (err) {
        // 读失败绝不视为零，也绝不清除或修改当前告警状态；仅透出规范化错误码，不泄露原始错误。
        if (err instanceof AppError && (err.code === 'forbidden' || err.code === 'invalid_input')) {
          throw new AppError(err.code, err.code === 'forbidden' ? 'Notification failure counts require the worker database entry' : 'Invalid tenantId')
        }
        throw new AppError('internal', 'Failed to read all-channels failed notification count')
      }

      const ts = nowFn().toISOString()
      const active = activeByTenant.get(tenantId)

      if (failedNotifications === 0) {
        if (!active) {
          return {
            tenantId,
            alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
            failedNotifications: 0,
            transition: 'UNCHANGED',
            alert: null,
          }
        }

        active.status = 'RESOLVED'
        active.failedNotifications = 0
        active.updatedAtIso = ts
        active.resolvedAtIso = ts
        activeByTenant.delete(tenantId)
        const resolved = freezeAlert(active)

        await deps.audit.record({
          tenantId,
          actor: { type: 'SYSTEM', id: null },
          action: 'ops_alert.all_channels_failed.resolved',
          targetType: 'OPS_ALERT',
          targetId: resolved.alertId,
          metadata: {
            alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
            status: 'RESOLVED',
            failedNotifications: 0,
          },
        })

        return {
          tenantId,
          alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
          failedNotifications: 0,
          transition: 'RESOLVED',
          alert: resolved,
        }
      }

      if (!active) {
        const created: MutableAlert = {
          alertId: randomUUID(),
          tenantId,
          alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
          status: 'OPEN',
          failedNotifications,
          openedAtIso: ts,
          updatedAtIso: ts,
          resolvedAtIso: null,
        }
        activeByTenant.set(tenantId, created)
        pushHistory(tenantId, created)
        const snapshot = freezeAlert(created)

        await deps.audit.record({
          tenantId,
          actor: { type: 'SYSTEM', id: null },
          action: 'ops_alert.all_channels_failed.opened',
          targetType: 'OPS_ALERT',
          targetId: snapshot.alertId,
          metadata: {
            alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
            status: 'OPEN',
            failedNotifications,
          },
        })

        return {
          tenantId,
          alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
          failedNotifications,
          transition: 'OPENED',
          alert: snapshot,
        }
      }

      if (active.failedNotifications === failedNotifications) {
        active.updatedAtIso = ts
        return {
          tenantId,
          alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
          failedNotifications,
          transition: 'UNCHANGED',
          alert: freezeAlert(active),
        }
      }

      const previousFailedNotifications = active.failedNotifications
      active.failedNotifications = failedNotifications
      active.updatedAtIso = ts
      const updated = freezeAlert(active)

      await deps.audit.record({
        tenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'ops_alert.all_channels_failed.updated',
        targetType: 'OPS_ALERT',
        targetId: updated.alertId,
        metadata: {
          alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
          status: 'OPEN',
          failedNotifications,
          previousFailedNotifications,
        },
      })

      return {
        tenantId,
        alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
        failedNotifications,
        transition: 'UPDATED',
        alert: updated,
      }
    },

    getActiveAlert(tenantIdInput: string): AllChannelsFailedOpsAlert | null {
      const tenantId = assertUuidInput(tenantIdInput, 'tenantId')
      const active = activeByTenant.get(tenantId)
      return active ? freezeAlert(active) : null
    },

    listAlertHistory(tenantIdInput: string): readonly AllChannelsFailedOpsAlert[] {
      const tenantId = assertUuidInput(tenantIdInput, 'tenantId')
      const items = historyByTenant.get(tenantId) ?? []
      return items.map(freezeAlert)
    },
  }
}
