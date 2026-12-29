// 运营台写接口的共用守卫：默认只有 PLATFORM_ADMIN 与 OPERATIONS 可写，动账类按 R-046 另定角色；业务拒绝带 detailCode 返回。

import { randomUUID } from 'node:crypto'
import { MONEY_ROLES } from '@platform/core'
import type { OpsVerifiedStaff } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import type { getOpsDb } from './db'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from './ops-api-http'

export type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export interface OpsWriteContext {
  readonly db: OpsDb
  readonly staff: OpsVerifiedStaff
  readonly body: Readonly<Record<string, unknown>>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const OPS_WRITE_ROLES: ReadonlySet<string> = new Set(['PLATFORM_ADMIN', 'OPERATIONS'])
/** R-046: manual top-ups belong to finance and the platform administrator */
export const OPS_BANK_TOPUP_ROLES: ReadonlySet<string> = new Set(MONEY_ROLES)

export class OpsWriteError extends Error {
  constructor(
    readonly code: 'invalid_input' | 'forbidden' | 'not_found' | 'conflict',
    readonly detailCode?: string,
  ) {
    super(detailCode ?? code)
  }
}

/** 去首尾空白后长度在 [min, max] 之内；数据库侧原因上限为 500 字。 */
export function textField(value: unknown, min = 4, max = 500): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length < min || text.length > max) throw new OpsWriteError('invalid_input')
  return text
}

export function uuidField(value: unknown, missing: 'invalid_input' | 'not_found' = 'invalid_input'): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new OpsWriteError(missing)
  return value.toLowerCase()
}

export function idempotencyKeyField(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{16,128}$/.test(value)) throw new OpsWriteError('invalid_input')
  return value
}

export async function appendOpsAudit(
  tx: { query: (sql: string, params?: readonly unknown[]) => Promise<unknown> },
  entry: {
    readonly tenantId: string | null
    readonly staffId: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string
    readonly reason: string
    readonly metadata: Readonly<Record<string, unknown>>
  },
): Promise<string> {
  const id = randomUUID()
  await tx.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
     VALUES ($1::uuid, $2::uuid, 'STAFF', $3::uuid, $4, $5, $6::uuid, $7, $8::jsonb)`,
    [id, entry.tenantId, entry.staffId, entry.action, entry.targetType, entry.targetId, entry.reason, JSON.stringify(entry.metadata)],
  )
  return id
}

export async function handleOpsWrite(
  request: Request,
  reason: string,
  run: (context: OpsWriteContext) => Promise<{ readonly status?: number; readonly body: Readonly<Record<string, unknown>> }>,
  roles: ReadonlySet<string> = OPS_WRITE_ROLES,
): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason })
    if (auth instanceof Response) return auth
    if (!roles.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    const result = await run(auth)
    return opsJsonOk(result.body, result.status ?? 200)
  } catch (error) {
    if (error instanceof OpsWriteError) {
      return opsJsonFailure(error.code, undefined, error.detailCode ? { detailCode: error.detailCode } : undefined)
    }
    return mapOpsRouteError(error)
  }
}
