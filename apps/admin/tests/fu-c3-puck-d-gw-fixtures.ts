// FU-C3-PUCK-D-GW 第一批验收的共用夹具（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §12）。
// 由非实现方编写并随测试一起锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全）；被测代码只拿 t.db（或包装它的 Db）。
// 价目表、端点、预设、上限、提示词、评估都是全平台数据：要“拿掉其中一样”的用例各自另建一个库（createWorld）。
//
// 本文件不静态引用尚未接入后台依赖的包（@platform/ai-gateway、@platform/db-repositories），
// 新模块一律在用例里动态加载，让每条用例各自失败而不是整个文件加载失败。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError, type ModelGateway, type ModelRequest } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect } from 'vitest'
import { AI_PROPOSAL_OUTPUT_SCHEMA } from '../src/editor/ai-gateway-proposer.ts'
import * as modelGatewayModule from '../src/server/model-gateway.ts'

// ---------------------------------------------------------------- 基本工具

export type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

export interface World {
  t: TestDb
  plat<T>(fn: (q: Q) => Promise<T>): Promise<T>
  q: Q
  staffId: string
  ep: Record<EpName, { id: string; key: string; provider: string }>
  priceListId: string | null
  priceItem: Partial<Record<EpName, string>>
  markupBps: number
  close(): Promise<void>
}

export type EpName = 'open' | 'open2' | 'cn' | 'rv' | 'noprice' | 'faillatest' | 'noeval' | 'othercat' | 'off'

/** 端点：key、供应商、所在地、原价（每百万 token，微美元）；未列价目的 price 为 null */
const ENDPOINTS: Record<EpName, { key: string; provider: string; region: string; enabled?: boolean; price: [number, number, number | null] | null }> = {
  open: { key: 'gwt-open-a', provider: 'gwtopen', region: 'SG', price: [1_000_000, 2_000_000, 500_000] },
  open2: { key: 'gwt-open-b', provider: 'gwtopenb', region: 'US', price: [3_000_000, 4_000_000, null] },
  cn: { key: 'gwt-cn-a', provider: 'gwtcn', region: 'CN', price: [200_000, 400_000, 100_000] },
  rv: { key: 'gwt-rv-a', provider: 'gwtrv', region: 'US', price: [1_000_000, 2_000_000, 500_000] },
  noprice: { key: 'gwt-open-noprice', provider: 'gwtopen', region: 'SG', price: null },
  faillatest: { key: 'gwt-open-faillatest', provider: 'gwtopen', region: 'SG', price: [1_000_000, 2_000_000, 500_000] },
  noeval: { key: 'gwt-open-noeval', provider: 'gwtopen', region: 'SG', price: [1_000_000, 2_000_000, 500_000] },
  othercat: { key: 'gwt-open-othercat', provider: 'gwtopen', region: 'SG', price: [1_000_000, 2_000_000, 500_000] },
  off: { key: 'gwt-open-off', provider: 'gwtopen', region: 'SG', enabled: false, price: [1_000_000, 2_000_000, 500_000] },
}
export const EP_KEYS = Object.fromEntries(Object.entries(ENDPOINTS).map(([k, v]) => [k, v.key])) as Record<EpName, string>
export const EP_PRICE = Object.fromEntries(Object.entries(ENDPOINTS).map(([k, v]) => [k, v.price])) as Record<EpName, [number, number, number | null] | null>

export const MARKUP_BPS = 2500
export const DEFAULT_TENANT_CAP = 10_000_000
export const PROMPT_VERSION = 'site.patch@3'
export const TASK_KEY = 'site.patch'

export const INSTRUCTION_MARK = 'INSTR-MARKER-9c41e'
export const PAGE_MARK = 'PAGE-MARKER-5d22a'
export const REPLY_MARK = 'REPLY-MARKER-77b3f'

/** 默认假传输的用量：输入 1000（不含缓存）、输出 500、缓存命中 200 */
export const USAGE = { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 }
/** gwt-open-a 上 USAGE 的原价：1000×1 + 500×2 + 200×0.5 = 2100 micros；加价 25% 后 2625 */
export const OPEN_RAW = 2100
export const OPEN_CHARGED = 2625

