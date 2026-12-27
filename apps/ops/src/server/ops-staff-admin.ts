// I1-08: a platform administrator adds and deactivates platform staff. Money actions need a second person, so without
// this only the first administrator exists. Each change needs a fresh authenticator code and is written to the audit log.

import { isAppError, STAFF_ROLES, type StaffRole } from '@platform/core'
import {
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
  getOpsStaffLoginLockStatusInDb,
  getOpsStaffTotpFactorStatusInDb,
  recordOpsStaffLoginInDb,
  verifyOpsStaffTotpInDb,
} from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { appendOpsAudit, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

const REASON = '运营台员工账号管理'
const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'
const EMAIL_RE = /^[^\s@+]+(\+[^\s@]*)?@[^\s@]+\.[^\s@]{2,}$/

/** boss+x@host is delivered to boss@host: the same person, not a second one */
const mailbox = (email: string) => email.toLowerCase().replace(/\+[^@]*@/, '@')

/** Shares the sign-in lock window: wrong and replayed codes count, five in 15 minutes lock */
export async function freshCode({ db, staff, body }: OpsWriteContext): Promise<void> {
  const code = typeof body.totpCode === 'string' ? body.totpCode.trim() : ''
  if (!/^\d{6}$/.test(code)) throw new OpsWriteError('invalid_input', 'INVALID_TOTP_FORMAT')
  const failure = { staffId: staff.staffId, email: staff.email, event: 'MFA_FAILED', method: 'TOTP' } as const
  if ((await getOpsStaffLoginLockStatusInDb(db, { staffId: staff.staffId })).locked) {
    await recordOpsStaffLoginInDb(db, { ...failure, failureReason: 'locked_15m' })
    throw new OpsWriteError('forbidden', 'TOTP_LOCKED')
  }
  const totp = await verifyOpsStaffTotpInDb(db, { staffId: staff.staffId, code })
  if (totp.verified) return
  if (totp.reason === 'factor_not_enrolled') throw new OpsWriteError('forbidden', 'TOTP_MISMATCH')
  const after = await recordOpsStaffLoginInDb(db, {
    ...failure,
    failureReason: totp.reason === 'replayed_code' ? 'replayed_totp_code' : 'wrong_totp_code',
  })
  throw new OpsWriteError('forbidden', after.locked ? 'TOTP_LOCKED' : 'TOTP_MISMATCH')
}

type Tx = Parameters<Parameters<OpsWriteContext['db']['asPlatform']>[1]>[0]

/** Serializes staff changes and re-reads the actor inside the transaction, so two administrators cannot remove each other */
async function lockStaffChanges(tx: Tx, actorId: string): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('create-first-staff'))")
  const actor = await tx.query("SELECT 1 FROM staff_account WHERE user_id = $1::uuid AND role = 'PLATFORM_ADMIN'", [actorId])
  if (actor.rows.length === 0) throw new OpsWriteError('forbidden')
}

