// J5-08 / J5-09 / CH-5：跨系统租户开户、停用与级联删除编排器。
// 任一系统 purge 失败时不中断其余系统，记录失败并返回 completed: false，支持幂等重跑补齐并留存删除证明。

import { AppError } from '@platform/core'
import { sha256Hex } from './guards.ts'
import type { ExternalTenantMapping, ProvisionOrchestrator, TenantSystemLifecycle } from './types.ts'

interface ProvisionSnapshot {
  readonly idempotencyKey: string
  readonly mappings: readonly ExternalTenantMapping[]
}

export function createProvisionOrchestrator(): ProvisionOrchestrator {
  const systems = new Map<string, TenantSystemLifecycle>()
  const mappingsByTenant = new Map<string, Map<string, ExternalTenantMapping>>()
  const provisionSnapshots = new Map<string, ProvisionSnapshot>()
  const completedPurgeProofs = new Map<string, Map<string, string>>()

  const getTenantMap = (tenantId: string): Map<string, ExternalTenantMapping> => {
    let map = mappingsByTenant.get(tenantId)
    if (!map) {
      map = new Map<string, ExternalTenantMapping>()
      mappingsByTenant.set(tenantId, map)
    }
    return map
  }

  return {
    registerSystem(sys: TenantSystemLifecycle): void {
      systems.set(sys.systemCode, sys)
    },

    async provisionAll(tenantId: string, idempotencyKey: string): Promise<readonly ExternalTenantMapping[]> {
      const cached = provisionSnapshots.get(tenantId)
      const registeredCodes = [...systems.keys()]
      if (
        cached &&
        cached.idempotencyKey === idempotencyKey &&
        cached.mappings.length === registeredCodes.length &&
        cached.mappings.every((m, idx) => m.systemCode === registeredCodes[idx])
      ) {
        return cached.mappings
      }

      const tenantMap = getTenantMap(tenantId)
      const purgeMap = completedPurgeProofs.get(tenantId)
      const out: ExternalTenantMapping[] = []

      for (const sys of systems.values()) {
        purgeMap?.delete(sys.systemCode)
        const existing = tenantMap.get(sys.systemCode)
        if (existing && existing.status === 'ACTIVE' && cached?.idempotencyKey === idempotencyKey) {
          out.push(existing)
          continue
        }
        const { externalOrgId } = await sys.provisionTenant(tenantId, idempotencyKey)
        const mapping: ExternalTenantMapping = {
          tenantId,
          systemCode: sys.systemCode,
          externalOrgId,
          status: 'ACTIVE',
          updatedAtIso: new Date().toISOString(),
        }
        tenantMap.set(sys.systemCode, mapping)
        out.push(mapping)
      }

      provisionSnapshots.set(tenantId, {
        idempotencyKey,
        mappings: out,
      })
      return out
    },

    async suspendAll(tenantId: string): Promise<void> {
      const tenantMap = mappingsByTenant.get(tenantId)
      for (const sys of systems.values()) {
        await sys.suspendTenant(tenantId)
        const existing = tenantMap?.get(sys.systemCode)
        if (existing && existing.status !== 'DELETED') {
          tenantMap?.set(sys.systemCode, {
            ...existing,
            status: 'SUSPENDED',
            updatedAtIso: new Date().toISOString(),
          })
        }
      }
    },

    async resumeAll(tenantId: string): Promise<void> {
      const tenantMap = mappingsByTenant.get(tenantId)
      for (const sys of systems.values()) {
        if (!sys.resumeTenant) {
          throw new AppError('precondition_failed', `${sys.systemCode} 未实现 resumeTenant（J5-08）`, { systemCode: sys.systemCode })
        }
        await sys.resumeTenant(tenantId)
        const existing = tenantMap?.get(sys.systemCode)
        if (existing && existing.status === 'SUSPENDED') {
          tenantMap?.set(sys.systemCode, {
            ...existing,
            status: 'ACTIVE',
            updatedAtIso: new Date().toISOString(),
          })
        }
      }
    },

    async exportAll(tenantId: string) {
      const out: { systemCode: string; records: readonly unknown[] }[] = []
      for (const sys of systems.values()) {
        if (!sys.exportTenantData) {
          throw new AppError('precondition_failed', `${sys.systemCode} 未实现 exportTenantData（J5-09）`, { systemCode: sys.systemCode })
        }
        out.push(await sys.exportTenantData(tenantId))
      }
      return { tenantId, systems: out }
    },

    async purgeAll(tenantId: string): Promise<{
      readonly completed: boolean
      readonly results: readonly {
        systemCode: string
        ok: boolean
        proofId?: string
        error?: string
      }[]
    }> {
      let purgeProofs = completedPurgeProofs.get(tenantId)
      if (!purgeProofs) {
        purgeProofs = new Map<string, string>()
        completedPurgeProofs.set(tenantId, purgeProofs)
      }

      const tenantMap = mappingsByTenant.get(tenantId)
      const results: {
        systemCode: string
        ok: boolean
        proofId?: string
        error?: string
      }[] = []
      let allCompleted = true

      for (const sys of systems.values()) {
        const previousProof = purgeProofs.get(sys.systemCode)
        if (previousProof && !(await sys.hasAnyTenantData(tenantId))) {
          results.push({
            systemCode: sys.systemCode,
            ok: true,
            proofId: previousProof,
          })
          continue
        }

        try {
          const res = await sys.purgeTenantData(tenantId)
          const remaining = await sys.hasAnyTenantData(tenantId)
          if (remaining) {
            allCompleted = false
            results.push({
              systemCode: sys.systemCode,
              ok: false,
              error: `${sys.systemCode} 删除后仍残留租户数据`,
            })
            continue
          }
          const proofId =
            res.proofId && res.proofId.trim().length > 0 ? res.proofId : `proof-${sys.systemCode}-${sha256Hex(`${tenantId}:${sys.systemCode}`).slice(0, 12)}`
          purgeProofs.set(sys.systemCode, proofId)
          results.push({
            systemCode: sys.systemCode,
            ok: true,
            proofId,
          })
        } catch (err) {
          allCompleted = false
          const message = err instanceof Error ? err.message : '未知跨系统删除异常'
          results.push({
            systemCode: sys.systemCode,
            ok: false,
            error: message,
          })
        }
      }

      if (allCompleted) {
        provisionSnapshots.delete(tenantId)
        if (tenantMap) {
          const nowIso = new Date().toISOString()
          for (const [systemCode, mapping] of tenantMap.entries()) {
            tenantMap.set(systemCode, {
              ...mapping,
              status: 'DELETED',
              updatedAtIso: nowIso,
            })
          }
        }
      }

      return {
        completed: allCompleted,
        results,
      }
    },

    getMappings(tenantId: string): readonly ExternalTenantMapping[] {
      const tenantMap = mappingsByTenant.get(tenantId)
      if (!tenantMap) {
        return []
      }
      return [...tenantMap.values()]
    },
  }
}
