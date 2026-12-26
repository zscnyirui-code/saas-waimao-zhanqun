// A5-10 / 决策 85：预算超支冻结与 1.5x 成本上限审批接口 POST /api/wallet/holds/[holdId]/decision（OWNER/ADMIN/FINANCE）。
import { currencyExponent } from '@platform/core'
import { NextResponse } from 'next/server'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toIsoString, toShortWalletCode } from '../../../_shared'

export const dynamic = 'force-dynamic'

const MAX_MINOR_CAP = 1_000_000_000_000n

interface HoldDecisionRow {
  id: string
  currency: string
  status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
  amount_micros: string
  ceiling_micros: string
  task_key: string
  closed_at: Date | string | null
}

interface PreflightAuditRow {
  target_id: string
  metadata: Record<string, unknown> | null
  action: string
}

type DecisionIntent = 'approve' | 'release' | 'pause' | 'resume'

interface ParsedDecisionBody {
  readonly source: 'legacy' | 'action'
  readonly intent: DecisionIntent
  readonly rawAction: string
  readonly capMinor: bigint | null
  readonly estimatedCostMinor: bigint | null
}

function microsFactorForCurrency(rawCurrency: string | null | undefined): bigint {
  const upper = String(rawCurrency ?? '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(upper)) {
    const exp = currencyExponent(upper)
    if (exp === 0) return 1_000_000n
    if (exp === 3) return 1_000n
    return 10_000n
  }
  return microsPerMinorUnit(upper)
}

