// A5-15 / I1-03: the free limits in force for one tenant, and the change of its member limit (reason, staff action, audit).
import { randomUUID } from 'node:crypto'
import { AppError, WALLET_ADJUSTMENT_ROLES } from '@platform/core'

import type { getOpsDb } from '@/server/db'
import { DEFAULT_FREE_LIMIT_MEMBERS } from '../../../../packages/db-repositories/src/member-invite.ts'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

/** The roles that may adjust a free limit, as for the traffic limit on /wallet-metering */
export const MEMBER_LIMIT_ROLES = WALLET_ADJUSTMENT_ROLES.FREE_QUOTA_CAP_ADJUST
export const MAX_MEMBER_LIMIT = 1000

// the defaults each limit is enforced with when the tenant has none of its own
const DEFAULT_SITES = 1
const DEFAULT_CUSTOM_DOMAINS = 2
const DEFAULT_STORAGE_BYTES = String(10 * 1024 ** 3)

interface Limit<T> {
  readonly limit: T
  readonly own: boolean
}
export interface OpsTenantLimits {
  readonly members: Limit<number> & { readonly used: number }
  readonly sites: Limit<number>
  readonly customDomains: Limit<number>
  readonly storageBytes: Limit<string>
  readonly monthlyPageviews: Limit<string | null>
}

export async function readOpsTenantLimits(db: OpsDb, staffId: string, tenantId: string): Promise<OpsTenantLimits | null> {
  const reason = '运营台读取租户免费资源上限'
  return db.asPlatform({ staffId, tenantId, reason }, async (tx) => {
    const found = await tx.query<{
      members: number | null
      sites: number | null
      domains: number | null
      storage: string | null
      pageviews: string | null
      used: number
    }>(
      `SELECT t.free_limit_members AS members, t.free_limit_sites AS sites, t.free_limit_custom_domains AS domains,
              t.free_limit_storage_bytes::text AS storage, t.free_limit_monthly_pageviews::text AS pageviews,
              (SELECT count(*)::int FROM membership m WHERE m.tenant_id = t.id AND m.status = 'ACTIVE') AS used
         FROM tenant t WHERE t.id = $1::uuid`,
      [tenantId],
    )
    const row = found.rows[0]
    if (!row) return null
    const inForce = <T>(value: T | null, fallback: T): Limit<T> => ({ limit: value ?? fallback, own: value !== null })
    return {
      members: { ...inForce(row.members, DEFAULT_FREE_LIMIT_MEMBERS), used: row.used },
      sites: inForce(row.sites, DEFAULT_SITES),
      customDomains: inForce(row.domains, DEFAULT_CUSTOM_DOMAINS),
      storageBytes: inForce(row.storage, DEFAULT_STORAGE_BYTES),
      monthlyPageviews: inForce<string | null>(row.pageviews, null),
    }
  })
}

export async function setOpsTenantMemberLimit(
  db: OpsDb,
  staffId: string,
  tenantId: string,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly memberLimit: number | null }> {
  const words = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (words.length < 4 || words.length > 500) throw new AppError('invalid_input', 'reason must be 4 to 500 characters')
  const limit = body.memberLimit
  if (limit !== null && !(typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_MEMBER_LIMIT)) {
    throw new AppError('invalid_input', 'memberLimit must be a whole number from 1 to 1000, or null for the default')
  }
  if (!isValidOpsUuid(tenantId)) throw new AppError('not_found', 'Tenant not found')
  // the merchant reads the action's audit row, so the column holds fixed text and the staff words stay in params
  const note = 'Member limit changed by the platform'
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason: note, allowedRoles: MEMBER_LIMIT_ROLES })
  await db.asPlatform({ staffId: staff.staffId, tenantId, reason: note }, async (tx) => {
    const before = await tx.query<{ members: number | null }>('SELECT free_limit_members AS members FROM tenant WHERE id = $1::uuid FOR UPDATE', [tenantId])
    if (!before.rows[0]) throw new AppError('not_found', 'Tenant not found')
    if (before.rows[0].members === limit) return
    await tx.query('UPDATE tenant SET free_limit_members = $2::int WHERE id = $1::uuid', [tenantId, limit])
    await tx.query(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'FREE_LIMIT_ADJUST', 'tenant', $2, $3::jsonb, $4, 'NONE', $5)`,
      [
        staff.staffId,
        tenantId,
        JSON.stringify({ limit: 'members', from: before.rows[0].members, to: limit, reason: words }),
        note,
        `member-limit:${randomUUID()}`,
      ],
    )
  })
  return { memberLimit: limit }
}
