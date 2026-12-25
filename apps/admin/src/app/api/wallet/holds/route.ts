// A5 / 预算超支冻结与 1.5x 成本上限预检接口 GET & POST /api/wallet/holds（直连 hold 与 audit_log，按钱包币种精确换算 0 位 / 2 位小数）。
import { randomUUID } from 'node:crypto'
import { currencyExponent } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, type SupportedWalletCurrency, toBigIntSafe, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

const MAX_MINOR_AMOUNT = 1_000_000_000_000n
const ALLOWED_SCOPES = new Set(['SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT'])

interface HoldRow {
  id: string
  currency: string
  status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
  amount_micros: string
  ceiling_micros: string
  settled_micros: string | null
  task_key: string
  budget_scope: string | null
  created_at: Date | string
  closed_at: Date | string | null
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

function mapBudgetScopeToCategoryKey(scope: string | null): string {
  switch (scope) {
    case 'SOCIAL':
      return 'socialMarketing'
    case 'INQUIRY':
      return 'inquiryHandling'
    case 'SITE_CHAT':
      return 'siteSupport'
    case 'WEEKLY_REPORT':
      return 'weeklyReport'
    default:
      return 'socialMarketing'
  }
}

function parsePositiveMinor(raw: unknown): bigint | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) return null
    const val = BigInt(raw)
    return val <= MAX_MINOR_AMOUNT ? val : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^[1-9]\d{0,12}$/.test(trimmed)) return null
    const val = BigInt(trimmed)
    return val > 0n && val <= MAX_MINOR_AMOUNT ? val : null
  }
  return null
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<HoldRow>(
        `SELECT
           id,
           currency,
           status,
           amount_micros::text AS amount_micros,
           ceiling_micros::text AS ceiling_micros,
           settled_micros::text AS settled_micros,
           task_key,
           budget_scope,
           created_at,
           closed_at
           FROM hold
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      return res.rows.map((row) => {
        const factor = microsFactorForCurrency(row.currency)
        const estimatedMicros = toBigIntSafe(row.amount_micros)
        const ceilingMicros = toBigIntSafe(row.ceiling_micros)
        const settledMinor = row.settled_micros !== null ? Number(toBigIntSafe(row.settled_micros) / factor) : null
        const reservedMinor = Number(estimatedMicros / factor)
        const shortRef = toShortWalletCode(row.id, 'HLD')
        const status = row.status === 'SETTLED' ? 'settled' : row.status === 'RELEASED' ? 'stopped' : 'active'
        return {
          id: shortRef,
          holdId: shortRef,
          currency: row.currency,
          taskName: row.task_key,
          taskRef: shortRef,
          categoryKey: mapBudgetScopeToCategoryKey(row.budget_scope),
          originalEstimateCents: reservedMinor,
          reservedMinor,
          settledMinor,
          actualSpentCents: settledMinor,
          requestedNewCapCents: Number(ceilingMicros / factor),
          rawStatus: row.status,
          status,
          createdAt: toIsoString(row.created_at),
          closedAt: row.closed_at ? toIsoString(row.closed_at) : null,
        }
      })
    })

    return jsonOk({ items, holds: items })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const raw = gated.body
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return jsonFailure('invalid_input')
    }
    const obj = raw as Record<string, unknown>
    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    if (title.length < 2 || title.length > 160) {
      return jsonFailure('invalid_input')
    }

    const originalBudgetMinor = parsePositiveMinor(obj.originalBudgetMinor)
    const estimatedCostMinor = parsePositiveMinor(obj.estimatedCostMinor)
    if (originalBudgetMinor === null || estimatedCostMinor === null) {
      return jsonFailure('invalid_input')
    }

    const rawScope = typeof obj.budgetScope === 'string' ? obj.budgetScope.trim().toUpperCase() : ''
    const budgetScope = ALLOWED_SCOPES.has(rawScope) ? rawScope : 'SOCIAL'
    const clientJobRef = typeof obj.clientJobRef === 'string' ? obj.clientJobRef.trim().slice(0, 40) : ''

    const { session } = gated
    const db = await getDb()
    const created = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: false }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      const walletRes = await tx.query<{ currency: SupportedWalletCurrency; available_micros: string }>(
        `SELECT w.currency, b.available_micros::text AS available_micros
           FROM wallet w
           JOIN balance_gate b ON b.tenant_id = w.tenant_id
          WHERE w.tenant_id = $1::uuid
          FOR UPDATE`,
        [session.tenantId],
      )
      const wRow = walletRes.rows[0]
      const currency: SupportedWalletCurrency = wRow?.currency ?? 'CNY'
      const scale = microsFactorForCurrency(currency)
      const budgetMicros = originalBudgetMinor * scale
      const estimateMicros = estimatedCostMinor * scale
      let ceilingMicros = budgetMicros
      if (estimateMicros > budgetMicros) {
        ceilingMicros = estimateMicros
      }

      if (wRow && toBigIntSafe(wRow.available_micros) >= budgetMicros) {
        const idemKey = `cost-cap-preflight:${randomUUID()}`
        const ins = await tx.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO hold (tenant_id, currency, status, amount_micros, ceiling_micros, task_key, budget_scope, idempotency_key)
           VALUES ($1::uuid, $2, 'ACTIVE', $3::bigint, $4::bigint, 'cost_cap.preflight', $5, $6)
           RETURNING id::text AS id, created_at`,
          [session.tenantId, currency, budgetMicros.toString(), ceilingMicros.toString(), budgetScope, idemKey],
        )
        const holdRow = ins.rows[0]
        if (holdRow) {
          await tx.query(
            `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
             VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.hold_preflight_created', 'hold', $3::uuid, $4::jsonb)`,
            [
              session.tenantId,
              session.userId,
              holdRow.id,
              JSON.stringify({
                title,
                clientJobRef,
                originalBudgetMinor: originalBudgetMinor.toString(),
                estimatedCostMinor: estimatedCostMinor.toString(),
                currency,
                budgetScope,
              }),
            ],
          )
          return {
            holdId: toShortWalletCode(holdRow.id, 'HLD'),
            clientJobRef,
            backedBy: 'hold' as const,
            currency,
            createdAt: toIsoString(holdRow.created_at),
          }
        }
      }

      const preflightUuid = randomUUID()
      const auditIns = await tx.query<{ created_at: Date | string }>(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.cost_cap_preflight_created', 'cost_cap_preflight', $3::uuid, $4::jsonb)
         RETURNING created_at`,
        [
          session.tenantId,
          session.userId,
          preflightUuid,
          JSON.stringify({
            title,
            clientJobRef,
            originalBudgetMinor: originalBudgetMinor.toString(),
            estimatedCostMinor: estimatedCostMinor.toString(),
            currency,
            budgetScope,
          }),
        ],
      )
      return {
        holdId: toShortWalletCode(preflightUuid, 'HLD'),
        clientJobRef,
        backedBy: 'preflight_audit' as const,
        currency,
        createdAt: toIsoString(auditIns.rows[0]?.created_at),
      }
    })

    return jsonOk(created, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
