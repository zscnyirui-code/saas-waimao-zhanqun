// A5-09 / A5-10 / A5-22 (D-48): Persistent PostgreSQL Cost-Cap Policy & Preflight Hold API
// - GET /api/wallet/cost-cap: reads wallet.estimate_confirm_threshold_micros, DAILY INQUIRY/SITE_CHAT budgets, and real hold queue
// - PUT /api/wallet/cost-cap: persists single-task confirm threshold and DAILY INQUIRY/SITE_CHAT caps in PostgreSQL
// - POST /api/wallet/cost-cap: evaluates & persists preflight cost-cap task holds in PostgreSQL

import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createCostCapPreflightHoldInTx, readCostCapWorkspaceInTx, saveCostCapPolicyInTx } from '@/server/wallet-medium-pg'

export const dynamic = 'force-dynamic'

const SaveCostCapPolicySchema = z.strictObject({
  singleTaskConfirmThresholdMinor: z.number().int().min(0).max(1_000_000_000).nullable(),
  dailyInquiryCapMinor: z.number().int().min(0).max(1_000_000_000).default(0),
  dailySiteChatCapMinor: z.number().int().min(0).max(1_000_000_000).default(0),
})

const PositiveCentsField = z.union([z.number().int().positive().max(10_000_000_000), z.string().regex(/^[1-9]\d{0,10}$/)])

const CreatePreflightHoldSchema = z.strictObject({
  title: z.string().trim().min(2).max(160),
  originalBudgetCents: PositiveCentsField,
  estimatedCostCents: PositiveCentsField,
  budgetScope: z.enum(['SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT']).nullable().optional(),
  idempotencyKey: z
    .string()
    .trim()
    .min(4)
    .max(160)
    .regex(/^[A-Za-z0-9._:-]+$/),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const snapshot = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => readCostCapWorkspaceInTx(tx, session))
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = SaveCostCapPolicySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const db = await getDb()
    const updated = await db.asTenant({ ...gated.session, actor: 'MEMBER' }, (tx) =>
      saveCostCapPolicyInTx(tx, gated.session, {
        singleTaskConfirmThresholdMinor:
          parsed.data.singleTaskConfirmThresholdMinor !== null && parsed.data.singleTaskConfirmThresholdMinor > 0
            ? parsed.data.singleTaskConfirmThresholdMinor
            : null,
        dailyInquiryCapMinor: parsed.data.dailyInquiryCapMinor,
        dailySiteChatCapMinor: parsed.data.dailySiteChatCapMinor,
      }),
    )

    if (!updated) return jsonFailure('not_found')
    return jsonOk(updated)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = CreatePreflightHoldSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const db = await getDb()
    const created = await db.asTenant({ ...gated.session, actor: 'MEMBER' }, (tx) =>
      createCostCapPreflightHoldInTx(tx, gated.session, {
        title: parsed.data.title,
        originalBudgetCents: BigInt(String(parsed.data.originalBudgetCents)),
        estimatedCostCents: BigInt(String(parsed.data.estimatedCostCents)),
        budgetScope: parsed.data.budgetScope ?? null,
        idempotencyKey: parsed.data.idempotencyKey,
      }),
    )

    if (!created) return jsonFailure('not_found')
    return jsonOk(created, created.holdCreated ? 201 : 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
