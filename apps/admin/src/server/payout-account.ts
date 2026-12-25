// The merchant's own bank account for bank transfer payments (E2-05, E2-08). Owner only. A new account needs a fresh
// two-factor code and waits 24 hours before it can be turned on (both also enforced by the 0600 trigger). The account
// number is stored encrypted and never returned here: the page only shows the last four characters.
import type { Db, Tx } from '@platform/db'
import { encryptPayoutDetails, fieldKey, payoutFingerprint } from '@platform/db-repositories/payout-details'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from './api-http'
import { getDb } from './db'
import { refuseStepUp } from './psp-connection'
import type { AdminSession } from './session'
import { resendConfig, sendMailWithReceipt } from './verification-mail'

const compact = (value: string) => value.replace(/[\s-]/g, '').toUpperCase()

export const payoutAccountSchema = z.strictObject({
  holderName: z.string().trim().min(1).max(200),
  bankName: z.string().trim().min(1).max(200),
  bankCountry: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  accountNumber: z
    .string()
    .max(80)
    .transform(compact)
    .pipe(z.string().regex(/^[A-Z0-9]{4,34}$/)),
  swiftBic: z
    .string()
    .max(20)
    .transform(compact)
    .pipe(z.string().regex(/^([A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?)?$/)),
  bankAddress: z.string().trim().max(300),
})

const isOwner = async (tx: Tx, session: AdminSession) =>
  (await tx.query<{ role: string | null }>('SELECT app_member_role($1::uuid, $2::uuid) AS role', [session.tenantId, session.userId])).rows[0]?.role === 'OWNER'

async function listAccounts(tx: Tx) {
  const { rows } = await tx.query<{
    id: string
    holder_name: string
    bank_name: string
    bank_country: string
    swift_bic: string | null
    currency: string
    account_last4: string
    status: 'PENDING' | 'ACTIVE'
    cooling_off_until: Date | string
    cooled: boolean
    replaces_id: string | null
  }>(
    `SELECT id, holder_name, bank_name, bank_country, swift_bic, currency, account_last4, status, cooling_off_until,
            cooling_off_until <= now() AS cooled, replaces_id
       FROM payout_account
      WHERE tenant_id = app_tenant_id() AND status IN ('PENDING', 'ACTIVE')
      ORDER BY currency, created_at`,
  )
  return rows.map((row) => ({
    id: row.id,
    holderName: row.holder_name,
    bankName: row.bank_name,
    bankCountry: row.bank_country.trim(),
    swiftBic: row.swift_bic,
    currency: row.currency,
    accountLast4: row.account_last4,
    status: row.status,
    coolingOffUntilIso: new Date(row.cooling_off_until).toISOString(),
    canActivate: row.status === 'PENDING' && row.cooled,
    replaces: row.replaces_id !== null,
  }))
}

const audit = (tx: Tx, session: AdminSession, action: string, id: string) =>
  tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'payout_account', $4::uuid)`,
    [session.tenantId, session.userId, action, id],
  )

interface AccountNotice {
  readonly accountId: string
  readonly event: 'added' | 'activated'
  readonly bankName: string
  readonly currency: string
  readonly tail: string
}

/** The notice e-mails the database queued (1218), sent once. Without a mail provider they stay queued. */
async function sendAccountNotices(db: Db, session: AdminSession, notice: AccountNotice): Promise<void> {
  if (!resendConfig()) return
  const memberCtx = { ...session, actor: 'MEMBER' } as const
  const queued = await db.asTenant(
    memberCtx,
    async (tx) =>
      (
        await tx.query<{ delivery_id: string; to_email: string; locale: string | null }>("SELECT * FROM e2_claim_payout_mails($1::uuid, $2, 'resend')", [
          notice.accountId,
          notice.event,
        ])
      ).rows,
  )
  const account = `${notice.bankName} · ${notice.currency} · •••• ${notice.tail}`
  const added = notice.event === 'added'
  for (const mail of queued) {
    const receipt = await sendMailWithReceipt({
      email: mail.to_email,
      ...(mail.locale?.startsWith('zh')
        ? {
            subject: added ? '新增了收款银行账户' : '收款银行账户已启用',
            text: `${added ? '您的工作区新增了收款银行账户，24 小时冷静期后才能启用' : '您工作区的收款银行账户已启用'}：${account}。如非本人操作，请立即让所有者在“设置 > 收款”中处理。`,
          }
        : {
            subject: added ? 'A receiving bank account was added' : 'A receiving bank account is now in use',
            text: `${added ? 'A receiving bank account was added to your workspace and can be turned on after a 24-hour cooling period' : 'A receiving bank account of your workspace is now in use'}: ${account}. If this was not expected, have the owner act under Settings > Payments at once.`,
          }),
    })
    await db.asTenant(memberCtx, (tx) => tx.query('SELECT e2_record_payout_mail($1::uuid, $2, $3)', [mail.delivery_id, receipt.messageId, receipt.failure]))
  }
}

export async function listPayoutAccounts(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) =>
      (await isOwner(tx, session)) ? jsonOk({ accounts: await listAccounts(tx) }) : jsonFailure('forbidden'),
    )
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function addPayoutAccount(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { session, body } = gated
    const db = await getDb()
    if (!(await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => isOwner(tx, session)))) return jsonFailure('forbidden')
    const parsed = payoutAccountSchema.safeParse(body)
    if (!parsed.success) return jsonFailure('invalid_input', undefined, { field: parsed.error.issues[0]?.path[0] })
    const key = fieldKey()
    if (!key) return jsonFailure('external_unavailable', 503)
    const refused = await refuseStepUp(db, session, request.headers.get('x-step-up-code'))
    if (refused) return refused

    const input = parsed.data
    const sealed = encryptPayoutDetails({ accountNumber: input.accountNumber, bankAddress: input.bankAddress || null }, key, session.tenantId)
    const fingerprint = payoutFingerprint(input.accountNumber, input.swiftBic || input.bankCountry, input.currency, key)
    let notice: AccountNotice | undefined
    const response = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      // One account per currency: two requests at once must not both become "the" account
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('payout_account:' || $1, 0))`, [session.tenantId])
      const sameCurrency = (await listAccounts(tx)).filter((row) => row.currency === input.currency)
      if (sameCurrency.some((row) => row.status === 'PENDING')) return jsonFailure('conflict', undefined, { reason: 'change_pending' })
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, swift_bic, currency, account_last4,
                                     details_enc, fingerprint, replaces_id, created_by, created_mfa_at, cooling_off_until)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid, $11::uuid, now(), now() + interval '24 hours')
         RETURNING id`,
        [
          session.tenantId,
          input.holderName,
          input.bankName,
          input.bankCountry,
          input.swiftBic || null,
          input.currency,
          input.accountNumber.slice(-4),
          sealed,
          fingerprint,
          sameCurrency[0]?.id ?? null,
          session.userId,
        ],
      )
      const id = inserted.rows[0]?.id
      if (!id) return jsonFailure('external_unavailable', 503)
      await audit(tx, session, 'payout_account.added', id)
      notice = { accountId: id, event: 'added', bankName: input.bankName, currency: input.currency, tail: input.accountNumber.slice(-4) }
      return jsonOk({ accounts: await listAccounts(tx) }, 201)
    })
    // After the commit: a mail problem must not undo or hide a stored account
    if (notice) await sendAccountNotices(db, session, notice).catch(() => undefined)
    return response
  } catch (error) {
    return mapRouteError(error)
  }
}

const actionSchema = z.strictObject({ action: z.enum(['activate', 'cancel']) })

/** Turn a new account on after its cooling period (the replaced one is retired by the database), or cancel it before */
export async function changePayoutAccount(request: Request, id: string): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { session, body } = gated
    const db = await getDb()
    let notice: AccountNotice | undefined
    const response = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      if (!(await isOwner(tx, session))) return jsonFailure('forbidden')
      const parsed = actionSchema.safeParse(body)
      if (!parsed.success) return jsonFailure('invalid_input')
      const row = isValidUuid(id) ? (await listAccounts(tx)).find((account) => account.id === id) : undefined
      if (!row) return jsonFailure('not_found')
      if (row.status !== 'PENDING') return jsonFailure('conflict')
      const activate = parsed.data.action === 'activate'
      if (activate && !row.canActivate) return jsonFailure('precondition_failed', undefined, { reason: 'cooling_off' })
      await tx.query('UPDATE payout_account SET status = $2 WHERE id = $1::uuid', [id, activate ? 'ACTIVE' : 'CANCELLED'])
      await audit(tx, session, activate ? 'payout_account.activated' : 'payout_account.cancelled', id)
      if (activate) notice = { accountId: id, event: 'activated', bankName: row.bankName, currency: row.currency, tail: row.accountLast4 }
      return jsonOk({ accounts: await listAccounts(tx) })
    })
    if (notice) await sendAccountNotices(db, session, notice).catch(() => undefined)
    return response
  } catch (error) {
    return mapRouteError(error)
  }
}
