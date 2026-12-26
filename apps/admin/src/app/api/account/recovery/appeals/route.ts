import { type AppealFormValues, RECOVERY_COOLDOWN_SEC, validateAppealForm } from '@/app/login/recover/factor-recovery-model'
import { openRecoveryTicketInDb, recoveryReference } from '@/server/account-recovery-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readOptionalJsonObject, verifySameOriginMutationRequest } from '@/server/team-members-pg'
import { isVerificationMailConfigured, sendMail } from '@/server/verification-mail'

export const dynamic = 'force-dynamic'

/** Public: the person cannot sign in. The answer never says whether the workspace or the account exists. */
export async function POST(request: Request): Promise<Response> {
  try {
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    const checked = validateAppealForm((body ?? {}) as unknown as AppealFormValues)
    if (!checked.valid) return jsonFailure('invalid_input')

    const appeal = checked.normalized
    const reference = recoveryReference(appeal)
    const emails = await openRecoveryTicketInDb(await getDb(), appeal)
    // Not awaited, so the response time does not tell whether anyone was emailed
    void Promise.all(
      emails.map((email) =>
        sendMail({
          email,
          subject: `Security alert: account recovery requested (${reference}) / 安全提醒：有人申请恢复账号`,
          text: [
            `Someone asked to recover the account ${appeal.accountEmail} in your workspace ${appeal.workspaceIdentifier}. Nothing changes for at least 72 hours.`,
            `If this was not expected, sign in, open a support ticket and quote ${reference} to have the request cancelled.`,
            '',
            `有人申请恢复工作区 ${appeal.workspaceIdentifier} 的账号 ${appeal.accountEmail}，至少 72 小时内不会有任何变更。`,
            `如非本人或同事操作，请登录后台提交工单并注明 ${reference}，要求取消该申请。`,
          ].join('\n'),
        }),
      ),
    )
    return jsonOk(
      {
        ok: true,
        ticketCode: reference,
        cooldownRemainingSec: RECOVERY_COOLDOWN_SEC,
        notificationChannel: isVerificationMailConfigured() ? 'in_app_and_email' : 'in_app_only',
      },
      201,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}
