// FU-C3-PUCK-D-GW 1B：模型网关运行时的 SQL 存储（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §3、§6）。
// 全程只经 db.asTenant（成员或租户内程序身份，角色 app_user）：读快照一个只读事务，记调用并扣费一个写事务。
// 不调用 asPlatform / asSystem / asPublic / asAuth。不读 tenant_ai_eligibility.basis/evidence，不读 gateway_key.key_enc。
// 仅在 PGlite 上验证；未在真实 PostgreSQL 上验证。

import type { GatewayRuntimeSnapshot, GatewayRuntimeStore, RuntimeEndpointRow } from '@platform/ai-gateway'
import { AppError, mulDiv, parseDecimal, safeInt } from '@platform/core'
import type { Db, TenantActor, Tx } from '@platform/db'

type Row = Record<string, unknown>

const RUN_KEY_RE = /^wf:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i
const BALANCE_CONSTRAINTS = ['balance_gate_balance_not_negative', 'balance_gate_not_overdrawn', 'wallet_ledger_no_overdraft']

const str = (v: unknown): string => String(v)
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const intOrNull = (v: unknown, what: string): number | null => (v === null || v === undefined ? null : safeInt(String(v), what))
const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

function percent(score: unknown, what: string): number {
  return mulDiv(parseDecimal(String(score), 5, what), 100, 100_000, 'down')
}

function sqlErrorInfo(e: unknown): { code: string; constraint: string; message: string } {
  const o = (e ?? {}) as { code?: unknown; constraint?: unknown; message?: unknown }
  return {
    code: typeof o.code === 'string' ? o.code : '',
    constraint: typeof o.constraint === 'string' ? o.constraint : '',
    message: typeof o.message === 'string' ? o.message : '',
  }
}

function mapWriteError(e: unknown): { appCode: 'data_level_forbidden' | 'consent_required' | 'eligibility_required' } | { balance: true } | null {
  const { code, constraint, message } = sqlErrorInfo(e)
  if (code === 'MG001') return { appCode: 'data_level_forbidden' }
  if (code === 'MG002') return { appCode: 'consent_required' }
  if (code === 'MG003') return { appCode: 'eligibility_required' }
  if (code === '23514' && BALANCE_CONSTRAINTS.some((c) => constraint === c || message.includes(c))) return { balance: true }
  return null
}

