// A5-06：平台收款账户，只有 PLATFORM_ADMIN 能看、能改；每次保存记一条审计。

import { isWalletCurrency } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from './ops-api-http'
import { appendOpsAudit, type OpsWriteContext, OpsWriteError, textField } from './ops-finance-write'
import { verifyApprovalCode } from './ops-wallet-writes'

const ACCOUNT_SQL = `SELECT account_name AS "accountName", bank_name AS "bankName", account_number AS "accountNumber",
       swift_bic AS "swiftBic", currency, updated_at::text AS "updatedAt"
  FROM platform_receiving_account`

export async function readReceivingAccount(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取平台收款账户')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || auth.staff.staffRole !== 'PLATFORM_ADMIN') return opsJsonFailure('forbidden')
    const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取平台收款账户' }, async (tx) => {
      const res = await tx.query<Record<string, string>>(ACCOUNT_SQL)
      return res.rows
    })
    const { updatedAt = null, ...account } = rows[0] ?? {}
    return opsJsonOk({ account: updatedAt === null ? null : account, updatedAt })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

function matching(value: unknown, pattern: RegExp): string {
  const text = textField(value, 1, 64).toUpperCase()
  if (!pattern.test(text)) throw new OpsWriteError('invalid_input')
  return text
}

/** An IBAN is two letters, two check digits and up to 30 more; anything else is an ordinary account number. */
function hasWrongIbanCheckDigits(accountNumber: string): boolean {
  const iban = accountNumber.replace(/[ -]/g, '')
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false
  const digits = [...iban.slice(4), ...iban.slice(0, 4)].map((c) => Number.parseInt(c, 36)).join('')
  return BigInt(digits) % 97n !== 1n
}

export async function saveReceivingAccount({ db, staff, body }: OpsWriteContext) {
  if (staff.staffRole !== 'PLATFORM_ADMIN') throw new OpsWriteError('forbidden')
  const account = {
    accountName: textField(body.accountName, 1, 200),
    bankName: textField(body.bankName, 1, 200),
    accountNumber: matching(body.accountNumber, /^[A-Z0-9][A-Z0-9 -]{3,63}$/),
    swiftBic: matching(body.swiftBic, /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/),
    currency: matching(body.currency, /^[A-Z]{3}$/),
  }
  if (!isWalletCurrency(account.currency) || hasWrongIbanCheckDigits(account.accountNumber)) throw new OpsWriteError('invalid_input')
  const reason = textField(body.reason)
  const totpCode = typeof body.totpCode === 'string' ? body.totpCode.trim() : ''
  if (!/^\d{6}$/.test(totpCode)) throw new OpsWriteError('invalid_input', 'INVALID_TOTP_FORMAT')
  await verifyApprovalCode(db, staff, totpCode)
  await db.asPlatform({ staffId: staff.staffId, reason: '运营台保存平台收款账户' }, async (tx) => {
    // The first save has no row to lock, so the lock is on the table's single slot
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('platform-receiving-account'))")
    const [previous] = (await tx.query<Record<string, string>>(`${ACCOUNT_SQL} FOR UPDATE`)).rows
    const { updatedAt = null, ...before } = previous ?? {}
    // The version the administrator was looking at: someone else's save in between is not overwritten
    if (updatedAt !== (body.updatedAt || null)) throw new OpsWriteError('conflict', 'ACCOUNT_CHANGED')
    const saved = await tx.query<{ id: string }>(
      `INSERT INTO platform_receiving_account (account_name, bank_name, account_number, swift_bic, currency, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::uuid)
       ON CONFLICT (singleton) DO UPDATE SET account_name = EXCLUDED.account_name, bank_name = EXCLUDED.bank_name,
         account_number = EXCLUDED.account_number, swift_bic = EXCLUDED.swift_bic, currency = EXCLUDED.currency,
         updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()
       RETURNING id::text AS id`,
      [account.accountName, account.bankName, account.accountNumber, account.swiftBic, account.currency, staff.staffId],
    )
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: 'wallet.receiving_account_saved',
      targetType: 'platform_receiving_account',
      targetId: saved.rows[0]?.id ?? '',
      reason,
      metadata: { before: previous ? before : null, after: account },
    })
  })
  return { body: { saved: true } }
}
