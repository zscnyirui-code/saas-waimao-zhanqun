// A5-15 / I1-03: the free limits in force for one tenant, and the change of its member or storage limit (reason, staff action, audit).
import { randomUUID } from 'node:crypto'
import { AppError, WALLET_ADJUSTMENT_ROLES } from '@platform/core'

import type { getOpsDb } from '@/server/db'
import { DEFAULT_FREE_LIMIT_MEMBERS } from '../../../../packages/db-repositories/src/member-invite.ts'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { readStorageUse } from '../../../../packages/db-repositories/src/storage-quota.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

/** The roles that may adjust a free limit, as for the traffic limit on /wallet-metering */
export const MEMBER_LIMIT_ROLES = WALLET_ADJUSTMENT_ROLES.FREE_QUOTA_CAP_ADJUST
export const MAX_MEMBER_LIMIT = 1000
export const MAX_STORAGE_LIMIT_GB = 1024
const GB = 1024 ** 3

// the defaults each limit is enforced with when the tenant has none of its own
const DEFAULT_SITES = 1
const DEFAULT_CUSTOM_DOMAINS = 2
const DEFAULT_STORAGE_BYTES = String(10 * GB)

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

/** What the tenant's stored files take, counted as the upload check counts them. */
export async function readOpsTenantStorageUsed(db: OpsDb, staffId: string, tenantId: string): Promise<string> {
  return db.asPlatform({ staffId, tenantId, reason: '运营台读取租户存储用量' }, async (tx) => String((await readStorageUse(tx)).usedBytes))
}

// the tenant column each changeable limit is stored in
const CHANGEABLE = {
  members: { column: 'free_limit_members', note: 'Member limit changed by the platform', key: 'member-limit' },
  storageBytes: { column: 'free_limit_storage_bytes', note: 'Storage limit changed by the platform', key: 'storage-limit' },
} as const

function reasonOf(body: Readonly<Record<string, unknown>>): string {
  const words = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (words.length < 4 || words.length > 500) throw new AppError('invalid_input', 'reason must be 4 to 500 characters')
  return words
}

function limitOf(value: unknown, max: number, field: string): number | null {
  if (value === null) return null
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max) return value
  throw new AppError('invalid_input', `${field} must be a whole number from 1 to ${max}, or null for the default`)
}

async function changeLimit(db: OpsDb, staffId: string, tenantId: string, kind: keyof typeof CHANGEABLE, value: string | null, words: string): Promise<void> {
  if (!isValidOpsUuid(tenantId)) throw new AppError('not_found', 'Tenant not found')
  // the merchant reads the action's audit row, so the column holds fixed text and the staff words stay in params
  const { column, note, key } = CHANGEABLE[kind]
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason: note, allowedRoles: MEMBER_LIMIT_ROLES })
  await db.asPlatform({ staffId: staff.staffId, tenantId, reason: note }, async (tx) => {
    const before = await tx.query<{ value: string | null }>(`SELECT ${column}::text AS value FROM tenant WHERE id = $1::uuid FOR UPDATE`, [tenantId])
    if (!before.rows[0]) throw new AppError('not_found', 'Tenant not found')
    const from = before.rows[0].value
    if (from === value) return
    await tx.query(`UPDATE tenant SET ${column} = $2::bigint WHERE id = $1::uuid`, [tenantId, value])
    const stored = (v: string | null) => (v === null ? null : Number(v))
    await tx.query(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'FREE_LIMIT_ADJUST', 'tenant', $2, $3::jsonb, $4, 'NONE', $5)`,
      [staff.staffId, tenantId, JSON.stringify({ limit: kind, from: stored(from), to: stored(value), reason: words }), note, `${key}:${randomUUID()}`],
    )
  })
}

export async function setOpsTenantMemberLimit(
  db: OpsDb,
  staffId: string,
  tenantId: string,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly memberLimit: number | null }> {
  const words = reasonOf(body)
  const limit = limitOf(body.memberLimit, MAX_MEMBER_LIMIT, 'memberLimit')
  await changeLimit(db, staffId, tenantId, 'members', limit === null ? null : String(limit), words)
  return { memberLimit: limit }
}

export async function setOpsTenantStorageLimit(
  db: OpsDb,
  staffId: string,
  tenantId: string,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly storageLimitGb: number | null }> {
  const words = reasonOf(body)
  const limit = limitOf(body.storageLimitGb, MAX_STORAGE_LIMIT_GB, 'storageLimitGb')
  await changeLimit(db, staffId, tenantId, 'storageBytes', limit === null ? null : String(BigInt(limit) * BigInt(GB)), words)
  return { storageLimitGb: limit }
}