/** Deactivated here before: a key still stored for them is a leftover, not a merchant's */
async function wasDeactivated(tx: Tx, userId: string): Promise<boolean> {
  const last = await tx.query<{ action: string }>(
    `SELECT action FROM audit_log
      WHERE target_type = 'staff_account' AND target_id = $1::uuid AND action IN ('staff_account.created', 'staff_account.deactivated')
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId],
  )
  return last.rows[0]?.action === 'staff_account.deactivated'
}

/** Throws when the address already belongs to a staff member, directly or through a +suffix */
async function refuseStaffAddress(tx: Tx, email: string): Promise<void> {
  const staff = await tx.query<{ email: string }>('SELECT u.email FROM staff_account s JOIN user_account u ON u.id = s.user_id WHERE u.email IS NOT NULL')
  if (staff.rows.some((row) => row.email.toLowerCase() === email)) throw new OpsWriteError('conflict', 'STAFF_EXISTS')
  if (staff.rows.some((row) => mailbox(row.email) === mailbox(email))) throw new OpsWriteError('conflict', 'SAME_MAILBOX')
}

async function addStaff(context: OpsWriteContext) {
  const { db, staff, body } = context
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new OpsWriteError('invalid_input', 'INVALID_EMAIL')
  const name = textField(body.displayName, 1, 80)
  const role = body.role as StaffRole
  if (!STAFF_ROLES.includes(role)) throw new OpsWriteError('invalid_input')
  const reason = textField(body.reason)
  await freshCode(context)

  const platform = { staffId: staff.staffId, reason: REASON }
  await db.asPlatform(platform, (tx) => refuseStaffAddress(tx, email))
  const found = await db.asAuth({ lookup: { email } }, (tx) =>
    tx.query<{ id: string }>('SELECT id::text AS id FROM user_account WHERE lower(email) = $1', [email]),
  )
  let userId = found.rows[0]?.id
  if (userId) {
    // A merchant's account, or one with its own authenticator, is never taken over: its key would be shown here
    const known = await db.asPlatform(platform, async (tx) => ({
      merchant: (await tx.query('SELECT 1 FROM membership WHERE user_id = $1::uuid LIMIT 1', [userId])).rows.length > 0,
      formerStaff: await wasDeactivated(tx, userId as string),
    }))
    const hasKey = userId !== SYSTEM_STAFF_ID && (await getOpsStaffTotpFactorStatusInDb(db, { staffId: userId })).hasTotpFactor
    if (known.merchant || userId === SYSTEM_STAFF_ID || (hasKey && !known.formerStaff)) throw new OpsWriteError('conflict', 'MERCHANT_ACCOUNT')
  } else {
    const created = await db.asAuth({ lookup: { email } }, (tx) =>
      tx.query<{ id: string }>('INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $2, now()) RETURNING id::text AS id', [
        email,
        name,
      ]),
    )
    userId = created.rows[0]?.id as string
  }
  const id = userId

  await db.asPlatform(platform, async (tx) => {
    await lockStaffChanges(tx, staff.staffId)
    await refuseStaffAddress(tx, email)
    await tx.query('UPDATE user_account SET display_name = $2 WHERE id = $1::uuid', [id, name])
    await tx.query('INSERT INTO staff_account (user_id, role, is_system) VALUES ($1::uuid, $2, false)', [id, role])
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: 'staff_account.created',
      targetType: 'staff_account',
      targetId: id,
      reason,
      metadata: { role },
    })
  })

  const bundle = generateOpsStaffTotpProvisioningBundle(email)
  try {
    await enrollOpsStaffTotpFactorInDb(db, { staffId: id, base32Key: bundle.base32Key })
  } catch (error) {
    // without a key the account could never sign in; take it back so that adding can be retried
    await db.asPlatform(platform, async (tx) => {
      await tx.query('DELETE FROM staff_account WHERE user_id = $1::uuid', [id])
      await appendOpsAudit(tx, {
        tenantId: null,
        staffId: staff.staffId,
        action: 'staff_account.creation_reverted',
        targetType: 'staff_account',
        targetId: id,
        reason,
        metadata: { role, because: 'authenticator key not stored' },
      })
    })
    throw error
  }
  // shown this once: only the encrypted seed is stored
  return { status: 201, body: { member: { staffId: id, email, displayName: name, role }, authenticator: { key: bundle.base32Key, uri: bundle.otpauthUri } } }
}

async function deactivateStaff(context: OpsWriteContext) {
  const { db, staff, body } = context
  const target = uuidField(body.targetStaffId, 'not_found')
  const reason = textField(body.reason)
  if (target === staff.staffId || target === SYSTEM_STAFF_ID) throw new OpsWriteError('forbidden', 'SELF_DEACTIVATION')
  await freshCode(context)

  // Read before the transaction: tells a retry of a half-finished deactivation from a finished one
  const hadKey = (await getOpsStaffTotpFactorStatusInDb(db, { staffId: target })).hasTotpFactor
  const merchant = await db.asPlatform({ staffId: staff.staffId, reason: REASON }, async (tx) => {
    await lockStaffChanges(tx, staff.staffId)
    const removed = await tx.query<{ role: string }>('DELETE FROM staff_account WHERE user_id = $1::uuid AND NOT is_system RETURNING role', [target])
    const previous = removed.rows[0]
    if (previous) {
      await appendOpsAudit(tx, {
        tenantId: null,
        staffId: staff.staffId,
        action: 'staff_account.deactivated',
        targetType: 'staff_account',
        targetId: target,
        reason,
        metadata: { previousRole: previous.role },
      })
    } else if (
      !hadKey ||
      !(await wasDeactivated(tx, target)) ||
      (await tx.query('SELECT 1 FROM staff_account WHERE user_id = $1::uuid', [target])).rows.length
    ) {
      throw new OpsWriteError('not_found')
    }
    await tx.query(`UPDATE session SET revoked_at = now(), revoked_reason = 'SECURITY' WHERE user_id = $1::uuid AND app = 'OPS' AND revoked_at IS NULL`, [
      target,
    ])
    return (await tx.query('SELECT 1 FROM membership WHERE user_id = $1::uuid LIMIT 1', [target])).rows.length > 0
  })
  // Keys are only reachable by the sign-in role, so this is a second step; repeating the request finishes it.
  // The first administrator may have been made from a merchant account, whose own authenticator stays
  if (!merchant) await db.asAuth({ userId: target }, (tx) => tx.query("DELETE FROM auth_factor WHERE user_id = $1::uuid AND kind = 'TOTP'", [target]))
  return { body: { deactivated: true } }
}

export async function manageOpsStaff(context: OpsWriteContext) {
  if (context.staff.staffRole !== 'PLATFORM_ADMIN') throw new OpsWriteError('forbidden')
  try {
    if (context.body.action === 'add') return await addStaff(context)
    if (context.body.action === 'deactivate') return await deactivateStaff(context)
  } catch (error) {
    if (isAppError(error) && error.code === 'conflict') throw new OpsWriteError('conflict')
    throw error
  }
  throw new OpsWriteError('invalid_input')
}
