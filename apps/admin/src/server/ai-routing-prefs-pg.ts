// /settings/ai/routing-prefs: model choices share model_choice with /settings/model/routing, budgets share budget with the wallet.

import { AppError } from '@platform/core'
import { microsPerMinorUnit } from '@/app/api/wallet/_shared'
import {
  AI_ROUTING_TASK_KEYS,
  type AiOverCapAction,
  type AiRoutingPreference,
  type AiRoutingTaskKey,
} from '@/app/settings/ai/routing-prefs/routing-prefs-model'
import type { RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import type { getDb } from './db'
import {
  canEditRole,
  type EndpointRow,
  labelOf,
  memberRole,
  type PickRow,
  ROUTE_TASKS,
  RouteRefusedError,
  readEndpoints,
  refusalFor,
  writeModelChoice,
} from './model-routing-pg'
import { callableKeys } from './platform-model-routing'
import type { AdminSession } from './session'
import { WALLET_READ_ROLES, WALLET_WRITE_ROLES } from './wallet-roles.ts'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

/** Page task → what stores its model choice and its budget. Tasks left out have no storage yet. */
const ROUTING: Partial<Record<AiRoutingTaskKey, RoutingTaskKey>> = { inquiry_reply: 'reply', site_generation: 'site', live_chat_cs: 'chat' }
const BUDGET_SCOPE: Partial<Record<AiRoutingTaskKey, string>> = {
  inquiry_reply: 'INQUIRY',
  social_content: 'SOCIAL',
  live_chat_cs: 'SITE_CHAT',
  weekly_report: 'WEEKLY_REPORT',
}

export type PrefsRefusal =
  | 'task_not_routable'
  | 'task_has_no_budget'
  | 'wallet_not_opened'
  | 'preset_unavailable'
  | 'endpoint_unavailable'
  | 'consent_required'
  | 'eligibility_required'

export class PrefsRefusedError extends Error {
  constructor(readonly reason: PrefsRefusal) {
    super(reason)
  }
}

export interface PrefsUpdate {
  readonly taskKey: AiRoutingTaskKey
  readonly preference?: AiRoutingPreference | undefined
  readonly pinnedModelId?: string | null | undefined
  readonly monthlyCapFen?: string | undefined
  readonly overCapAction?: AiOverCapAction | undefined
}

interface ModelState {
  readonly endpoints: readonly EndpointRow[]
  readonly choices: readonly PickRow[]
  readonly quality: readonly PickRow[]
  readonly callable: ReadonlySet<string>
}

async function readModelState(tx: Tx): Promise<ModelState> {
  const endpoints = await readEndpoints(tx)
  const choices = await tx.query<PickRow>('SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_choice WHERE tenant_id = app_tenant_id()')
  const quality = await tx.query<PickRow>("SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_preset WHERE preset_key = 'HIGH_QUALITY'")
  return { endpoints, choices: choices.rows, quality: quality.rows, callable: await callableKeys(tx) }
}

const isCallable = (state: ModelState, id: string | null | undefined) => state.endpoints.some((e) => e.id === id && state.callable.has(e.key))

const samePick = (a: PickRow, b: PickRow) => a.primary_endpoint_id === b.primary_endpoint_id && a.fallback_endpoint_id === b.fallback_endpoint_id

function currentPick(state: ModelState, task: RoutingTaskKey) {
  const categories = ROUTE_TASKS[task].categories
  const choice = state.choices.find((c) => categories.includes(c.task_category))
  const quality = state.quality.find((c) => categories.includes(c.task_category))
  const preference: AiRoutingPreference = !choice ? 'balanced' : quality && samePick(choice, quality) ? 'quality' : 'pinned_model'
  const pinned = preference === 'pinned_model' ? state.endpoints.find((e) => e.id === choice?.primary_endpoint_id) : undefined
  return { choice, quality, preference, pinned }
}

async function readBudgets(tx: Tx) {
  const currency = (await tx.query<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = app_tenant_id()')).rows[0]?.currency ?? null
  const factor = microsPerMinorUnit(currency)
  const limits = await tx.query<{ scope: string; micros: string; freeze: boolean }>(
    "SELECT scope, limit_micros::text AS micros, freeze_100_enabled AS freeze FROM budget WHERE tenant_id = app_tenant_id() AND period = 'MONTHLY'",
  )
  // Same month, hold and sandbox filter as a5_execute_metered_usage_charge (migration 1185)
  const spent = await tx.query<{ scope: string; micros: string }>(
    `SELECT u.budget_scope AS scope, sum(u.amount_micros)::text AS micros
       FROM usage_charge u
       LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
      WHERE u.tenant_id = app_tenant_id()
        AND u.budget_scope IS NOT NULL
        AND u.occurred_at >= date_trunc('month', now())
        AND u.task_key <> 'sandbox.test_charge'
        AND (u.hold_id IS NULL OR h.status = 'SETTLED')
      GROUP BY u.budget_scope`,
  )
  const minor = (micros: string | undefined) => (BigInt(micros ?? '0') / factor).toString()
  return {
    walletOpened: currency !== null,
    currency,
    billingCycle: new Date().toISOString().slice(0, 7),
    budgets: AI_ROUTING_TASK_KEYS.map((taskKey) => {
      const scope = BUDGET_SCOPE[taskKey]
      const limit = limits.rows.find((r) => r.scope === scope)
      return {
        taskKey,
        monthlyCapFen: minor(limit?.micros),
        usedThisMonthFen: minor(spent.rows.find((r) => r.scope === scope)?.micros),
        // budget.freeze_100_enabled defaults to true
        overCapAction: (limit?.freeze === false ? 'downgrade' : 'block') as AiOverCapAction,
      }
    }),
  }
}

async function readRoutes(tx: Tx, role: string, budgets: Awaited<ReturnType<typeof readBudgets>>) {
  const state = await readModelState(tx)
  return {
    canManageRoutes: canEditRole(role),
    actorRole: role.toLowerCase(),
    billingCycle: budgets.billingCycle,
    routes: AI_ROUTING_TASK_KEYS.map((taskKey) => {
      const task = ROUTING[taskKey]
      const current = task ? currentPick(state, task) : null
      const callable = task ? state.endpoints.filter((e) => state.callable.has(e.key) && e.enabled && e.modalities.includes(ROUTE_TASKS[task].modality)) : []
      // The stored pin stays visible even when it can no longer be called
      const stale = current?.pinned && !callable.some((e) => e.id === current.pinned?.id) ? current.pinned : null
      const pinnable = stale ? [...callable, stale] : callable
      const modelNotice = !task ? null : stale ? 'pinned_not_callable' : callable.length === 0 ? 'none_callable' : null
      return {
        taskKey,
        preference: current?.preference ?? ('balanced' as const),
        pinnedModelId: current?.pinned?.key ?? null,
        routingSupported: task !== undefined,
        budgetSupported: BUDGET_SCOPE[taskKey] !== undefined,
        pinnableModels: pinnable.map((e) => ({ id: e.key, label: labelOf(e) })),
        // No cost saver preset exists; quality needs a HIGH_QUALITY preset for the task
        unavailablePreferences: isCallable(state, current?.quality?.primary_endpoint_id) ? ['cost_saver'] : ['quality', 'cost_saver'],
        modelNotice,
        overCapAction: budgets.budgets.find((b) => b.taskKey === taskKey)?.overCapAction ?? 'block',
      }
    }),
  }
}

export async function readRoutingPrefs(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await memberRole(tx, session)
    return readRoutes(tx, role, await readBudgets(tx))
  })
}

