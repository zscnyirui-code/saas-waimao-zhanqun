// 运营台 /metering、/model-gateway、/compliance、/observability、/feature-flags 的真库数字。
// 库里没有来源的指标（供应商账单偏差、限流次数、WAL 保留窗口）不在这里编造。
import type { getOpsDb } from './db'

export interface OpsDrillFigure {
  readonly atIso: string
  readonly passed: boolean
}

export interface OpsSectionFigures {
  readonly metering?: {
    readonly thirdPartyCostMicros: number
    readonly chargedMicros: number
    readonly rows: readonly {
      readonly id: string
      readonly tenant: string
      readonly taskKey: string
      readonly thirdParty: boolean
      readonly calls: number
      readonly costMicros: number
    }[]
  }
  readonly modelGateway?: {
    readonly callsToday: number
    readonly costMicrosToday: number
    readonly regression: { readonly passed: number; readonly total: number } | null
  }
  readonly compliance?: { readonly openBreaches: number; readonly lastDrill: OpsDrillFigure | null }
  readonly observability?: { readonly lastRestoreDrill: OpsDrillFigure | null }
  readonly featureFlags?: {
    readonly packs: readonly { readonly code: string; readonly nameZh: string; readonly nameEn: string; readonly enabled: boolean }[]
    readonly flags: readonly {
      readonly key: string
      readonly description: string
      readonly enabled: boolean
      readonly rolloutPercent: number
      readonly industries: readonly string[]
      readonly updatedAtIso: string
    }[]
  }
}

// 当日、当月按马来西亚时间切分
const since = (unit: 'day' | 'month') => `date_trunc('${unit}', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur'`
const drillSql = (kind: string) => `SELECT finished_at, outcome FROM drill_record WHERE kind = '${kind}' ORDER BY finished_at DESC LIMIT 1`
const drill = (row: { finished_at: Date; outcome: string } | undefined): OpsDrillFigure | null =>
  row ? { atIso: new Date(row.finished_at).toISOString(), passed: row.outcome === 'PASSED' } : null

export async function readOpsSectionFigures(
  db: Awaited<ReturnType<typeof getOpsDb>>,
  staffId: string,
  section: string,
): Promise<OpsSectionFigures | undefined> {
  if (!['metering', 'model-gateway', 'compliance', 'observability', 'feature-flags'].includes(section)) return undefined
  return db.asPlatform({ staffId, reason: `运营台读取板块数字:${section}` }, async (tx): Promise<OpsSectionFigures> => {
    if (section === 'metering') {
      const rows = await tx.query<{ tenant_id: string; tenant: string; task_key: string; charge_kind: string; calls: number; cost: string; price: string }>(
        `SELECT c.tenant_id::text AS tenant_id, t.legal_name AS tenant, c.task_key, c.charge_kind,
                count(*)::int AS calls, sum(c.cost_micros)::bigint AS cost, sum(c.price_micros)::bigint AS price
           FROM usage_charge c JOIN tenant t ON t.id = c.tenant_id
          WHERE c.occurred_at >= ${since('month')} AND c.task_key <> 'sandbox.test_charge'
          GROUP BY 1, 2, 3, 4 ORDER BY cost DESC`,
      )
      return {
        metering: {
          thirdPartyCostMicros: rows.rows.reduce((sum, r) => sum + (r.charge_kind === 'THIRD_PARTY' ? Number(r.cost) : 0), 0),
          chargedMicros: rows.rows.reduce((sum, r) => sum + Number(r.price), 0),
          rows: rows.rows.slice(0, 100).map((r) => ({
            id: `${r.tenant_id}:${r.task_key}:${r.charge_kind}`,
            tenant: r.tenant,
            taskKey: r.task_key,
            thirdParty: r.charge_kind === 'THIRD_PARTY',
            calls: r.calls,
            costMicros: Number(r.cost),
          })),
        },
      }
    }
    if (section === 'model-gateway') {
      const calls = await tx.query<{ n: number; cost: string }>(
        `SELECT count(*)::int AS n, coalesce(sum(cost_micros), 0)::bigint AS cost FROM model_call WHERE created_at >= ${since('day')}`,
      )
      const run = await tx.query<{ passed_count: number; case_count: number }>(
        `SELECT passed_count, case_count FROM eval_run WHERE suite_key LIKE '%injection%' AND status IN ('PASSED', 'FAILED') ORDER BY finished_at DESC LIMIT 1`,
      )
      const last = run.rows[0]
      return {
        modelGateway: {
          callsToday: calls.rows[0]?.n ?? 0,
          costMicrosToday: Number(calls.rows[0]?.cost ?? 0),
          regression: last ? { passed: last.passed_count, total: last.case_count } : null,
        },
      }
    }
    if (section === 'compliance') {
      const open = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM breach_incident WHERE NOT is_drill AND status <> 'CLOSED'`)
      const last = await tx.query<{ finished_at: Date; outcome: string }>(drillSql('BREACH_RESPONSE'))
      return { compliance: { openBreaches: open.rows[0]?.n ?? 0, lastDrill: drill(last.rows[0]) } }
    }
    if (section === 'observability') {
      const last = await tx.query<{ finished_at: Date; outcome: string }>(drillSql('BACKUP_RESTORE'))
      return { observability: { lastRestoreDrill: drill(last.rows[0]) } }
    }
    const packs = await tx.query<{ code: string; name_zh: string; name_en: string; enabled: boolean }>(
      `SELECT code, names->>'zh-CN' AS name_zh, names->>'en' AS name_en, enabled FROM industry_pack ORDER BY code`,
    )
    const flags = await tx.query<{ key: string; description: string; enabled: boolean; rollout_percent: number; industries: string[]; updated_at: Date }>(
      'SELECT key, description, enabled, rollout_percent, industries, updated_at FROM feature_flag ORDER BY key',
    )
    return {
      featureFlags: {
        packs: packs.rows.map((r) => ({ code: r.code, nameZh: r.name_zh, nameEn: r.name_en, enabled: r.enabled })),
        flags: flags.rows.map((r) => ({
          key: r.key,
          description: r.description,
          enabled: r.enabled,
          rolloutPercent: r.rollout_percent,
          industries: r.industries,
          updatedAtIso: new Date(r.updated_at).toISOString(),
        })),
      },
    }
  })
}
