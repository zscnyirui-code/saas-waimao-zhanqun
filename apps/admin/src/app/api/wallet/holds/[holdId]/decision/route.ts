// A5-10 / 决策 85：预算超支冻结审批接口 POST /api/wallet/holds/[holdId]/decision（OWNER/FINANCE，即有钱包写权限的角色）。
// /wallet/refund-dispute 页用 action 字段提交，其余调用方用 decision 字段。
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { NextResponse } from 'next/server'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toIsoString, toShortWalletCode } from '../../../_shared'

export const dynamic = 'force-dynamic'

interface HoldDecisionRow {
  id: string
  currency: string
  status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
  amount_micros: string
  ceiling_micros: string
  task_key: string
  closed_at: Date | string | null
  /** a model call that may still be in progress (its hold is released as abandoned after 15 minutes, ai-credits.ts) */
  running?: boolean
}

function parseDecisionBody(raw: unknown): { decision: 'approve' | 'stop'; requestedNewCapMinor: bigint | null } | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const decision =
    obj.decision === 'approve' || obj.action === 'AUTHORIZE_OVERAGE'
      ? 'approve'
      : obj.decision === 'stop' || obj.action === 'REJECT_RELEASE_HOLD'
        ? 'stop'
        : null
  if (!decision) return null

  if (decision === 'stop') {
    return { decision, requestedNewCapMinor: null }
  }

  const rawCap = obj.requestedNewCapMinor ?? obj.requestedNewCapCents ?? obj.authorizedCapMinor
  if (rawCap === undefined || rawCap === null) {
    return { decision, requestedNewCapMinor: null }
  }
  const num = typeof rawCap === 'number' ? rawCap : typeof rawCap === 'string' ? Number(rawCap.trim()) : Number.NaN
  if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(num)) {
    return null
  }
  return { decision, requestedNewCapMinor: BigInt(num) }
}

/** The audit row is the receipt of the decision, and where the page reads an approval back from */
async function recordDecision(tx: Tx, session: AdminSession, holdId: string, action: string, metadata: Record<string, string>) {
  const res = await tx.query<{ id: string; created_at: Date | string }>(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'hold', $4::uuid, $5::jsonb)
     RETURNING id::text AS id, created_at`,
    [session.tenantId, session.userId, action, holdId, JSON.stringify(metadata)],
  )
  const row = res?.rows[0]
  return row ? { receiptRef: toShortWalletCode(row.id, 'RCP'), actedAt: toIsoString(row.created_at) } : {}
}

export async function POST(request: Request, context: { params: Promise<{ holdId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const { session } = gated

    const { holdId } = await context.params
    const trimmedHoldId = String(holdId ?? '').trim()
    if (!trimmedHoldId || trimmedHoldId.length > 80) {
      return jsonFailure('invalid_input')
    }

    const parsed = parseDecisionBody(gated.body)
    if (!parsed) {
      return jsonFailure('invalid_input')
    }

    const db = await getDb()
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: false }, async (tx) => {
      // spec 7.2: an admin can look at the wallet but not decide about its money
      if ((await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })) === 'ADMIN') {
        throw new AppError('forbidden', 'Owner or finance role required')
      }

      const listRes = await tx.query<HoldDecisionRow>(
        `SELECT id, currency, status, amount_micros::text AS amount_micros, ceiling_micros::text AS ceiling_micros, task_key, closed_at,
                (task_key = 'site.patch' AND created_at > now() - interval '15 minutes') AS running
           FROM hold
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 200`,
        [session.tenantId],
      )

      const upperTarget = trimmedHoldId.toUpperCase()
      const row = listRes.rows.find((candidate) => candidate.id.toUpperCase() === upperTarget || toShortWalletCode(candidate.id, 'HLD') === upperTarget)
      if (!row) return { kind: 'not_found' as const }
      if (row.status !== 'ACTIVE') return { kind: 'already_closed' as const, status: row.status }

      const shortRef = toShortWalletCode(row.id, 'HLD')
      if (parsed.decision === 'stop') {
        // Releasing it now would make the charge of the finished call fail, and the answer free
        if (row.running) return { kind: 'running' as const }
        const upd = await tx.query<{ closed_at: Date | string }>(
          `UPDATE hold
              SET status = 'RELEASED',
                  closed_at = now()
            WHERE tenant_id = $1::uuid
              AND id = $2::uuid
              AND status = 'ACTIVE'
          RETURNING closed_at`,
          [session.tenantId, row.id],
        )
        const updated = upd.rows[0]
        if (!updated) return { kind: 'already_closed' as const, status: row.status }
        const receipt = await recordDecision(tx, session, row.id, 'wallet.hold_released', { releasedAmountMicros: row.amount_micros })
        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: 'stopped' as const,
            status: 'RELEASED' as const,
            closedAt: toIsoString(updated.closed_at),
            ...receipt,
          },
        }
      }

      const scale = microsPerMinorUnit(row.currency)
      const currentAmount = toBigIntSafe(row.amount_micros)
      const currentCeiling = toBigIntSafe(row.ceiling_micros)
      const nextCeiling = parsed.requestedNewCapMinor !== null ? parsed.requestedNewCapMinor * scale : currentCeiling
      if (nextCeiling < currentAmount) {
        return { kind: 'ceiling_below_amount' as const }
      }

      await tx.query(
        `UPDATE hold
            SET ceiling_micros = $3::bigint
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
            AND status = 'ACTIVE'`,
        [session.tenantId, row.id, nextCeiling.toString()],
      )

      const receipt = await recordDecision(tx, session, row.id, 'wallet.hold_overage_authorized', {
        previousCeilingMicros: row.ceiling_micros,
        ceilingMicros: nextCeiling.toString(),
      })

      return {
        kind: 'ok' as const,
        payload: {
          id: shortRef,
          holdId: shortRef,
          decision: 'approved' as const,
          status: 'ACTIVE' as const,
          ceilingMicros: nextCeiling.toString(),
          requestedNewCapMinor: Number(nextCeiling / scale),
          ...receipt,
        },
      }
    })

    if (outcome.kind === 'not_found') return jsonFailure('not_found')
    if (outcome.kind === 'already_closed') {
      return NextResponse.json({ code: 'hold_already_closed', status: outcome.status }, { status: 409 })
    }
    if (outcome.kind === 'running') {
      return NextResponse.json({ code: 'hold_running' }, { status: 409 })
    }
    if (outcome.kind === 'ceiling_below_amount') {
      return NextResponse.json({ code: 'ceiling_below_amount' }, { status: 400 })
    }

    return jsonOk(outcome.payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