export const sha = () => randomBytes(32).toString('hex')

export async function createWorld(opts: { priceList?: 'published' | 'draft' | 'future'; defaultCap?: boolean; activePrompt?: boolean } = {}): Promise<World> {
  const t = await createTestDb()
  const plat = async <T>(fn: (q: Q) => Promise<T>): Promise<T> => {
    let out: T | undefined
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    })
    return out as T
  }
  const q: Q = (sql, params) => plat((qq) => qq(sql, params))
  const staffId = randomUUID()
  const ep = {} as World['ep']
  const priceItem: World['priceItem'] = {}
  let priceListId: string | null = null
  const priceListMode = opts.priceList ?? 'published'

  await plat(async (qq) => {
    await qq(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '运营')`, [staffId, `ops-${staffId.slice(0, 8)}@example.com`])
    await qq(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [staffId])
    await qq(
      `INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version) VALUES ('gwtrv', 'GWT Restricted', ARRAY['USER_LOCATION'], ARRAY['VN'], 'r1')`,
    )
    for (const [name, d] of Object.entries(ENDPOINTS) as [EpName, (typeof ENDPOINTS)[EpName]][]) {
      const id = randomUUID()
      // 端点自己的价格列故意填得很高：计费只能用价目表（A5-04），用错了金额就对不上
      await qq(
        `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, enabled, modalities, context_window_tokens,
                                     input_price_micros_per_mtok, output_price_micros_per_mtok, trains_on_data, retention_days, zero_retention_enabled)
         VALUES ($1, $2, $3, $4, 'https://llm.example.invalid/v1', 'VENDOR', $5, $6, ARRAY['TEXT','VISION'], 128000, 9000000, 9000000, false, 0, true)`,
        [id, d.key, d.provider, `${d.key}-model`, d.region, d.enabled ?? true],
      )
      ep[name] = { id, key: d.key, provider: d.provider }
    }
    // 价目表
    priceListId = randomUUID()
    await qq(`INSERT INTO price_list (id, version, markup_bps, effective_from) VALUES ($1, 1, $2, now())`, [priceListId, MARKUP_BPS])
    for (const [name, d] of Object.entries(ENDPOINTS) as [EpName, (typeof ENDPOINTS)[EpName]][]) {
      if (!d.price) continue
      const [i, o, c] = d.price
      const up = (x: number | null) => (x === null ? null : Math.floor((x * (10000 + MARKUP_BPS) + 9999) / 10000))
      const id = randomUUID()
      await qq(
        `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
                                 input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
                                 input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
         VALUES ($1, $2, $3, 'MODEL', $4, 'TOKEN', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [id, priceListId, MARKUP_BPS, d.key, ep[name].id, d.provider, `${d.key}-model`, d.region, i, o, c, up(i), up(o), up(c)],
      )
      priceItem[name] = id
    }
    if (priceListMode === 'published') {
      await qq(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1`, [priceListId, staffId])
    } else if (priceListMode === 'future') {
      await qq(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now() + interval '2 days', published_by = $2 WHERE id = $1`, [
        priceListId,
        staffId,
      ])
    }
    // “标准”预设：改站助手的主端点是 gwt-open-a，没有备用；另放两条不该被选中的干扰行
    await qq(`INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES ('STANDARD', 'SITE_EDIT_ASSISTANT', $1)`, [ep.open.id])
    await qq(`INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES ('STANDARD', 'SITE_WRITING', $1)`, [ep.open2.id])
    await qq(`INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES ('HIGH_QUALITY', 'SITE_EDIT_ASSISTANT', $1)`, [ep.open2.id])
    // 保护性上限：每租户每日默认 10 美元；全平台总闸设为 0（商户看不到，第一批应用侧不核对它）
    if (opts.defaultCap ?? true) {
      await qq(`INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT', NULL, '*', $1, '默认上限')`, [
        DEFAULT_TENANT_CAP,
      ])
    }
    await qq(`INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason) VALUES ('PLATFORM_TOTAL', NULL, '*', 0, '总闸测试')`)
    // 提示词：site.patch 第 2 版已退役、第 3 版生效（可选）、第 4 版草稿；另一个提示词键 site.patch/gwt 第 9 版生效（不该被选中）
    const prompt = async (key: string, version: number, status: string) =>
      qq(
        `INSERT INTO prompt_version (prompt_key, version, task_key, input_schema, template, content_sha256, status)
         VALUES ($1, $2, 'site.patch', '{"type":"object"}'::jsonb, 'tpl', $3, $4)`,
        [key, version, sha(), status],
      )
    await prompt('site.patch', 2, 'RETIRED')
    await prompt('site.patch', 3, (opts.activePrompt ?? true) ? 'ACTIVE' : 'RETIRED')
    await prompt('site.patch', 4, 'DRAFT')
    await prompt('site.patch/gwt', 9, 'ACTIVE')
    // 评估：按 SITE_EDIT_ASSISTANT 类别、每个端点取 started_at 最新一条 PASSED/FAILED
    const evalRun = async (name: EpName, category: string, status: string, score: string, threshold: string, ago: string) =>
      qq(
        `INSERT INTO eval_run (suite_key, task_category, endpoint_id, triggered_by, status, score, threshold, started_at, finished_at)
         VALUES ('site.patch', $1, $2, 'CI', $3, $4::numeric, $5::numeric, now() - $6::interval,
                 CASE WHEN $3 IN ('PASSED','FAILED') THEN now() - $6::interval ELSE NULL END)`,
        [category, ep[name].id, status, status === 'RUNNING' ? null : score, status === 'RUNNING' ? null : threshold, ago],
      )
    for (const name of ['open', 'cn', 'rv', 'noprice', 'off'] as const) {
      await evalRun(name, 'SITE_EDIT_ASSISTANT', 'FAILED', '0.5', '0.8', '3 days')
      await evalRun(name, 'SITE_EDIT_ASSISTANT', 'PASSED', '0.87', '0.8', '1 hour')
    }
    await evalRun('open2', 'SITE_EDIT_ASSISTANT', 'PASSED', '0.9', '0.8', '2 hours')
    await evalRun('open2', 'SITE_EDIT_ASSISTANT', 'RUNNING', '0', '0', '1 minute')
    await evalRun('faillatest', 'SITE_EDIT_ASSISTANT', 'PASSED', '0.9', '0.8', '2 days')
    await evalRun('faillatest', 'SITE_EDIT_ASSISTANT', 'FAILED', '0.6', '0.8', '1 hour')
    await evalRun('othercat', 'SITE_WRITING', 'PASSED', '0.95', '0.8', '1 hour')
  })

  return { t, plat, q, staffId, ep, priceListId, priceItem, markupBps: MARKUP_BPS, close: () => t.close() }
}

