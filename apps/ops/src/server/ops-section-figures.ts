// 运营台 /metering、/model-gateway、/compliance、/observability、/feature-flags 的真库数字。
// 库里没有来源的指标（供应商账单偏差、限流次数、WAL 保留窗口）不在这里编造。
import type { getOpsDb } from './db'

export interface OpsDrillFigure {
  readonly atIso: string
  readonly passed: boolean
}

export interface OpsModelRouteRow {
  readonly id: string
  readonly model: string
  readonly taskKey: string
  readonly dataLevel: string
  readonly allowsPersonalData: boolean
  readonly dataRegion: string
  readonly enabled: boolean
  readonly callsToday: number
  readonly costMicrosToday: number
}

export interface OpsModelEndpointRow {
  readonly id: string
  readonly key: string
  readonly provider: string
  readonly model: string
  readonly dataRegion: string
  readonly allowsPersonalData: boolean
  readonly enabled: boolean
}

export interface OpsModelPurposeStat {
  readonly taskKey: string
  readonly callsToday: number
  readonly costMicrosToday: number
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
    readonly routes?: readonly OpsModelRouteRow[]
    readonly endpoints?: readonly OpsModelEndpointRow[]
    readonly purposeStats?: readonly OpsModelPurposeStat[]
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
      const [calls, run, endpointsRes, routesRes, purposeRes] = await Promise.all([
        tx.query<{ n: number; cost: string }>(
          `SELECT count(*)::int AS n, coalesce(sum(cost_micros), 0)::bigint AS cost FROM model_call WHERE created_at >= ${since('day')}`,
        ),
        tx.query<{ passed_count: number; case_count: number }>(
          `SELECT passed_count, case_count FROM eval_run WHERE suite_key LIKE '%injection%' AND status IN ('PASSED', 'FAILED') ORDER BY finished_at DESC LIMIT 1`,
        ),
        tx.query<{
          id: string
          key: string
          provider: string
          model: string
          data_region: string
          allows_personal_data: boolean
          enabled: boolean
        }>(
          `SELECT id::text AS id, key, provider, model, trim(data_region) AS data_region, allows_personal_data, enabled
             FROM model_endpoint
            ORDER BY key ASC`,
        ),
        tx.query<{
          id: string
          task_key: string
          data_level: string
          enabled: boolean
          endpoint_key: string
          model: string
          data_region: string
          allows_personal_data: boolean
          calls_today: number
          cost_today: string
        }>(
          `SELECT mp.id::text AS id,
                  mp.task_key,
                  mp.data_level,
                  (mp.enabled AND me.enabled) AS enabled,
                  me.key AS endpoint_key,
                  me.model,
                  trim(me.data_region) AS data_region,
                  me.allows_personal_data,
                  coalesce(mc.calls_today, 0)::int AS calls_today,
                  coalesce(mc.cost_today, 0)::bigint AS cost_today
             FROM model_policy mp
             JOIN model_endpoint me ON me.id = mp.primary_endpoint_id
             LEFT JOIN (
               SELECT endpoint_id, task_key, data_level, count(*)::int AS calls_today, sum(cost_micros)::bigint AS cost_today
                 FROM model_call
                WHERE created_at >= ${since('day')}
                GROUP BY 1, 2, 3
             ) mc ON mc.endpoint_id = mp.primary_endpoint_id AND mc.task_key = mp.task_key AND mc.data_level = mp.data_level
            ORDER BY mp.task_key ASC, mp.data_level ASC`,
        ),
        tx.query<{ task_key: string; calls_today: number; cost_today: string }>(
          `SELECT task_key, count(*)::int AS calls_today, coalesce(sum(cost_micros), 0)::bigint AS cost_today
             FROM model_call
            WHERE created_at >= ${since('day')}
            GROUP BY 1
            ORDER BY cost_today DESC, task_key ASC`,
        ),
      ])
      const last = run.rows[0]
      return {
        modelGateway: {
          callsToday: calls.rows[0]?.n ?? 0,
          costMicrosToday: Number(calls.rows[0]?.cost ?? 0),
          regression: last ? { passed: last.passed_count, total: last.case_count } : null,
          endpoints: endpointsRes.rows.map((e) => ({
            id: e.id,
            key: e.key,
            provider: e.provider,
            model: e.model,
            dataRegion: e.data_region,
            allowsPersonalData: e.allows_personal_data,
            enabled: e.enabled,
          })),
          routes: routesRes.rows.map((r) => ({
            id: r.id,
            model: `${r.endpoint_key} (${r.model})`,
            taskKey: r.task_key,
            dataLevel: r.data_level,
            allowsPersonalData: r.allows_personal_data,
            dataRegion: r.data_region,
            enabled: r.enabled,
            callsToday: r.calls_today,
            costMicrosToday: Number(r.cost_today),
          })),
          purposeStats: purposeRes.rows.map((p) => ({
            taskKey: p.task_key,
            callsToday: p.calls_today,
            costMicrosToday: Number(p.cost_today),
          })),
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
