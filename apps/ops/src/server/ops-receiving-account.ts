// A5-06：平台收款账户，只有 PLATFORM_ADMIN 能看、能改；每次保存记一条审计。

import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from './ops-api-http'
import { appendOpsAudit, type OpsWriteContext, OpsWriteError, textField } from './ops-finance-write'

export async function readReceivingAccount(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取平台收款账户')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || auth.staff.staffRole !== 'PLATFORM_ADMIN') return opsJsonFailure('forbidden')
    const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取平台收款账户' }, async (tx) => {
      const res = await tx.query<Record<string, string>>(
        `SELECT account_name AS "accountName", bank_name AS "bankName", account_number AS "accountNumber",
                swift_bic AS "swiftBic", currency
           FROM platform_receiving_account`,
      )
      return res.rows
    })
    return opsJsonOk({ account: rows[0] ?? null })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

function matching(value: unknown, pattern: RegExp): string {
  const text = textField(value, 1, 64).toUpperCase()
  if (!pattern.test(text)) throw new OpsWriteError('invalid_input')
  return text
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
  const reason = textField(body.reason)
  await db.asPlatform({ staffId: staff.staffId, reason: '运营台保存平台收款账户' }, async (tx) => {
    const saved = await tx.query<{ id: string }>(
      `INSERT INTO platform_receiving_account (account_name, bank_name, account_number, swift_bic, currency, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::uuid)
       ON CONFLICT (singleton) DO UPDATE SET account_name = EXCLUDED.account_name, bank_name = EXCLUDED.bank_name,
         account_number = EXCLUDED.account_number, swift_bic = EXCLUDED.swift_bic, currency = EXCLUDED.currency,
         updated_by = EXCLUDED.updated_by, updated_at = now()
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
      metadata: { bankName: account.bankName, currency: account.currency, accountLast4: account.accountNumber.slice(-4) },
    })
  })
  return { body: { saved: true } }
}