// ---------------------------------------------------------------- 租户

export interface TenantFx {
  tenantId: string
  userId: string
  session: { tenantId: string; userId: string }
  cnKeyId: string
  osKeyId: string
  tag: string
}

export interface TenantOpts {
  status?: 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED' | 'CLOSED'
  currency?: 'USD' | 'MYR' | 'SGD'
  /** 钱包余额（钱包币种 micros）；null = 不开钱包；0 = 开钱包不入账 */
  balance?: number | null
  /** both = 两把 ACTIVE 的虚拟密钥；none = 没有 */
  keys?: 'both' | 'none' | { cn?: { status: string; allowed: string[] } | null; overseas?: { status: string; allowed: string[] } | null }
  role?: string
}

export const ALL_OVERSEAS = [EP_KEYS.open, EP_KEYS.open2, EP_KEYS.rv, EP_KEYS.noprice, EP_KEYS.faillatest, EP_KEYS.noeval, EP_KEYS.othercat, EP_KEYS.off]

export async function seedTenant(w: World, opts: TenantOpts = {}): Promise<TenantFx> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  const cnKeyId = `vk-cn-${tag}`
  const osKeyId = `vk-os-${tag}`
  const balance = opts.balance === undefined ? 100_000_000 : opts.balance
  const currency = opts.currency ?? 'USD'
  const keys =
    opts.keys === 'none'
      ? { cn: null, overseas: null }
      : opts.keys === undefined || opts.keys === 'both'
        ? { cn: { status: 'ACTIVE', allowed: [EP_KEYS.cn] }, overseas: { status: 'ACTIVE', allowed: ALL_OVERSEAS } }
        : opts.keys
  await w.plat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'GW Test Co', '网关测试公司', 'VN', 'lighting', '1.0', $3)`,
      [tenantId, `gwt-${tag}`, opts.status ?? 'ACTIVE'],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, opts.role ?? 'OWNER'])
    if (balance !== null) {
      await q(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, $2)`, [tenantId, currency])
      if (balance > 0) await creditTx(q, w, tenantId, currency, balance)
    }
    if (keys.cn) {
      await q(
        `INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc, allowed_endpoint_keys, status) VALUES ($1, 'CN', $2, convert_to('KEYENC-MARKER-cn', 'UTF8'), $3::text[], $4)`,
        [tenantId, cnKeyId, keys.cn.allowed, keys.cn.status],
      )
    }
    if (keys.overseas) {
      await q(
        `INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc, allowed_endpoint_keys, status) VALUES ($1, 'OVERSEAS', $2, convert_to('KEYENC-MARKER-os', 'UTF8'), $3::text[], $4)`,
        [tenantId, osKeyId, keys.overseas.allowed, keys.overseas.status],
      )
    }
  })
  return { tenantId, userId, session: { tenantId, userId }, cnKeyId, osKeyId, tag }
}

