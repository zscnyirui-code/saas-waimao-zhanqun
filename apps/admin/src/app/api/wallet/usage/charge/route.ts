import { z } from 'zod'
import { noticeLowCredits } from '@/server/ai-credits'
import {
  hasConfiguredDatabaseUrl,
  jsonFailure,
  jsonOk,
  mapRouteError,
  NO_STORE_HEADERS,
  requireApiSession,
  requireJsonMutationSession,
} from '@/server/api-http'
import { getDb } from '@/server/db'
import { executeGovernedMeteredUsageChargeInTx } from '@/server/wallet-medium-pg'
import { loadWalletOverview } from '@/server/wallet-overview'
import { WALLET_READ_ROLES } from '@/server/wallet-roles'
import { requireActiveMemberRole, toShortWalletCode } from '../../_shared'

export const dynamic = 'force-dynamic'

export const METERED_WALLET_TASKS = [
  {
    taskKey: 'inquiry.ai_reply_draft',
    chargeKind: 'MODEL',
    category: 'copy',
  },
  {
    taskKey: 'catalog.multilingual_translate',
    chargeKind: 'MODEL',
    category: 'translation',
  },
  {
    taskKey: 'weekly_report.ai_summary',
    chargeKind: 'MODEL',
    category: 'copy',
  },
  {
    taskKey: 'site_chat.ai_reply',
    chargeKind: 'MODEL',
    category: 'copy',
  },
  {
    taskKey: 'social.aggregator_publish',
    chargeKind: 'THIRD_PARTY',
    category: 'publish',
  },
  {
    taskKey: 'kyb.entity_check',
    chargeKind: 'THIRD_PARTY',
    category: 'messaging',
  },
] as const

