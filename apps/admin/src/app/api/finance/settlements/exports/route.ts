import { randomInt, randomUUID } from 'node:crypto'
import { getLocale } from 'next-intl/server'
import enMessages from '@/app/finance/reconciliation-exports/messages.en.json'
import zhMessages from '@/app/finance/reconciliation-exports/messages.zh-CN.json'
import { buildSettlementCsvPreview, filterSettlementItems, normalizeSettlementItem } from '@/app/finance/reconciliation-exports/recon-exports-model'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { assertReconcileRole, listSettlementExports, querySettlementItems } from '@/server/reconciliation'
import { settlementFilterSchema } from '@/server/reconciliation-filter'

export const dynamic = 'force-dynamic'

const CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ exports: await listSettlementExports(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    // The browser's rowCount and checksumDigest describe its preview; the receipt is computed from the database here.
    const parsed = settlementFilterSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const copy = (await getLocale()) === 'en' ? enMessages : zhMessages
    const headers = copy.csvPreview.headers
    const db = await getDb()

    const receipt = await db.asTenant({ ...gated.session, actor: 'MEMBER' }, async (tx) => {
      await assertReconcileRole(tx)
      const items = filterSettlementItems(
        (await querySettlementItems(tx)).map((item) => normalizeSettlementItem(item)),
        parsed.data,
      )
      const table = buildSettlementCsvPreview(items, {
        headers: [
          headers.reportRef,
          headers.periodType,
          headers.billingPeriod,
          headers.currency,
          headers.grossAmount,
          headers.refundAmount,
          headers.feeAmount,
          headers.netAmount,
          headers.counterparty,
          headers.clearingSource,
        ],
        periodLabels: copy.settlements.periodBadges,
        internalLedgerLabel: copy.settlements.clearingInternalOnly,
        unknownFee: copy.settlements.unknownFee,
      })
      const exportId = `EXP-${Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')}`
      const saved = {
        exportCode: exportId,
        rowCount: table.totalRowCount,
        checksumDigest: table.checksumDigest,
        generatedAt: new Date().toISOString(),
      }
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), 'finance.settlement_exported', 'settlement_export', $1::uuid, $2::jsonb)`,
        [randomUUID(), JSON.stringify({ ...saved, filters: parsed.data, csv: table.csvText })],
      )
      const { exportCode, ...rest } = saved
      return { exportId: exportCode, status: 'completed', ...rest, csv: table.csvText }
    })
    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