async function creditTx(q: Q, w: World, tenantId: string, currency: string, micros: number): Promise<void> {
  await q(`INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1, $2, $3, '测试入账', $4, $5)`, [
    tenantId,
    currency,
    micros,
    w.staffId,
    `grant-${randomUUID()}`,
  ])
}

export async function credit(w: World, tenantId: string, micros: number): Promise<void> {
  await w.plat(async (q) => {
    const cur = (await q(`SELECT currency FROM wallet WHERE tenant_id = $1`, [tenantId]))[0]?.currency as string
    await creditTx(q, w, tenantId, cur, micros)
  })
}

export async function addUser(w: World, tenantId: string | null, role = 'OWNER'): Promise<string> {
  const uid = randomUUID()
  await w.plat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '成员')`, [uid, `u-${uid.slice(0, 8)}@example.com`])
    if (tenantId) await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, uid, role])
  })
  return uid
}

/** 商户自己的选型（本租户、SITE_EDIT_ASSISTANT 类别） */
export async function setChoice(w: World, tenantId: string, primary: EpName, fallback: EpName | null = null): Promise<void> {
  await w.q(
    `INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES ($1, 'SITE_EDIT_ASSISTANT', $2, $3)
     ON CONFLICT (tenant_id, task_category) DO UPDATE SET primary_endpoint_id = EXCLUDED.primary_endpoint_id, fallback_endpoint_id = EXCLUDED.fallback_endpoint_id`,
    [tenantId, w.ep[primary].id, fallback ? w.ep[fallback].id : null],
  )
}

export async function setEligibility(w: World, tenantId: string, status: string, reviewDueSql = `current_date + 30`): Promise<void> {
  await w.q(
    `INSERT INTO tenant_ai_eligibility (tenant_id, provider, status, basis, evidence, rule_version, decided_at, review_due_on)
     VALUES ($1, 'gwtrv', $2, 'BASIS-PII-MARKER owner in VN', '["EVIDENCE-PII-MARKER"]'::jsonb, 'r1', now(), ${reviewDueSql})
     ON CONFLICT (tenant_id, provider) DO UPDATE SET status = EXCLUDED.status, review_due_on = EXCLUDED.review_due_on`,
    [tenantId, status],
  )
}

/** 选受限类端点要先合资格（model_choice 的守卫）：先给 ELIGIBLE、选上，再按需改成别的状态或删掉记录 */
export async function chooseRestricted(w: World, tenantId: string): Promise<void> {
  await setEligibility(w, tenantId, 'ELIGIBLE')
  await setChoice(w, tenantId, 'rv')
}

export async function signConsent(w: World, tenant: TenantFx, levels: string[], providers: string[] = ['gwtcn']): Promise<string> {
  const rows = await w.q(
    `INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES ($1, 'cn-v1', $2::text[], $3::text[], $4) RETURNING id`,
    [tenant.tenantId, levels, providers, tenant.userId],
  )
  return rows[0]?.id as string
}

export async function revokeConsent(w: World, tenant: TenantFx): Promise<void> {
  await w.q(`UPDATE cn_processing_consent SET revoked_at = now(), revoked_by = $2 WHERE tenant_id = $1 AND revoked_at IS NULL`, [
    tenant.tenantId,
    tenant.userId,
  ])
}

export async function setCap(w: World, tenantId: string | null, taskKey: string, micros: number): Promise<void> {
  await w.q(`INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT', $1, $2, $3, '测试上限')`, [
    tenantId,
    taskKey,
    micros,
  ])
}