export function createSqlGatewayRuntimeStore(db: Db, who: { tenantId: string; userId: string | null; actor: TenantActor }): GatewayRuntimeStore {
  const ctx = { tenantId: who.tenantId, userId: who.userId, actor: who.actor }

  async function readSnapshot(tx: Tx, input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<GatewayRuntimeSnapshot> {
    const t = who.tenantId
    const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await tx.query<Row>(sql, params)).rows

    const head = (
      await q(`SELECT status, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS today, now()::text AS loaded_at FROM tenant WHERE id = $1::uuid`, [t])
    )[0]
    if (!head) throw new AppError('forbidden', 'tenant is not visible to this session')

    const priceListRow = (await q(`SELECT id::text AS id, markup_bps FROM price_list WHERE id = a5_price_list_in_effect(now())`))[0]
    const priceList = priceListRow ? { id: str(priceListRow.id), markupBps: safeInt(String(priceListRow.markup_bps), 'markup_bps') } : null

    let endpoints: RuntimeEndpointRow[] = []
    if (priceList !== null) {
      const rows = await q(
        `SELECT e.id::text AS id, e.key, e.provider, e.model, e.restriction_class, e.data_region, e.modalities, e.context_window_tokens,
                e.enabled, e.trains_on_data, e.retention_days, e.zero_retention_enabled,
                pi.id::text AS price_item_id, pi.unit AS price_unit,
                pi.input_cost_per_mtok_micros::text AS in_cost, pi.output_cost_per_mtok_micros::text AS out_cost,
                pi.cached_cost_per_mtok_micros::text AS cached_cost, pi.unit_cost_micros::text AS unit_cost,
                ev.status AS eval_status, ev.score::text AS eval_score, ev.threshold::text AS eval_threshold
         FROM model_endpoint e
         LEFT JOIN price_item pi ON pi.price_list_id = $1::uuid AND pi.kind = 'MODEL' AND pi.model_endpoint_id = e.id
         LEFT JOIN LATERAL (
           SELECT r.status, r.score, r.threshold FROM eval_run r
           WHERE r.endpoint_id = e.id AND $2::text IS NOT NULL AND r.task_category = $2::text AND r.status IN ('PASSED', 'FAILED')
           ORDER BY r.started_at DESC LIMIT 1
         ) ev ON true
         ORDER BY e.key`,
        [priceList.id, input.taskCategory],
      )
      endpoints = rows.map((r) => ({
        id: str(r.id),
        key: str(r.key),
        provider: str(r.provider),
        model: str(r.model),
        restrictionClass: str(r.restriction_class),
        dataRegion: str(r.data_region).trim(),
        modalities: strArray(r.modalities),
        contextWindowTokens: intOrNull(r.context_window_tokens, 'context_window_tokens'),
        enabled: r.enabled === true,
        trainsOnData: r.trains_on_data === null || r.trains_on_data === undefined ? null : r.trains_on_data === true,
        retentionDays: intOrNull(r.retention_days, 'retention_days'),
        zeroRetentionEnabled: r.zero_retention_enabled === null || r.zero_retention_enabled === undefined ? null : r.zero_retention_enabled === true,
        price:
          r.price_item_id === null || r.price_item_id === undefined
            ? null
            : {
                priceItemId: str(r.price_item_id),
                unit: str(r.price_unit) as 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND',
                inputCostPerMtokMicros: intOrNull(r.in_cost, 'input_cost'),
                outputCostPerMtokMicros: intOrNull(r.out_cost, 'output_cost'),
                cachedCostPerMtokMicros: intOrNull(r.cached_cost, 'cached_cost'),
                unitCostMicros: intOrNull(r.unit_cost, 'unit_cost'),
              },
        evaluation:
          r.eval_status === null || r.eval_status === undefined
            ? null
            : { passed: r.eval_status === 'PASSED', score: percent(r.eval_score, 'eval score'), threshold: percent(r.eval_threshold, 'eval threshold') },
      }))
    }

    const providerPolicies = (await q(`SELECT provider, supported_countries, criteria FROM provider_policy ORDER BY provider`)).map((r) => ({
      provider: str(r.provider),
      supportedCountries: strArray(r.supported_countries),
      criteria: strArray(r.criteria),
    }))

    const eligibilities = (
      await q(
        `SELECT provider, status, to_char(review_due_on, 'YYYY-MM-DD') AS review_due_on FROM tenant_ai_eligibility WHERE tenant_id = $1::uuid ORDER BY provider`,
        [t],
      )
    ).map((r) => ({ provider: str(r.provider), status: str(r.status), reviewDueOn: strOrNull(r.review_due_on) }))

    const consentRow = (
      await q(
        `SELECT signed_by::text AS signed_by, doc_version, data_levels, providers FROM cn_processing_consent WHERE tenant_id = $1::uuid AND revoked_at IS NULL`,
        [t],
      )
    )[0]
    const cnConsent = consentRow
      ? {
          signedBy: str(consentRow.signed_by),
          docVersion: str(consentRow.doc_version),
          dataLevels: strArray(consentRow.data_levels),
          providers: strArray(consentRow.providers),
        }
      : null

    let choice: GatewayRuntimeSnapshot['choice'] = null
    if (input.taskCategory !== null) {
      const own = (
        await q(
          `SELECT p.key AS primary_key, f.key AS fallback_key FROM model_choice c
           JOIN model_endpoint p ON p.id = c.primary_endpoint_id
           LEFT JOIN model_endpoint f ON f.id = c.fallback_endpoint_id
           WHERE c.tenant_id = $1::uuid AND c.task_category = $2::text`,
          [t, input.taskCategory],
        )
      )[0]
      if (own) {
        choice = { source: 'TENANT', primaryEndpointKey: str(own.primary_key), fallbackEndpointKey: strOrNull(own.fallback_key) }
      } else {
        const preset = (
          await q(
            `SELECT p.key AS primary_key, f.key AS fallback_key FROM model_preset c
             JOIN model_endpoint p ON p.id = c.primary_endpoint_id
             LEFT JOIN model_endpoint f ON f.id = c.fallback_endpoint_id
             WHERE c.preset_key = 'STANDARD' AND c.task_category = $1::text`,
            [input.taskCategory],
          )
        )[0]
        if (preset) choice = { source: 'PRESET_STANDARD', primaryEndpointKey: str(preset.primary_key), fallbackEndpointKey: strOrNull(preset.fallback_key) }
      }
    }

    const gatewayKeys = (
      await q(`SELECT scope, external_key_id, allowed_endpoint_keys, status FROM gateway_key WHERE tenant_id = $1::uuid ORDER BY scope`, [t])
    ).map((r) => ({
      scope: str(r.scope) as 'CN' | 'OVERSEAS',
      externalKeyId: str(r.external_key_id),
      allowedEndpointKeys: strArray(r.allowed_endpoint_keys),
      status: str(r.status),
    }))

    // 保护性上限：同一 task_key 下，本租户行整行取代默认行（R-079）
    const caps = await q(
      `SELECT task_key, (tenant_id IS NOT NULL) AS own, daily_limit_micros::text AS limit_micros FROM model_spend_cap
       WHERE scope = 'PER_TENANT' AND task_key IN ('*', $2::text) AND (tenant_id = $1::uuid OR tenant_id IS NULL)`,
      [t, input.taskKey],
    )
    const capFor = (taskKey: string): number | null => {
      const rows = caps.filter((c) => c.task_key === taskKey)
      const row = rows.find((c) => c.own === true) ?? rows[0]
      return row ? safeInt(String(row.limit_micros), 'daily_limit_micros') : null
    }
    const usage = (
      await q(
        `SELECT coalesce(sum(cost_micros), 0)::text AS total, coalesce(sum(cost_micros) FILTER (WHERE task_key = $2::text), 0)::text AS task
         FROM model_call WHERE tenant_id = $1::uuid AND (created_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date`,
        [t, input.taskKey],
      )
    )[0]
    const spend = {
      tenantCapMicros: capFor('*'),
      tenantSpentMicros: safeInt(String(usage?.total ?? '0'), 'tenant spent'),
      taskCapMicros: input.taskKey === '*' ? null : capFor(input.taskKey),
      taskSpentMicros: safeInt(String(usage?.task ?? '0'), 'task spent'),
    }

    const pv = (
      await q(`SELECT prompt_key, version FROM prompt_version WHERE task_key = $1::text AND prompt_key = $1::text AND status = 'ACTIVE'`, [input.taskKey])
    )[0]
    const promptVersion = pv ? { promptKey: str(pv.prompt_key), version: safeInt(String(pv.version), 'version') } : null

    const w = (
      await q(
        `SELECT w.currency, g.available_micros::text AS available FROM wallet w JOIN balance_gate g ON g.tenant_id = w.tenant_id WHERE w.tenant_id = $1::uuid`,
        [t],
      )
    )[0]
    let wallet: GatewayRuntimeSnapshot['wallet'] = null
    if (w) {
      const currency = str(w.currency)
      let fxRateId: string | null = null
      if (currency !== 'USD') {
        const fx = (
          await q(
            `SELECT id::text AS id FROM fx_rate WHERE quote_currency = $1::text AND effective_date <= (now() AT TIME ZONE 'UTC')::date ORDER BY effective_date DESC LIMIT 1`,
            [currency],
          )
        )[0]
        fxRateId = fx ? str(fx.id) : null
      }
      wallet = { currency, availableMicros: safeInt(String(w.available), 'available'), fxRateId }
    }

    const dup = (
      await q(`SELECT EXISTS (SELECT 1 FROM model_call WHERE tenant_id = $1::uuid AND idempotency_key = $2::text) AS dup`, [t, input.idempotencyKey])
    )[0]

    return {
      tenantId: t,
      todayUtc: str(head.today),
      loadedAt: str(head.loaded_at),
      tenantStatus: str(head.status),
      taskCategory: input.taskCategory,
      priceList,
      endpoints,
      providerPolicies,
      eligibilities,
      cnConsent,
      choice,
      gatewayKeys,
      spend,
      promptVersion,
      wallet,
      duplicateCall: dup?.dup === true,
    }
  }

  const callColumns = (record: Parameters<GatewayRuntimeStore['recordCall']>[0]['record'], snapshot: GatewayRuntimeSnapshot, errorCode: string | null) => {
    const endpoint = snapshot.endpoints.find((e) => e.key === record.endpointKey)
    if (!endpoint) throw new AppError('internal', 'call record references an endpoint missing from the snapshot')
    const status = record.status === 'SUCCEEDED' ? (record.usedFallback ? 'FALLBACK_OK' : 'OK') : 'ERROR'
    const runId = RUN_KEY_RE.exec(record.idempotencyKey)?.[1]?.toLowerCase() ?? null
    const params: unknown[] = [
      who.tenantId,
      runId,
      endpoint.id,
      record.taskKey,
      record.dataLevel,
      record.promptVersion,
      safeInt(record.usage.inputTokens + record.usage.cachedTokens, 'input_tokens'),
      safeInt(record.usage.cachedTokens, 'cached_input_tokens'),
      safeInt(record.usage.outputTokens, 'output_tokens'),
      safeInt(record.rawCostMicrosUsd, 'cost_micros'),
      safeInt(record.latencyMs, 'latency_ms'),
      status,
      errorCode,
      record.idempotencyKey,
      record.initiatorKind,
      record.initiatorKind === 'MEMBER' ? who.userId : null,
    ]
    return { endpoint, params, runId }
  }

  const INSERT_CALL = `INSERT INTO model_call (tenant_id, run_id, endpoint_id, task_key, data_level, prompt_version,
                         input_tokens, cached_input_tokens, output_tokens, cost_micros, latency_ms,
                         status, error_code, idempotency_key, initiator_kind, initiator_id)
       VALUES ($1::uuid, (SELECT id FROM workflow_run WHERE tenant_id = $1::uuid AND id = $2::uuid), $3::uuid, $4, $5, $6,
               $7::int, $8::int, $9::int, $10::bigint, $11::int, $12, $13, $14, $15, $16::uuid)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
       RETURNING id::text AS id`

  return {
    async loadSnapshot(input) {
      return db.asTenant({ ...ctx, readOnly: true }, (tx) => readSnapshot(tx, input))
    },

    async recordCall({ record, snapshot }) {
      const written = callColumns(record, snapshot, record.status === 'FAILED' ? (record.errorCode ?? null) : null)
      try {
        return await db.asTenant(ctx, async (tx) => {
          const inserted = (await tx.query<Row>(INSERT_CALL, written.params)).rows[0]
          if (!inserted) throw new AppError('idempotency_conflict', 'model call idempotency key already recorded')
          const modelCallId = str(inserted.id)
          if (record.chargedMicrosUsd <= 0) return { modelCallId, charged: false }
          const priceItem = written.endpoint.price
          if (snapshot.priceList === null || priceItem === null) throw new AppError('internal', 'charge requires a priced endpoint')
          const charged = (
            await tx.query<Row>(
              `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, occurred_at, charge_kind, task_key, run_id, model_call_id, user_id,
                                         price_list_id, price_item_id, input_tokens, output_tokens, cached_tokens,
                                         cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros)
               SELECT $1::uuid, w.currency, $2, $3::timestamptz, 'MODEL', $4, (SELECT id FROM workflow_run WHERE tenant_id = $1::uuid AND id = $5::uuid), $6::uuid, $7::uuid,
                      $8::uuid, $9::uuid, $10::bigint, $11::bigint, $12::bigint,
                      $13::bigint, $14::int, $15::bigint, f.id, f.rate,
                      CASE WHEN w.currency = 'USD' THEN $15::bigint ELSE ceil($15::numeric * f.rate)::bigint END
               FROM wallet w LEFT JOIN fx_rate f ON f.id = $16::uuid AND f.quote_currency = w.currency
               WHERE w.tenant_id = $1::uuid
               ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
               RETURNING id::text AS id`,
              [
                who.tenantId,
                record.idempotencyKey,
                snapshot.loadedAt,
                record.taskKey,
                written.runId,
                modelCallId,
                record.initiatorKind === 'MEMBER' ? who.userId : null,
                snapshot.priceList.id,
                priceItem.priceItemId,
                safeInt(record.usage.inputTokens, 'input_tokens'),
                safeInt(record.usage.outputTokens, 'output_tokens'),
                safeInt(record.usage.cachedTokens, 'cached_tokens'),
                safeInt(record.rawCostMicrosUsd, 'cost_micros'),
                snapshot.priceList.markupBps,
                safeInt(record.chargedMicrosUsd, 'price_micros'),
                snapshot.wallet?.fxRateId ?? null,
              ],
            )
          ).rows[0]
          if (!charged) throw new AppError('precondition_failed', 'usage charge was not recorded (no wallet or duplicate key)')
          return { modelCallId, charged: true }
        })
      } catch (e) {
        if (e instanceof AppError) throw e
        const mapped = mapWriteError(e)
        if (mapped === null) throw e
        if ('appCode' in mapped) {
          // 快照与写入之间状态变了的竞态：只记错误码、任务键、调用编号
          console.warn(JSON.stringify({ event: 'model_gateway.admission_race', code: mapped.appCode, taskKey: record.taskKey, callId: record.callId }))
          throw new AppError(mapped.appCode, 'model call rejected at write time')
        }
        // 余额不够扣：另开事务只写调用记录，让成本仍计入保护性上限与对账，然后拒绝交付结果
        const only = callColumns(record, snapshot, 'insufficient_balance')
        await db.asTenant(ctx, async (tx) => {
          await tx.query(INSERT_CALL, only.params)
        })
        throw new AppError('insufficient_balance', 'wallet balance is insufficient for this call')
      }
    },
  }
}
