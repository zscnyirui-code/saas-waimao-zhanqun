import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { adjudicateOpsAppealInDb, canStaffAdjudicateAppeals, loadOpsAppealsSnapshot, type OpsAppealOutcome } from '@/server/ops-appeals'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('Ops appeals API list')
    if (auth instanceof Response) return auth
    const snapshot = await loadOpsAppealsSnapshot()
    if (snapshot.appeals === null) {
      return opsJsonFailure('external_unavailable')
    }
    return opsJsonOk({
      appeals: snapshot.appeals,
      canAdjudicate: canStaffAdjudicateAppeals(auth.staff.staffRole, auth.qaTenantIds),
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: 'Ops appeal adjudication' })
    if (mut instanceof Response) return mut

    const rawRef = typeof mut.body.appealRef === 'string' ? mut.body.appealRef : typeof mut.body.id === 'string' ? mut.body.id : ''
    const rawOutcome = typeof mut.body.outcome === 'string' ? mut.body.outcome.trim().toUpperCase() : ''
    const rawNote = typeof mut.body.decisionNote === 'string' ? mut.body.decisionNote : typeof mut.body.reason === 'string' ? mut.body.reason : ''
    const rawIdem = typeof mut.body.idempotencyKey === 'string' ? mut.body.idempotencyKey : undefined

    if (rawOutcome !== 'UPHELD' && rawOutcome !== 'OVERTURNED') {
      return opsJsonFailure('invalid_input', 400, { detail: 'invalid_outcome' })
    }

    const result = await adjudicateOpsAppealInDb({
      db: mut.db,
      staffId: mut.staff.staffId,
      staffRole: mut.staff.staffRole,
      targetRef: rawRef,
      outcome: rawOutcome as OpsAppealOutcome,
      decisionNote: rawNote,
      idempotencyKey: rawIdem,
    })

    if (!result.ok) {
      return opsJsonFailure(result.code, result.status, result.detail ? { detail: result.detail } : undefined)
    }

    return opsJsonOk({
      ok: true,
      appeal: result.appeal,
      actionRef: result.actionRef,
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