/** 直接造一条历史调用记录（算当日用量用）；ago 为 null 表示此刻 */
export async function seedSpend(w: World, tenantId: string, taskKey: string, costMicros: number, ago: string | null = null): Promise<void> {
  await w.q(
    `INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, cost_micros, status, idempotency_key, created_at)
     VALUES ($1, $2, $3, 'INTERNAL', 'seed@1', $4, 'OK', $5, now() - coalesce($6::interval, interval '0'))`,
    [tenantId, w.ep.open.id, taskKey, costMicros, `seed-${randomUUID()}`, ago],
  )
}

// ---------------------------------------------------------------- 状态快照

export interface TenantState {
  modelCalls: number
  usageCharges: number
  ledger: number
  available: number | null
  balance: number | null
  runs: number
}

export async function stateOf(w: World, tenantId: string): Promise<TenantState> {
  const r = await w.q(
    `SELECT (SELECT count(*) FROM model_call WHERE tenant_id = $1)::int AS mc,
            (SELECT count(*) FROM usage_charge WHERE tenant_id = $1)::int AS uc,
            (SELECT count(*) FROM wallet_ledger WHERE tenant_id = $1)::int AS wl,
            (SELECT count(*) FROM workflow_run WHERE tenant_id = $1)::int AS wr,
            (SELECT available_micros::text FROM balance_gate WHERE tenant_id = $1) AS av,
            (SELECT balance_micros::text FROM balance_gate WHERE tenant_id = $1) AS bal`,
    [tenantId],
  )
  const x = r[0] ?? {}
  return {
    modelCalls: Number(x.mc),
    usageCharges: Number(x.uc),
    ledger: Number(x.wl),
    runs: Number(x.wr),
    available: x.av === null || x.av === undefined ? null : Number(x.av),
    balance: x.bal === null || x.bal === undefined ? null : Number(x.bal),
  }
}

/** 一个租户在五张表里的全部行（文本形式），用来比对“没有任何变化” */
export async function fullRows(w: World, tenantId: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  for (const tbl of ['model_call', 'usage_charge', 'wallet_ledger', 'balance_gate', 'workflow_run']) {
    const rows = await w.q(`SELECT t::text AS row FROM ${tbl} t WHERE tenant_id = $1 ORDER BY t::text`, [tenantId])
    out[tbl] = rows.map((r) => String(r.row))
  }
  return out
}

export async function modelCalls(w: World, tenantId: string): Promise<Record<string, unknown>[]> {
  return w.q(
    `SELECT id::text, run_id::text, endpoint_id::text, task_key, data_level, prompt_version, input_tokens, cached_input_tokens, output_tokens,
            cost_micros::text AS cost_micros, status, error_code, idempotency_key, initiator_kind, initiator_id::text, created_at
     FROM model_call WHERE tenant_id = $1 ORDER BY created_at, id`,
    [tenantId],
  )
}

