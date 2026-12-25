// 运营台 /kyb、/metering、/model-gateway、/compliance、/knowledge、/observability、/feature-flags 的真库数字与台账（支持 qaTenantIds 隔离）。
// 库里没有来源的指标（供应商账单偏差、限流次数、WAL 保留窗口）不在这里编造。
import { money, toMajorString } from '@platform/core'
import { toShortKybRef } from '../app/kyb/kyb-review-model'
import type { getOpsDb } from './db'
import { currentOpsCookieSession } from './ops-api-http'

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

export interface OpsKnowledgeEntryFigure {
  readonly id: string
  readonly shortCode: string
  readonly kind: 'CERT_RULE' | 'SOCIAL_POLICY' | 'HELP_DOC'
  readonly entryKey: string
  readonly locale: string
  readonly title: string
  readonly sourceRef: string
  readonly sourceUpdatedOn: string
  readonly reviewDueOn: string
  readonly enabled: boolean
  readonly reviewState: 'valid' | 'due-soon' | 'overdue'
}

export interface OpsKybQueueFigureRow {
  readonly id: string
  readonly ticketCode: string
  readonly tenantId: string
  readonly tenantSlug: string
  readonly entityName: string
  readonly queueKind: 'kyb-exception' | 'high-risk-payout' | 'supplement-held'
  readonly screeningKind: 'registry' | 'sanctions' | 'payout-limit'
  readonly triggerLabelEn: string
  readonly triggerLabelZh: string
  readonly screeningLabel: string
  readonly openedAtIso: string
  readonly statusCode: string
}

