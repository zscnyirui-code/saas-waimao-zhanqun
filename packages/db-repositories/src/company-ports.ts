// B3-02: change only the ordered list of ports on an existing merchant profile.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

type Ports = readonly string[] | null

function isTextArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && [...value].every((entry) => typeof entry === 'string')
}

function parsePorts(value: unknown, field: string, allowBlank: boolean): Ports {
  if (value === null) return null
  if (!isTextArray(value) || (!allowBlank && value.some((entry) => entry.trim().length === 0))) {
    throw new AppError('invalid_input', `${field} must be an array of port names or null`)
  }
  return [...value]
}

function samePorts(left: Ports, right: Ports): boolean {
  if (left === null || right === null) return left === right
  return left.length === right.length && left.every((port, index) => port === right[index])
}

export async function setMerchantCompanyPorts(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  edit: { readonly expectedPorts: Ports; readonly ports: Ports },
): Promise<{ readonly ports: Ports; readonly changed: boolean }> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const expectedPorts = parsePorts(edit.expectedPorts, 'expectedPorts', true)
  const ports = parsePorts(edit.ports, 'ports', false)

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'company profile write access required')

      // Lock the profile before comparing, so concurrent changes to this key cannot be lost.
      const profile = await tx.query<{ ports: unknown }>(`SELECT trade_terms -> 'ports' AS ports FROM company_profile WHERE tenant_id = $1::uuid FOR UPDATE`, [
        tenantId,
      ])
      const current = profile.rows[0]
      if (!current) throw new AppError('not_found', 'company profile does not exist')
      if (current.ports !== null && !isTextArray(current.ports)) throw new AppError('conflict', 'stored ports are not a text list')
      if (samePorts(current.ports, ports)) return { ports, changed: false }
      if (!samePorts(current.ports, expectedPorts)) throw new AppError('conflict', 'ports changed since they were read')

      // SQL NULL means clear the key. An empty JSON array is an explicit stored list.
      const updated = await tx.query(
        `UPDATE company_profile
         SET trade_terms = CASE WHEN $2::jsonb IS NULL THEN trade_terms - 'ports'
                                ELSE jsonb_set(trade_terms, '{ports}', $2::jsonb) END
         WHERE tenant_id = $1::uuid AND app_member_can($1::uuid, 'fact.manage', 'write')
         RETURNING tenant_id`,
        [tenantId, ports === null ? null : JSON.stringify(ports)],
      )
      if (updated.rows.length !== 1) throw new AppError('forbidden', 'company profile write access required')
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'company_profile.ports.set',
        targetType: 'COMPANY_PROFILE',
        targetId: tenantId,
        metadata: { field: 'ports', operation: ports === null ? 'clear' : 'set' },
      })
      return { ports, changed: true }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'company profile write access required')
    }
    throw error
  }
}