export async function usageCharges(w: World, tenantId: string): Promise<Record<string, unknown>[]> {
  return w.q(
    `SELECT id::text, currency, idempotency_key, charge_kind, task_key, run_id::text, model_call_id::text, user_id::text, price_list_id::text, price_item_id::text,
            input_tokens::text, output_tokens::text, cached_tokens::text, cost_micros::text, markup_bps, price_micros::text,
            fx_rate_id::text, fx_rate::text, amount_micros::text, hold_id::text, budget_scope, is_retry, is_blocked
     FROM usage_charge WHERE tenant_id = $1 ORDER BY created_at, id`,
    [tenantId],
  )
}

// ---------------------------------------------------------------- 假传输与请求

export interface FakeTransport {
  transport: { complete(req: TransportReq): Promise<TransportRes> }
  calls: TransportReq[]
}
export interface TransportReq {
  endpoint: { key: string; provider: string; category: string }
  virtualKeyId: string | null
  taskKey: string
  promptVersion: string
  variables: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  maxOutputTokens?: number
  attempt: number
}
export interface TransportRes {
  rawText: string
  parsedJson?: unknown
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
}

export const OK_OUTPUT = { ops: [], summary: `ok ${REPLY_MARK}` }

export function fakeTransport(respond?: (req: TransportReq, n: number) => TransportRes | Promise<TransportRes>): FakeTransport {
  const calls: TransportReq[] = []
  return {
    calls,
    transport: {
      async complete(req) {
        calls.push(structuredClone(req))
        if (respond) return respond(req, calls.length)
        return { rawText: JSON.stringify(OK_OUTPUT), parsedJson: OK_OUTPUT, usage: { ...USAGE } }
      },
    },
  }
}

export function request(over: Partial<ModelRequest> = {}): ModelRequest {
  return {
    taskKey: TASK_KEY,
    dataLevel: 'INTERNAL',
    modality: 'TEXT',
    variables: { locale: 'en', instruction: `please ${INSTRUCTION_MARK}`, page: JSON.stringify({ title: PAGE_MARK }) },
    outputSchema: AI_PROPOSAL_OUTPUT_SCHEMA,
    initiator: { kind: 'MEMBER', country: null },
    idempotencyKey: `gwt-${randomUUID()}`,
    maxOutputTokens: 4000,
    ...over,
  }
}

// ---------------------------------------------------------------- 被测入口

type SessionGatewayFn = (session: { tenantId: string; userId: string }, deps: { db: () => Promise<Db>; transport: FakeTransport['transport'] }) => ModelGateway

/** 按规格 §5.2 的接缝 createSessionModelGateway 装配网关；db 默认就是 t.db */
export function sessionGateway(w: World, session: { tenantId: string; userId: string }, ft: FakeTransport, db?: Db): ModelGateway {
  const fn = (modelGatewayModule as unknown as { createSessionModelGateway?: SessionGatewayFn }).createSessionModelGateway
  if (typeof fn !== 'function') throw new Error('apps/admin/src/server/model-gateway.ts 没有导出 createSessionModelGateway')
  return fn(session, { db: async () => db ?? w.t.db, transport: ft.transport })
}

export async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

export async function expectRejects(p: Promise<unknown>): Promise<unknown> {
  const err = await p.then(
    () => null,
    (e: unknown) => e ?? new Error('rejected with nullish'),
  )
  expect(err, '应当被拒绝').not.toBeNull()
  return err
}

/** 美元 micros × 汇率（8 位小数的十进制字符串）后向上取整，全程整数运算 */
export function ceilFx(priceMicros: number, rate: string): number {
  const [ip, fp = ''] = rate.split('.')
  const scaled = BigInt(ip ?? '0') * 100_000_000n + BigInt((fp + '00000000').slice(0, 8))
  const num = BigInt(priceMicros) * scaled
  const q = num / 100_000_000n
  return Number(num % 100_000_000n === 0n ? q : q + 1n)
}