export interface OpsSectionFigures {
  readonly kyb?: {
    readonly supplementHeldCount: number
    readonly rows: readonly OpsKybQueueFigureRow[]
  }
  readonly metering?: {
    readonly thirdPartyCostMicros: number
    readonly chargedMicros: number
    readonly rows: readonly {
      readonly id: string
      readonly tenantId?: string
      readonly tenant: string
      readonly tenantSlug?: string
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
  readonly knowledge?: {
    readonly entries: readonly OpsKnowledgeEntryFigure[]
  }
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
const shortHex = (rawUuid: string, prefix: string) => `${prefix}-${rawUuid.replace(/-/g, '').slice(0, 8).toUpperCase()}`

export async function readOpsSectionFigures(
  db: Awaited<ReturnType<typeof getOpsDb>>,
  staffId: string,
  section: string,
  qaTenantIds?: readonly string[],
): Promise<OpsSectionFigures | undefined> {
  if (!['kyb', 'metering', 'model-gateway', 'compliance', 'knowledge', 'observability', 'feature-flags'].includes(section)) return undefined
  const resolvedQaIds = qaTenantIds ?? (await currentOpsCookieSession().catch(() => null))?.qaTenantIds
  const qaIdsParam = Array.isArray(resolvedQaIds) ? resolvedQaIds : null

  return db.asPlatform({ staffId, reason: `运营台读取板块数字:${section}` }, async (tx): Promise<OpsSectionFigures> => {
    if (section === 'kyb') {
      const [heldRes, kybRes, disputeRes] = await Promise.all([
        tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM kyb_case WHERE status = 'NEEDS_INFO' AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`, [
          qaIdsParam,
        ]),
        tx.query<{
          id: string
          tenant_id: string
          tenant_slug: string
          entity_name: string
          status: string
          registry_check: string | null
          risk_level: string | null
          sanction_status: string | null
          opened_at: Date | string
        }>(
          `SELECT kc.id::text AS id,
                  kc.tenant_id::text AS tenant_id,
                  t.slug AS tenant_slug,
                  coalesce(nullif(btrim(kc.legal_name), ''), t.legal_name) AS entity_name,
                  kc.status,
                  kc.registry_check,
                  kc.risk_level,
                  ss.status AS sanction_status,
                  coalesce(kc.submitted_at, kc.created_at) AS opened_at
             FROM kyb_case kc
             JOIN tenant t ON t.id = kc.tenant_id
             LEFT JOIN LATERAL (
               SELECT s.status
                 FROM sanction_screening s
                WHERE s.tenant_id = kc.tenant_id AND s.case_id = kc.id
                ORDER BY s.requested_at DESC
                LIMIT 1
             ) ss ON true
            WHERE kc.status IN ('IN_REVIEW', 'NEEDS_INFO')
              AND ($1::uuid[] IS NULL OR kc.tenant_id = ANY($1::uuid[]))
            ORDER BY coalesce(kc.submitted_at, kc.created_at) ASC
            LIMIT 100`,
          [qaIdsParam],
        ),
        tx.query<{
          id: string
          tenant_id: string
          tenant_slug: string
          entity_name: string
          provider: string
          currency: string
          amount_minor: string
          reason_code: string | null
          status: string
          opened_at: Date | string
        }>(
          `SELECT d.id::text AS id,
                  d.tenant_id::text AS tenant_id,
                  t.slug AS tenant_slug,
                  t.legal_name AS entity_name,
                  d.provider,
                  d.currency,
                  d.amount_minor::text AS amount_minor,
                  d.reason_code,
                  d.status,
                  d.opened_at
             FROM dispute d
             JOIN tenant t ON t.id = d.tenant_id
            WHERE d.closed_at IS NULL
              AND ($1::uuid[] IS NULL OR d.tenant_id = ANY($1::uuid[]))
            ORDER BY d.opened_at ASC
            LIMIT 100`,
          [qaIdsParam],
        ),
      ])

      const kybRows: OpsKybQueueFigureRow[] = kybRes.rows.map((r) => {
        const hasSanctionFlag = r.sanction_status === 'POTENTIAL_MATCH' || r.sanction_status === 'TRUE_MATCH' || r.sanction_status === 'PENDING'
        const isHeld = r.status === 'NEEDS_INFO'
        const regLabel = r.registry_check ?? 'UNVERIFIED'
        const sancLabel = r.sanction_status ?? 'NOT_RUN'
        return {
          id: `kyb:${r.id}`,
          // 与案件页同一套短号，员工才能按短号检索到同一张单。
          ticketCode: toShortKybRef(r.id),
          tenantId: r.tenant_id,
          tenantSlug: r.tenant_slug,
          entityName: r.entity_name,
          queueKind: isHeld ? 'supplement-held' : 'kyb-exception',
          screeningKind: hasSanctionFlag ? 'sanctions' : 'registry',
          triggerLabelEn: isHeld
            ? `Supplement requested${r.risk_level ? ` · ${r.risk_level}` : ''}`
            : `Entity verification${r.risk_level ? ` · ${r.risk_level}` : ''}`,
          triggerLabelZh: isHeld ? `待补件挂起${r.risk_level ? ` · ${r.risk_level}` : ''}` : `主体核验例外${r.risk_level ? ` · ${r.risk_level}` : ''}`,
          screeningLabel: `${regLabel} / ${sancLabel}`,
          openedAtIso: new Date(r.opened_at).toISOString(),
          statusCode: r.status,
        }
      })

      const disputeRows: OpsKybQueueFigureRow[] = disputeRes.rows.map((d) => {
        const amountText = `${d.currency} ${toMajorString(money(String(d.amount_minor), d.currency))}`
        return {
          id: `dsp:${d.id}`,
          ticketCode: shortHex(d.id, 'DSP'),
          tenantId: d.tenant_id,
          tenantSlug: d.tenant_slug,
          entityName: d.entity_name,
          queueKind: 'high-risk-payout',
          screeningKind: 'payout-limit',
          triggerLabelEn: `${d.provider} · ${amountText}${d.reason_code ? ` (${d.reason_code})` : ''}`,
          triggerLabelZh: `${d.provider} · ${amountText}${d.reason_code ? `（${d.reason_code}）` : ''}`,
          screeningLabel: `${d.provider} · ${d.status}`,
          openedAtIso: new Date(d.opened_at).toISOString(),
          statusCode: d.status,
        }
      })

      return {
        kyb: {
          supplementHeldCount: heldRes.rows[0]?.n ?? 0,
          rows: [...kybRows, ...disputeRows],
        },
      }
    }
    if (section === 'metering') {
      const rows = await tx.query<{
        tenant_id: string
        tenant_slug: string
        tenant: string
        task_key: string
        charge_kind: string
        calls: number
        cost: string
        price: string
      }>(
        `SELECT c.tenant_id::text AS tenant_id, t.slug AS tenant_slug, t.legal_name AS tenant, c.task_key, c.charge_kind,
                count(*)::int AS calls, sum(c.cost_micros)::bigint AS cost, sum(c.price_micros)::bigint AS price
           FROM usage_charge c JOIN tenant t ON t.id = c.tenant_id
          WHERE c.occurred_at >= ${since('month')}
            AND c.task_key <> 'sandbox.test_charge'
            AND ($1::uuid[] IS NULL OR c.tenant_id = ANY($1::uuid[]))
          GROUP BY 1, 2, 3, 4, 5 ORDER BY cost DESC`,
        [qaIdsParam],
      )
      return {
        metering: {
          thirdPartyCostMicros: rows.rows.reduce((sum, r) => sum + (r.charge_kind === 'THIRD_PARTY' ? Number(r.cost) : 0), 0),
          chargedMicros: rows.rows.reduce((sum, r) => sum + Number(r.price), 0),
          rows: rows.rows.slice(0, 100).map((r) => ({
            id: `${shortHex(r.tenant_id, 'TNT')}:${r.task_key}:${r.charge_kind}`,
            tenantId: r.tenant_id,
            tenant: r.tenant,
            tenantSlug: r.tenant_slug,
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
          `SELECT count(*)::int AS n, coalesce(sum(cost_micros), 0)::bigint AS cost
             FROM model_call
            WHERE created_at >= ${since('day')}
              AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`,
          [qaIdsParam],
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
                  AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
                GROUP BY 1, 2, 3
             ) mc ON mc.endpoint_id = mp.primary_endpoint_id AND mc.task_key = mp.task_key AND mc.data_level = mp.data_level
            ORDER BY mp.task_key ASC, mp.data_level ASC`,
          [qaIdsParam],
        ),
        tx.query<{ task_key: string; calls_today: number; cost_today: string }>(
          `SELECT task_key, count(*)::int AS calls_today, coalesce(sum(cost_micros), 0)::bigint AS cost_today
             FROM model_call
            WHERE created_at >= ${since('day')}
              AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
            GROUP BY 1
            ORDER BY cost_today DESC, task_key ASC`,
          [qaIdsParam],
        ),
      ])
      const last = run.rows[0]
      return {
        modelGateway: {
          callsToday: calls.rows[0]?.n ?? 0,
          costMicrosToday: Number(calls.rows[0]?.cost ?? 0),
          regression: last ? { passed: last.passed_count, total: last.case_count } : null,
          endpoints: endpointsRes.rows.map((e) => ({
            id: shortHex(e.id, 'MEP'),
            key: e.key,
            provider: e.provider,
            model: e.model,
            dataRegion: e.data_region,
            allowsPersonalData: e.allows_personal_data,
            enabled: e.enabled,
          })),
          routes: routesRes.rows.map((r) => ({
            id: shortHex(r.id, 'MRT'),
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
    if (section === 'knowledge') {
      const res = await tx.query<{
        id: string
        kind: 'CERT_RULE' | 'SOCIAL_POLICY' | 'HELP_DOC'
        entry_key: string
        locale: string
        title: string
        source_ref: string
        source_updated_on: string
        review_due_on: string
        enabled: boolean
        is_overdue: boolean
        is_due_soon: boolean
      }>(
        `SELECT id::text AS id,
                kind,
                entry_key,
                locale,
                title,
                source_ref,
                source_updated_on::text AS source_updated_on,
                review_due_on::text AS review_due_on,
                enabled,
                (review_due_on < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS is_overdue,
                (review_due_on >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                 AND review_due_on <= ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 14)) AS is_due_soon
           FROM platform_knowledge
          ORDER BY review_due_on ASC, entry_key ASC
          LIMIT 100`,
      )
      return {
        knowledge: {
          entries: res.rows.map((r) => ({
            id: shortHex(r.id, 'PKB'),
            shortCode: shortHex(r.id, 'PKB'),
            kind: r.kind,
            entryKey: r.entry_key,
            locale: r.locale,
            title: r.title,
            sourceRef: r.source_ref,
            sourceUpdatedOn: r.source_updated_on.slice(0, 10),
            reviewDueOn: r.review_due_on.slice(0, 10),
            enabled: r.enabled,
            reviewState: r.is_overdue ? 'overdue' : r.is_due_soon ? 'due-soon' : 'valid',
          })),
        },
      }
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