function fnv1aShortRef(rawUuid: string, prefix: 'HLD' | 'JOB'): string {
  const seed = rawUuid.trim().toLowerCase()
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${prefix}-${(hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)}`
}

function matchesHoldIdentifier(rawUuid: string, upperTarget: string): boolean {
  return (
    rawUuid.toUpperCase() === upperTarget ||
    toShortWalletCode(rawUuid, 'HLD') === upperTarget ||
    fnv1aShortRef(rawUuid, 'HLD') === upperTarget ||
    fnv1aShortRef(rawUuid, 'JOB') === upperTarget
  )
}

function parseOptionalPositiveMinor(rawCap: unknown): bigint | null | 'invalid' {
  if (rawCap === undefined || rawCap === null) return null
  if (typeof rawCap === 'number') {
    if (!Number.isSafeInteger(rawCap) || rawCap <= 0) return 'invalid'
    const big = BigInt(rawCap)
    return big <= MAX_MINOR_CAP ? big : 'invalid'
  }
  if (typeof rawCap === 'string') {
    const trimmed = rawCap.trim()
    if (!/^[1-9]\d{0,12}$/.test(trimmed)) return 'invalid'
    const big = BigInt(trimmed)
    return big > 0n && big <= MAX_MINOR_CAP ? big : 'invalid'
  }
  return 'invalid'
}

function parseDecisionBody(raw: unknown): ParsedDecisionBody | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  if (obj.decision === 'approve' || obj.decision === 'stop') {
    if (obj.decision === 'stop') {
      return {
        source: 'legacy',
        intent: 'release',
        rawAction: 'stop',
        capMinor: null,
        estimatedCostMinor: null,
      }
    }
    const parsedCap = parseOptionalPositiveMinor(obj.requestedNewCapMinor ?? obj.requestedNewCapCents)
    if (parsedCap === 'invalid') return null
    return {
      source: 'legacy',
      intent: 'approve',
      rawAction: 'approve',
      capMinor: parsedCap,
      estimatedCostMinor: null,
    }
  }

  const action = typeof obj.action === 'string' ? obj.action.trim() : ''
  if (action === 'AUTHORIZE_OVERAGE' || action === 'APPROVE_NEW_CAP') {
    const parsedCap = parseOptionalPositiveMinor(obj.authorizedCapMinor ?? obj.approvedCapMinor ?? obj.requestedNewCapMinor ?? obj.requestedNewCapCents)
    if (parsedCap === null || parsedCap === 'invalid') return null
    const parsedEst = parseOptionalPositiveMinor(obj.estimatedCostMinor)
    if (parsedEst === 'invalid') return null
    return {
      source: 'action',
      intent: 'approve',
      rawAction: action,
      capMinor: parsedCap,
      estimatedCostMinor: parsedEst,
    }
  }

  if (action === 'REJECT_RELEASE_HOLD' || action === 'ABORT_RELEASE_HOLD') {
    return {
      source: 'action',
      intent: 'release',
      rawAction: action,
      capMinor: null,
      estimatedCostMinor: null,
    }
  }

  if (action === 'PAUSE_IMMEDIATE') {
    return {
      source: 'action',
      intent: 'pause',
      rawAction: action,
      capMinor: null,
      estimatedCostMinor: null,
    }
  }

  if (action === 'RESUME_WITHIN_CAP') {
    return {
      source: 'action',
      intent: 'resume',
      rawAction: action,
      capMinor: null,
      estimatedCostMinor: null,
    }
  }

  return null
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
      const row = listRes.rows.find((candidate) => matchesHoldIdentifier(candidate.id, upperTarget))

      if (!row) {
        if (parsed.source === 'action') {
          const preflightRes = await tx.query<PreflightAuditRow>(
            `SELECT target_id::text AS target_id, metadata, action
               FROM audit_log
              WHERE tenant_id = $1::uuid
                AND target_type = 'cost_cap_preflight'
                AND target_id IS NOT NULL
              ORDER BY created_at DESC
              LIMIT 200`,
            [session.tenantId],
          )
          const matchedPreflight = (preflightRes?.rows ?? []).find(
            (item) =>
              matchesHoldIdentifier(item.target_id, upperTarget) ||
              (typeof item.metadata?.clientJobRef === 'string' && item.metadata.clientJobRef.toUpperCase() === upperTarget),
          )
          if (matchedPreflight) {
            if (matchedPreflight.metadata?.uiState === 'ABORTED_RELEASED') {
              return { kind: 'already_closed' as const, status: 'RELEASED' as const }
            }
            const nextUiState =
              parsed.intent === 'release'
                ? 'ABORTED_RELEASED'
                : parsed.intent === 'pause'
                  ? 'PAUSED'
                  : parsed.intent === 'approve'
                    ? 'RESUMED_AT_NEW_CAP'
                    : 'RUNNING_WITHIN_CAP'
            const auditIns = await tx.query<{ id: string; created_at: Date | string }>(
              `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
               VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.cost_cap_preflight_decided', 'cost_cap_preflight', $3::uuid, $4::jsonb)
               RETURNING id::text AS id, created_at`,
              [
                session.tenantId,
                session.userId,
                matchedPreflight.target_id,
                JSON.stringify({
                  ...(matchedPreflight.metadata ?? {}),
                  action: parsed.rawAction,
                  uiState: nextUiState,
                  ...(parsed.capMinor !== null ? { approvedCapMinor: parsed.capMinor.toString() } : {}),
                }),
              ],
            )
            const auditRow = auditIns?.rows?.[0]
            const shortPreflightRef = toShortWalletCode(matchedPreflight.target_id, 'HLD')
            const actedAt = toIsoString(auditRow?.created_at)
            const receiptRef = auditRow?.id ? toShortWalletCode(auditRow.id, 'RCP') : toShortWalletCode(matchedPreflight.target_id, 'RCP')
            return {
              kind: 'ok' as const,
              payload: {
                id: shortPreflightRef,
                holdId: shortPreflightRef,
                decision: parsed.intent === 'release' ? ('stopped' as const) : ('approved' as const),
                action: parsed.rawAction,
                status: parsed.intent === 'release' ? ('RELEASED' as const) : ('ACTIVE' as const),
                uiState: nextUiState,
                receiptRef,
                actedAt,
              },
            }
          }
        }
        return { kind: 'not_found' as const }
      }

      if (row.status !== 'ACTIVE') return { kind: 'already_closed' as const, status: row.status }

      const shortRef = toShortWalletCode(row.id, 'HLD')
      const scale = microsFactorForCurrency(row.currency)
      const currentAmount = toBigIntSafe(row.amount_micros)
      const currentCeiling = toBigIntSafe(row.ceiling_micros)

      if (parsed.intent === 'release') {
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

        const auditAction =
          parsed.rawAction === 'REJECT_RELEASE_HOLD'
            ? 'wallet.hold_overage_rejected'
            : parsed.rawAction === 'ABORT_RELEASE_HOLD'
              ? 'wallet.hold_aborted_released'
              : 'wallet.hold_released'
        const auditRes = await tx.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, $3, 'hold', $4::uuid, $5::jsonb)
           RETURNING id::text AS id, created_at`,
          [
            session.tenantId,
            session.userId,
            auditAction,
            row.id,
            JSON.stringify({
              decision: 'stopped',
              action: parsed.rawAction,
              uiState: 'ABORTED_RELEASED',
              releasedAmountMicros: currentAmount.toString(),
              previousCeilingMicros: currentCeiling.toString(),
              currency: row.currency,
            }),
          ],
        )
        const auditRow = auditRes?.rows?.[0]
        const closedIso = toIsoString(updated.closed_at)
        const releasedMinor = currentAmount / scale

        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: 'stopped' as const,
            action: parsed.rawAction,
            status: 'RELEASED' as const,
            releasedHoldMinor: releasedMinor.toString(),
            releasedHoldCents: Number(releasedMinor),
            closedAt: closedIso,
            actedAt: closedIso,
            receiptRef: auditRow?.id ? toShortWalletCode(auditRow.id, 'RCP') : toShortWalletCode(row.id, 'RCP'),
          },
        }
      }

      if (parsed.intent === 'pause' || parsed.intent === 'resume') {
        const uiState = parsed.intent === 'pause' ? 'PAUSED' : 'RUNNING_WITHIN_CAP'
        const auditAction = parsed.intent === 'pause' ? 'wallet.hold_paused' : 'wallet.hold_resumed'
        const auditRes = await tx.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, $3, 'hold', $4::uuid, $5::jsonb)
           RETURNING id::text AS id, created_at`,
          [
            session.tenantId,
            session.userId,
            auditAction,
            row.id,
            JSON.stringify({
              action: parsed.rawAction,
              uiState,
              ceilingMicros: currentCeiling.toString(),
              currency: row.currency,
            }),
          ],
        )
        const auditRow = auditRes?.rows?.[0]
        const actedAt = toIsoString(auditRow?.created_at)
        return {
          kind: 'ok' as const,
          payload: {
            id: shortRef,
            holdId: shortRef,
            decision: parsed.intent === 'pause' ? ('paused' as const) : ('approved' as const),
            action: parsed.rawAction,
            status: 'ACTIVE' as const,
            uiState,
            actedAt,
            receiptRef: auditRow?.id ? toShortWalletCode(auditRow.id, 'RCP') : toShortWalletCode(row.id, 'RCP'),
          },
        }
      }

      const nextCeiling = parsed.capMinor !== null ? parsed.capMinor * scale : currentCeiling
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

      const auditAction = parsed.rawAction === 'AUTHORIZE_OVERAGE' ? 'wallet.hold_overage_authorized' : 'wallet.hold_cap_approved'
      const nextCapMinor = nextCeiling / scale
      const auditRes = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, $3, 'hold', $4::uuid, $5::jsonb)
         RETURNING id::text AS id, created_at`,
        [
          session.tenantId,
          session.userId,
          auditAction,
          row.id,
          JSON.stringify({
            decision: 'approved',
            action: parsed.rawAction,
            uiState: 'RESUMED_AT_NEW_CAP',
            previousCeilingMicros: currentCeiling.toString(),
            ceilingMicros: nextCeiling.toString(),
            authorizedCapMinor: nextCapMinor.toString(),
            ...(parsed.estimatedCostMinor !== null ? { estimatedCostMinor: parsed.estimatedCostMinor.toString() } : {}),
            currency: row.currency,
          }),
        ],
      )
      const auditRow = auditRes?.rows?.[0]
      const actedAt = toIsoString(auditRow?.created_at)

      return {
        kind: 'ok' as const,
        payload: {
          id: shortRef,
          holdId: shortRef,
          decision: 'approved' as const,
          action: parsed.rawAction,
          status: 'ACTIVE' as const,
          ceilingMicros: nextCeiling.toString(),
          requestedNewCapMinor: Number(nextCapMinor),
          authorizedCapMinor: nextCapMinor.toString(),
          actedAt,
          receiptRef: auditRow?.id ? toShortWalletCode(auditRow.id, 'RCP') : toShortWalletCode(row.id, 'RCP'),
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
