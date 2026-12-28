// A5-10 / 决策 85：预算超支冻结审批接口 POST /api/wallet/holds/[holdId]/decision（OWNER/FINANCE，即有钱包写权限的角色）。
// /wallet/refund-dispute 页用 action 字段提交，其余调用方用 decision 字段。

import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { NextResponse } from 'next/server'
import { MODEL_TASK_CODES } from '@/server/ai-credits'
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

type ParsedHoldDecision =
  | {
      readonly intent: 'approve'
      readonly capUnit: 'minor' | 'cent_10k'
      readonly requestedNewCap: bigint | null
      readonly estimatedCostCents: bigint | null
    }
  | { readonly intent: 'stop' }
  | { readonly intent: 'pause' }
  | { readonly intent: 'resume' }

function parsePositiveBigIntField(rawVal: unknown): bigint | null | 'invalid' {
  if (rawVal === undefined || rawVal === null) return null
  if (typeof rawVal === 'number') {
    if (!Number.isSafeInteger(rawVal) || rawVal <= 0) return 'invalid'
    return BigInt(rawVal)
  }
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim()
    if (!/^[1-9]\d{0,14}$/.test(trimmed)) return 'invalid'
    return BigInt(trimmed)
  }
  return 'invalid'
}

function parseDecisionBody(raw: unknown): ParsedHoldDecision | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>

  if (obj.action === 'PAUSE_IMMEDIATE') {
    return { intent: 'pause' }
  }
  if (obj.action === 'RESUME_WITHIN_CAP') {
    return { intent: 'resume' }
  }
  if (obj.decision === 'stop' || obj.action === 'REJECT_RELEASE_HOLD' || obj.action === 'ABORT_RELEASE_HOLD') {
    return { intent: 'stop' }
  }

  const isCostCapApprove = obj.action === 'APPROVE_NEW_CAP'
  const isApprove = isCostCapApprove || obj.decision === 'approve' || obj.action === 'AUTHORIZE_OVERAGE'
  if (!isApprove) return null

  const rawCap = isCostCapApprove
    ? (obj.approvedCapCents ?? obj.approvedCapMinor)
    : (obj.requestedNewCapMinor ?? obj.requestedNewCapCents ?? obj.authorizedCapMinor)
  const parsedCap = parsePositiveBigIntField(rawCap)
  if (parsedCap === 'invalid') return null

  const parsedEst = isCostCapApprove ? parsePositiveBigIntField(obj.estimatedCostCents) : null
  if (parsedEst === 'invalid') return null

  return {
    intent: 'approve',
    capUnit: isCostCapApprove ? 'cent_10k' : 'minor',
    requestedNewCap: parsedCap,
    estimatedCostCents: parsedEst,
  }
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

function toFnvShortJobRef(rawUuid: string, prefix: 'JOB' | 'HLD'): string {
  const seed = rawUuid.trim().toLowerCase()
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${prefix}-${(hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)}`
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
                (task_key = ANY($2::text[]) AND created_at > now() - interval '15 minutes') AS running
           FROM hold
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 200`,
        [session.tenantId, MODEL_TASK_CODES],
      )

      const upperTarget = trimmedHoldId.toUpperCase()
      const row = listRes.rows.find(
        (candidate) =>
          candidate.id.toUpperCase() === upperTarget ||
          toShortWalletCode(candidate.id, 'HLD') === upperTarget ||
          toFnvShortJobRef(candidate.id, 'JOB') === upperTarget ||
          toFnvShortJobRef(candidate.id, 'HLD') === upperTarget,
      )
      if (!row) return { kind: 'not_found' as const }

      const shortRef = toShortWalletCode(row.id, 'HLD')

      if (parsed.intent === 'resume') {
        if (row.status === 'SETTLED') return { kind: 'already_closed' as const, status: row.status }
        const currentAmount = toBigIntSafe(row.amount_micros)
        const currentCeiling = toBigIntSafe(row.ceiling_micros)
        const authRes = await tx.query<{ ok: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM audit_log
              WHERE tenant_id = $1::uuid
                AND target_type = 'hold'
                AND target_id = $2::uuid
                AND action IN ('wallet.hold_overage_authorized', 'wallet.hold_cap_approved')
           ) AS ok`,
          [session.tenantId, row.id],
        )
        const wasApproved = Boolean(authRes.rows[0]?.ok)
        if (!wasApproved && currentCeiling * 2n > currentAmount * 3n) {
          return { kind: 'requires_secondary_confirm' as const }
        }
        const receipt = await recordDecision(tx, session, row.id, 'wallet.hold_resumed', {
          ceilingMicros: row.ceiling_micros,
        })
        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: 'resumed' as const,
            status: row.status,
            frozenHoldCents: row.status === 'ACTIVE' ? Number(currentAmount / 10_000n) : 0,
            ...receipt,
          },
        }
      }

      if (row.status !== 'ACTIVE') return { kind: 'already_closed' as const, status: row.status }

      if (parsed.intent === 'stop' || parsed.intent === 'pause') {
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
        const auditAction = parsed.intent === 'pause' ? 'wallet.hold_paused' : 'wallet.hold_released'
        const receipt = await recordDecision(tx, session, row.id, auditAction, { releasedAmountMicros: row.amount_micros })
        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: parsed.intent === 'pause' ? ('paused' as const) : ('stopped' as const),
            status: 'RELEASED' as const,
            frozenHoldCents: 0,
            closedAt: toIsoString(updated.closed_at),
            ...receipt,
          },
        }
      }

      const scale = microsPerMinorUnit(row.currency)
      const unitFactor = parsed.capUnit === 'cent_10k' ? 10_000n : scale
      const currentAmount = toBigIntSafe(row.amount_micros)
      const currentCeiling = toBigIntSafe(row.ceiling_micros)
      const nextCeiling = parsed.requestedNewCap !== null ? parsed.requestedNewCap * unitFactor : currentCeiling
      if (nextCeiling < currentAmount) {
        return { kind: 'ceiling_below_amount' as const }
      }
      if (parsed.estimatedCostCents !== null && nextCeiling < parsed.estimatedCostCents * 10_000n) {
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
        ...(parsed.estimatedCostCents !== null ? { estimatedCostCents: String(parsed.estimatedCostCents) } : {}),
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
          frozenHoldCents: Number(currentAmount / 10_000n),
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
    if (outcome.kind === 'requires_secondary_confirm') {
      return NextResponse.json({ code: 'requires_secondary_confirm' }, { status: 409 })
    }
    if (outcome.kind === 'ceiling_below_amount') {
      return NextResponse.json({ code: 'ceiling_below_amount' }, { status: 400 })
    }

    return jsonOk(outcome.payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
