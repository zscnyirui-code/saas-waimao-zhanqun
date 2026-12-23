// A5-10 / 决策 85：预算超支冻结审批接口 POST /api/wallet/holds/[holdId]/decision（OWNER/ADMIN/FINANCE）。
import { NextResponse } from 'next/server'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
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
}

function parseDecisionBody(raw: unknown): { decision: 'approve' | 'stop'; requestedNewCapMinor: bigint | null } | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const decision = obj.decision === 'approve' ? 'approve' : obj.decision === 'stop' ? 'stop' : null
  if (!decision) return null

  if (decision === 'stop') {
    return { decision, requestedNewCapMinor: null }
  }

  const rawCap = obj.requestedNewCapMinor ?? obj.requestedNewCapCents
  if (rawCap === undefined || rawCap === null) {
    return { decision, requestedNewCapMinor: null }
  }
  const num = typeof rawCap === 'number' ? rawCap : typeof rawCap === 'string' ? Number(rawCap.trim()) : Number.NaN
  if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(num)) {
    return null
  }
  return { decision, requestedNewCapMinor: BigInt(num) }
}

export async function POST(request: Request, context: { params: Promise<{ holdId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const { holdId } = await context.params
    const trimmedHoldId = String(holdId ?? '').trim()
    if (!trimmedHoldId || trimmedHoldId.length > 80) {
      return jsonFailure('invalid_input')
    }

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return jsonFailure('invalid_input')
    }

    const parsed = parseDecisionBody(rawBody)
    if (!parsed) {
      return jsonFailure('invalid_input')
    }

    const db = await getDb()
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: false }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      const listRes = await tx.query<HoldDecisionRow>(
        `SELECT id, currency, status, amount_micros::text AS amount_micros, ceiling_micros::text AS ceiling_micros, task_key, closed_at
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
        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: 'stopped' as const,
            status: 'RELEASED' as const,
            closedAt: toIsoString(updated.closed_at),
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

      return {
        kind: 'ok' as const,
        payload: {
          id: shortRef,
          holdId: shortRef,
          decision: 'approved' as const,
          status: 'ACTIVE' as const,
          ceilingMicros: nextCeiling.toString(),
          requestedNewCapMinor: Number(nextCeiling / scale),
        },
      }
    })

    if (outcome.kind === 'not_found') return jsonFailure('not_found')
    if (outcome.kind === 'already_closed') {
      return NextResponse.json({ code: 'hold_already_closed', status: outcome.status }, { status: 409 })
    }
    if (outcome.kind === 'ceiling_below_amount') {
      return NextResponse.json({ code: 'ceiling_below_amount' }, { status: 400 })
    }

    return jsonOk(outcome.payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