const ExecuteUsageChargeSchema = z.object({
  taskKey: z.enum([
    'inquiry.ai_reply_draft',
    'catalog.multilingual_translate',
    'weekly_report.ai_summary',
    'site_chat.ai_reply',
    'social.aggregator_publish',
    'kyb.entity_check',
  ]),
  idempotencyKey: z
    .string()
    .trim()
    .min(4)
    .max(180)
    .regex(/^[A-Za-z0-9._:-]+$/),
  units: z.number().int().min(1).max(100).default(1),
  confirmAboveThreshold: z.boolean().optional(),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const overview = await loadWalletOverview(session)
    return jsonOk({
      tasks: METERED_WALLET_TASKS,
      overview,
    })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = ExecuteUsageChargeSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { taskKey, idempotencyKey, units, confirmAboveThreshold } = parsed.data
    const db = await getDb()

    // Roles without the wallet still do charged work; they are told the outcome, never the figures
    let seesWallet = false as boolean
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const role = await requireActiveMemberRole(tx, session)
      seesWallet = WALLET_READ_ROLES.has(role)
      if (role === 'VIEWER') {
        return { ok: false, code: 'forbidden_viewer' } as const
      }

      const payload = await executeGovernedMeteredUsageChargeInTx(tx, session, {
        taskKey,
        idempotencyKey,
        units,
        confirmAboveThreshold,
      })

      if (!payload.ok && payload.code === 'insufficient_balance') await noticeLowCredits(tx, session.tenantId)

      if (payload.ok && !payload.deduplicated && payload.usageChargeId) {
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.metered_task_executed', 'usage_charge', $3::uuid, $4::jsonb)`,
          [
            session.tenantId,
            session.userId,
            payload.usageChargeId,
            JSON.stringify({
              taskKey,
              chargeKind: payload.chargeKind ?? null,
              units,
              amountMicros: payload.amountMicros ?? '0',
            }),
          ],
        )
      }

      return payload
    })

    if (!outcome.ok) {
      if (outcome.code === 'forbidden_viewer') {
        return jsonFailure('forbidden')
      }
      if (outcome.code === 'wallet_not_opened') {
        return Response.json({ code: 'wallet_not_opened', error: 'wallet_not_opened' }, { status: 409, headers: NO_STORE_HEADERS })
      }
      if (outcome.code === 'insufficient_balance') {
        return Response.json(
          {
            code: 'insufficient_balance',
            error: 'insufficient_balance',
            ...(seesWallet && {
              currency: outcome.currency ?? null,
              availableMicros: outcome.availableMicros ?? '0',
              requiredMicros: outcome.requiredMicros ?? '0',
            }),
          },
          { status: 402, headers: NO_STORE_HEADERS },
        )
      }
      if (outcome.code === 'budget_frozen') {
        return Response.json(
          {
            code: 'budget_frozen',
            error: 'budget_frozen',
            ...(outcome.budgetScope ? { budgetScope: outcome.budgetScope } : {}),
            ...(outcome.period ? { period: outcome.period } : {}),
            ...(seesWallet && {
              currency: outcome.currency ?? null,
              monthlyCapMicros: outcome.monthlyCapMicros ?? '0',
              monthlySpentMicros: outcome.monthlySpentMicros ?? '0',
              ...(outcome.dailyCapMicros ? { dailyCapMicros: outcome.dailyCapMicros } : {}),
              ...(outcome.dailySpentMicros ? { dailySpentMicros: outcome.dailySpentMicros } : {}),
              requiredMicros: outcome.requiredMicros ?? '0',
              shortfallMicros: outcome.shortfallMicros ?? '0',
            }),
          },
          { status: 409, headers: NO_STORE_HEADERS },
        )
      }
      if (outcome.code === 'cost_cap_confirmation_required') {
        return Response.json(
          {
            code: 'cost_cap_confirmation_required',
            error: 'cost_cap_confirmation_required',
            ...(seesWallet && {
              currency: outcome.currency ?? null,
              thresholdMicros: outcome.thresholdMicros ?? '0',
              requiredMicros: outcome.requiredMicros ?? '0',
            }),
          },
          { status: 409, headers: NO_STORE_HEADERS },
        )
      }
      // Staff have not published a price (or an exchange rate for this wallet's currency): nothing was charged
      if (outcome.code === 'price_list_unavailable' || outcome.code === 'fx_rate_unavailable' || outcome.code === 'tariff_unavailable') {
        return Response.json({ code: outcome.code, error: outcome.code }, { status: 409, headers: NO_STORE_HEADERS })
      }
      return jsonFailure('external_unavailable', 503)
    }

    const status = outcome.deduplicated ? 200 : 201
    const receipt = {
      ok: true,
      deduplicated: Boolean(outcome.deduplicated),
      taskKey: outcome.taskKey ?? taskKey,
    }
    if (!seesWallet) return jsonOk(receipt, status)
    const overview = await loadWalletOverview(session)

    return jsonOk(
      {
        ok: true,
        deduplicated: Boolean(outcome.deduplicated),
        chargeRef: outcome.usageChargeId ? toShortWalletCode(outcome.usageChargeId, 'CHG') : 'CHG-00000000',
        ledgerRef: outcome.ledgerEntryId ? toShortWalletCode(outcome.ledgerEntryId, 'LED') : 'LED-00000000',
        taskKey: outcome.taskKey ?? taskKey,
        chargeKind: outcome.chargeKind ?? 'MODEL',
        currency: outcome.currency ?? overview?.currency ?? 'USD',
        costMicros: outcome.costMicros ?? '0',
        priceMicros: outcome.priceMicros ?? '0',
        amountMicros: outcome.amountMicros ?? '0',
        availableMicros: outcome.availableMicros ?? overview?.availableMicros ?? '0',
        monthlySpendMicros: outcome.monthlySpendMicros ?? overview?.spentMicros ?? '0',
        consumedOverrunGrant: Boolean(outcome.consumedOverrunGrantId),
        overview,
      },
      status,
    )
  } catch (error) {
    const pgCode = (error as { code?: unknown } | null)?.code
    const msg = error instanceof Error ? error.message : ''
    if (pgCode === '23514' && msg.includes('sandbox credit')) {
      return Response.json(
        {
          code: 'insufficient_balance',
          error: 'sandbox_credit_only',
        },
        { status: 402, headers: NO_STORE_HEADERS },
      )
    }
    return mapRouteError(error)
  }
}