export async function readRoutingBudgets(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // Caps and spend are wallet figures: editor (an agency's role), sales and viewer may not see them, admin may not change them
    const role = await memberRole(tx, session)
    if (!WALLET_READ_ROLES.has(role)) throw new AppError('forbidden', 'this role cannot see wallet budgets')
    return { ...(await readBudgets(tx)), canEditBudgets: WALLET_WRITE_ROLES.has(role) }
  })
}

async function saveChoice(tx: Tx, state: ModelState, task: RoutingTaskKey, preference: AiRoutingPreference, pinnedKey: string | null | undefined) {
  const { choice, quality, preference: was, pinned } = currentPick(state, task)
  const usable = (id: string): EndpointRow => {
    const e = state.endpoints.find((x) => x.id === id)
    if (!e || !state.callable.has(e.key)) throw new RouteRefusedError('endpoint_unavailable')
    const refusal = refusalFor(e, task)
    if (refusal) throw new RouteRefusedError(refusal)
    return e
  }
  if (preference === 'balanced') {
    if (!choice) return
    for (const category of ROUTE_TASKS[task].categories) {
      await tx.query('DELETE FROM model_choice WHERE tenant_id = app_tenant_id() AND task_category = $1', [category])
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'model.choice.reset', 'model_choice', jsonb_build_object('task', $1::text))`,
      [task],
    )
  } else if (preference === 'quality') {
    if (!quality) throw new PrefsRefusedError('preset_unavailable')
    if (choice && was === 'quality') return
    const fallback = isCallable(state, quality.fallback_endpoint_id) ? usable(quality.fallback_endpoint_id as string) : null
    await writeModelChoice(tx, task, usable(quality.primary_endpoint_id), fallback)
  } else if (preference === 'pinned_model') {
    // Saving the same pin again must not drop the backup model chosen on the routing page
    if (pinned && pinned.key === pinnedKey) return
    const found = state.endpoints.find((e) => e.key === pinnedKey)
    if (!found) throw new RouteRefusedError('endpoint_unavailable')
    const primary = usable(found.id)
    let fallback =
      state.endpoints.find((e) => e.id === choice?.fallback_endpoint_id && e.id !== primary.id && state.callable.has(e.key) && !refusalFor(e, task)) ?? null
    // A backup that would make this pin read as the quality preset is dropped
    if (fallback && quality && quality.primary_endpoint_id === primary.id && quality.fallback_endpoint_id === fallback.id) fallback = null
    await writeModelChoice(tx, task, primary, fallback)
  } else {
    throw new PrefsRefusedError('preset_unavailable')
  }
}

/** All items are stored in one transaction: one refusal leaves everything as it was. */
export async function saveRoutingPrefs(db: Db, session: AdminSession, updates: readonly PrefsUpdate[]) {
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const role = await memberRole(tx, session)
      if (!canEditRole(role)) throw new AppError('forbidden', 'only an owner or admin can change routing preferences')
      // Caps are wallet budgets, which an admin reads but does not change
      if (!WALLET_WRITE_ROLES.has(role) && updates.some((u) => u.monthlyCapFen !== undefined || u.overCapAction !== undefined)) {
        throw new AppError('forbidden', 'only an owner or finance can change wallet budgets')
      }
      const state = await readModelState(tx)
      const currency = (await tx.query<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = app_tenant_id()')).rows[0]?.currency
      for (const item of updates) {
        if (item.preference !== undefined) {
          const task = ROUTING[item.taskKey]
          if (!task) throw new PrefsRefusedError('task_not_routable')
          await saveChoice(tx, state, task, item.preference, item.pinnedModelId)
        }
        if (item.monthlyCapFen === undefined && item.overCapAction === undefined) continue
        const scope = BUDGET_SCOPE[item.taskKey]
        if (!scope) throw new PrefsRefusedError('task_has_no_budget')
        if (!currency) throw new PrefsRefusedError('wallet_not_opened')
        const micros = item.monthlyCapFen === undefined ? null : String(BigInt(item.monthlyCapFen) * microsPerMinorUnit(currency))
        const freeze = item.overCapAction === undefined ? null : item.overCapAction === 'block'
        await tx.query(
          `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, freeze_100_enabled, updated_by)
           VALUES (app_tenant_id(), $1, $2, 'MONTHLY', coalesce($3::bigint, 0), coalesce($4::boolean, true), app_user_id())
           ON CONFLICT (tenant_id, scope, period) DO UPDATE
             SET limit_micros = coalesce($3::bigint, budget.limit_micros),
                 freeze_100_enabled = coalesce($4::boolean, budget.freeze_100_enabled),
                 updated_by = EXCLUDED.updated_by`,
          [currency, scope, micros, freeze],
        )
      }
      const budgets = await readBudgets(tx)
      const routes = await readRoutes(tx, role, budgets)
      return {
        ...routes,
        walletOpened: budgets.walletOpened,
        currency: budgets.currency,
        routes: routes.routes.map((route) => ({ ...route, ...budgets.budgets.find((b) => b.taskKey === route.taskKey) })),
      }
    })
  } catch (error) {
    if (error instanceof RouteRefusedError) throw new PrefsRefusedError(error.reason)
    throw error
  }
}
